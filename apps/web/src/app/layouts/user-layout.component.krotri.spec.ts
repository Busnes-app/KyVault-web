import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, EMPTY, of } from "rxjs";

import { UserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { PolicyService } from "@bitwarden/common/admin-console/abstractions/policy/policy.service.abstraction";
import { Account, AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { SyncService } from "@bitwarden/common/platform/sync";
import { FakeGlobalStateProvider } from "@bitwarden/common/spec";
import { CipherArchiveService } from "@bitwarden/common/vault/abstractions/cipher-archive.service";
import { PremiumUpgradePromptService } from "@bitwarden/common/vault/abstractions/premium-upgrade-prompt.service";
import { SendPolicyService } from "@bitwarden/send-ui";
import { GlobalStateProvider } from "@bitwarden/state";
import { CoachmarkService, VaultNavService } from "@bitwarden/vault";

import { PremiumSubscriptionRoutingService } from "../billing/individual/services/premium-subscription-routing.service";
import { TenancyService } from "../tenancy/tenancy.service";

import { UserLayoutComponent } from "./user-layout.component";

jest.mock("@bitwarden/common/platform/theming/ky-brand", () => {
  const actual = jest.requireActual("@bitwarden/common/platform/theming/ky-brand");
  return { ...actual, KY_BRAND: actual.kyBrandFor("krotri") };
});

describe("UserLayoutComponent in the hosted build", () => {
  it("offers the recovery kit with a master password, and hides it without an error at sign-out", () => {
    const account$ = new BehaviorSubject<Account | null>({ id: "user-id" } as Account);
    const configService = mock<ConfigService>();
    configService.getFeatureFlag$.mockReturnValue(of(false));
    TestBed.configureTestingModule({
      providers: [
        { provide: AccountService, useValue: { activeAccount$: account$ } },
        {
          provide: UserDecryptionOptionsServiceAbstraction,
          useValue: { hasMasterPasswordById$: () => of(true) },
        },
        { provide: ConfigService, useValue: configService },
        { provide: TenancyService, useValue: { state$: EMPTY, state: () => undefined } },
        { provide: I18nService, useValue: mock<I18nService>() },
        { provide: VaultNavService, useValue: { viewModel$: () => EMPTY } },
        { provide: PolicyService, useValue: { policyAppliesToUser$: () => of(false) } },
        { provide: GlobalStateProvider, useValue: new FakeGlobalStateProvider() },
        { provide: SyncService, useValue: mock<SyncService>() },
        { provide: SendPolicyService, useValue: { disableSend$: of(false) } },
        {
          provide: PremiumSubscriptionRoutingService,
          useValue: { getSubscriptionRoute$: () => of(null) },
        },
        { provide: CoachmarkService, useValue: mock<CoachmarkService>() },
        {
          provide: CipherArchiveService,
          useValue: { userCanArchive$: () => of(false), archivedCiphers$: () => of([]) },
        },
        { provide: PremiumUpgradePromptService, useValue: mock<PremiumUpgradePromptService>() },
      ],
    }).overrideComponent(UserLayoutComponent, { set: { template: "", imports: [] } });
    const layout = TestBed.createComponent(UserLayoutComponent).componentInstance;

    expect(layout["kitAvailable"]()).toBe(true);
    account$.next(null);
    expect(layout["kitAvailable"]()).toBe(false);
  });
});
