import { WrappedAccountCryptographicState } from "@bitwarden/sdk-internal";

import {
  IncompleteAccountKeysError,
  hostedUpgradeToken,
  requireHostedAccountKeys,
  requireV2AccountKeys,
} from "./hosted-account-keys";

const v1 = { V1: { private_key: "private" } } as unknown as WrappedAccountCryptographicState;
const parts = {
  private_key: "private",
  signed_public_key: "signed public",
  signing_key: "signing",
  security_state: "state",
};
const v2 = { V2: parts } as unknown as WrappedAccountCryptographicState;
const token = { wrapped_user_key_1: "1", wrapped_user_key_2: "2" } as never;

describe("account keys in the self-hosted build", () => {
  it("leaves V1 and V2 keys and the upgrade token as they are", () => {
    expect(requireHostedAccountKeys(v1)).toBe(v1);
    expect(requireHostedAccountKeys(v2)).toBe(v2);
    expect(hostedUpgradeToken(token)).toBe(token);
  });

  it("knows complete V2 keys", () => {
    expect(requireV2AccountKeys(v2)).toBe(v2);
    expect(() => requireV2AccountKeys(v1)).toThrow(IncompleteAccountKeysError);
  });
});
