# Browser Extension Permissions, CSP, and Outbound Traffic Justification

This document justifies every permission, content-script match pattern, Content Security Policy
(CSP), and outbound network behavior in `apps/browser` for Chrome (MV3), Firefox (MV2), and
Safari (MV2).

## 1. Narrowed and Removed Permissions (vs. Upstream `bitwarden/clients@91214c3b`)

| Change                                                                                                   | Targets                                   | Rationale                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Removed `<all_urls>` and `*://*/*` in favor of `https://*/*` and `http://*/*`                            | Firefox (MV2), Safari (MV2)               | Eliminates `file:///*`, `ftp:///*`, and other non-HTTP(S) schemes; matches Chrome MV3 `host_permissions`.                                                                                                                                                                                                                           |
| Narrowed `content_scripts[*].matches` from `["*://*/*", "file:///*"]` to `["https://*/*", "http://*/*"]` | Chrome (MV3), Firefox (MV2), Safari (MV2) | Prevents content-script injection into local `file://` documents.                                                                                                                                                                                                                                                                   |
| Removed `notifications` permission (neither required nor optional)                                       | Chrome (MV3), Firefox (MV2)               | OS browser notifications are intentionally disabled in this baseline. `BrowserSystemNotificationService` checks `isNotificationsSupported()` (`chrome.notifications != null`) and cleanly falls back to `UnsupportedSystemNotificationsService` without requesting or holding the permission. Safari already omits `notifications`. |
| Removed `webRequestBlocking` (MV2) and `webRequestAuthProvider` (MV3) from Safari                        | Safari                                    | Safari does not dispatch `webRequest.onAuthRequired` for HTTP auth challenges (`apps/browser/src/autofill/background/web-request.background.ts:236`).                                                                                                                                                                               |

## 2. Required Permissions Justification

| Permission                                                                    | Browsers                                                     | Justification and Code Owner                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `https://*/*`, `http://*/*` (`host_permissions` in MV3, `permissions` in MV2) | Chrome, Firefox, Safari                                      | Core password-manager autofill and passkey support across arbitrary websites the user visits (`apps/browser/src/autofill/`).                                                                                                           |
| `activeTab`                                                                   | Chrome (MV3)                                                 | Allows on-demand autofill and popup context lookup for the currently active tab.                                                                                                                                                       |
| `alarms`                                                                      | Chrome, Firefox, Safari                                      | Drives vault lock timeouts, background sync scheduling, and clipboard clear timers (`TaskSchedulerService`).                                                                                                                           |
| `clipboardRead`                                                               | Chrome, Firefox, Safari                                      | Used only by timed clipboard auto-clear to check whether the clipboard still holds the secret copied by Vault before clearing it (`BrowserClipboardService.read`), so unrelated user clipboard contents are not overwritten.           |
| `clipboardWrite`                                                              | Chrome, Firefox, Safari                                      | Copies usernames, passwords, passkeys, and TOTP codes to the clipboard and clears them after the configured timeout.                                                                                                                   |
| `contextMenus`                                                                | Chrome, Firefox, Safari                                      | Provides right-click context-menu autofill and password-generation actions (`apps/browser/src/autofill/background/context-menu.background.ts`).                                                                                        |
| `idle`                                                                        | Chrome, Firefox, Safari                                      | Detects system idle/lock state to enforce vault lock timeouts (`apps/browser/src/background/idle.background.ts`).                                                                                                                      |
| `offscreen`                                                                   | Chrome (MV3)                                                 | Required in Chromium MV3 for clipboard operations and DOM-dependent helpers unavailable in the MV3 service worker.                                                                                                                     |
| `scripting`                                                                   | Chrome (MV3)                                                 | Injects autofill scripts dynamically when needed in MV3.                                                                                                                                                                               |
| `sidePanel`                                                                   | Chrome (MV3)                                                 | Enables optional browser side-panel UI (`sidepanel-disabled.html` / popup view).                                                                                                                                                       |
| `storage`                                                                     | Chrome, Firefox, Safari                                      | Stores encrypted vault ciphers, settings, and MV3 `storage.session` in-memory unlocked state.                                                                                                                                          |
| `tabs`                                                                        | Chrome, Firefox, Safari                                      | Reads the active tab's URL for URI matching, badge cipher counts, and SSO/WebAuthn tab handoff.                                                                                                                                        |
| `unlimitedStorage`                                                            | Chrome, Firefox, Safari                                      | Prevents `storage.local` quota eviction (5–10 MiB default) for large encrypted vaults.                                                                                                                                                 |
| `webNavigation`                                                               | Chrome, Firefox, Safari                                      | Detects frame/page navigations to refresh autofill state and clear stale inline overlays.                                                                                                                                              |
| `webRequest`                                                                  | Chrome, Firefox, Safari                                      | Observes form submission completions for save/update login prompts (`overlay-notifications.background.ts`) and reads `Permissions-Policy` response headers for FIDO2 passkey checks (`permissions-policy-header-cache.background.ts`). |
| `webRequestAuthProvider` (MV3) / `webRequestBlocking` (MV2)                   | Chrome (MV3), Firefox (MV2)                                  | Handles HTTP Basic/Digest authentication prompts (`chrome.webRequest.onAuthRequired` in `web-request.background.ts`). Omitted on Safari.                                                                                               |
| `nativeMessaging`                                                             | Safari (required); Chrome & Firefox (`optional_permissions`) | Safari Web Extensions communicate with their Swift host container via native messaging and do not support `optional_permissions`. Kept optional on Chrome and Firefox so it is never granted by default.                               |

## 3. Optional Permissions

| Permission        | Browsers        | Justification                                                                                           |
| ----------------- | --------------- | ------------------------------------------------------------------------------------------------------- |
| `nativeMessaging` | Chrome, Firefox | Opt-in only (future desktop app biometric bridge).                                                      |
| `privacy`         | Chrome, Firefox | Opt-in toggle for disabling the browser's built-in password manager (`services.passwordSavingEnabled`). |

## 4. Content Security Policy (CSP) and `update_url` Audit

Verified programmatically across generated Chrome, Firefox, and Safari manifests in
`apps/browser/src/ky-baseline-guards.spec.ts`:

| Target        | Generated CSP                                                                                                                              | `update_url`                                                        |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Chrome (MV3)  | `extension_pages`: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`<br>`sandbox`: `sandbox allow-scripts; script-src 'self'`      | Absent                                                              |
| Firefox (MV2) | `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'` (`sandbox` removed via `__firefox__sandbox: null`)                               | Absent (both top-level and under `browser_specific_settings.gecko`) |
| Safari (MV2)  | `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`<br>`sandbox.content_security_policy`: `sandbox allow-scripts; script-src 'self'` | Absent                                                              |

- `'wasm-unsafe-eval'` is required to instantiate the local Rust cryptographic SDK WebAssembly
  module (`@bitwarden/sdk-internal`) and, in the follow-up keyring PR, `pq.wasm` (X-Wing).
- Neither `'unsafe-inline'` nor `'unsafe-eval'` is permitted in any manifest.
- No `update_url` is set in any manifest; updates are served exclusively by each browser's official
  store (Chrome Web Store, Firefox AMO, Apple App Store).

## 5. Telemetry, Sentry, and Startup Network Audit

- **`config/base.json` (`"flags": { "sdk": true }`):** Enables the local WebAssembly cryptographic
  SDK (`@bitwarden/sdk-internal`), **not** telemetry or crash reporting.
- **Zero Sentry or third-party analytics:** No `@sentry/*` packages, Sentry DSNs, or third-party
  analytics SDKs exist in `package.json` or `apps/browser/src/`.
- **No welcome-page call-home on install:** `BrowserInitialInstallService.displayWelcomePage()` is
  disabled (`apps/browser/src/platform/services/browser-initial-install.service.ts`), so initial
  install never opens `https://bitwarden.com/browser-start/` or triggers unsolicited network traffic.
- **No external targeting-rules fetch by default:** `TargetingRulesDataService` skips fetching
  unless the server advertises `FeatureFlag.FillAssistTargetingRules` (never enabled by
  `KyVault-backend`).
- **No website icon requests in hosted Krotri mode:** Shared `DomainSettingsService`
  (`libs/common/src/autofill/services/domain-settings.service.ts`) forces website icons off when
  `KY_BRAND=krotri`.
