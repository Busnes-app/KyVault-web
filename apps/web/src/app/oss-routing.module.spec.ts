import { ChangeDetectionStrategy, Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Route, Router, UrlSegment } from "@angular/router";
import { firstValueFrom, of } from "rxjs";

import { FeatureFlag } from "@bitwarden/common/enums/feature-flag.enum";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";

import { OssRoutingModule } from "./oss-routing.module";

function findRoute(candidates: Route[], path: string): Route[] {
  return candidates.flatMap((route) => [
    ...(route.path === path ? [route] : []),
    ...findRoute(route.children ?? [], path),
  ]);
}

const savedBrand = process.env.KY_BRAND;

// The route list is built when the module loads, so each brand loads its own copy.
function routesOf(brand: string): Route[] {
  process.env.KY_BRAND = brand;
  let routes: Route[] = [];
  try {
    jest.isolateModules(() => {
      /* eslint-disable @typescript-eslint/no-require-imports */
      const { RouterModule } = require("@angular/router");
      const forRoot = jest.spyOn(RouterModule, "forRoot");
      require("./oss-routing.module");
      /* eslint-enable @typescript-eslint/no-require-imports */
      routes = forRoot.mock.calls[0][0] as Route[];
    });
  } finally {
    if (savedBrand === undefined) {
      delete process.env.KY_BRAND;
    } else {
      process.env.KY_BRAND = savedBrand;
    }
  }
  return routes;
}

describe("web import routes", () => {
  let routes: Route[];
  const getFeatureFlag$ = jest.fn();

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [OssRoutingModule],
      providers: [{ provide: ConfigService, useValue: { getFeatureFlag$ } }],
    });
    routes = TestBed.inject(Router).config;
  });

  // The upgraded route is listed first and only matches while the flag is on; otherwise routing
  // falls through to the legacy route listed after it.
  // TODO: remove once pm-35053-import-upgrade is retired
  it("lists the flagged upgrade route before the unflagged legacy route", () => {
    const importRoutes = findRoute(routes, "import");
    expect(importRoutes).toHaveLength(2);
    expect(importRoutes[0].canMatch).toHaveLength(1);
    expect((importRoutes[0].children ?? []).map((child) => child.path)).toEqual([
      "",
      ":importType",
    ]);
    expect(importRoutes[1].canMatch).toBeUndefined();
    expect(importRoutes[1].children).toBeUndefined();
  });

  it("matches the upgrade route only while the ImportUpgrade flag is on", async () => {
    const canMatch = findRoute(routes, "import")[0].canMatch![0];
    const route = {} as Route;
    const segments = [] as UrlSegment[];

    getFeatureFlag$.mockReturnValue(of(false));
    const whenOff = await firstValueFrom(
      TestBed.runInInjectionContext(() => canMatch(route, segments)) as any,
    );
    expect(whenOff).toBe(false);
    expect(getFeatureFlag$).toHaveBeenCalledWith(FeatureFlag.ImportUpgrade);

    getFeatureFlag$.mockReturnValue(of(true));
    const whenOn = await firstValueFrom(
      TestBed.runInInjectionContext(() => canMatch(route, segments)) as any,
    );
    expect(whenOn).toBe(true);
  });
});

describe("organization creation routes", () => {
  const paths = ["create-organization", "add-plan"];
  const creationRoutes = (brand: string) =>
    paths.filter((path) => findRoute(routesOf(brand), path).length > 0);

  it("exist on self-hosted", () => {
    expect(creationRoutes("ky")).toEqual(paths);
  });

  it("are missing on hosted", () => {
    expect(creationRoutes("krotri")).toEqual([]);
  });
});

describe("addresses used before sign-in", () => {
  @Component({ template: "", changeDetection: ChangeDetectionStrategy.OnPush })
  class PageComponent {}

  // The real list with its order, paths and redirects; pages and guards are left out.
  const bare = (routes: Route[]): Route[] =>
    routes.map(({ path, pathMatch, redirectTo, outlet, children }) =>
      redirectTo !== undefined
        ? { path, pathMatch, redirectTo }
        : {
            path,
            pathMatch,
            outlet,
            component: PageComponent,
            ...(children ? { children: bare(children) } : {}),
          },
    );

  async function open(brand: string, urls: string[]): Promise<Record<string, string>> {
    TestBed.configureTestingModule({ providers: [provideRouter(bare(routesOf(brand)))] });
    const router = TestBed.inject(Router);
    const ends: Record<string, string> = {};
    for (const url of urls) {
      await router.navigateByUrl(url);
      ends[url] = router.url;
    }
    return ends;
  }

  const removed = [
    "/register",
    "/trial?org=x",
    "/signup",
    "/signup?email=a@example.com",
    "/finish-signup?email=a@example.com&token=t",
    "/signup-link-expired",
    "/trial-initiation?product=x",
    "/secrets-manager-trial-initiation",
    "/browser-extension-prompt",
    "/setup-extension",
  ];
  const kept = [
    // Invitations
    "/accept-organization?organizationId=o&token=t",
    "/join/11111111-1111-1111-1111-111111111111/code",
    "/organization-invite-link-invalid?orgName=x",
    "/accept-emergency?id=i&token=t",
    // Sign-in
    "/login",
    "/sso?code=c&state=s",
    "/sso-login-failed?kind=x",
    "/2fa",
    // Recovery
    "/recover-2fa",
    "/recover-delete",
    "/verify-recover-delete?userId=u&token=t",
  ];

  it("lead to sign-in on hosted where it offers no such page", async () => {
    const ends = await open("krotri", removed);
    expect(ends).toEqual(Object.fromEntries(removed.map((url) => [url, "/login"])));
  });

  it("keep their pages on self-hosted", async () => {
    const own = removed.filter((url) => url !== "/register" && !url.startsWith("/trial?"));
    expect(await open("ky", own)).toEqual(Object.fromEntries(own.map((url) => [url, url])));
  });

  it.each(["ky", "krotri"])("keep invitation, sign-in and recovery links on %s", async (brand) => {
    expect(await open(brand, kept)).toEqual(Object.fromEntries(kept.map((url) => [url, url])));
  });
});
