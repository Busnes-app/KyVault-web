import { webcrypto } from "crypto";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

import { ChangeDetectionStrategy, Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, Subject, of } from "rxjs";

import { authGuard } from "@bitwarden/angular/auth/guards";
import { InternalUserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { ApiService as ApiServiceAbstraction } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { TokenService } from "@bitwarden/common/auth/abstractions/token.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { ForceSetPasswordReason } from "@bitwarden/common/auth/models/domain/force-set-password-reason";
import { DeviceType } from "@bitwarden/common/enums";
import { AccountCryptographicStateService } from "@bitwarden/common/key-management/account-cryptography/account-cryptographic-state.service";
import { KeyConnectorService } from "@bitwarden/common/key-management/key-connector/abstractions/key-connector.service";
import {
  InternalMasterPasswordServiceAbstraction,
  MasterPasswordServiceAbstraction,
} from "@bitwarden/common/key-management/master-password/abstractions/master-password.service.abstraction";
import {
  Environment,
  EnvironmentService,
} from "@bitwarden/common/platform/abstractions/environment.service";
import { MessagingService } from "@bitwarden/common/platform/abstractions/messaging.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { SdkClientFactory } from "@bitwarden/common/platform/abstractions/sdk/sdk-client-factory";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import {
  encodeBytes,
  handoffTranscript,
  openEnvelope,
  sealEnvelope,
  type KeyringStore,
  type XWingAdapter,
} from "@bitwarden/common/platform/theming/ky-ui/keyring";
import { ApiService } from "@bitwarden/common/services/api.service";
import { UserId } from "@bitwarden/common/types/guid";
import { DialogService } from "@bitwarden/components";
import { KeyService } from "@bitwarden/key-management";
// eslint-disable-next-line no-restricted-imports -- reading the unlocked key in the test
import { SymmetricCryptoKey } from "@bitwarden/legacy-crypto";
import { ManagedSettingsService } from "@bitwarden/managed-settings";
import { ManagedSettingsClient, PureCrypto } from "@bitwarden/sdk-internal";
import { UnlockMethod, UnlockService } from "@bitwarden/unlock";

import { exportOnlyFetchGate } from "../export-only";
import { decryptRestrictedExport } from "../restricted-export";
import { newSdkClient, restrictedExportFixture, v2Account } from "../restricted-export.spec-util";

import { KEYRING_ROUTE, keyringLandingGuard } from "./keyring.guards";
import {
  KEYRING_ORIGIN,
  KEYRING_STORE,
  PENDING_KEY,
  NO_WRAP,
  START_KEY,
  STEP_UP_REQUIRED,
  StepUpRequired,
  VaultKeyringService,
  XWING_ADAPTER,
  wrapContext,
} from "./vault-keyring.service";

@Component({ template: "", changeDetection: ChangeDetectionStrategy.OnPush })
class BlankComponent {}

const userId = "c7312a46-17c4-4a8c-965b-123456789abc" as UserId;
const ORIGIN = "https://vault.test.krotri";
const ISSUER = "https://id.test.krotri";
const orgId = "0b9c0f5e-1111-4111-8111-000000000001";
const kyUserId = "0b9c0f5e-2222-4222-8222-000000000002";
const jwt = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

// ---- The real X-Wing WASM (apps/web/scripts/build-pqwasm.sh), loaded as the browser does ----
type PQ = {
  xwingGenerate(): { seed: Uint8Array; publicKey: Uint8Array };
  xwingSeal(pk: Uint8Array, info: Uint8Array, aad: Uint8Array, msg: Uint8Array): Uint8Array;
  xwingOpen(seed: Uint8Array, info: Uint8Array, aad: Uint8Array, packet: Uint8Array): Uint8Array;
};
const PQ_OUT = join(__dirname, "../../../../pqwasm/out");
let pq: PQ;
// Node's TextEncoder (the test polyfill) makes another realm's arrays, which the Go bridge refuses:
// copy everything across, as pqwasm.ts does in the browser.
const own = (a: Uint8Array) => new Uint8Array(Array.from({ length: a.length }, (_, i) => a[i]));
const pqAdapter: XWingAdapter = {
  generate: async () => {
    const k = pq.xwingGenerate();
    return { seed: own(k.seed), publicKey: own(k.publicKey) };
  },
  open: async (seed, info, aad, packet) =>
    own(pq.xwingOpen(own(seed), own(info), own(aad), own(packet))),
};

/** IndexedDB `ky-vault-keyring` as a map, so a test can read every byte the browser keeps. */
function memoryStore() {
  const seeds = new Map<string, any>();
  let kek: any;
  const store: KeyringStore = {
    putSeed: async (row) => seeds.set(row.keyring_pk, row),
    getSeed: async (pk) => seeds.get(pk),
    deleteSeed: async (pk) => seeds.delete(pk),
    purgeSeeds: async (now) =>
      [...seeds].forEach(([pk, row]) => row.expiresAt <= now && seeds.delete(pk)),
    putKek: async (record) => (kek = record),
    getKek: async () => kek,
    deleteKek: async () => (kek = undefined),
  };
  return { store, seeds, kek: () => kek };
}

/** KyIdentity's half: seal a subkey to the browser's keyring_pk for this binding. */
function deliver(binding: Record<string, unknown>, subkey: Uint8Array) {
  const kh_rv = "9c1b6f8e-3333-4333-8333-000000000003";
  const { info, aad } = handoffTranscript(binding as never, { kh_kv: 1, kh_rv });
  const pk = Uint8Array.from(
    atob(String(binding.keyring_pk).replaceAll("-", "+").replaceAll("_", "/")),
    (c) => c.charCodeAt(0),
  );
  const packet = own(pq.xwingSeal(own(pk), own(info), own(aad), own(subkey)));
  return { kh: encodeBytes(packet), kh_pk: "xwing:1", kh_kv: "1", kh_rv };
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const newUserKey = () => v2Account().userKey;
/** The app's SDK providers, with the real SDK. */
const sdkProviders = () => [
  {
    provide: SdkClientFactory,
    useValue: { createSdkClient: async () => newSdkClient() } satisfies SdkClientFactory,
  },
  { provide: ManagedSettingsService, useValue: { client$: of(new ManagedSettingsClient()) } },
];

/** KyVault-backend's keyring routes (contract §2-§6), behind the real ApiService. */
function backend(token = jwt({ sub: userId })) {
  const state = {
    binding: null as Record<string, unknown> | null,
    wrap: null as { keyringUserKey: string; keyVersion: number } | null,
    hasMasterPassword: false,
    allowance: true,
    steppedUp: false,
    badRequest: false,
    // Contract change of 10 Dec: the step-up answers 400 (a 403 would log the user out).
    stepUpStatus: 400,
    // A server without the keyring routes (e.g. the brand gallery's): Rocket's JSON 404.
    noRoutes: false,
    initialized: null as Record<string, any> | null,
    accountKeys: null as Record<string, any> | null,
    refusesKeys: false,
    calls: [] as { method: string; url: string; headers: string; body: string }[],
  };
  const tokens = mock<TokenService>();
  tokens.getAccessToken.mockResolvedValue(token);
  tokens.tokenNeedsRefresh.mockResolvedValue(false);
  const environment = mock<EnvironmentService>();
  const env = { getApiUrl: () => `${ORIGIN}/api` } as Environment;
  environment.environment$ = of(env);
  environment.getEnvironment$.mockReturnValue(of(env));
  const platform = mock<PlatformUtilsService>();
  platform.getDevice.mockReturnValue(DeviceType.ChromeBrowser);
  const accounts = mock<AccountService>();
  accounts.activeAccount$ = of({ id: userId } as never);
  const logout = jest.fn(async () => {});
  const api = new ApiService(
    tokens,
    platform,
    environment,
    mock(),
    jest.fn(),
    mock(),
    logout,
    mock(),
    accounts,
    {
      createRequest: (url, init) =>
        ({
          url,
          method: init.method,
          headers: new Headers(init.headers),
          body: init.body,
        }) as unknown as Request,
    },
  );
  const reply = (status: number, body: unknown = {}) =>
    ({
      ok: status < 300,
      status,
      headers: new Headers({ "Content-Type": "application/json" }),
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    }) as Response;
  jest.spyOn(api, "nativeFetch").mockImplementation(async (request) => {
    const body = String((request as unknown as { body?: unknown }).body ?? "");
    const path = `${request.method} ${new URL(request.url).pathname}`;
    state.calls.push({
      method: request.method,
      url: request.url,
      headers: JSON.stringify([...request.headers]),
      body,
    });
    if (state.noRoutes && path.includes("/tenancy/keyring")) {
      return reply(404, { error: { code: 404, reason: "Not Found" } });
    }
    switch (path) {
      case "POST /api/tenancy/keyring/binding": {
        const b = state.binding;
        state.binding = null; // single use
        return b ? reply(200, b) : reply(404);
      }
      case "GET /api/tenancy/keyring":
        return state.wrap
          ? reply(200, { ...state.wrap, hasMasterPassword: state.hasMasterPassword })
          : reply(404, { message: NO_WRAP });
      case "POST /api/tenancy/keyring/initialize": {
        if (state.wrap) {
          return reply(409);
        }
        if (!state.allowance && !state.steppedUp) {
          return reply(state.stepUpStatus, { message: STEP_UP_REQUIRED });
        }
        if (state.refusesKeys) {
          return reply(400, { message: "Complete V2 account keys are required" });
        }
        state.allowance = state.steppedUp = false;
        state.initialized = JSON.parse(body);
        state.accountKeys = state.initialized!.accountKeys;
        state.wrap = { keyringUserKey: state.initialized!.keyringUserKey, keyVersion: 1 };
        return reply(200);
      }
      case "GET /api/accounts/keys":
        return reply(200, { accountKeys: state.accountKeys });
      case "PUT /api/tenancy/keyring/wrap":
        state.wrap = { keyringUserKey: JSON.parse(body).keyringUserKey, keyVersion: 1 };
        return reply(200);
      case "DELETE /api/tenancy/keyring/wrap":
        state.wrap = null;
        return reply(200);
      case "POST /api/tenancy/keyring/master-password":
        if (state.badRequest) {
          return reply(400, { message: "A master password hash and key are required" });
        }
        return state.steppedUp
          ? reply(200)
          : reply(state.stepUpStatus, { message: STEP_UP_REQUIRED });
      default:
        return reply(403);
    }
  });
  return { api, state, logout };
}

function setup(token?: string) {
  const server = backend(token);
  const mem = memoryStore();
  const unlocked: { key?: SymmetricCryptoKey } = {};
  const unlock = mock<UnlockService>();
  const unlockEvents = new Subject<{ userId: UserId; method: UnlockMethod }>();
  unlock.unlocked$ = unlockEvents;
  unlock.unlockWithDecryptedUserKey.mockImplementation(async (_, key) => {
    unlocked.key = key;
  });
  const masterPassword = mock<InternalMasterPasswordServiceAbstraction>();
  // What the SSO strategy sets for an account with no key yet.
  masterPassword.forceSetPasswordReason$.mockReturnValue(
    of(ForceSetPasswordReason.SsoNewJitProvisionedUser),
  );
  const cryptoState = mock<AccountCryptographicStateService>();
  const status$ = new BehaviorSubject(AuthenticationStatus.Locked);
  const auth = mock<AuthService>();
  auth.activeAccountStatus$ = status$;
  const keys = mock<KeyService>();
  const router = mock<Router>();
  const decryption = mock<InternalUserDecryptionOptionsServiceAbstraction>();
  decryption.userDecryptionOptionsById$.mockReturnValue(of({ hasMasterPassword: false } as never));
  const dialogs = mock<DialogService>();
  dialogs.openSimpleDialog.mockResolvedValue(false);
  TestBed.configureTestingModule({
    providers: [
      { provide: ApiServiceAbstraction, useValue: server.api },
      { provide: AuthService, useValue: auth },
      { provide: KeyService, useValue: keys },
      { provide: UnlockService, useValue: unlock },
      { provide: InternalMasterPasswordServiceAbstraction, useValue: masterPassword },
      { provide: AccountCryptographicStateService, useValue: cryptoState },
      { provide: Router, useValue: router },
      { provide: DialogService, useValue: dialogs },
      { provide: InternalUserDecryptionOptionsServiceAbstraction, useValue: decryption },
      { provide: XWING_ADAPTER, useValue: pqAdapter },
      { provide: KEYRING_STORE, useValue: mem.store },
      { provide: KEYRING_ORIGIN, useValue: ORIGIN },
      ...sdkProviders(),
    ],
  });
  const service = TestBed.inject(VaultKeyringService);
  return {
    service,
    server,
    mem,
    unlock,
    unlocked,
    masterPassword,
    cryptoState,
    status$,
    keys,
    dialogs,
    decryption,
  };
}

const jsonResponse = (body: unknown) =>
  ({ ok: true, status: 200, json: () => Promise.resolve(body) }) as Response;

/** A keyring sign-in: POST start, KyIdentity's delivery, the connector storing the fragment. */
async function signInThrough(
  t: ReturnType<typeof setup>,
  subkey: Uint8Array,
  extra: Record<string, unknown> = {},
) {
  const fetchMock = jest.fn(async (url: string, init: RequestInit) => {
    const pk = new URLSearchParams(String(init.body)).get("keyring_pk");
    return jsonResponse({ url: `${ISSUER}/oauth/authorize?client_id=kyvault&keyring_pk=${pk}` });
  });
  global.fetch = fetchMock as never;
  const target = await t.service.authorizeUrl(
    `${ORIGIN}/identity/connect/authorize?client_id=web&state=s1&code_challenge=c`,
  );
  const keyringPk = new URL(target).searchParams.get("keyring_pk")!;
  const binding = {
    handoff_expected: true,
    issuer: ISSUER,
    org_id: orgId,
    user_id: kyUserId,
    client_id: "kyvault",
    redirect_uri: `${ORIGIN}/identity/connect/oidc-signin`,
    code: "code-1",
    nonce: "nonce-1",
    keyring_pk: keyringPk,
    delivered: true,
    allowance: true,
    ...extra,
  };
  const fragment = deliver(binding, subkey);
  const row = await t.mem.store.getSeed(keyringPk);
  await t.mem.store.putSeed({ ...row!, fragment } as never);
  t.server.state.binding = binding;
  return { fetchMock, binding, fragment, target };
}

const wasm = existsSync(join(PQ_OUT, "pq.wasm")) || process.env.CI ? describe : describe.skip;

wasm("Vault keyring unlock (real X-Wing WASM, real SDK, real ApiService)", () => {
  const originalCrypto = globalThis.crypto;
  afterAll(() => {
    Object.defineProperty(globalThis, "crypto", { value: originalCrypto, configurable: true });
  });

  beforeAll(async () => {
    Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require(join(PQ_OUT, "wasm_exec.js"));
    const go = new (globalThis as any).Go();
    const { instance } = await WebAssembly.instantiate(
      readFileSync(join(PQ_OUT, "pq.wasm")),
      go.importObject,
    );
    void go.run(instance);
    pq = (globalThis as any).pqwasm;
  });

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  it("test 1: a first open needs no master password and stores V2 keys and a 102-byte envelope bound to org, user and version", async () => {
    const t = setup();
    const subkey = crypto.getRandomValues(new Uint8Array(32));
    const { binding } = await signInThrough(t, subkey);

    await expect(t.service.land(userId, false)).resolves.toEqual({ kind: "unlocked" });

    const body = t.server.state.initialized!;
    expect(body.keyVersion).toBe(1);
    const envelope = Uint8Array.from(atob(body.keyringUserKey), (c) => c.charCodeAt(0));
    expect(envelope).toHaveLength(102);
    // Only the right subkey under the right org, user and version opens it.
    const kek = await crypto.subtle.importKey("raw", subkey, "HKDF", false, ["deriveKey"]);
    const userKey = await openEnvelope(kek, wrapContext(binding, 1), envelope);
    expect(userKey).toHaveLength(69);
    for (const ctx of [
      wrapContext({ ...binding, org_id: "other" }, 1),
      wrapContext({ ...binding, user_id: "other" }, 1),
      { ...wrapContext(binding, 1), keyVersion: 2 },
    ]) {
      await expect(openEnvelope(kek, ctx, envelope)).rejects.toMatchObject({
        code: "decrypt_failed",
      });
    }
    // The vault unlocked with that key, and the account left the set-initial-password path.
    expect(Uint8Array.from(t.unlocked.key!.toEncoded())).toEqual(userKey);
    expect(t.masterPassword.setForceSetPasswordReason).toHaveBeenCalledWith(
      ForceSetPasswordReason.None,
      userId,
    );
    // Every part of the V2 keys went to the server in one request, and nothing of a V1 account.
    expect(Object.keys(body).sort()).toEqual([
      "accountKeys",
      "keyVersion",
      "keyringUserKey",
      "userKeyId",
    ]);
    expect(body.userKeyId).toMatch(/^[0-9a-f]{32}$/);
    const { publicKeyEncryptionKeyPair, signatureKeyPair, securityState } = body.accountKeys;
    expect(signatureKeyPair.signatureAlgorithm).toBe("mldsa44");
    expect(securityState.securityVersion).toBe(2);
    const state = {
      V2: {
        private_key: publicKeyEncryptionKeyPair.wrappedPrivateKey,
        signed_public_key: publicKeyEncryptionKeyPair.signedPublicKey,
        signing_key: signatureKeyPair.wrappedSigningKey,
        security_state: securityState.securityState,
      },
    };
    expect(t.cryptoState.setAccountCryptographicState).toHaveBeenCalledWith(state, userId);
    // test 7 (key chain): the private key opens under this user key, and an org key wrapped to
    // its public key opens with it.
    const privateKey = PureCrypto.unwrap_decapsulation_key(state.V2.private_key, userKey);
    const orgKey = PureCrypto.make_user_key_aes256_cbc_hmac();
    const shared = PureCrypto.encapsulate_key_unsigned(
      orgKey,
      Uint8Array.from(atob(publicKeyEncryptionKeyPair.publicKey), (c) => c.charCodeAt(0)),
    );
    expect(PureCrypto.decapsulate_key_unsigned(shared, privateKey)).toEqual(orgKey);
  });

  it("writes nothing and says so when the V2 keys cannot be made", async () => {
    const t = setup();
    jest.spyOn(TestBed.inject(SdkClientFactory), "createSdkClient").mockRejectedValue(new Error());
    await signInThrough(t, crypto.getRandomValues(new Uint8Array(32)));

    await expect(t.service.land(userId, false)).resolves.toEqual({
      kind: "locked",
      code: "setup_failed",
    });
    expect(t.server.state.calls.some((c) => c.url.endsWith("/initialize"))).toBe(false);
    expect(t.cryptoState.setAccountCryptographicState).not.toHaveBeenCalled();
    expect(t.unlock.unlockWithDecryptedUserKey).not.toHaveBeenCalled();
  });

  it("clears the new user key when the set-up fails after it was made", async () => {
    const t = setup();
    const client = newSdkClient();
    const { userKey, userKeyId, accountCryptographicState } = client.crypto().make_account_keys();
    const made = { userKey, userKeyId, accountCryptographicState, accountKeys: "not JSON" };
    jest.spyOn(client, "crypto").mockReturnValue({ make_account_keys: () => made } as never);
    jest.spyOn(TestBed.inject(SdkClientFactory), "createSdkClient").mockResolvedValue(client);
    const decode = jest.spyOn(Utils, "fromB64ToArray");
    await signInThrough(t, crypto.getRandomValues(new Uint8Array(32)));

    await expect(t.service.land(userId, false)).resolves.toEqual({
      kind: "locked",
      code: "setup_failed",
    });
    const decoded = decode.mock.calls.findIndex(([text]) => text === userKey);
    expect(decode.mock.results[decoded].value).toEqual(new Uint8Array(69));
    expect(t.server.state.calls.some((c) => c.url.endsWith("/initialize"))).toBe(false);
  });

  it("decodes no new user key when the SDK client can't be released", async () => {
    const t = setup();
    const client = newSdkClient();
    const makeKeys = jest.fn(() => client.crypto().make_account_keys());
    const failing = {
      crypto: () => ({ make_account_keys: makeKeys }),
      free: () => {
        client.free();
        throw new Error("release failed");
      },
    };
    jest
      .spyOn(TestBed.inject(SdkClientFactory), "createSdkClient")
      .mockResolvedValue(failing as never);
    const decode = jest.spyOn(Utils, "fromB64ToArray");
    await signInThrough(t, crypto.getRandomValues(new Uint8Array(32)));

    await expect(t.service.land(userId, false)).resolves.toMatchObject({ kind: "locked" });
    const { userKey } = makeKeys.mock.results[0].value;
    expect(decode.mock.calls.some(([text]) => text === userKey)).toBe(false);
    expect(t.server.state.calls.some((c) => c.url.endsWith("/initialize"))).toBe(false);
  });

  it("stays locked and sends no other kind of keys when the server refuses the V2 keys", async () => {
    const t = setup();
    t.server.state.refusesKeys = true;
    await signInThrough(t, crypto.getRandomValues(new Uint8Array(32)));

    await expect(t.service.land(userId, false)).resolves.toEqual({
      kind: "locked",
      code: "setup_failed",
    });
    expect(t.server.state.calls.filter((c) => c.url.endsWith("/initialize"))).toHaveLength(1);
    expect(t.server.state.wrap).toBeNull();
    expect(t.cryptoState.setAccountCryptographicState).not.toHaveBeenCalled();
    expect(t.unlock.unlockWithDecryptedUserKey).not.toHaveBeenCalled();
  });

  it("refuses a V1 user key in the stored envelope", async () => {
    const t = setup();
    const subkey = crypto.getRandomValues(new Uint8Array(32));
    const { binding } = await signInThrough(t, subkey);
    const kek = await crypto.subtle.importKey("raw", subkey, "HKDF", false, ["deriveKey"]);
    const v1 = PureCrypto.make_user_key_aes256_cbc_hmac();
    const stored = await sealEnvelope(kek, wrapContext(binding, 1), v1);
    t.server.state.wrap = { keyringUserKey: b64(stored), keyVersion: 1 };

    await expect(t.service.land(userId, false)).resolves.toEqual({
      kind: "locked",
      code: "decrypt_failed",
    });
    expect(t.unlock.unlockWithDecryptedUserKey).not.toHaveBeenCalled();
    expect(t.server.state.calls.some((c) => c.url.endsWith("/initialize"))).toBe(false);
  });

  it.each([
    ForceSetPasswordReason.WeakMasterPassword,
    ForceSetPasswordReason.AdminForcePasswordReset,
    ForceSetPasswordReason.TdeOffboarding,
  ])(
    "a keyring unlock keeps a pending password-change requirement (%s) for authGuard",
    async (reason) => {
      const t = setup();
      const subkey = crypto.getRandomValues(new Uint8Array(32));
      t.masterPassword.forceSetPasswordReason$.mockReturnValue(of(reason));
      const { binding } = await signInThrough(t, subkey);
      const kek = await crypto.subtle.importKey("raw", subkey, "HKDF", false, ["deriveKey"]);
      const userKey = newUserKey();
      const env = await sealEnvelope(kek, wrapContext(binding, 1), userKey);
      t.server.state.wrap = { keyringUserKey: btoa(String.fromCharCode(...env)), keyVersion: 1 };

      await expect(t.service.land(userId, false)).resolves.toEqual({ kind: "unlocked" });

      expect(t.unlocked.key).toBeDefined();
      expect(t.masterPassword.setForceSetPasswordReason).not.toHaveBeenCalled();
    },
  );

  it.each([
    [ForceSetPasswordReason.TdeOffboarding, "/set-initial-password"],
    [ForceSetPasswordReason.TdeOffboardingUntrustedDevice, "/vault"],
  ])(
    "unlocking an existing wrap with %s lands /vault on %s through authGuard",
    async (reason, landing) => {
      const server = backend();
      const mem = memoryStore();
      const status$ = new BehaviorSubject(AuthenticationStatus.Locked);
      const auth = mock<AuthService>();
      auth.activeAccountStatus$ = status$;
      auth.getAuthStatus.mockImplementation(async () => status$.value);
      const unlock = mock<UnlockService>();
      unlock.unlocked$ = new Subject();
      unlock.unlockWithDecryptedUserKey.mockImplementation(async () => {
        status$.next(AuthenticationStatus.Unlocked);
      });
      const reason$ = new BehaviorSubject(reason);
      const masterPassword = mock<InternalMasterPasswordServiceAbstraction>();
      masterPassword.forceSetPasswordReason$.mockReturnValue(reason$);
      masterPassword.setForceSetPasswordReason.mockImplementation(async (next) => {
        reason$.next(next);
      });
      const accounts = mock<AccountService>();
      accounts.activeAccount$ = of({ id: userId } as never);
      const tokens = mock<TokenService>();
      tokens.getAccessToken.mockResolvedValue(jwt({ sub: userId }));
      const keyConnector = mock<KeyConnectorService>();
      keyConnector.convertAccountRequired$ = of(false);
      TestBed.configureTestingModule({
        providers: [
          { provide: ApiServiceAbstraction, useValue: server.api },
          { provide: AccountService, useValue: accounts },
          { provide: TokenService, useValue: tokens },
          { provide: AuthService, useValue: auth },
          { provide: KeyService, useValue: mock<KeyService>() },
          { provide: UnlockService, useValue: unlock },
          { provide: InternalMasterPasswordServiceAbstraction, useValue: masterPassword },
          { provide: MasterPasswordServiceAbstraction, useValue: masterPassword },
          { provide: AccountCryptographicStateService, useValue: mock() },
          { provide: KeyConnectorService, useValue: keyConnector },
          { provide: MessagingService, useValue: mock<MessagingService>() },
          { provide: DialogService, useValue: mock<DialogService>() },
          { provide: InternalUserDecryptionOptionsServiceAbstraction, useValue: mock() },
          { provide: XWING_ADAPTER, useValue: pqAdapter },
          { provide: KEYRING_STORE, useValue: mem.store },
          { provide: KEYRING_ORIGIN, useValue: ORIGIN },
          ...sdkProviders(),
          provideRouter([
            { path: "vault", component: BlankComponent, canActivate: [authGuard] },
            {
              path: "set-initial-password",
              component: BlankComponent,
              canActivate: [keyringLandingGuard(true), authGuard],
            },
            { path: KEYRING_ROUTE, component: BlankComponent },
            { path: "lock", component: BlankComponent },
          ]),
        ],
      });
      const service = TestBed.inject(VaultKeyringService);
      const subkey = crypto.getRandomValues(new Uint8Array(32));
      const { binding } = await signInThrough({ service, server, mem } as never, subkey);
      const kek = await crypto.subtle.importKey("raw", subkey, "HKDF", false, ["deriveKey"]);
      const env = await sealEnvelope(kek, wrapContext(binding, 1), newUserKey());
      server.state.wrap = { keyringUserKey: btoa(String.fromCharCode(...env)), keyVersion: 1 };

      await expect(service.land(userId, false)).resolves.toEqual({ kind: "unlocked" });
      expect(status$.value).toBe(AuthenticationStatus.Unlocked);
      expect(reason$.value).toBe(landing === "/vault" ? ForceSetPasswordReason.None : reason);

      const harness = await RouterTestingHarness.create();
      await harness.navigateByUrl("/vault");
      expect(TestBed.inject(Router).url).toBe(landing);
      if (landing !== "/vault") {
        await harness.navigateByUrl("/vault?next=set-initial-password#set-initial-password");
        expect(TestBed.inject(Router).url).toBe(landing);
      }
    },
  );

  it("test 2: no subkey, KEK, seed or fragment leaves the browser, and keyring_pk is never in a GET", async () => {
    const t = setup();
    const subkey = crypto.getRandomValues(new Uint8Array(32));
    const { fetchMock, fragment, binding } = await signInThrough(t, subkey);
    const seed = (await t.mem.store.getSeed(binding.keyring_pk))!.seed.slice();
    await t.service.land(userId, false);

    const sent = [
      ...t.server.state.calls.map((c) => `${c.method} ${c.url} ${c.headers} ${c.body}`),
      ...fetchMock.mock.calls.map(([url, init]) => `${init.method} ${url} ${String(init.body)}`),
    ];
    const secrets = [
      fragment.kh,
      encodeBytes(subkey),
      btoa(String.fromCharCode(...subkey)),
      encodeBytes(seed),
      btoa(String.fromCharCode(...seed)),
    ];
    for (const line of sent) {
      for (const secret of secrets) {
        expect(line).not.toContain(secret);
      }
      expect(line).not.toMatch(/#kh=|kh=/);
      if (line.startsWith("GET")) {
        expect(line).not.toContain("keyring_pk");
      }
    }
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    // The seed is wiped and nothing is cached: the KEK lived only in memory (D6).
    expect(t.mem.seeds.size).toBe(0);
    expect(t.mem.kek()).toBeUndefined();
    expect(sessionStorage.getItem(PENDING_KEY)).toBeNull();
  });

  it("opens a non-extractable KEK without touching its cache, even if deletion is unavailable", async () => {
    const t = setup();
    const putKek = jest.spyOn(t.mem.store, "putKek");
    const deleteKek = jest
      .spyOn(t.mem.store, "deleteKek")
      .mockRejectedValue(new Error("Unavailable"));
    await signInThrough(t, crypto.getRandomValues(new Uint8Array(32)));

    await expect(t.service.openHandoff(userId)).resolves.toMatchObject({
      kek: { extractable: false },
    });
    expect(putKek).not.toHaveBeenCalled();
    expect(deleteKek).not.toHaveBeenCalled();
    expect(await t.mem.store.getKek()).toBeUndefined();
    expect(t.mem.seeds.size).toBe(0);
  });

  it("test 3: a foreign authorize origin or a foreign keyring_pk aborts the start", async () => {
    for (const url of [
      `https://evil.test/oauth/authorize?keyring_pk=PK`,
      `${ISSUER}/oauth/authorize?keyring_pk=someone-elses`,
      `${ISSUER}/oauth/authorize?keyring_pk=PK&keyring_pk=PK`,
      `${ISSUER}/oauth/authorize`,
    ]) {
      const t = setup();
      global.fetch = jest.fn(async (_: string, init: RequestInit) => {
        const pk = new URLSearchParams(String(init.body)).get("keyring_pk")!;
        return jsonResponse({ url: url.replaceAll("=PK", `=${pk}`) });
      }) as never;
      await expect(
        t.service.authorizeUrl(`${ORIGIN}/identity/connect/authorize?client_id=web`),
      ).rejects.toMatchObject({ code: "invalid_authorize_url" });
      // Nothing stays pending: no seed, and a later /lock is not sent to the keyring screen.
      expect(t.service.pending()).toBe(false);
      expect(t.mem.seeds.size).toBe(0);
      TestBed.resetTestingModule();
    }
  });

  it("test 3: the start POSTs the stock fields plus keyring_pk to the keyring route", async () => {
    const t = setup();
    const { fetchMock, target } = await signInThrough(t, new Uint8Array(32));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${ORIGIN}/identity/connect/authorize/keyring`);
    const form = new URLSearchParams(String(init.body));
    expect(form.get("client_id")).toBe("web");
    expect(form.get("state")).toBe("s1");
    expect(form.get("keyring_pk")).toHaveLength(1622);
    expect(form.has("fresh")).toBe(false);
    expect(new URL(target).origin).toBe(ISSUER);
  });

  it("test 10: a second browser opens the stored envelope with the same subkey", async () => {
    const subkey = crypto.getRandomValues(new Uint8Array(32));
    const a = setup();
    await signInThrough(a, subkey);
    await a.service.land(userId, false);
    const wrap = a.server.state.wrap;
    const firstKey = a.unlocked.key!.toEncoded();
    TestBed.resetTestingModule();

    const b = setup();
    b.server.state.wrap = wrap;
    await signInThrough(b, subkey, { allowance: false });
    await expect(b.service.land(userId, false)).resolves.toEqual({ kind: "unlocked" });
    expect(b.server.state.calls.some((c) => c.url.endsWith("/initialize"))).toBe(false);
    expect(b.unlocked.key!.toEncoded()).toEqual(firstKey);
  });

  it("§2.2: a wrong subkey never unlocks and never overwrites the stored envelope", async () => {
    const t = setup();
    const kek = await crypto.subtle.importKey(
      "raw",
      crypto.getRandomValues(new Uint8Array(32)),
      "HKDF",
      false,
      ["deriveKey"],
    );
    const { binding } = await signInThrough(t, crypto.getRandomValues(new Uint8Array(32)));
    const stored = await sealEnvelope(kek, wrapContext(binding, 1), new Uint8Array(69));
    t.server.state.wrap = { keyringUserKey: btoa(String.fromCharCode(...stored)), keyVersion: 1 };
    const before = t.server.state.wrap;

    await expect(t.service.land(userId, false)).resolves.toEqual({
      kind: "locked",
      code: "decrypt_failed",
    });
    expect(t.unlock.unlockWithDecryptedUserKey).not.toHaveBeenCalled();
    expect(t.server.state.wrap).toBe(before);
    expect(t.mem.seeds.size).toBe(0);
  });

  it("§2.2: continued without a key leaves the vault locked", async () => {
    const t = setup();
    const { binding } = await signInThrough(t, new Uint8Array(32));
    const row = await t.mem.store.getSeed(binding.keyring_pk);
    await t.mem.store.putSeed({ ...row!, fragment: undefined } as never);
    await expect(t.service.land(userId, false)).resolves.toEqual({
      kind: "locked",
      code: "continued_without_key",
    });
    expect(t.server.state.calls.some((c) => c.url.endsWith("/initialize"))).toBe(false);
  });

  it("first open after the allowance: the step-up 400 asks for a step-up without logging out, then initializes", async () => {
    const t = setup();
    await signInThrough(t, crypto.getRandomValues(new Uint8Array(32)), { allowance: false });
    t.server.state.allowance = false;
    const landed = await t.service.land(userId, false);
    expect(t.server.logout).not.toHaveBeenCalled();
    expect(landed).toEqual({ kind: "stepUp" });
    t.server.state.steppedUp = true;
    await expect(t.service.initialize(userId)).resolves.toEqual({ kind: "unlocked" });
  });

  /** The other browser initialises between our GET and our POST. */
  async function loseRace(winnerKey: Uint8Array, accountKeys: Record<string, any> | null) {
    const subkey = crypto.getRandomValues(new Uint8Array(32));
    const t = setup();
    const { binding } = await signInThrough(t, subkey);
    const kek = await crypto.subtle.importKey("raw", subkey, "HKDF", false, ["deriveKey"]);
    const env = await sealEnvelope(kek, wrapContext(binding, 1), winnerKey);
    const send = t.server.api.nativeFetch as jest.Mock;
    const real = send.getMockImplementation()!;
    send.mockImplementation(async (r: Request) => {
      if (r.url.endsWith("/initialize")) {
        t.server.state.wrap = { keyringUserKey: b64(env), keyVersion: 1 };
        t.server.state.accountKeys = accountKeys;
      }
      return real(r);
    });
    return { t, landing: await t.service.land(userId, false) };
  }

  it("a race lost with 409 unlocks with the winner's envelope and all of the winner's keys", async () => {
    const winner = v2Account();
    const { t, landing } = await loseRace(winner.userKey, winner.accountKeys);
    expect(landing).toEqual({ kind: "unlocked" });
    expect(Uint8Array.from(t.unlocked.key!.toEncoded())).toEqual(winner.userKey);
    // The loser made keys of its own, but the session holds only the winner's.
    expect(t.cryptoState.setAccountCryptographicState.mock.calls).toEqual([[winner.state, userId]]);
  });

  it.each([
    ["no account keys", () => null],
    [
      "only V1 keys",
      (keys: Record<string, any>) => ({ ...keys, signatureKeyPair: null, securityState: null }),
    ],
    ["no security state", (keys: Record<string, any>) => ({ ...keys, securityState: null })],
    [
      "no signed public key",
      (keys: Record<string, any>) => ({
        ...keys,
        publicKeyEncryptionKeyPair: { ...keys.publicKeyEncryptionKeyPair, signedPublicKey: null },
      }),
    ],
  ])("a race lost with 409 stays locked when the answer has %s", async (_, change) => {
    const winner = v2Account();
    const { t, landing } = await loseRace(winner.userKey, change(winner.accountKeys));
    expect(landing).toMatchObject({ kind: "locked" });
    expect(t.cryptoState.setAccountCryptographicState).not.toHaveBeenCalled();
    expect(t.unlock.unlockWithDecryptedUserKey).not.toHaveBeenCalled();
  });

  // The mock below never fails: what refuses these is the SDK, before anything is stored.
  it.each<[string, (keys: Record<string, any>, other: Record<string, any>) => object]>([
    ["every part", (_, other) => other],
    [
      "the signing key",
      (keys, other) => ({
        ...keys,
        signatureKeyPair: {
          ...keys.signatureKeyPair,
          wrappedSigningKey: other.signatureKeyPair.wrappedSigningKey,
        },
      }),
    ],
    [
      "the signed public key",
      (keys, other) => ({
        ...keys,
        publicKeyEncryptionKeyPair: {
          ...keys.publicKeyEncryptionKeyPair,
          signedPublicKey: other.publicKeyEncryptionKeyPair.signedPublicKey,
        },
      }),
    ],
    [
      "the private key",
      (keys, other) => ({
        ...keys,
        publicKeyEncryptionKeyPair: {
          ...keys.publicKeyEncryptionKeyPair,
          wrappedPrivateKey: other.publicKeyEncryptionKeyPair.wrappedPrivateKey,
        },
      }),
    ],
    ["the security state", (keys, other) => ({ ...keys, securityState: other.securityState })],
  ])("a race lost with 409 stores nothing when %s is another account's", async (_, change) => {
    const winner = v2Account();
    const { t, landing } = await loseRace(
      winner.userKey,
      change(winner.accountKeys, v2Account().accountKeys),
    );
    expect(landing).toEqual({ kind: "locked", code: "decrypt_failed" });
    expect(t.cryptoState.setAccountCryptographicState).not.toHaveBeenCalled();
    expect(t.unlock.unlockWithDecryptedUserKey).not.toHaveBeenCalled();
  });

  it("a race lost with 409 stays locked when the winner's envelope holds a V1 user key", async () => {
    const { t, landing } = await loseRace(
      PureCrypto.make_user_key_aes256_cbc_hmac(),
      v2Account().accountKeys,
    );
    expect(landing).toEqual({ kind: "locked", code: "decrypt_failed" });
    expect(t.cryptoState.setAccountCryptographicState).not.toHaveBeenCalled();
    expect(t.unlock.unlockWithDecryptedUserKey).not.toHaveBeenCalled();
  });

  it("test 12: a lock clears the cached KEK, and the lock screen's unlock is a fresh sign-in", async () => {
    const t = setup();
    t.service.start();
    await t.mem.store.putKek({ kek: "cached" } as never);
    t.status$.next(AuthenticationStatus.Unlocked);
    expect(t.mem.kek()).toBeDefined();
    t.status$.next(AuthenticationStatus.Locked);
    await Promise.resolve();
    expect(t.mem.kek()).toBeUndefined();

    sessionStorage.setItem(START_KEY, "fresh");
    const { fetchMock } = await signInThrough(t, new Uint8Array(32));
    expect(new URLSearchParams(String(fetchMock.mock.calls[0][1].body)).get("fresh")).toBe("1");
  });

  it("test 12: once this browser has opened a vault with the keyring, every sign-in is fresh", async () => {
    const t = setup();
    await signInThrough(t, crypto.getRandomValues(new Uint8Array(32)));
    await t.service.land(userId, false);
    const { fetchMock } = await signInThrough(t, new Uint8Array(32));
    expect(new URLSearchParams(String(fetchMock.mock.calls[0][1].body)).get("fresh")).toBe("1");
  });

  it("D3: an opted-in master-password account seals the user key in memory, with its password hash", async () => {
    const subkey = crypto.getRandomValues(new Uint8Array(32));
    const t = setup();
    sessionStorage.setItem(START_KEY, "optin");
    const { binding } = await signInThrough(t, subkey, { allowance: false });
    expect(t.service.pendingOptIn()).toBe(true); // Lets the unlocked account onto the screen.
    await expect(t.service.land(userId, true)).resolves.toEqual({ kind: "password" });
    expect(t.service.pendingOptIn()).toBe(false);
    expect(t.service.hasOptIn(userId)).toBe(true);

    const userKey = newUserKey();
    t.keys.userKey$.mockReturnValue(of(new SymmetricCryptoKey(userKey) as never));
    await expect(t.service.finishOptIn(userId, "mp-hash")).resolves.toBe(true);
    const put = t.server.state.calls.find((c) => c.method === "PUT")!;
    const body = JSON.parse(put.body);
    expect(body.masterPasswordHash).toBe("mp-hash");
    const kek = await crypto.subtle.importKey("raw", subkey, "HKDF", false, ["deriveKey"]);
    const envelope = Uint8Array.from(atob(body.keyringUserKey), (c) => c.charCodeAt(0));
    expect(await openEnvelope(kek, wrapContext(binding, 1), envelope)).toEqual(userKey);
    expect(t.service.hasOptIn(userId)).toBe(false);
  });

  it("D3: a password unlock offers the keyring once when the account has no wrap", async () => {
    const t = setup();
    await t.service.promptAfterPasswordUnlock(userId);
    expect(t.dialogs.openSimpleDialog).toHaveBeenCalledTimes(1);
    expect(t.service.isDeclined(userId)).toBe(true);
    await t.service.promptAfterPasswordUnlock(userId);
    expect(t.dialogs.openSimpleDialog).toHaveBeenCalledTimes(1);
  });

  it("a server without the keyring routes: a password unlock offers nothing and the lock shows no keyring", async () => {
    const t = setup();
    t.server.state.noRoutes = true;
    await t.service.promptAfterPasswordUnlock(userId);
    expect(t.dialogs.openSimpleDialog).not.toHaveBeenCalled();
    expect(t.service.isDeclined(userId)).toBe(false);
    await expect(t.service.storedWrap(userId)).rejects.toMatchObject({ statusCode: 404 });
  });

  it("D3: without the opt-in a master-password account keeps no key and writes nothing", async () => {
    const t = setup();
    await signInThrough(t, crypto.getRandomValues(new Uint8Array(32)), { allowance: false });
    await expect(t.service.land(userId, true)).resolves.toEqual({ kind: "password" });
    expect(t.service.hasOptIn(userId)).toBe(false);
    await expect(t.service.finishOptIn(userId, "mp-hash")).resolves.toBe(false);
    expect(t.server.state.calls.map((c) => c.method)).toEqual(["POST", "GET"]);
  });

  it("test 9: setting a master password needs the KyIdentity step-up (only its exact 400 asks for one, and never logs out); the wrap routes send the password hash", async () => {
    const t = setup();
    const unlockData = { salt: "s" } as never;
    const refused = await t.service
      .setMasterPassword(userId, { key: "k" }, unlockData)
      .catch((e) => e);
    // The real ApiService logs out on an authenticated 401/403: the step-up must not be one.
    expect(t.server.logout).not.toHaveBeenCalled();
    expect(refused).toBeInstanceOf(StepUpRequired);
    t.server.state.badRequest = true;
    await expect(
      t.service.setMasterPassword(userId, { key: "k" }, unlockData),
    ).rejects.toMatchObject({
      statusCode: 400,
    });
    t.server.state.badRequest = false;
    t.server.state.steppedUp = true;
    // Refused attempts change no account state.
    expect(t.masterPassword.setMasterPasswordUnlockData).not.toHaveBeenCalled();
    expect(t.decryption.setUserDecryptionOptionsById).not.toHaveBeenCalled();
    await expect(
      t.service.setMasterPassword(userId, { key: "k" }, unlockData),
    ).resolves.toBeUndefined();
    // Shared account state follows: lock screen, Settings and the kit see the password.
    expect(t.masterPassword.setMasterPasswordUnlockData).toHaveBeenCalledWith(unlockData, userId);
    expect(t.decryption.setUserDecryptionOptionsById).toHaveBeenCalledWith(
      userId,
      expect.objectContaining({ hasMasterPassword: true }),
    );
    await t.service.removeWrap(userId, "mp-hash");
    const del = t.server.state.calls.find((c) => c.method === "DELETE")!;
    expect(JSON.parse(del.body)).toEqual({ masterPasswordHash: "mp-hash" });
  });

  it("D5: turning keyring unlock off stays off: no offer after later password unlocks", async () => {
    const t = setup();
    t.server.state.wrap = { keyringUserKey: "AAAA", keyVersion: 1 };
    await t.service.removeWrap(userId, "mp-hash");
    expect(t.service.isDeclined(userId)).toBe(true);
    await t.service.promptAfterPasswordUnlock(userId);
    expect(t.dialogs.openSimpleDialog).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "test 15: an export-only session claims its binding and opens keyringUserKey in the browser (delivered=%s)",
    async (delivered) => {
      const t = setup(jwt({ sub: userId, export_only: true }));
      t.server.api.addMiddleware(exportOnlyFetchGate());
      const subkey = crypto.getRandomValues(new Uint8Array(32));
      // KyIdentity may send either delivered=false or delivered=true for export-only handoffs:
      // only fragment + binding count, and allowance stays false.
      const { binding } = await signInThrough(t, subkey, { allowance: false, delivered });
      const data = restrictedExportFixture(v2Account());
      const kek = await crypto.subtle.importKey("raw", subkey, "HKDF", false, ["deriveKey"]);
      // The fixture's user key, as the account's keyring wrap.
      const userKey = (await import("../restricted-export")).unlockRestrictedExport(
        data,
        "correct horse battery staple",
      );
      const envelope = await sealEnvelope(kek, wrapContext(binding, 1), userKey);

      const opened = await t.service.openHandoff(userId);
      const key = await openEnvelope(opened!.kek, wrapContext(opened!.binding, 1), envelope);
      const client = newSdkClient();
      try {
        const { json } = await decryptRestrictedExport(data, key, client);
        expect(JSON.parse(json).items.map((i: { name: string }) => i.name)).toContain("Bank");
      } finally {
        client.free();
      }
      // The gate let the claim through; that session still can't call anything else.
      expect(t.server.state.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
        "POST /api/tenancy/keyring/binding",
      ]);
      await expect(
        t.server.api.send("POST", "/tenancy/keyring/initialize", {}, userId, false),
      ).rejects.toMatchObject({ statusCode: 423 });
    },
  );
});
