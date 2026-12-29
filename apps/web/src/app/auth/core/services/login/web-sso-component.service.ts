import { Injectable, Injector, inject } from "@angular/core";

import { DefaultSsoComponentService, SsoComponentService } from "@bitwarden/auth/angular";
import { AuthResult } from "@bitwarden/common/auth/models/domain/auth-result";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";

import { HostedSignInService } from "../../../../tenancy/hosted-sign-in.service";
import { VaultKeyringService } from "../../../../tenancy/keyring/vault-keyring.service";

/**
 * This service is used to handle the SSO login process for the web client.
 */
@Injectable()
export class WebSsoComponentService
  extends DefaultSsoComponentService
  implements SsoComponentService
{
  constructor(private i18nService: I18nService) {
    super();
  }

  private readonly injector = inject(Injector);

  keyringAuthorizeUrl =
    KY_BRAND.id === "krotri"
      ? (url: string) => this.injector.get(VaultKeyringService).authorizeUrl(url)
      : undefined;

  hostedLogIn =
    KY_BRAND.id === "krotri"
      ? (attempt: () => Promise<AuthResult>) =>
          this.injector.get(HostedSignInService).logIn(attempt)
      : undefined;

  setDocumentCookies() {
    document.cookie = `ssoHandOffMessage=${this.i18nService.t("ssoHandOff")};SameSite=strict`;
  }
}
