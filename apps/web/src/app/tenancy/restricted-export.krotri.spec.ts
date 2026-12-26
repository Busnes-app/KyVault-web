import { IncompleteAccountKeysError } from "@bitwarden/common/key-management/account-cryptography/hosted-account-keys";

import { decryptRestrictedExport, unlockRestrictedExport } from "./restricted-export";
import {
  newSdkClient,
  password,
  restrictedExportFixture,
  v2Account,
} from "./restricted-export.spec-util";

jest.mock("@bitwarden/common/platform/theming/ky-brand", () => {
  const actual = jest.requireActual("@bitwarden/common/platform/theming/ky-brand");
  return { ...actual, KY_BRAND: actual.kyBrandFor("krotri") };
});

describe("restricted export in the hosted build", () => {
  const open = async (data: ReturnType<typeof restrictedExportFixture>) => {
    const client = newSdkClient();
    try {
      return await decryptRestrictedExport(data, unlockRestrictedExport(data, password), client);
    } finally {
      client.free();
    }
  };

  it("opens an account with V2 keys", async () => {
    const { json } = await open(restrictedExportFixture(v2Account()));
    expect(JSON.parse(json).items.map((i: { name: string }) => i.name)).toContain("Bank");
  });

  it("refuses an account with V1 keys", async () => {
    await expect(open(restrictedExportFixture())).rejects.toThrow(IncompleteAccountKeysError);
  });
});
