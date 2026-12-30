// Hosted (Krotri) unlock with the suite keyring: KyIdentity hands Vault's subkey to this browser
// in `#kh=`, and the subkey wraps the Bitwarden user key (KyIdentity spec 2026-12-10, §1-§3).
// Protocol, cache and envelopes are ky-ui's keyring module; this file wires it to Vault's routes
// (KyVault-backend MULTI_TENANCY.md) and the SDK. Never log or store a key, a fragment or a binding.
import { Injectable, InjectionToken, Injector, inject } from "@angular/core";
import { Router } from "@angular/router";
import { firstValueFrom, pairwise } from "rxjs";

import { UserVerificationDialogComponent } from "@bitwarden/auth/angular";
import { InternalUserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { UserVerificationService } from "@bitwarden/common/auth/abstractions/user-verification/user-verification.service.abstraction";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { ForceSetPasswordReason } from "@bitwarden/common/auth/models/domain/force-set-password-reason";
import { AccountCryptographicStateService } from "@bitwarden/common/key-management/account-cryptography/account-cryptographic-state.service";
import {
  IncompleteAccountKeysError,
  requireV2AccountKeys,
  requireV2UserKey,
} from "@bitwarden/common/key-management/account-cryptography/hosted-account-keys";
import { PrivateKeysResponseModel } from "@bitwarden/common/key-management/keys/response/private-keys.response";
import { InternalMasterPasswordServiceAbstraction } from "@bitwarden/common/key-management/master-password/abstractions/master-password.service.abstraction";
import { MasterPasswordUnlockData } from "@bitwarden/common/key-management/master-password/types/master-password.types";
import { SdkClientFactory } from "@bitwarden/common/platform/abstractions/sdk/sdk-client-factory";
import { asUuid } from "@bitwarden/common/platform/abstractions/sdk/sdk.service";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import {
  KeyringError,
  assertAuthorizeUrl,
  beginHandoff,
  clearCachedKek,
  consumeHandoff,
  errorForStatus,
  openEnvelope,
  openKeyringStore,
  sealEnvelope,
  wipeSeed,
  type HandoffBinding,
  type KeyringStore,
  type RawFragment,
  type WrapContext,
  type XWingAdapter,
} from "@bitwarden/common/platform/theming/ky-ui/keyring";
import { UserId } from "@bitwarden/common/types/guid";
import { UserKey } from "@bitwarden/common/types/key";
import { DialogService } from "@bitwarden/components";
import { KeyService } from "@bitwarden/key-management";
// eslint-disable-next-line no-restricted-imports -- the SDK's user key type, as LockComponent
import { SymmetricCryptoKey } from "@bitwarden/legacy-crypto";
import { ManagedSettingsService } from "@bitwarden/managed-settings";
import { PasswordManagerClient, WrappedAccountCryptographicState } from "@bitwarden/sdk-internal";
import { UnlockMethod, UnlockService } from "@bitwarden/unlock";

/** sessionStorage: the public `keyring_pk` of the sign-in in flight (as Chat). */
export const PENDING_KEY = "ky-vault-keyring-pending";
/** sessionStorage: why the next SSO start carries a keyring: `fresh` (D6 unlock), `optin` (D3)
 * or `again` (the organisation of an export-only session is active again; an ordinary sign-in). */
export const START_KEY = "ky-vault-keyring-start";
const DECLINED_KEY = "ky-vault-keyring-declined:";
/** localStorage: this browser has opened a vault with the keyring, so later sign-ins re-authenticate (D6). */
const SEEN_KEY = "ky-vault-keyring-seen";

export const XWING_ADAPTER = new InjectionToken<XWingAdapter>("XWING_ADAPTER", {
  providedIn: "root",
  factory: () => ({
    // The WASM loads only when a Krotri sign-in starts or lands.
    generate: async () => (await import("./pqwasm")).pqAdapter.generate(),
    open: async (...args) => (await import("./pqwasm")).pqAdapter.open(...args),
  }),
});
/** This vault's origin (`https://vault.D`); tests set their own. */
export const KEYRING_ORIGIN = new InjectionToken<string>("KEYRING_ORIGIN", {
  providedIn: "root",
  factory: () => location.origin,
});
export const KEYRING_STORE = new InjectionToken<KeyringStore>("KEYRING_STORE", {
  providedIn: "root",
  factory: () => openKeyringStore("vault"),
});

/** The claimed binding (contract §2): ky-ui's `HandoffBinding` plus Vault's flags. */
export type VaultBinding = HandoffBinding & {
  handoff_expected: boolean;
  delivered: boolean;
  allowance: boolean;
};
type Opened = { kek: CryptoKey; binding: VaultBinding };
type NewAccountKeys = {
  userKey: Uint8Array;
  state: WrappedAccountCryptographicState;
  request: Record<string, unknown>;
};
type StoredWrap = { keyVersion: number; envelope: Uint8Array; hasMasterPassword: boolean };

/** The issuer, Vault's OIDC client and callback for this origin (`vault.D` -> `id.D`). */
export function keyringExpected(origin: string) {
  const url = new URL(origin);
  if (!url.host.startsWith("vault.")) {
    throw new KeyringError("invalid_authorize_url");
  }
  return {
    issuer: `${url.protocol}//id.${url.host.slice("vault.".length)}`,
    clientId: "kyvault",
    redirectUri: `${url.origin}/identity/connect/oidc-signin`,
  };
}

export const wrapContext = (b: { org_id: string; user_id: string }, keyVersion: number) =>
  ({
    app: "vault",
    orgId: b.org_id,
    userId: b.user_id,
    purpose: "user-key",
    keyVersion,
  }) satisfies WrapContext;

const status = (e: unknown) => (e as { statusCode?: number } | null)?.statusCode;

/**
 * KyVault-backend's `STEP_UP_REQUIRED` (src/api/core/keyring.rs), sent as a 400: ApiService logs
 * out on any authenticated 401/403, so only this exact 400 means "step up".
 */
export const STEP_UP_REQUIRED = "Confirm it's you with Krotri Account to continue";
/** KyVault-backend's 404 for an account with no keyring wrap (`GET /tenancy/keyring`). */
export const NO_WRAP = "This account has no keyring wrap";
const needsStepUp = (e: unknown) =>
  status(e) === 400 && (e as { message?: unknown }).message === STEP_UP_REQUIRED;

const locked = (e: unknown): Landing => ({
  kind: "locked",
  code:
    e instanceof KeyringError
      ? e.code
      : e instanceof IncompleteAccountKeysError
        ? "decrypt_failed"
        : "unavailable",
});

/** The KyIdentity step-up was refused or abandoned; nothing was written. */
export class StepUpRequired extends Error {}

export type Landing =
  | { kind: "none" }
  | { kind: "unlocked" }
  | { kind: "password" }
  | { kind: "stepUp" }
  | { kind: "locked"; code: string };

/**
 * Set-initial-password reasons the keyring answers. The SSO strategy infers
 * TdeOffboardingUntrustedDevice from "no master password, keys exist, still locked": hosted
 * Vaultwarden never offers TDE, so here that is a keyring-only account on a later sign-in.
 * TdeOffboarding comes from the server's own TDE flag and keeps the stock form.
 */
export const KEYRING_SATISFIES: ForceSetPasswordReason[] = [
  ForceSetPasswordReason.SsoNewJitProvisionedUser,
  ForceSetPasswordReason.TdeOffboardingUntrustedDevice,
];

@Injectable({ providedIn: "root" })
export class VaultKeyringService {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly keys = inject(KeyService);
  private readonly unlock = inject(UnlockService);
  private readonly masterPassword = inject(InternalMasterPasswordServiceAbstraction);
  private readonly cryptoState = inject(AccountCryptographicStateService);
  private readonly sdkClients = inject(SdkClientFactory);
  private readonly managedSettings = inject(ManagedSettingsService);
  private readonly router = inject(Router);
  private readonly adapter = inject(XWING_ADAPTER);
  private readonly store = inject(KEYRING_STORE);
  private readonly injector = inject(Injector);
  private readonly origin = inject(KEYRING_ORIGIN);
  /** D3: the opened subkey, held in memory only until the master-password unlock that follows. */
  private optIn: { userId: UserId; kek: CryptoKey; binding: VaultBinding } | null = null;
  /** First open whose allowance was used up: retried after a step-up. */
  private firstOpen: { userId: UserId; kek: CryptoKey; binding: VaultBinding } | null = null;

  /** D6: the cached key lives only while the vault is unlocked; any lock or sign-out drops it. */
  start(): void {
    this.auth.activeAccountStatus$.pipe(pairwise()).subscribe(([before, now]) => {
      if (before === AuthenticationStatus.Unlocked && now !== AuthenticationStatus.Unlocked) {
        void this.forget();
      }
    });
    this.unlock.unlocked$.subscribe(({ userId, method }) => {
      if (method === UnlockMethod.MasterPassword) {
        void this.promptAfterPasswordUnlock(userId);
      }
    });
  }

  /** D3: finish a pending opt-in, else offer the keyring once (declining is kept per browser). */
  async promptAfterPasswordUnlock(userId: UserId): Promise<void> {
    const dialogs = this.injector.get(DialogService);
    try {
      if (this.hasOptIn(userId)) {
        const hash = await this.confirmMasterPassword();
        if (hash === undefined) {
          this.optIn = null;
        } else {
          await this.finishOptIn(userId, hash);
        }
        return;
      }
      if (this.isDeclined(userId) || (await this.storedWrap(userId)) !== null) {
        return;
      }
      const accept = await dialogs.openSimpleDialog({
        title: "Unlock with Krotri Account from now on?",
        content:
          "Your Krotri Account can unlock this vault, so you need no separate password here. Your master password keeps working everywhere, including Bitwarden apps. You confirm it once after signing in.",
        acceptButtonText: "Turn on",
        cancelButtonText: "Not now",
        type: "info",
      });
      if (accept) {
        await this.signIn("optin");
      } else {
        this.setDeclined(userId, true);
      }
    } catch {
      // Only an offer: the vault stays as it was.
      this.optIn = null;
    }
  }

  /** Asks for the master password and returns its server hash (the wrap routes need it). */
  async confirmMasterPassword(): Promise<string | undefined> {
    const verification = this.injector.get(UserVerificationService);
    let hash: string | undefined;
    const { verificationSuccess } = await UserVerificationDialogComponent.open(
      this.injector.get(DialogService),
      {
        verificationType: {
          type: "custom",
          verificationFn: async (secret) => {
            await verification.verifyUser(secret);
            hash = (await verification.buildRequest(secret)).masterPasswordHash;
            return true;
          },
        },
      },
    );
    return verificationSuccess ? hash : undefined;
  }

  async forget(): Promise<void> {
    this.optIn = null;
    this.firstOpen = null;
    await clearCachedKek(this.store).catch((): undefined => undefined);
  }

  /**
   * The SSO component's GET authorize URL becomes a POST start carrying a fresh `keyring_pk`
   * (contract §1). Returns the KyIdentity URL, checked to be on the issuer with our own key.
   */
  async authorizeUrl(stockUrl: string): Promise<string> {
    const expected = keyringExpected(this.origin);
    const stock = new URL(stockUrl);
    const keyringPk = await beginHandoff({ adapter: this.adapter, store: this.store });
    sessionStorage.setItem(PENDING_KEY, keyringPk);
    try {
      const body = new URLSearchParams(stock.searchParams);
      body.set("keyring_pk", keyringPk);
      if (
        sessionStorage.getItem(START_KEY) === "fresh" ||
        localStorage.getItem(SEEN_KEY) !== null
      ) {
        body.set("fresh", "1");
      }
      const res = await fetch(`${stock.origin}${stock.pathname}/keyring`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      if (!res.ok) {
        throw errorForStatus(res.status) ?? new KeyringError("invalid_authorize_url");
      }
      const url = ((await res.json().catch((): null => null)) as { url?: unknown } | null)?.url;
      // Our own server may be compromised: go only to the issuer, and only with our own key.
      return assertAuthorizeUrl(typeof url === "string" ? url : "", {
        issuerOrigin: expected.issuer,
        keyringPk,
      });
    } catch (e) {
      // A start that never left leaves nothing pending: later /lock visits stay on the lock.
      sessionStorage.removeItem(PENDING_KEY);
      sessionStorage.removeItem(START_KEY);
      await wipeSeed(this.store, keyringPk).catch((): undefined => undefined);
      throw e;
    }
  }

  /** Whether a keyring sign-in has come back to this tab and is not finished yet. */
  pending(): boolean {
    return sessionStorage.getItem(PENDING_KEY) !== null;
  }

  /** A D3 opt-in started from an unlocked vault (settings or the offer) that has not landed. */
  pendingOptIn(): boolean {
    return this.pending() && sessionStorage.getItem(START_KEY) === "optin";
  }

  /** Claims the binding once and opens the handoff. Null when the server expects no handoff. */
  async openHandoff(userId: UserId): Promise<{ kek: CryptoKey; binding: VaultBinding } | null> {
    const keyringPk = sessionStorage.getItem(PENDING_KEY);
    sessionStorage.removeItem(PENDING_KEY);
    sessionStorage.removeItem(START_KEY);
    if (keyringPk === null) {
      throw new KeyringError("seed_missing");
    }
    const row = (await this.store.getSeed(keyringPk).catch((): undefined => undefined)) as
      { fragment?: RawFragment } | undefined;
    let binding: VaultBinding | null = null;
    try {
      binding = await this.api.send("POST", "/tenancy/keyring/binding", null, userId, true);
    } catch (e) {
      await wipeSeed(this.store, keyringPk);
      throw errorForStatus(status(e) ?? 0) ?? e;
    }
    if (binding?.handoff_expected === false) {
      await wipeSeed(this.store, keyringPk);
      return null;
    }
    if (binding === null) {
      await wipeSeed(this.store, keyringPk);
      throw new KeyringError("binding_expired");
    }
    const { kek } = await consumeHandoff({
      fragment: row?.fragment ?? null,
      binding,
      expected: keyringExpected(this.origin),
      adapter: this.adapter,
      store: this.store,
      persistKek: false,
    });
    return { kek, binding };
  }

  async storedWrap(userId: UserId): Promise<StoredWrap | null> {
    let res: { keyVersion?: unknown; keyringUserKey?: unknown; hasMasterPassword?: unknown };
    try {
      res = await this.api.send("GET", "/tenancy/keyring", null, userId, true);
    } catch (e) {
      // Only the backend's own "no wrap" 404 means none; a server without the keyring routes
      // (another 404) throws, so nothing is offered and the vault behaves as before.
      if (status(e) === 404 && (e as { message?: unknown }).message === NO_WRAP) {
        return null;
      }
      throw e;
    }
    if (typeof res?.keyVersion !== "number" || typeof res.keyringUserKey !== "string") {
      throw new Error("Invalid keyring response");
    }
    return {
      keyVersion: res.keyVersion,
      envelope: new Uint8Array(Utils.fromB64ToArray(res.keyringUserKey)),
      hasMasterPassword: res.hasMasterPassword === true,
    };
  }

  /** After a keyring sign-in lands: unlock, first open, or keep the key for a D3 opt-in. */
  async land(userId: UserId, hasMasterPassword: boolean): Promise<Landing> {
    const optIn = sessionStorage.getItem(START_KEY) === "optin";
    if (!this.pending()) {
      sessionStorage.removeItem(START_KEY);
      return { kind: "none" };
    }
    try {
      const opened = await this.openHandoff(userId);
      if (opened === null) {
        return { kind: "none" };
      }
      const stored = await this.storedWrap(userId);
      if (stored !== null) {
        // A key that does not open the stored envelope never replaces it (§2.2).
        await this.unlockWith(userId, await this.openUserKey(opened.kek, opened.binding, stored));
        return { kind: "unlocked" };
      }
      if (hasMasterPassword) {
        // D3: the master password unlocks next; the key waits in memory to seal the user key.
        this.optIn = optIn ? { userId, ...opened } : null;
        return { kind: "password" };
      }
      this.firstOpen = { userId, ...opened };
      return await this.initialize(userId);
    } catch (e) {
      return locked(e);
    }
  }

  /**
   * §2.1 step 6: fresh V2 account keys, sealed and written once. The server writes all of them or
   * nothing, and there is no other kind of account to fall back to.
   */
  async initialize(userId: UserId): Promise<Landing> {
    const pending = this.firstOpen;
    if (pending?.userId !== userId) {
      return { kind: "locked", code: "binding_expired" };
    }
    let made: NewAccountKeys;
    try {
      made = await this.makeAccountKeys(pending);
    } catch {
      return { kind: "locked", code: "setup_failed" };
    }
    try {
      await this.api.send("POST", "/tenancy/keyring/initialize", made.request, userId, false);
      this.firstOpen = null;
      await this.cryptoState.setAccountCryptographicState(made.state, userId);
      await this.unlockWith(userId, made.userKey);
      return { kind: "unlocked" };
    } catch (e) {
      if (needsStepUp(e)) {
        return { kind: "stepUp" };
      }
      if (status(e) === 409) {
        return await this.openWinner(userId, pending).catch(locked);
      }
      // Any other 400 is the server's refusal of these keys.
      return status(e) === 400 ? { kind: "locked", code: "setup_failed" } : locked(e);
    } finally {
      made.userKey.fill(0);
    }
  }

  /** Another browser won the race: its envelope opens with the same subkey. */
  private async openWinner(userId: UserId, { kek, binding }: Opened): Promise<Landing> {
    const stored = await this.storedWrap(userId);
    if (stored === null) {
      throw new Error("No keyring wrap after a conflict");
    }
    this.firstOpen = null;
    // This session signed in before the winner wrote the keys: take all of them.
    const keys = await this.api.send("GET", "/accounts/keys", null, userId, true);
    if (keys?.accountKeys == null) {
      throw new IncompleteAccountKeysError();
    }
    const state = requireV2AccountKeys(
      new PrivateKeysResponseModel(keys.accountKeys).toWrappedAccountCryptographicState(),
    );
    const userKey = await this.openUserKey(kek, binding, stored);
    try {
      // Nothing of the answer is stored before the SDK has opened all of it with this key.
      await this.proveAccountKeys(userId, userKey, state);
      await this.cryptoState.setAccountCryptographicState(state, userId);
      await this.unlockWith(userId, userKey);
    } finally {
      userKey.fill(0);
    }
    return { kind: "unlocked" };
  }

  /** Runs `use` with an SDK client of its own, which has no token and no account. */
  private async withOwnClient<T>(use: (client: PasswordManagerClient) => Promise<T>): Promise<T> {
    const client = await this.sdkClients.createSdkClient(
      { get_access_token: () => Promise.resolve(undefined) },
      null,
      await firstValueFrom(this.managedSettings.client$),
    );
    try {
      return await use(client);
    } finally {
      client.free();
    }
  }

  /** Throws unless every part of `state` belongs together and opens with `userKey`. */
  private async proveAccountKeys(
    userId: UserId,
    userKey: Uint8Array,
    state: WrappedAccountCryptographicState,
  ): Promise<void> {
    try {
      await this.withOwnClient((client) =>
        client.crypto().initialize_user_crypto({
          userId: asUuid(userId),
          // Neither is used with an opened key.
          email: "",
          kdfParams: { pBKDF2: { iterations: 600_000 } },
          accountCryptographicState: state,
          method: { decryptedKey: { decrypted_user_key: Utils.fromBufferToB64(userKey) } },
        }),
      );
    } catch {
      throw new IncompleteAccountKeysError();
    }
  }

  /** The SDK makes every key. */
  private async makeAccountKeys({ kek, binding }: Opened): Promise<NewAccountKeys> {
    // The client is gone before the key is decoded, so a failing release leaves no key bytes behind.
    const made = await this.withOwnClient(async (client) => client.crypto().make_account_keys());
    const userKey = Utils.fromB64ToArray(made.userKey);
    try {
      const envelope = await sealEnvelope(kek, wrapContext(binding, 1), requireV2UserKey(userKey));
      return {
        userKey,
        state: requireV2AccountKeys(made.accountCryptographicState),
        request: {
          keyringUserKey: Utils.fromBufferToB64(envelope),
          keyVersion: 1,
          userKeyId: made.userKeyId,
          accountKeys: JSON.parse(made.accountKeys),
        },
      };
    } catch (e) {
      // The caller clears the key only when it gets one.
      userKey.fill(0);
      throw e;
    }
  }

  /** D3, after the master-password unlock: seal the user key in memory and add the wrap. */
  async finishOptIn(userId: UserId, masterPasswordHash: string): Promise<boolean> {
    const pending = this.optIn;
    this.optIn = null;
    if (pending?.userId !== userId) {
      return false;
    }
    await this.api.send(
      "PUT",
      "/tenancy/keyring/wrap",
      { ...(await this.sealCurrentUserKey(userId, pending)), masterPasswordHash },
      userId,
      false,
    );
    this.setDeclined(userId, false);
    return true;
  }

  hasOptIn(userId: UserId): boolean {
    return this.optIn?.userId === userId;
  }

  /** D5: back to master-password-only. The server refuses it for an account with no password. */
  async removeWrap(userId: UserId, masterPasswordHash: string): Promise<void> {
    await this.api.send("DELETE", "/tenancy/keyring/wrap", { masterPasswordHash }, userId, false);
    // An explicit opt-out: no offer after later password unlocks until Settings turns it on.
    this.setDeclined(userId, true);
  }

  /** §3.2: an optional master password over the existing user key, behind a KyIdentity step-up. */
  async setMasterPassword(
    userId: UserId,
    body: Record<string, unknown>,
    unlockData: MasterPasswordUnlockData,
  ): Promise<void> {
    try {
      await this.api.send("POST", "/tenancy/keyring/master-password", body, userId, false);
    } catch (e) {
      throw needsStepUp(e) ? new StepUpRequired() : e;
    }
    // The account has a master password now: lock screen, Settings and the kit read this state.
    await this.masterPassword.setMasterPasswordUnlockData(unlockData, userId);
    const options = this.injector.get(InternalUserDecryptionOptionsServiceAbstraction);
    const current = await firstValueFrom(options.userDecryptionOptionsById$(userId));
    current.hasMasterPassword = true; // As the stock set-initial-password service does.
    await options.setUserDecryptionOptionsById(userId, current);
  }

  /**
   * Contract §6: KyIdentity re-authenticates in a popup, and the server's callback page posts
   * `{type: "ky-keyring-step-up", ok}` back to this origin. Call from a click: the popup opens first.
   */
  async stepUp(userId: UserId): Promise<void> {
    const origin = this.origin;
    const popup = window.open("about:blank", "ky-keyring-step-up", "popup,width=520,height=720");
    if (!popup) {
      throw new StepUpRequired("Allow pop-ups for this site to confirm with your account.");
    }
    try {
      const res = await this.api.send("POST", "/tenancy/keyring/step-up/start", null, userId, true);
      const url = new URL(typeof res?.url === "string" ? res.url : "about:invalid");
      if (url.origin !== new URL(keyringExpected(origin).issuer).origin) {
        throw new StepUpRequired();
      }
      popup.location.href = url.toString();
      const ok = await new Promise<boolean>((resolve) => {
        const done = (value: boolean) => {
          window.removeEventListener("message", onMessage);
          clearInterval(closed);
          resolve(value);
        };
        const onMessage = (e: MessageEvent) => {
          if (e.origin === origin && e.source === popup && e.data?.type === "ky-keyring-step-up") {
            done(e.data.ok === true);
          }
        };
        window.addEventListener("message", onMessage);
        const closed = setInterval(() => popup.closed && done(false), 500);
      });
      if (!ok) {
        throw new StepUpRequired();
      }
    } finally {
      popup.close();
    }
  }

  isDeclined(userId: UserId): boolean {
    return localStorage.getItem(DECLINED_KEY + userId) === "1";
  }

  setDeclined(userId: UserId, declined: boolean): void {
    if (declined) {
      localStorage.setItem(DECLINED_KEY + userId, "1");
    } else {
      localStorage.removeItem(DECLINED_KEY + userId);
    }
  }

  /** Starts a sign-in through `/sso` although an account is signed in already (`START_KEY`). */
  async signIn(reason: "fresh" | "optin" | "again"): Promise<void> {
    sessionStorage.setItem(START_KEY, reason);
    await this.router.navigate(["/sso"]);
  }

  private async openUserKey(
    kek: CryptoKey,
    binding: VaultBinding,
    stored: StoredWrap,
  ): Promise<Uint8Array> {
    return requireV2UserKey(
      await openEnvelope(kek, wrapContext(binding, stored.keyVersion), stored.envelope),
    );
  }

  private async unlockWith(userId: UserId, userKey: Uint8Array): Promise<void> {
    try {
      // The SSO strategy marks a keyless or keyring-only account for set-initial-password; the
      // keyring supplies its key. Any other pending requirement (a weak master password, an admin
      // reset, server-flagged TDE offboarding) stays for authGuard to enforce.
      const reason = await firstValueFrom(this.masterPassword.forceSetPasswordReason$(userId));
      if (KEYRING_SATISFIES.includes(reason)) {
        await this.masterPassword.setForceSetPasswordReason(ForceSetPasswordReason.None, userId);
      }
      await this.unlock.unlockWithDecryptedUserKey(
        userId,
        new SymmetricCryptoKey(userKey.slice()) as UserKey,
      );
      localStorage.setItem(SEEN_KEY, "1");
    } finally {
      userKey.fill(0);
    }
  }

  private async sealCurrentUserKey(
    userId: UserId,
    { kek, binding }: { kek: CryptoKey; binding: VaultBinding },
  ) {
    const userKey = await firstValueFrom(this.keys.userKey$(userId));
    if (!userKey) {
      throw new Error("Unlock your vault first");
    }
    // An owned copy: never wipe the live key buffer.
    const copy = requireV2UserKey(Utils.fromB64ToArray(userKey.keyB64));
    try {
      const envelope = await sealEnvelope(kek, wrapContext(binding, 1), copy);
      return { keyringUserKey: Utils.fromBufferToB64(envelope), keyVersion: 1 };
    } finally {
      copy.fill(0);
    }
  }
}
