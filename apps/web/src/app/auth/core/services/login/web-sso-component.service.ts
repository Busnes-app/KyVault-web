import { Injectable, Injector, inject } from "@angular/core";

import { DefaultSsoComponentService, SsoComponentService } from "@bitwarden/auth/angular";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";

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

  setDocumentCookies() {
    document.cookie = `ssoHandOffMessage=${this.i18nService.t("ssoHandOff")};SameSite=strict`;
  }
}
