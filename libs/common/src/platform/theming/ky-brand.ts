// Build flavour: Ky (self-hosted, default) or Krotri (hosted, KY_BRAND=krotri at build time).
// Names, operator line, legal links and default theme come from ky-ui's brand files, vendored
// unchanged in ./ky-ui (check-vendor.mjs fails on any edit).
import * as krotriBrand from "./ky-ui/brand-krotri.json";
import * as kyBrand from "./ky-ui/brand.json";

export type KyBrandId = "ky" | "krotri";

export interface KyBrand {
  readonly id: KyBrandId;
  /** Full product name: "KyVault" or "Krotri Vault". */
  readonly name: string;
  /** The name for downloaded file names: "KyVault" or "Krotri-Vault". */
  readonly fileStem: string;
  /** Launcher / phone label. */
  readonly short: string;
  /** Suite name: "Ky" or "Krotri". */
  readonly suite: string;
  /** The one-line footer sentence. */
  readonly operatorLine: string;
  /**
   * What a browser user trusts, shown with the encryption settings (Settings, Security, Keys).
   * ky-ui's brand strings carry the same text from 0.23.0; it is written out here because the
   * vendored copy is older.
   */
  readonly trustText: string;
  readonly legal?: { readonly eula: string; readonly privacy: string };
  /** ky-ui theme default: "system" (Busnes following the OS) or a pair ID. */
  readonly defaultTheme: string;
  /** The other flavour's names, which this build must never show. */
  readonly foreignNames: readonly string[];
}

const source = { ky: kyBrand, krotri: krotriBrand } as const;

export function kyBrandFor(id: KyBrandId): KyBrand {
  const own = source[id];
  const other = source[id === "krotri" ? "ky" : "krotri"];
  return Object.freeze({
    id,
    name: own.products.kyvault.name,
    fileStem: own.products.kyvault.name.replace(/\s+/g, "-"),
    short: own.products.kyvault.launcherLabel,
    suite: own.suite,
    operatorLine: own.strings.operatorLine,
    trustText:
      id === "krotri"
        ? "In a browser, you trust Krotri's server to send you the right code each time you open the app. " +
          "The phone apps are signed and don't load their own code from the server. " +
          "Signing in to them opens a Krotri Account page in the browser, and you trust that page the same way."
        : "In a browser, you trust this server to send you the right code each time you open the app. " +
          "The phone apps are signed and don't load their code from the server.",
    legal: "legal" in own ? own.legal : undefined,
    defaultTheme: own.defaultTheme,
    foreignNames: Object.freeze([other.products.kyvault.name]),
  });
}

// webpack's EnvironmentPlugin inlines KY_BRAND; only the exact value "krotri" selects Krotri.
export const KY_BRAND: KyBrand = kyBrandFor(process.env.KY_BRAND === "krotri" ? "krotri" : "ky");
