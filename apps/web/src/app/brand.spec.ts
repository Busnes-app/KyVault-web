import { readFileSync } from "fs";
import { join } from "path";

const src = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");

// Loads a module as a KY_BRAND build would see it.
function asBuild<T>(brand: string | undefined, load: () => T): T {
  const saved = process.env.KY_BRAND;
  let mod!: T;
  try {
    if (brand === undefined) {
      delete process.env.KY_BRAND;
    } else {
      process.env.KY_BRAND = brand;
    }
    jest.isolateModules(() => {
      mod = load();
    });
  } finally {
    if (saved === undefined) {
      delete process.env.KY_BRAND;
    } else {
      process.env.KY_BRAND = saved;
    }
  }
  return mod;
}

// Source copy is the Ky (self-hosted) flavour; webpack.base.js rewrites it for KY_BRAND=krotri.
describe("KyVault display name", () => {
  it("names the installed web app KyVault in source", () => {
    const manifest = JSON.parse(src("manifest.json"));
    expect(manifest.name).toBe("KyVault");
    expect(manifest.short_name).toBe("KyVault");
    expect(src("index.html")).toContain('<link rel="stylesheet" href="css/vaultwarden.css" />');
  });

  it("leaves no Krotri in the English copy or the page shells", () => {
    for (const path of [
      "locales/en/messages.json",
      "index.html",
      "404.html",
      "connectors/duo-redirect.html",
      "images/logo.svg",
      "images/logo-white.svg",
    ]) {
      expect([path, src(path).includes("Krotri")]).toEqual([path, false]);
    }
  });

  it("keeps Bitwarden and Vaultwarden logos and names off the connector pages", () => {
    for (const path of [
      "connectors/redirect.html",
      "connectors/sso.html",
      "connectors/webauthn.html",
      "connectors/webauthn-fallback.html",
      "connectors/webauthn-mobile.html",
      "connectors/platform/proxy-cookie-redirect.html",
    ]) {
      const page = src(path);
      expect([path, /Bitwarden|logo-(dark|white)@2x|images\/icons\//.test(page)]).toEqual([
        path,
        false,
      ]);
    }
  });

  it("rewrites the Ky copy for a Krotri build (webpack KrotriBrandPlugin)", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { BRANDED_ASSET, krotriText } = require("../../brand.js");
    const assets = [
      "manifest.json",
      "index.html",
      "404.html",
      "connectors/duo-redirect.html",
      "connectors/sso.html",
      "connectors/webauthn-mobile.html",
      "images/logo.svg",
      "images/logo-white.svg",
      "images/kyvault-mark.svg",
      "images/icon-white.svg",
      "locales/en/messages.json",
    ];
    for (const path of assets) {
      expect([path, BRANDED_ASSET.test(path)]).toEqual([path, true]);
      const out: string = krotriText(path, src(path));
      expect([path, /\bKyVault\b/.test(out), /#bf3f18|#f5865f/i.test(out)]).toEqual([
        path,
        false,
        false,
      ]);
    }
    const manifest = JSON.parse(krotriText("manifest.json", src("manifest.json")));
    expect([manifest.name, manifest.short_name]).toEqual(["Krotri Vault", "Vault"]);
    expect(krotriText("index.html", src("index.html"))).toContain(
      "<title page-title>Krotri Vault</title>",
    );
    // Who runs the service is readable without JavaScript, in the Krotri build only.
    expect(src("index.html")).not.toMatch(/noscript|name="description"/);
    const index: string = krotriText("index.html", src("index.html"));
    const note = index.split("<noscript>")[1].split("</noscript>")[0];
    for (const part of [
      "Krotri is operated by busnes.app llc.",
      "https://krotri.com",
      "https://krotri.com/privacy.html",
      "mailto:support@krotri.com",
    ]) {
      expect(note).toContain(part);
    }
    expect(index).toMatch(/<meta name="description" content="Krotri Vault, [^"]+" \/>/);
    expect(index.indexOf("</noscript>")).toBeLessThan(index.indexOf("<app-root>"));
    const en = JSON.parse(krotriText("locales/en/messages.json", src("locales/en/messages.json")));
    expect(en.loginPageEmailEntryScreenTitle.message).toBe("Log in to Krotri Vault");
    // JavaScript is never rewritten: it carries KDF labels such as "KyVault personal recovery v1".
    expect(BRANDED_ASSET.test("app/main.js")).toBe(false);
  });

  it.each([
    [undefined, "KyVault", "Krotri Vault"],
    ["krotri", "Krotri Vault", "KyVault"],
  ])("KY_BRAND=%s logos say %s, never %s", (brand, own, foreign) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const svgs = asBuild(brand, () => require("@bitwarden/assets/svg"));
    for (const name of [
      "BitwardenLogo",
      "BitwardenIcon",
      "PasswordManagerLogo",
      "AdminConsoleLogo",
      "SideNavLogo",
      "BitwardenShield",
    ]) {
      const text: string = svgs[name].svg;
      expect([name, text.includes(own), text.includes(foreign)]).toEqual([name, true, false]);
    }
  });
});
