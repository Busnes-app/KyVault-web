import { AuthResult } from "@bitwarden/common/auth/models/domain/auth-result";
import { ClientType } from "@bitwarden/common/enums";

export type SsoClientType =
  ClientType.Web | ClientType.Browser | ClientType.Desktop | ClientType.Cli;

/**
 * Abstract class for SSO component services.
 */
export abstract class SsoComponentService {
  /**
   * Sets the cookies for the SSO component service.
   * Used to pass translation messages to the SSO connector page (apps/web/src/connectors/sso.ts) during the SSO handoff process.
   * See implementation in WebSsoComponentService for example usage.
   */
  setDocumentCookies?(): void;

  /**
   * Closes the window.
   */
  closeWindow?(): Promise<void>;

  /**
   * Hosted Krotri web vault: turns the stock GET authorize URL into the keyring POST start and
   * returns the checked KyIdentity URL to navigate to.
   */
  keyringAuthorizeUrl?(authorizeUrl: string): Promise<string>;

  /**
   * Hosted Krotri web vault: runs the token request, again while the organisation is still on its
   * way. `undefined` means a page of its own has told the person why they are not signed in.
   */
  hostedLogIn?(attempt: () => Promise<AuthResult>): Promise<AuthResult | undefined>;
}
