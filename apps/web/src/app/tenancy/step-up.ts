import { FetchMiddleware } from "@bitwarden/common/platform/misc/fetch-middleware";
import { DialogService } from "@bitwarden/components";

/**
 * Hosted KyVault (KyVault-backend `src/api/core/step_up.rs`) refuses a permanent delete, an
 * attachment delete or a purge with `400 { kyStepUp: { challenge } }` until the user signs in
 * again at KyIdentity with a second factor. The grant is bound to that one request and spent once,
 * so the request is replayed unchanged with the challenge in this header.
 */
export const STEP_UP_HEADER = "X-Ky-Step-Up";

/** Asks the user to confirm; `start` returns the KyIdentity URL. Resolves true once confirmed. */
export type ConfirmStepUp = (start: () => Promise<string>) => Promise<boolean>;

async function challengeOf(response: Response): Promise<string | null> {
  if (response.status !== 400 || !response.headers.get("Content-Type")?.includes("json")) {
    return null;
  }
  const body = await response
    .clone()
    .json()
    .catch((): null => null);
  const challenge = body?.kyStepUp?.challenge;
  return typeof challenge === "string" && challenge !== "" ? challenge : null;
}

export function stepUpFetchMiddleware(confirm: ConfirmStepUp): FetchMiddleware {
  return async (request, next) => {
    const replay = request.clone();
    const response = await next(request);
    const challenge = await challengeOf(response);
    if (challenge == null) {
      return response;
    }
    const url = new URL(request.url);
    const api = url.pathname.slice(0, url.pathname.indexOf("/api/") + "/api".length);
    const start = async () => {
      const started = await next(
        new Request(`${url.origin}${api}/accounts/step-up/start`, {
          method: "POST",
          headers: {
            Authorization: request.headers.get("Authorization") ?? "",
            "Content-Type": "application/json; charset=utf-8",
          },
          body: JSON.stringify({ challenge }),
        }),
      );
      const body = await started.json().catch((): null => null);
      if (!started.ok || typeof body?.authorizeUrl !== "string") {
        throw new Error(body?.message ?? "The confirmation could not be started.");
      }
      return body.authorizeUrl as string;
    };
    if (!(await confirm(start))) {
      return response;
    }
    const headers = new Headers(replay.headers);
    headers.set(STEP_UP_HEADER, challenge);
    return next(new Request(replay, { headers }));
  };
}

/** The outcome the vault's step-up callback page reports, once the popup is back on our origin. */
function outcomeOf(popup: Window): string | null {
  try {
    return popup.document.querySelector('meta[name="ky-step-up"]')?.getAttribute("content") ?? null;
  } catch {
    return null; // still on KyIdentity's origin
  }
}

/**
 * Opens the KyIdentity sign-in in a popup and waits for the vault's callback page. Call it from a
 * click handler: the popup is opened before anything is awaited, so it is not blocked.
 */
export async function runStepUpPopup(
  win: Window,
  start: () => Promise<string>,
  pollMs = 500,
  timeoutMs = 300_000,
): Promise<boolean> {
  const popup = win.open("", "ky-step-up", "popup,width=520,height=720");
  if (popup == null) {
    return false;
  }
  try {
    popup.location.href = await start();
  } catch {
    popup.close();
    return false;
  }
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    if (popup.closed) {
      return false;
    }
    const outcome = outcomeOf(popup);
    if (outcome != null) {
      popup.close();
      return outcome === "ok";
    }
  }
  popup.close();
  return false;
}

export function confirmStepUpWithDialog(dialog: DialogService, win: Window): ConfirmStepUp {
  return async (start) => {
    let confirmed = false;
    const accepted = await dialog.openSimpleDialog({
      type: "warning",
      title: "Confirm with your second factor",
      content:
        "This can't be undone. Sign in again at KyIdentity with your authenticator code, push approval or passkey to continue.",
      acceptButtonText: "Continue",
      cancelButtonText: "Cancel",
      acceptAction: async () => {
        confirmed = await runStepUpPopup(win, start);
      },
    });
    return accepted && confirmed;
  };
}
