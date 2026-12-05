# Purpose

KyVault web vault: the Angular client for KyVault-backend, retaining upstream single-tenant compatibility.

# Ownership

- `apps/web` owns the web application; shared Bitwarden libraries remain under `libs`.
- Existing subtree `CLAUDE.md` files carry platform constraints.

# Local Contracts

- Match the merged KyVault-backend API; UI feature visibility supplements server authorization.
- Preserve supported single-tenant workflows and existing Ky themes.
- Build flavour: `KY_BRAND=krotri` (Docker build arg) is the hosted Krotri build; anything else is Ky (self-hosted). Source copy says KyVault. Code reads names, operator line and legal links from `KY_BRAND` (`libs/common/src/platform/theming/ky-brand.ts`), which reads ky-ui's brand files vendored unchanged in `ky-ui/`. `apps/web/brand.js` rewrites pages, locales, manifest and SVGs for Krotri, never JavaScript. Krotri offers Heather, never Busnes, and vice versa. `brand-gallery/` checks both builds in CI.

# Work Guidance

# Verification

- Run the checks defined in `.github/workflows/ci.yml` before hand-back.

# Child DOX Index

- `apps/web/src/app/tenancy/AGENTS.md`: authenticated tenant status, feature gating and client-only Personal Recovery Kits.
