import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { FormControl, FormGroup, ReactiveFormsModule } from "@angular/forms";
import { firstValueFrom } from "rxjs";

import { UserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { PolicyService } from "@bitwarden/common/admin-console/abstractions/policy/policy.service.abstraction";
import { MasterPasswordPolicyOptions } from "@bitwarden/common/admin-console/models/domain/master-password-policy-options";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { InternalMasterPasswordServiceAbstraction } from "@bitwarden/common/key-management/master-password/abstractions/master-password.service.abstraction";
import { PasswordStrengthServiceAbstraction } from "@bitwarden/common/tools/password-strength";
import { UserId } from "@bitwarden/common/types/guid";
import { ButtonModule, FormFieldModule, TypographyModule } from "@bitwarden/components";
import { KdfConfigService, KeyService } from "@bitwarden/key-management";

import { StepUpRequired, VaultKeyringService } from "./vault-keyring.service";

type View = "loading" | "unavailable" | "keyringOnly" | "passwordOnly" | "both";

/** Settings (§3.2, §3.3): optional master password, D3 opt-in again, D5 opt-out. */
@Component({
  selector: "ky-keyring-settings",
  imports: [ReactiveFormsModule, ButtonModule, FormFieldModule, TypographyModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 bitTypography="h2">Unlock with Krotri Account</h2>
    @if (message()) {
      <p bitTypography="body1" role="status">{{ message() }}</p>
    }
    @if (error()) {
      <p bitTypography="body1" role="alert">{{ error() }}</p>
    }
    @switch (view()) {
      @case ("keyringOnly") {
        <p bitTypography="body1">
          Your Krotri Account unlocks this vault. Add a master password only if you want to use
          Bitwarden apps too. Anyone who learns it can open your vault from those apps.
        </p>
        <form [formGroup]="form" (ngSubmit)="setPassword()">
          <bit-form-field>
            <bit-label>New master password (at least 12 characters)</bit-label>
            <input
              bitInput
              type="password"
              autocomplete="new-password"
              formControlName="password"
            />
          </bit-form-field>
          <bit-form-field>
            <bit-label>Confirm master password</bit-label>
            <input bitInput type="password" autocomplete="new-password" formControlName="confirm" />
          </bit-form-field>
          <bit-form-field>
            <bit-label>Hint (optional)</bit-label>
            <input bitInput type="text" formControlName="hint" />
          </bit-form-field>
          <button bitButton type="submit" buttonType="primary" [disabled]="busy()">
            {{ stepUp() ? "Confirm with Krotri Account and set" : "Set master password" }}
          </button>
        </form>
      }
      @case ("passwordOnly") {
        <p bitTypography="body1">
          This vault unlocks with your master password only. Your Krotri Account can unlock it too;
          your master password keeps working everywhere.
        </p>
        <button bitButton type="button" buttonType="primary" [disabled]="busy()" (click)="turnOn()">
          Turn on
        </button>
      }
      @case ("both") {
        <p bitTypography="body1">
          Your Krotri Account and your master password both unlock this vault. Turning off Krotri
          Account unlock keeps a vault-only secret: then only your master password opens this vault,
          so Krotri Account cannot, even if its code were changed, and a lost master password cannot
          be replaced by your Krotri Account.
        </p>
        <button bitButton type="button" buttonType="danger" [disabled]="busy()" (click)="turnOff()">
          Turn off
        </button>
      }
      @case ("unavailable") {
        <p bitTypography="body1">This setting could not be loaded. Reload the page to try again.</p>
      }
    }
  `,
})
export class KeyringSettingsComponent implements OnInit {
  private readonly keyring = inject(VaultKeyringService);
  private readonly accounts = inject(AccountService);
  private readonly decryption = inject(UserDecryptionOptionsServiceAbstraction);
  private readonly masterPassword = inject(InternalMasterPasswordServiceAbstraction);
  private readonly kdfConfigs = inject(KdfConfigService);
  private readonly keys = inject(KeyService);
  private readonly policies = inject(PolicyService);
  private readonly strength = inject(PasswordStrengthServiceAbstraction);
  protected readonly view = signal<View>("loading");
  protected readonly busy = signal(false);
  protected readonly stepUp = signal(false);
  protected readonly message = signal("");
  protected readonly error = signal("");
  protected readonly form = new FormGroup({
    password: new FormControl("", { nonNullable: true }),
    confirm: new FormControl("", { nonNullable: true }),
    hint: new FormControl("", { nonNullable: true }),
  });
  private readonly account = signal<{ id: UserId; email: string } | undefined>(undefined);
  /** The org's master-password policy, loaded before the form shows. */
  private readonly policy = signal<MasterPasswordPolicyOptions | undefined>(undefined);

  async ngOnInit(): Promise<void> {
    const account = await firstValueFrom(this.accounts.activeAccount$);
    if (!account) {
      return;
    }
    this.account.set(account);
    try {
      const wrap = await this.keyring.storedWrap(account.id);
      const password = await firstValueFrom(this.decryption.hasMasterPasswordById$(account.id));
      this.policy.set(await firstValueFrom(this.policies.masterPasswordPolicyOptions$(account.id)));
      this.view.set(password ? (wrap ? "both" : "passwordOnly") : "keyringOnly");
    } catch {
      this.view.set("unavailable");
    }
  }

  protected async turnOn(): Promise<void> {
    const account = this.account();
    if (account) {
      this.keyring.setDeclined(account.id, false);
      await this.keyring.signIn("optin");
    }
  }

  protected async turnOff(): Promise<void> {
    await this.run(async (userId) => {
      const hash = await this.keyring.confirmMasterPassword();
      if (hash === undefined) {
        return;
      }
      await this.keyring.removeWrap(userId, hash);
      this.view.set("passwordOnly");
      this.message.set("Krotri Account unlock is off. Your master password unlocks this vault.");
    });
  }

  protected async setPassword(): Promise<void> {
    const { password, confirm, hint } = this.form.getRawValue();
    if (password.length < 12 || password !== confirm) {
      this.error.set("Enter the same password twice, at least 12 characters.");
      return;
    }
    // The server sees only derived data, so the org's master-password policy is checked here,
    // before any step-up or key derivation (as the stock set-password flow does). It runs
    // synchronously: the step-up popup below must still open within this click.
    const score = this.strength.getPasswordStrength(password, this.account()?.email ?? "")?.score;
    const policy = this.policy();
    if (policy && !this.policies.evaluateMasterPassword(score, password, policy)) {
      this.error.set("This password does not meet your organization's password policy.");
      return;
    }
    await this.run(async (userId, email) => {
      if (this.stepUp()) {
        await this.keyring.stepUp(userId);
      }
      const userKey = await firstValueFrom(this.keys.userKey$(userId));
      const kdf = await firstValueFrom(this.kdfConfigs.getKdfConfig$(userId));
      if (!userKey || !kdf) {
        throw new Error("Unlock your vault first");
      }
      const salt = this.masterPassword.emailToSalt(email);
      // `key` wraps the existing user key: no second user key is ever made.
      const unlock = await this.masterPassword.makeMasterPasswordUnlockData(
        password,
        kdf,
        salt,
        userKey,
      );
      const auth = await this.masterPassword.makeMasterPasswordAuthenticationData(
        password,
        kdf,
        salt,
      );
      try {
        await this.keyring.setMasterPassword(
          userId,
          {
            masterPasswordHash: auth.masterPasswordAuthenticationHash,
            key: unlock.masterKeyWrappedUserKey,
            kdf: kdf.kdfType,
            kdfIterations: kdf.iterations,
            kdfMemory: "memory" in kdf ? kdf.memory : null,
            kdfParallelism: "parallelism" in kdf ? kdf.parallelism : null,
            masterPasswordHint: hint || null,
          },
          unlock,
        );
      } catch (e) {
        if (e instanceof StepUpRequired) {
          // The popup needs a click of its own.
          this.stepUp.set(true);
          this.error.set("Confirm it's you with your Krotri Account to set a master password.");
          return;
        }
        throw e;
      }
      this.form.reset();
      this.stepUp.set(false);
      this.view.set("both");
      this.message.set("Master password set. Sign in again to use it in Bitwarden apps.");
    });
  }

  private async run(action: (userId: UserId, email: string) => Promise<void>): Promise<void> {
    const account = this.account();
    if (!account || this.busy()) {
      return;
    }
    this.busy.set(true);
    this.message.set("");
    this.error.set("");
    try {
      await action(account.id, account.email);
    } catch {
      // Never show raw errors: they may carry input.
      this.error.set("That did not work. Nothing was changed. Try again.");
    } finally {
      this.busy.set(false);
    }
  }
}
