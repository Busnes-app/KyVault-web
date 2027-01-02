import { webcrypto } from "crypto";

import { ComponentFixture, TestBed } from "@angular/core/testing";
import { NoopAnimationsModule } from "@angular/platform-browser/animations";
import { provideRouter } from "@angular/router";
import { mock } from "jest-mock-extended";
import * as JSZip from "jszip";
import { of } from "rxjs";

import { LogoutService } from "@bitwarden/auth/common";
import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { TokenService } from "@bitwarden/common/auth/abstractions/token.service";
import { VaultTimeoutSettingsService } from "@bitwarden/common/key-management/vault-timeout";
import { FileDownloadService } from "@bitwarden/common/platform/abstractions/file-download/file-download.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { SdkClientFactory } from "@bitwarden/common/platform/abstractions/sdk/sdk-client-factory";
import { sealEnvelope } from "@bitwarden/common/platform/theming/ky-ui/keyring";
import { UserId } from "@bitwarden/common/types/guid";
import { DialogService } from "@bitwarden/components";
import { ManagedSettingsService } from "@bitwarden/managed-settings";
import { ManagedSettingsClient } from "@bitwarden/sdk-internal";

import { VaultKeyringService, wrapContext } from "./keyring/vault-keyring.service";
import { RestrictedExport, unlockRestrictedExport } from "./restricted-export";
import { RestrictedExportComponent } from "./restricted-export.component";
import {
  addFiles,
  email,
  fileResponse,
  newSdkClient,
  password,
  restrictedExportFixture,
  v2Account,
} from "./restricted-export.spec-util";

jest.mock("@bitwarden/common/platform/theming/ky-brand", () => {
  const actual = jest.requireActual("@bitwarden/common/platform/theming/ky-brand");
  return { ...actual, KY_BRAND: actual.kyBrandFor("krotri") };
});

describe("RestrictedExportComponent in the hosted build", () => {
  const userId = "c7312a46-17c4-4a8c-965b-123456789abc" as UserId;
  const binding = { org_id: "org", user_id: "user" };
  const keyring = { pending: jest.fn(), signIn: jest.fn(), openHandoff: jest.fn() };
  const originalCrypto = globalThis.crypto;
  let fixture: ComponentFixture<RestrictedExportComponent>;
  let kek: CryptoKey;
  const downloads = mock<FileDownloadService>();
  const dialogs = mock<DialogService>();
  const tokens = mock<TokenService>();

  beforeAll(() => {
    Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  });
  afterAll(() => {
    Object.defineProperty(globalThis, "crypto", { value: originalCrypto, configurable: true });
  });

  /** Opens the page on `data`, and unlocks it with the keyring or the master password. */
  async function unlock(way: string, data: RestrictedExport, hasMasterPassword = true) {
    const subkey = crypto.getRandomValues(new Uint8Array(32));
    kek = await crypto.subtle.importKey("raw", subkey, "HKDF", false, ["deriveKey"]);
    const userKey = unlockRestrictedExport(data, password);
    const envelope = await sealEnvelope(kek, wrapContext(binding, 1), userKey);
    data.keyringUserKey = Buffer.from(envelope).toString("base64");
    data.keyringKeyVersion = 1;
    data.key = hasMasterPassword ? data.key : "";
    keyring.pending.mockReturnValue(way === "keyring");
    keyring.openHandoff.mockResolvedValue({ kek, binding });
    const timeouts = mock<VaultTimeoutSettingsService>();
    timeouts.getVaultTimeoutByUserId$.mockReturnValue(of(1));
    const i18n = mock<I18nService>();
    i18n.t.mockImplementation((key) => key);
    await TestBed.configureTestingModule({
      imports: [RestrictedExportComponent, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        {
          provide: ApiService,
          useValue: {
            send: async (_: string, path: string) =>
              path === "/tenancy/export" ? data : { url: "https://bucket.test/file" },
          },
        },
        { provide: VaultKeyringService, useValue: keyring },
        { provide: AccountService, useValue: { activeAccount$: of({ id: userId, email }) } },
        { provide: TokenService, useValue: tokens },
        { provide: FileDownloadService, useValue: downloads },
        { provide: DialogService, useValue: dialogs },
        { provide: LogoutService, useValue: mock<LogoutService>() },
        {
          provide: SdkClientFactory,
          useValue: { createSdkClient: async () => newSdkClient() } satisfies SdkClientFactory,
        },
        { provide: ManagedSettingsService, useValue: { client$: of(new ManagedSettingsClient()) } },
        { provide: I18nService, useValue: i18n },
        { provide: VaultTimeoutSettingsService, useValue: timeouts },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(RestrictedExportComponent);
    const component = fixture.componentInstance;
    if (way === "keyring") {
      await component["unlockWithKeyring"]();
    } else {
      component["password"].setValue(password);
      await component["unlock"]();
    }
    return component;
  }

  afterEach(() => fixture.destroy());

  const ways = ["keyring", "master password"];

  it.each(ways)("opens an account with V2 keys: %s", async (way) => {
    const component = await unlock(way, restrictedExportFixture(v2Account()));
    expect(component["error"]()).toBe("");
    expect(component["unlocked"]()).toBe(true);
  });

  it("gives somebody without a master password the readable export first, with the trash", async () => {
    const account = v2Account();
    const data = restrictedExportFixture(account);
    const stored = addFiles(data, 4, account.userKey, [
      { id: "t1", name: "old.txt", body: new Uint8Array(Buffer.from("old file")) },
    ]);
    global.fetch = jest.fn(async () => fileResponse(stored.t1)) as any;
    dialogs.openSimpleDialog.mockResolvedValue(true);
    const claims = JSON.stringify({ export_only: true, nbf: 1000, exp: 1900 });
    tokens.getAccessToken.mockResolvedValue(`e30.${Buffer.from(claims).toString("base64url")}.sig`);
    const component = await unlock("keyring", data, false);
    fixture.detectChanges();
    // Starting, the page opens the export itself once more; `whenStable` does not see WebCrypto.
    while (component["busy"]()) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fixture.detectChanges();

    const page = fixture.nativeElement as HTMLElement;
    const text = page.textContent!.replace(/\s+/g, " ");
    const buttons = [...page.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent!.trim())).toEqual([
      "Download unencrypted export",
      "Download encrypted export",
      "Sign out",
    ]);
    // One primary button: the first.
    expect(buttons.map((b) => b.classList.contains("tw-bg-bg-brand"))).toEqual([
      true,
      false,
      false,
    ]);
    expect(text).toContain("This file can't be opened once your organisation is deleted.");
    expect(text).toContain('Items in the trash are included, in a folder named "Trash".');
    expect(text).not.toMatch(/backup|master password/i);

    const saved = new Promise<Blob>((resolve) =>
      downloads.download.mockImplementation((file) => resolve(file.blobData as Blob)),
    );
    buttons[0].click();
    const reader = new FileReader();
    const read = new Promise((resolve) => (reader.onload = resolve));
    reader.readAsArrayBuffer(await saved);
    await read;
    const zip = await JSZip.loadAsync(reader.result as ArrayBuffer);
    const doc = JSON.parse(await zip.file("data.json")!.async("string"));
    const trash = doc.folders.find((f: { name: string }) => f.name === "Trash");
    expect(
      doc.items
        .filter((i: { folderId?: string }) => i.folderId === trash.id)
        .map((i: { name: string }) => i.name),
    ).toEqual(["Trashed"]);
    expect(await zip.file("attachments/Trash - Trashed/old.txt")!.async("string")).toBe("old file");
  });

  it.each(
    ways.flatMap((way): [string, string, () => RestrictedExport][] => [
      [way, "a V1 account", () => restrictedExportFixture()],
      [
        way,
        "a V1 user key beside V2 account keys",
        () => ({ ...restrictedExportFixture(), accountKeys: v2Account().accountKeys }),
      ],
      [
        way,
        "V2 account keys without a security state",
        () => {
          const account = v2Account();
          account.accountKeys.securityState = null;
          return restrictedExportFixture(account);
        },
      ],
      [
        way,
        "complete V2 account keys of another user key",
        () => ({ ...restrictedExportFixture(v2Account()), accountKeys: v2Account().accountKeys }),
      ],
      [
        way,
        "a signature key pair of another account",
        () => {
          const account = v2Account();
          account.accountKeys.signatureKeyPair = v2Account().accountKeys.signatureKeyPair;
          return restrictedExportFixture(account);
        },
      ],
    ]),
  )("with the %s, does not open %s", async (way, _, data) => {
    const component = await unlock(way, data());
    expect(component["unlocked"]()).toBe(false);
    expect(component["error"]()).toContain("not complete");
  });
});
