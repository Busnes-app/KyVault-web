# Purpose

Tenant status, feature visibility, user-owned Personal Recovery Kits and the export-only screen for the web vault.

# Ownership

- This folder owns tenancy services, route guards, cryptographic envelopes and settings components.
- Navigation and route integration remain in the existing layouts and routing modules.

# Local Contracts

- Use authenticated `ApiService.send` with an explicit account ID. Status cache follows the active account and clears on logout; a status 404 preserves legacy single-tenant features. Other failures close gated entry points and expose retry in Settings.
- The wire contract is `KyVault-backend/src/api/core/tenancy.rs`; `MULTI_TENANCY.md` describes isolation and storage grants.
- Version 1 envelopes use a fresh 256-bit random secret, HKDF-SHA256 with a 32-byte random salt, and AES-256-GCM. Wrapped blobs are standard base64 of 12-byte IV followed by ciphertext and 128-bit tag. KDF info is `KyVault personal recovery v1`. AAD is JSON `[info, tenantId, userId, field]`, with field `userKey` or `privateKey`.
- Keep recovery secrets and unwrapped keys in the browser. Wrap owned key copies and wipe raw buffers on success and failure; do not wipe live KeyService buffers. WebCrypto keys are non-extractable. JavaScript strings cannot be reliably zeroized: clear references on cancel, lock, account change and destruction; persist secrets only through an explicit copy or file download.
- Prepare first, then activate only after offline-storage acknowledgement. Rotation replaces the active server bundle; revocation cannot erase downloaded copies. Verify against the current user key so stale kits are detected after encryption-key rotation.
- A kit is not a vault backup, server escrow or organisation-admin escrow. It adds no unauthenticated login or restore protocol.
- Kits carry `recoveryAuth`: HKDF-SHA256 of the secret and salt with info `KyVault personal recovery auth v1`, which the server stores only as a hash. Activating a kit sends the current master password hash from the user verification dialog: the server refuses to store a reset proof without it. A signed-in, locked account resets a forgotten master password at `/recover-with-kit` (linked from the lock screen): the browser opens the kit, rewraps the user key with the new master key (SDK `PureCrypto`), and sends the proof, the server authorization hash and the rewrapped key to `POST /tenancy/recovery/personal/reset`. It then signs out, because the cached key is wrapped with the old password.
- An `export_only` access token (org `deletion_scheduled`, KyVault-backend #11) reaches only `GET /api/tenancy/export`; the server 403s everything else and the client logs out on an authenticated 403. `exportOnlyFetchGate` refuses every other authenticated request in the browser, `ExportOnlySignalRConnectionService` opens no hub, and the lock route sends the session to `/restricted-export`. The vault never unlocks: no sync, no notifications, no tenancy status.
- The export screen unwraps the user key with the master password locally (SDK `PureCrypto`), offers the server's ciphertext unchanged first, and builds the stock unencrypted JSON export only after the stock plaintext warning, with a throwaway SDK client that has no token and no state. It sends nothing back. It wipes the key buffer on sign-out, on destruction and when the configured vault timeout (15 minutes when not a number) runs out, counted from unlock, because the global vault timeout never sees this locked account.

- Keyring unlock (`keyring/`, Krotri build only; KyVault-backend `MULTI_TENANCY.md` keyring routes): `/#/sso` starts by `POST /identity/connect/authorize/keyring` with a fresh `keyring_pk` (`beginHandoff`, IndexedDB `ky-vault-keyring`) and goes only to an authorize URL on `https://id.<domain>` carrying exactly that key (`assertAuthorizeUrl`). `sso-connector.html` strips `#kh=` and keeps the four fields in the seed's IndexedDB row, never in sessionStorage; the extension branch drops them. The landing (`/keyring-unlock`, reached from `lock` and `set-initial-password`) claims `POST /tenancy/keyring/binding` once, opens the handoff, and then unlocks from `GET /tenancy/keyring` (`unlockWithDecryptedUserKey`), or makes the first user key and RSA keypair with the SDK and writes them once through `POST /tenancy/keyring/initialize` (only a 400 with the backend's exact `STEP_UP_REQUIRED` message asks for a KyIdentity step-up popup (never a 403: ApiService logs out on an authenticated 401/403), whose page posts `{type: "ky-keyring-step-up", ok}` to this origin; a 409 opens the winner's envelope and installs its private key from `GET /accounts/keys`). The envelope is ky-ui `keyring/1` with app `vault`, purpose `user-key`, `org_id`/`user_id` from the binding. The opened key is never stored: IndexedDB's KEK copy is deleted at once, and a lock or sign-out clears it again (D6); after this browser's first keyring unlock, and from the lock screen's _Unlock with Krotri Account_, every start sends `fresh=1`. A wrong key never overwrites a stored envelope. The keyring screen also admits an unlocked account whose opt-in sign-in just came back (`pendingOptIn`). A master-password unlock offers the keyring once (declined per browser), only when `GET /tenancy/keyring` answers the backend's own "no keyring wrap" 404; a server without the keyring routes (any other 404) gets no offer and no lock-screen button; accepting signs in with the keyring, and the master password confirms the `PUT /tenancy/keyring/wrap`. Settings (`security/keyring`) sets an optional master password over the existing user key (`POST /tenancy/keyring/master-password` behind the step-up) or deletes the wrap for master-password holders; the Personal Recovery Kit is hidden for accounts with no master password. Export-only sessions may also send the binding claim, and the export screen opens `keyringUserKey` with the handoff; it needs only the fragment and the binding, never `delivered` (KyIdentity always sends false for export-only handoffs). Lock and keyring screens show "Code not verified: you're trusting Krotri's server for this page".

# Work Guidance

- Reuse Bitwarden form controls, buttons and typography with existing Ky theme tokens.

# Verification

- Jest specs in this folder exercise real WebCrypto, API payload secrecy, status fallback, recovery flows and guards. Layout specs cover visible gating.
- `keyring/vault-keyring.service.spec.ts` drives the real `ApiService`, the real X-Wing WASM (built by `apps/web/scripts/build-pqwasm.sh`; CI's Test web job builds it) and the real SDK; `connectors/sso-keyring.spec.ts` covers the connector.
- Export-only specs drive the real `ApiService`, `CoreModule` providers and routes, and decrypt with the real SDK WASM, including a response captured from KyVault-backend's live journey test.
- Repository CI commands are in `.github/workflows/ci.yml`.

# Child DOX Index
