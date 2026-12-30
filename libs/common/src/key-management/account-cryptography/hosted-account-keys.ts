import { V2UpgradeToken, WrappedAccountCryptographicState } from "@bitwarden/sdk-internal";

import { KY_BRAND } from "../../platform/theming/ky-brand";

/** Encoded length of a V2 (XAES-256-GCM) user key. A V1 user key has 64 bytes. */
export const V2_USER_KEY_BYTES = 69;

/** The account's keys are not complete V2 keys, so they are not used. */
export class IncompleteAccountKeysError extends Error {
  constructor() {
    super("The account keys are not complete V2 keys");
  }
}

/** Returns `state` when it has every part of V2 account keys, and throws otherwise. */
export function requireV2AccountKeys(
  state: WrappedAccountCryptographicState,
): WrappedAccountCryptographicState {
  const v2 = "V2" in state ? state.V2 : undefined;
  if (!v2?.private_key || !v2.signed_public_key || !v2.signing_key || !v2.security_state) {
    throw new IncompleteAccountKeysError();
  }
  return state;
}

/** Returns `userKey` when it has the length of a V2 user key; any other is wiped and never used. */
export function requireV2UserKey(userKey: Uint8Array): Uint8Array {
  if (userKey.length !== V2_USER_KEY_BYTES) {
    userKey.fill(0);
    throw new IncompleteAccountKeysError();
  }
  return userKey;
}

/**
 * Every hosted account starts with V2 keys, so the hosted build opens no other kind. The
 * self-hosted build opens V1 accounts as before.
 */
export function requireHostedAccountKeys(
  state: WrappedAccountCryptographicState,
): WrappedAccountCryptographicState {
  return KY_BRAND.id === "krotri" ? requireV2AccountKeys(state) : state;
}

/** An upgrade token turns a V1 user key into a V2 one. Hosted accounts never had a V1 key. */
export function hostedUpgradeToken(token: V2UpgradeToken | undefined): V2UpgradeToken | undefined {
  return KY_BRAND.id === "krotri" ? undefined : token;
}
