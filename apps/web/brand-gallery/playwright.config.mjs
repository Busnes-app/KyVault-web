// Brand gallery: one built flavour (KY_BRAND) served by a vault server at GALLERY_URL.
// CI runs it once per flavour and keeps the screenshots (see .github/workflows/ci.yml).
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.mjs",
  outputDir: process.env.GALLERY_OUT ?? "test-results",
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  reporter: [["list"]],
  use: {
    // The client refuses plain-HTTP servers; the gallery server uses a throwaway self-signed cert.
    baseURL: process.env.GALLERY_URL ?? "https://localhost:8443",
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
    browserName: "chromium",
  },
});
