/**
 * @jest-environment ../../../../../libs/shared/test.environment.ts
 */
// jsdom plus Node's fetch Request/Response (clone, bodies), which plain jsdom lacks.
import { APP_INITIALIZER } from "@angular/core";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { TokenService } from "@bitwarden/common/auth/abstractions/token.service";
import { DeviceType } from "@bitwarden/common/enums";
import {
  Environment,
  EnvironmentService,
} from "@bitwarden/common/platform/abstractions/environment.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { ApiService } from "@bitwarden/common/services/api.service";
import { CipherBulkDeleteRequest } from "@bitwarden/common/vault/models/request/cipher-bulk-delete.request";
import { DialogService } from "@bitwarden/components";

import {
  ConfirmStepUp,
  STEP_UP_HEADER,
  confirmStepUpWithDialog,
  isStepUpCancelled,
  runStepUpPopup,
  stepUpFetchMiddleware,
} from "./step-up";

const AUTHORIZE = "https://id.krotri.test/authorize?prompt=login";

type Sent = { method: string; path: string; grant: string | null; auth: string; body: string };

/**
 * The real ApiService over a hosted server (KyVault-backend `step_up.rs`): permanent deletes
 * answer 400 kyStepUp until replayed with the confirmed challenge.
 */
function hosted(confirm: ConfirmStepUp | null) {
  const tokens = mock<TokenService>();
  tokens.getAccessToken.mockResolvedValue("access-token");
  tokens.tokenNeedsRefresh.mockResolvedValue(false);
  const environment = mock<EnvironmentService>();
  const env = { getApiUrl: () => "https://vault.test/api" } as Environment;
  environment.environment$ = of(env);
  environment.getEnvironment$.mockReturnValue(of(env));
  const platform = mock<PlatformUtilsService>();
  platform.getDevice.mockReturnValue(DeviceType.ChromeBrowser);
  const accounts = mock<AccountService>();
  accounts.activeAccount$ = of({ id: "user" } as never);
  const logout = jest.fn().mockResolvedValue(undefined);
  const api = new ApiService(
    tokens,
    platform,
    environment,
    mock(),
    jest.fn(),
    mock(),
    logout,
    mock(),
    accounts,
    { createRequest: (url, init) => new Request(url, init) },
  );
  const sent: Sent[] = [];
  const json = (status: number, body: object) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  jest.spyOn(api, "nativeFetch").mockImplementation(async (request) => {
    const path = new URL(request.url).pathname;
    const grant = request.headers.get(STEP_UP_HEADER);
    sent.push({
      method: request.method,
      path,
      grant,
      auth: request.headers.get("Authorization") ?? "",
      body: await request.text(),
    });
    if (path === "/api/accounts/step-up/start") {
      return json(200, { authorizeUrl: AUTHORIZE });
    }
    if (path.startsWith("/api/ciphers") && request.method !== "PUT") {
      return grant === "ch1"
        ? new Response(null, { status: 200 })
        : json(400, {
            message: "Confirm this with your second factor",
            kyStepUp: { challenge: "ch1" },
          });
    }
    return json(400, { message: "Something else" });
  });
  if (confirm) {
    api.addMiddleware(stepUpFetchMiddleware(confirm));
  }
  return { api, sent, logout };
}

describe("stepUpFetchMiddleware", () => {
  it("confirms a refused permanent delete and replays it once with the challenge", async () => {
    let authorizeUrl = "";
    const { api, sent, logout } = hosted(async (start) => {
      authorizeUrl = await start();
      return "confirmed";
    });

    await api.deleteCipher("c1");

    expect(authorizeUrl).toBe(AUTHORIZE);
    expect(sent.map((s) => [s.method, s.path, s.grant])).toEqual([
      ["DELETE", "/api/ciphers/c1", null],
      ["POST", "/api/accounts/step-up/start", null],
      ["DELETE", "/api/ciphers/c1", "ch1"],
    ]);
    expect(sent[1].auth).toBe("Bearer access-token");
    expect(JSON.parse(sent[1].body)).toEqual({ challenge: "ch1" });
    expect(logout).not.toHaveBeenCalled();
  });

  it("replays a bulk delete with the same body, so the grant matches the same items", async () => {
    const { api, sent } = hosted(async (start) => {
      await start();
      return "confirmed";
    });

    await api.deleteManyCiphers(new CipherBulkDeleteRequest(["c1", "c2"]));

    expect(sent.map((s) => s.grant)).toEqual([null, null, "ch1"]);
    expect(sent[2].body).toBe(sent[0].body);
    expect(JSON.parse(sent[2].body).ids).toEqual(["c1", "c2"]);
  });

  it.each([
    ["cancelled", true],
    ["failed", false],
  ] as const)("returns the server's refusal without replaying: %s", async (outcome, cancelled) => {
    const { api, sent } = hosted(async () => outcome);

    const error = await api.deleteCipher("c1").catch((e: unknown) => e);
    expect(error).toMatchObject({
      message: "Confirm this with your second factor",
      statusCode: 400,
    });
    expect(isStepUpCancelled(error)).toBe(cancelled);
    expect(sent.map((s) => s.path)).toEqual(["/api/ciphers/c1"]);
  });

  it("leaves other errors alone", async () => {
    const confirm = jest.fn();
    const { api, sent } = hosted(confirm);

    await expect(api.send("POST", "/accounts/other", {}, true, false)).rejects.toMatchObject({
      message: "Something else",
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
  });

  it("without it, a hosted permanent delete just fails (the council's regression)", async () => {
    const { api, sent } = hosted(null);

    await expect(api.deleteCipher("c1")).rejects.toBeDefined();
    expect(sent).toHaveLength(1);
  });
});

/** A popup that reaches KyIdentity (cross-origin) and then the vault's callback page. */
function popupLandingOn(outcome: string | null, afterPolls = 2) {
  let polls = 0;
  const popup: {
    closed: boolean;
    close: jest.Mock<void, []>;
    location: { href: string };
    readonly document: { querySelector: () => unknown };
  } = {
    closed: false,
    close: jest.fn((): void => {
      popup.closed = true;
    }),
    location: { href: "" },
    get document() {
      if (++polls < afterPolls) {
        throw new DOMException("cross-origin", "SecurityError");
      }
      const meta = outcome == null ? null : { getAttribute: () => outcome };
      return { querySelector: () => meta };
    },
  };
  const win = { open: jest.fn(() => popup) } as unknown as Window;
  return { popup, win };
}

describe("runStepUpPopup", () => {
  it("is confirmed when the callback page says ok, and closes the popup", async () => {
    const { popup, win } = popupLandingOn("ok");

    await expect(runStepUpPopup(win, async () => AUTHORIZE, 1)).resolves.toBe("confirmed");
    expect(popup.location.href).toBe(AUTHORIZE);
    expect(popup.close).toHaveBeenCalled();
  });

  it("is refused when KyIdentity proved no factor", async () => {
    const { win } = popupLandingOn("refused");

    await expect(runStepUpPopup(win, async () => AUTHORIZE, 1)).resolves.toBe("failed");
  });

  it("is cancelled when the user closes the popup, and fails when it is blocked or start fails", async () => {
    const closed = popupLandingOn(null, 1_000);
    closed.popup.closed = true;
    await expect(runStepUpPopup(closed.win, async () => AUTHORIZE, 1)).resolves.toBe("cancelled");

    const blocked = { open: (): null => null } as unknown as Window;
    await expect(runStepUpPopup(blocked, async () => AUTHORIZE, 1)).resolves.toBe("failed");

    const failing = popupLandingOn("ok");
    await expect(
      runStepUpPopup(failing.win, () => Promise.reject(new Error("gone")), 1),
    ).resolves.toBe("failed");
    expect(failing.popup.close).toHaveBeenCalled();
  });

  it("gives up after the timeout", async () => {
    const { popup, win } = popupLandingOn(null);

    await expect(runStepUpPopup(win, async () => AUTHORIZE, 1, 20)).resolves.toBe("failed");
    expect(popup.close).toHaveBeenCalled();
  });
});

describe("confirmStepUpWithDialog", () => {
  it("opens the popup from the dialog's accept action and needs both", async () => {
    const { win } = popupLandingOn("ok", 1);
    const dialog = mock<DialogService>();
    dialog.openSimpleDialog.mockImplementation(async (opts) => {
      await opts.acceptAction?.();
      return true;
    });

    await expect(confirmStepUpWithDialog(dialog, win)(async () => AUTHORIZE)).resolves.toBe(
      "confirmed",
    );

    const refused = popupLandingOn("refused", 1);
    await expect(confirmStepUpWithDialog(dialog, refused.win)(async () => AUTHORIZE)).resolves.toBe(
      "failed",
    );

    dialog.openSimpleDialog.mockResolvedValue(false);
    await expect(confirmStepUpWithDialog(dialog, win)(async () => AUTHORIZE)).resolves.toBe(
      "cancelled",
    );
  });
});

describe("web CoreModule wiring", () => {
  it("installs the step-up middleware with the dialog at startup", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { CoreModule } = require("../core/core.module");
    const providers = (CoreModule.ɵinj.providers as unknown[]).flat(Infinity) as {
      provide?: unknown;
      useFactory?: (...deps: unknown[]) => unknown;
    }[];
    const api = mock<ApiService>();
    const dialog = mock<DialogService>();
    dialog.openSimpleDialog.mockResolvedValue(false);
    for (const p of providers.filter((p) => p.provide === APP_INITIALIZER)) {
      const init = p.useFactory?.(api, dialog, {} as Window);
      if (typeof init === "function") {
        init();
      }
    }
    const refusal = new Response(JSON.stringify({ kyStepUp: { challenge: "ch1" } }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
    const request = new Request("https://vault.test/api/ciphers/c1", { method: "DELETE" });
    for (const [middleware] of api.addMiddleware.mock.calls) {
      await middleware(request.clone(), async () => refusal.clone());
    }
    expect(dialog.openSimpleDialog).toHaveBeenCalledTimes(1);
  });
});
