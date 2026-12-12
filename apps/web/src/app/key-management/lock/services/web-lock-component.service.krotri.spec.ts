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

  function unlockOptions$(
    hasMasterPassword: boolean,
    { prfAvailable = false, preferLocal = false } = {},
  ) {
    const decryption = mock<UserDecryptionOptionsServiceAbstraction>();
    decryption.userDecryptionOptionsById$.mockReturnValue(of({ hasMasterPassword } as any));
    const prf = mock<WebAuthnPrfUnlockService>();
    prf.isPrfUnlockAvailable.mockResolvedValue(prfAvailable);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        WebLockComponentService,
        { provide: UserDecryptionOptionsServiceAbstraction, useValue: decryption },
        { provide: WebAuthnPrfUnlockService, useValue: prf },
        { provide: VaultKeyringService, useValue: { storedWrap } },
      ],
    });
    return TestBed.inject(WebLockComponentService).getAvailableUnlockOptions$(userId, {
      preferLocal,
    });
  }

  async function keyringOption(hasMasterPassword: boolean) {
    return (await firstValueFrom(unlockOptions$(hasMasterPassword)))?.keyring;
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

  it.each([false, true])(
    "shows the password panel before the wrap lookup completes (PRF available: %s)",
    async (prfAvailable) => {
      storedWrap.mockClear().mockReturnValue(new Promise(() => {}));
      jest.useFakeTimers();
      const next = jest.fn();
      const subscription = unlockOptions$(true, { prfAvailable, preferLocal: true }).subscribe(
        next,
      );
      try {
        await jest.advanceTimersByTimeAsync(0);
        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            masterPassword: { enabled: true },
            prf: { enabled: prfAvailable },
          }),
        );
        expect(storedWrap).not.toHaveBeenCalled();
      } finally {
        await jest.advanceTimersByTimeAsync(5000);
        subscription.unsubscribe();
        jest.useRealTimers();
      }
    },
  );

  it("still checks the wrap before deciding how to unlock without the password panel", async () => {
    storedWrap.mockClear().mockResolvedValue(null);
    const got = await firstValueFrom(
      unlockOptions$(false, { prfAvailable: true, preferLocal: true }),
    );
    expect(storedWrap).toHaveBeenCalledWith(userId);
    expect(got?.keyring).toEqual({ enabled: false });
  });

  it("keeps local unlock options after the refresh lookup times out", async () => {
    jest.useFakeTimers();
    try {
      storedWrap.mockReturnValue(new Promise(() => {}));
      const options = firstValueFrom(unlockOptions$(true));
      await jest.advanceTimersByTimeAsync(5000);
      const got = await options;
      expect(got?.masterPassword.enabled).toBe(true);
      expect(got?.keyring).toEqual({ enabled: false });
    } finally {
      jest.useRealTimers();
    }
  });

  it("shares an in-flight wrap lookup across overlapping refreshes and cancels timers on unsubscribe", async () => {
    jest.useFakeTimers();
    try {
      let resolveWrap!: (value: { keyVersion: number }) => void;
      storedWrap.mockClear().mockReturnValue(
        new Promise((resolve) => {
          resolveWrap = resolve;
        }),
      );
      const decryption = mock<UserDecryptionOptionsServiceAbstraction>();
      decryption.userDecryptionOptionsById$.mockReturnValue(of({ hasMasterPassword: true } as any));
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

      const first = firstValueFrom(service.getAvailableUnlockOptions$(userId));
      const canceled = jest.fn();
      const sub = service.getAvailableUnlockOptions$(userId).subscribe(canceled);
      await jest.advanceTimersByTimeAsync(2500);

      // Both subscribers share a single in-flight storedWrap request.
      expect(storedWrap).toHaveBeenCalledTimes(1);
      sub.unsubscribe();

      resolveWrap({ keyVersion: 1 });
      const got = await first;
      expect(got?.keyring).toEqual({ enabled: true });
      expect(canceled).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it("retries storedWrap on the next refresh after a stalled lookup times out", async () => {
    jest.useFakeTimers();
    try {
      storedWrap
        .mockClear()
        .mockReturnValueOnce(new Promise(() => {}))
        .mockResolvedValueOnce({ keyVersion: 1 });
      const decryption = mock<UserDecryptionOptionsServiceAbstraction>();
      decryption.userDecryptionOptionsById$.mockReturnValue(of({ hasMasterPassword: true } as any));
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

      const timedOut = firstValueFrom(service.getAvailableUnlockOptions$(userId));
      await jest.advanceTimersByTimeAsync(5000);
      expect((await timedOut)?.keyring).toEqual({ enabled: false });

      // After the timeout, the next refresh must not reuse the hung promise.
      const retriedPromise = firstValueFrom(service.getAvailableUnlockOptions$(userId));
      await jest.advanceTimersByTimeAsync(5000);
      const retried = await retriedPromise;
      expect(storedWrap).toHaveBeenCalledTimes(2);
      expect(retried?.keyring).toEqual({ enabled: true });
    } finally {
      jest.useRealTimers();
    }
  });
});
