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

const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

const HOSTED_SSO_IDENTIFIER = "00000000-01DC-01DC-01DC-000000000000";

const password = "Gallery-brand-check-2026!";
// The hosted build has no sign-up page, so its account is a recorded one (test-account.json: what the
// client sent for this password, V2 keys, used nowhere else). It needs a fresh gallery server per run.
const testAccount = JSON.parse(readFileSync(new URL("./test-account.json", import.meta.url)));
const user = {
  email: krotri ? testAccount.email : `gallery-${Date.now()}@example.com`,
  password,
};
const viewports = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 800 },
};

const masterPassword = (page) =>
  page.getByRole("textbox", { name: "Master password * (required)", exact: true });

// The recorded account goes in through the server's own registration.
async function registerTestAccount(request) {
  const token = await request.post("/identity/accounts/register/send-verification-email", {
    data: { email: user.email, name: "Gallery", receiveMarketingEmails: false },
  });
  expect(token.ok()).toBe(true);
  const registered = await request.post("/identity/accounts/register/finish", {
    data: { ...testAccount, emailVerificationToken: await token.text() },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
}

// Hosted sign-in on a server without single sign-on: the browser gets the answers of the hosted
// server's start and of the identity provider from here, and the token request becomes a password
// sign-in for the recorded account. Everything the page does in between is real.
async function answerSingleSignOn(page) {
  let state;
  await page.route("**/identity/sso/prevalidate*", (route) =>
    route.fulfill({ json: { token: "gallery" } }),
  );
  await page.route("**/identity/connect/authorize/keyring", (route) => {
    const start = new URLSearchParams(route.request().postData());
    state = start.get("state");
    const { protocol, host } = new URL(route.request().url());
    const url = new URL(`${protocol}//${host.replace(/^vault\./, "id.")}/oauth/authorize`);
    url.searchParams.set("keyring_pk", start.get("keyring_pk"));
    return route.fulfill({ json: { url: url.href } });
  });
  await page.route(/^https:\/\/id\.localhost/, (route) => {
    const back = new URL("/sso-connector.html", route.request().url().replace("//id.", "//vault."));
    back.searchParams.set("code", "gallery");
    back.searchParams.set("state", state);
    return route.fulfill({ status: 302, headers: { location: back.href } });
  });
  await page.route("**/identity/connect/token", (route) => {
    const form = new URLSearchParams(route.request().postData());
    if (form.get("grant_type") !== "authorization_code") {
      return route.continue();
    }
    form.set("grant_type", "password");
    form.set("username", user.email);
    form.set("password", testAccount.masterPasswordAuthentication.masterPasswordAuthenticationHash);
    return route.continue({ postData: form.toString() });
  });
  await page.route("**/api/tenancy/keyring/binding", (route) =>
    route.fulfill({ json: { handoff_expected: false } }),
  );
}

// The master password opens the vault after the hosted sign-in.
async function unlock(page) {
  await page.getByRole("link", { name: "Unlock with master password" }).click();
  await masterPassword(page).fill(user.password);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(page).toHaveURL(/#\/vault/);
}

async function signUp(page, email, password) {
  await page.goto("/#/signup");
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel("Name").fill("Gallery");
  await page.getByRole("button", { name: "Continue" }).click();
  await masterPassword(page).fill(password);
  await page.getByRole("textbox", { name: /^Confirm master password/ }).fill(password);
  // No call to the breach-check service: the gallery runs offline.
  await page.getByRole("checkbox", { name: /known data breaches/ }).uncheck();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/#\/vault/);
}

// After a sign-up, the first visit opens the welcome dialog. The recorded account gets none.
async function closeWelcome(page) {
  if (krotri) {
    return;
  }
  const skip = page.getByRole("button", { name: "Skip" });
  await skip.waitFor({ timeout: 15_000 }).then(
    () => skip.click(),
    () => {},
  );
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  if (krotri) {
    const context = await browser.newContext();
    await registerTestAccount(context.request);
    await context.close();
    return;
  }
  const page = await browser.newPage();
  await signUp(page, user.email, user.password);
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
  // Upstream illustrations draw with these tokens; unbridged, they stay Bitwarden blue.
  const art = await page.evaluate(() =>
    ["outline", "logo"].map((t) =>
      getComputedStyle(document.documentElement)
        .getPropertyValue(`--color-illustration-${t}`)
        .trim(),
    ),
  );
  expect(art).toEqual(Array(2).fill(rgbOf(theme[scheme]).join(" ")));
}

// Illustrations (empty vault, report cards) draw their outline in the accent.
async function checkIllustration(page, scheme) {
  const outline = page.locator("bit-svg .tw-fill-illustration-outline").first();
  await expect(outline).toBeVisible();
  await expect(outline).toHaveCSS("fill", `rgb(${rgbOf(theme[scheme]).join(", ")})`);
}

const licence = `© ${new Date().getFullYear()} · GPL-3.0 License`;

// Every page's legal footer (owner, 21 Dec 2026): EULA · Privacy Policy (Krotri), the operator
// line; no licence, copyright or rule above it.
async function checkLegalFooter(page) {
  const footer = page.locator("ky-legal-footer .ky-legal-footer");
  await expect(footer).toHaveCount(1);
  // Each part's ky-* class; Angular adds others (ng-star-inserted) to conditionally rendered nodes.
  const parts = await footer.evaluate((el) =>
    [...el.children].map((child) => [...child.classList].find((c) => c.startsWith("ky-"))),
  );
  expect(parts).toEqual(krotri ? ["ky-legal-links", "ky-legal-line"] : ["ky-legal-line"]);
  await expect(footer.locator(".ky-legal-line")).toHaveText(own.strings.operatorLine);
  if (krotri) {
    await expect(footer.locator(".ky-legal-links a")).toHaveText(["EULA", "Privacy Policy"]);
  }
  expect(await footer.textContent()).not.toMatch(/©|License|GPL/);
  // ky-ui's size and spacing; no divider rule above the footer.
  const style = await footer.evaluate((el) => {
    const cs = getComputedStyle(el);
    const wrap = el.closest(".ky-content-foot");
    return {
      fontSize: cs.fontSize,
      padding: cs.padding,
      // Tailwind's preflight makes every border-style solid, so the width says whether a rule shows.
      rule: wrap ? getComputedStyle(wrap).borderTopWidth : "0px",
    };
  });
  expect(style).toEqual({ fontSize: "13px", padding: "8px 16px", rule: "0px" });
}

// The licence line closes the sidebar's account footer. On phones the side nav renders its footer
// only while the drawer is open, so open it first.
async function checkLicence(page) {
  const toggle = page.getByRole("button", { name: "Toggle navigation" });
  if (await toggle.isVisible()) {
    await toggle.click();
  }
  const link = page.locator("bit-side-nav .ky-sidebar-foot .ky-license-link").first();
  await expect(link).toBeVisible();
  await expect(link).toHaveText(licence);
  await expect(page.locator("main .ky-license-link")).toHaveCount(0);
}

// Signed-in shell: one legal footer, the last child of the main column, never in the sidebar.
async function checkFooter(page) {
  const footer = page.locator("ky-legal-footer");
  await expect(footer).toHaveCount(1);
  await checkLegalFooter(page);
  await expect(page.locator("main .ky-license-link")).toHaveCount(0);
  await expect(page.locator("bit-side-nav ky-legal-footer")).toHaveCount(0);
  const lastInMain = await footer.evaluate((el) => {
    const main = el.closest("main");
    return !!main && main.lastElementChild?.contains(el);
  });
  expect(lastInMain).toBe(true);
  // Short pages pin it to the bottom of the column: nothing but main's padding below it.
  const gap = await footer.evaluate((el) => {
    const main = el.closest("main");
    if (main.scrollHeight > main.clientHeight) {
      return 0;
    }
    const pad = parseFloat(getComputedStyle(main).paddingBottom);
    return main.getBoundingClientRect().bottom - pad - el.getBoundingClientRect().bottom;
  });
  expect(Math.abs(gap)).toBeLessThan(40);
}

async function checkVaultFilters(page, label, phone) {
  const filters = page.locator("bit-side-nav").getByTestId("filters");
  const open = page.getByRole("button", { name: /Filters/ });
  await expect(page.locator("main app-vault-filter")).toHaveCount(0);
  await expect(page.getByTestId("filters")).toHaveCount(1);
  if (phone) {
    await expect(filters).toBeHidden();
    await open.click();
  }
  const search = filters.getByRole("search").locator("input");
  await expect(search).toBeVisible();
  if (phone) {
    await shot(page, `${label}-filters`);
  }

  await filters.getByText("Card", { exact: true }).click();
  await expect(page).toHaveURL(/type=card/);
  if (phone) {
    await expect(filters).toBeHidden();
    await open.click();
  }
  await expect(search).toHaveAttribute("placeholder", "Search cards");
  await search.fill("gallery");
  await expect(page).toHaveURL(/search=gallery/);
  await expect(search).toBeVisible();
  await search.press("Enter");
  if (phone) {
    await expect(filters).toBeHidden();
    await open.click();
    await expect(search).toHaveValue("gallery");
    await search.press("Enter");
    await expect(filters).toBeHidden();
  } else {
    await expect(search).toBeVisible();
  }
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

      const cssLoaded = page.waitForResponse(
        (res) => res.url().endsWith("/css/vaultwarden.css") && res.status() === 200,
      );

      if (krotri) {
        // Hosted Krotri goes straight from /#/login to SSO with the fake identifier and never shows
        // an email, master-password or SSO-identifier box.
        const prevalidate = page.waitForRequest((req) =>
          req.url().includes(`/identity/sso/prevalidate?domainHint=${HOSTED_SSO_IDENTIFIER}`),
        );
        await page.goto("/#/login");
        await cssLoaded;
        await prevalidate;
        // On the gallery server (SSO disabled), failure lands on /#/login?sso_failed=1 without looping.
        await expect(page).toHaveURL(/#\/login\?sso_failed=1/);
        await expect(page.getByTestId("hosted-sso-button")).toBeVisible();
        await expect(page.getByLabel(/Email address|SSO identifier|Master password/i)).toHaveCount(
          0,
        );
        await checkBrand(page, scheme);
        await checkLegalFooter(page);
        // One hosted service: no server address, no server picker on sign-in.
        await expect(page.getByText(/Accessing|Logging in on|Creating account on/i)).toHaveCount(0);
        await expect(page.locator("environment-selector")).toHaveCount(0);
        await expect(page.getByRole("link", { name: "EULA" })).toHaveAttribute(
          "href",
          own.legal.eula,
        );
        await shot(page, `${label}-sign-in`);

        await answerSingleSignOn(page);
        await page.getByTestId("hosted-sso-button").click();
        await unlock(page);
      } else {
        await page.goto("/#/login");
        await cssLoaded;
        await expect(page.getByLabel(/Email address/)).toBeVisible();
        await checkBrand(page, scheme);
        await checkLegalFooter(page);
        await shot(page, `${label}-sign-in`);

        await page.getByLabel(/Email address/).fill(user.email);
        await page.getByRole("button", { name: "Continue" }).click();
        await masterPassword(page).fill(user.password);
        await page.getByRole("button", { name: "Log in", exact: true }).click();
        await expect(page).toHaveURL(/#\/vault/);
      }
      await closeWelcome(page);
      await expect(page.getByRole("heading", { name: "All vaults", level: 1 })).toBeVisible();
      await checkBrand(page, scheme);
      await checkFooter(page);
      await checkIllustration(page, scheme);
      await shot(page, `${label}-vault`);
      await checkVaultFilters(page, label, width === "phone");

      await page.goto("/#/settings/account");
      await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
      await expect(page.locator("app-vault-filter")).toHaveCount(0);
      await checkBrand(page, scheme);
      await checkFooter(page);
      await shot(page, `${label}-settings`);

      await page.goto("/#/settings/appearance");
      // Every theme swatch is painted; a pair without preview colours renders blank.
      const swatches = page.locator(".ky-appearance-preview");
      await expect(swatches).toHaveCount(6);
      const unpainted = await swatches.evaluateAll((els) =>
        els
          .filter((el) => !getComputedStyle(el).getPropertyValue("--ky-preview-accent").trim())
          .map((el) => el.dataset.kyPreview),
      );
      expect(unpainted).toEqual([]);
      await shot(page, `${label}-appearance`);

      // What a browser user trusts is said here, with the encryption settings, and on no page else.
      await page.goto("/#/settings/security/security-keys");
      await expect(page.getByTestId("ky-trust-text")).toContainText(
        `you trust ${krotri ? "Krotri's" : "this"} server`,
      );
      await checkBrand(page, scheme);
      await shot(page, `${label}-keys`);

      await page.goto("/#/reports");
      await expect(page.getByRole("heading", { name: "Reports", level: 1 })).toBeVisible();
      await checkIllustration(page, scheme);
      // The art's accent outline needs a backdrop that is not the accent.
      await expect(page.locator("app-report-card .tw-bg-background-alt2").first()).not.toHaveCSS(
        "background-color",
        `rgb(${rgbOf(theme[scheme]).join(", ")})`,
      );
      await shot(page, `${label}-reports`);
      // Last, since on phones it opens the navigation drawer.
      await checkLicence(page);
      await context.close();
    });
  }
}

// Hosted Krotri loads no website icons: each icon request names a saved site's domain. The Ky
// build does load one, which shows this check would see an icon request if Krotri made it.
test(`${own.brand} website icons`, async ({ browser }) => {
  const context = await browser.newContext({ viewport: viewports.desktop });
  const page = await context.newPage();
  const iconRequests = [];
  page.on("request", (req) => {
    if (
      /\/icons\/[^/]+\/icon\.png|icons\.duckduckgo\.com|icons\.bitwarden\.net|favicons/.test(
        req.url(),
      )
    ) {
      iconRequests.push(req.url());
    }
  });

  if (krotri) {
    await answerSingleSignOn(page);
    await page.goto("/#/login");
    await unlock(page);
  } else {
    await signUp(page, `gallery-icons-${Date.now()}@example.com`, user.password);
  }
  await closeWelcome(page);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("menuitem", { name: "Login" }).click();
  await page.getByLabel(/Item name/).fill("Example");
  await page
    .getByLabel(/Website \(URI\)/)
    .first()
    .fill("https://example.com");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Example", exact: true }).first()).toBeVisible();
  await page.waitForLoadState("networkidle");

  if (krotri) {
    expect(iconRequests).toEqual([]);
  } else {
    expect(iconRequests.some((url) => url.includes("/icons/example.com/icon.png"))).toBe(true);
  }
  await context.close();
});

// The hosted Krotri service keeps no password hints, so its build offers no field and sends none at a
// password change (it has no sign-up). Ky keeps the hint: field, link and page.
// This changes the recorded account's password, so no later test may sign in.
test(`${own.brand} password hints`, async ({ browser }) => {
  const context = await browser.newContext({ viewport: viewports.desktop });
  const page = await context.newPage();
  const email = `gallery-password-${Date.now()}@example.com`;
  const hintField = page.locator('[formcontrolname="newPasswordHint"]');
  // Chromium shows no body for a fetch of a Request object, so the page notes it.
  const sent = [];
  await page.exposeFunction("noteSent", (url, body) => sent.push({ url, body }));
  await page.addInitScript(() => {
    const realFetch = window.fetch;
    window.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.method === "POST") {
        await window.noteSent(request.url, await request.clone().text());
      }
      return realFetch.call(window, request);
    };
  });
  const hintSent = async (path) => {
    const find = () => sent.find(({ url }) => url.endsWith(path));
    await expect.poll(() => Boolean(find())).toBe(true);
    return JSON.parse(find().body).masterPasswordHint || "";
  };
  const enterHint = async (hint) => {
    if (krotri) {
      await expect(hintField).toHaveCount(0);
      await expect(page.getByText(/hint/i)).toHaveCount(0);
    } else {
      await hintField.fill(hint);
    }
  };

  if (krotri) {
    await answerSingleSignOn(page);
    await page.goto("/#/login");
    await unlock(page);
  } else {
    await page.goto("/#/signup");
    await page.getByLabel(/Email address/).fill(email);
    await page.getByLabel("Name").fill("Gallery");
    await page.getByRole("button", { name: "Continue" }).click();
    await masterPassword(page).fill(user.password);
    await page.getByRole("textbox", { name: /^Confirm master password/ }).fill(user.password);
    await page.getByRole("checkbox", { name: /known data breaches/ }).uncheck();
    await enterHint("first hint");
    await page.getByRole("button", { name: "Create account" }).click();
    expect(await hintSent("/accounts/register/finish")).toBe("first hint");
  }
  await expect(page).toHaveURL(/#\/vault/);
  await closeWelcome(page);

  await page.goto("/#/settings/security/password");
  const changed = `${user.password}-changed`;
  await page.locator('[formcontrolname="currentPassword"]').fill(user.password);
  await page.locator('[formcontrolname="newPassword"]').fill(changed);
  await page.locator('[formcontrolname="newPasswordConfirm"]').fill(changed);
  await page.getByRole("checkbox", { name: /known data breaches/ }).uncheck();
  await enterHint("second hint");
  await page.getByRole("button", { name: "Change master password" }).click();
  expect(await hintSent("/accounts/password")).toBe(krotri ? "" : "second hint");
  await context.close();

  const signedOut = await browser.newContext({ viewport: viewports.desktop });
  const visitor = await signedOut.newPage();
  await visitor.goto("/#/hint");
  if (krotri) {
    await expect(visitor).not.toHaveURL(/#\/hint/);
  } else {
    await expect(visitor.getByRole("heading", { name: /password hint/i })).toBeVisible();
    await visitor.goto("/#/login");
    await visitor.getByLabel(/Email address/).fill(email);
    await visitor.getByRole("button", { name: "Continue" }).click();
    await expect(visitor.locator('a[href$="/hint"]')).toBeVisible();
  }
  await signedOut.close();
});

// Hosted accounts come from the identity provider: its build has no sign-up or trial page.
test(`${own.brand} sign-up addresses`, async ({ browser }) => {
  const context = await browser.newContext({ viewport: viewports.desktop });
  const page = await context.newPage();
  for (const path of ["signup", "register", "finish-signup?email=a@example.com", "trial"]) {
    await page.goto("about:blank");
    await page.goto(`/#/${path}`);
    if (krotri) {
      await expect(page).toHaveURL(/#\/login\?sso_failed=1/);
      await expect(page.getByTestId("hosted-sso-button")).toBeVisible();
      await expect(page.getByRole("textbox")).toHaveCount(0);
    } else {
      await expect(page).not.toHaveURL(/#\/login/);
    }
  }
  await context.close();
});
