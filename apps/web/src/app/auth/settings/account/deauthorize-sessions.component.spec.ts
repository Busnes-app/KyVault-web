import { signal } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { FormBuilder, ReactiveFormsModule } from "@angular/forms";
import mock, { MockProxy } from "jest-mock-extended/lib/Mock";

import { LogoutService } from "@bitwarden/auth/common";
import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { UserVerificationService } from "@bitwarden/common/auth/abstractions/user-verification/user-verification.service.abstraction";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { FakeAccountService, mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { ToastService } from "@bitwarden/components";
import { DeauthorizeSessionsComponent } from "@bitwarden/web-vault/app/auth/settings/account/deauthorize-sessions.component";
import { SharedModule } from "@bitwarden/web-vault/app/shared";
import { TenancyService, TenancyState } from "@bitwarden/web-vault/app/tenancy/tenancy.service";
import { tenancyStatus } from "@bitwarden/web-vault/app/tenancy/tenancy.spec-util";

describe("DeauthorizeSessionsComponent", () => {
  const userId = "UserId" as UserId;

  let component: DeauthorizeSessionsComponent;
  let fixture: ComponentFixture<DeauthorizeSessionsComponent>;

  let apiService: MockProxy<ApiService>;
  let userVerificationService: MockProxy<UserVerificationService>;
  let logoutService: MockProxy<LogoutService>;
  let accountService: FakeAccountService;
  let logService: MockProxy<LogService>;
  let toastService: MockProxy<ToastService>;
  const tenancy = signal<TenancyState>({ kind: "unsupported", userId });

  beforeEach(async () => {
    apiService = mock<ApiService>();
    userVerificationService = mock<UserVerificationService>();
    logoutService = mock<LogoutService>();
    accountService = mockAccountServiceWith(userId);
    logService = mock<LogService>();
    toastService = mock<ToastService>();
    tenancy.set({ kind: "unsupported", userId });

    await TestBed.configureTestingModule({
      imports: [ReactiveFormsModule, SharedModule, DeauthorizeSessionsComponent],
      providers: [
        { provide: ApiService, useValue: apiService },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: FormBuilder, useClass: FormBuilder },
        { provide: UserVerificationService, useValue: userVerificationService },
        { provide: LogoutService, useValue: logoutService },
        { provide: AccountService, useValue: accountService },
        { provide: LogService, useValue: logService },
        { provide: ToastService, useValue: toastService },
        { provide: TenancyService, useValue: { state: tenancy } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(DeauthorizeSessionsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  describe("submit", () => {
    beforeEach(() => {
      userVerificationService.buildRequest.mockResolvedValue({} as any);
      apiService.postSecurityStamp.mockResolvedValue(undefined);
      logoutService.logout.mockResolvedValue(undefined);
    });

    it("posts the security stamp with the built verification request", async () => {
      await component.submit();

      expect(userVerificationService.buildRequest).toHaveBeenCalled();
      expect(apiService.postSecurityStamp).toHaveBeenCalled();
    });

    it("stays signed in and shows nothing when the confirmation is cancelled", async () => {
      tenancy.set({ kind: "ready", userId, status: tenancyStatus });
      apiService.postSecurityStamp.mockRejectedValue(
        new ErrorResponse({ message: "No.", ky_error: "step_up_cancelled" }, 400),
      );

      await component.submit();

      expect(logService.error).not.toHaveBeenCalled();
      expect(toastService.showToast).not.toHaveBeenCalled();
      expect(logoutService.logout).not.toHaveBeenCalled();
    });

    it("logs out the active user with the deauthorizedSessions reason", async () => {
      await component.submit();

      expect(logoutService.logout).toHaveBeenCalledWith(userId, "deauthorizedSessions");
    });

    it("swallows errors and logs them without invoking logout", async () => {
      const error = new Error("boom");
      apiService.postSecurityStamp.mockRejectedValue(error);

      await component.submit();

      expect(logService.error).toHaveBeenCalledWith(error);
      expect(logoutService.logout).not.toHaveBeenCalled();
    });

    it("asks for no password on a hosted server, and shows why it failed", async () => {
      const field = "app-user-verification-form-input";
      expect(fixture.nativeElement.querySelector(field)).not.toBeNull();
      tenancy.set({ kind: "ready", userId, status: tenancyStatus });
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector(field)).toBeNull();

      await component.submit();
      expect(userVerificationService.buildRequest).not.toHaveBeenCalled();
      expect(apiService.postSecurityStamp).toHaveBeenCalledWith({});
      expect(logoutService.logout).toHaveBeenCalledTimes(1);

      const refused = new Error("not confirmed");
      apiService.postSecurityStamp.mockRejectedValue(refused);
      await expect(component.submit()).rejects.toBe(refused);
      expect(logoutService.logout).toHaveBeenCalledTimes(1);
    });
  });
});
