import { type KeyringStore } from "@bitwarden/common/platform/theming/ky-ui/keyring";

import { keepFragment, onSsoConnectorLoad } from "./sso";

const PK = "pk-1";
const KH = "#kh=SEALED&kh_pk=xwing%3A1&kh_kv=1&kh_rv=9c1b6f8e-3333-4333-8333-000000000003";

function store() {
  const seeds = new Map<string, any>([
    [PK, { keyring_pk: PK, seed: new Uint8Array(32), expiresAt: Date.now() + 60_000 }],
  ]);
  return {
    seeds,
    store: {
      getSeed: async (pk: string) => seeds.get(pk),
      putSeed: async (row: any) => seeds.set(row.keyring_pk, row),
    } as unknown as KeyringStore,
  };
}

describe("sso-connector keyring fragment (test 4)", () => {
  beforeEach(() => {
    sessionStorage.clear();
    sessionStorage.setItem("ky-vault-keyring-pending", PK);
    jest.spyOn(window, "postMessage").mockImplementation(() => undefined);
    document.body.innerHTML = '<div id="content"></div>';
    // jsdom cannot follow the connector's final redirect to /#/sso.
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("strips #kh= from the URL and keeps it beside its seed, never in sessionStorage", async () => {
    history.replaceState(null, "", `/sso-connector.html?code=c1&state=s1${KH}`);
    const mem = store();
    await onSsoConnectorLoad(true, mem.store);

    expect(location.hash).toBe("");
    expect(mem.seeds.get(PK).fragment).toEqual({
      kh: "SEALED",
      kh_pk: "xwing:1",
      kh_kv: "1",
      kh_rv: "9c1b6f8e-3333-4333-8333-000000000003",
    });
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("SEALED");
  });

  it("drops a fragment that reaches the extension branch", async () => {
    history.replaceState(null, "", `/sso-connector.html?code=c1&state=s1:clientId=browser${KH}`);
    const mem = store();
    await onSsoConnectorLoad(true, mem.store);

    expect(location.hash).toBe("");
    expect(mem.seeds.get(PK).fragment).toBeUndefined();
  });

  it("keeps nothing without a live seed for this tab's sign-in", async () => {
    const mem = store();
    await expect(
      keepFragment({ kh: "x" }, mem.store, sessionStorage, Date.now() + 120_000),
    ).resolves.toBe(false);
    sessionStorage.clear();
    await expect(keepFragment({ kh: "x" }, mem.store, sessionStorage)).resolves.toBe(false);
    expect(mem.seeds.get(PK).fragment).toBeUndefined();
  });

  it("the Ky build leaves the URL alone", async () => {
    history.replaceState(null, "", `/sso-connector.html?code=c1&state=s1${KH}`);
    const mem = store();
    await onSsoConnectorLoad(false, mem.store);
    expect(mem.seeds.get(PK).fragment).toBeUndefined();
  });
});
