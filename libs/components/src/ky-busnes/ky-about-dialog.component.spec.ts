import { TestBed } from "@angular/core/testing";

import {
  KyAboutTriggerComponent,
  kyServerSourceUrl,
  kySourceUrl,
} from "./ky-about-dialog.component";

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
    expect(link.textContent?.trim()).toBe("web vault");
    expect(link.href).toBe(`https://github.com/Busnes-app/KyVault-web/tree/${commit}`);
    expect([link.target, link.rel]).toEqual(["_blank", "noopener noreferrer"]);
  });

  describe("the server's source", () => {
    const serverLink = async (url: string | null | undefined) => {
      await TestBed.configureTestingModule({
        imports: [KyAboutTriggerComponent],
      }).compileComponents();
      const fixture = TestBed.createComponent(KyAboutTriggerComponent);
      fixture.componentRef.setInput("serverSourceUrl", url);
      fixture.detectChanges();
      const source: HTMLElement =
        fixture.nativeElement.querySelector(".ky-about-source").parentElement;
      return {
        link: source.querySelector<HTMLAnchorElement>(".ky-about-server-source"),
        text: source.textContent?.replace(/\s+/g, " ").trim(),
      };
    };

    it("is linked next to the web vault's", async () => {
      const url = "https://github.com/Busnes-app/KyVault-server/tree/1.38.0-ky.1";
      const { link, text } = await serverLink(url);
      expect(text).toBe("Source code: web vault · server");
      expect(link?.href).toBe(url);
      expect([link?.target, link?.rel]).toEqual(["_blank", "noopener noreferrer"]);
    });

    it.each([
      undefined,
      null,
      "",
      "not an address",
      "https://",
      "/relative",
      "http://example.com/source",
      "javascript:alert(1)",
      " JavaScript:alert(1)",
      "data:text/html,hello",
    ])("is left out for %p", async (url) => {
      const { link, text } = await serverLink(url);
      expect(link).toBeNull();
      expect(text).toBe("Source code: web vault");
    });

    it("never becomes markup", () => {
      expect(kyServerSourceUrl('https://example.com/"><b>x</b>')).toBe(
        "https://example.com/%22%3E%3Cb%3Ex%3C/b%3E",
      );
    });
  });

  it.each([undefined, ""])("links to the repository without a commit (%p)", (none) => {
    expect(kySourceUrl(none)).toBe("https://github.com/Busnes-app/KyVault-web");
  });
});
