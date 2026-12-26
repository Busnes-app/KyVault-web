import { ComponentFixture, TestBed } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { UserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { UserId } from "@bitwarden/common/types/guid";
import { KeyService } from "@bitwarden/key-management";

import { KeyringUnlockComponent } from "./keyring-unlock.component";
import { Landing, VaultKeyringService } from "./vault-keyring.service";

const userId = "user-1" as UserId;

describe("KeyringUnlockComponent", () => {
  let keyring: ReturnType<typeof mock<VaultKeyringService>>;
  let fixture: ComponentFixture<KeyringUnlockComponent>;
  let navigate: jest.SpyInstance;

  async function land(landing: Landing) {
    keyring = mock<VaultKeyringService>();
    keyring.land.mockResolvedValue(landing);
    const accounts = mock<AccountService>();
    accounts.activeAccount$ = of({ id: userId, email: "member@example.com" } as never);
    const decryption = mock<UserDecryptionOptionsServiceAbstraction>();
    decryption.hasMasterPasswordById$.mockReturnValue(of(false));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: VaultKeyringService, useValue: keyring },
        { provide: AccountService, useValue: accounts },
        { provide: UserDecryptionOptionsServiceAbstraction, useValue: decryption },
        { provide: KeyService, useValue: mock<KeyService>() },
      ],
    });
    navigate = jest.spyOn(TestBed.inject(Router), "navigate").mockResolvedValue(true);
    fixture = TestBed.createComponent(KeyringUnlockComponent);
    await settle();
  }

  async function settle() {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const alert = () => fixture.nativeElement.querySelector("[role=alert]")?.textContent.trim();
  const button = () => fixture.nativeElement.querySelector("button") as HTMLButtonElement;

  it("says that nothing was saved when the vault could not be set up, and stays there", async () => {
    await land({ kind: "locked", code: "setup_failed" });
    expect(alert()).toBe("Your vault could not be set up. Nothing was saved. Try again.");
    expect(button().textContent).toContain("Unlock with Krotri Account");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("sets nothing up when the confirmation fails, and shows the failure of a later set-up", async () => {
    await land({ kind: "stepUp" });
    keyring.stepUp.mockRejectedValueOnce(new Error("closed"));
    button().click();
    await settle();
    expect(alert()).toBe("Your Krotri Account did not confirm. Try again.");
    expect(keyring.initialize).not.toHaveBeenCalled();

    keyring.initialize.mockResolvedValue({ kind: "locked", code: "setup_failed" });
    button().click();
    await settle();
    expect(alert()).toBe("Your vault could not be set up. Nothing was saved. Try again.");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("opens the vault once it is unlocked", async () => {
    await land({ kind: "unlocked" });
    expect(navigate).toHaveBeenCalledWith(["vault"]);
  });
});
