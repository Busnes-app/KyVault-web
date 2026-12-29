import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";

import { DeviceManagementComponent } from "@bitwarden/angular/auth/device-management/device-management.component";

import { SessionTimeoutComponent } from "../../../key-management/session-timeout/session-timeout.component";
import { KeyringSettingsComponent } from "../../../tenancy/keyring/keyring-settings.component";
import { kitAvailableGuard } from "../../../tenancy/kit-available";
import { PersonalRecoveryComponent } from "../../../tenancy/personal-recovery.component";
import { TwoFactorSetupComponent } from "../two-factor/two-factor-setup.component";

import { PasswordSettingsComponent } from "./password-settings/password-settings.component";
import { SecurityKeysComponent } from "./security-keys.component";
import { SecurityComponent } from "./security.component";

const routes: Routes = [
  {
    path: "",
    component: SecurityComponent,
    data: { titleId: "security" },
    children: [
      { path: "", pathMatch: "full", redirectTo: "session-timeout" },
      {
        path: "session-timeout",
        component: SessionTimeoutComponent,
        data: { titleId: "sessionTimeoutHeader" },
      },
      {
        path: "personal-recovery",
        canActivate: [kitAvailableGuard],
        component: PersonalRecoveryComponent,
        data: { titleId: "security" },
      },
      {
        path: "keyring",
        component: KeyringSettingsComponent,
        data: { titleId: "security" },
      },
      {
        path: "password",
        component: PasswordSettingsComponent,
        data: { titleId: "masterPassword" },
      },
      {
        path: "two-factor",
        component: TwoFactorSetupComponent,
        data: { titleId: "twoStepLogin" },
      },
      {
        path: "security-keys",
        component: SecurityKeysComponent,
        data: { titleId: "keys" },
      },
      {
        path: "device-management",
        component: DeviceManagementComponent,
        data: { titleId: "devices" },
      },
    ],
  },
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule],
})
export class SecurityRoutingModule {}
