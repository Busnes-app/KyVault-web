import { ComponentFixture, TestBed } from "@angular/core/testing";
import { ActivatedRoute, Params, provideRouter, Router } from "@angular/router";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import {
  LoginEmailServiceAbstraction,
  LoginStrategyServiceAbstraction,
  LoginSuccessHandlerService,
  UserDecryptionOptionsServiceAbstraction,
} from "@bitwarden/auth/common";
import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { OrgDomainApiServiceAbstraction } from "@bitwarden/common/admin-console/abstractions/organization-domain/org-domain-api.service.abstraction";
import { InternalPolicyService } from "@bitwarden/common/admin-console/abstractions/policy/policy.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { DevicesApiServiceAbstraction } from "@bitwarden/common/auth/abstractions/devices-api.service.abstraction";
import { SsoLoginServiceAbstraction } from "@bitwarden/common/auth/abstractions/sso-login.service.abstraction";
import { AuthResult } from "@bitwarden/common/auth/models/domain/auth-result";
import { SsoPreValidateResponse } from "@bitwarden/common/auth/models/response/sso-pre-validate.response";
import { OrganizationInviteService } from "@bitwarden/common/auth/organization-invite";
import { PasswordPreloginService } from "@bitwarden/common/auth/password-prelogin";
import { ClientType } from "@bitwarden/common/enums";
import { KeyConnectorService } from "@bitwarden/common/key-management/key-connector/abstractions/key-connector.service";
import { InternalMasterPasswordServiceAbstraction } from "@bitwarden/common/key-management/master-password/abstractions/master-password.service.abstraction";
import { AppIdService } from "@bitwarden/common/platform/abstractions/app-id.service";
import { BroadcasterService } from "@bitwarden/common/platform/abstractions/broadcaster.service";
import { EnvironmentService } from "@bitwarden/common/platform/abstractions/environment.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { MessagingService } from "@bitwarden/common/platform/abstractions/messaging.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { DefaultServerSettingsService } from "@bitwarden/common/platform/services/default-server-settings.service";
import { PasswordStrengthServiceAbstraction } from "@bitwarden/common/tools/password-strength";
// eslint-disable-next-line no-restricted-imports
import { AnonLayoutWrapperDataService, ToastService } from "@bitwarden/components";
import { PasswordGenerationServiceAbstraction } from "@bitwarden/generator-legacy";
// eslint-disable-next-line no-restricted-imports
import { CryptoFunctionService } from "@bitwarden/legacy-crypto";

import { LoginComponentService } from "../login/login-component.service";
import { LoginSecondaryContentComponent } from "../login/login-secondary-content.component";
import { LoginComponent } from "../login/login.component";

import { HOSTED_SSO_IDENTIFIER, HOSTED_SSO_ONLY } from "./hosted-sso";
import { SsoComponentService } from "./sso-component.service";
import { SsoComponent } from "./sso.component";

function asBrand<T>(brand: string | undefined, load: () => T): T {
  const saved = process.env.KY_BRAND;
  let mod!: T;
  try {
    if (brand === undefined) {
      delete process.env.KY_BRAND;
    } else {
      process.env.KY_BRAND = brand;
    }
    jest.isolateModules(() => {
      mod = load();
    });
  } finally {
    if (saved === undefined) {
      delete process.env.KY_BRAND;
    } else {
      process.env.KY_BRAND = saved;
    }
  }
  return mod;
}

describe("Hosted Krotri SSO-first flow", () => {
  describe("HOSTED_SSO_ONLY token factory", () => {
    it.each([
      [undefined, false],
      ["ky", false],
      ["krotri", true],
    ])("KY_BRAND=%s sets HOSTED_SSO_ONLY=%s", (brand, expected) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = asBrand(brand, () => require("./hosted-sso"));
      TestBed.resetTestingModule();
      expect(TestBed.inject(mod.HOSTED_SSO_ONLY)).toBe(expected);
    });
  });

  describe("LoginComponent", () => {
    function setupLogin(hostedSsoOnly: boolean, queryParams: Params = {}) {
      const env = {
        getWebVaultUrl: () => "https://vault.staging.krotri.app",
      } as any;
      const environmentService = mock<EnvironmentService>();
      environmentService.environment$ = new BehaviorSubject(env);
      environmentService.globalEnvironment$ = new BehaviorSubject(env);

      const ssoLoginService = mock<SsoLoginServiceAbstraction>();
      ssoLoginService.ssoRequiredCache$ = of([]);

      const loginEmailService = mock<LoginEmailServiceAbstraction>();
      loginEmailService.loginEmail$ = of(null);
      loginEmailService.rememberedEmail$ = of(null);

      const platformUtilsService = mock<PlatformUtilsService>();
      platformUtilsService.getClientType.mockReturnValue(ClientType.Web);

      const i18nService = mock<I18nService>();
      i18nService.t.mockImplementation((key: string) => key);

      const organizationInviteService = mock<OrganizationInviteService>();
      organizationInviteService.getOpenOrgInvite.mockResolvedValue(null);

      TestBed.configureTestingModule({
        imports: [LoginComponent],
        providers: [
          provideRouter([]),
          { provide: HOSTED_SSO_ONLY, useValue: hostedSsoOnly },
          { provide: ActivatedRoute, useValue: { queryParams: of(queryParams) } },
          { provide: AnonLayoutWrapperDataService, useValue: mock<AnonLayoutWrapperDataService>() },
          { provide: AppIdService, useValue: mock<AppIdService>() },
          { provide: BroadcasterService, useValue: mock<BroadcasterService>() },
          { provide: DevicesApiServiceAbstraction, useValue: mock<DevicesApiServiceAbstraction>() },
          { provide: I18nService, useValue: i18nService },
          { provide: LoginEmailServiceAbstraction, useValue: loginEmailService },
          { provide: LoginComponentService, useValue: mock<LoginComponentService>() },
          {
            provide: LoginStrategyServiceAbstraction,
            useValue: mock<LoginStrategyServiceAbstraction>(),
          },
          { provide: MessagingService, useValue: mock<MessagingService>() },
          {
            provide: PasswordStrengthServiceAbstraction,
            useValue: mock<PasswordStrengthServiceAbstraction>(),
          },
          { provide: PlatformUtilsService, useValue: platformUtilsService },
          { provide: InternalPolicyService, useValue: mock<InternalPolicyService>() },
          { provide: ToastService, useValue: mock<ToastService>() },
          { provide: LogService, useValue: mock<LogService>() },
          { provide: ValidationService, useValue: mock<ValidationService>() },
          { provide: LoginSuccessHandlerService, useValue: mock<LoginSuccessHandlerService>() },
          { provide: SsoLoginServiceAbstraction, useValue: ssoLoginService },
          { provide: EnvironmentService, useValue: environmentService },
          { provide: PasswordPreloginService, useValue: mock<PasswordPreloginService>() },
          { provide: OrganizationInviteService, useValue: organizationInviteService },
        ],
      });

      const router = TestBed.inject(Router);
      jest.spyOn(router, "navigate").mockResolvedValue(true);
      const fixture: ComponentFixture<LoginComponent> = TestBed.createComponent(LoginComponent);
      return { fixture, router };
    }

    it("redirects /#/login straight to SSO with the fake identifier on Krotri hosted", async () => {
      const { fixture, router } = setupLogin(true);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(router.navigate).toHaveBeenCalledWith(["/sso"], {
        queryParams: { identifier: HOSTED_SSO_IDENTIFIER },
        replaceUrl: true,
      });
      expect(fixture.nativeElement.querySelector('picture img[alt=""]')?.getAttribute("src")).toBe(
        "images/krotri-loader.svg",
      );
      expect(fixture.nativeElement.querySelector('[data-testid="login-email-input"]')).toBeNull();
      expect(
        fixture.nativeElement.querySelector('[data-testid="login-master-password-input"]'),
      ).toBeNull();
    });

    it("breaks any redirect loop on sso_failed=1 and shows retry without email or password inputs", async () => {
      const { fixture, router } = setupLogin(true, { sso_failed: "1" });
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(router.navigate).not.toHaveBeenCalled();
      const button: HTMLButtonElement | null = fixture.nativeElement.querySelector(
        '[data-testid="hosted-sso-button"]',
      );
      expect(button).not.toBeNull();
      expect(fixture.nativeElement.querySelector('[data-testid="login-email-input"]')).toBeNull();

      button!.click();
      await fixture.whenStable();
      expect(router.navigate).toHaveBeenCalledWith(["/sso"], {
        queryParams: { identifier: HOSTED_SSO_IDENTIFIER },
        replaceUrl: true,
      });
    });

    it("stops on signed_out=1 without bouncing back into SSO", async () => {
      const { fixture, router } = setupLogin(true, { signed_out: "1" });
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(router.navigate).not.toHaveBeenCalled();
      expect(
        fixture.nativeElement.querySelector('[data-testid="hosted-sso-button"]'),
      ).not.toBeNull();
      expect(fixture.nativeElement.querySelector('[data-testid="login-email-input"]')).toBeNull();
    });

    it("keeps email-first login untouched in the Ky self-hosted build", async () => {
      const { fixture, router } = setupLogin(false);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(router.navigate).not.toHaveBeenCalled();
      expect(
        fixture.nativeElement.querySelector('[data-testid="login-email-input"]'),
      ).not.toBeNull();
      expect(fixture.nativeElement.querySelector('[data-testid="hosted-sso-login"]')).toBeNull();
    });
  });

  describe("LoginSecondaryContentComponent", () => {
    it("hides the Create account link on Krotri hosted", () => {
      const serverSettings = { isUserRegistrationDisabled$: of(false) };
      const i18nService = mock<I18nService>();
      i18nService.t.mockImplementation((key: string) => key);

      TestBed.configureTestingModule({
        imports: [LoginSecondaryContentComponent],
        providers: [
          { provide: HOSTED_SSO_ONLY, useValue: true },
          { provide: DefaultServerSettingsService, useValue: serverSettings },
          { provide: I18nService, useValue: i18nService },
          { provide: ActivatedRoute, useValue: { queryParams: of({}) } },
        ],
      });
      const fixture = TestBed.createComponent(LoginSecondaryContentComponent);
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelector('[data-testid="login-create-account-link"]'),
      ).toBeNull();
    });
  });

  describe("SsoComponent", () => {
    // The Ky build sets no hook; a test sets the Krotri keyring start.
    let keyringAuthorizeUrl: SsoComponentService["keyringAuthorizeUrl"];
    let hostedLogIn: SsoComponentService["hostedLogIn"];

    function setupSso(hostedSsoOnly: boolean, queryParams: Params = {}) {
      const router = mock<Router>();
      router.navigate.mockResolvedValue(true);

      const env = {
        getWebVaultUrl: () => "https://vault.staging.krotri.app",
        getIdentityUrl: () => "https://vault.staging.krotri.app/identity",
      } as any;
      const environmentService = mock<EnvironmentService>();
      environmentService.globalEnvironment$ = new BehaviorSubject(env);

      const apiService = mock<ApiService>();
      apiService.preValidateSso.mockResolvedValue({
        token: "preval-tok",
      } as SsoPreValidateResponse);

      const platformUtilsService = mock<PlatformUtilsService>();
      platformUtilsService.getClientType.mockReturnValue(ClientType.Web);

      const passwordGenerationService = mock<PasswordGenerationServiceAbstraction>();
      passwordGenerationService.generatePassword.mockResolvedValue("rand-verifier-value");

      const cryptoFunctionService = mock<CryptoFunctionService>();
      cryptoFunctionService.hash.mockResolvedValue(new Uint8Array([1, 2, 3]));

      const ssoLoginService = mock<SsoLoginServiceAbstraction>();
      ssoLoginService.getSsoEmail.mockResolvedValue(null);
      ssoLoginService.getOrganizationSsoIdentifier.mockResolvedValue(null);
      ssoLoginService.getCodeVerifier.mockResolvedValue("stored-verifier");
      ssoLoginService.getSsoState.mockResolvedValue("expected-state");

      const i18nService = mock<I18nService>();
      i18nService.t.mockImplementation((key: string) => key);

      TestBed.configureTestingModule({
        imports: [SsoComponent],
        providers: [
          { provide: HOSTED_SSO_ONLY, useValue: hostedSsoOnly },
          { provide: SsoLoginServiceAbstraction, useValue: ssoLoginService },
          {
            provide: LoginStrategyServiceAbstraction,
            useValue: mock<LoginStrategyServiceAbstraction>(),
          },
          { provide: Router, useValue: router },
          { provide: I18nService, useValue: i18nService },
          { provide: ActivatedRoute, useValue: { queryParams: of(queryParams) } },
          {
            provide: OrgDomainApiServiceAbstraction,
            useValue: mock<OrgDomainApiServiceAbstraction>(),
          },
          { provide: ValidationService, useValue: mock<ValidationService>() },
          { provide: PlatformUtilsService, useValue: platformUtilsService },
          { provide: ApiService, useValue: apiService },
          { provide: CryptoFunctionService, useValue: cryptoFunctionService },
          { provide: EnvironmentService, useValue: environmentService },
          { provide: PasswordGenerationServiceAbstraction, useValue: passwordGenerationService },
          { provide: LogService, useValue: mock<LogService>() },
          {
            provide: UserDecryptionOptionsServiceAbstraction,
            useValue: mock<UserDecryptionOptionsServiceAbstraction>(),
          },
          {
            provide: InternalMasterPasswordServiceAbstraction,
            useValue: mock<InternalMasterPasswordServiceAbstraction>(),
          },
          { provide: AccountService, useValue: mock<AccountService>() },
          { provide: ToastService, useValue: mock<ToastService>() },
          {
            provide: SsoComponentService,
            useValue: mock<SsoComponentService>({ keyringAuthorizeUrl, hostedLogIn }),
          },
          { provide: LoginSuccessHandlerService, useValue: mock<LoginSuccessHandlerService>() },
          { provide: KeyConnectorService, useValue: mock<KeyConnectorService>() },
        ],
      });

      const fixture = TestBed.createComponent(SsoComponent);
      return { fixture, router, apiService, platformUtilsService };
    }

    it("goes where the Krotri keyring start says, never to the stock GET authorize URL", async () => {
      keyringAuthorizeUrl = jest.fn(async (url: string) => {
        expect(url).toContain(`domain_hint=${encodeURIComponent(HOSTED_SSO_IDENTIFIER)}`);
        return "https://id.example/authorize?keyring_pk=pk";
      });
      const { fixture, platformUtilsService } = setupSso(true, {});
      fixture.detectChanges();
      await fixture.whenStable();

      expect(platformUtilsService.launchUri).toHaveBeenCalledWith(
        "https://id.example/authorize?keyring_pk=pk",
        { sameWindow: true },
      );
      keyringAuthorizeUrl = undefined;
    });

    it("auto-submits HOSTED_SSO_IDENTIFIER on direct /#/sso without showing an identifier box", async () => {
      const { fixture, apiService, platformUtilsService } = setupSso(true, {});
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(apiService.preValidateSso).toHaveBeenCalledWith(HOSTED_SSO_IDENTIFIER);
      expect(platformUtilsService.launchUri).toHaveBeenCalledWith(
        expect.stringContaining(`domain_hint=${encodeURIComponent(HOSTED_SSO_IDENTIFIER)}`),
        { sameWindow: true },
      );
      expect(fixture.nativeElement.querySelector('input[formcontrolname="identifier"]')).toBeNull();
      expect(
        fixture.nativeElement
          .querySelector('picture source[media="(prefers-reduced-motion: reduce)"]')
          ?.getAttribute("srcset"),
      ).toBe("images/krotri-still.svg");
    });

    it("forces HOSTED_SSO_IDENTIFIER even if another identifier query param is supplied", async () => {
      const { fixture, apiService } = setupSso(true, { identifier: "some-other-org" });
      fixture.detectChanges();
      await fixture.whenStable();

      expect(apiService.preValidateSso).toHaveBeenCalledWith(HOSTED_SSO_IDENTIFIER);
    });

    it("navigates to /#/login?sso_failed=1 when preValidateSso fails on Krotri hosted", async () => {
      const { fixture, router, apiService } = setupSso(true, {
        identifier: HOSTED_SSO_IDENTIFIER,
      });
      apiService.preValidateSso.mockRejectedValue(new Error("SSO disabled"));
      fixture.detectChanges();
      await fixture.whenStable();

      expect(router.navigate).toHaveBeenCalledWith(["/login"], {
        queryParams: { sso_failed: "1" },
        replaceUrl: true,
      });
    });

    it("navigates to /#/login?sso_failed=1 when IdP callback state does not match", async () => {
      const { fixture, router } = setupSso(true, { code: "abc", state: "wrong-state" });
      fixture.detectChanges();
      await fixture.whenStable();

      expect(router.navigate).toHaveBeenCalledWith(["/login"], {
        queryParams: { sso_failed: "1" },
        replaceUrl: true,
      });
    });

    describe("the token request", () => {
      const callback = { code: "abc", state: "expected-state" };
      const refused = new Error("refused");
      const failed = [["/login"], { queryParams: { sso_failed: "1" }, replaceUrl: true }];

      async function complete(hook: SsoComponentService["hostedLogIn"], hosted = true) {
        hostedLogIn = hook;
        const { fixture, router } = setupSso(hosted, callback);
        hostedLogIn = undefined;
        Object.assign(router, { routeReuseStrategy: {} });
        const logIn = jest.mocked(TestBed.inject(LoginStrategyServiceAbstraction).logIn);
        logIn.mockRejectedValue(refused);
        fixture.detectChanges();
        await fixture.whenStable();
        return { router, logIn };
      }

      it("goes to the login page when it is refused and there is no hook", async () => {
        const { router, logIn } = await complete(undefined);
        expect(logIn).toHaveBeenCalledTimes(1);
        expect(router.navigate).toHaveBeenCalledWith(...failed);
      });

      it("is the hook's to send, and again with the same code", async () => {
        const { router, logIn } = await complete(async (attempt) => {
          await expect(attempt()).rejects.toBe(refused);
          return attempt();
        });
        expect(logIn).toHaveBeenCalledTimes(2);
        expect(logIn.mock.calls[1][0]).toBe(logIn.mock.calls[0][0]);
        expect(router.navigate).toHaveBeenCalledWith(...failed);
      });

      it("goes nowhere when the hook has shown its own page", async () => {
        const { router } = await complete(async () => undefined);
        expect(router.navigate).not.toHaveBeenCalled();
        expect(TestBed.inject(LoginSuccessHandlerService).run).not.toHaveBeenCalled();
        expect(TestBed.inject(ToastService).showToast).not.toHaveBeenCalled();
      });

      it.each([
        ["the hook leaves it to the page", true, (attempt: () => Promise<AuthResult>) => attempt()],
        ["the build is self-hosted", false, undefined],
      ])("shows the reason in a toast when %s", async (_name, hosted, hook) => {
        await complete(hook, hosted);
        expect(TestBed.inject(ToastService).showToast).toHaveBeenCalledWith(
          expect.objectContaining({ variant: "error", message: refused.message }),
        );
      });
    });

    it("keeps the manual SSO identifier box in the Ky self-hosted build", async () => {
      const { fixture, apiService } = setupSso(false, {});
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(apiService.preValidateSso).not.toHaveBeenCalled();
      expect(
        fixture.nativeElement.querySelector('input[formcontrolname="identifier"]'),
      ).not.toBeNull();
    });
  });
});
