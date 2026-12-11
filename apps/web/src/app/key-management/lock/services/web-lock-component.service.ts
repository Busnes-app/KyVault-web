import { Injector, inject } from "@angular/core";
import { combineLatest, defer, map, Observable } from "rxjs";

import { UserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";
import { UserId } from "@bitwarden/common/types/guid";
import { BiometricsStatus } from "@bitwarden/key-management";
import {
  LockComponentService,
  UnlockOptions,
  WebAuthnPrfUnlockService,
} from "@bitwarden/key-management-ui";

import { VaultKeyringService } from "../../../tenancy/keyring/vault-keyring.service";

/** How long the lock screen waits for the keyring wrap lookup before treating it as unknown. */
const WRAP_LOOKUP_MS = 5000;

export class WebLockComponentService implements LockComponentService {
  private readonly userDecryptionOptionsService = inject(UserDecryptionOptionsServiceAbstraction);
  private readonly webAuthnPrfUnlockService = inject(WebAuthnPrfUnlockService);
  private readonly injector = inject(Injector);
  private readonly keyring = () => this.injector.get(VaultKeyringService);

  // D6: a fresh Krotri Account sign-in, never a cached key.
  unlockWithKeyring = KY_BRAND.id === "krotri" ? () => this.keyring().signIn("fresh") : undefined;

  constructor() {}

  getBiometricsError(error: any): string | null {
    throw new Error(
      "Biometric unlock is not supported in the web app. See getAvailableUnlockOptions$",
    );
  }

  getPreviousUrl(): string | null {
    return null;
  }

  popOutBrowserExtension(): Promise<void> {
    throw new Error("Method not supported on this platform.");
  }

  closeBrowserExtensionPopout(): void {
    throw new Error("Method not supported on this platform.");
  }

  async isWindowVisible(): Promise<boolean> {
    throw new Error("Method not implemented.");
  }

  getBiometricsUnlockBtnText(): string {
    throw new Error(
      "Biometric unlock is not supported in the web app. See getAvailableUnlockOptions$",
    );
  }

  private async wrapState(userId: UserId): Promise<boolean | "unknown"> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<"unknown">((resolve) => {
      timer = setTimeout(() => resolve("unknown"), WRAP_LOOKUP_MS);
    });
    try {
      return await Promise.race([
        this.keyring()
          .storedWrap(userId)
          .then(
            (wrap) => wrap !== null,
            () => "unknown" as const,
          ),
        stalled,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  getAvailableUnlockOptions$(userId: UserId): Observable<UnlockOptions | null> {
    return combineLatest([
      this.userDecryptionOptionsService.userDecryptionOptionsById$(userId),
      defer(async () => {
        const available = await this.webAuthnPrfUnlockService.isPrfUnlockAvailable(userId);
        return { available };
      }),
      // Krotri: whether the account has a keyring wrap, or "unknown" when the lookup failed or
      // stalled, so a stalled connection never holds back the local unlock methods.
      defer(async (): Promise<boolean | "unknown" | undefined> =>
        KY_BRAND.id === "krotri" ? this.wrapState(userId) : undefined,
      ),
    ]).pipe(
      map(([userDecryptionOptions, prfUnlockInfo, wrap]) => {
        // A failed lookup (offline, a server error) must not log a keyring-only account out:
        // without a master password, keep the keyring option, which retries on use.
        const keyring =
          wrap === undefined
            ? undefined
            : {
                enabled:
                  wrap === true || (wrap === "unknown" && !userDecryptionOptions.hasMasterPassword),
              };
        const unlockOpts: UnlockOptions = {
          masterPassword: {
            enabled: userDecryptionOptions.hasMasterPassword,
          },
          pin: {
            enabled: false,
          },
          biometrics: {
            enabled: false,
            biometricsStatus: BiometricsStatus.PlatformUnsupported,
          },
          prf: {
            enabled: prfUnlockInfo.available,
          },
          ...(keyring ? { keyring } : {}),
        };
        return unlockOpts;
      }),
    );
  }
}
