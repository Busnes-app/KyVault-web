import { ComponentFixture, TestBed } from "@angular/core/testing";

import { KY_BRAND, KyBrandId, kyBrandFor } from "@bitwarden/common/platform/theming/ky-brand";

import { KyLegalFooterComponent } from "./ky-legal-footer.component";

// Each part's ky-* class; Angular may add others (ng-star-inserted) to conditional nodes.
const parts = (footer: HTMLElement) =>
  Array.from(footer.children).map((el) =>
    Array.from(el.classList).find((c) => c.startsWith("ky-")),
  );

// KY_BRAND is fixed per build; a mutable copy lets each test pick the flavour.
jest.mock("@bitwarden/common/platform/theming/ky-brand", () => {
  const actual = jest.requireActual("@bitwarden/common/platform/theming/ky-brand");
  return { ...actual, KY_BRAND: { ...actual.kyBrandFor("ky") } };
});

// Owner, 21 Dec 2026: EULA · Privacy Policy, then the operator line; no licence or copyright.
describe("KyLegalFooterComponent", () => {
  function render(id: KyBrandId): HTMLElement {
    Object.assign(KY_BRAND, kyBrandFor(id));
    const fixture: ComponentFixture<KyLegalFooterComponent> =
      TestBed.createComponent(KyLegalFooterComponent);
    fixture.detectChanges();
    return fixture.nativeElement.querySelector(".ky-legal-footer");
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [KyLegalFooterComponent] }).compileComponents();
  });

  it("ends the hosted Krotri build with the legal links, the operator line and the notice", () => {
    const footer = render("krotri");
    expect(parts(footer)).toEqual(["ky-legal-links", "ky-legal-line", "ky-code-notice"]);

    const links = Array.from(footer.querySelectorAll<HTMLAnchorElement>(".ky-legal-links a"));
    expect(links.map((a) => [a.textContent?.trim(), a.href])).toEqual([
      ["EULA", "https://krotri.com/eula.html"],
      ["Privacy Policy", "https://krotri.com/privacy.html"],
    ]);
    expect(links.every((a) => a.target === "_blank" && a.rel === "noopener noreferrer")).toBe(true);
    const divider = footer.querySelector(".ky-legal-links > span");
    expect(divider?.textContent).toBe("·");
    expect(divider?.getAttribute("aria-hidden")).toBe("true");

    // ky-ui keeps "Ky Technologies" together with a no-break space.
    expect(footer.querySelector(".ky-legal-line")?.textContent).toBe(
      "Krotri, built on Ky\u00a0Technologies.",
    );
    const notice = footer.querySelector(".ky-code-notice");
    expect(notice?.getAttribute("role")).toBe("note");
    expect(notice?.textContent?.trim()).toBe(
      "Code not verified: you're trusting Krotri's server for this page.",
    );
  });

  it("shows only the operator line in the self-hosted Ky build", () => {
    const footer = render("ky");
    expect(parts(footer)).toEqual(["ky-legal-line"]);
    expect(footer.textContent?.trim()).toBe("Built on Ky Technologies.");
  });

  it.each(["ky", "krotri"] as const)("carries no licence or copyright in the %s build", (id) => {
    const footer = render(id);
    expect(footer.querySelector(".ky-license-link, ky-about-trigger")).toBeNull();
    expect(footer.textContent).not.toMatch(/©|License|GPL/);
  });
});
