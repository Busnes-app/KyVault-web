// Build flavour for webpack.base.js: KY_BRAND=krotri is the hosted Krotri build; anything else
// is Ky (self-hosted). Source copy is Ky. A Krotri build rewrites its pages, locales, manifest
// and SVGs: the name from ky-ui's brand files, then Busnes colours to Heather (ky-ui 0.19.0).
const path = require("path");

const brandDir = path.resolve(__dirname, "../../libs/common/src/platform/theming/ky-ui");
const kyVault = require(path.join(brandDir, "brand.json")).products.kyvault;
const krotriVault = require(path.join(brandDir, "brand-krotri.json")).products.kyvault;

const KY_BRAND = process.env.KY_BRAND === "krotri" ? "krotri" : "ky";
const BUSNES_TO_HEATHER = {
  "#bf3f18": "#5b4482", // light accent
  "#f5865f": "#baa6e3", // dark accent
  "#182326": "#1b1e2b", // light ink
  "#f2efe8": "#eff1f7", // dark ink
  "#f8f6f0": "#f3f4f7", // light background
};
const BRANDED_ASSET = /(?:\.html|\.svg|^manifest\.json|^locales\/.+\.json)$/;

function krotriText(file, text) {
  if (file === "manifest.json") {
    const manifest = JSON.parse(text);
    manifest.name = krotriVault.name;
    manifest.short_name = krotriVault.launcherLabel;
    text = JSON.stringify(manifest, null, 2);
  }
  text = text.replace(new RegExp(`\\b${kyVault.name}\\b`, "g"), krotriVault.name);
  return text.replace(/#[0-9a-f]{6}\b/gi, (hex) => BUSNES_TO_HEATHER[hex.toLowerCase()] ?? hex);
}

module.exports = { KY_BRAND, BRANDED_ASSET, krotriText, krotriVault };
