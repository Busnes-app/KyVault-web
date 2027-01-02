import * as JSZip from "jszip";

import { PureCrypto } from "@bitwarden/sdk-internal";

import {
  ExportTooLargeError,
  assertFitsZip,
  decryptRestrictedExport,
  exportZip,
  parseRestrictedExport,
  unlockRestrictedExport,
  zipName,
} from "./restricted-export";
import { StoppedError } from "./restricted-export.download";
import {
  addFiles,
  addOtherTypes,
  folderId,
  newSdkClient,
  password,
  restrictedExportFixture,
  v2Account,
} from "./restricted-export.spec-util";

const otherFolder = "22222222-2222-4222-8222-222222222223";

describe("restricted export crypto", () => {
  const data = restrictedExportFixture();

  it("validates the export shape", () => {
    expect(parseRestrictedExport(JSON.parse(JSON.stringify(data)))).toEqual(data);
    expect(() => parseRestrictedExport({ ...data, object: "sync" })).toThrow();
    expect(() => parseRestrictedExport({ ...data, privateKey: null })).toThrow();
    expect(() => parseRestrictedExport(null)).toThrow();
  });

  it("unlocks only with the master password", () => {
    expect(() => unlockRestrictedExport(data, "wrong password")).toThrow();
    expect(unlockRestrictedExport(data, password)).toHaveLength(64);
  });

  it("builds the stock unencrypted JSON export of personal items only", async () => {
    const userKey = unlockRestrictedExport(data, password);
    const client = newSdkClient();
    let result: Awaited<ReturnType<typeof decryptRestrictedExport>>;
    try {
      result = await decryptRestrictedExport(data, userKey, client);
    } finally {
      client.free();
    }

    expect(result.unopened).toEqual([
      "Item 77777777-7777-4777-8777-777777777777: 1 field(s)",
      "The item with the ID 66666666-6666-4666-8666-666666666666",
    ]);
    expect(result.trash).toEqual({ folder: "Trash", items: 1 });
    const doc = JSON.parse(result.json);
    expect(doc.encrypted).toBe(false);
    const trashId = doc.folders[1].id;
    expect(trashId).toMatch(/^[0-9a-f-]{36}$/);
    expect(doc.folders).toEqual([
      { id: folderId, name: "Work" },
      { id: trashId, name: "Trash" },
    ]);
    expect(
      doc.items.map((i: any) => [i.name, i.notes, i.login.username, i.login.password, i.folderId]),
    ).toEqual([
      ["Bank", "personal note", "alice", "s3cret", folderId],
      ["Mail", undefined, "bob", "hunter2", undefined],
      ["Trashed", undefined, "dave", undefined, trashId],
      ["", undefined, "carol", undefined, undefined],
    ]);
    expect(doc.items.map((i: any) => i.deletedDate != null)).toEqual([false, false, true, false]);
    expect(doc.items.every((i: any) => i.organizationId == null && !("key" in i))).toBe(true);
    expect(result.json).not.toMatch(/Org item|Broken/);
  });

  it("adds no folder without items in the trash, and keeps it apart from one of that name", async () => {
    const build = async (change: (data: any) => void) => {
      const data = restrictedExportFixture();
      const userKey = unlockRestrictedExport(data, password);
      data.folders[0].name = PureCrypto.symmetric_encrypt_string("trash", userKey);
      change(data);
      const client = newSdkClient();
      try {
        const { json, trash } = await decryptRestrictedExport(data, userKey, client);
        return { trash, folders: JSON.parse(json).folders.map((f: any) => f.name) };
      } finally {
        client.free();
      }
    };
    expect(await build((data) => data.ciphers.splice(4, 1))).toEqual({
      trash: null,
      folders: ["trash"],
    });
    expect(await build(() => {})).toEqual({
      trash: { folder: "Trash (2)", items: 1 },
      folders: ["trash", "Trash (2)"],
    });
    // One that does not open is named, as any other.
    expect(await build((data) => (data.ciphers[4].key = data.ciphers[3].key))).toEqual({
      trash: null,
      folders: ["trash"],
    });
  });
});

describe("files of the readable export", () => {
  it("decrypts the files of exported items only, under stock names, and marks the trash", async () => {
    const data = restrictedExportFixture();
    const userKey = unlockRestrictedExport(data, password);
    const body = (text: string) => new Uint8Array(Buffer.from(text));
    const stored = {
      ...addFiles(data, 0, userKey, [
        { id: "a1", name: "scan.pdf", body: body("one") },
        { id: "a2", name: "Scan.pdf", body: body("two") },
        { id: "a3", name: "../../etc/x", body: body("three"), legacy: true },
      ]),
      ...addFiles(data, 1, userKey, [{ id: "b1", name: "key.txt", body: body("four") }]),
      ...addFiles(data, 4, userKey, [{ id: "t1", name: "trash.txt", body: body("five") }]),
    };
    // An organisation item, and an item that does not decrypt.
    (data.ciphers[2] as any).attachments = [{ id: "o1", fileName: "2.x" }];
    // A name under another key.
    (data.ciphers[1] as any).attachments.push({
      ...(data.ciphers[0] as any).attachments[0],
      id: "b2",
    });

    const client = newSdkClient();
    try {
      const { files, unopened } = await decryptRestrictedExport(data, userKey, client);
      expect(files.map((f) => [f.id, f.path, f.label])).toEqual([
        ["a1", "attachments/Bank/scan.pdf", "Bank: scan.pdf"],
        ["a2", "attachments/Bank/Scan (2).pdf", "Bank: Scan.pdf"],
        ["a3", "attachments/Bank/.._.._etc_x", "Bank: ../../etc/x"],
        ["b1", "attachments/Mail/key.txt", "Mail: key.txt"],
        ["t1", "attachments/Trash - Trashed/trash.txt", "Trashed (in the trash): trash.txt"],
      ]);
      expect(unopened).toContain("Mail: a file whose name does not open");
      expect(files.map((f) => Buffer.from(f.decrypt(stored[f.id])).toString())).toEqual([
        "one",
        "two",
        "three",
        "four",
        "five",
      ]);
      const broken = Uint8Array.from(stored.a1);
      broken[broken.length - 1] ^= 1;
      expect(() => files[0].decrypt(broken)).toThrow();
    } finally {
      client.free();
    }
  });

  // KyDrive's rule and tests (kydrive-server `web/src/vault/export.test.ts`), with 200 bytes.
  it.each([
    ["plan.txt", "plan.txt"],
    ["a/b:c*?.txt", "a_b_c__.txt"],
    ["back\\slash", "back_slash"],
    ["tab\there", "tab_here"],
    ["ends with dot.", "ends with dot_"],
    ["ends with space ", "ends with space_"],
    ["..", "__"],
    ["", "_"],
    ["CON", "_CON"],
    ["nul.txt", "_nul.txt"],
    ["com1.tar.gz", "_com1.tar.gz"],
    ["console.txt", "console.txt"],
    ["page.url", "page.url_"],
    ["x.LNK", "x.LNK_"],
    ["e\u0301.txt", "\u00e9.txt"],
    ["日本語.pdf", "日本語.pdf"],
    ["invoice\u202efdp.exe", "invoice_fdp.exe"],
    ["a\u2066b\u2069c.txt", "a_b_c.txt"],
    ["\u200fx.txt", "_x.txt"],
    ["x.lnk\u200b", "x.lnk_"],
    ["x\u0085\u2028y", "x__y"],
    ["\u0645\u06cc\u200c\u062e.txt", "\u0645\u06cc\u200c\u062e.txt"],
    ["\ud83d\udc69\u200d\ud83d\udcbb.txt", "\ud83d\udc69\u200d\ud83d\udcbb.txt"],
    ["😀".repeat(100) + ".jpg", "😀".repeat(49) + ".jpg"],
    ["a".repeat(199) + "." + "b".repeat(30), "a".repeat(199) + "_"],
    ["a".repeat(199) + " " + "b".repeat(30), "a".repeat(199) + "_"],
    ["a".repeat(196) + ".lnk" + "b".repeat(30), "a".repeat(195) + ".lnk_"],
    ["a".repeat(260) + ".lnk", "a".repeat(195) + ".lnk_"],
  ])("makes %j the path segment %j", (name, want) => {
    expect(zipName(name, new Set())).toBe(want);
  });

  it("numbers names that differ only in case, or in how an accent is written", () => {
    const taken = new Set<string>();
    expect(
      ["Photo.JPG", "photo.jpg", "PHOTO.jpg", "\u00e9", "e\u0301"].map((n) => zipName(n, taken)),
    ).toEqual(["Photo.JPG", "photo (2).jpg", "PHOTO (3).jpg", "\u00e9", "\u00e9 (2)"]);
  });

  it("exports every type of item whole, and calls nothing missing", async () => {
    const data = restrictedExportFixture();
    const userKey = unlockRestrictedExport(data, password);
    data.ciphers = data.ciphers.slice(0, 1);
    addOtherTypes(data, userKey);
    const client = newSdkClient();
    try {
      const { json, unopened } = await decryptRestrictedExport(data, userKey, client);
      expect(unopened).toEqual([]);
      const [, login, note, card, identity, ssh] = JSON.parse(json).items;
      expect(login.login).toMatchObject({
        username: "alice",
        password: "s3cret",
        totp: "JBSWY3DPEHPK3PXP",
        uris: [{ uri: "https://bank.test" }],
        fido2Credentials: [
          {
            credentialId: "the credentialId",
            keyValue: "the keyValue",
            rpId: "the rpId",
            userHandle: "the userHandle",
            userDisplayName: "the userDisplayName",
            discoverable: "true",
          },
        ],
      });
      expect(login.fields.map((f: any) => [f.type, f.name, f.value ?? null])).toEqual([
        [0, "shown", "v0"],
        [1, "hidden", "v1"],
        [2, "yes or no", "true"],
        [3, "linked", null],
        [0, "empty", ""],
      ]);
      expect(login.passwordHistory[0].password).toBe("older");
      expect([note.type, note.notes]).toEqual([2, "the text"]);
      for (const [item, count] of [
        [card.card, 6],
        [identity.identity, 18],
      ] as const) {
        expect(Object.keys(item)).toHaveLength(count);
        expect(Object.entries(item).every(([key, value]) => value === `the ${key}`)).toBe(true);
      }
      expect(ssh.sshKey).toEqual({
        privateKey: "the privateKey",
        publicKey: "the publicKey",
        keyFingerprint: "the keyFingerprint",
      });
    } finally {
      client.free();
    }
  });

  it("keeps the rest when a folder, an item or a field does not open, and names each", async () => {
    const data = restrictedExportFixture();
    const userKey = unlockRestrictedExport(data, password);
    const other = (value: string) =>
      PureCrypto.symmetric_encrypt_string(value, PureCrypto.make_user_key_aes256_cbc_hmac());
    data.folders.unshift({ ...data.folders[0], id: otherFolder, name: other("x") });
    data.ciphers = data.ciphers.slice(0, 1);
    addOtherTypes(data, userKey);
    (data.ciphers[0] as any).folderId = otherFolder;
    (data.ciphers[1] as any).fields[1].value = other("lost");
    (data.ciphers[3] as any).card.code = other("lost");
    (data.ciphers[2] as any).key = "not a key";
    const client = newSdkClient();
    try {
      const { json, unopened } = await decryptRestrictedExport(data, userKey, client);
      expect(unopened).toEqual([
        'The name of a folder, which is now "Unreadable folder 1"',
        "Everything: 1 field(s)",
        "Card: 1 field(s)",
        "The item with the ID 99999999-9999-4999-8999-999999999992",
      ]);
      const doc = JSON.parse(json);
      expect(doc.folders.map((f: any) => f.name)).toEqual(["Unreadable folder 1", "Work"]);
      expect(doc.items.map((i: any) => i.name)).toEqual([
        "Bank",
        "Everything",
        "Card",
        "Me",
        "Server",
      ]);
      expect(doc.items[0].folderId).toBe(otherFolder);
    } finally {
      client.free();
    }
  });
});

describe("restricted export of an account with V2 keys", () => {
  it("opens every kind of item, and names what does not open", async () => {
    const data = restrictedExportFixture(v2Account());
    const userKey = unlockRestrictedExport(data, password);
    expect(userKey).toHaveLength(69);
    data.ciphers = data.ciphers.slice(0, 1);
    addOtherTypes(data, userKey);
    const client = newSdkClient();
    const again = newSdkClient();
    try {
      const whole = await decryptRestrictedExport(data, userKey, client);
      expect(whole.unopened).toEqual([]);
      const names = ["Bank", "Everything", "Note", "Card", "Me", "Server"];
      expect(JSON.parse(whole.json).items.map((i: any) => i.name)).toEqual(names);

      const otherKey = v2Account().userKey;
      const other = PureCrypto.symmetric_encrypt_string("lost", otherKey);
      (data.ciphers[1] as any).fields[1].value = other;
      (data.ciphers[3] as any).card.code = other;
      // An empty text is not a lost one, although both have the same length.
      (data.ciphers[0] as any).notes = PureCrypto.symmetric_encrypt_string("", userKey);
      const part = await decryptRestrictedExport(data, userKey, again);
      expect(part.unopened).toEqual(["Everything: 1 field(s)", "Card: 1 field(s)"]);
    } finally {
      client.free();
      again.free();
    }
  });

  it.each<[string, (value: string) => string]>([
    ["one character changed", (v) => v.slice(0, 60) + (v[60] === "A" ? "B" : "A") + v.slice(61)],
    ["its end cut off", (v) => v.slice(0, -7)],
    ["other characters in it", (v) => `${v.slice(0, 40)}!|*${v.slice(43)}`],
    ["a space after it", (v) => `${v} `],
    ["nothing after its type", () => "7."],
  ])("counts a damaged value as lost: %s", async (_, damage) => {
    const data = restrictedExportFixture(v2Account());
    const userKey = unlockRestrictedExport(data, password);
    data.ciphers = data.ciphers.slice(0, 1);
    addOtherTypes(data, userKey);
    const items = data.ciphers as any[];
    items[0].notes = damage(items[0].notes);
    items[1].login.username = damage(items[1].login.username);
    items[1].login.fido2Credentials[0].keyValue = damage(
      items[1].login.fido2Credentials[0].keyValue,
    );
    items[2].name = damage(items[2].name);
    const client = newSdkClient();
    try {
      const { unopened } = await decryptRestrictedExport(data, userKey, client);
      expect(unopened).toEqual([
        "Bank: 1 field(s)",
        // The user name, and the whole passkey: the SDK leaves it out for one damaged value.
        "Everything: 13 field(s)",
        `Item ${items[2].id}: 1 field(s)`,
      ]);
    } finally {
      client.free();
    }
  });

  it("does not open with a part of the keys missing", async () => {
    const data = restrictedExportFixture(v2Account());
    const userKey = unlockRestrictedExport(data, password);
    (data.accountKeys as any).securityState = null;
    const client = newSdkClient();
    try {
      await expect(decryptRestrictedExport(data, userKey, client)).rejects.toThrow();
    } finally {
      client.free();
    }
  });
});

describe("exportZip", () => {
  const none = { unopened: [] as string[], notDownloaded: [] as string[] };

  it("says what is missing", async () => {
    const missing = { unopened: ["Bank: 1 field(s)"], notDownloaded: ["Bank: a.txt"] };
    const blob = await exportZip("{}", new Map(), missing, new AbortController().signal);
    const text = await (await JSZip.loadAsync(blob)).file("INCOMPLETE.txt")!.async("string");
    expect(text).toMatch(
      /These did not open:\n- Bank: 1 field\(s\)\n\nThese attachments could not be downloaded:\n- Bank: a\.txt/,
    );
  });

  it("refuses what one zip file cannot hold", async () => {
    expect(() => assertFitsZip(65_535, 0)).toThrow(ExportTooLargeError);
    expect(() => assertFitsZip(1, 2 ** 32)).toThrow(ExportTooLargeError);
    expect(() => assertFitsZip(60_000, 4_000_000_000)).not.toThrow();
  });

  it("stops while it is being built", async () => {
    const work = new AbortController();
    const built = exportZip("{}", new Map([["a", new Uint8Array(1e6)]]), none, work.signal);
    work.abort();
    await expect(built).rejects.toThrow(StoppedError);
  });
});

describe("a real KyVault-backend export", () => {
  // `GET /api/tenancy/export` captured from KyVault-backend db07959f's TestLiveHostedJourney
  // (throwaway e2e user and keys; its Go client wrote the item with its own crypto).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const data = parseRestrictedExport(require("./restricted-export.backend-fixture.json"));

  it("unlocks with the member's master password and decrypts their item", async () => {
    expect(() => unlockRestrictedExport(data, "wrong")).toThrow();
    const client = newSdkClient();
    try {
      const { json, unopened } = await decryptRestrictedExport(
        data,
        unlockRestrictedExport(data, "alice master password"),
        client,
      );
      expect(unopened).toEqual([]);
      expect(JSON.parse(json).items.map((i: { name: string }) => i.name)).toEqual([
        "alice@e2e.test secret",
      ]);
    } finally {
      client.free();
    }
  });
});
