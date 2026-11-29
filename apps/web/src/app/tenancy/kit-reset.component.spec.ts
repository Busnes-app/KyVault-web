import { ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { LogoutService } from "@bitwarden/auth/common";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";

import { KitResetComponent } from "./kit-reset.component";
import { PersonalRecoveryService } from "./personal-recovery.service";
import { recoveryUserId } from "./tenancy.spec-util";

describe("KitResetComponent", () => {
  const recovery = mock<PersonalRecoveryService>();
  const logout = mock<LogoutService>();
  let fixture: ComponentFixture<KitResetComponent>;
  let component: KitResetComponent;

  beforeEach(async () => {
    jest.resetAllMocks();
    await TestBed.configureTestingModule({
      imports: [KitResetComponent],
      providers: [
        provideRouter([]),
        { provide: PersonalRecoveryService, useValue: recovery },
        { provide: LogoutService, useValue: logout },
        { provide: I18nService, useValue: mock<I18nService>() },
        {
          provide: AccountService,
          useValue: { activeAccount$: of({ id: recoveryUserId, email: "member@example.test" }) },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(KitResetComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  const submit = async (secret: string, password: string, confirm: string) => {
    component["form"].setValue({ secret, password, confirm });
    await component["reset"]();
    fixture.detectChanges();
  };

  it("checks the new password before opening the kit", async () => {
    await submit("kit-secret", "short", "short");
    await submit("kit-secret", "a long new master password", "another long password");
    expect(recovery.resetMasterPassword).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain("do not match");
  });

  it("resets, then signs out so the new key is fetched", async () => {
    const navigate = jest.spyOn(TestBed.inject(Router), "navigate").mockResolvedValue(true);
    await submit("kit-secret", "a long new master password", "a long new master password");
    expect(recovery.resetMasterPassword).toHaveBeenCalledWith(
      "kit-secret",
      "a long new master password",
      recoveryUserId,
    );
    expect(logout.logout).toHaveBeenCalledWith(recoveryUserId, "userInitiated");
    expect(navigate).toHaveBeenCalledWith(["/"]);
  });

  it("stays signed in and explains a failed reset", async () => {
    recovery.resetMasterPassword.mockRejectedValue(new Error("403"));
    await submit("wrong", "a long new master password", "a long new master password");
    expect(logout.logout).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain("was not reset");
  });

  it("tells the user to sign in again when sign-out fails after a reset", async () => {
    logout.logout.mockRejectedValue(new Error("storage"));
    await submit("kit-secret", "a long new master password", "a long new master password");
    const text = fixture.nativeElement.textContent;
    expect(text).toContain("Your master password was reset");
    expect(text).not.toContain("was not reset");
    expect(text).toContain("sign in again with your new master password");
  });
});
