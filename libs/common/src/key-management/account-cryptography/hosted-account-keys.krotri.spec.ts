import { WrappedAccountCryptographicState } from "@bitwarden/sdk-internal";

import {
  IncompleteAccountKeysError,
  hostedUpgradeToken,
  requireHostedAccountKeys,
  requireV2UserKey,
} from "./hosted-account-keys";

jest.mock("../../platform/theming/ky-brand", () => {
  const actual = jest.requireActual("../../platform/theming/ky-brand");
  return { ...actual, KY_BRAND: actual.kyBrandFor("krotri") };
});

const v1 = { V1: { private_key: "private" } } as unknown as WrappedAccountCryptographicState;
const parts = {
  private_key: "private",
  signed_public_key: "signed public",
  signing_key: "signing",
  security_state: "state",
};
const v2 = { V2: parts } as unknown as WrappedAccountCryptographicState;
const token = { wrapped_user_key_1: "1", wrapped_user_key_2: "2" } as never;

describe("account keys in the hosted build", () => {
  it("accepts complete V2 keys", () => {
    expect(requireHostedAccountKeys(v2)).toBe(v2);
  });

  it("refuses V1 keys", () => {
    expect(() => requireHostedAccountKeys(v1)).toThrow(IncompleteAccountKeysError);
  });

  it.each(Object.keys(parts))("refuses V2 keys without %s", (part) => {
    const state = { V2: { ...parts, [part]: undefined } } as never;
    expect(() => requireHostedAccountKeys(state)).toThrow(IncompleteAccountKeysError);
  });

  it("accepts a V2 user key, and wipes any other", () => {
    const key = new Uint8Array(69).fill(1);
    expect(requireV2UserKey(key)).toBe(key);
    const other = new Uint8Array(64).fill(1);
    expect(() => requireV2UserKey(other)).toThrow(IncompleteAccountKeysError);
    expect(other).toEqual(new Uint8Array(64));
  });

  it("uses no upgrade token", () => {
    expect(hostedUpgradeToken(token)).toBeUndefined();
  });
});
