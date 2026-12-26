import { ComponentFixture, TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { AuditService } from "@bitwarden/common/abstractions/audit.service";
import { PolicyService } from "@bitwarden/common/admin-console/abstractions/policy/policy.service.abstraction";
import { MasterPasswordServiceAbstraction } from "@bitwarden/common/key-management/master-password/abstractions/master-password.service.abstraction";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { KY_BRAND, KyBrandId, kyBrandFor } from "@bitwarden/common/platform/theming/ky-brand";
import { PasswordStrengthServiceAbstraction } from "@bitwarden/common/tools/password-strength";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
// eslint-disable-next-line no-restricted-imports
import { DialogService, ToastService } from "@bitwarden/components";
import { PasswordGenerationServiceAbstraction } from "@bitwarden/generator-legacy";
import { KdfConfigService } from "@bitwarden/key-management";
// eslint-disable-next-line no-restricted-imports
import { DEFAULT_KDF_CONFIG } from "@bitwarden/legacy-crypto";

import { InputPasswordComponent, InputPasswordFlow } from "./input-password.component";

// KY_BRAND is fixed per build; a mutable copy lets each test pick the flavour.
jest.mock("@bitwarden/common/platform/theming/ky-brand", () => {
  const actual = jest.requireActual("@bitwarden/common/platform/theming/ky-brand");
  return { ...actual, KY_BRAND: { ...actual.kyBrandFor("ky") } };
});

const password = "correct-horse-battery-staple";

describe("InputPasswordComponent password hint", () => {
  let fixture: ComponentFixture<InputPasswordComponent>;

  async function setUp(brand: KyBrandId, flow: InputPasswordFlow) {
    Object.assign(KY_BRAND, kyBrandFor(brand));
    const i18n = mock<I18nService>();
    i18n.t.mockImplementation((key) => key);
    const kdfConfig = mock<KdfConfigService>();
    kdfConfig.getKdfConfig$.mockReturnValue(of(DEFAULT_KDF_CONFIG));
    const masterPassword = mock<MasterPasswordServiceAbstraction>();
    masterPassword.saltForUser$.mockReturnValue(of("salt" as never));
    masterPassword.emailToSalt.mockReturnValue("salt" as never);
    const strength = mock<PasswordStrengthServiceAbstraction>();
    strength.getPasswordStrength.mockReturnValue({ score: 4 } as never);
    await TestBed.configureTestingModule({
      imports: [InputPasswordComponent],
      providers: [
        { provide: AuditService, useValue: mock<AuditService>() },
        { provide: CipherService, useValue: mock<CipherService>() },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: I18nService, useValue: i18n },
        { provide: KdfConfigService, useValue: kdfConfig },
        { provide: MasterPasswordServiceAbstraction, useValue: masterPassword },
        {
          provide: PasswordGenerationServiceAbstraction,
          useValue: mock<PasswordGenerationServiceAbstraction>(),
        },
        { provide: PasswordStrengthServiceAbstraction, useValue: strength },
        { provide: PlatformUtilsService, useValue: mock<PlatformUtilsService>() },
        { provide: PolicyService, useValue: mock<PolicyService>() },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: mock<ValidationService>() },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(InputPasswordComponent);
    fixture.componentRef.setInput("flow", flow);
    fixture.componentRef.setInput("email", "member@example.com");
    if (flow !== InputPasswordFlow.SetInitialPasswordAccountRegistration) {
      fixture.componentRef.setInput("userId", "user-1" as UserId);
    }
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const field = (name: string) =>
    fixture.nativeElement.querySelector(`[formcontrolname="${name}"]`) as HTMLInputElement | null;

  function type(name: string, value: string) {
    const input = field(name)!;
    input.value = value;
    input.dispatchEvent(new Event("input"));
  }

  async function submit() {
    if (field("currentPassword")) {
      type("currentPassword", "old-password-123");
    }
    type("newPassword", password);
    type("newPasswordConfirm", password);
    field("checkForBreaches")!.click();
    fixture.detectChanges();
    return await fixture.componentInstance.submit();
  }

  afterEach(() => TestBed.resetTestingModule());

  const flows = [
    ["account registration", InputPasswordFlow.SetInitialPasswordAccountRegistration],
    ["first password", InputPasswordFlow.SetInitialPasswordAuthedUser],
    ["password change", InputPasswordFlow.ChangePassword],
    [
      "password change with key rotation",
      InputPasswordFlow.ChangePasswordWithOptionalUserKeyRotation,
    ],
  ] as const;

  it.each(flows)("Krotri offers no hint and passes on none: %s", async (_, flow) => {
    await setUp("krotri", flow);
    expect(field("newPasswordHint")).toBeNull();
    expect(field("checkForBreaches")).not.toBeNull();
    const result = await submit();
    // An empty string, never undefined: the services that take the result insist on a value.
    expect(result).toMatchObject({ newPassword: password, newPasswordHint: "" });
  });

  it.each(flows)("Ky keeps the hint: %s", async (_, flow) => {
    await setUp("ky", flow);
    type("newPasswordHint", "the usual one");
    expect(await submit()).toMatchObject({
      newPassword: password,
      newPasswordHint: "the usual one",
    });
  });

  it("Ky still refuses a hint that is the password", async () => {
    await setUp("ky", InputPasswordFlow.ChangePassword);
    type("newPasswordHint", password);
    expect(await submit()).toBeUndefined();
  });
});
