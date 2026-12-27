import { mock } from "jest-mock-extended";
import { BehaviorSubject, firstValueFrom, of } from "rxjs";

// This import has been flagged as unallowed for this class. It may be involved in a circular dependency loop.
// eslint-disable-next-line no-restricted-imports
import { KdfConfigService, KeyService } from "@bitwarden/key-management";
// eslint-disable-next-line no-restricted-imports
import { PBKDF2KdfConfig, SymmetricCryptoKey } from "@bitwarden/legacy-crypto";
import { Measurement } from "@bitwarden/logging";
import { PasswordManagerClient, WrappedAccountCryptographicState } from "@bitwarden/sdk-internal";

import {
  FakeStateProvider,
  mockAccountInfoWith,
  mockAccountServiceWith,
  mockManagedSettingsService,
} from "../../../../spec";
import { ApiService } from "../../../abstractions/api.service";
import { AccountCryptographicStateService } from "../../../key-management/account-cryptography/account-cryptographic-state.service";
import { V2UpgradeTokenStateService } from "../../../key-management/upgrade-token/abstractions/v2-upgrade-token-state.service.abstraction";
import { UserId } from "../../../types/guid";
import { UserKey } from "../../../types/key";
import { AppIdService } from "../../abstractions/app-id.service";
import { ConfigService } from "../../abstractions/config/config.service";
import { Environment, EnvironmentService } from "../../abstractions/environment.service";
import { LogService } from "../../abstractions/log.service";
import { PlatformUtilsService } from "../../abstractions/platform-utils.service";
import { SdkClientFactory } from "../../abstractions/sdk/sdk-client-factory";
import { SdkLoadService } from "../../abstractions/sdk/sdk-load.service";

import { DefaultSdkService } from "./default-sdk.service";

jest.mock("../../theming/ky-brand", () => {
  const actual = jest.requireActual("../../theming/ky-brand");
  return { ...actual, KY_BRAND: actual.kyBrandFor("krotri") };
});

class TestSdkLoadService extends SdkLoadService {
  protected override load(): Promise<void> {
    return Promise.resolve();
  }
}

const userId = "0da62ebd-98bb-4f42-a846-64e8555087d7" as UserId;

describe("DefaultSdkService in the hosted build", () => {
  const initialize = jest.fn();

  async function open(state: WrappedAccountCryptographicState) {
    await new TestSdkLoadService().loadAndInit();
    initialize.mockReset().mockResolvedValue(undefined);

    const client = mock<PasswordManagerClient>();
    client.crypto.mockReturnValue(mock({ initialize_user_crypto: initialize }) as never);
    client.platform.mockReturnValue({
      state: () => mock(),
      load_flags: () => mock(),
      free: jest.fn(),
      [Symbol.dispose]: jest.fn(),
    } as never);
    client.km_state_bridge.mockReturnValue({
      register_bridge_impl: jest.fn(),
      free: jest.fn(),
      [Symbol.dispose]: jest.fn(),
    } as never);
    const factory = mock<SdkClientFactory>();
    factory.createSdkClient.mockResolvedValue(client);

    const environment = mock<EnvironmentService>();
    environment.environment$ = new BehaviorSubject(mock<Environment>());
    environment.getEnvironment$.mockReturnValue(new BehaviorSubject(mock<Environment>()));
    const accounts = mockAccountServiceWith(userId);
    accounts.accounts$ = of({ [userId]: mockAccountInfoWith({ email: "email", name: "name" }) });
    const kdf = mock<KdfConfigService>();
    kdf.getKdfConfig$.mockReturnValue(of(PBKDF2KdfConfig.createDefault()));
    const keys = mock<KeyService>();
    keys.userKey$.mockReturnValue(of(new SymmetricCryptoKey(new Uint8Array(64)) as UserKey));
    keys.encryptedOrgKeys$.mockReturnValue(of({}));
    const accountKeys = mock<AccountCryptographicStateService>();
    accountKeys.accountCryptographicState$.mockReturnValue(of(state));
    const config = mock<ConfigService>();
    config.serverConfig$ = new BehaviorSubject(null);
    const upgradeToken = mock<V2UpgradeTokenStateService>();
    upgradeToken.v2UpgradeToken$.mockReturnValue(
      of({ wrapped_user_key_1: "one", wrapped_user_key_2: "two" } as never),
    );
    const appId = mock<AppIdService>();
    appId.getAppId.mockResolvedValue("app-id");

    const service = new DefaultSdkService(
      factory,
      environment,
      mock<PlatformUtilsService>(),
      accounts,
      () => kdf,
      () => keys,
      () => accountKeys,
      () => mock<ApiService>(),
      new FakeStateProvider(accounts),
      () => config,
      upgradeToken,
      mockManagedSettingsService(),
      appId,
      mock<LogService>({ startMeasurement: () => mock<Measurement>() }),
    );
    return firstValueFrom(service.userClient$(userId));
  }

  it("creates no unlocked client for an account without V2 keys", async () => {
    await expect(
      open({ V1: { private_key: "private-key" } } as WrappedAccountCryptographicState),
    ).rejects.toThrow("not complete V2 keys");
    expect(initialize).not.toHaveBeenCalled();
  });

  it("opens an account with V2 keys and passes on no upgrade token", async () => {
    const state = {
      V2: {
        private_key: "private-key",
        signed_public_key: "signed-public-key",
        signing_key: "signing-key",
        security_state: "security-state",
      },
    } as unknown as WrappedAccountCryptographicState;
    await open(state);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(initialize.mock.calls[0][0].accountCryptographicState).toEqual(state);
    expect(initialize.mock.calls[0][0].upgradeToken).toBeUndefined();
  });
});
