import { InjectionToken } from "@angular/core";

import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";

// Single-IdP SSO identifier accepted by KyVault-backend in multi-tenant mode.
export const HOSTED_SSO_IDENTIFIER = "00000000-01DC-01DC-01DC-000000000000";

// Hosted Krotri builds go straight to SSO with no email, master-password or SSO-identifier prompt.
export const HOSTED_SSO_ONLY = new InjectionToken<boolean>("HOSTED_SSO_ONLY", {
  providedIn: "root",
  factory: () => KY_BRAND.id === "krotri",
});
