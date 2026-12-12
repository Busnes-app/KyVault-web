import { Injector, inject } from "@angular/core";
import { combineLatest, defer, Observable, switchMap } from "rxjs";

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

  private readonly inFlightWrap = new Map<
    UserId,
    { promise: Promise<boolean | "unknown">; deadline: number }
  >();

  private fetchWrap(userId: UserId): Promise<boolean | "unknown"> {
    const now = Date.now();
    const existing = this.inFlightWrap.get(userId);
    if (existing !== undefined && now < existing.deadline) {
      return existing.promise;
    }
    const entry = {
      deadline: now + WRAP_LOOKUP_MS,
      promise: this.keyring()
        .storedWrap(userId)
        .then(
          (wrap) => wrap !== null,
          () => "unknown" as const,
        ),
    };
    entry.promise = entry.promise.finally(() => {
      if (this.inFlightWrap.get(userId) === entry) {
        this.inFlightWrap.delete(userId);
      }
    });
    this.inFlightWrap.set(userId, entry);
    return entry.promise;
  }

  getAvailableUnlockOptions$(
    userId: UserId,
    { preferLocal = false } = {},
  ): Observable<UnlockOptions | null> {
    return combineLatest([
      this.userDecryptionOptionsService.userDecryptionOptionsById$(userId),
      defer(() => this.webAuthnPrfUnlockService.isPrfUnlockAvailable(userId)),
    ]).pipe(
      switchMap(
        ([userDecryptionOptions, prfAvailable]) =>
          new Observable<UnlockOptions | null>((subscriber) => {
            let active = true;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const emit = (wrap: boolean | "unknown" | undefined) => {
              if (!active) {
                return;
              }
              active = false;
              clearTimeout(timer);
              // A failed lookup (offline, a server error) must not log a keyring-only account out:
              // without a master password, keep the keyring option, which retries on use.
              const keyring =
                wrap === undefined
                  ? undefined
                  : {
                      enabled:
                        wrap === true ||
                        (wrap === "unknown" && !userDecryptionOptions.hasMasterPassword),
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
                  enabled: prfAvailable,
                },
                ...(keyring ? { keyring } : {}),
              };
              subscriber.next(unlockOpts);
              subscriber.complete();
            };

            if (KY_BRAND.id !== "krotri") {
              emit(undefined);
            } else if (preferLocal && userDecryptionOptions.hasMasterPassword) {
              // The web lock renders PRF inside its master-password panel, not as a standalone option.
              emit("unknown");
            } else {
              timer = setTimeout(() => emit("unknown"), WRAP_LOOKUP_MS);
              void this.fetchWrap(userId).then(emit);
            }

            return () => {
              active = false;
              clearTimeout(timer);
            };
          }),
      ),
    );
  }
}
