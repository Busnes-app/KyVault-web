import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { UserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { PolicyService } from "@bitwarden/common/admin-console/abstractions/policy/policy.service.abstraction";
import { MasterPasswordPolicyOptions } from "@bitwarden/common/admin-console/models/domain/master-password-policy-options";
import { DefaultPolicyService } from "@bitwarden/common/admin-console/services/policy/default-policy.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { InternalMasterPasswordServiceAbstraction } from "@bitwarden/common/key-management/master-password/abstractions/master-password.service.abstraction";
import { PasswordStrengthServiceAbstraction } from "@bitwarden/common/tools/password-strength";
import { UserId } from "@bitwarden/common/types/guid";
import { KdfConfigService, KeyService } from "@bitwarden/key-management";

import { KeyringSettingsComponent } from "./keyring-settings.component";
import { VaultKeyringService } from "./vault-keyring.service";

const userId = "user-1" as UserId;

/** The protected members the template uses. */
type Internals = {
  stepUp: { set(v: boolean): void };
  form: { setValue(v: { password: string; confirm: string }): void };
  setPassword(): Promise<void>;
  error(): string;
};

// A keyring-only member sets an optional master password: the org's master-password policy must
// hold, because the server only ever sees derived data and cannot check it.
describe("KeyringSettingsComponent set master password", () => {
  let keyring: ReturnType<typeof mock<VaultKeyringService>>;
  let component: KeyringSettingsComponent;

  async function setUp(policy?: MasterPasswordPolicyOptions) {
    keyring = mock<VaultKeyringService>();
    keyring.storedWrap.mockResolvedValue(null);
    const accounts = mock<AccountService>();
    accounts.activeAccount$ = of({ id: userId, email: "member@example.com" } as never);
    const decryption = mock<UserDecryptionOptionsServiceAbstraction>();
    decryption.hasMasterPasswordById$.mockReturnValue(of(false));
    const masterPassword = mock<InternalMasterPasswordServiceAbstraction>();
    masterPassword.makeMasterPasswordUnlockData.mockResolvedValue({
      masterKeyWrappedUserKey: "wrapped",
    } as never);
    masterPassword.makeMasterPasswordAuthenticationData.mockResolvedValue({
      masterPasswordAuthenticationHash: "hash",
    } as never);
    const kdf = mock<KdfConfigService>();
    kdf.getKdfConfig$.mockReturnValue(of({ kdfType: 0, iterations: 600000 } as never));
    const keys = mock<KeyService>();
    keys.userKey$.mockReturnValue(of({} as never));
    const policies = mock<PolicyService>();
    policies.masterPasswordPolicyOptions$.mockReturnValue(of(policy));
    // The real evaluation: it reads only its arguments.
    policies.evaluateMasterPassword.mockImplementation((score, password, options) =>
      DefaultPolicyService.prototype.evaluateMasterPassword(score, password, options),
    );
    // zxcvbn does not load under this jest config: a stand-in score, weak below 30 characters.
    const strength = mock<PasswordStrengthServiceAbstraction>();
    strength.getPasswordStrength.mockImplementation(
      (password) => ({ score: password.length >= 30 ? 4 : 1 }) as never,
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: VaultKeyringService, useValue: keyring },
        { provide: AccountService, useValue: accounts },
        { provide: UserDecryptionOptionsServiceAbstraction, useValue: decryption },
        { provide: InternalMasterPasswordServiceAbstraction, useValue: masterPassword },
        { provide: KdfConfigService, useValue: kdf },
        { provide: KeyService, useValue: keys },
        { provide: PolicyService, useValue: policies },
        { provide: PasswordStrengthServiceAbstraction, useValue: strength },
      ],
    });
    component = TestBed.runInInjectionContext(() => new KeyringSettingsComponent());
    await component.ngOnInit();
  }

  async function submit(password: string) {
    const c = component as unknown as Internals;
    c.form.setValue({ password, confirm: password });
    await c.setPassword();
    return c.error();
  }

  const strict = Object.assign(new MasterPasswordPolicyOptions(), {
    minLength: 20,
    minComplexity: 4,
  });

  afterEach(() => TestBed.resetTestingModule());

  it("refuses a password the org policy rejects, before any step-up or key derivation", async () => {
    await setUp(strict);
    const error = await submit("password1234");
    expect(keyring.setMasterPassword).not.toHaveBeenCalled();
    expect(keyring.stepUp).not.toHaveBeenCalled();
    expect(error).toContain("password policy");
  });

  it("sets a password that meets the org policy", async () => {
    await setUp(strict);
    await submit("correct-horse-battery-staple-Zebra-91");
    expect(keyring.setMasterPassword).toHaveBeenCalledTimes(1);
    expect(keyring.setMasterPassword.mock.calls[0][1]).not.toHaveProperty("masterPasswordHint");
  });

  it("keeps the 12-character floor with no policy", async () => {
    await setUp(undefined);
    await submit("short-pass1");
    expect(keyring.setMasterPassword).not.toHaveBeenCalled();
    await submit("longer-pass-12");
    expect(keyring.setMasterPassword).toHaveBeenCalledTimes(1);
  });

  it("opens the step-up popup within the click, with no await before it", async () => {
    await setUp(strict);
    const c = component as unknown as Internals;
    c.stepUp.set(true);
    c.form.setValue({
      password: "correct-horse-battery-staple-Zebra-91",
      confirm: "correct-horse-battery-staple-Zebra-91",
    });
    const done = c.setPassword();
    expect(keyring.stepUp).toHaveBeenCalledTimes(1); // synchronously, before any microtask
    await done;
  });
});
