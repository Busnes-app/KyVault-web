import { ChangeDetectionStrategy, Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { TokenService } from "@bitwarden/common/auth/abstractions/token.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { ForceSetPasswordReason } from "@bitwarden/common/auth/models/domain/force-set-password-reason";
import { MasterPasswordServiceAbstraction } from "@bitwarden/common/key-management/master-password/abstractions/master-password.service.abstraction";
import { UserId } from "@bitwarden/common/types/guid";

import { EXPORT_ROUTE, exportOnlyRedirectGuard } from "../export-only";

import { KEYRING_ROUTE, keyringLandingGuard, keyringScreenGuard } from "./keyring.guards";
import { VaultKeyringService } from "./vault-keyring.service";

jest.mock("@bitwarden/common/platform/theming/ky-brand", () => {
  const actual = jest.requireActual("@bitwarden/common/platform/theming/ky-brand");
  return { ...actual, KY_BRAND: actual.kyBrandFor("krotri") };
});

@Component({ template: "", changeDetection: ChangeDetectionStrategy.OnPush })
class BlankComponent {}

const userId = "user-1" as UserId;
const jwt = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

// The guards run through the real Router, as on the lock route in oss-routing.module.ts: their
// async bodies must take every dependency before the first await (else NG0203).
async function navigate(
  url: string,
  {
    pending = false,
    optIn = false,
    exportOnly = false,
    status = AuthenticationStatus.Locked,
    reason = ForceSetPasswordReason.None,
  } = {},
) {
  const accounts = mock<AccountService>();
  accounts.activeAccount$ = of({ id: userId } as never);
  const tokens = mock<TokenService>();
  tokens.getAccessToken.mockResolvedValue(jwt({ sub: userId, export_only: exportOnly }));
  const auth = mock<AuthService>();
  auth.authStatusFor$.mockReturnValue(of(status));
  const masterPassword = mock<MasterPasswordServiceAbstraction>();
  masterPassword.forceSetPasswordReason$.mockReturnValue(of(reason));
  const keyring = mock<VaultKeyringService>();
  keyring.pending.mockReturnValue(pending || optIn);
  keyring.pendingOptIn.mockReturnValue(optIn);
  TestBed.configureTestingModule({
    providers: [
      { provide: AccountService, useValue: accounts },
      { provide: TokenService, useValue: tokens },
      { provide: AuthService, useValue: auth },
      { provide: VaultKeyringService, useValue: keyring },
      { provide: MasterPasswordServiceAbstraction, useValue: masterPassword },
      provideRouter([
        { path: "", component: BlankComponent },
        {
          path: "lock",
          component: BlankComponent,
          canActivate: [exportOnlyRedirectGuard, keyringLandingGuard(false)],
        },
        { path: KEYRING_ROUTE, component: BlankComponent, canActivate: [keyringScreenGuard] },
        { path: EXPORT_ROUTE, component: BlankComponent },
        {
          path: "set-initial-password",
          component: BlankComponent,
          canActivate: [keyringLandingGuard(true)],
        },
      ]),
    ],
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  return TestBed.inject(Router).url;
}

describe("Krotri keyring guards through the real Router", () => {
  it("/lock opens the lock screen when no keyring sign-in is pending", async () => {
    await expect(navigate("/lock")).resolves.toBe("/lock");
  });

  it("/lock goes to the keyring screen when a keyring sign-in just landed", async () => {
    await expect(navigate("/lock", { pending: true })).resolves.toBe("/" + KEYRING_ROUTE);
  });

  it("the keyring screen opens for a signed-in, locked account", async () => {
    await expect(navigate("/" + KEYRING_ROUTE)).resolves.toBe("/" + KEYRING_ROUTE);
  });

  it("an opt-in started from an unlocked vault reaches the keyring screen when it comes back", async () => {
    const unlocked = { optIn: true, status: AuthenticationStatus.Unlocked };
    await expect(navigate("/lock", unlocked)).resolves.toBe("/" + KEYRING_ROUTE);
  });

  it("an unlocked account with no opt-in pending never sees the keyring screen", async () => {
    const unlocked = { status: AuthenticationStatus.Unlocked };
    await expect(navigate("/" + KEYRING_ROUTE, unlocked)).resolves.toBe("/");
    TestBed.resetTestingModule();
    await expect(navigate("/" + KEYRING_ROUTE, { ...unlocked, pending: true })).resolves.toBe("/");
  });

  it("an export-only session goes to the export from /lock and the keyring screen", async () => {
    await expect(navigate("/lock", { exportOnly: true })).resolves.toBe("/" + EXPORT_ROUTE);
    TestBed.resetTestingModule();
    await expect(navigate("/" + KEYRING_ROUTE, { exportOnly: true })).resolves.toBe(
      "/" + EXPORT_ROUTE,
    );
  });

  it("set-initial-password goes to the keyring screen for keyring setup and keyring sign-in", async () => {
    for (const reason of [
      ForceSetPasswordReason.None,
      ForceSetPasswordReason.SsoNewJitProvisionedUser,
      ForceSetPasswordReason.TdeOffboardingUntrustedDevice,
    ]) {
      TestBed.resetTestingModule();
      await expect(navigate("/set-initial-password", { reason })).resolves.toBe(
        "/" + KEYRING_ROUTE,
      );
    }
  });

  it("set-initial-password shows the stock form for any other password requirement", async () => {
    for (const reason of [
      ForceSetPasswordReason.WeakMasterPassword,
      ForceSetPasswordReason.AdminForcePasswordReset,
      ForceSetPasswordReason.TdeUserWithoutPasswordHasPasswordResetPermission,
      ForceSetPasswordReason.TdeOffboarding,
    ]) {
      for (const status of [AuthenticationStatus.Locked, AuthenticationStatus.Unlocked]) {
        TestBed.resetTestingModule();
        await expect(navigate("/set-initial-password", { reason, status })).resolves.toBe(
          "/set-initial-password",
        );
      }
    }
  });
});
