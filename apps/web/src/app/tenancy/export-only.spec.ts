import { APP_INITIALIZER } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ROUTES, Route, Router, UrlTree, provideRouter } from "@angular/router";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, firstValueFrom, of, toArray } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { TokenService } from "@bitwarden/common/auth/abstractions/token.service";
import { DeviceType } from "@bitwarden/common/enums";
import {
  Environment,
  EnvironmentService,
} from "@bitwarden/common/platform/abstractions/environment.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
// eslint-disable-next-line no-restricted-imports -- the class under extension
import { SignalRConnectionService } from "@bitwarden/common/platform/server-notifications/internal";
import { ApiService } from "@bitwarden/common/services/api.service";
import { UserId } from "@bitwarden/common/types/guid";

import {
  ExportOnlySignalRConnectionService,
  OrganizationActiveError,
  exportOnlyFetchGate,
  exportOnlyRedirectGuard,
  exportOnlySessionGuard,
  exportSecondsLeft,
  isExportOnlyToken,
} from "./export-only";
import { RestrictedExportComponent } from "./restricted-export.component";

const userId = "c7312a46-17c4-4a8c-965b-123456789abc" as UserId;
const jwt = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
const exportToken = jwt({ sub: userId, export_only: true });
const ordinaryToken = jwt({ sub: userId });

describe("isExportOnlyToken", () => {
  it("is true only for an export_only: true claim", () => {
    expect(isExportOnlyToken(exportToken)).toBe(true);
    expect(isExportOnlyToken(ordinaryToken)).toBe(false);
    expect(isExportOnlyToken(jwt({ export_only: "true" }))).toBe(false);
    expect(isExportOnlyToken("not-a-jwt")).toBe(false);
    expect(isExportOnlyToken(null)).toBe(false);
  });
});

describe("exportSecondsLeft", () => {
  afterEach(() => jest.restoreAllMocks());

  it("counts the token's own lifetime from when this tab first saw it, by no clock", () => {
    let now = 1000;
    jest.spyOn(performance, "now").mockImplementation(() => now);
    // The server's clock is years away from this one.
    const token = jwt({ export_only: true, nbf: 5_000, exp: 5_900 });
    jest.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("the computer's clock was asked");
    });
    expect(exportSecondsLeft(token)).toBe(900);
    now += 600_000;
    expect(exportSecondsLeft(token)).toBeCloseTo(300, 3);
    now += 400_000;
    expect(exportSecondsLeft(token)).toBeLessThan(0);
    expect(exportSecondsLeft(jwt({ export_only: true, nbf: 5_000, exp: 5_901 }))).toBe(901);
    expect(exportSecondsLeft(null)).toBe(0);
  });
});

/** The real ApiService, with the network replaced by a server that 403s every route but export. */
function apiWithServer(token: string, gate: boolean) {
  const tokens = mock<TokenService>();
  tokens.getAccessToken.mockResolvedValue(token);
  tokens.tokenNeedsRefresh.mockResolvedValue(false);
  const environment = mock<EnvironmentService>();
  const env = { getApiUrl: () => "https://vault.test/api" } as Environment;
  environment.environment$ = of(env);
  environment.getEnvironment$.mockReturnValue(of(env));
  const platform = mock<PlatformUtilsService>();
  platform.getDevice.mockReturnValue(DeviceType.ChromeBrowser);
  const accounts = mock<AccountService>();
  accounts.activeAccount$ = of({ id: userId } as never);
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
    {
      createRequest: (url, init) =>
        ({ url, method: init.method, headers: new Headers(init.headers) }) as Request,
    },
  );
  const network: string[] = [];
  jest.spyOn(api, "nativeFetch").mockImplementation(async (request) => {
    const path = `${request.method} ${new URL(request.url).pathname}`;
    network.push(path);
    const ok =
      path === "GET /api/tenancy/export" ||
      path === "GET /api/tenancy/export/session" ||
      path === "GET /api/tenancy/export/attachments/c1/a1";
    return {
      ok,
      status: ok ? 200 : 403,
      headers: new Headers({ "Content-Type": "application/json" }),
      json: () => Promise.resolve(ok ? { object: "kyvaultRestrictedExport" } : {}),
    } as Response;
  });
  if (gate) {
    api.addMiddleware(exportOnlyFetchGate());
  }
  return { api, network, logout, tokens };
}

describe("exportOnlyFetchGate", () => {
  it("never sends sync or any other vault call for an export-only session, and never logs out", async () => {
    const { api, network, logout } = apiWithServer(exportToken, true);

    await expect(api.getSync()).rejects.toMatchObject({ statusCode: 423 });
    await expect(
      api.send("GET", "/accounts/revision-date", null, userId, true),
    ).rejects.toBeDefined();
    await expect(api.send("GET", "/config", null, userId, true)).rejects.toBeDefined();
    await expect(api.send("POST", "/tenancy/export", null, userId, true)).rejects.toBeDefined();
    await expect(api.send("GET", "/tenancy/export", null, userId, true)).resolves.toEqual({
      object: "kyvaultRestrictedExport",
    });
    // Its attachment links too, and nothing that only looks like one.
    await expect(
      api.send("GET", "/tenancy/export/attachments/c1/a1", null, userId, true),
    ).resolves.toBeDefined();
    for (const path of [
      "/tenancy/export/attachments/c1/a1/x",
      "/tenancy/export/attachments/c1",
      "/ciphers/c1/attachment/a1",
    ]) {
      await expect(api.send("GET", path, null, userId, true)).rejects.toBeDefined();
    }
    await expect(
      api.send("DELETE", "/tenancy/export/attachments/c1/a1", null, userId, true),
    ).rejects.toBeDefined();

    expect(network).toEqual([
      "GET /api/tenancy/export",
      "GET /api/tenancy/export/attachments/c1/a1",
    ]);
    expect(logout).not.toHaveBeenCalled();
  });

  it("without the gate, the first sync reaches the server and its 403 logs the user out", async () => {
    const { api, network, logout } = apiWithServer(exportToken, false);

    await expect(api.getSync()).rejects.toBeDefined();

    expect(network).toEqual(["GET /api/sync"]);
    expect(logout).toHaveBeenCalledWith("invalidAccessToken");
  });

  it("turns a refused export route into an error of its own, without a logout", async () => {
    for (const status of [401, 403]) {
      const { api, logout } = apiWithServer(exportToken, true);
      jest.spyOn(api, "nativeFetch").mockResolvedValue({
        status,
        headers: new Headers(),
      } as Response);
      await expect(
        api.send("GET", "/tenancy/export/attachments/c1/a1", null, userId, true),
      ).rejects.toMatchObject({ statusCode: status });
      expect(logout).not.toHaveBeenCalled();
    }
  });

  it("tells a session that expired because the organisation is active again", async () => {
    const { api, logout } = apiWithServer(exportToken, true);
    const ask = () => api.send("GET", "/tenancy/export/session", null, userId, false);
    await expect(ask()).resolves.toBeUndefined();
    for (const [reason, active] of [
      ["organization-active", true],
      ["something-else", false],
    ] as const) {
      jest.spyOn(api, "nativeFetch").mockResolvedValue({
        status: 401,
        headers: new Headers({ "X-Ky-Session-Ended": reason }),
      } as Response);
      const error = await ask().catch((e) => e);
      expect(error).toMatchObject({ statusCode: 401 });
      expect(error instanceof OrganizationActiveError).toBe(active);
    }
    expect(logout).not.toHaveBeenCalled();
  });

  it("reports a refused key hand-over without a logout", async () => {
    const { api, logout } = apiWithServer(exportToken, true);
    await expect(
      api.send("POST", "/tenancy/keyring/binding", null, userId, true),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(logout).not.toHaveBeenCalled();
  });

  it("never renews an export-only token, whatever the clock says, and an ordinary one early", async () => {
    for (const [token, sent] of [
      [exportToken, true],
      [ordinaryToken, false],
    ] as const) {
      const { api, network, tokens } = apiWithServer(token, true);
      tokens.decodeAccessToken.mockResolvedValue({ export_only: token === exportToken });
      tokens.tokenNeedsRefresh.mockResolvedValue(true);
      const answer = api.send("GET", "/tenancy/export", null, userId, true);
      await (sent ? answer : expect(answer).rejects.toThrow("Cannot refresh"));
      expect(network).toHaveLength(sent ? 1 : 0);
    }
  });

  it("leaves ordinary sessions untouched", async () => {
    const { api, network } = apiWithServer(ordinaryToken, true);

    await expect(api.getSync()).rejects.toBeDefined();
    expect(network).toEqual(["GET /api/sync"]);
  });
});

describe("ExportOnlySignalRConnectionService", () => {
  function service(token: string) {
    const tokens = mock<TokenService>();
    tokens.getAccessToken.mockResolvedValue(token);
    const connect = jest
      .spyOn(SignalRConnectionService.prototype, "connect$")
      .mockReturnValue(of({ type: "Connected" }));
    return { sut: new ExportOnlySignalRConnectionService(tokens, mock(), mock(), mock()), connect };
  }

  afterEach(() => jest.restoreAllMocks());

  it("never opens the hub for an export-only session", async () => {
    const { sut, connect } = service(exportToken);
    await expect(
      firstValueFrom(sut.connect$(userId, "https://vault.test/notifications").pipe(toArray())),
    ).resolves.toEqual([]);
    expect(connect).not.toHaveBeenCalled();
  });

  it("connects ordinary sessions", async () => {
    const { sut, connect } = service(ordinaryToken);
    await expect(
      firstValueFrom(sut.connect$(userId, "https://vault.test/notifications").pipe(toArray())),
    ).resolves.toEqual([{ type: "Connected" }]);
    expect(connect).toHaveBeenCalledWith(userId, "https://vault.test/notifications");
  });
});

describe("export-only guards", () => {
  const account$ = new BehaviorSubject<{ id: UserId } | null>({ id: userId });
  const tokens = mock<TokenService>();

  beforeEach(() => {
    account$.next({ id: userId });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AccountService, useValue: { activeAccount$: account$ } },
        { provide: TokenService, useValue: tokens },
      ],
    });
  });

  const run = (guard: typeof exportOnlyRedirectGuard) =>
    TestBed.runInInjectionContext(() => guard({} as never, {} as never)) as Promise<
      boolean | UrlTree
    >;
  const url = (result: boolean | UrlTree) =>
    typeof result === "boolean" ? result : TestBed.inject(Router).serializeUrl(result);

  it("sends an export-only session from the lock screen to the export screen", async () => {
    tokens.getAccessToken.mockResolvedValue(exportToken);
    expect(url(await run(exportOnlyRedirectGuard))).toBe("/restricted-export");
    expect(await run(exportOnlySessionGuard)).toBe(true);
  });

  it("keeps ordinary sessions on the lock screen and off the export screen", async () => {
    tokens.getAccessToken.mockResolvedValue(ordinaryToken);
    expect(await run(exportOnlyRedirectGuard)).toBe(true);
    expect(url(await run(exportOnlySessionGuard))).toBe("/");
    account$.next(null);
    expect(url(await run(exportOnlySessionGuard))).toBe("/");
  });
});

describe("web CoreModule wiring", () => {
  // The real module's providers, so dropping the registration fails here.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { CoreModule } = require("../core/core.module");
  const providers = (CoreModule.ɵinj.providers as unknown[]).flat(Infinity) as {
    provide?: unknown;
    useClass?: unknown;
    useFactory?: (...deps: unknown[]) => unknown;
  }[];

  it("replaces the notifications hub connection", () => {
    expect(providers.find((p) => p.provide === SignalRConnectionService)?.useClass).toBe(
      ExportOnlySignalRConnectionService,
    );
  });

  it("installs the fetch gate at startup", () => {
    const api = mock<ApiService>();
    for (const p of providers.filter((p) => p.provide === APP_INITIALIZER)) {
      const init = p.useFactory?.(api);
      if (typeof init === "function") {
        init();
      }
    }
    // The export-only gate and the hosted step-up (step-up.spec.ts).
    expect(api.addMiddleware).toHaveBeenCalledTimes(2);
  });
});

describe("web routes", () => {
  const find = (path: string, list: Route[]): Route | undefined =>
    list.map((r) => (r.path === path ? r : find(path, r.children ?? []))).find(Boolean);

  it("sends the lock screen's export-only sessions to the export screen first", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { OssRoutingModule } = require("../oss-routing.module");
    TestBed.configureTestingModule({ imports: [OssRoutingModule] });
    const routes = TestBed.inject(ROUTES).flat(Infinity) as Route[];

    expect(find("lock", routes)?.canActivate?.[0]).toBe(exportOnlyRedirectGuard);
    expect(find("restricted-export", routes)?.canActivate).toEqual([exportOnlySessionGuard]);
    expect(find("restricted-export", routes)?.component).toBe(RestrictedExportComponent);
  });
});
