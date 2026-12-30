// Build flavour for webpack.base.js: KY_BRAND=krotri is the hosted Krotri build; anything else
// is Ky (self-hosted). Source copy is Ky. A Krotri build rewrites its pages, locales, manifest
// and SVGs: the name from ky-ui's brand files, then Busnes colours to Heather (ky-ui 0.19.0).
const path = require("path");

const brandDir = path.resolve(__dirname, "../../libs/common/src/platform/theming/ky-ui");
const kyVault = require(path.join(brandDir, "brand.json")).products.kyvault;
const brandKrotri = require(path.join(brandDir, "brand-krotri.json"));
const krotriVault = brandKrotri.products.kyvault;

const KY_BRAND = process.env.KY_BRAND === "krotri" ? "krotri" : "ky";
const BUSNES_TO_HEATHER = {
  "#bf3f18": "#5b4482", // light accent
  "#f5865f": "#baa6e3", // dark accent
  "#182326": "#1b1e2b", // light ink
  "#f2efe8": "#eff1f7", // dark ink
  "#f8f6f0": "#f3f4f7", // light background
};
const BRANDED_ASSET = /(?:\.html|\.svg|^manifest\.json|^locales\/.+\.json)$/;

// Readable without JavaScript: what this page is and who runs it.
const ABOUT = "Krotri Vault, the password manager of Krotri. Krotri is operated by busnes.app llc.";
const OPERATOR_NOTE = `<noscript>
      <p>${ABOUT}</p>
      <p>Krotri Vault needs JavaScript. Please turn it on in your browser.</p>
      <p>
        <a href="${brandKrotri.site}">krotri.com</a> ·
        <a href="${brandKrotri.legal.privacy}">Privacy Policy</a> ·
        <a href="mailto:support@krotri.com">support@krotri.com</a>
      </p>
    </noscript>`;

function krotriText(file, text) {
  if (file === "index.html") {
    text = text
      .replace("</title>", `</title>\n    <meta name="description" content="${ABOUT}" />`)
      .replace("<app-root>", `${OPERATOR_NOTE}\n    <app-root>`);
  }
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
