import { createHash } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";

import { kyBrandFor } from "./ky-brand";

const vendored = (file: string) => readFileSync(join(__dirname, "ky-ui", file));

// Loads ky-theme as a KY_BRAND build would see it.
function themeFor(brand: string | undefined): typeof import("./ky-theme") {
  const saved = process.env.KY_BRAND;
  let mod!: typeof import("./ky-theme");
  try {
    if (brand === undefined) {
      delete process.env.KY_BRAND;
    } else {
      process.env.KY_BRAND = brand;
    }
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      mod = require("./ky-theme");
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

describe("ky-ui brand source", () => {
  it("is ky-ui's release, byte for byte", () => {
    const manifest = JSON.parse(vendored("VERSION").toString());
    expect(manifest.version).toBe("0.21.1");
    expect(Object.keys(manifest.files).sort()).toEqual([
      "brand-krotri.json",
      "brand.json",
      "check-vendor.mjs",
      "keyring.d.ts",
      "keyring.js",
      "themes.js",
    ]);
    for (const [file, digest] of Object.entries(manifest.files)) {
      expect([file, createHash("sha256").update(vendored(file)).digest("hex")]).toEqual([
        file,
        digest,
      ]);
    }
  });

  it("keeps Heather equal to ky-ui's palette", () => {
    const src = vendored("themes.js")
      .toString()
      .replace(/^export /gm, "");
    const upstream = new Function(`${src}\nreturn THEME_PALETTES;`)();
    const { KY_THEME_PALETTES } = themeFor("krotri");
    for (const id of ["heather-light", "heather-dark"] as const) {
      const ours = KY_THEME_PALETTES[id];
      const theirs = upstream[id];
      for (const key of [
        "bg",
        "panel",
        "ink",
        "inkStrong",
        "accent",
        "accentSoft",
        "line",
        "glow",
        "sidebarStart",
        "sidebarEnd",
        "buttonText",
      ] as const) {
        expect([id, key, ours[key]]).toEqual([id, key, theirs[key]]);
      }
    }
  });
});

describe("KyVault build flavours", () => {
  it("names the Ky build KyVault with the technology line, no legal links and no notice", () => {
    expect(kyBrandFor("ky")).toEqual({
      id: "ky",
      name: "KyVault",
      fileStem: "KyVault",
      short: "KyVault",
      suite: "Ky",
      operatorLine: "Built on Ky Technologies.",
      // Self-hosted: the server is the user's own, so no "Code not verified" notice.
      codeNotice: undefined,
      legal: undefined,
      defaultTheme: "system",
      foreignNames: ["Krotri Vault"],
    });
  });

  it("names the Krotri build Krotri Vault with the operator line, legal links and notice", () => {
    expect(kyBrandFor("krotri")).toEqual({
      id: "krotri",
      name: "Krotri Vault",
      fileStem: "Krotri-Vault",
      short: "Vault",
      // ky-ui keeps "Ky Technologies" together with a no-break space.
      suite: "Krotri",
      operatorLine: "Krotri, built on Ky\u00a0Technologies.",
      // Hosted: shown on every page by the legal footer (owner, 21 Dec 2026).
      codeNotice: "Code not verified: you're trusting Krotri's server for this page.",
      legal: {
        eula: "https://krotri.com/eula.html",
        privacy: "https://krotri.com/privacy.html",
      },
      defaultTheme: "heather-pair",
      foreignNames: ["KyVault"],
    });
  });

  it.each([
    [undefined, "busnes", "heather", "#bf3f18", "#f5865f"],
    ["", "busnes", "heather", "#bf3f18", "#f5865f"],
    ["Krotri", "busnes", "heather", "#bf3f18", "#f5865f"],
    ["krotri", "heather", "busnes", "#5b4482", "#baa6e3"],
  ])("KY_BRAND=%s defaults to %s and never offers %s", (brand, own, foreign, light, dark) => {
    const theme = themeFor(brand);
    expect(theme.KY_DEFAULT_PAIR).toBe(`${own}-pair`);
    expect(theme.resolveKyThemeHalf("system", false).id).toBe(`${own}-light`);
    expect(theme.resolveKyThemeHalf("system", true).id).toBe(`${own}-dark`);
    expect(theme.KY_THEME_PALETTES[`${own as "busnes" | "heather"}-light`].accent).toBe(light);
    expect(theme.KY_THEME_PALETTES[`${own as "busnes" | "heather"}-dark`].accent).toBe(dark);
    expect(theme.KY_THEME_PAIRS).toHaveLength(6);
    expect(theme.KY_THEME_PAIRS.map((p) => p.id)).not.toContain(`${foreign}-pair`);
    expect(theme.KY_THEME_CATALOG.map((e) => e.id).join()).not.toContain(foreign);
    // A choice saved by the other build falls back to this build's default.
    expect(theme.canonicalKyThemeChoice(`${foreign}-dark`)).toBeUndefined();
    expect(theme.canonicalKyThemeChoice(`${foreign}-pair`)).toBeUndefined();
    expect(theme.resolveKyThemeHalf(`${foreign}-light`, true).id).toBe(`${own}-dark`);
    expect(theme.canonicalKyThemeChoice("dark")).toBe(`${own}-dark`);
    expect(theme.KY_THEME_CHOICE_GROUPS[0].choices[0].value).toBe("system");
  });

  it("keeps the Busnes values on Ky builds", () => {
    const p = themeFor(undefined).KY_THEME_PALETTES;
    expect([p["busnes-light"].bg, p["busnes-light"].inkStrong]).toEqual(["#f8f6f0", "#182326"]);
  });
});
