import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject } from "@angular/core";
import { RouterLink } from "@angular/router";

import {
  AnonLayoutWrapperDataService,
  ButtonModule,
  LinkModule,
  TypographyModule,
} from "@bitwarden/components";

import { HostedSignInService } from "./hosted-sign-in.service";
import { KEYRING_ORIGIN, keyringExpected } from "./keyring/vault-keyring.service";

/** What a person sees while their vault is not there yet, or why they cannot sign in to it. */
@Component({
  selector: "ky-hosted-sign-in",
  imports: [ButtonModule, LinkModule, TypographyModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (signIn.notice()) {
      @case ("waiting") {
        <p bitTypography="body1" role="status" class="tw-text-center">
          This can take a minute or two. Your vault opens by itself, so leave this page open.
        </p>
      }
      @case ("late") {
        <p bitTypography="body1" role="alert">
          This is taking longer than usual. Nothing is lost. Try again in a moment.
        </p>
        <a bitButton buttonType="primary" block routerLink="/login">Try again</a>
      }
      @case ("unverified") {
        <p bitTypography="body1" role="alert">
          Your Krotri Account's email address isn't confirmed yet. Confirm it first, then sign in to
          your vault again.
        </p>
        <a bitButton buttonType="primary" block [href]="account">Open Krotri Account</a>
        <p class="tw-text-center tw-mt-3">
          <a bitLink routerLink="/login">Sign in again</a>
        </p>
      }
      @case ("no_access") {
        <p bitTypography="body1" role="alert">
          Your Krotri Account doesn't have access to Vault. Ask your administrator for access, then
          sign in again.
        </p>
        <a bitButton buttonType="primary" block routerLink="/login">Sign in again</a>
        <p class="tw-text-center tw-mt-3">
          <a bitLink [href]="account">Open Krotri Account</a>
        </p>
      }
      @case ("cancelled") {
        <p bitTypography="body1" role="status" class="tw-text-center">
          You cancelled the sign-in, so your vault stays locked.
        </p>
        <a bitButton buttonType="primary" block routerLink="/login">Try again</a>
      }
    }
  `,
})
export class HostedSignInComponent implements OnInit, OnDestroy {
  protected readonly signIn = inject(HostedSignInService);
  private readonly layout = inject(AnonLayoutWrapperDataService);
  protected readonly account = keyringExpected(inject(KEYRING_ORIGIN)).issuer;

  ngOnInit(): void {
    const notice = this.signIn.notice();
    if (notice === "unverified") {
      this.layout.setAnonLayoutWrapperData({ pageTitle: "Confirm your email address" });
    } else if (notice === "no_access") {
      this.layout.setAnonLayoutWrapperData({ pageTitle: "You don't have access to Vault" });
    } else if (notice === "cancelled") {
      this.layout.setAnonLayoutWrapperData({ pageTitle: "Sign-in cancelled" });
    }
  }

  ngOnDestroy(): void {
    this.signIn.leave();
  }
}
