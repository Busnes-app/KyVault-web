import * as JSZip from "jszip";

import {
  IncompleteAccountKeysError,
  requireHostedAccountKeys,
  requireV2UserKey,
} from "@bitwarden/common/key-management/account-cryptography/hosted-account-keys";
import { PrivateKeysResponseModel } from "@bitwarden/common/key-management/keys/response/private-keys.response";
import { CipherWithIdExport, FolderWithIdExport } from "@bitwarden/common/models/export";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";
import { CipherData } from "@bitwarden/common/vault/models/data/cipher.data";
import { Cipher } from "@bitwarden/common/vault/models/domain/cipher";
import { CipherResponse } from "@bitwarden/common/vault/models/response/cipher.response";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FolderView } from "@bitwarden/common/vault/models/view/folder.view";
import {
  Cipher as SdkCipher,
  EncString as SdkEncString,
  Folder as SdkFolder,
  Kdf,
  PasswordManagerClient,
  PureCrypto,
  UserId as SdkUserId,
  WrappedAccountCryptographicState,
} from "@bitwarden/sdk-internal";

import { orStopped } from "./restricted-export.download";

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
  /** Every account key. Older servers leave it out: then the account has V1 keys. */
  accountKeys?: unknown;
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

/** An attachment as the server lists it; `size` is that of the encrypted body. */
export type StoredFile = { cipherId: string; id: string; size: number };

/** The attachments of the export's personal items. */
export function exportAttachments(data: RestrictedExport): StoredFile[] {
  const safe = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9-]+$/.test(id);
  const out: StoredFile[] = [];
  for (const raw of data.ciphers as {
    id?: unknown;
    organizationId?: unknown;
    attachments?: unknown;
  }[]) {
    if (raw.organizationId != null || !safe(raw.id) || !Array.isArray(raw.attachments)) {
      continue;
    }
    for (const a of raw.attachments as { id?: unknown; size?: unknown }[]) {
      if (safe(a.id)) {
        out.push({ cipherId: raw.id, id: a.id, size: Number(a.size) || 0 });
      }
    }
  }
  return out;
}

/** What an export file lacks, by name. */
export type Missing = {
  /** Did not open here. */
  unopened: string[];
  /** Attachments that could not be downloaded, so this visit saved them nowhere. */
  notDownloaded: string[];
};

/** Zip files are written without the extension for larger ones, which not every system opens. */
const MAX_ZIP_ENTRIES = 65_535;
/** 4 GiB, less room for the names. */
const MAX_ZIP_BYTES = 4_200_000_000;

export class ExportTooLargeError extends Error {}

/** Refuses what one zip file can't hold, best before it is downloaded. */
export function assertFitsZip(entries: number, bytes: number): void {
  if (entries >= MAX_ZIP_ENTRIES || bytes >= MAX_ZIP_BYTES) {
    throw new ExportTooLargeError();
  }
}

/**
 * An export as a zip: `data.json` and the files under their paths. One that lacks something says so
 * itself, also long after the page is closed. Stops when `signal` ends, and then keeps nothing.
 */
export async function exportZip(
  json: string,
  files: Map<string, Uint8Array>,
  { unopened, notDownloaded }: Missing,
  signal: AbortSignal,
): Promise<Blob> {
  const zip = new JSZip();
  zip.file("data.json", json);
  let bytes = new Blob([json]).size;
  for (const [path, body] of files) {
    zip.file(path, body);
    bytes += body.length;
  }
  if (unopened.length + notDownloaded.length > 0) {
    const part = (title: string, names: string[]) =>
      names.length === 0 ? [] : [title, ...names.map((name) => `- ${name}`), ""];
    zip.file(
      "INCOMPLETE.txt",
      [
        "This export is not complete.",
        "",
        ...part("These did not open:", unopened),
        ...part("These attachments could not be downloaded:", notDownloaded),
      ].join("\n"),
    );
  }
  assertFitsZip(Object.keys(zip.files).length, bytes);

  const parts: Uint8Array[] = [];
  const stream = zip.generateInternalStream({ type: "uint8array" });
  try {
    await orStopped(
      new Promise<void>((resolve, reject) =>
        stream
          .on("data", (part) => parts.push(part))
          .on("error", reject)
          .on("end", () => resolve())
          .resume(),
      ),
      signal,
    );
    return new Blob(parts as BlobPart[], { type: "application/zip" });
  } finally {
    stream.pause();
    parts.length = 0;
  }
}

/** One attachment of the readable export: where it goes in the zip, and how to decrypt its body. */
export type ReadableFile = StoredFile & {
  /** For people: "item name: file name". */
  label: string;
  /** `attachments/<item name>/<file name>`, as in the stock zip export. */
  path: string;
  decrypt: (body: Uint8Array) => Uint8Array;
};

const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}]|(?![\u200c\u200d])\p{Cf}/gu;

/** A decrypted name for a list: on one line, and without characters that hide or turn it. */
const plain = (name: string): string => name.replace(UNSAFE, "_");

/** A name as systems that ignore upper and lower case compare it. */
const folded = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * A decrypted name as one path segment that Windows, macOS, Linux and a zip can take, unique in
 * `taken`. The rule and its tests are KyDrive's `safeName` (kydrive-server `web/src/vault/export.ts`),
 * with 200 bytes at most: a forbidden or invisible character becomes "_", a trailing dot or space too,
 * a reserved name gets a "_", a long one is cut before its ending, and one that is taken gets a number.
 */
export function zipName(name: string, taken: Set<string>): string {
  const size = (t: string) => new TextEncoder().encode(t).length;
  const cut = (t: string) => {
    const dot = t.lastIndexOf(".");
    const end = dot > 0 && t.length - dot <= 16 ? t.slice(dot) : "";
    const base = [...t.slice(0, t.length - end.length)];
    while (size(base.join("") + end) > 200) {
      base.pop();
    }
    return { base: base.join(""), end };
  };
  // The two joiners stay: some scripts and emoji need them.
  let safe = plain(name.normalize("NFC")).replace(/[<>:"/\\|?*]/g, "_") || "_";
  // What a cut leaves can end in what may not end a name, and what is added can need another cut.
  for (let was = ""; safe !== was;) {
    was = safe;
    const { base, end } = cut(safe);
    safe = (base + end).replace(/[. ]+$/, (m) => "_".repeat(m.length));
    if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|desktop\.ini|thumbs\.db)(\.|$)/i.test(safe)) {
      safe = "_" + safe;
    }
    if (/\.(lnk|local|scf|url|crswap|crdownload)$/i.test(safe)) {
      safe += "_";
    }
  }
  const { base, end } = cut(safe);
  let out = base + end;
  for (let n = 2; taken.has(folded(out)); n++) {
    out = `${base} (${n})${end}`;
  }
  taken.add(folded(out));
  return out;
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

function accountState(data: RestrictedExport): WrappedAccountCryptographicState {
  return requireHostedAccountKeys(
    data.accountKeys == null
      ? { V1: { private_key: data.privateKey as SdkEncString } }
      : new PrivateKeysResponseModel(data.accountKeys).toWrappedAccountCryptographicState(),
  );
}

/** Opens the account keys in `client` with the user key. Throws unless all of them belong to it. */
function initializeClient(
  data: RestrictedExport,
  userKey: Uint8Array,
  client: PasswordManagerClient,
): Promise<void> {
  return client.crypto().initialize_user_crypto({
    userId: data.userId as unknown as SdkUserId,
    email: data.email,
    kdfParams: sdkKdf(data.kdf),
    accountCryptographicState: accountState(data),
    method: { decryptedKey: { decrypted_user_key: Utils.fromBufferToB64(userKey) } },
  });
}

/**
 * In the hosted build, throws unless the opened user key and the account keys are V2 keys and belong
 * together. `newClient` makes a throwaway SDK client for that.
 */
export async function requireExportKeys(
  data: RestrictedExport,
  userKey: Uint8Array,
  newClient: () => Promise<PasswordManagerClient>,
): Promise<void> {
  if (KY_BRAND.id !== "krotri") {
    return;
  }
  requireV2UserKey(userKey);
  const client = await newClient();
  try {
    await initializeClient(data, userKey, client);
  } catch {
    throw new IncompleteAccountKeysError(); // The SDK and the response model have their own errors.
  } finally {
    client.free();
  }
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

/** Whether an encrypted value opens with this item's own key, or the user key if it has none. */
function opensWith(itemKey: unknown, userKey: Uint8Array): (value: string) => boolean {
  return (value) => {
    let key = userKey;
    try {
      key =
        typeof itemKey === "string" ? PureCrypto.unwrap_symmetric_key(itemKey, userKey) : userKey;
      PureCrypto.symmetric_decrypt_string(value, key);
      return true;
    } catch {
      return false;
    } finally {
      if (key !== userKey) {
        key.fill(0);
      }
    }
  };
}

/**
 * Counts the encrypted values of an item that are not in its decrypted `view`: the SDK leaves out,
 * or blanks, a single value that does not open, and says nothing.
 */
function lostValues(
  source: unknown,
  view: unknown,
  opens: (value: string) => boolean,
  key = "",
): number {
  if (typeof source === "string") {
    if (source.startsWith("7.")) {
      // A V2 value, whatever follows: a damaged one is lost too. V2 values are padded, so only
      // opening one tells an empty text. An item always has a name.
      if (view == null || (view === "" && key === "name")) {
        return 1;
      }
      return (view !== "" && view !== source) || opens(source) ? 0 : 1;
    }
    // V1 values have parts between bars.
    const encrypted = /^\d\.[^|]+\|([^|]+)/.exec(source);
    if (encrypted == null || view === source) {
      return 0;
    }
    if (view !== "") {
      return view == null ? 1 : 0;
    }
    // An item always has a name. One block can be an empty text.
    return key !== "name" && encrypted[1].length <= 24 ? 0 : 1;
  }
  if (source == null || typeof source !== "object") {
    return 0;
  }
  const values = view as Record<string, unknown> | null | undefined;
  return Object.entries(source)
    .filter(([name]) => !["key", "attachments", "uriChecksum", "data"].includes(name))
    .reduce((sum, [name, value]) => sum + lostValues(value, values?.[name], opens, name), 0);
}

/**
 * Builds the stock unencrypted individual JSON export (as IndividualVaultExportService) from the
 * restricted export, with a throwaway SDK client that holds only this user key and has no token.
 * Nothing is stored or sent. Whatever does not decrypt is left out and named in `unopened`; nothing
 * of it ends the rest. The stock JSON format has no trash and an export-only session can't restore,
 * so items in the trash go into a folder of their own, `trash`.
 * `files` are the attachments of the items in the JSON; they decrypt while `client` lives.
 */
export async function decryptRestrictedExport(
  data: RestrictedExport,
  userKey: Uint8Array,
  client: PasswordManagerClient,
): Promise<{
  json: string;
  trash: { folder: string; items: number } | null;
  files: ReadableFile[];
  unopened: string[];
}> {
  await initializeClient(data, userKey, client);

  const doc = { encrypted: false, folders: [] as FolderWithIdExport[], items: [] as unknown[] };
  const files: ReadableFile[] = [];
  const unopened: string[] = [];

  let unnamed = 0;
  for (const raw of data.folders) {
    const view = new FolderView();
    view.id = raw.id;
    try {
      view.name = client
        .vault()
        .folders()
        .decrypt(raw as unknown as SdkFolder).name;
    } catch {
      view.name = "";
    }
    // The SDK blanks a name that does not open. The folder stays, so that its items stay together.
    if (!view.name) {
      view.name = `Unreadable folder ${++unnamed}`;
      unopened.push(`The name of a folder, which is now "${view.name}"`);
    }
    const folder = new FolderWithIdExport();
    folder.build(view);
    doc.folders.push(folder);
  }

  const personal = (
    data.ciphers as { id: string; organizationId?: unknown; deletedDate?: unknown }[]
  )
    // The server sends no organisation items; none may ever be exported here.
    .filter((raw) => raw.organizationId == null);
  const trashed = new Set(personal.filter((raw) => raw.deletedDate != null).map((raw) => raw.id));
  const trashFolder = new FolderView();
  trashFolder.id = Utils.newGuid();
  trashFolder.name = zipName("Trash", new Set(doc.folders.map((f) => folded(f.name))));
  let trashItems = 0;
  const sources = new Map<string, SdkCipher>();
  for (const raw of personal) {
    try {
      sources.set(raw.id, new Cipher(new CipherData(new CipherResponse(raw))).toSdkCipher());
    } catch {
      // Named below, with those that do not decrypt.
    }
  }
  const { successes } = await client
    .vault()
    .ciphers()
    .decrypt_list_full_with_failures([...sources.values()]);

  const itemNames = new Set<string>();
  const wanted = new Set(exportAttachments(data).map((f) => `${f.cipherId}/${f.id}`));
  const exported = new Set<string>();
  for (const sdkView of successes) {
    const id = sdkView.id as unknown as string;
    const source = sources.get(id);
    let view: CipherView | undefined;
    const item = new CipherWithIdExport();
    try {
      view = CipherView.fromSdkCipherView(sdkView);
      item.build(view!);
    } catch {
      continue;
    }
    if (view == null || source == null) {
      continue;
    }
    // As the stock export: `null`, not an empty list.
    item.collectionIds = null as unknown as string[];
    delete item.key;
    const inTrash = trashed.has(id);
    if (inTrash) {
      item.folderId = trashFolder.id;
      trashItems++;
    }
    doc.items.push(item);
    exported.add(id);

    const name = (plain(view.name) || `Item ${id}`) + (inTrash ? " (in the trash)" : "");
    const lost = lostValues(source, sdkView, opensWith(source.key, userKey));
    if (lost > 0) {
      unopened.push(`${name}: ${lost} field(s)`);
    }

    const attachments = view.attachments.filter((a) => wanted.has(`${id}/${a.id}`));
    if (attachments.length === 0) {
      continue;
    }
    const folder = zipName((inTrash ? "Trash - " : "") + (view.name || "Item"), itemNames);
    const fileNames = new Set<string>();
    for (const attachment of attachments) {
      if (attachment.hasDecryptionError || !attachment.fileName) {
        unopened.push(`${name}: a file whose name does not open`);
        continue;
      }
      files.push({
        cipherId: id,
        id: attachment.id!,
        size: Number(attachment.size) || 0,
        label: `${name}: ${plain(attachment.fileName)}`,
        path: `attachments/${folder}/${zipName(attachment.fileName, fileNames)}`,
        decrypt: (body) =>
          client
            .vault()
            .attachments()
            .decrypt_buffer(source, attachment.toSdkAttachmentView(), body),
      });
    }
  }
  for (const { id } of personal) {
    if (!exported.has(id)) {
      unopened.push(`The item with the ID ${id}`);
    }
  }
  if (trashItems > 0) {
    const folder = new FolderWithIdExport();
    folder.build(trashFolder);
    doc.folders.push(folder);
  }
  return {
    json: JSON.stringify(doc, null, "  "),
    trash: trashItems > 0 ? { folder: trashFolder.name, items: trashItems } : null,
    files,
    unopened,
  };
}
