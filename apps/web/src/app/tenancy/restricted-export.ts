import * as JSZip from "jszip";

import { CipherWithIdExport, FolderWithIdExport } from "@bitwarden/common/models/export";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { CipherData } from "@bitwarden/common/vault/models/data/cipher.data";
import { Cipher } from "@bitwarden/common/vault/models/domain/cipher";
import { CipherResponse } from "@bitwarden/common/vault/models/response/cipher.response";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FolderView } from "@bitwarden/common/vault/models/view/folder.view";
import {
  EncString as SdkEncString,
  Folder as SdkFolder,
  Kdf,
  PasswordManagerClient,
  PureCrypto,
  UserId as SdkUserId,
} from "@bitwarden/sdk-internal";

/** `GET /api/tenancy/export` (KyVault-backend `src/api/core/tenancy.rs`). All ciphertext. */
export type RestrictedExport = {
  object: "kyvaultRestrictedExport";
  userId: string;
  email: string;
  /** Why the export is open: `suspended` or `deletion_scheduled`. Older servers leave it out. */
  organizationStatus?: string | null;
  kdf: { kdfType: number; iterations: number; memory: number | null; parallelism: number | null };
  key: string;
  privateKey: string;
  /** keyring/1 envelope of the user key, when the account has a keyring wrap (Krotri). */
  keyringUserKey?: string | null;
  keyringKeyVersion?: number | null;
  folders: { id: string; name: string; revisionDate: string }[];
  ciphers: unknown[];
};

export function parseRestrictedExport(value: unknown): RestrictedExport {
  const data = value as RestrictedExport | null;
  if (
    data?.object !== "kyvaultRestrictedExport" ||
    typeof data.userId !== "string" ||
    typeof data.email !== "string" ||
    typeof data.key !== "string" ||
    typeof data.privateKey !== "string" ||
    typeof data.kdf?.kdfType !== "number" ||
    typeof data.kdf.iterations !== "number" ||
    !Array.isArray(data.folders) ||
    !Array.isArray(data.ciphers)
  ) {
    throw new Error("Invalid export");
  }
  return data;
}

/** The attachments of the export's personal items, as `[cipherId, attachmentId]`. */
export function exportAttachments(data: RestrictedExport): [string, string][] {
  const safe = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9-]+$/.test(id);
  const out: [string, string][] = [];
  for (const raw of data.ciphers as {
    id?: unknown;
    organizationId?: unknown;
    attachments?: unknown;
  }[]) {
    if (raw.organizationId != null || !safe(raw.id) || !Array.isArray(raw.attachments)) {
      continue;
    }
    for (const a of raw.attachments as { id?: unknown }[]) {
      if (safe(a.id)) {
        out.push([raw.id, a.id]);
      }
    }
  }
  return out;
}

/** An incomplete file says so itself, also long after the page is closed. */
function listMissing(zip: JSZip, missing: string[]): void {
  if (missing.length > 0) {
    zip.file(
      "INCOMPLETE.txt",
      ["These attachments are not in this file:", ...missing, ""].join("\n"),
    );
  }
}

/**
 * The encrypted export as a zip: `data.json` is the server's response unchanged, and
 * `attachments/<cipherId>/<attachmentId>` each attachment body as stored, still encrypted.
 */
export function encryptedExportZip(
  data: RestrictedExport,
  bodies: Map<string, Uint8Array>,
  missing: string[] = [],
): Promise<Blob> {
  const zip = new JSZip();
  zip.file("data.json", JSON.stringify(data));
  for (const [path, body] of bodies) {
    zip.file(`attachments/${path}`, body);
  }
  listMissing(zip, missing);
  return zip.generateAsync({ type: "blob" });
}

/** One attachment of the readable export: where it goes in the zip, and how to decrypt its body. */
export type ReadableFile = {
  cipherId: string;
  id: string;
  /** For people: "item name: file name". */
  label: string;
  /** `attachments/<item name>/<file name>`, as in the stock zip export. */
  path: string;
  decrypt: (body: Uint8Array) => Uint8Array;
};

/** A decrypted name as one safe path segment on every system, unique (ignoring case) in `taken`. */
export function zipName(name: string, fallback: string, taken: Set<string>): string {
  const clean = name
    // eslint-disable-next-line no-control-regex -- control characters are what it removes
    .replace(/[\u0000-\u001f\u007f/\\><:"|?*]+/g, "_")
    .replace(/^\s+|[\s.]+$/g, "");
  const dot = clean.lastIndexOf(".");
  const hasSuffix = dot > 0 && clean.length - dot <= 16;
  const suffix = hasSuffix ? clean.slice(dot) : "";
  let stem = Array.from(hasSuffix ? clean.slice(0, dot) : clean)
    .slice(0, 100)
    .join("");
  if (stem === "") {
    stem = fallback;
  } else if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(stem)) {
    stem = `_${stem}`;
  }
  let out = stem + suffix;
  for (let n = 1; taken.has(out.toLowerCase()); n++) {
    out = `${stem}_${n}${suffix}`;
  }
  taken.add(out.toLowerCase());
  return out;
}

/** The readable export as a zip: the stock JSON as `data.json`, and the decrypted attachments. */
export function readableExportZip(
  json: string,
  files: Map<string, Uint8Array>,
  missing: string[] = [],
): Promise<Blob> {
  const zip = new JSZip();
  zip.file("data.json", json);
  for (const [path, body] of files) {
    zip.file(path, body);
  }
  listMissing(zip, missing);
  return zip.generateAsync({ type: "blob" });
}

function sdkKdf({ kdfType, iterations, memory, parallelism }: RestrictedExport["kdf"]): Kdf {
  if (kdfType === 0) {
    return { pBKDF2: { iterations } };
  }
  if (kdfType === 1 && memory != null && parallelism != null) {
    return { argon2id: { iterations, memory, parallelism } };
  }
  throw new Error("Unsupported KDF");
}

/** Unwraps the user key with the master password, in the browser. Throws on a wrong password. */
export function unlockRestrictedExport(data: RestrictedExport, masterPassword: string): Uint8Array {
  // Salt as MasterPasswordService.emailToSalt.
  const salt = data.email.toLowerCase().trim();
  return PureCrypto.decrypt_user_key_with_master_password(
    data.key,
    masterPassword,
    salt,
    sdkKdf(data.kdf),
  );
}

/**
 * Builds the stock unencrypted individual JSON export (as IndividualVaultExportService) from the
 * restricted export, with a throwaway SDK client that holds only this user key and has no token.
 * Nothing is stored or sent. Items that fail to decrypt, and items in the trash (the stock JSON
 * format has no trash), are left out and counted; the encrypted export holds both.
 * `files` are the attachments of the items in the JSON; they decrypt while `client` lives.
 * `unreadable` names those whose own name or key does not decrypt.
 */
export async function decryptRestrictedExport(
  data: RestrictedExport,
  userKey: Uint8Array,
  client: PasswordManagerClient,
): Promise<{
  json: string;
  failed: number;
  trashed: number;
  files: ReadableFile[];
  unreadable: string[];
}> {
  await client.crypto().initialize_user_crypto({
    userId: data.userId as unknown as SdkUserId,
    email: data.email,
    kdfParams: sdkKdf(data.kdf),
    accountCryptographicState: { V1: { private_key: data.privateKey as SdkEncString } },
    method: { decryptedKey: { decrypted_user_key: Utils.fromBufferToB64(userKey) } },
  });

  const personal = data.ciphers
    .map((raw) => new Cipher(new CipherData(new CipherResponse(raw))))
    .filter((c) => c.organizationId == null);
  const ciphers = personal.filter((c) => c.deletedDate == null);
  const result = await client
    .vault()
    .ciphers()
    .decrypt_list_full_with_failures(ciphers.map((c) => c.toSdkCipher()));

  const files: ReadableFile[] = [];
  const unreadable: string[] = [];
  const itemNames = new Set<string>();
  const wanted = new Set(exportAttachments(data).map((ids) => ids.join("/")));
  const byId = new Map(ciphers.map((c) => [c.id as string, c]));

  const doc = { encrypted: false, folders: [] as FolderWithIdExport[], items: [] as unknown[] };
  for (const raw of data.folders) {
    const view = new FolderView();
    view.id = raw.id;
    view.name =
      client
        .vault()
        .folders()
        .decrypt(raw as unknown as SdkFolder).name ?? "";
    const folder = new FolderWithIdExport();
    folder.build(view);
    doc.folders.push(folder);
  }
  for (const sdkView of result.successes) {
    const view = CipherView.fromSdkCipherView(sdkView);
    if (view == null) {
      continue;
    }
    const cipher = new CipherWithIdExport();
    cipher.build(view);
    // As the stock export: `null`, not an empty list.
    cipher.collectionIds = null as unknown as string[];
    delete cipher.key;
    doc.items.push(cipher);

    const source = byId.get(view.id);
    const attachments = view.attachments.filter((a) => wanted.has(`${view.id}/${a.id}`));
    if (source == null || attachments.length === 0) {
      continue;
    }
    const folder = zipName(view.name ?? "", "item", itemNames);
    const fileNames = new Set<string>();
    for (const attachment of attachments) {
      if (attachment.hasDecryptionError || !attachment.fileName) {
        unreadable.push(`${view.name}: (name not readable)`);
        continue;
      }
      files.push({
        cipherId: view.id,
        id: attachment.id!,
        label: `${view.name}: ${attachment.fileName}`,
        path: `attachments/${folder}/${zipName(attachment.fileName, "file", fileNames)}`,
        decrypt: (body) =>
          client
            .vault()
            .attachments()
            .decrypt_buffer(source.toSdkCipher(), attachment.toSdkAttachmentView(), body),
      });
    }
  }
  return {
    json: JSON.stringify(doc, null, "  "),
    failed: ciphers.length - doc.items.length,
    trashed: personal.length - ciphers.length,
    files,
    unreadable,
  };
}
