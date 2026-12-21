import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { mock } from "jest-mock-extended";
import { BehaviorSubject } from "rxjs";

import { LogoutService } from "@bitwarden/auth/common";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { SideNavService } from "@bitwarden/components";

import { KyContentFooterComponent, KySidebarFooterComponent } from "./ky-sidebar-footer.component";

// ky-ui: the licence line closes the sidebar's account footer; the main column's legal footer
// carries no licence or copyright (owner, 21 Dec 2026).
describe("Ky shell footers", () => {
  const licence = `© ${new Date().getFullYear()} · GPL-3.0 License`;

  beforeEach(async () => {
    const platformUtils = mock<PlatformUtilsService>();
    platformUtils.getApplicationVersion.mockResolvedValue("2026.12.0");
    const i18n = mock<I18nService>();
    i18n.t.mockImplementation((key: string) => key);
    const accounts = mock<AccountService>();
    Object.defineProperty(accounts, "activeAccount$", {
      value: new BehaviorSubject({ id: "user", email: "gallery@example.com", name: "Gallery" }),
    });
    await TestBed.configureTestingModule({
      imports: [KySidebarFooterComponent, KyContentFooterComponent],
      providers: [
        provideRouter([]),
        { provide: AccountService, useValue: accounts },
        { provide: LogoutService, useValue: mock<LogoutService>() },
        { provide: SideNavService, useValue: mock<SideNavService>() },
        { provide: PlatformUtilsService, useValue: platformUtils },
        { provide: I18nService, useValue: i18n },
      ],
    }).compileComponents();
  });

  it("puts the licence line under the account block in the sidebar", async () => {
    const fixture = TestBed.createComponent(KySidebarFooterComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const foot: HTMLElement = fixture.nativeElement.querySelector(".ky-sidebar-foot");
    const user = foot.querySelector(".ky-user");
    const link = foot.querySelector<HTMLButtonElement>("footer .ky-license-link");
    expect(user).not.toBeNull();
    expect(link?.type).toBe("button");
    expect(link?.textContent?.trim()).toBe(licence);
    expect(user!.compareDocumentPosition(link!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("ends the main column with the legal footer and no licence", () => {
    const fixture = TestBed.createComponent(KyContentFooterComponent);
    fixture.detectChanges();
    const foot: HTMLElement = fixture.nativeElement.querySelector("footer.ky-content-foot");
    expect(foot.lastElementChild?.tagName.toLowerCase()).toBe("ky-legal-footer");
    expect(foot.querySelector(".ky-legal-line")).not.toBeNull();
    expect(foot.querySelector(".ky-license-link")).toBeNull();
    expect(foot.textContent).not.toMatch(/©|GPL/);
  });
});
