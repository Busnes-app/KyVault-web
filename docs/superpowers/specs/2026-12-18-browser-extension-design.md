# Krotri Vault Browser Extension: Architecture & Suite Keyring Unlock

> **Implementation status (`KyVault-web` PR #26 + stacked baseline PR):** This baseline lands the
> verbatim OSS-only `apps/browser/` import from `bitwarden/clients@web-v2026.10.1`
> (`91214c3b978edb5496a32a946451960fe7d44531`, PR #26), followed by this design spec, narrowed
> manifests + permission/CSP/`update_url` audit ([`apps/browser/docs/permissions.md`](../../../apps/browser/docs/permissions.md)),
> disabled unsolicited install welcome / telemetry audit, and a reproducible upstream-fidelity
> verifier ([`scripts/verify-browser-upstream-fidelity.sh`](../../../scripts/verify-browser-upstream-fidelity.sh)).
> **Suite Keyring unlock is NOT wired or enabled in `apps/browser` in this baseline** (enforced by
> `apps/browser/src/ky-baseline-guards.spec.ts` and `apps/web/src/connectors/sso-keyring.spec.ts`,
> which continues dropping `#kh=` for `:clientId=browser`). No extension build from this baseline is
> published to browser stores; the keyring handoff implementation (PR 3 / PR 4 below) requires its
> own council review and tests T3–T5 before any release.

## Context and Decisions

This design specifies our own branded browser extension for KyVault / Krotri Vault, building on:
- `Busnes-app/KyVault-web` (GPL-3.0 fork of `bitwarden/clients` `2026.10.1`, imported from `vaultwarden/vw_web_builds@2470758`)
- `Busnes-app/KyVault-backend` (AGPL-3.0 multi-tenant Vaultwarden fork)
- `KyIdentity-server` Suite Keyring Unlock spec (`docs/superpowers/specs/2026-12-10-vault-keyring-unlock-design.md`)
- `ky-ui` brand registry (`kyvault-extension`: **Krotri Vault extension** / short **Krotri**)

### Owner decisions (18 Dec 2026)

| # | Decision | Choice |
|---|---|---|
| B1 | Suite Keyring unlock in v1 | **Required from day 1.** Without it, hosted keyring-only accounts cannot unlock or initialize in the extension. |
| B2 | Repository location | **Inside `Busnes-app/KyVault-web`** (`apps/browser` alongside `apps/web`, sharing `libs/`). |
| B3 | Store distribution & targets | **Single store listing** (`Krotri Vault extension`), built for **Chrome, Firefox, and Safari** (Edge installs from Chrome Web Store or can share the Chrome MV3 build). |

### Minor design defaults (confirm or override before Phase 2)

| # | Item | Default recommendation |
|---|---|---|
| B4 | Destructive step-up & account management in v1 | Normal CRUD, autofill, passkeys (Chromium), and move-to-trash run in the extension. Step-up-gated actions (permanent delete, purge, attachment delete, adding/removing master password, Personal Recovery Kit, restricted export) link out to the web vault (`vault.krotri.app`). |
| B5 | Firefox manifest version | Keep upstream's default (`MANIFEST_VERSION=2` for Firefox desktop, `MANIFEST_VERSION=3` for Chrome) until upstream promotes Firefox MV3 to default, or opt into Firefox MV3 if AMO requires it. |
| B6 | Safari target scope in v1 | macOS Safari Web Extension first (`apps/browser/src/safari/desktop.xcodeproj`); iOS Safari deferred with Vault mobile unless requested. |
| B7 | Staging / self-hosted switching | Hosted `https://vault.krotri.app` is default; a **"Use self-hosted server"** option lets self-hosted KyVault users connect to their own origin. Staging (`https://vault.staging.krotri.app`) is enabled only in non-production/dev builds or via explicit self-hosted URL when testing. |

---

## 1. Repository Layout & Licensing

### 1.1 Restoring `apps/browser` inside `KyVault-web`

`KyVault-web` was created from `vaultwarden/vw_web_builds@2470758`, which corresponds to upstream `bitwarden/clients` **`2026.10.1`** (`web-v2026.10.1`), with `apps/browser` stripped while root `package.json` already declares `"workspaces": ["apps/*", "e2e", ..., "libs/**/*"]`.

Crucially, `KyVault-web` already carries Krotri/KyVault changes in shared `libs/` that `apps/browser` inherits automatically:
- `libs/common/src/platform/theming/ky-brand.ts` and vendored `ky-ui/` (including `keyring.js`, `keyring.d.ts`, `brand.json`, `brand-krotri.json`)
- `libs/common/src/autofill/services/domain-settings.service.ts` (website icons disabled on Krotri)
- `libs/common/src/vault/services/cipher.service.ts` (preserves item key and omits re-encrypted attachment metadata on normal updates, matching `KyVault-backend` item-history and one-use attachment-ticket invariants)
- `libs/key-management-ui/src/lock/services/lock-component.service.ts` (`UnlockOptions.keyring` and `unlockWithKeyring?()`)
- `libs/angular/src/auth/guards/auth.guard.ts` (keyring unlock / `TdeOffboardingUntrustedDevice` guard behavior)

**Import plan:**
1. Import `apps/browser/` (and any pruned browser-only npm devDependencies or root config entries) from upstream `bitwarden/clients` tag `web-v2026.10.1` in a clean, reviewable upstream-import commit.
2. Keep **GPL-3.0 OSS builds only**: never import or reference `bitwarden_license/` commercial modules. All build scripts target OSS webpack configs (`build:prod:chrome`, `build:prod:firefox`, `build:prod:safari`).
3. Maintain GPL-3.0 license notices and explicit non-affiliation with Bitwarden, Inc.

### 1.2 Shared Keyring Module

Currently `apps/web/src/app/tenancy/keyring/` (`vault-keyring.service.ts`, `pqwasm.ts`, `keyring-unlock.component.ts`, guards) lives inside `apps/web`. Extract the protocol core and `pqwasm` loader into a shared internal library under `libs/` (or `@bitwarden/common` / `libs/ky-keyring`) so both `apps/web` and `apps/browser` share:
- `keyringExpected(origin)` and `wrapContext(...)`
- `pqwasm` X-Wing adapter (`xwingGenerate`, `xwingOpen`) with SHA-384 integrity pin verification (`KY_PQWASM_SRI`)
- `storedWrap`, `initialize` (first-open 97-byte `keyring/1` wrap + `POST /api/tenancy/keyring/initialize` + `409` race recovery), and `openEnvelope` → `unlockWithDecryptedUserKey`
- `KEYRING_SATISFIES` (`SsoNewJitProvisionedUser`, `TdeOffboardingUntrustedDevice`) and `STEP_UP_REQUIRED` / `NO_WRAP` constants

`apps/browser/scripts/build-pqwasm.sh` (or a shared `scripts/build-pqwasm.sh` invoked by both `apps/web` and `apps/browser`) builds `pq.wasm` and `wasm_exec.js` from the same pinned `ky-primitives/cmd/pqwasm` module (`go.mod`) with `-trimpath -buildvcs=false -ldflags='-s -w -buildid='` for byte-reproducible builds.

---

## 2. Single Store Listing & Dual-Mode Behavior

The extension ships as one listing per browser store using `ky-ui`'s `kyvault-extension` product definition (`brand-krotri.json`):
- **Name:** `Krotri Vault extension`
- **Short name:** `Krotri`
- **Theme default:** Heather (`ky-ui` tokens; no Bitwarden blue illustrations or shield icons)
- **Icons:** Krotri Vault mark in unlocked, locked, and logged-out states (`16, 19, 32, 38, 48, 96, 128`)
- **Firefox Gecko ID:** Replace Bitwarden's `{446900e4-71c2-419f-a6a7-df9c091e268b}` with our own ID (e.g., `vault@krotri.app`).
- **Safari Bundle IDs:** `app.krotri.vault` (macOS container app) and `app.krotri.vault.safari-extension` (extension target), App Group `group.app.krotri.vault`.

### 2.1 Hosted Krotri Mode vs. Self-Hosted Mode

Because one extension serves both hosted Krotri users and self-hosted KyVault users (matching `Krotri Verify`):

| Behavior | Connected to Hosted Krotri (`vault.krotri.app`, default) | Connected to Self-Hosted Server (user-configured URL) |
|---|---|---|
| **Default login screen** | One-button **"Continue with Krotri Account"** (SSO with `identifier=00000000-01DC-01DC-01DC-000000000000`); no email/password form, no Bitwarden US/EU region selector, no "Create account". | Standard email + master password or Enterprise SSO form; no Bitwarden cloud defaults. |
| **Suite Keyring unlock** | **Enabled.** Strictly gated on an exact origin allowlist (`HOSTED_VAULT_ORIGINS`). | **Disabled.** Never generates/sends `keyring_pk`, never captures `#kh=`, never calls `/api/tenancy/keyring/*`. |
| **Website icons** | **Forced off** (`ICON_SERVICE=none`); toggle hidden. No saved site domain ever leaves the browser to fetch an icon. | Follows server/user preference as in self-hosted `KyVault-web`. |
| **Multi-tenant route alignment** | Hides Sends tab, org/collection creation, self-service email change/account deletion, and API-key/password login (matching `KyVault-backend/src/api/multi_tenant_routes.txt`). | Standard self-hosted feature set. |
| **Telemetry & external services** | Bitwarden telemetry, Sentry, and third-party email-alias / HIBP / 2FA-directory calls disabled by default unless explicitly opted in. | Same privacy-preserving defaults. |
| **Foreign brand hygiene** | Zero `Bitwarden` strings, logos, or `bitwarden.com` links in UI, manifest, or locales. | Same. |

---

## 3. Suite Keyring Unlock Protocol for the Browser Extension

### 3.1 Why the Existing Web Flow Cannot Just Be Called from the Extension Background

1. **`KyVault-backend` rejects `client_id = "browser"`:** `check_keyring_start` (`src/api/core/keyring.rs:104-111`) accepts only `client_id == "web"`.
2. **Cross-context cookie partitioning (Firefox & Safari):** `POST /identity/connect/authorize/keyring` sets an `HttpOnly; SameSite=Lax; Secure` cookie `VW_SSO_BINDING` on `vault.krotri.app`, which `GET /identity/connect/oidc-signin` validates (`src/api/identity.rs:1447-1474`). If the extension issues that `POST` from its background worker (`chrome-extension://` / `moz-extension://` / `safari-web-extension://`), Firefox Containers / Total Cookie Protection and Safari ITP can place the cookie in a different jar than the top-level browser tab that completes `/oidc-signin`, breaking sign-in.
3. **`#kh=` handoff on `sso-connector.html`:** `apps/web/src/connectors/sso.ts:26-28` currently drops `#kh=` for `:clientId=browser` and delivers `code`/`state` to the extension via `window.postMessage` (which is readable by page scripts and must **never** carry `#kh=`).

### 3.2 End-to-End Flow (Chrome, Firefox, and Safari)

Notice two key properties already present in upstream Bitwarden + `KyVault-backend`:
- Upstream `apps/browser` **already launches SSO by opening a top-level browser tab to `{webVaultUrl}/#/sso?...`** (`extension-login-component.service.ts:53-68`), NOT by calling `/identity/connect/authorize` directly from the background worker.
- `KyVault-backend` **already forces `redirect_uri = "{DOMAIN}/sso-connector.html"`** for both `client_id = "web"` and `client_id = "browser"` (`src/sso.rs:205`) — never a custom scheme or `localhost`.

This gives us a clean flow that works identically on Chrome, Firefox (including Containers), and Safari without cross-context cookie issues:

```
Extension (origin: *-extension://)        Top-level Tab (vault.krotri.app)       KyVault-backend + KyIdentity
----------------------------------        --------------------------------       ----------------------------
1. Generate X-Wing (seed, keyring_pk)
   via extension pqwasm; store seed in
   extension IndexedDB (10m TTL).
   Generate PKCE verifier/challenge &
   state (...:clientId=browser).
2. Open tab:
   https://vault.krotri.app/#/sso?
   clientId=browser&state=...&
   codeChallenge=...&identifier=0000...&
   keyringPk=<pk>[&fresh=1]
   (all inside # fragment -> never sent
    in HTTP GET or access logs)
                                     ---> 3. sso.component.ts scrubs keyringPk
                                             from hash via replaceState, calls
                                             same-origin POST
                                             /identity/connect/authorize/keyring
                                             (client_id=browser, keyring_pk, ...)
                                                                            ---> 4. Validates client_id in
                                                                                    {"web","browser"}, S256,
                                                                                    valid_keyring_pk(pk).
                                                                                    Sets VW_SSO_BINDING cookie
                                                                                    in THIS top-level tab's
                                                                                    first-party cookie jar.
                                                                                    Returns { url }.
                                          5. assertAuthorizeUrl(url, issuer, pk)
                                             Navigates sameWindow -> id.krotri.app
                                                                            ---> 6. User signs in / approves
                                                                                    keyring handoff on
                                                                                    id.krotri.app.
                                                                                    Redirects to
                                                                                    /identity/connect/oidc-signin
                                                                                    ?code&state#kh=...
                                                                                 7. Checks VW_SSO_BINDING cookie.
                                                                                    307 -> /sso-connector.html
                                                                                    ?code&state&scope&iss
                                                                                    (preserves #kh= ONLY because
                                                                                     sso_auth.keyring_pk.is_some())
                                     <--- 8. Extension's isolated-world
                                             document_start content script on
                                             vault.krotri.app/sso-connector.html
                                             captures & strips #kh= via
                                             replaceState BEFORE page JS runs,
                                             sends {code, state, fragment} via
                                             chrome.runtime.sendMessage to
                                             extension background.
9. Background verifies state matches
   pending SSO, exchanges code +
   code_verifier at
   POST /identity/connect/token.                                            ---> 10. Validates handoff claim
                                                                                     matches org_id and
                                                                                     sso_auth.keyring_pk.
                                                                                     Issues tokens + writes
                                                                                     sso_keyring_bindings row
                                                                                     (60s TTL, device+user+sid).
11. Extension calls
    POST /api/tenancy/keyring/binding.                                      ---> 12. Single-use claim; if
                                                                                     uninitialised & delivered,
                                                                                     grants 60s sso_key_setup
                                                                                     allowance.
13. Extension runs consumeHandoff with
    seed from extension IndexedDB +
    pqwasm -> derives non-extractable
    kek, wipes seed immediately.
14. Extension calls GET /api/tenancy/keyring:
    - 200 wrap: openEnvelope -> UserKey -> unlockWithDecryptedUserKey
    - 404 + allowance: create UserKey + RSA keypair, seal keyring/1,
      POST /api/tenancy/keyring/initialize (on 409 race: re-fetch wrap)
      -> unlockWithDecryptedUserKey
    - 404 + hasMasterPassword: route to master-password unlock
    - Failure: keep locked, offer "Unlock with Krotri Account"
```

### 3.3 Exact Invariants & Details for Each Step

#### Step 2 & 3 — Passing `keyringPk` to `/#/sso`
- `ExtensionLoginComponentService` only activates the keyring flow when `env.getWebVaultUrl()` matches `HOSTED_VAULT_ORIGINS` (`https://vault.krotri.app`, plus `https://vault.staging.krotri.app` in staging/dev builds).
- `keyring_pk` is placed in Angular's `#/sso?...` hash parameters (never the HTTP query string) so it never hits server/proxy access logs.
- As soon as `sso.component.ts` reads `keyringPk` and `fresh` for `clientId === ClientType.Browser`, it removes `keyringPk` from the URL via `history.replaceState` before calling `POST /identity/connect/authorize/keyring`.
- `sso.component.ts` passes `client_id=browser` and `keyring_pk` (the extension's public key — **NOT** a key generated by the web app!) to `POST /identity/connect/authorize/keyring`, verifies the returned URL with `assertAuthorizeUrl(url, { issuerOrigin: expected.issuer, keyringPk })`, and navigates `sameWindow: true`.
- **No seed is stored on `vault.krotri.app`:** the web app neither calls `beginHandoff` nor touches `vault.krotri.app`'s IndexedDB for `clientId=browser`.

#### Step 4, 7, 10 — `KyVault-backend` Changes
The server diff is intentionally minimal and preserves every invariant of `2026-12-10-vault-keyring-unlock-design.md`:
- `src/api/core/keyring.rs` (`check_keyring_start`): change `client_id != "web"` to `!matches!(client_id, "web" | "browser")`. Both map to `{DOMAIN}/sso-connector.html` in `src/sso.rs:205`.
- `src/api/identity.rs` (`authorize_keyring`, `oidcsignin_redirect`): unchanged — `seal_fragment` already keys on `sso_auth.keyring_pk.is_none()`, so:
  - Stock `browser` SSO (`GET /identity/connect/authorize`) has `keyring_pk = None` → callback appends explicit `#` and drops `#kh=`.
  - Branded `browser` keyring SSO (`POST /identity/connect/authorize/keyring`) has `keyring_pk = Some(pk)` → callback omits `#` so `#kh=` survives to `sso-connector.html`.
- `src/api/core/keyring.rs` (`check_handoff_claim`, `binding_for`, `claim_binding`, `initialize`): **unchanged!** `binding_for` already uses Vault's OIDC client (`kyvault`) and `{DOMAIN}/identity/connect/oidc-signin`, which are identical for `web` and `browser`.
- `src/api/core/keyring.rs` (`FINISH_SETUP`): update message to `"Finish setting up Krotri Vault in the web vault or a Krotri Vault app."` (or keep exact string if any test pins it verbatim — check tests before changing).

#### Step 8 — Isolated-World `#kh=` Capture on `sso-connector.html`
- Manifest registers a lightweight, dedicated content script (or branch inside `content-message-handler.ts`, which already runs at `"run_at": "document_start"` with `"all_frames": false`):
  - Active **only** when `window.top === window`, `HOSTED_VAULT_ORIGINS.has(location.origin)`, `location.pathname.endsWith("/sso-connector.html")`, and URL query `state` contains `:clientId=browser`.
  - Runs at `document_start` in the extension's **isolated world**, before `sso-connector.html`'s `<script>` executes.
  - Calls `captureFragment()` (parses `kh`, `kh_pk`, `kh_kv`, `kh_rv` and immediately calls `history.replaceState(history.state, "", location.pathname + location.search)`).
  - Sends `{ command: "kyKeyringAuthResult", code, state, fragment, origin: location.origin }` via `chrome.runtime.sendMessage(...)` (or `browser.runtime.sendMessage`).
  - **Never** uses `window.postMessage` for `fragment`.
- Meanwhile, `apps/web/src/connectors/sso.ts` **continues to drop `#kh=`** on its `:clientId=browser` branch (defence in depth if a stock extension or no extension is installed) and still renders the localized `ssoHandOffMessage` ("You may close this tab") and posts `{ command: "authResult", code, state, lastpass }`.
- In the extension background handler (`runtime.background.ts`):
  - When a pending keyring SSO exists for `state`, `kyKeyringAuthResult` consumes `state` (single-use) and runs the token exchange + keyring claim/unlock, ignoring any duplicate plain `authResult` for that same `state`.
  - If the user is on a self-hosted server (no pending keyring flow), plain `authResult` works exactly as upstream Bitwarden.
  - Validate `sender.tab` and `sender.origin` (Chrome/Firefox/Safari `MessageSender.url` / `origin`) in the background listener — reject `kyKeyringAuthResult` from any sender whose origin is not in `HOSTED_VAULT_ORIGINS` or whose pathname is not `/sso-connector.html`.

#### Step 13 & 14 — Extension Unlock, First Open & Failure States
- `consumeHandoff` runs with `persistKek: false` (D6: subkey KEK is never persisted to disk; it exists in memory only long enough to unwrap or seal the 97-byte `keyring/1` envelope, then is dropped).
- `expected` passed to `consumeHandoff` is `keyringExpected(hostedVaultOrigin)` (`issuer: id.krotri.app`, `clientId: "kyvault"`, `redirectUri: https://vault.krotri.app/identity/connect/oidc-signin`).
- **First open on an uninitialised account:** If `GET /api/tenancy/keyring` returns `404 NO_WRAP` and `binding.allowance === true`, the extension generates the 64-byte `UserKey` + RSA keypair, seals `keyring/1`, calls `POST /api/tenancy/keyring/initialize`, and unlocks. On `409` (race), it re-fetches `GET /api/tenancy/keyring` and unlocks with the winner's wrap.
- **Uninitialised account without allowance** (e.g., allowance expired > 60 s): show a screen linking to `https://vault.krotri.app` to complete setup, or let the user restart *"Unlock with Krotri Account"*.
- **Failure states** (`continued_without_key`, `seed_missing`, `binding_expired`, `decrypt_failed`, `rate_limited`): leave the vault locked, wipe any temporary seed/buffer, never show a master-password form on a keyring-only account, and offer *"Unlock with Krotri Account"* (plus master password only when `hasMasterPassword === true`).
- **`export_only` sessions:** `GET /api/sync` answers `403`; the extension informs the user to open `https://vault.krotri.app` to download their restricted export and logs out cleanly.

---

## 4. Local Key Custody, Locking & Session Revocation

1. **Unlocked `UserKey` storage (matching upstream Bitwarden extension architecture):**
   - **Chrome MV3:** Unlocked `UserKey` lives in `chrome.storage.session` (in-memory only, never written to disk, cleared automatically on browser close or lock) so MV3 service-worker restarts do not prematurely lock the vault during the configured vault timeout.
   - **Firefox (MV2 persistent/event background or MV3):** Background memory / `browser.storage.session` (in-memory only).
   - **Safari:** Background page / `browser.storage.session` (verify persistence across Safari popover closes and macOS sleep/wake; fall back to in-memory background + explicit lock on background termination, never writing raw `UserKey` to `storage.local`).
2. **Never persist `kek`, `seed`, or `#kh=`:**
   - `seed` is deleted immediately upon `consumeHandoff` (or after its 10-minute TTL via `purgeSeeds`).
   - `kek` is created with `persistKek: false` and dropped as soon as `UserKey` is unwrapped/sealed (D6).
   - On any lock or logout (`ExtensionLockService` / `activeAccountStatus$` transition out of `Unlocked`), clear `UserKey`, `kek`, and any pending handoff seeds.
3. **Lock screen (`ExtensionLockComponentService`):**
   - Implements `LockComponentService.unlockWithKeyring()` using the shared `UnlockOptions.keyring` hook already in `libs/key-management-ui`.
   - Clicking **"Unlock with Krotri Account"** starts a fresh keyring SSO (`fresh=1`, triggering `prompt=login` + `max_age=0` at KyIdentity per D6) in a new browser tab, unlocks the extension on completion, and closes the handoff tab.
   - Optional local PIN unlock remains available per upstream Bitwarden (PIN wraps `UserKey` locally with PBKDF2/Argon2; never weakens server-side revocation).
   - Biometric unlock via native desktop messaging is disabled/hidden until a Krotri Vault desktop app exists (do not prompt users to install Bitwarden Desktop).
4. **Hosted session ceilings & revocation (`MULTI_TENANCY.md`):**
   - Respect hosted 15-min access tokens and 8h sliding / 24h absolute refresh ceilings.
   - On `POST /identity/connect/token` refresh failure with `400 {"error": "invalid_grant", "ky_error": "device_revoked"}` (account erasure, tenant purge, or *Log out all sessions* tombstone), immediately wipe all local encrypted vault data, keys, and tokens for that account and return to the signed-out screen.
   - On `5xx` / `429` / network errors during refresh, do not log out or wipe local state.

---

## 5. Threat Model & Trust Boundaries

| Threat | Mitigation |
|---|---|
| **Arbitrary web page triggers `authResult` or `kyKeyringAuthResult`** | Background validates `MessageSender.origin` against `HOSTED_VAULT_ORIGINS` and `pathname === "/sso-connector.html"`, and requires an active, single-use `state` generated by the extension. |
| **Page script on `sso-connector.html` tries to read `#kh=`** | Extension content script runs at `document_start` in the isolated world and strips `#kh=` with `history.replaceState` before page scripts execute; `#kh=` is never sent via `window.postMessage`; even if read, `#kh=` is X-Wing ciphertext sealed to `seed` held exclusively in the extension's IndexedDB. |
| **Compromised `vault.krotri.app` swaps `keyring_pk` during step 3** | Matches the existing suite web threat model (`2026-12-07-app-keyring-integration-design.md`). Additionally, the extension rejects any callback where `kh_pk !== localKeyringPk` or `binding.keyring_pk !== localKeyringPk`, so the extension itself cannot be tricked into unlocking with a forged handoff. |
| **Stock Bitwarden extension signs into hosted Krotri** | Stock extension uses `GET /identity/connect/authorize` (no `keyring_pk`), so `seal_fragment` appends `#` and strips `#kh=`; `check_handoff_claim` rejects any `delivered=true` without `keyring_pk`; `refuse_stock_first_key` blocks `set-password` on uninitialised accounts. Behavior in `2026-12-10-vault-keyring-unlock-design.md` §4 is unchanged. |
| **Self-hosted server impersonates Krotri keyring flow** | Keyring start, `#kh=` capture, and `/api/tenancy/keyring/*` calls are hard-gated to `HOSTED_VAULT_ORIGINS`. Self-hosted origins cannot trigger `kyKeyringAuthResult` or obtain a Krotri keyring handoff. |
| **Firefox Containers / Safari ITP cookie isolation** | `POST /identity/connect/authorize/keyring` runs same-origin inside the top-level `vault.krotri.app` tab, so `VW_SSO_BINDING` is set and read in the exact same first-party cookie partition. |

---

## 6. Backend, Infrastructure, Safari & Store Requirements

### 6.1 `KyVault-backend` & `ky-kubernetes`
- **CSP `frame-ancestors`** (`KyVault-backend/src/util.rs:116-120`): add our Chrome Web Store extension ID (once reserved) alongside or via `ALLOWED_IFRAME_ANCESTORS` in `ky-kubernetes` (needed for WebAuthn / connector iframes). Firefox (`moz-extension://*`) is already permitted; verify whether Safari needs `safari-web-extension://*` in `frame-ancestors`.
- **CORS** (`KyVault-backend/src/util.rs:170-184`): verify `Origin: safari-web-extension://<uuid>` (in addition to `file://`) for Safari Web Extension requests if Safari sends an `Origin` header on credentialed or preflighted API calls, and verify S3 attachment bucket CORS if attachments are downloaded from the extension.
- **No `KyIdentity-server` changes required:** KyIdentity already accepts `keyring_pk` from Vault's confidential OIDC client `kyvault` and redirects to `{DOMAIN}/identity/connect/oidc-signin`.

### 6.2 Safari Packaging (`apps/browser/src/safari/`)
- Upstream `apps/browser/src/safari/desktop.xcodeproj` wraps the built `build/` web extension bundle into a macOS Swift host app + Safari Web Extension target.
- Rebrand `Info.plist`, `Assets.xcassets`, `ViewController.swift`, entitlements, and bundle IDs (`app.krotri.vault` / `app.krotri.vault.safari-extension`).
- Remove Bitwarden desktop-app native messaging hooks unless/until Krotri Vault Desktop exists.
- Signing & distribution: Apple Developer ID / Mac App Store distribution certificates, notarization, and macOS Xcode build job (local signing Mac or macOS CI runner).

### 6.3 Browser Stores & Supply-Chain Hygiene (matching `Busnes-app/kyverify`)
- **Reserve fixed IDs early:**
  - Chrome Web Store: generate/pin extension key so the extension ID is fixed before shipping `KyVault-backend` CSP updates.
  - Firefox AMO: reserve `vault@krotri.app` and automate the AMO source-code submission archive (required because webpack + `pq.wasm` are compiled).
  - Apple App Store Connect: reserve `app.krotri.vault` + extension App ID.
- **Documentation & review prep:**
  - `apps/browser/docs/permissions.md` justifying every manifest permission (Chrome Web Store and AMO scrutinize password managers).
  - Reproducible build verification (`verify:reproducible`) for Chrome `.zip` and Firefox `.xpi` (including reproducible `pq.wasm`).
  - Reviewer instructions + test account flow for SSO sign-in.

---

## 7. Work Items & Verification Matrix

### PR sequence

1. **PR 1 (`KyVault-backend`):**
   - Allow `client_id = "browser"` in `keyring::check_keyring_start` (`src/api/core/keyring.rs`).
   - Add Rust unit/integration tests covering:
     - `POST /identity/connect/authorize/keyring` succeeds for `client_id=browser` with valid X-Wing `keyring_pk` and forces `redirect_uri = {DOMAIN}/sso-connector.html`
     - `POST /identity/connect/authorize/keyring` still rejects `desktop`, `mobile`, `cli`, non-`S256`, invalid `keyring_pk`, and `kykeyring.` step-up prefix
     - `GET /identity/connect/authorize` with `client_id=browser` still rejects `keyring_pk` (`400`) and appends `#` via `seal_fragment` on `oidc-signin`
     - `POST /identity/connect/token` + `POST /api/tenancy/keyring/binding` + `POST /api/tenancy/keyring/initialize` end-to-end with `client_id=browser`
   - Add Safari/extension `frame-ancestors` / CORS updates once IDs are reserved.

2. **PR 2 (`KyVault-web` #25 — design spec + audited upstream baseline, keyring unlock disabled):**
   - Land this design spec plus OSS-only `apps/browser` from `bitwarden/clients@web-v2026.10.1` (`91214c3b978edb5496a32a946451960fe7d44531`).
   - Narrow manifests (remove `<all_urls>`, `file:///*`, `notifications`, and Safari `webRequestBlocking`/`webRequestAuthProvider`; OS browser notifications are intentionally disabled in this baseline), document every retained permission, per-browser CSP, and absence of `update_url` in `apps/browser/docs/permissions.md`.
   - Disable unsolicited third-party welcome tab on install (`BrowserInitialInstallService`), verify zero Sentry/analytics SDKs (`config/base.json`'s `flags.sdk: true` is the local Rust crypto WASM SDK, not telemetry), and enforce all baseline invariants in `apps/browser/src/ky-baseline-guards.spec.ts` plus `scripts/verify-browser-upstream-fidelity.sh`.
   - Keep Suite Keyring unlock disabled/unwired in `apps/browser` until PR 3/4 (which gets its own council round + T3–T5 tests).
   - Verify `build:prod:chrome`, `build:prod:firefox`, `build:prod:safari`, `lint`, `test:types`, and `apps/browser`, `apps/web`, and `libs` Jest suites stay green.

3. **PR 3 (`KyVault-web` — shared keyring & connector wiring):**
   - Extract shared keyring service + `pqwasm` adapter into a shared workspace lib.
   - Update `sso.component.ts` to accept `keyringPk` / `fresh` in `#/sso` for `clientId=browser`, scrub `keyringPk` from the hash, and POST `/identity/connect/authorize/keyring` same-origin without writing to web IndexedDB.
   - Keep `apps/web/src/connectors/sso.ts` dropping `#kh=` on `:clientId=browser` (and verify web SRI / `brand-gallery/check-build.mjs` stay green).

4. **PR 4 (`KyVault-web` — extension keyring, branding, single-listing UX & Safari wrapper):**
   - Wire `ExtensionLoginComponentService`, isolated-world `document_start` `#kh=` capture on `sso-connector.html`, background `kyKeyringAuthResult` handler (with `MessageSender` origin validation), `ExtensionLockComponentService` (`unlockWithKeyring`), `device_revoked` wipe, and `export_only` notice.
   - Apply `kyvault-extension` branding (manifest, icons, locales, Heather theme, hosted default + self-hosted switcher, icons-off enforcement, telemetry removal).
   - Rebrand `apps/browser/src/safari/` Xcode wrapper.

5. **PR 5 (`KyVault-web` CI + `ky-kubernetes`):**
   - Add extension build, reproducible archive check, brand-leak check, and Playwright E2E suite (Chrome + Firefox against local `KyVault-backend` + `KyIdentity-server`) to CI.
   - Update `ky-kubernetes` `ALLOWED_IFRAME_ANCESTORS` and web/dashboard extension install links once store listings go live.

### Required verification tests

| # | Test | Proves |
|---|---|---|
| T1 | Backend unit: `browser` keyring authorize + `oidc-signin` fragment preservation vs. stock `browser` `#` stripping | Stock extensions never receive `#kh=`; branded `browser` receives `#kh=` only on `{DOMAIN}/sso-connector.html`. |
| T2 | Backend integration: `browser` token exchange → `binding` → `initialize` → `409` race → `get_keyring` | Full server lifecycle works for `client_id=browser` without regressing `web` or `mobile`. |
| T3 | Extension unit: `document_start` script captures & strips `#kh=` on `vault.krotri.app/sso-connector.html`, ignores non-allowlisted origins and iframes | `#kh=` never reaches page scripts, `window.postMessage`, or self-hosted origins. |
| T4 | Extension unit: background rejects `kyKeyringAuthResult` from spoofed sender origin or mismatched/replayed `state` | Compromised tab cannot inject a handoff into the extension. |
| T5 | Extension unit: `consumeHandoff` rejects mismatched `kh_pk`, wipes `seed`, and never persists `kek` (`persistKek: false`) | D6 invariant and compromised-server protection hold in the extension. |
| T6 | Extension E2E (Chrome + Firefox): first open on uninitialised hosted account → autofill → lock → *Unlock with Krotri Account* (`fresh=1`) | End-to-end UX works across Chromium MV3 and Firefox (including cookie jar isolation). |
| T7 | Extension E2E: `device_revoked` refresh response wipes local vault and signs out; `503` leaves session intact | Revocation and outage resilience match mobile/web specs. |
| T8 | Extension E2E: self-hosted server login works with password/SSO and sends zero requests to `id.krotri.app` or `/api/tenancy/keyring/*` | Single listing cleanly supports self-hosted KyVault without Krotri coupling. |
| T9 | Brand & privacy audit: zero `Bitwarden` strings/marks/URLs in built Chrome/Firefox/Safari bundles; zero website-icon network requests in hosted mode | Brand compliance and `ICON_SERVICE=none` privacy guarantee hold. |
| T10 | Manual macOS Safari verification: SSO + keyring first open, unlock after popup close, autofill, lock, and revocation | Safari ITP / WebExtension storage & cookie handling verified on real Safari. |
