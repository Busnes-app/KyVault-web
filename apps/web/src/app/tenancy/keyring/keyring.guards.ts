import { inject } from "@angular/core";
import { CanActivateFn, Router } from "@angular/router";
import { firstValueFrom } from "rxjs";

import { unauthGuardFn } from "@bitwarden/angular/auth/guards";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { ForceSetPasswordReason } from "@bitwarden/common/auth/models/domain/force-set-password-reason";
import { MasterPasswordServiceAbstraction } from "@bitwarden/common/key-management/master-password/abstractions/master-password.service.abstraction";
import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";

import { EXPORT_ROUTE, activeExportOnly } from "../export-only";

import { KEYRING_SATISFIES, START_KEY, VaultKeyringService } from "./vault-keyring.service";

export const KEYRING_ROUTE = "keyring-unlock";

/**
 * Krotri only. `always` (set-initial-password) or a keyring sign-in that just landed (lock) goes
 * to the keyring screen; export-only sessions to the export. On set-initial-password the keyring
 * replaces only first-key setup: any other pending requirement (a weak or admin-reset password, a
 * TDE reason) gets the stock form.
 */
export const keyringLandingGuard =
  (always: boolean): CanActivateFn =>
  async () => {
    if (KY_BRAND.id !== "krotri") {
      return true;
    }
    // Every inject() before the first await: the injection context ends there (NG0203).
    const router = inject(Router);
    const keyring = inject(VaultKeyringService);
    const accounts = inject(AccountService);
    const masterPassword = inject(MasterPasswordServiceAbstraction);
    if (await activeExportOnly()) {
      return router.createUrlTree(["/" + EXPORT_ROUTE]);
    }
    if (always) {
      const account = await firstValueFrom(accounts.activeAccount$);
      const reason = account
        ? await firstValueFrom(masterPassword.forceSetPasswordReason$(account.id))
        : ForceSetPasswordReason.None;
      if (reason !== ForceSetPasswordReason.None && !KEYRING_SATISFIES.includes(reason)) {
        return true;
      }
    }
    return always || keyring.pending() ? router.createUrlTree(["/" + KEYRING_ROUTE]) : true;
  };

/**
 * The keyring screen is for a signed-in, locked account, or an unlocked one whose opt-in sign-in
 * just came back (the screen then confirms the master password and adds the wrap).
 */
export const keyringScreenGuard: CanActivateFn = async () => {
  const router = inject(Router);
  if (KY_BRAND.id !== "krotri") {
    return router.createUrlTree(["/"]);
  }
  const accounts = inject(AccountService);
  const auth = inject(AuthService);
  const optIn = inject(VaultKeyringService).pendingOptIn();
  const exportOnly = activeExportOnly(); // Injects too: called before the first await.
  const account = await firstValueFrom(accounts.activeAccount$);
  if (!account) {
    return router.createUrlTree(["/"]);
  }
  if (await exportOnly) {
    return router.createUrlTree(["/" + EXPORT_ROUTE]);
  }
  const status = await firstValueFrom(auth.authStatusFor$(account.id));
  const open =
    status === AuthenticationStatus.Locked || (optIn && status === AuthenticationStatus.Unlocked);
  return open || router.createUrlTree(["/"]);
};

/** `/sso` also serves a signed-in account that starts (lock, opt-in) or finishes a keyring sign-in. */
export const keyringSsoGuard: CanActivateFn = (route, state) => {
  const starting = sessionStorage.getItem(START_KEY) !== null;
  const finishing = route.queryParamMap.has("code") && inject(VaultKeyringService).pending();
  return KY_BRAND.id === "krotri" && (starting || finishing) ? true : unauthGuardFn()(route, state);
};
