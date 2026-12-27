import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  NgZone,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
} from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { FormControl, FormGroup, ReactiveFormsModule } from "@angular/forms";
import { Router } from "@angular/router";
import { distinctUntilChanged, firstValueFrom, map, skip } from "rxjs";

import { UserVerificationDialogComponent } from "@bitwarden/auth/angular";
import { LogoutService } from "@bitwarden/auth/common";
import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { TokenService } from "@bitwarden/common/auth/abstractions/token.service";
import { IncompleteAccountKeysError } from "@bitwarden/common/key-management/account-cryptography/hosted-account-keys";
import { VaultTimeoutSettingsService } from "@bitwarden/common/key-management/vault-timeout";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { FileDownloadService } from "@bitwarden/common/platform/abstractions/file-download/file-download.service";
import { SdkClientFactory } from "@bitwarden/common/platform/abstractions/sdk/sdk-client-factory";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";
import { openEnvelope } from "@bitwarden/common/platform/theming/ky-ui/keyring";
import { UserId } from "@bitwarden/common/types/guid";
import {
  ButtonModule,
  DialogService,
  FormFieldModule,
  TypographyModule,
} from "@bitwarden/components";
import { ManagedSettingsService } from "@bitwarden/managed-settings";
import { PasswordManagerClient } from "@bitwarden/sdk-internal";
import { ExportHelper } from "@bitwarden/vault-export-core";

import {
  EXPORT_PATH,
  EXPORT_SESSION_PATH,
  OrganizationActiveError,
  exportSecondsLeft,
  mayResume,
} from "./export-only";
import { VaultKeyringService, wrapContext } from "./keyring/vault-keyring.service";
import {
  ExportTooLargeError,
  Missing,
  RestrictedExport,
  assertFitsZip,
  decryptRestrictedExport,
  exportAttachments,
  exportZip,
  parseRestrictedExport,
  requireExportKeys,
  unlockRestrictedExport,
} from "./restricted-export";
import {
  AccessEndedError,
  Retry,
  StoppedError,
  fetchBody,
  getAll,
  orStopped,
  pause,
  refused,
  withStallLimit,
} from "./restricted-export.download";

/** Attachments downloaded side by side, so that more of them fit in the short session. */
const PARALLEL_DOWNLOADS = 4;
/** No new attachment link is asked for this close to the session's end (seconds). */
const SESSION_MARGIN = 20;
/** How long a running download may hold back the lock at most. */
const MAX_LOCK_DELAY = 60 * 60_000;
/** The page locks after this many minutes at most, whatever the vault timeout says. */
const LONGEST_UNLOCK = 15;
/** How often the open page asks whether the organisation works normally again. */
const SESSION_CHECK = 15_000;
/** How long loading the export itself is tried again while the server is busy (tries). */
const LOAD_TRIES = 5;

/** The whole web vault for an export-only session (org paused or scheduled for deletion). */
@Component({
  selector: "ky-restricted-export",
  imports: [ReactiveFormsModule, ButtonModule, FormFieldModule, TypographyModule],
  templateUrl: "restricted-export.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RestrictedExportComponent implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly accounts = inject(AccountService);
  private readonly tokens = inject(TokenService);
  private readonly downloads = inject(FileDownloadService);
  private readonly dialogs = inject(DialogService);
  private readonly logout = inject(LogoutService);
  private readonly router = inject(Router);
  private readonly sdkClients = inject(SdkClientFactory);
  private readonly managedSettings = inject(ManagedSettingsService);
  private readonly timeouts = inject(VaultTimeoutSettingsService);
  private readonly zone = inject(NgZone);
  private readonly injector = inject(Injector);
  private get keyring() {
    return this.injector.get(VaultKeyringService);
  }
  protected readonly krotri = KY_BRAND.id === "krotri";
  private readonly expiry = {
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    /** The timeout ran out during a download: lock as soon as that ends. */
    due: false,
  };

  /** `SESSION_CHECK`: the timer, and whether the page is asking or already leaving. */
  private readonly watch = {
    timer: undefined as ReturnType<typeof setInterval> | undefined,
    asking: false,
    leaving: false,
  };
  private readonly onVisible = () => {
    if (document.visibilityState === "visible") {
      void this.checkSession();
    }
  };

  /** Ends whatever is going on, a request that hangs too, once the export closes (`clear`). */
  private readonly current = { work: new AbortController() };

  protected readonly account = toSignal(this.accounts.activeAccount$);
  protected readonly form = new FormGroup({
    password: new FormControl("", { nonNullable: true }),
  });
  protected readonly password = this.form.controls.password;
  /** The export and its unwrapped user key, held in memory only until sign-out or leaving. */
  private readonly opened = signal<{ data: RestrictedExport; userKey: Uint8Array } | null>(null);
  protected readonly unlocked = computed(() => this.opened() !== null);
  /** Known once the export is loaded, from a server that says it. */
  private readonly organizationStatus = computed(() => this.opened()?.data.organizationStatus);
  protected readonly paused = computed(() => this.organizationStatus() === "suspended");
  protected readonly closing = computed(() => this.organizationStatus() === "deletion_scheduled");
  protected readonly busy = signal(false);
  protected readonly error = signal("");
  protected readonly message = signal("");
  protected readonly progress = signal<{ done: number; total: number } | null>(null);
  /** What the last readable export lacks, by name. */
  protected readonly missing = signal<string[]>([]);

  constructor() {
    this.accounts.activeAccount$
      .pipe(
        map((account) => account?.id),
        distinctUntilChanged(),
        skip(1),
        takeUntilDestroyed(),
      )
      .subscribe(() => {
        this.clear();
        this.message.set("");
        this.error.set("");
      });
  }

  ngOnDestroy(): void {
    this.clear();
    this.current.work.abort(); // Nothing starts any more.
    this.stopWatching();
  }

  async ngOnInit(): Promise<void> {
    // Whoever pays in another tab comes back to this one. Outside the zone, as the lock timer.
    this.zone.runOutsideAngular(() => {
      this.watch.timer = setInterval(() => void this.checkSession(), SESSION_CHECK);
      document.addEventListener("visibilitychange", this.onVisible);
    });
    void this.checkSession(); // The organisation may be active already, after a reload.
    if (this.krotri && this.keyring.pending()) {
      await this.unlockWithKeyring();
    }
  }

  /**
   * Once the organisation works normally again, the server has ended this session as expired: the
   * page goes through the sign-in again by itself, which opens the vault. Nothing here is saved.
   */
  private async checkSession(): Promise<void> {
    const account = this.account();
    if (this.watch.asking || this.watch.leaving || !account) {
      return;
    }
    this.watch.asking = true;
    try {
      await withStallLimit(this.current.work.signal, () =>
        this.api.send("GET", EXPORT_SESSION_PATH, null, account.id, false),
      );
    } catch (error) {
      if (error instanceof OrganizationActiveError) {
        await this.zone.run(() => this.signInAgain(account.id));
      } else if (error instanceof ErrorResponse && [401, 404].includes(error.statusCode)) {
        this.stopWatching(); // Ended otherwise, or a server that cannot say.
        if (error.statusCode === 401 && !this.unlocked() && !this.busy()) {
          this.zone.run(() => this.accessEnded());
        }
      }
    } finally {
      this.watch.asking = false;
    }
  }

  private stopWatching(): void {
    clearInterval(this.watch.timer);
    document.removeEventListener("visibilitychange", this.onVisible);
  }

  private async signInAgain(userId: UserId): Promise<void> {
    if (this.watch.leaving) {
      return;
    }
    this.watch.leaving = true;
    this.stopWatching();
    const token = await this.tokens.getAccessToken(userId);
    this.clear();
    this.current.work.abort(); // This session can do nothing more.
    this.error.set("");
    if (!mayResume(token)) {
      this.error.set(
        "Your organisation is active again. Sign out, then sign in to open your vault.",
      );
      return;
    }
    this.message.set("Your organisation is active again. Signing you in…");
    await this.keyring.signIn("again");
  }

  /**
   * Runs one thing at a time, until the export closes: then it ends at once and says nothing,
   * because whatever closed the export already did.
   */
  private async run(failure: string, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const { signal } = this.current.work;
    if (signal.aborted) {
      return;
    }
    this.busy.set(true);
    this.error.set("");
    this.message.set("");
    this.missing.set([]);
    try {
      await work(signal);
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      const active = this.activeAgain(error);
      const account = this.account();
      if (active && account) {
        await this.signInAgain(account.id);
      } else if (error instanceof AccessEndedError || refused(error)) {
        this.accessEnded();
      } else if (error instanceof IncompleteAccountKeysError) {
        this.error.set("The keys of your account are not complete, so your export was not opened.");
      } else if (error instanceof ExportTooLargeError) {
        this.error.set(
          "This export is too large for one file, which can hold 4 GB or 65,535 files at most. Nothing was saved.",
        );
      } else {
        this.error.set(failure);
      }
    } finally {
      this.busy.set(false);
      this.progress.set(null);
      if (!signal.aborted && this.expiry.due) {
        this.lock();
      }
    }
  }

  /** §5.4: a keyring sign-in just landed; its key opens `keyringUserKey`, in this browser. */
  protected async unlockWithKeyring(): Promise<void> {
    const account = this.account();
    if (this.busy() || !account) {
      return;
    }
    if (!this.keyring.pending()) {
      return this.keyring.signIn("fresh");
    }
    await this.run("Your Krotri Account did not unlock your export. Try again.", async (signal) => {
      const opened = await orStopped(this.keyring.openHandoff(account.id), signal);
      const data = await this.load(account.id, signal);
      if (!opened || !data.keyringUserKey) {
        this.error.set("Enter your master password to unlock your export.");
        return;
      }
      const userKey = await openEnvelope(
        opened.kek,
        wrapContext(opened.binding, data.keyringKeyVersion ?? 1),
        new Uint8Array(Utils.fromB64ToArray(data.keyringUserKey)),
      );
      await this.open(data, userKey, account.id, signal);
    });
  }

  protected async unlock(): Promise<void> {
    const account = this.account();
    if (this.busy() || !account) {
      return;
    }
    const password = this.password.value;
    this.password.reset();
    await this.run("Your export could not be loaded. Try again.", async (signal) => {
      const data = await this.load(account.id, signal);
      let userKey: Uint8Array;
      try {
        userKey = unlockRestrictedExport(data, password);
      } catch {
        this.error.set("That master password did not unlock your export.");
        return;
      }
      await this.open(data, userKey, account.id, signal);
    });
  }

  private async load(userId: UserId, signal: AbortSignal): Promise<RestrictedExport> {
    const retry = new Retry();
    for (let tries = 1; ; tries++) {
      try {
        return parseRestrictedExport(
          await withStallLimit(signal, () => this.api.send("GET", EXPORT_PATH, null, userId, true)),
        );
      } catch (error) {
        const wait = tries < LOAD_TRIES && !signal.aborted ? retry.after(error) : null;
        if (wait === null) {
          throw error;
        }
        await pause(wait, signal);
      }
    }
  }

  private async open(
    data: RestrictedExport,
    userKey: Uint8Array,
    userId: UserId,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      await orStopped(
        requireExportKeys(data, userKey, () => this.newClient()),
        signal,
      );
    } catch (error) {
      userKey.fill(0);
      throw error;
    }
    const lockAfter = await this.lockAfterMs(userId);
    if (signal.aborted) {
      userKey.fill(0);
      throw new StoppedError();
    }
    this.opened.set({ data, userKey });
    // The vault timeout does not see this screen (the account stays locked): apply it here.
    // Outside the zone, so a long timer does not hold the app unstable.
    this.startTimer(() => {
      if (this.busy()) {
        // A download that has begun is not cut off; it locks when it ends.
        this.expiry.due = true;
        this.startTimer(() => this.lock(), MAX_LOCK_DELAY);
      } else {
        this.message.set("");
        this.lock();
      }
    }, lockAfter);
  }

  private startTimer(run: () => void, ms: number): void {
    clearTimeout(this.expiry.timer);
    this.expiry.timer = this.zone.runOutsideAngular(() => setTimeout(() => this.zone.run(run), ms));
  }

  private lock(): void {
    this.clear();
    this.error.set("Your export locked again. Unlock it again to continue.");
  }

  private activeAgain(error: unknown): boolean {
    return (
      (error instanceof AccessEndedError ? error.reason : error) instanceof OrganizationActiveError
    );
  }

  /** Nothing is saved: part of an export would look like all of it. */
  private accessEnded(): void {
    const unlocked = this.unlocked();
    this.clear();
    this.error.set(
      `Your access has ended${unlocked ? ", so nothing was saved" : ""}. Sign in again. If that is refused, your organisation is no longer open for exports.`,
    );
  }

  protected async downloadEncrypted(): Promise<void> {
    const opened = this.opened();
    const account = this.account();
    if (this.busy() || !opened || !account) {
      return;
    }
    await this.run("Your encrypted export could not be made. Try again.", async (signal) => {
      const name = `kyvault_restricted_export_${new Date().toISOString().slice(0, 10)}`;
      const json = JSON.stringify(opened.data);
      const files = exportAttachments(opened.data).map((file) => ({
        ...file,
        path: `attachments/${file.cipherId}/${file.id}`,
      }));
      if (files.length === 0) {
        // The server's response, unchanged: only your master password can open it.
        this.save(new Blob([json], { type: "application/json;charset=utf-8" }), `${name}.json`);
        this.message.set("Encrypted export downloaded.");
        return;
      }
      this.assertFits(json, files);
      const bodies = new Map<string, Uint8Array>();
      const timeUp = await this.getFiles(account.id, files, signal, (file, body) =>
        bodies.set(file.path, body),
      );
      const notDownloaded = files.map((f) => f.path).filter((path) => !bodies.has(path));
      const zip = await exportZip(json, bodies, { unopened: [], notDownloaded }, signal);
      if (signal.aborted) {
        return; // Nothing may wait between here and the download.
      }
      this.save(zip, `${name}${notDownloaded.length > 0 ? "_incomplete" : ""}.zip`);
      this.message.set(
        notDownloaded.length === 0
          ? "Encrypted export downloaded, with its attachments."
          : `Encrypted export downloaded. ${this.notDownloadedText(notDownloaded.length, timeUp)}`,
      );
    });
  }

  /** Before anything is downloaded; `exportZip` checks what really came. */
  private assertFits(json: string, files: { cipherId: string; size: number }[]): void {
    assertFitsZip(
      files.length + new Set(files.map((f) => f.cipherId)).size,
      files.reduce((sum, f) => sum + f.size, json.length),
    );
  }

  private notDownloadedText(count: number, timeUp: boolean): string {
    return timeUp
      ? `${count} attachment(s) are missing, because your sign-in ended first: sign in again and download it once more.`
      : `${count} attachment(s) could not be downloaded: download it once more.`;
  }

  /** The attachments' stored (encrypted) bodies, as long as the session lasts (`getAll`). */
  private async getFiles<T extends { cipherId: string; id: string }>(
    userId: UserId,
    files: T[],
    signal: AbortSignal,
    use: (file: T, body: Uint8Array) => void,
  ): Promise<boolean> {
    const token = await this.tokens.getAccessToken(userId);
    const total = files.length;
    this.progress.set({ done: 0, total });
    return getAll(files, {
      get: (file, stop) => this.attachmentBody(userId, file, stop),
      use,
      finished: () => this.progress.update((p) => ({ done: (p?.done ?? 0) + 1, total })),
      secondsLeft: () => exportSecondsLeft(token),
      margin: SESSION_MARGIN,
      parallel: PARALLEL_DOWNLOADS,
      signal,
    });
  }

  /** A fresh one-minute link from the server, then the body from the bucket. */
  private async attachmentBody(
    userId: UserId,
    { cipherId, id }: { cipherId: string; id: string },
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const link = await withStallLimit(signal, () =>
      this.api.send("GET", `${EXPORT_PATH}/attachments/${cipherId}/${id}`, null, userId, true),
    );
    const url = (link as { url?: unknown } | null)?.url;
    if (typeof url !== "string") {
      throw new Error("No attachment link");
    }
    return fetchBody(url, signal);
  }

  /** The plaintext warning; whoever has a master password enters it again, as in the stock export. */
  private async confirmReadable(data: RestrictedExport): Promise<boolean> {
    if (!data.key) {
      return this.dialogs.openSimpleDialog({
        title: { key: "confirmVaultExport" },
        content: { key: "exportUnencryptedWarningDesc" },
        acceptButtonText: { key: "continue" },
        type: "warning",
      });
    }
    const { verificationSuccess } = await UserVerificationDialogComponent.open(this.dialogs, {
      title: "confirmVaultExport",
      bodyText: "exportUnencryptedWarningDesc",
      confirmButtonOptions: { text: "continue", type: "primary" },
      verificationType: {
        type: "custom",
        // Checked in this browser; a wrong one throws, and the dialog says so.
        verificationFn: async ({ secret }) => {
          unlockRestrictedExport(data, secret).fill(0);
          return true;
        },
      },
    });
    return verificationSuccess;
  }

  /** An SDK client of its own, which has no token and no account. The caller frees it. */
  private async newClient(): Promise<PasswordManagerClient> {
    return this.sdkClients.createSdkClient(
      { get_access_token: () => Promise.resolve(undefined) },
      null,
      await firstValueFrom(this.managedSettings.client$),
    );
  }

  protected async downloadDecrypted(): Promise<void> {
    const opened = this.opened();
    const account = this.account();
    if (this.busy() || !opened || !account) {
      return;
    }
    if (
      !(await this.confirmReadable(opened.data)) ||
      this.opened() !== opened || // Locked meanwhile.
      this.busy()
    ) {
      return;
    }
    const failure = "Your export could not be decrypted. Download the encrypted export instead.";
    await this.run(failure, async (signal) => {
      const bodies = new Map<string, Uint8Array>();
      let client: PasswordManagerClient | undefined;
      try {
        client = await this.newClient();
        if (signal.aborted) {
          return;
        }
        const { json, trashed, files, unopened } = await decryptRestrictedExport(
          opened.data,
          opened.userKey,
          client,
        );
        this.assertFits(json, files);
        const got = new Set<string>();
        const timeUp = await this.getFiles(account.id, files, signal, (file, body) => {
          got.add(file.path);
          try {
            bodies.set(file.path, file.decrypt(body));
          } catch {
            unopened.push(file.label); // Damaged as it is stored: the encrypted export holds it so.
          }
        });
        const notDownloaded = files.filter((f) => !got.has(f.path)).map((f) => f.label);
        const missing: Missing = { unopened, notDownloaded };
        const incomplete = unopened.length + notDownloaded.length > 0;
        const zip = files.length === 0 ? null : await exportZip(json, bodies, missing, signal);
        if (signal.aborted) {
          return; // Nothing may wait between here and the download.
        }
        this.save(
          zip ?? new Blob([json], { type: "application/json;charset=utf-8" }),
          ExportHelper.getFileName(incomplete ? "incomplete" : "", zip === null ? "json" : "zip"),
        );
        this.missing.set([...unopened, ...notDownloaded]);
        const held = [
          unopened.length > 0 ? `${unopened.length} part(s) that did not open` : "",
          trashed > 0 ? `${trashed} item(s) in the trash` : "",
        ].filter(Boolean);
        this.message.set(
          [
            bodies.size === 0
              ? "Unencrypted export downloaded."
              : `Unencrypted export downloaded, with ${bodies.size} attachment(s).`,
            held.length === 0
              ? ""
              : `Not in the file: ${held.join(" and ")}. The encrypted export still holds them.`,
            notDownloaded.length === 0 ? "" : this.notDownloadedText(notDownloaded.length, timeUp),
          ]
            .filter(Boolean)
            .join(" "),
        );
      } finally {
        client?.free();
        bodies.forEach((body) => body.fill(0));
      }
    });
  }

  protected async signOut(): Promise<void> {
    const account = this.account();
    this.clear();
    if (account) {
      await this.logout.logout(account.id, "userInitiated");
    }
    await this.router.navigate(["/"]);
  }

  /** The configured vault timeout, 15 minutes at most: this page may stand open unattended. */
  private async lockAfterMs(userId: UserId): Promise<number> {
    try {
      const timeout = await firstValueFrom(this.timeouts.getVaultTimeoutByUserId$(userId));
      const minutes = typeof timeout === "number" ? timeout : LONGEST_UNLOCK;
      return Math.min(Math.max(1, minutes), LONGEST_UNLOCK) * 60_000;
    } catch {
      return LONGEST_UNLOCK * 60_000;
    }
  }

  private clear(): void {
    clearTimeout(this.expiry.timer);
    this.expiry.due = false;
    this.current.work.abort();
    this.current.work = new AbortController();
    this.opened()?.userKey.fill(0);
    this.opened.set(null);
    this.missing.set([]); // Decrypted names.
    this.password.reset();
  }

  private save(blob: Blob, fileName: string): void {
    this.downloads.download({ fileName, blobData: blob, downloadMethod: "save" });
  }
}
