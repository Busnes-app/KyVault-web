import { createHash } from "crypto";

import {
  ManagedSettingsClient,
  PasswordManagerClient,
  PureCrypto,
  WrappedAccountCryptographicState,
} from "@bitwarden/sdk-internal";

import { RestrictedExport } from "./restricted-export";

export const email = "Member@Example.test";
export const password = "correct horse battery staple";
export const folderId = "22222222-2222-4222-8222-222222222222";

export type V2Account = {
  userKey: Uint8Array;
  userKeyId: string;
  state: WrappedAccountCryptographicState;
  accountKeys: Record<string, any>;
};

/** V2 account keys from the real SDK, with `accountKeys` as KyVault-backend stores and returns it. */
export function v2Account(): V2Account {
  const client = newSdkClient();
  try {
    const made = client.crypto().make_account_keys();
    return {
      userKey: Uint8Array.from(Buffer.from(made.userKey, "base64")),
      userKeyId: made.userKeyId,
      state: made.accountCryptographicState,
      accountKeys: JSON.parse(made.accountKeys),
    };
  } finally {
    client.free();
  }
}

/**
 * A restricted export as KyVault-backend serialises it, encrypted with the real SDK: of a V1
 * account, or of `account`.
 */
export function restrictedExportFixture(account?: V2Account): RestrictedExport {
  const kdf = { pBKDF2: { iterations: 600000 } };
  const userKey = account?.userKey ?? PureCrypto.make_user_key_aes256_cbc_hmac();
  const itemKey = PureCrypto.make_user_key_aes256_cbc_hmac();
  const enc = (value: string, key = userKey) => PureCrypto.symmetric_encrypt_string(value, key);
  const cipher = (id: string, extra: object): Record<string, unknown> => ({
    object: "cipherDetails",
    id,
    type: 1,
    creationDate: "2026-11-01T00:00:00.000000Z",
    revisionDate: "2026-11-02T00:00:00.000000Z",
    deletedDate: null,
    archivedDate: null,
    reprompt: 0,
    organizationId: null,
    folderId: null,
    key: null,
    attachments: null,
    organizationUseTotp: false,
    collectionIds: [],
    fields: null,
    passwordHistory: null,
    favorite: false,
    edit: true,
    viewPassword: true,
    permissions: { delete: true, restore: true },
    ...extra,
  });
  return {
    object: "kyvaultRestrictedExport",
    userId: "c7312a46-17c4-4a8c-965b-123456789abc",
    email,
    kdf: { kdfType: 0, iterations: 600000, memory: null, parallelism: null },
    key: PureCrypto.encrypt_user_key_with_master_password(
      userKey,
      password,
      email.toLowerCase(),
      kdf,
    ),
    privateKey:
      account?.accountKeys.publicKeyEncryptionKeyPair.wrappedPrivateKey ??
      PureCrypto.wrap_decapsulation_key(PureCrypto.rsa_generate_keypair(), userKey),
    ...(account ? { accountKeys: account.accountKeys } : {}),
    folders: [
      { id: folderId, name: enc("Work"), revisionDate: "2026-11-01T00:00:00.000000Z" },
    ] as RestrictedExport["folders"],
    ciphers: [
      cipher("11111111-1111-4111-8111-111111111111", {
        name: enc("Bank"),
        notes: enc("personal note"),
        folderId,
        login: { username: enc("alice"), password: enc("s3cret"), uris: null, totp: null },
      }),
      // A per-item key, as current clients write.
      cipher("33333333-3333-4333-8333-333333333333", {
        key: PureCrypto.wrap_symmetric_key(itemKey, userKey),
        name: enc("Mail", itemKey),
        login: { username: enc("bob", itemKey), password: enc("hunter2", itemKey) },
      }),
      // The server sends none, but an organisation item must never be exported here.
      cipher("44444444-4444-4444-8444-444444444444", {
        organizationId: "55555555-5555-4555-8555-555555555555",
        name: enc("Org item"),
        login: {},
      }),
      // An item key under another key: the item fails, is counted and is not exported.
      cipher("66666666-6666-4666-8666-666666666666", {
        key: PureCrypto.wrap_symmetric_key(itemKey, PureCrypto.make_user_key_aes256_cbc_hmac()),
        name: enc("Broken", itemKey),
        login: {},
      }),
      // In the trash: goes into a folder of its own in the stock JSON, which has no trash.
      cipher("88888888-8888-4888-8888-888888888888", {
        deletedDate: "2026-11-03T00:00:00.000000Z",
        name: enc("Trashed"),
        folderId,
        login: { username: enc("dave") },
      }),
      // A field under another key: the SDK blanks the field, as in the stock export.
      cipher("77777777-7777-4777-8777-777777777777", {
        name: enc("Blank", PureCrypto.make_user_key_aes256_cbc_hmac()),
        login: { username: enc("carol") },
      }),
    ],
  };
}

/** One item of each other type, with every field the clients write, as KyVault-backend serialises it. */
export function addOtherTypes(data: RestrictedExport, userKey: Uint8Array): void {
  const enc = (value: string) => PureCrypto.symmetric_encrypt_string(value, userKey);
  const all = (names: string[]) => Object.fromEntries(names.map((n) => [n, enc(`the ${n}`)]));
  const base = data.ciphers[0] as Record<string, unknown>;
  const add = (n: number, type: number, name: string, extra: object) =>
    data.ciphers.push({
      ...base,
      id: `99999999-9999-4999-8999-99999999999${n}`,
      type,
      folderId: null,
      login: null,
      notes: null,
      name: enc(name),
      ...extra,
    });
  const checksum = createHash("sha256").update("https://bank.test").digest("base64");
  add(1, 1, "Everything", {
    login: {
      username: enc("alice"),
      password: enc("s3cret"),
      totp: enc("JBSWY3DPEHPK3PXP"),
      passwordRevisionDate: "2026-11-01T00:00:00.000000Z",
      autofillOnPageLoad: null,
      uris: [{ uri: enc("https://bank.test"), match: null, uriChecksum: enc(checksum) }],
      fido2Credentials: [
        {
          ...all(["credentialId", "keyValue", "rpId", "rpName", "userHandle", "userName"]),
          userDisplayName: enc("the userDisplayName"),
          keyType: enc("public-key"),
          keyAlgorithm: enc("ECDSA"),
          keyCurve: enc("P-256"),
          counter: enc("0"),
          discoverable: enc("true"),
          creationDate: "2026-11-01T00:00:00.000Z",
        },
      ],
    },
    fields: [
      { type: 0, name: enc("shown"), value: enc("v0"), linkedId: null },
      { type: 1, name: enc("hidden"), value: enc("v1"), linkedId: null },
      { type: 2, name: enc("yes or no"), value: enc("true"), linkedId: null },
      { type: 3, name: enc("linked"), value: null, linkedId: 100 },
      { type: 0, name: enc("empty"), value: enc(""), linkedId: null },
    ],
    passwordHistory: [{ password: enc("older"), lastUsedDate: "2026-10-01T00:00:00.000000Z" }],
  });
  add(2, 2, "Note", { notes: enc("the text"), secureNote: { type: 0 } });
  add(3, 3, "Card", {
    card: all(["cardholderName", "brand", "number", "expMonth", "expYear", "code"]),
  });
  add(4, 4, "Me", {
    identity: all(
      "title firstName middleName lastName address1 address2 address3 city state postalCode country company email phone ssn username passportNumber licenseNumber".split(
        " ",
      ),
    ),
  });
  add(5, 5, "Server", {
    sshKey: {
      privateKey: enc("the privateKey"),
      publicKey: enc("the publicKey"),
      keyFingerprint: enc("the keyFingerprint"),
    },
  });
}

/** What `fetch` answers for a file: its body in pieces, as the page reads it. */
export const fileResponse = (body: Uint8Array | undefined, pieces = 2) => {
  const step = Math.max(1, Math.ceil((body?.length ?? 0) / pieces));
  let at = 0;
  return {
    status: body ? 200 : 403,
    body: {
      getReader: () => ({
        read: async () => {
          const value = body!.slice(at, at + step);
          at += step;
          return value.length > 0 ? { done: false, value } : { done: true, value: undefined };
        },
      }),
    },
  };
};

/** Item `index` of `data` gets these files, encrypted as the clients do; returns their bodies. */
export function addFiles(
  data: RestrictedExport,
  index: number,
  userKey: Uint8Array,
  files: { id: string; name: string; body: Uint8Array; legacy?: boolean }[],
): Record<string, Uint8Array> {
  const cipher = data.ciphers[index] as Record<string, unknown>;
  const itemKey = cipher.key
    ? PureCrypto.unwrap_symmetric_key(cipher.key as string, userKey)
    : userKey;
  const bodies: Record<string, Uint8Array> = {};
  cipher.attachments = files.map(({ id, name, body, legacy }) => {
    const fileKey = PureCrypto.make_user_key_aes256_cbc_hmac();
    bodies[id] = PureCrypto.symmetric_encrypt_filedata(body, legacy ? itemKey : fileKey);
    return {
      object: "attachment",
      id,
      url: null as string | null,
      size: String(bodies[id].length),
      sizeName: "1 KB",
      fileName: PureCrypto.symmetric_encrypt_string(name, itemKey),
      key: legacy ? null : PureCrypto.wrap_symmetric_key(fileKey, itemKey),
    };
  });
  return bodies;
}

export const newSdkClient = () =>
  new PasswordManagerClient(
    { get_access_token: () => Promise.resolve(undefined) },
    null,
    new ManagedSettingsClient(),
  );
