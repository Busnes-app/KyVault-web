import {
  decryptRestrictedExport,
  parseRestrictedExport,
  unlockRestrictedExport,
  zipName,
} from "./restricted-export";
import {
  addFiles,
  folderId,
  newSdkClient,
  password,
  restrictedExportFixture,
} from "./restricted-export.spec-util";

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
    let result: { json: string; failed: number; trashed: number };
    try {
      result = await decryptRestrictedExport(data, userKey, client);
    } finally {
      client.free();
    }

    expect(result.failed).toBe(1);
    expect(result.trashed).toBe(1);
    const doc = JSON.parse(result.json);
    expect(doc.encrypted).toBe(false);
    expect(doc.folders).toEqual([{ id: folderId, name: "Work" }]);
    expect(
      doc.items.map((i: any) => [i.name, i.notes, i.login.username, i.login.password, i.folderId]),
    ).toEqual([
      ["Bank", "personal note", "alice", "s3cret", folderId],
      ["Mail", undefined, "bob", "hunter2", undefined],
      ["", undefined, "carol", undefined, undefined],
    ]);
    expect(doc.items.every((i: any) => i.organizationId == null && !("key" in i))).toBe(true);
    expect(result.json).not.toMatch(/Org item|Broken|Trashed|dave/);
  });
});

describe("files of the readable export", () => {
  it("decrypts the files of exported items only, under stock names", async () => {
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
      ...addFiles(data, 4, userKey, [{ id: "t1", name: "trash.txt", body: body("no") }]),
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
      const { files, unreadable } = await decryptRestrictedExport(data, userKey, client);
      expect(files.map((f) => [f.id, f.path, f.label])).toEqual([
        ["a1", "attachments/Bank/scan.pdf", "Bank: scan.pdf"],
        ["a2", "attachments/Bank/Scan_1.pdf", "Bank: Scan.pdf"],
        ["a3", "attachments/Bank/.._.._etc_x", "Bank: ../../etc/x"],
        ["b1", "attachments/Mail/key.txt", "Mail: key.txt"],
      ]);
      expect(unreadable).toHaveLength(1);
      expect(unreadable[0]).toContain("Mail");
      expect(files.map((f) => Buffer.from(f.decrypt(stored[f.id])).toString())).toEqual([
        "one",
        "two",
        "three",
        "four",
      ]);
      const broken = Uint8Array.from(stored.a1);
      broken[broken.length - 1] ^= 1;
      expect(() => files[0].decrypt(broken)).toThrow();
    } finally {
      client.free();
    }
  });

  it("makes every name one safe, unique path segment", () => {
    const taken = new Set<string>();
    expect(
      [
        "..",
        "",
        "a/b\\c.txt",
        "A_b_c.txt",
        "CON",
        "nul.txt",
        "x. ",
        "\u0000\n.env",
        "x".repeat(300),
      ].map((n) => zipName(n, "file", taken)),
    ).toEqual([
      "file",
      "file_1",
      "a_b_c.txt",
      "A_b_c_1.txt",
      "_CON",
      "_nul.txt",
      "x",
      "_.env",
      "x".repeat(100),
    ]);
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
      const { json, failed } = await decryptRestrictedExport(
        data,
        unlockRestrictedExport(data, "alice master password"),
        client,
      );
      expect(failed).toBe(0);
      expect(JSON.parse(json).items.map((i: { name: string }) => i.name)).toEqual([
        "alice@e2e.test secret",
      ]);
    } finally {
      client.free();
    }
  });
});
