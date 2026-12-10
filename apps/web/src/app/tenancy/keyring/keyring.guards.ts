import { inject } from "@angular/core";
import { CanActivateFn, Router } from "@angular/router";
import { firstValueFrom } from "rxjs";

import { unauthGuardFn } from "@bitwarden/angular/auth/guards";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";

import { EXPORT_ROUTE, activeExportOnly } from "../export-only";

import { START_KEY, VaultKeyringService } from "./vault-keyring.service";

export const KEYRING_ROUTE = "keyring-unlock";

/**
 * Krotri only. `always` (set-initial-password, which hosted mode never serves) or a keyring
 * sign-in that just landed (lock) goes to the keyring screen; export-only sessions to the export.
 */
export const keyringLandingGuard =
  (always: boolean): CanActivateFn =>
  async () => {
    if (KY_BRAND.id !== "krotri") {
      return true;
    }
    const router = inject(Router);
    if (await activeExportOnly()) {
      return router.createUrlTree(["/" + EXPORT_ROUTE]);
    }
    return always || inject(VaultKeyringService).pending()
      ? router.createUrlTree(["/" + KEYRING_ROUTE])
      : true;
  };

/** The keyring screen is for a signed-in, locked account. */
export const keyringScreenGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const account = await firstValueFrom(inject(AccountService).activeAccount$);
  if (KY_BRAND.id !== "krotri" || !account) {
    return router.createUrlTree(["/"]);
  }
  if (await activeExportOnly()) {
    return router.createUrlTree(["/" + EXPORT_ROUTE]);
  }
  const status = await firstValueFrom(inject(AuthService).authStatusFor$(account.id));
  return status === AuthenticationStatus.Locked || router.createUrlTree(["/"]);
};

/** `/sso` also serves a signed-in account that starts (lock, opt-in) or finishes a keyring sign-in. */
export const keyringSsoGuard: CanActivateFn = (route, state) => {
  const starting = sessionStorage.getItem(START_KEY) !== null;
  const finishing = route.queryParamMap.has("code") && inject(VaultKeyringService).pending();
  return KY_BRAND.id === "krotri" && (starting || finishing) ? true : unauthGuardFn()(route, state);
};
