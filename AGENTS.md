# Purpose

KyVault web vault: the Angular client for KyVault-backend, retaining upstream single-tenant compatibility.

# Ownership

- `apps/web` owns the web application; shared Bitwarden libraries remain under `libs`.
- Existing subtree `CLAUDE.md` files carry platform constraints.

# Local Contracts

- Match the merged KyVault-backend API; UI feature visibility supplements server authorization.
- Preserve supported single-tenant workflows and existing Ky themes.
- The individual vault keeps search and filters under Vaults in the single left navigation.
  The vault route supplies the template to the user layout through `VaultFilterSlot`. Keep one
  instance as the drawer opens and closes, and remove it when leaving the vault. Verify both
  flavours with the brand gallery.
- The hosted Krotri build requests no website icons and offers no switch for them; the brand
  gallery's `website icons` test proves it for each flavour.
- The hosted Krotri build offers no master password hint and sends none: no field in the password
  forms, no link on sign-in, no `/hint` page. Ky keeps all three. `input-password.component.spec.ts`
  and the brand gallery's `password hints` test prove it for each flavour.
- The hosted Krotri build has no sign-up, trial or browser-extension page: `notOnHosted` in
  `oss-routing.module.ts` sends those addresses to sign-in, and `oss-routing.module.spec.ts` proves
  it, together with the invitation, SSO and recovery addresses that must keep working. The brand
  gallery therefore signs in to Krotri with a recorded account (`brand-gallery/test-account.json`,
  public password, for tests only) and answers the identity provider's part itself.
- No picture or file of another product goes into a build: `brand-gallery/check-build.mjs` fails when
  a merge brings one back. `favicon.ico` is our own mark (`src/favicon.ico`, for Krotri
  `src/favicon-krotri.ico`). `apps/web/brand.js` gives the Krotri start page a description and a
  `<noscript>` that name who runs it.
- Build flavour: `KY_BRAND=krotri` (Docker build arg) is the hosted Krotri build; anything else is Ky (self-hosted). Source copy says KyVault. Code reads names, operator line and legal links from `KY_BRAND` (`libs/common/src/platform/theming/ky-brand.ts`), which reads ky-ui's brand files vendored unchanged in `ky-ui/`. `apps/web/brand.js` rewrites pages, locales, manifest and SVGs for Krotri, never JavaScript. Krotri offers Heather, never Busnes, and vice versa. `brand-gallery/` checks both builds in CI. In the signed-in shell `ky-legal-footer` is the last child of the main column (`<main>`, a flex column; `.ky-content-foot` pushes it to the bottom), never in the sidebar and never fixed (ky-ui #81). Footer contract (owner, 21 Dec 2026): every page ends with ky-ui's `.ky-legal-footer`: EULA · Privacy Policy (Krotri only), then the operator line; no box or notice follows it (what a browser user trusts is said once, on Settings → Security → Keys, from `KY_BRAND.trustText`); same size, spacing and "·" divider as ky-ui `shell.css`, no rule above it, and no licence or copyright in it. The licence line (`© <year> · GPL-3.0 License`, `.ky-license-link`, opens the About dialog) closes the sidebar's account footer (`ky-sidebar-footer`), which on phones is in the navigation drawer; signed-out pages have none, as in ky-ui.
- Hosted SSO-first (`KY_BRAND=krotri`): `apps/web/src/index.html` loads `css/vaultwarden.css`, `/#/login` goes straight to `/#/sso?identifier=00000000-01DC-01DC-01DC-000000000000` (with loop guards on `sso_failed=1` and `signed_out=1`), and `/#/sso` never renders the SSO identifier box. `.github/workflows/publish-main.yml` publishes the attested static `/web-vault` image (`apps/web/Dockerfile` target `web-vault`) at `ghcr.io/busnes-app/kyvault-web:<full sha>-krotri` for `ky-kubernetes` `hosted/build.sh`.

- Hosted keyring unlock (Krotri only, `apps/web/src/app/tenancy/keyring`, KyIdentity spec 2026-12-10): the vault's user key is also wrapped by the suite keyring's Vault subkey. The Krotri build is served with `Integrity-Policy: blocked-destinations=(script)`, so `webpack.base.js` puts SHA-384 SRI on every script (`webpack-subresource-integrity`, `crossorigin="anonymous"`, lazy chunks included, qrious by `KY_QRIOUS_SRI`) and pins the X-Wing WASM by hash (`KY_PQWASM_SRI`); `brand-gallery/check-build.mjs` verifies both on the built output. The WASM is ky-primitives `cmd/pqwasm`, pinned in `apps/web/pqwasm/go.mod` and built by `apps/web/scripts/build-pqwasm.sh` in CI and the Dockerfile; it is never committed. Ship this web build before KyVault-backend sends `Integrity-Policy`.
- `@bitwarden/sdk-internal` is our own build in `vendor/sdk-internal/`: one upstream commit plus one patch that adds one function. Read its `README.md` before changing the SDK version; `scripts/check-vendored-sdk.sh` (CI) pins patch, package and lockfile.
- Hosted Krotri sign-in shows the 64px bird, the branded app name and “Checking your session” in that order while the session or automatic SSO is pending. Keep the static image for reduced motion and show prompts, errors and ready views immediately.

# Work Guidance

# Verification

- Run the checks defined in `.github/workflows/ci.yml` before hand-back.

# Child DOX Index

- `apps/web/src/app/tenancy/AGENTS.md`: authenticated tenant status, feature gating and client-only Personal Recovery Kits.
