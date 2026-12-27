import { webcrypto } from "crypto";

import { ComponentFixture, TestBed } from "@angular/core/testing";
import { NoopAnimationsModule } from "@angular/platform-browser/animations";
import { provideRouter } from "@angular/router";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { LogoutService } from "@bitwarden/auth/common";
import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { TokenService } from "@bitwarden/common/auth/abstractions/token.service";
import { VaultTimeoutSettingsService } from "@bitwarden/common/key-management/vault-timeout";
import { FileDownloadService } from "@bitwarden/common/platform/abstractions/file-download/file-download.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { SdkClientFactory } from "@bitwarden/common/platform/abstractions/sdk/sdk-client-factory";
import { sealEnvelope } from "@bitwarden/common/platform/theming/ky-ui/keyring";
import { UserId } from "@bitwarden/common/types/guid";
import { DialogService } from "@bitwarden/components";
import { ManagedSettingsService } from "@bitwarden/managed-settings";
import { ManagedSettingsClient } from "@bitwarden/sdk-internal";

import { VaultKeyringService, wrapContext } from "./keyring/vault-keyring.service";
import { RestrictedExport, unlockRestrictedExport } from "./restricted-export";
import { RestrictedExportComponent } from "./restricted-export.component";
import {
  email,
  newSdkClient,
  password,
  restrictedExportFixture,
  v2Account,
} from "./restricted-export.spec-util";

jest.mock("@bitwarden/common/platform/theming/ky-brand", () => {
  const actual = jest.requireActual("@bitwarden/common/platform/theming/ky-brand");
  return { ...actual, KY_BRAND: actual.kyBrandFor("krotri") };
});

describe("RestrictedExportComponent in the hosted build", () => {
  const userId = "c7312a46-17c4-4a8c-965b-123456789abc" as UserId;
  const binding = { org_id: "org", user_id: "user" };
  const keyring = { pending: jest.fn(), signIn: jest.fn(), openHandoff: jest.fn() };
  const originalCrypto = globalThis.crypto;
  let fixture: ComponentFixture<RestrictedExportComponent>;
  let kek: CryptoKey;

  beforeAll(() => {
    Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  });
  afterAll(() => {
    Object.defineProperty(globalThis, "crypto", { value: originalCrypto, configurable: true });
  });

  /** Opens the page on `data`, and unlocks it with the keyring or the master password. */
  async function unlock(way: string, data: RestrictedExport) {
    const subkey = crypto.getRandomValues(new Uint8Array(32));
    kek = await crypto.subtle.importKey("raw", subkey, "HKDF", false, ["deriveKey"]);
    const userKey = unlockRestrictedExport(data, password);
    const envelope = await sealEnvelope(kek, wrapContext(binding, 1), userKey);
    data.keyringUserKey = Buffer.from(envelope).toString("base64");
    data.keyringKeyVersion = 1;
    keyring.pending.mockReturnValue(way === "keyring");
    keyring.openHandoff.mockResolvedValue({ kek, binding });
    const timeouts = mock<VaultTimeoutSettingsService>();
    timeouts.getVaultTimeoutByUserId$.mockReturnValue(of(1));
    const i18n = mock<I18nService>();
    i18n.t.mockImplementation((key) => key);
    await TestBed.configureTestingModule({
      imports: [RestrictedExportComponent, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        {
          provide: ApiService,
          useValue: {
            send: async (_: string, path: string) => (path === "/tenancy/export" ? data : null),
          },
        },
        { provide: VaultKeyringService, useValue: keyring },
        { provide: AccountService, useValue: { activeAccount$: of({ id: userId, email }) } },
        { provide: TokenService, useValue: mock<TokenService>() },
        { provide: FileDownloadService, useValue: mock<FileDownloadService>() },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: LogoutService, useValue: mock<LogoutService>() },
        {
          provide: SdkClientFactory,
          useValue: { createSdkClient: async () => newSdkClient() } satisfies SdkClientFactory,
        },
        { provide: ManagedSettingsService, useValue: { client$: of(new ManagedSettingsClient()) } },
        { provide: I18nService, useValue: i18n },
        { provide: VaultTimeoutSettingsService, useValue: timeouts },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(RestrictedExportComponent);
    const component = fixture.componentInstance;
    if (way === "keyring") {
      await component["unlockWithKeyring"]();
    } else {
      component["password"].setValue(password);
      await component["unlock"]();
    }
    return component;
  }

  afterEach(() => fixture.destroy());

  const ways = ["keyring", "master password"];

  it.each(ways)("opens an account with V2 keys: %s", async (way) => {
    const component = await unlock(way, restrictedExportFixture(v2Account()));
    expect(component["error"]()).toBe("");
    expect(component["unlocked"]()).toBe(true);
  });

  it.each(
    ways.flatMap((way): [string, string, () => RestrictedExport][] => [
      [way, "a V1 account", () => restrictedExportFixture()],
      [
        way,
        "a V1 user key beside V2 account keys",
        () => ({ ...restrictedExportFixture(), accountKeys: v2Account().accountKeys }),
      ],
      [
        way,
        "V2 account keys without a security state",
        () => {
          const account = v2Account();
          account.accountKeys.securityState = null;
          return restrictedExportFixture(account);
        },
      ],
      [
        way,
        "complete V2 account keys of another user key",
        () => ({ ...restrictedExportFixture(v2Account()), accountKeys: v2Account().accountKeys }),
      ],
      [
        way,
        "a signature key pair of another account",
        () => {
          const account = v2Account();
          account.accountKeys.signatureKeyPair = v2Account().accountKeys.signatureKeyPair;
          return restrictedExportFixture(account);
        },
      ],
    ]),
  )("with the %s, does not open %s", async (way, _, data) => {
    const component = await unlock(way, data());
    expect(component["unlocked"]()).toBe(false);
    expect(component["error"]()).toContain("not complete");
  });
});
