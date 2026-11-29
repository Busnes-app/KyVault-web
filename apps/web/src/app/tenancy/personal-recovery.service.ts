import { Injectable, inject } from "@angular/core";
import { firstValueFrom } from "rxjs";

import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { UserId } from "@bitwarden/common/types/guid";
import { KdfConfigService, KeyService } from "@bitwarden/key-management";
import { PureCrypto } from "@bitwarden/sdk-internal";

import {
  PersonalRecoveryPayload,
  RecoveryContext,
  createPersonalRecovery,
  openPersonalRecovery,
} from "./personal-recovery-crypto";
import { TenancyService } from "./tenancy.service";

@Injectable({ providedIn: "root" })
export class PersonalRecoveryService {
  private readonly api = inject(ApiService);
  private readonly keys = inject(KeyService);
  private readonly tenancy = inject(TenancyService);
  private readonly accounts = inject(AccountService);
  private readonly kdfConfigs = inject(KdfConfigService);

  async prepare(context: RecoveryContext & { userId: UserId }) {
    const userKey = await firstValueFrom(this.keys.userKey$(context.userId));
    if (!userKey) {
      throw new Error("Unlock your vault before creating a recovery kit");
    }
    const privateKey = await firstValueFrom(this.keys.userPrivateKey$(context.userId));
    // toEncoded may return the live key for legacy keys: never wipe that buffer.
    // Decode the existing serialization directly into an owned temporary copy.
    const copy = Uint8Array.from(atob(userKey.keyB64), (char) => char.charCodeAt(0));
    return createPersonalRecovery(
      copy,
      context,
      privateKey ? new Uint8Array(privateKey) : undefined,
    );
  }

  /** The server requires the current master password hash to store the kit's reset proof. */
  async save(
    payload: PersonalRecoveryPayload,
    userId: UserId,
    masterPasswordHash: string,
  ): Promise<void> {
    await this.api.send(
      "PUT",
      "/tenancy/recovery/personal",
      { ...payload, masterPasswordHash },
      userId,
      true,
    );
    this.tenancy.refresh();
  }

  async verify(secret: string, context: RecoveryContext & { userId: UserId }): Promise<boolean> {
    const bundle: unknown = await this.api.send(
      "GET",
      "/tenancy/recovery/personal",
      null,
      context.userId,
      true,
    );
    const opened = await openPersonalRecovery(bundle, secret, context);
    try {
      const current = await firstValueFrom(this.keys.userKey$(context.userId));
      if (!current) {
        throw new Error("Unlock your vault to test the current recovery kit");
      }
      // Compare with the current vault key too: a kit can become stale after user-key rotation.
      const expected = Uint8Array.from(atob(current.keyB64), (char) => char.charCodeAt(0));
      try {
        return (
          expected.length === opened.userKey.length &&
          expected.every((byte, index) => byte === opened.userKey[index])
        );
      } finally {
        expected.fill(0);
      }
    } finally {
      opened.userKey.fill(0);
      opened.privateKey?.fill(0);
    }
  }

  /**
   * Sets a new master password for a signed-in, locked account that holds its kit: the kit
   * unwraps the user key in the browser, which is rewrapped with the new master key. The
   * server sees only the kit's proof, the new password hash and the rewrapped key. The cached
   * key is now stale, so the caller signs the account out.
   */
  async resetMasterPassword(secret: string, newPassword: string, userId: UserId): Promise<void> {
    const account = (await firstValueFrom(this.accounts.accounts$))[userId];
    const kdf = await firstValueFrom(this.kdfConfigs.getKdfConfig$(userId));
    if (!account || !kdf) {
      throw new Error("Sign in again before resetting your master password");
    }
    const status = (await this.api.send("GET", "/tenancy/status", null, userId, true)) as {
      tenantId?: unknown;
    };
    if (typeof status?.tenantId !== "string") {
      throw new Error("Recovery kits are not available on this server");
    }
    const bundle: unknown = await this.api.send(
      "GET",
      "/tenancy/recovery/personal",
      null,
      userId,
      true,
    );
    const opened = await openPersonalRecovery(bundle, secret, {
      userId,
      tenantId: status.tenantId,
    });
    // Salt as MasterPasswordService.emailToSalt.
    const salt = account.email.toLowerCase().trim();
    const masterKey = PureCrypto.derive_kdf_material(
      new TextEncoder().encode(newPassword),
      new TextEncoder().encode(salt),
      kdf.toSdkConfig(),
    ) as Uint8Array<ArrayBuffer>;
    try {
      const key = PureCrypto.encrypt_user_key_with_master_password(
        opened.userKey,
        newPassword,
        salt,
        kdf.toSdkConfig(),
      );
      await this.api.send(
        "POST",
        "/tenancy/recovery/personal/reset",
        {
          recoveryAuth: opened.recoveryAuth,
          newMasterPasswordHash: await serverAuthorizationHash(masterKey, newPassword),
          key,
        },
        userId,
        false,
      );
    } finally {
      masterKey.fill(0);
      opened.userKey.fill(0);
      opened.privateKey?.fill(0);
    }
  }

  async revoke(userId: UserId, masterPasswordHash: string): Promise<void> {
    await this.api.send(
      "DELETE",
      "/tenancy/recovery/personal",
      { masterPasswordHash },
      userId,
      false,
    );
    this.tenancy.refresh();
  }
}

/** The server authorization hash, as `HashPurpose.ServerAuthorization`: one PBKDF2 round. */
async function serverAuthorizationHash(
  masterKey: Uint8Array<ArrayBuffer>,
  password: string,
): Promise<string> {
  const material = await crypto.subtle.importKey("raw", masterKey, "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(password), iterations: 1 },
    material,
    256,
  );
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}
