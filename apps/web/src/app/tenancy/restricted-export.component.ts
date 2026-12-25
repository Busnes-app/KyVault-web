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
import { toSignal } from "@angular/core/rxjs-interop";
import { FormControl, FormGroup, ReactiveFormsModule } from "@angular/forms";
import { Router } from "@angular/router";
import { firstValueFrom } from "rxjs";

import { LogoutService } from "@bitwarden/auth/common";
import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { TokenService } from "@bitwarden/common/auth/abstractions/token.service";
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

import { EXPORT_PATH } from "./export-only";
import { VaultKeyringService, wrapContext } from "./keyring/vault-keyring.service";
import {
  RestrictedExport,
  decryptRestrictedExport,
  encryptedExportZip,
  exportAttachments,
  parseRestrictedExport,
  readableExportZip,
  unlockRestrictedExport,
} from "./restricted-export";

/** Attachments downloaded side by side, so that more of them fit in the short session. */
const PARALLEL_DOWNLOADS = 4;
/** No new attachment link is asked for this close to the session's end (seconds). */
const SESSION_MARGIN = 20;
/** How long a running download may hold back the lock at most. */
const MAX_LOCK_DELAY = 60 * 60_000;

/** The server refused the session in the middle of an export: the export is closed. */
class AccessEndedError extends Error {}

const refused = (error: unknown) =>
  error instanceof ErrorResponse && [401, 403].includes(error.statusCode);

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
  /** Attachments, by name, that the last download could not include. */
  protected readonly missing = signal<string[]>([]);

  ngOnDestroy(): void {
    this.clear();
  }

  async ngOnInit(): Promise<void> {
    if (this.krotri && this.keyring.pending()) {
      await this.unlockWithKeyring();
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
    this.busy.set(true);
    this.error.set("");
    try {
      const opened = await this.keyring.openHandoff(account.id);
      const data = parseRestrictedExport(
        await this.api.send("GET", EXPORT_PATH, null, account.id, true),
      );
      if (!opened || !data.keyringUserKey) {
        this.error.set("Enter your master password to unlock your export.");
        return;
      }
      const userKey = await openEnvelope(
        opened.kek,
        wrapContext(opened.binding, data.keyringKeyVersion ?? 1),
        new Uint8Array(Utils.fromB64ToArray(data.keyringUserKey)),
      );
      await this.open(data, userKey, account.id);
    } catch {
      this.error.set("Your Krotri Account did not unlock your export. Try again.");
    } finally {
      this.busy.set(false);
    }
  }

  protected async unlock(): Promise<void> {
    const account = this.account();
    if (this.busy() || !account) {
      return;
    }
    const password = this.password.value;
    this.password.reset();
    this.busy.set(true);
    this.error.set("");
    try {
      let data: RestrictedExport;
      try {
        data = parseRestrictedExport(
          await this.api.send("GET", EXPORT_PATH, null, account.id, true),
        );
      } catch {
        this.error.set(
          "Your export could not be loaded. Your session may have ended: sign in again.",
        );
        return;
      }
      let userKey: Uint8Array;
      try {
        userKey = unlockRestrictedExport(data, password);
      } catch {
        this.error.set("That master password did not unlock your export.");
        return;
      }
      await this.open(data, userKey, account.id);
    } finally {
      this.busy.set(false);
    }
  }

  private async open(data: RestrictedExport, userKey: Uint8Array, userId: UserId): Promise<void> {
    const lockAfter = await this.lockAfterMs(userId);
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

  /** Nothing is saved: part of an export would look like all of it. */
  private accessEnded(): void {
    this.clear();
    this.message.set("");
    this.error.set(
      "Your access has ended, so nothing was saved. Sign in again. If that is refused, your organisation is no longer open for exports.",
    );
  }

  private downloadEnded(): void {
    this.busy.set(false);
    if (this.expiry.due) {
      this.lock();
    }
  }

  protected async downloadEncrypted(): Promise<void> {
    const opened = this.opened();
    const account = this.account();
    if (this.busy() || !opened || !account) {
      return;
    }
    this.missing.set([]);
    const attachments = exportAttachments(opened.data);
    if (attachments.length === 0) {
      // The server's response, unchanged: only your master password can open it.
      this.save(JSON.stringify(opened.data), `kyvault_restricted_export_${this.today()}.json`);
      this.message.set("Encrypted export downloaded.");
      return;
    }
    this.busy.set(true);
    this.error.set("");
    this.message.set("");
    try {
      const bodies = new Map<string, Uint8Array>();
      const ended = await this.eachAttachment(
        account.id,
        opened,
        attachments.map(([cipherId, id]) => ({ cipherId, id })),
        ({ cipherId, id }, body) => bodies.set(`${cipherId}/${id}`, body),
      );
      const missing = attachments.map((ids) => ids.join("/")).filter((path) => !bodies.has(path));
      const failed = missing.length;
      const zip = await encryptedExportZip(opened.data, bodies, missing);
      if (this.opened() !== opened) {
        return; // Locked or signed out meanwhile. Nothing may wait between here and the download.
      }
      this.downloads.download({
        fileName: `kyvault_restricted_export_${this.today()}${failed > 0 ? "_incomplete" : ""}.zip`,
        blobData: zip,
        downloadMethod: "save",
      });
      this.message.set(
        failed === 0
          ? "Encrypted export downloaded, with its attachments."
          : `Encrypted export downloaded. ${failed} attachment(s) could not be downloaded: ${ended ? "your sign-in ended first. Sign in again and download it" : "download it"} again.`,
      );
    } catch (error) {
      if (!(error instanceof AccessEndedError)) {
        throw error;
      }
      this.accessEnded();
    } finally {
      this.downloadEnded();
    }
  }

  /**
   * Downloads each attachment and hands its body to `use`; one that fails is skipped. A download
   * that has begun finishes, but no new link is asked for once the session is about to end: the
   * client would sign out, and lose what it already has. Returns whether that happened. When the
   * server refuses the session, everything stops with `AccessEndedError`.
   */
  private async eachAttachment<T extends { cipherId: string; id: string }>(
    userId: UserId,
    opened: object,
    files: T[],
    use: (file: T, body: Uint8Array) => void,
  ): Promise<boolean> {
    const queue = [...files];
    let ended = false;
    const stop = new AbortController();
    const worker = async () => {
      while (queue.length > 0 && !ended && !stop.signal.aborted && this.opened() === opened) {
        if ((await this.tokens.tokenSecondsRemaining(userId)) < SESSION_MARGIN) {
          ended = true;
          return;
        }
        const file = queue.shift();
        if (file == null) {
          return;
        }
        try {
          use(file, await this.attachmentBody(userId, file.cipherId, file.id, stop.signal));
        } catch (error) {
          if (refused(error)) {
            stop.abort();
          }
          // The caller sees it is missing; the rest of the export still downloads.
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, worker));
    if (stop.signal.aborted) {
      throw new AccessEndedError();
    }
    return ended;
  }

  /** A fresh one-minute link from the server, then the stored (encrypted) body from the bucket. */
  private async attachmentBody(
    userId: UserId,
    cipherId: string,
    id: string,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const link = await this.api.send(
      "GET",
      `${EXPORT_PATH}/attachments/${cipherId}/${id}`,
      null,
      userId,
      true,
    );
    const url = (link as { url?: unknown } | null)?.url;
    if (typeof url !== "string") {
      throw new Error("No attachment link");
    }
    const response = await fetch(url, { cache: "no-store", signal });
    if (response.status !== 200) {
      throw new Error("Attachment download failed");
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  protected async downloadDecrypted(): Promise<void> {
    const opened = this.opened();
    const account = this.account();
    if (this.busy() || !opened || !account) {
      return;
    }
    const confirmed = await this.dialogs.openSimpleDialog({
      title: { key: "confirmVaultExport" },
      content: { key: "exportUnencryptedWarningDesc" },
      acceptButtonText: { key: "continue" },
      type: "warning",
    });
    if (!confirmed || this.opened() !== opened) {
      return; // Declined, or locked meanwhile.
    }
    this.busy.set(true);
    this.error.set("");
    this.message.set("");
    this.missing.set([]);
    let client: PasswordManagerClient | undefined;
    try {
      client = await this.sdkClients.createSdkClient(
        { get_access_token: () => Promise.resolve(undefined) },
        null,
        await firstValueFrom(this.managedSettings.client$),
      );
      const { json, failed, trashed, files, unreadable } = await decryptRestrictedExport(
        opened.data,
        opened.userKey,
        client,
      );
      const bodies = new Map<string, Uint8Array>();
      const ended = await this.eachAttachment(account.id, opened, files, (file, body) =>
        bodies.set(file.path, file.decrypt(body)),
      );
      const missing = [
        ...unreadable,
        ...files.filter((f) => !bodies.has(f.path)).map((f) => f.label),
      ];
      const zip =
        files.length + unreadable.length === 0
          ? null
          : await readableExportZip(json, bodies, missing);
      if (this.opened() !== opened) {
        return; // Locked or signed out meanwhile. Nothing may wait between here and the download.
      }
      if (zip == null) {
        this.save(json, ExportHelper.getFileName("", "json"));
      } else {
        this.downloads.download({
          fileName: ExportHelper.getFileName(missing.length > 0 ? "incomplete" : "", "zip"),
          blobData: zip,
          downloadMethod: "save",
        });
      }
      this.missing.set(missing);
      const left = [
        failed > 0 ? `${failed} item(s) could not be decrypted` : "",
        trashed > 0 ? `${trashed} item(s) in the trash` : "",
        missing.length > 0 ? `${missing.length} attachment(s)` : "",
      ].filter(Boolean);
      this.message.set(
        [
          bodies.size === 0
            ? "Unencrypted export downloaded."
            : `Unencrypted export downloaded, with ${bodies.size} attachment(s).`,
          left.length === 0
            ? ""
            : `${left.join(" and ")} are not in the file; the encrypted export still holds them.`,
          ended ? "Your sign-in ended before everything was downloaded: sign in again." : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    } catch (error) {
      if (error instanceof AccessEndedError) {
        this.accessEnded();
        return;
      }
      this.error.set("Your export could not be decrypted. Download the encrypted export instead.");
    } finally {
      client?.free();
      this.downloadEnded();
    }
  }

  protected async signOut(): Promise<void> {
    const account = this.account();
    this.clear();
    if (account) {
      await this.logout.logout(account.id, "userInitiated");
    }
    await this.router.navigate(["/"]);
  }

  /** The configured vault timeout; web's default 15 minutes when it is not a number. */
  private async lockAfterMs(userId: UserId): Promise<number> {
    try {
      const timeout = await firstValueFrom(this.timeouts.getVaultTimeoutByUserId$(userId));
      return Math.max(1, typeof timeout === "number" ? timeout : 15) * 60_000;
    } catch {
      return 15 * 60_000;
    }
  }

  private clear(): void {
    clearTimeout(this.expiry.timer);
    this.expiry.due = false;
    this.opened()?.userKey.fill(0);
    this.opened.set(null);
    this.missing.set([]); // Decrypted names.
    this.password.reset();
  }

  private save(contents: string, fileName: string): void {
    this.downloads.download({
      fileName,
      blobData: new Blob([contents], { type: "application/json;charset=utf-8" }),
      downloadMethod: "save",
    });
  }

  private today(): string {
    return new Date().toISOString().slice(0, 10);
  }
}
