import { readFileSync } from "fs";
import { join } from "path";

const src = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");

// Krotri rename: the installed name is the full product, the phone label is "Vault".
describe("Krotri Vault display name", () => {
  it("names the installed web app", () => {
    const manifest = JSON.parse(src("manifest.json"));
    expect(manifest.name).toBe("Krotri Vault");
    expect(manifest.short_name).toBe("Vault");
  });

  it("leaves no KyVault in the English copy or the page shells", () => {
    for (const path of [
      "locales/en/messages.json",
      "index.html",
      "404.html",
      "connectors/duo-redirect.html",
    ]) {
      expect(src(path)).not.toContain("KyVault");
    }
  });
});
