// Brand gallery for one built flavour (KY_BRAND, default Ky): sign-in, vault list and settings,
// light and dark, phone and desktop. Each shot checks the page title, that the other flavour's
// name never shows, the default theme and the footer line. Screenshots go to GALLERY_OUT.
import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

const brandFile = (file) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../libs/common/src/platform/theming/ky-ui/${file}`, import.meta.url),
    ),
  );
const krotri = process.env.KY_BRAND === "krotri";
const [own, other] = krotri
  ? [brandFile("brand-krotri.json"), brandFile("brand.json")]
  : [brandFile("brand.json"), brandFile("brand-krotri.json")];
const name = own.products.kyvault.name;
const foreign = other.products.kyvault.name;
const theme = krotri
  ? { pair: "heather", light: "#5b4482", dark: "#baa6e3" }
  : { pair: "busnes", light: "#bf3f18", dark: "#f5865f" };

const user = { email: `gallery-${Date.now()}@example.com`, password: "Gallery-brand-check-2026!" };
const viewports = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 800 },
};

const masterPassword = (page) =>
  page.getByRole("textbox", { name: "Master password * (required)", exact: true });

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await page.goto("/#/signup");
  await page.getByLabel(/Email address/).fill(user.email);
  await page.getByLabel("Name").fill("Gallery");
  await page.getByRole("button", { name: "Continue" }).click();
  await masterPassword(page).fill(user.password);
  await page.getByRole("textbox", { name: /^Confirm master password/ }).fill(user.password);
  // No call to the breach-check service: the gallery runs offline.
  await page.getByRole("checkbox", { name: /known data breaches/ }).uncheck();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/#\/vault/);
  await page.close();
});

async function checkBrand(page, scheme) {
  await expect(page).toHaveTitle(new RegExp(`${name}$`));
  // URLs may name the source repository (ky-ui check-brand lets them pass too).
  const html = (await page.content()).replace(/https?:\/\/[^\s"'<>]+/g, "");
  expect(html.includes(foreign), `${foreign} on ${page.url()}`).toBe(false);
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-ky-theme", `${theme.pair}-${scheme}`);
  const accent = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
  );
  expect(accent).toBe(theme[scheme]);
}

// Every layout carries the legal footer (on phones the sidebar copy is hidden, the page copy shows).
async function checkFooter(page) {
  await expect(page.locator("ky-legal-footer").last()).toContainText(own.strings.operatorLine);
}

async function shot(page, label) {
  // Let fonts and the vault list settle so screenshots are stable.
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: `${process.env.GALLERY_OUT ?? "test-results"}/${label}.png`,
    fullPage: true,
  });
}

for (const scheme of ["light", "dark"]) {
  for (const [width, viewport] of Object.entries(viewports)) {
    test(`${own.brand} ${scheme} ${width}`, async ({ browser }) => {
      const context = await browser.newContext({ colorScheme: scheme, viewport });
      const page = await context.newPage();
      const label = `${own.brand}-${scheme}-${width}`;

      await page.goto("/#/login");
      await expect(page.getByLabel(/Email address/)).toBeVisible();
      await checkBrand(page, scheme);
      await expect(page.locator("ky-legal-footer")).toContainText(own.strings.operatorLine);
      if (krotri) {
        // One hosted service: no server address, no server picker on sign-in.
        await expect(page.getByText(/Accessing|Logging in on|Creating account on/i)).toHaveCount(0);
        await expect(page.locator("environment-selector")).toHaveCount(0);
        await expect(page.getByRole("link", { name: "EULA" })).toHaveAttribute(
          "href",
          own.legal.eula,
        );
      }
      await shot(page, `${label}-sign-in`);

      await page.getByLabel(/Email address/).fill(user.email);
      await page.getByRole("button", { name: "Continue" }).click();
      await masterPassword(page).fill(user.password);
      await page.getByRole("button", { name: "Log in", exact: true }).click();
      await expect(page).toHaveURL(/#\/vault/);
      // A new account's first visit opens the welcome dialog.
      const skip = page.getByRole("button", { name: "Skip" });
      await skip.waitFor({ timeout: 15_000 }).then(
        () => skip.click(),
        () => {},
      );
      await expect(page.getByRole("heading", { name: "All vaults", level: 1 })).toBeVisible();
      await checkBrand(page, scheme);
      await checkFooter(page);
      await shot(page, `${label}-vault`);

      await page.goto("/#/settings/account");
      await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
      await checkBrand(page, scheme);
      await checkFooter(page);
      await shot(page, `${label}-settings`);
      await context.close();
    });
  }
}
