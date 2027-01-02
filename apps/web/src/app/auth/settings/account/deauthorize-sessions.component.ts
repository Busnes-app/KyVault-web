import { Component, computed, inject } from "@angular/core";
import { FormBuilder } from "@angular/forms";
import { firstValueFrom } from "rxjs";

import { UserVerificationFormInputComponent } from "@bitwarden/auth/angular";
import { LogoutService } from "@bitwarden/auth/common";
import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { UserVerificationService } from "@bitwarden/common/auth/abstractions/user-verification/user-verification.service.abstraction";
import { SecretVerificationRequest } from "@bitwarden/common/auth/models/request/secret-verification.request";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { Verification } from "@bitwarden/common/auth/types/verification";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { DialogService, ToastService } from "@bitwarden/components";

import { SharedModule } from "../../../shared";
import { isStepUpCancelled } from "../../../tenancy/step-up";
import { TenancyService, isHosted } from "../../../tenancy/tenancy.service";

// FIXME(https://bitwarden.atlassian.net/browse/CL-764): Migrate to OnPush
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
@Component({
  templateUrl: "deauthorize-sessions.component.html",
  imports: [SharedModule, UserVerificationFormInputComponent],
})
export class DeauthorizeSessionsComponent {
  deauthForm = this.formBuilder.group({
    verification: undefined as Verification | undefined,
  });
  invalidSecret: boolean = false;
  private readonly tenancy = inject(TenancyService);
  /** A hosted server asks for a fresh Krotri Account sign-in instead (`tenancy/step-up.ts`). */
  protected readonly hosted = computed(() => isHosted(this.tenancy.state()));

  constructor(
    private apiService: ApiService,
    private i18nService: I18nService,
    private formBuilder: FormBuilder,
    private userVerificationService: UserVerificationService,
    private logoutService: LogoutService,
    private accountService: AccountService,
    private logService: LogService,
    private toastService: ToastService,
  ) {}

  submit = async () => {
    try {
      const userId = await firstValueFrom(getUserId(this.accountService.activeAccount$));
      const request = this.hosted()
        ? new SecretVerificationRequest()
        : await this.userVerificationService.buildRequest(this.deauthForm.value.verification!);
      await this.apiService.postSecurityStamp(request);
      this.toastService.showToast({
        variant: "success",
        title: this.i18nService.t("sessionsDeauthorized"),
        message: this.i18nService.t("logBackIn"),
      });
      await this.logoutService.logout(userId, "deauthorizedSessions");
    } catch (e) {
      if (isStepUpCancelled(e)) {
        return;
      }
      this.logService.error(e);
      if (this.hosted()) {
        throw e; // `bitSubmit` shows it: there is no field here that could
      }
    }
  };

  static open(dialogService: DialogService) {
    return dialogService.open(DeauthorizeSessionsComponent);
  }
}
