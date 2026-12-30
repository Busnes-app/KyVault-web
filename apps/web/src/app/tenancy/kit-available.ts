import { inject } from "@angular/core";
import { CanActivateFn, Router } from "@angular/router";
import { Observable, firstValueFrom, of, switchMap } from "rxjs";

import { UserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getOptionalUserId } from "@bitwarden/common/auth/services/account.service";
import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";

/** D7: Krotri hides the Personal Recovery Kit from keyring-only accounts (no master password). */
export function kitAvailable$(): Observable<boolean> {
  if (KY_BRAND.id !== "krotri") {
    return of(true);
  }
  const decryption = inject(UserDecryptionOptionsServiceAbstraction);
  return inject(AccountService).activeAccount$.pipe(
    getOptionalUserId,
    // Signing out ends the account while a page that asks is still on screen.
    switchMap((id) => (id == null ? of(false) : decryption.hasMasterPasswordById$(id))),
  );
}

export const kitAvailableGuard: CanActivateFn = async () => {
  const router = inject(Router);
  return (await firstValueFrom(kitAvailable$())) || router.parseUrl("/settings/security");
};
