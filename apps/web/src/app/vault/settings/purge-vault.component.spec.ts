import { signal } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import { mock, MockProxy } from "jest-mock-extended";

import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { UserVerificationService } from "@bitwarden/common/auth/abstractions/user-verification/user-verification.service.abstraction";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { ValidationService as ValidationServiceAbstraction } from "@bitwarden/common/platform/abstractions/validation.service";
import { ValidationService } from "@bitwarden/common/platform/services/validation.service";
import { SyncService } from "@bitwarden/common/platform/sync";
import { DIALOG_DATA, DialogRef, ToastService } from "@bitwarden/components";

import { TenancyService, TenancyState } from "../../tenancy/tenancy.service";
import { recoveryUserId as userId, tenancyStatus } from "../../tenancy/tenancy.spec-util";

import { PurgeVaultComponent } from "./purge-vault.component";

describe("PurgeVaultComponent", () => {
  let fixture: ComponentFixture<PurgeVaultComponent>;
  let api: MockProxy<ApiService>;
  let verification: MockProxy<UserVerificationService>;
  let platform: MockProxy<PlatformUtilsService>;
  const tenancy = signal<TenancyState>({ kind: "unsupported", userId });
  const field = () => fixture.nativeElement.querySelector("app-user-verification");

  beforeEach(async () => {
    api = mock<ApiService>();
    verification = mock<UserVerificationService>();
    platform = mock<PlatformUtilsService>();
    tenancy.set({ kind: "unsupported", userId });
    // The dialog watches its scroll position; jsdom has no IntersectionObserver.
    global.IntersectionObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    await TestBed.configureTestingModule({
      imports: [PurgeVaultComponent],
      providers: [
        { provide: DIALOG_DATA, useValue: null },
        { provide: DialogRef, useValue: mock<DialogRef>() },
        { provide: ApiService, useValue: api },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: PlatformUtilsService, useValue: platform },
        {
          provide: ValidationServiceAbstraction,
          useValue: new ValidationService({ t: (key: string) => key } as I18nService, platform),
        },
        { provide: UserVerificationService, useValue: verification },
        provideRouter([]),
        { provide: SyncService, useValue: mock<SyncService>() },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: TenancyService, useValue: { state: tenancy } },
      ],
    }).compileComponents();
    jest.spyOn(TestBed.inject(Router), "navigate").mockResolvedValue(true);
    fixture = TestBed.createComponent(PurgeVaultComponent);
    fixture.detectChanges();
  });

  it("sends the master password or code on a self-hosted server", async () => {
    const request = { masterPasswordHash: "hash" } as any;
    verification.buildRequest.mockResolvedValue(request);
    expect(field()).not.toBeNull();
    await fixture.componentInstance.submit();
    expect(api.postPurgeCiphers).toHaveBeenCalledWith(request, null);
  });

  it("asks for neither on a hosted server", async () => {
    tenancy.set({ kind: "ready", userId, status: tenancyStatus });
    fixture.detectChanges();
    expect(field()).toBeNull();
    await fixture.componentInstance.submit();
    expect(verification.buildRequest).not.toHaveBeenCalled();
    expect(api.postPurgeCiphers).toHaveBeenCalledWith({}, null);
  });

  it.each([
    ["nothing for a cancelled confirmation", "step_up_cancelled", 0],
    ["one message for a real error", undefined, 1],
  ])("shows %s", async (_, ky_error, shown) => {
    tenancy.set({ kind: "ready", userId, status: tenancyStatus });
    fixture.detectChanges();
    api.postPurgeCiphers.mockRejectedValue(
      new ErrorResponse({ message: "No.", validationErrors: { "": ["No."] }, ky_error }, 400),
    );
    fixture.nativeElement.querySelector("button[type=submit]").click();
    await fixture.whenStable();
    expect(api.postPurgeCiphers).toHaveBeenCalledTimes(1);
    expect(platform.showToast).toHaveBeenCalledTimes(shown);
    expect(TestBed.inject(ToastService).showToast).not.toHaveBeenCalled();
  });
});
