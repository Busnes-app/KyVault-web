// FIXME: Update this file to be type safe and remove this and next line
// @ts-strict-ignore
import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";
import {
  captureFragment,
  openKeyringStore,
  type KeyringStore,
} from "@bitwarden/common/platform/theming/ky-ui/keyring";

import { getQsParam } from "./common";

window.addEventListener("load", () => void onSsoConnectorLoad());

export async function onSsoConnectorLoad(
  krotri = KY_BRAND.id === "krotri",
  store?: KeyringStore,
): Promise<void> {
  const code = getQsParam("code");
  const state = getQsParam("state");
  const lastpass = getQsParam("lp");
  // Krotri: take `#kh=` off the URL before anything else (the redirect below would drop it).
  const fragment = krotri ? captureFragment() : null;

  if (lastpass === "1") {
    initiateBrowserSso(code, state, true);
  } else if (state != null && state.includes(":clientId=browser")) {
    // The extension never starts a keyring sign-in: a fragment here is dropped.
    initiateBrowserSso(code, state, false);
  } else {
    if (fragment) {
      await keepFragment(fragment, store);
    }
    initiateWebAppSso(code, state);
  }
}

/**
 * Stores the handoff beside its live seed in IndexedDB (never sessionStorage); it is useless
 * without the seed and goes with it (consumed, or the seed's 10-minute TTL).
 */
export async function keepFragment(
  fragment: object,
  store: KeyringStore = openKeyringStore("vault"),
  storage: Pick<Storage, "getItem"> = sessionStorage,
  now = Date.now(),
): Promise<boolean> {
  const keyringPk = storage.getItem("ky-vault-keyring-pending");
  try {
    const row = keyringPk === null ? undefined : await store.getSeed(keyringPk);
    if (!row || row.expiresAt <= now) {
      return false;
    }
    await store.putSeed({ ...row, fragment } as typeof row);
    return true;
  } catch {
    return false; // The landing reports continued_without_key.
  }
}

export function initiateWebAppSso(code: string, state: string) {
  const baseUrl = window.location.href.replace(/\/sso-connector.html.*$/, "");
  // If we've initiated SSO from somewhere other than the SSO component on the web app, the SSO component will add
  // a _returnUri to the state variable. Here we're extracting that URI and sending the user there instead of to the SSO component.
  const returnUri = extractFromRegex(state, "(?<=_returnUri=')(.*)(?=')");
  if (returnUri) {
    window.location.href = baseUrl + `/#${returnUri}`;
  } else {
    window.location.href = baseUrl + "/#/sso?code=" + code + "&state=" + state;
  }
}

export function initiateBrowserSso(code: string, state: string, lastpass: boolean) {
  window.postMessage({ command: "authResult", code, state, lastpass }, window.location.origin);
  const handOffMessage = ("; " + document.cookie)
    .split("; ssoHandOffMessage=")
    .pop()
    .split(";")
    .shift();
  document.cookie = "ssoHandOffMessage=;SameSite=strict;max-age=0";
  const content = document.getElementById("content");
  content.innerHTML = "";
  const p = document.createElement("p");
  p.innerText = handOffMessage;
  content.appendChild(p);
}

function extractFromRegex(s: string, regexString: string) {
  const regex = new RegExp(regexString);
  const results = regex.exec(s);

  if (!results) {
    return null;
  }

  return results[0];
}
