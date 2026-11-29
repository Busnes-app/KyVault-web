import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { FormControl, FormGroup, ReactiveFormsModule } from "@angular/forms";
import { Router, RouterLink } from "@angular/router";
import { firstValueFrom } from "rxjs";

import { LogoutService } from "@bitwarden/auth/common";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { ButtonModule, FormFieldModule, LinkModule, TypographyModule } from "@bitwarden/components";

import { PersonalRecoveryService } from "./personal-recovery.service";

export const KIT_RESET_ROUTE = "recover-with-kit";
const MIN_PASSWORD_LENGTH = 12;

/** Lock screen link to the kit reset (the lock route's `secondary` outlet). */
@Component({
  selector: "ky-kit-reset-link",
  standalone: true,
  imports: [RouterLink, LinkModule],
  template: `<p class="tw-text-center tw-mt-4">
    <a bitLink [routerLink]="['/', route]">Forgot your master password? Use your Recovery Kit</a>
  </p>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class KitResetLinkComponent {
  protected readonly route = KIT_RESET_ROUTE;
}

/** Resets a forgotten master password of the signed-in, locked account with its Recovery Kit. */
@Component({
  selector: "ky-kit-reset",
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    ButtonModule,
    FormFieldModule,
    LinkModule,
    TypographyModule,
  ],
  templateUrl: "kit-reset.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class KitResetComponent {
  private readonly accounts = inject(AccountService);
  private readonly recovery = inject(PersonalRecoveryService);
  private readonly logout = inject(LogoutService);
  private readonly router = inject(Router);

  protected readonly account = toSignal(this.accounts.activeAccount$);
  protected readonly busy = signal(false);
  protected readonly error = signal("");
  protected readonly done = signal(false);
  protected readonly form = new FormGroup({
    secret: new FormControl("", { nonNullable: true }),
    password: new FormControl("", { nonNullable: true }),
    confirm: new FormControl("", { nonNullable: true }),
  });

  protected async reset(): Promise<void> {
    const account = await firstValueFrom(this.accounts.activeAccount$);
    const { secret, password, confirm } = this.form.getRawValue();
    this.error.set("");
    if (password.length < MIN_PASSWORD_LENGTH) {
      this.error.set(`Your new master password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      this.error.set("The new master passwords do not match.");
      return;
    }
    if (!account) {
      this.error.set("Sign in again before resetting your master password.");
      return;
    }
    this.busy.set(true);
    try {
      await this.recovery.resetMasterPassword(secret, password, account.id);
    } catch {
      this.error.set(
        "Your master password was not reset. Check your recovery secret and that this account has a current recovery kit.",
      );
      return;
    } finally {
      this.busy.set(false);
    }
    this.form.reset();
    this.done.set(true);
    try {
      // The cached account key is wrapped with the old password: sign in again to fetch the new one.
      await this.logout.logout(account.id, "userInitiated");
      await this.router.navigate(["/"]);
    } catch {
      this.error.set("Sign out and sign in again with your new master password.");
    }
  }
}
