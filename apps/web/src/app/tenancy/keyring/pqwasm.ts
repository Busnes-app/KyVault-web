// The shared X-Wing helper (ky-primitives cmd/pqwasm, apps/web/scripts/build-pqwasm.sh), loaded
// only by the Krotri build: webpack.base.js maps `ky-pqwasm-exec` to Go's wasm_exec.js there and
// pins pq.wasm's SHA-384 in KY_PQWASM_SRI (an empty module and no pin elsewhere).
import "ky-pqwasm-exec";

import type { XWingAdapter } from "@bitwarden/common/platform/theming/ky-ui/keyring";

type PQ = {
  xwingGenerate(): { seed: Uint8Array; publicKey: Uint8Array; error?: string };
  xwingOpen(
    seed: Uint8Array,
    info: Uint8Array,
    aad: Uint8Array,
    packet: Uint8Array,
  ): Uint8Array & {
    error?: string;
  };
};
type GoRuntime = { importObject: WebAssembly.Imports; run(i: WebAssembly.Instance): Promise<void> };

let loading: Promise<PQ> | undefined;

async function load(): Promise<PQ> {
  const pin = process.env.KY_PQWASM_SRI;
  if (!pin) {
    throw new Error("This build has no keyring module");
  }
  const res = await fetch("pq/pq.wasm", { cache: "no-store" });
  const bytes = await res.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-384", bytes));
  // Integrity-Policy covers scripts, not fetch(): check the module against the built pin.
  if (!res.ok || `sha384-${btoa(String.fromCharCode(...digest))}` !== pin) {
    throw new Error("The keyring module failed its integrity check");
  }
  const go = new (globalThis as unknown as { Go: new () => GoRuntime }).Go();
  const { instance } = await WebAssembly.instantiate(bytes, go.importObject);
  void go.run(instance);
  const pq = (globalThis as { pqwasm?: PQ }).pqwasm;
  if (!pq) {
    throw new Error("The keyring module did not start");
  }
  return pq;
}

const pq = () => (loading ??= load().catch((e) => ((loading = undefined), Promise.reject(e))));

export const pqAdapter: XWingAdapter = {
  async generate() {
    const k = (await pq()).xwingGenerate();
    if (k.error) {
      throw new Error("X-Wing key generation failed");
    }
    return k;
  },
  async open(seed, info, aad, packet) {
    // Fresh copies: the Go bridge accepts only this realm's Uint8Array.
    const out = (await pq()).xwingOpen(
      new Uint8Array(seed),
      new Uint8Array(info),
      new Uint8Array(aad),
      new Uint8Array(packet),
    );
    if (out.error) {
      throw new Error("open failed");
    }
    return out;
  },
};
