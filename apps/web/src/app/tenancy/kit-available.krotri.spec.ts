import { ChangeDetectionStrategy, Component, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { UserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";

import { SecurityComponent } from "../auth/settings/security/security.component";
import { HeaderModule } from "../layouts/header/header.module";

import { kitAvailableGuard } from "./kit-available";
import { TenancyService } from "./tenancy.service";
import { recoveryUserId, tenancyStatus } from "./tenancy.spec-util";
import { TenantStatusComponent } from "./tenant-status.component";

jest.mock("@bitwarden/common/platform/theming/ky-brand", () => {
  const actual = jest.requireActual("@bitwarden/common/platform/theming/ky-brand");
  return { ...actual, KY_BRAND: actual.kyBrandFor("krotri") };
});

@Component({ template: "", changeDetection: ChangeDetectionStrategy.OnPush })
class BlankComponent {}

@Component({
  selector: "app-header",
  template: "<ng-content /><ng-content select='[slot=tabs]' />",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class HeaderStubComponent {}

const KIT = "/settings/security/personal-recovery";

describe.each([
  ["with a master password", true],
  ["without a master password", false],
])("the Personal Recovery Kit in the hosted build, %s", (_name, hasMasterPassword) => {
  beforeEach(() => {
    const config = mock<ConfigService>();
    config.getFeatureFlag$.mockReturnValue(of(false));
    const i18n = mock<I18nService>();
    i18n.t.mockImplementation((key) => key);
    const state = { kind: "ready", userId: recoveryUserId, status: tenancyStatus };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: KIT.slice(1), canActivate: [kitAvailableGuard], component: BlankComponent },
          { path: "**", component: BlankComponent },
        ]),
        { provide: AccountService, useValue: { activeAccount$: of({ id: recoveryUserId }) } },
        {
          provide: UserDecryptionOptionsServiceAbstraction,
          useValue: { hasMasterPasswordById$: () => of(hasMasterPassword) },
        },
        { provide: ConfigService, useValue: config },
        { provide: I18nService, useValue: i18n },
        { provide: TenancyService, useValue: { state: signal(state) } },
      ],
    }).overrideComponent(SecurityComponent, {
      remove: { imports: [HeaderModule] },
      add: { imports: [HeaderStubComponent] },
    });
  });

  it("opens its page only when it can be used", async () => {
    const router = TestBed.inject(Router);
    await router.navigateByUrl(KIT);
    expect(router.url).toBe(hasMasterPassword ? KIT : "/settings/security");
  });

  it("shows its tab only when it can be used", async () => {
    const fixture = TestBed.createComponent(SecurityComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain("Krotri Account unlock");
    expect(text.includes("Personal Recovery Kit")).toBe(hasMasterPassword);
  });

  it("reminds of it only when it can be used", () => {
    const fixture = TestBed.createComponent(TenantStatusComponent);
    fixture.detectChanges();
    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain("org-123");
    expect(text.includes("Personal Recovery Kit")).toBe(hasMasterPassword);
  });
});
