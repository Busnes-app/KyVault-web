import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";
import { firstValueFrom, of } from "rxjs";

import { UserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { UserId } from "@bitwarden/common/types/guid";
import { WebAuthnPrfUnlockService } from "@bitwarden/key-management-ui";

import { VaultKeyringService } from "../../../tenancy/keyring/vault-keyring.service";

import { WebLockComponentService } from "./web-lock-component.service";

jest.mock("@bitwarden/common/platform/theming/ky-brand", () => {
  const actual = jest.requireActual("@bitwarden/common/platform/theming/ky-brand");
  return { ...actual, KY_BRAND: actual.kyBrandFor("krotri") };
});

/** Krotri build: the keyring unlock option on the lock screen. */
describe("WebLockComponentService (Krotri keyring)", () => {
  const userId = "user-id" as UserId;
  const storedWrap = jest.fn();

  async function keyringOption(hasMasterPassword: boolean) {
    const decryption = mock<UserDecryptionOptionsServiceAbstraction>();
    decryption.userDecryptionOptionsById$.mockReturnValue(of({ hasMasterPassword } as any));
    const prf = mock<WebAuthnPrfUnlockService>();
    prf.isPrfUnlockAvailable.mockResolvedValue(false);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        WebLockComponentService,
        { provide: UserDecryptionOptionsServiceAbstraction, useValue: decryption },
        { provide: WebAuthnPrfUnlockService, useValue: prf },
        { provide: VaultKeyringService, useValue: { storedWrap } },
      ],
    });
    const service = TestBed.inject(WebLockComponentService);
    return (await firstValueFrom(service.getAvailableUnlockOptions$(userId)))?.keyring;
  }

  it("offers the keyring when the account has a wrap", async () => {
    storedWrap.mockResolvedValue({ keyVersion: 1 });
    expect(await keyringOption(false)).toEqual({ enabled: true });
  });

  it("offers nothing when the server confirms there is no wrap", async () => {
    storedWrap.mockResolvedValue(null);
    expect(await keyringOption(false)).toEqual({ enabled: false });
  });

  it("keeps the keyring for a keyring-only account when the lookup fails (offline)", async () => {
    storedWrap.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await keyringOption(false)).toEqual({ enabled: true });
  });

  it("leaves a master-password account on its password when the lookup fails", async () => {
    storedWrap.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await keyringOption(true)).toEqual({ enabled: false });
  });
});
