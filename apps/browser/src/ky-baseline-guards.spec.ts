import * as fs from "fs";
import * as path from "path";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { transform } = require("../webpack/manifest");

const BROWSER_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(BROWSER_ROOT, "../..");
const SRC_DIR = path.join(BROWSER_ROOT, "src");

function listSourceFiles(dir: string, exts: Set<string>): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "_locales" || entry.name === "node_modules") {
        continue;
      }
      results.push(...listSourceFiles(full, exts));
    } else if (exts.has(path.extname(entry.name)) && !entry.name.endsWith(".spec.ts")) {
      results.push(full);
    }
  }
  return results;
}

describe("PR #25 browser import baseline guards", () => {
  const sourceFiles = listSourceFiles(SRC_DIR, new Set([".ts", ".js", ".html"]));

  it("keeps Suite Keyring unlock disabled/unwired in apps/browser until its dedicated PR", () => {
    const forbiddenKeyringMarkers = [
      "/connect/authorize/keyring",
      "/tenancy/keyring",
      "kyKeyringAuthResult",
      "unlockWithKeyring",
    ];
    for (const file of sourceFiles) {
      const content = fs.readFileSync(file, "utf8");
      for (const marker of forbiddenKeyringMarkers) {
        expect(content).not.toContain(marker);
      }
    }
  });

  it("contains no bitwarden_license or commercial SDK references (pure GPL-3.0 OSS)", () => {
    expect(fs.existsSync(path.join(REPO_ROOT, "bitwarden_license"))).toBe(false);
    const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
    const allDeps = {
      ...rootPkg.dependencies,
      ...rootPkg.devDependencies,
    };
    expect(Object.keys(allDeps).filter((k) => k.includes("commercial-sdk"))).toEqual([]);

    for (const file of sourceFiles) {
      const content = fs.readFileSync(file, "utf8");
      expect(content).not.toContain("bitwarden_license");
      expect(content).not.toContain("@bitwarden/commercial-sdk");
    }
  });

  it("ships with zero Sentry or third-party telemetry SDKs and disables external install welcome", () => {
    const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
    const allDepNames = [
      ...Object.keys(rootPkg.dependencies ?? {}),
      ...Object.keys(rootPkg.devDependencies ?? {}),
    ];
    expect(allDepNames.filter((name) => name.includes("sentry"))).toEqual([]);

    // config/base.json only enables the local Rust crypto WASM SDK (`sdk: true`), never telemetry.
    const baseConfig = JSON.parse(
      fs.readFileSync(path.join(BROWSER_ROOT, "config/base.json"), "utf8"),
    );
    expect(baseConfig).toEqual({
      devFlags: {},
      flags: { sdk: true },
    });

    for (const file of sourceFiles) {
      const content = fs.readFileSync(file, "utf8");
      expect(content).not.toMatch(/@sentry\//i);
      expect(content.toLowerCase()).not.toContain("ingest.sentry.io");
      expect(content).not.toContain("https://bitwarden.com/browser-start/");
    }
  });

  describe("generated manifests (Chrome MV3, Firefox MV2, Safari MV2)", () => {
    const mv2Raw = fs.readFileSync(path.join(SRC_DIR, "manifest.json"));
    const mv3Raw = fs.readFileSync(path.join(SRC_DIR, "manifest.v3.json"));

    const generated = {
      chrome: JSON.parse(transform("chrome")(mv3Raw)),
      firefox: JSON.parse(transform("firefox")(mv2Raw)),
      safari: JSON.parse(transform("safari")(mv2Raw)),
    };

    it.each(["chrome", "firefox", "safari"] as const)(
      "%s manifest forbids <all_urls>, file:///*, ftp:///*, and unintended update_url",
      (browser) => {
        const manifest = generated[browser];
        const allPatterns: string[] = [
          ...(manifest.permissions ?? []),
          ...(manifest.host_permissions ?? []),
          ...(manifest.content_scripts ?? []).flatMap(
            (cs: { matches?: string[] }) => cs.matches ?? [],
          ),
        ];
        expect(allPatterns).not.toContain("<all_urls>");
        expect(allPatterns).not.toContain("*://*/*");
        expect(allPatterns.some((p) => p.startsWith("file://") || p.startsWith("ftp://"))).toBe(
          false,
        );
        expect(manifest.update_url).toBeUndefined();
        expect(manifest.browser_specific_settings?.gecko?.update_url).toBeUndefined();
      },
    );

    it("omits notifications (OS notifications disabled in this baseline) and strips unsupported Safari webRequest blocking", () => {
      expect(generated.chrome.permissions).not.toContain("notifications");
      expect(generated.chrome.optional_permissions).not.toContain("notifications");

      expect(generated.firefox.permissions).not.toContain("notifications");
      expect(generated.firefox.optional_permissions).not.toContain("notifications");

      expect(generated.safari.permissions).not.toContain("notifications");
      expect(generated.safari.optional_permissions).toBeUndefined();
      expect(generated.safari.permissions).not.toContain("webRequestBlocking");
      expect(generated.safari.permissions).not.toContain("webRequestAuthProvider");
    });

    it("enforces strict per-browser CSP with no unsafe-inline or unsafe-eval", () => {
      expect(generated.chrome.content_security_policy).toEqual({
        extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
        sandbox: "sandbox allow-scripts; script-src 'self'",
      });
      expect(generated.firefox.content_security_policy).toBe(
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
      );
      expect(generated.firefox.sandbox).toBeUndefined();
      expect(generated.safari.content_security_policy).toBe(
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
      );
      expect(generated.safari.sandbox.content_security_policy).toBe(
        "sandbox allow-scripts; script-src 'self'",
      );

      for (const manifest of Object.values(generated)) {
        const serialized = JSON.stringify(manifest.content_security_policy);
        expect(serialized).not.toContain("unsafe-inline");
        expect(serialized).not.toContain("'unsafe-eval'");
      }
    });
  });
});
