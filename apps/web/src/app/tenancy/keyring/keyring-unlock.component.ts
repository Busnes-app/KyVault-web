import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { Router, RouterLink } from "@angular/router";
import { firstValueFrom } from "rxjs";

import { UserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { UserId } from "@bitwarden/common/types/guid";
import { ButtonModule, LinkModule, TypographyModule } from "@bitwarden/components";
import { KeyService } from "@bitwarden/key-management";

import { Landing, VaultKeyringService } from "./vault-keyring.service";

const MESSAGES: Record<string, string> = {
  continued_without_key: "Your Krotri Account did not unlock this vault.",
  binding_expired: "The sign-in took too long.",
  seed_missing: "This sign-in started in another tab or expired.",
  decrypt_failed: "Your Krotri Account's key did not open this vault. Nothing was changed.",
  rate_limited: "Too many attempts. Wait a moment.",
};

/** First open and keyring unlock (§2.1 steps 5-7, §2.2): the screen a keyring sign-in lands on. */
@Component({
  selector: "ky-keyring-unlock",
  imports: [ButtonModule, LinkModule, TypographyModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (busy()) {
      <p bitTypography="body1" class="tw-text-center">Opening your vault…</p>
    } @else {
      @if (error()) {
        <p bitTypography="body1" role="alert">{{ error() }}</p>
      }
      @if (stepUp()) {
        <p bitTypography="body1">Confirm it's you with your Krotri Account to set up your vault.</p>
        <button bitButton type="button" buttonType="primary" block (click)="confirm()">
          Confirm with Krotri Account
        </button>
      } @else {
        <button bitButton type="button" buttonType="primary" block (click)="signIn()">
          Unlock with Krotri Account
        </button>
      }
      @if (hasMasterPassword()) {
        <p class="tw-text-center tw-mt-3">
          <a bitLink routerLink="/lock">Unlock with master password</a>
        </p>
      }
    }
    <p bitTypography="helper" class="tw-text-center tw-mt-4 tw-text-muted">
      Code not verified: you're trusting Krotri's server for this page
    </p>
  `,
})
export class KeyringUnlockComponent implements OnInit {
  private readonly keyring = inject(VaultKeyringService);
  private readonly accounts = inject(AccountService);
  private readonly decryption = inject(UserDecryptionOptionsServiceAbstraction);
  private readonly keys = inject(KeyService);
  private readonly router = inject(Router);
  protected readonly busy = signal(true);
  protected readonly error = signal("");
  protected readonly stepUp = signal(false);
  protected readonly hasMasterPassword = signal(false);
  private readonly user = signal<UserId | undefined>(undefined);

  async ngOnInit(): Promise<void> {
    const account = await firstValueFrom(this.accounts.activeAccount$);
    if (!account) {
      return;
    }
    this.user.set(account.id);
    // A hosted account with no wrap never sees a master-password form in place of first open.
    this.hasMasterPassword.set(
      await firstValueFrom(this.decryption.hasMasterPasswordById$(account.id)),
    );
    await this.show(await this.keyring.land(account.id, this.hasMasterPassword()));
  }

  protected signIn(): Promise<void> {
    return this.keyring.signIn("fresh");
  }

  protected async confirm(): Promise<void> {
    const userId = this.user();
    if (!userId) {
      return;
    }
    this.busy.set(true);
    try {
      await this.keyring.stepUp(userId);
      await this.show(await this.keyring.initialize(userId));
    } catch {
      await this.show({ kind: "stepUp" });
      this.error.set("Your Krotri Account did not confirm. Try again.");
    }
  }

  private async show(landing: Landing): Promise<void> {
    this.busy.set(false);
    this.error.set("");
    this.stepUp.set(landing.kind === "stepUp");
    if (landing.kind === "unlocked") {
      await this.router.navigate(["vault"]);
    } else if (landing.kind === "password") {
      const userId = this.user();
      if (userId && (await this.keys.hasUserKey(userId))) {
        // An opt-in started from an unlocked vault: confirm the password now.
        await this.keyring.promptAfterPasswordUnlock(userId);
        await this.router.navigate(["vault"]);
      } else {
        await this.router.navigate(["lock"]);
      }
    } else if (landing.kind === "locked") {
      this.error.set(
        MESSAGES[landing.code] ?? "Your Krotri Account could not be reached. Try again.",
      );
    }
  }
}
