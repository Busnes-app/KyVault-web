// Checks a built web vault (apps/web/build) for its flavour (KY_BRAND, default Ky): page
// titles and manifest name its own product, and no page, locale, manifest or SVG names the
// other flavour. A Krotri build also carries no Busnes accent. URLs are ignored.
// Usage: KY_BRAND=krotri node apps/web/brand-gallery/check-build.mjs apps/web/build
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const brandFile = (file) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../libs/common/src/platform/theming/ky-ui/${file}`, import.meta.url),
    ),
  );
const krotri = process.env.KY_BRAND === "krotri";
const own = brandFile(krotri ? "brand-krotri.json" : "brand.json").products.kyvault;
const foreign = brandFile(krotri ? "brand.json" : "brand-krotri.json").products.kyvault.name;
const busnes = krotri ? ["#bf3f18", "#f5865f"] : [];

const dir = process.argv[2];
if (!dir) {
  throw new Error("Usage: check-build.mjs <build dir>");
}
const failures = [];
const read = (path) => readFileSync(join(dir, path), "utf8");

const manifest = JSON.parse(read("manifest.json"));
if (manifest.name !== own.name || manifest.short_name !== own.launcherLabel) {
  failures.push(`manifest.json names ${manifest.name} / ${manifest.short_name}`);
}
for (const page of ["index.html", "404.html"]) {
  const title = read(page).match(/<title[^>]*>([^<]*)<\/title>/)?.[1] ?? "";
  if (!title.endsWith(own.name)) {
    failures.push(`${page} title is "${title}"`);
  }
}
if (
  !/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']css\/vaultwarden\.css["']/.test(
    read("index.html"),
  )
) {
  failures.push("index.html does not load css/vaultwarden.css");
}

if (krotri) {
  const loader = read("index.html").split("<app-root>")[1]?.split("</app-root>")[0] ?? "";
  if (!loader.includes(own.name) || !loader.includes("Checking your session")) {
    failures.push("Hosted sign-in is missing the app name or session status");
  }
  const note = read("index.html").match(/<noscript>([\s\S]*?)<\/noscript>/)?.[1] ?? "";
  for (const part of [
    "Krotri is operated by busnes.app llc.",
    'href="https://krotri.com"',
    'href="https://krotri.com/privacy.html"',
    'href="mailto:support@krotri.com"',
  ].filter((p) => !note.includes(p))) {
    failures.push(`index.html does not name the operator without JavaScript: ${part}`);
  }
  if (!/<meta name="description" content="Krotri Vault, /.test(read("index.html"))) {
    failures.push("index.html has no description");
  }
}

// Pictures and files of other products stay out of the build, whatever a merge brings back.
const everyFile = readdirSync(dir, { recursive: true }).map((f) => relative(dir, join(dir, f)));
const unwanted =
  /^(?:browserconfig\.xml|app-id\.json|images\/(?:icons|register-layout)\/.*|images\/(?:android-chrome|apple-touch-icon|favicon|mstile|safari-pinned|icon-(?:dark|white)\.png|logo-(?:dark|white)@2x|welcome-dialog-graphic).*|.*\bbitwarden[^/]*\.(?:svg|png|webp|avif|jpe?g|ico))$/i;
for (const file of everyFile.filter((f) => unwanted.test(f))) {
  failures.push(`${file} does not belong in this build`);
}
const favicon = readFileSync(
  new URL(`../src/${krotri ? "favicon-krotri.ico" : "favicon.ico"}`, import.meta.url),
);
if (!readFileSync(join(dir, "favicon.ico")).equals(favicon)) {
  failures.push("favicon.ico is not this product's");
}

const branded = /(?:\.html|\.svg|^manifest\.json|^locales\/.+\.json)$/;
const files = readdirSync(dir, { recursive: true })
  .map((f) => relative(dir, join(dir, f)))
  .filter((f) => branded.test(f));
for (const file of files) {
  const text = read(file).replace(/https?:\/\/[^\s"'<>)]+/g, "");
  if (text.includes(foreign)) {
    failures.push(`${file} names ${foreign}`);
  }
  for (const hex of busnes.filter((h) => text.toLowerCase().includes(h))) {
    failures.push(`${file} has Busnes ${hex}`);
  }
}

// Krotri is served with `Integrity-Policy: blocked-destinations=(script)`: every page's scripts
// carry a SHA-384 that matches the file, and every other script's hash is in the build (the
// webpack runtime loads lazy chunks, and scripts/ is injected, with it).
if (krotri) {
  const all = readdirSync(dir, { recursive: true }).map((f) => relative(dir, join(dir, f)));
  const sri = (file) =>
    `sha384-${createHash("sha384")
      .update(readFileSync(join(dir, file)))
      .digest("base64")}`;
  const text = all
    .filter((f) => /\.(?:html|js)$/.test(f))
    .map(read)
    .join("\n");
  for (const page of all.filter((f) => f.endsWith(".html"))) {
    for (const tag of read(page).match(/<script\b[^>]*>/g) ?? []) {
      const src = / src="([^"]+)"/.exec(tag)?.[1];
      if (!src) {
        continue; // Inline: CSP's business, not SRI's.
      }
      const file = src.replace(/^\//, "");
      if (!tag.includes(`integrity="${sri(file)}"`) || !/ crossorigin="anonymous"/.test(tag)) {
        failures.push(`${page}: ${tag} lacks a matching SHA-384 integrity`);
      }
    }
  }
  for (const js of all.filter((f) => f.endsWith(".js"))) {
    if (!text.includes(sri(js))) {
      failures.push(`${js} has no SHA-384 anywhere in the build`);
    }
  }
  if (!all.includes("pq/pq.wasm") || !text.includes(sri("pq/pq.wasm"))) {
    failures.push("pq/pq.wasm is missing or not pinned");
  }
}

if (failures.length) {
  console.error(`${own.name} build:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log(`${own.name} build: ${files.length} pages, locales, manifest and SVGs checked`);
