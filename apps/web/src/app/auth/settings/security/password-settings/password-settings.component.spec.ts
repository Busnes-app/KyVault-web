import { mock } from "jest-mock-extended";

import { InputPasswordFlow } from "@bitwarden/auth/angular";
import { KY_BRAND, kyBrandFor } from "@bitwarden/common/platform/theming/ky-brand";

import { PasswordSettingsComponent } from "./password-settings.component";

jest.mock("@bitwarden/common/platform/theming/ky-brand", () => {
  const actual = jest.requireActual("@bitwarden/common/platform/theming/ky-brand");
  return { ...actual, KY_BRAND: { ...actual.KY_BRAND } };
});

describe("PasswordSettingsComponent", () => {
  const flow = (brand: "ky" | "krotri") => {
    Object.assign(KY_BRAND, kyBrandFor(brand));
    return new PasswordSettingsComponent(mock(), mock(), mock()).inputPasswordFlow;
  };

  it("offers key rotation in the self-hosted build", () => {
    expect(flow("ky")).toBe(InputPasswordFlow.ChangePasswordWithOptionalUserKeyRotation);
  });

  it("changes only the password in the hosted build", () => {
    expect(flow("krotri")).toBe(InputPasswordFlow.ChangePassword);
  });
});
