import { mock } from "jest-mock-extended";
import { firstValueFrom } from "rxjs";

import { FakeStateProvider, mockAccountServiceWith } from "../../../spec";
import { PolicyService } from "../../admin-console/abstractions/policy/policy.service.abstraction";
import { AuthService } from "../../auth/abstractions/auth.service";
import { ConfigService } from "../../platform/abstractions/config/config.service";
import { EnvironmentService } from "../../platform/abstractions/environment.service";
import { Utils } from "../../platform/misc/utils";
import { UserId } from "../../types/guid";

import { DefaultDomainSettingsService } from "./domain-settings.service";

jest.mock("../../platform/theming/ky-brand", () => {
  const actual = jest.requireActual("../../platform/theming/ky-brand");
  return { ...actual, KY_BRAND: actual.kyBrandFor("krotri") };
});

/** Krotri build: website icons stay off, so no saved site's domain is sent to fetch one. */
describe("DefaultDomainSettingsService (Krotri)", () => {
  it("never shows website icons, even when a stored setting turns them on", async () => {
    const accountService = mockAccountServiceWith(Utils.newGuid() as UserId);
    const service = new DefaultDomainSettingsService(
      new FakeStateProvider(accountService),
      mock<PolicyService>(),
      accountService,
      mock<ConfigService>(),
      mock<EnvironmentService>(),
      mock<AuthService>(),
    );

    await service.setShowFavicons(true);

    expect(await firstValueFrom(service.showFavicons$)).toBe(false);
  });
});
