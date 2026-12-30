import { pbkdf2Sync, webcrypto } from "node:crypto";

import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { makeSymmetricCryptoKey } from "@bitwarden/common/spec";
import { UserKey, UserPrivateKey } from "@bitwarden/common/types/key";
import { KdfConfigService, KeyService } from "@bitwarden/key-management";
import { PureCrypto } from "@bitwarden/sdk-internal";

import { createPersonalRecovery } from "./personal-recovery-crypto";
import { PersonalRecoveryService } from "./personal-recovery.service";
import { v2Account } from "./restricted-export.spec-util";
import { TenancyService } from "./tenancy.service";
import { recoveryUserId } from "./tenancy.spec-util";

describe("PersonalRecoveryService", () => {
  const api = mock<ApiService>();
  const keys = mock<KeyService>();
  const kdfConfigs = mock<KdfConfigService>();
  const email = "Member@Example.test";
  const sdkKdf = { pBKDF2: { iterations: 600000 } };
  // The KdfConfig the client stored at sign-in; only its SDK form is used.
  const storedKdf = () =>
    of({ toSdkConfig: () => sdkKdf }) as ReturnType<KdfConfigService["getKdfConfig$"]>;
  const refresh = jest.fn();
  const context = { userId: recoveryUserId, tenantId: "org-123" };
  const originalCrypto = globalThis.crypto;
  let service: PersonalRecoveryService;

  beforeAll(() => {
    Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  });
  afterAll(() => {
    Object.defineProperty(globalThis, "crypto", { value: originalCrypto, configurable: true });
  });
  beforeEach(() => {
    jest.resetAllMocks();
    const user = makeSymmetricCryptoKey<UserKey>(64, 17);
    user.keyB64 = btoa(String.fromCharCode(...new Uint8Array(64).fill(17)));
    keys.userKey$.mockReturnValue(of(user));
    keys.userPrivateKey$.mockReturnValue(of(null));
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiService, useValue: api },
        { provide: KeyService, useValue: keys },
        { provide: TenancyService, useValue: { refresh } },
        { provide: AccountService, useValue: { accounts$: of({ [recoveryUserId]: { email } }) } },
        { provide: KdfConfigService, useValue: kdfConfigs },
      ],
    });
    service = TestBed.inject(PersonalRecoveryService);
  });

  it("keeps live keys intact, uploads only encrypted payloads, and refreshes after mutations", async () => {
    const livePrivate = new Uint8Array(512).fill(29) as UserPrivateKey;
    keys.userPrivateKey$.mockReturnValue(of(livePrivate));
    const prepared = await service.prepare(context);
    expect(api.send).not.toHaveBeenCalled();
    expect(livePrivate.every((byte) => byte === 29)).toBe(true);
    await service.save(prepared.payload, recoveryUserId, "mp-hash");
    const wire = JSON.stringify(api.send.mock.calls);
    expect(wire).not.toContain(prepared.secret);
    expect(wire).not.toContain(btoa(String.fromCharCode(...livePrivate)));
    expect(wire).not.toContain(btoa(String.fromCharCode(...new Uint8Array(64).fill(17))));
    expect(api.send).toHaveBeenCalledWith(
      "PUT",
      "/tenancy/recovery/personal",
      { ...prepared.payload, masterPasswordHash: "mp-hash" },
      recoveryUserId,
      true,
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    api.send.mockResolvedValue(prepared.payload);
    expect(await service.verify(prepared.secret, context)).toBe(true);
    expect(api.send).toHaveBeenLastCalledWith(
      "GET",
      "/tenancy/recovery/personal",
      null,
      recoveryUserId,
      true,
    );
    await service.revoke(recoveryUserId, "mp-hash");
    expect(api.send).toHaveBeenLastCalledWith(
      "DELETE",
      "/tenancy/recovery/personal",
      { masterPasswordHash: "mp-hash" },
      recoveryUserId,
      false,
    );
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("detects a recovery bundle made stale by user-key rotation", async () => {
    const prepared = await service.prepare(context);
    api.send.mockResolvedValue(prepared.payload);
    const rotated = makeSymmetricCryptoKey<UserKey>(64, 99);
    rotated.keyB64 = btoa(String.fromCharCode(...new Uint8Array(64).fill(99)));
    keys.userKey$.mockReturnValue(of(rotated));
    expect(await service.verify(prepared.secret, context)).toBe(false);
  });

  it("requires an unlocked key and leaves status untouched after a failed write", async () => {
    keys.userKey$.mockReturnValue(of(null));
    await expect(service.prepare(context)).rejects.toThrow("Unlock");
    api.send.mockRejectedValue({ statusCode: 403 });
    await expect(service.revoke(recoveryUserId, "mp-hash")).rejects.toEqual({ statusCode: 403 });
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    ["V1", () => PureCrypto.make_user_key_aes256_cbc_hmac()],
    ["V2", () => v2Account().userKey],
  ])(
    "resets the master password over a %s key, sending only proof, hash and rewrapped key",
    async (_version, makeUserKey) => {
      kdfConfigs.getKdfConfig$.mockReturnValue(storedKdf());
      const userKey = makeUserKey();
      const kit = await createPersonalRecovery(userKey.slice(), context);
      api.send.mockImplementation(async (method: string, path: string) => {
        if (path === "/tenancy/status") {
          return { tenantId: context.tenantId };
        }
        return method === "GET" ? kit.payload : null;
      });
      const newPassword = "a brand new master password";
      await service.resetMasterPassword(kit.secret, newPassword, recoveryUserId);

      const post = api.send.mock.calls.find(([method]) => method === "POST")!;
      expect(post.slice(0, 2)).toEqual(["POST", "/tenancy/recovery/personal/reset"]);
      const body = post[2] as { recoveryAuth: string; newMasterPasswordHash: string; key: string };
      expect(Object.keys(body).sort()).toEqual(["key", "newMasterPasswordHash", "recoveryAuth"]);
      expect(body.recoveryAuth).toBe(kit.payload.recoveryAuth);
      const salt = email.toLowerCase();
      expect(
        PureCrypto.decrypt_user_key_with_master_password(body.key, newPassword, salt, sdkKdf),
      ).toEqual(userKey);
      const masterKey = PureCrypto.derive_kdf_material(
        new TextEncoder().encode(newPassword),
        new TextEncoder().encode(salt),
        sdkKdf,
      );
      expect(body.newMasterPasswordHash).toBe(
        pbkdf2Sync(masterKey, newPassword, 1, 32, "sha256").toString("base64"),
      );
      const wire = JSON.stringify(api.send.mock.calls);
      expect(wire).not.toContain(kit.secret);
      expect(wire).not.toContain(newPassword);
      expect(wire).not.toContain(btoa(String.fromCharCode(...userKey)));
    },
  );

  it("sends nothing when the recovery secret is wrong", async () => {
    kdfConfigs.getKdfConfig$.mockReturnValue(storedKdf());
    const kit = await createPersonalRecovery(
      PureCrypto.make_user_key_aes256_cbc_hmac().slice(),
      context,
    );
    api.send.mockImplementation(async (_method: string, path: string) =>
      path === "/tenancy/status" ? { tenantId: context.tenantId } : kit.payload,
    );
    await expect(
      service.resetMasterPassword(
        "00000000-".repeat(7) + "00000000",
        "a new password",
        recoveryUserId,
      ),
    ).rejects.toThrow();
    expect(api.send.mock.calls.some(([method]) => method === "POST")).toBe(false);
  });
});
