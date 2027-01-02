import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { mock } from "jest-mock-extended";

import { AnonLayoutWrapperDataService } from "@bitwarden/components";

import { HostedSignInComponent } from "./hosted-sign-in.component";
import { HostedSignInNotice, HostedSignInService } from "./hosted-sign-in.service";
import { KEYRING_ORIGIN } from "./keyring/vault-keyring.service";

describe("HostedSignInComponent", () => {
  const layout = mock<AnonLayoutWrapperDataService>();
  const leave = jest.fn();

  function open(kind: HostedSignInNotice) {
    jest.clearAllMocks();
    const notice = signal<HostedSignInNotice | null>(kind);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HostedSignInService, useValue: { notice, leave } },
        { provide: AnonLayoutWrapperDataService, useValue: layout },
        { provide: KEYRING_ORIGIN, useValue: "https://vault.krotri.test" },
      ],
    });
    const fixture = TestBed.createComponent(HostedSignInComponent);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const links = () => [...page.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    return { fixture, page, notice, links };
  }

  it("waits without anything to press, then offers to try again", () => {
    const { fixture, page, notice, links } = open("waiting");
    expect(page.querySelector("[role=status]")?.textContent).toContain("opens by itself");
    expect(links()).toEqual([]);
    notice.set("late");
    fixture.detectChanges();
    expect(page.querySelector("[role=alert]")?.textContent).toContain("longer than usual");
    expect(links()).toEqual(["/login"]);
    expect(layout.setAnonLayoutWrapperData).not.toHaveBeenCalled();
  });

  it("says that the address must be confirmed and links to the Krotri Account", () => {
    const { page, links } = open("unverified");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("isn't confirmed yet");
    expect(links()).toEqual(["https://id.krotri.test", "/login"]);
    expect(layout.setAnonLayoutWrapperData).toHaveBeenCalledWith({
      pageTitle: "Confirm your email address",
    });
  });

  it("says that the account has no access to Vault and whom to ask", () => {
    const { page, links } = open("no_access");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("Ask your administrator");
    expect(links()).toEqual(["/login", "https://id.krotri.test"]);
    expect(layout.setAnonLayoutWrapperData).toHaveBeenCalledWith({
      pageTitle: "You don't have access to Vault",
    });
  });

  it("says that the sign-in was cancelled and offers to try again", () => {
    const { page, links } = open("cancelled");
    expect(page.querySelector("[role=status]")?.textContent).toContain("You cancelled");
    expect(page.querySelector("[role=alert]")).toBeNull();
    expect(links()).toEqual(["/login"]);
    expect(layout.setAnonLayoutWrapperData).toHaveBeenCalledWith({
      pageTitle: "Sign-in cancelled",
    });
  });

  it("ends the sign-in when the page is left", () => {
    const { fixture } = open("waiting");
    expect(leave).not.toHaveBeenCalled();
    fixture.destroy();
    expect(leave).toHaveBeenCalledTimes(1);
  });
});
