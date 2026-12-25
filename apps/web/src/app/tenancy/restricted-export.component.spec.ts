import { ComponentFixture, TestBed } from "@angular/core/testing";
import { NoopAnimationsModule } from "@angular/platform-browser/animations";
import { provideRouter } from "@angular/router";
import { mock } from "jest-mock-extended";
import * as JSZip from "jszip";
import { BehaviorSubject, of } from "rxjs";

import { LogoutService } from "@bitwarden/auth/common";
import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { TokenService } from "@bitwarden/common/auth/abstractions/token.service";
import { VaultTimeoutSettingsService } from "@bitwarden/common/key-management/vault-timeout";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { FileDownloadService } from "@bitwarden/common/platform/abstractions/file-download/file-download.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { SdkClientFactory } from "@bitwarden/common/platform/abstractions/sdk/sdk-client-factory";
import { UserId } from "@bitwarden/common/types/guid";
import { DialogService } from "@bitwarden/components";
import { ManagedSettingsService } from "@bitwarden/managed-settings";
import { ManagedSettingsClient } from "@bitwarden/sdk-internal";

import { unlockRestrictedExport } from "./restricted-export";
import { RestrictedExportComponent } from "./restricted-export.component";
import {
  addFiles,
  email,
  newSdkClient,
  password,
  restrictedExportFixture,
} from "./restricted-export.spec-util";

describe("RestrictedExportComponent", () => {
  const userId = "c7312a46-17c4-4a8c-965b-123456789abc" as UserId;
  const data = restrictedExportFixture();
  const api = mock<ApiService>();
  const tokens = mock<TokenService>();
  const downloads = mock<FileDownloadService>();
  const dialogs = mock<DialogService>();
  const logout = mock<LogoutService>();
  const sdkClients = mock<SdkClientFactory>();
  const i18n = mock<I18nService>();
  const timeouts = mock<VaultTimeoutSettingsService>();
  const account$ = new BehaviorSubject({ id: userId, email });
  let fixture: ComponentFixture<RestrictedExportComponent>;
  let component: RestrictedExportComponent;

  const page = () => fixture.nativeElement as HTMLElement;
  const enterPassword = async (value: string) => {
    const input = page().querySelector<HTMLInputElement>("input[type=password]")!;
    input.value = value;
    input.dispatchEvent(new Event("input"));
    page().querySelector("form")!.dispatchEvent(new Event("submit"));
    await fixture.whenStable();
    fixture.detectChanges();
  };
  // jsdom's Blob has no text().
  const savedText = (call: number) =>
    new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsText(downloads.download.mock.calls[call][0].blobData as Blob);
    });

  beforeEach(async () => {
    jest.resetAllMocks();
    i18n.t.mockImplementation((key) => key);
    timeouts.getVaultTimeoutByUserId$.mockReturnValue(of(1));
    tokens.tokenSecondsRemaining.mockResolvedValue(900);
    api.send.mockResolvedValue(JSON.parse(JSON.stringify(data)));
    sdkClients.createSdkClient.mockImplementation(() => Promise.resolve(newSdkClient()));
    await TestBed.configureTestingModule({
      imports: [RestrictedExportComponent, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        { provide: ApiService, useValue: api },
        { provide: AccountService, useValue: { activeAccount$: account$ } },
        { provide: TokenService, useValue: tokens },
        { provide: FileDownloadService, useValue: downloads },
        { provide: DialogService, useValue: dialogs },
        { provide: LogoutService, useValue: logout },
        { provide: SdkClientFactory, useValue: sdkClients },
        {
          provide: ManagedSettingsService,
          useValue: { client$: of(new ManagedSettingsClient()) },
        },
        { provide: I18nService, useValue: i18n },
        { provide: VaultTimeoutSettingsService, useValue: timeouts },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(RestrictedExportComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it("says that only an export is possible, and how long the sign-in lasts", () => {
    expect(page().querySelector("h2")!.textContent!.trim()).toBe("Export your vault");
    expect(page().textContent).toContain("paused or scheduled for deletion");
    expect(page().textContent).toContain("15 minutes");
    expect(page().textContent).toContain(email);
  });

  it.each([
    ["suspended", "Your organisation is paused", "A payment for your organisation is open"],
    ["deletion_scheduled", "Your organisation is scheduled for deletion", "deleted with it"],
    [undefined, "Export your vault", "paused or scheduled for deletion"],
  ])("gives the reason once the export is loaded: %s", async (organizationStatus, title, body) => {
    api.send.mockResolvedValue({ ...JSON.parse(JSON.stringify(data)), organizationStatus });
    await enterPassword(password);
    expect(page().querySelector("h2")!.textContent!.trim()).toBe(title);
    expect(page().textContent).toContain(body);
  });

  it("calls only the export route, and refuses a wrong master password", async () => {
    await enterPassword("wrong password");

    expect(page().querySelector("[role=alert]")!.textContent).toContain("did not unlock");
    expect(page().textContent).not.toContain("Download encrypted export");
    expect(api.send.mock.calls).toEqual([["GET", "/tenancy/export", null, userId, true]]);
    expect(downloads.download).not.toHaveBeenCalled();
  });

  it("downloads the encrypted export exactly as the server returned it", async () => {
    await enterPassword(password);
    await component["downloadEncrypted"]();

    expect(JSON.parse(await savedText(0))).toEqual(data);
    expect(downloads.download.mock.calls[0][0].fileName).toMatch(
      /^kyvault_restricted_export_\d{4}-\d{2}-\d{2}\.json$/,
    );
    expect(api.send).toHaveBeenCalledTimes(1);
  });

  describe("with attachments", () => {
    const withFiles = JSON.parse(JSON.stringify(data));
    withFiles.ciphers[0].attachments = [{ id: "att1" }, { id: "att2" }];
    // An organisation item's attachment is never fetched, nor an unsafe id.
    withFiles.ciphers[2].attachments = [{ id: "orgatt" }];
    withFiles.ciphers[1].attachments = [{ id: "../escape" }];
    const bodies: Record<string, number[]> = { att1: [1, 2, 3], att2: [4, 5] };
    let fetched: string[];

    beforeEach(() => {
      fetched = [];
      api.send.mockImplementation(async (_method, path: string) =>
        path === "/tenancy/export"
          ? JSON.parse(JSON.stringify(withFiles))
          : { url: `https://bucket.test/${path.split("/").pop()}?X-Amz-Signature=s` },
      );
      global.fetch = jest.fn(async (url: string) => {
        fetched.push(url);
        const body = bodies[new URL(url).pathname.slice(1)];
        return {
          status: body ? 200 : 403,
          arrayBuffer: () => Promise.resolve(new Uint8Array(body ?? []).buffer),
        };
      }) as any;
    });

    it("puts each personal attachment body, still encrypted, in the encrypted zip", async () => {
      await enterPassword(password);
      await component["downloadEncrypted"]();

      expect(api.send.mock.calls.map((c) => c[1])).toEqual([
        "/tenancy/export",
        "/tenancy/export/attachments/11111111-1111-4111-8111-111111111111/att1",
        "/tenancy/export/attachments/11111111-1111-4111-8111-111111111111/att2",
      ]);
      expect(fetched).toHaveLength(2);
      const saved = downloads.download.mock.calls[0][0];
      expect(saved.fileName).toMatch(/^kyvault_restricted_export_\d{4}-\d{2}-\d{2}\.zip$/);
      const zip = await JSZip.loadAsync(saved.blobData as Blob);
      expect(JSON.parse(await zip.file("data.json")!.async("string"))).toEqual(withFiles);
      for (const [id, bytes] of Object.entries(bodies)) {
        const file = zip.file(`attachments/11111111-1111-4111-8111-111111111111/${id}`);
        expect(Array.from(await file!.async("uint8array"))).toEqual(bytes);
      }
      expect(Object.keys(zip.files).sort()).toEqual([
        "attachments/",
        "attachments/11111111-1111-4111-8111-111111111111/",
        "attachments/11111111-1111-4111-8111-111111111111/att1",
        "attachments/11111111-1111-4111-8111-111111111111/att2",
        "data.json",
      ]);
      expect(component["message"]()).toBe("Encrypted export downloaded, with its attachments.");
    });

    it("still downloads, and says how many attachments are missing", async () => {
      delete bodies.att2;
      try {
        await enterPassword(password);
        await component["downloadEncrypted"]();
      } finally {
        bodies.att2 = [4, 5];
      }

      const zip = await JSZip.loadAsync(downloads.download.mock.calls[0][0].blobData as Blob);
      expect(zip.file("data.json")).not.toBeNull();
      expect(zip.file(/att2/)).toEqual([]);
      expect(await zip.file("INCOMPLETE.txt")!.async("string")).toContain("/att2");
      expect(downloads.download.mock.calls[0][0].fileName).toMatch(/_incomplete\.zip$/);
      expect(component["message"]()).toContain("1 attachment(s) could not be downloaded");
      expect(component["busy"]()).toBe(false);
    });
  });

  describe("with readable attachments", () => {
    const withFiles = JSON.parse(JSON.stringify(data));
    const text = (value: string) => new Uint8Array(Buffer.from(value));
    const id = (n: number) => `file${n}`;
    let stored: Record<string, Uint8Array>;
    let onFetch: (id: string) => Promise<void> | void;

    beforeAll(() => {
      stored = addFiles(
        withFiles,
        0,
        unlockRestrictedExport(withFiles, password),
        [0, 1, 2, 3, 4, 5].map((n) => ({ id: id(n), name: `f${n}.txt`, body: text(`body ${n}`) })),
      );
    });

    beforeEach(() => {
      onFetch = () => {};
      dialogs.openSimpleDialog.mockResolvedValue(true);
      api.send.mockImplementation(async (_method, path: string) =>
        path === "/tenancy/export"
          ? JSON.parse(JSON.stringify(withFiles))
          : { url: `https://bucket.test/${path.split("/").pop()}` },
      );
      global.fetch = jest.fn(async (url: string) => {
        const name = new URL(url).pathname.slice(1);
        await onFetch(name);
        const body = stored[name];
        return { status: 200, arrayBuffer: () => Promise.resolve(Uint8Array.from(body).buffer) };
      }) as any;
    });

    const savedZip = () => JSZip.loadAsync(downloads.download.mock.calls[0][0].blobData as Blob);

    it("puts the stock JSON and every decrypted file in one zip", async () => {
      await enterPassword(password);
      await component["downloadDecrypted"]();

      expect(downloads.download.mock.calls[0][0].fileName).toMatch(/\.zip$/);
      const zip = await savedZip();
      expect(JSON.parse(await zip.file("data.json")!.async("string")).encrypted).toBe(false);
      for (const n of [0, 1, 2, 3, 4, 5]) {
        expect(await zip.file(`attachments/Bank/f${n}.txt`)!.async("string")).toBe(`body ${n}`);
      }
      expect(zip.file("INCOMPLETE.txt")).toBeNull();
      expect(downloads.download.mock.calls[0][0].fileName).not.toContain("incomplete");
      expect(component["message"]()).toContain("with 6 attachment(s)");
      expect(component["missing"]()).toEqual([]);
    });

    it("names a file that is damaged, and still saves the rest", async () => {
      const whole = stored[id(1)];
      stored[id(1)] = whole.map((b, i) => (i === whole.length - 1 ? b ^ 1 : b));
      try {
        await enterPassword(password);
        await component["downloadDecrypted"]();
      } finally {
        stored[id(1)] = whole;
      }
      fixture.detectChanges();

      const zip = await savedZip();
      expect(zip.file(/f1/)).toEqual([]);
      expect(await zip.file("INCOMPLETE.txt")!.async("string")).toContain("Bank: f1.txt");
      expect(downloads.download.mock.calls[0][0].fileName).toContain("incomplete");
      expect(component["missing"]()).toEqual(["Bank: f1.txt"]);
      expect(page().textContent).toContain("Bank: f1.txt");
      expect(component["message"]()).toContain("1 attachment(s) are not in the file");
    });

    it("finishes the downloads that have begun when the session ends, and asks for no more", async () => {
      onFetch = () => {
        tokens.tokenSecondsRemaining.mockResolvedValue(3);
      };
      await enterPassword(password);
      await component["downloadDecrypted"]();

      expect(api.send).toHaveBeenCalledTimes(1 + 4);
      expect((await savedZip()).file(/attachments\/Bank\/f/)).toHaveLength(4);
      expect(component["missing"]()).toEqual(["Bank: f4.txt", "Bank: f5.txt"]);
      expect(component["message"]()).toContain("Your sign-in ended before everything");
      expect(logout.logout).not.toHaveBeenCalled();
    });

    it.each([
      [401, "downloadDecrypted"],
      [403, "downloadEncrypted"],
    ] as const)("stops at a %i in the middle of %s and saves nothing", async (status, run) => {
      const aborted: boolean[] = [];
      api.send.mockReset();
      let links = 0;
      api.send.mockImplementation(async (_method, path: string) => {
        if (path === "/tenancy/export") {
          return JSON.parse(JSON.stringify(withFiles));
        }
        links++;
        if (links === 3) {
          throw new ErrorResponse({ message: "Access has ended." }, status);
        }
        return { url: `https://bucket.test/${path.split("/").pop()}` };
      });
      global.fetch = jest.fn(
        (_url: string, { signal }: RequestInit) =>
          new Promise((_resolve, reject) => {
            const end = () => {
              aborted.push(true);
              reject(new Error("aborted"));
            };
            return signal!.aborted ? end() : signal!.addEventListener("abort", end);
          }),
      ) as any;

      await enterPassword(password);
      const key = component["opened"]()!.userKey;
      await component[run]();
      fixture.detectChanges();

      expect(aborted).toHaveLength(3);
      expect(links).toBe(4);
      expect(downloads.download).not.toHaveBeenCalled();
      expect(key.every((byte) => byte === 0)).toBe(true);
      expect(page().querySelector("[role=alert]")!.textContent).toContain("access has ended");
      expect(component["message"]()).toBe("");
    });

    it("locks only after a running download, which it still delivers", async () => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
      try {
        await enterPassword(password);
        const key = component["opened"]()!.userKey;
        onFetch = () => {
          jest.advanceTimersByTime(60_000);
          expect(component["opened"]()).not.toBeNull();
        };
        await component["downloadEncrypted"]();

        expect(downloads.download).toHaveBeenCalledTimes(1);
        expect(component["opened"]()).toBeNull();
        expect(key.every((byte) => byte === 0)).toBe(true);
        expect(component["message"]()).toContain("Encrypted export downloaded");
        expect(component["error"]()).toContain("locked again");
      } finally {
        jest.useRealTimers();
      }
    });

    it("keeps no decrypted names on the page when it locks after a download", async () => {
      const whole = stored[id(1)];
      stored[id(1)] = whole.map((b, i) => (i === whole.length - 1 ? b ^ 1 : b));
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
      try {
        await enterPassword(password);
        onFetch = () => {
          jest.advanceTimersByTime(60_000);
        };
        await component["downloadDecrypted"]();
      } finally {
        stored[id(1)] = whole;
        jest.useRealTimers();
      }
      fixture.detectChanges();

      expect(downloads.download).toHaveBeenCalledTimes(1);
      expect(component["opened"]()).toBeNull();
      expect(component["message"]()).toContain("1 attachment(s) are not in the file");
      expect(page().textContent).not.toContain("f1.txt");
    });

    it.each(["downloadDecrypted", "downloadEncrypted"] as const)(
      "saves nothing once signed out while %s builds the zip",
      async (run) => {
        await enterPassword(password);
        const generate = jest
          .spyOn(JSZip.prototype, "generateAsync")
          .mockImplementation(async () => {
            await component["signOut"]();
            return new Blob([]);
          });
        try {
          await component[run]();
          expect(generate).toHaveBeenCalledTimes(1);
        } finally {
          generate.mockRestore();
        }

        expect(downloads.download).not.toHaveBeenCalled();
        expect(component["message"]()).toBe("");
      },
    );

    it("saves nothing once signed out during a download", async () => {
      onFetch = () => component["signOut"]();
      await enterPassword(password);
      await component["downloadDecrypted"]();

      expect(downloads.download).not.toHaveBeenCalled();
      expect(component["opened"]()).toBeNull();
    });
  });

  it("decrypts locally only after the plaintext warning is accepted", async () => {
    await enterPassword(password);

    dialogs.openSimpleDialog.mockResolvedValue(false);
    await component["downloadDecrypted"]();
    expect(downloads.download).not.toHaveBeenCalled();

    dialogs.openSimpleDialog.mockResolvedValue(true);
    await component["downloadDecrypted"]();
    expect(dialogs.openSimpleDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        content: { key: "exportUnencryptedWarningDesc" },
        type: "warning",
      }),
    );
    const doc = JSON.parse(await savedText(0));
    expect(doc.encrypted).toBe(false);
    expect(doc.items.map((i: { name: string }) => i.name)).toContain("Bank");
    expect(component["message"]()).toBe(
      "Unencrypted export downloaded. 1 item(s) could not be decrypted and 1 item(s) in the trash are not in the file; the encrypted export still holds them.",
    );
    // The SDK client never gets a token, and nothing goes back to the server.
    const tokenProvider = sdkClients.createSdkClient.mock.calls[0][0];
    await expect(tokenProvider.get_access_token()).resolves.toBeUndefined();
    expect(api.send).toHaveBeenCalledTimes(1);
  });

  it("wipes the unlocked key on sign out", async () => {
    await enterPassword(password);
    const key = component["opened"]()!.userKey;

    await component["signOut"]();

    expect(key.every((byte) => byte === 0)).toBe(true);
    expect(component["opened"]()).toBeNull();
    expect(logout.logout).toHaveBeenCalledWith(userId, "userInitiated");
  });

  it("locks the export again after the vault timeout", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
    try {
      await enterPassword(password);
      const key = component["opened"]()!.userKey;
      expect(timeouts.getVaultTimeoutByUserId$).toHaveBeenCalledWith(userId);

      jest.advanceTimersByTime(59_000);
      expect(component["opened"]()).not.toBeNull();
      jest.advanceTimersByTime(1_000);
      fixture.detectChanges();

      expect(key.every((byte) => byte === 0)).toBe(true);
      expect(component["opened"]()).toBeNull();
      dialogs.openSimpleDialog.mockResolvedValue(true);
      await component["downloadDecrypted"]();
      await component["downloadEncrypted"]();
      expect(downloads.download).not.toHaveBeenCalled();
      expect(page().querySelector("input[type=password]")).not.toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("uses 15 minutes when the vault timeout is not a number", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
    try {
      timeouts.getVaultTimeoutByUserId$.mockReturnValue(of("never" as const));
      await enterPassword(password);
      jest.advanceTimersByTime(15 * 60_000 - 1);
      expect(component["opened"]()).not.toBeNull();
      jest.advanceTimersByTime(1);
      expect(component["opened"]()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("recovers when the SDK client cannot start", async () => {
    await enterPassword(password);
    dialogs.openSimpleDialog.mockResolvedValue(true);
    sdkClients.createSdkClient.mockRejectedValue(new Error("no sdk"));

    await component["downloadDecrypted"]();

    expect(component["busy"]()).toBe(false);
    expect(component["error"]()).toContain("could not be decrypted");
    expect(downloads.download).not.toHaveBeenCalled();
  });
});
