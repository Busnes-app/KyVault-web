// Polyfill for Symbol.dispose required by the service's use of `using` keyword
import "core-js/proposals/explicit-resource-management";

import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AccountCryptographicStateService } from "@bitwarden/common/key-management/account-cryptography/account-cryptographic-state.service";
import { InternalMasterPasswordServiceAbstraction } from "@bitwarden/common/key-management/master-password/abstractions/master-password.service.abstraction";
import { V2UpgradeTokenStateService } from "@bitwarden/common/key-management/upgrade-token/abstractions/v2-upgrade-token-state.service.abstraction";
import { RegisterSdkService } from "@bitwarden/common/platform/abstractions/sdk/register-sdk.service";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import { UserId } from "@bitwarden/common/types/guid";
import {
  BiometricsService,
  BiometricStateService,
  KdfConfigService,
} from "@bitwarden/key-management";
import { LogService } from "@bitwarden/logging";
import { WrappedAccountCryptographicState } from "@bitwarden/sdk-internal";
import { StateProvider } from "@bitwarden/state";

import { AutoUnlockService } from "./auto-unlock.service";
import { DefaultUnlockService } from "./default-unlock.service";

jest.mock("@bitwarden/common/platform/theming/ky-brand", () => {
  const actual = jest.requireActual("@bitwarden/common/platform/theming/ky-brand");
  return { ...actual, KY_BRAND: actual.kyBrandFor("krotri") };
});

const userId = "b1e2d3c4-a1b2-c3d4-e5f6-a1b2c3d4e5f6" as UserId;
const v2Keys = {
  private_key: "private-key",
  signed_public_key: "signed-public-key",
  signing_key: "signing-key",
  security_state: "security-state",
};
const v2State = { V2: v2Keys } as unknown as WrappedAccountCryptographicState;
const v1State = { V1: { private_key: "private-key" } } as WrappedAccountCryptographicState;

describe("DefaultUnlockService in the hosted build", () => {
  const initialize = jest.fn();
  const accountKeys = mock<AccountCryptographicStateService>();
  let service: DefaultUnlockService;

  beforeEach(() => {
    initialize.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(SdkLoadService, "Ready", {
      value: Promise.resolve(),
      writable: true,
      configurable: true,
    });
    const client = {
      value: { crypto: () => ({ initialize_user_crypto: initialize }) },
      [Symbol.dispose]: jest.fn(),
    };
    const kdf = mock<KdfConfigService>();
    kdf.getKdfConfig$.mockReturnValue(of({ toSdkConfig: () => ({ type: "pbkdf2" }) } as never));
    const accounts = mock<AccountService>();
    accounts.accounts$ = of({ [userId]: { email: "test@example.com" } } as never);
    const masterPassword = mock<InternalMasterPasswordServiceAbstraction>();
    masterPassword.masterPasswordUnlockData$.mockReturnValue(of({ toSdk: () => ({}) } as never));
    const upgradeToken = mock<V2UpgradeTokenStateService>();
    upgradeToken.v2UpgradeToken$.mockReturnValue(
      of({ wrapped_user_key_1: "one", wrapped_user_key_2: "two" } as never),
    );
    service = new DefaultUnlockService(
      mock<RegisterSdkService>({ registerClient$: () => of({ take: () => client } as never) }),
      accountKeys,
      kdf,
      accounts,
      masterPassword,
      mock<StateProvider>(),
      mock<LogService>(),
      mock<BiometricsService>(),
      mock<BiometricStateService>(),
      upgradeToken,
      mock<AutoUnlockService>(),
    );
  });

  it.each([
    ["the master password", () => service.unlockWithMasterPassword(userId, "password")],
    ["a PIN", () => service.unlockWithPin(userId, "1234")],
  ])("refuses to open an account without V2 keys with %s", async (_name, unlock) => {
    for (const state of [v1State, { V2: { ...v2Keys, security_state: "" } }]) {
      accountKeys.accountCryptographicState$.mockReturnValue(of(state as never));
      await expect(unlock()).rejects.toThrow("not complete V2 keys");
    }
    expect(initialize).not.toHaveBeenCalled();
  });

  it("opens an account with V2 keys and passes on no upgrade token", async () => {
    accountKeys.accountCryptographicState$.mockReturnValue(of(v2State));
    // What follows the unlock needs real key storage; only the request to the SDK counts here.
    await service.unlockWithPin(userId, "1234").catch((): void => undefined);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(initialize.mock.calls[0][0]).toMatchObject({ accountCryptographicState: v2State });
    expect(initialize.mock.calls[0][0].upgradeToken).toBeUndefined();
  });
});
