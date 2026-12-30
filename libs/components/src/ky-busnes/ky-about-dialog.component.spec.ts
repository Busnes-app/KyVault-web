import { TestBed } from "@angular/core/testing";

import { KyAboutTriggerComponent, kySourceUrl } from "./ky-about-dialog.component";

describe("KyAboutTriggerComponent", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const before = process.env.KY_SOURCE_COMMIT;

  afterEach(() => {
    if (before === undefined) {
      delete process.env.KY_SOURCE_COMMIT;
    } else {
      process.env.KY_SOURCE_COMMIT = before;
    }
  });

  it("links to the source of the commit this build was made from", async () => {
    process.env.KY_SOURCE_COMMIT = commit;
    await TestBed.configureTestingModule({
      imports: [KyAboutTriggerComponent],
    }).compileComponents();
    const fixture = TestBed.createComponent(KyAboutTriggerComponent);
    fixture.detectChanges();
    const link: HTMLAnchorElement = fixture.nativeElement.querySelector(".ky-about-source");
    expect(link.textContent?.trim()).toBe("Source code");
    expect(link.href).toBe(`https://github.com/Busnes-app/KyVault-web/tree/${commit}`);
    expect([link.target, link.rel]).toEqual(["_blank", "noopener noreferrer"]);
  });

  it.each([undefined, ""])("links to the repository without a commit (%p)", (none) => {
    expect(kySourceUrl(none)).toBe("https://github.com/Busnes-app/KyVault-web");
  });
});
