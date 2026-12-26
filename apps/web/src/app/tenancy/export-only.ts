import { inject } from "@angular/core";
import { CanActivateFn, Router } from "@angular/router";
import { EMPTY, defer, firstValueFrom, switchMap } from "rxjs";

import { decodeJwtTokenToJson } from "@bitwarden/auth/common";
import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { TokenService } from "@bitwarden/common/auth/abstractions/token.service";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { FetchMiddleware } from "@bitwarden/common/platform/misc/fetch-middleware";
// eslint-disable-next-line no-restricted-imports -- extended for export-only sessions
import { SignalRConnectionService } from "@bitwarden/common/platform/server-notifications/internal";
import { UserId } from "@bitwarden/common/types/guid";

/** The one route an export-only session may call (KyVault-backend `src/api/core/tenancy.rs`). */
export const EXPORT_PATH = "/tenancy/export";
/** Whether the session still serves, for a page that stands open (KyVault-backend, same file). */
export const EXPORT_SESSION_PATH = "/tenancy/export/session";
/** And its attachment links for the caller's own items (KyVault-backend M5). */
export const EXPORT_ATTACHMENT_PATH =
  /\/tenancy\/export\/attachments\/[A-Za-z0-9-]+\/[A-Za-z0-9-]+$/;
export const EXPORT_ROUTE = "restricted-export";
export const KEYRING_BINDING_PATH = "/tenancy/keyring/binding";

/** A KyIdentity `export_only` session: its org is paused or scheduled for deletion. */
export function isExportOnlyToken(token: string | null | undefined): boolean {
  if (!token) {
    return false;
  }
  try {
    return decodeJwtTokenToJson(token)?.export_only === true;
  } catch {
    return false;
  }
}

/** The organisation works normally again: this session has expired, and a new sign-in opens the vault. */
export class OrganizationActiveError extends ErrorResponse {}

/** sessionStorage: the export-only token after which this tab signed in again by itself. */
const RESUMED_KEY = "ky-export-only-resumed";

/** Once per token, so that a sign-in that brings nothing new is never repeated without end. */
export function mayResume(token: string | null | undefined): boolean {
  const claims = token ? decodeJwtTokenToJson(token) : null;
  const id = `${claims?.nbf}-${claims?.exp}`;
  if (claims == null || sessionStorage.getItem(RESUMED_KEY) === id) {
    return false;
  }
  sessionStorage.setItem(RESUMED_KEY, id);
  return true;
}

/** sessionStorage, as the token itself: when this tab first saw the export-only token. */
const RECEIVED_KEY = "ky-export-only-received";

/** Runs evenly while the page lives, also when the computer's clock is set; comparable after a reload. */
const pageClock = () => performance.timeOrigin + performance.now();

/**
 * How long an export-only token still serves, in seconds: its own lifetime less the time since this
 * tab first saw it (`exportOnlyRedirectGuard`, right after the sign-in). The computer's clock may be
 * wrong, so it is never compared with the server's times. Without both times the server decides.
 */
export function exportSecondsLeft(token: string | null | undefined): number {
  const claims = token ? decodeJwtTokenToJson(token) : null;
  if (typeof claims?.exp !== "number" || typeof claims.nbf !== "number") {
    return claims == null ? 0 : Infinity;
  }
  const id = `${claims.nbf}-${claims.exp}`;
  const now = pageClock();
  const [seen, at] = (sessionStorage.getItem(RECEIVED_KEY) ?? "").split(" ");
  if (seen !== id) {
    sessionStorage.setItem(RECEIVED_KEY, `${id} ${now}`);
  }
  const since = seen === id ? Math.max(0, now - Number(at)) : 0;
  return claims.exp - claims.nbf - since / 1000;
}

export async function isExportOnlySession(tokens: TokenService, userId: UserId): Promise<boolean> {
  return isExportOnlyToken(await tokens.getAccessToken(userId));
}

/**
 * The server answers an export-only token with 403 everywhere but the export route, and the
 * client logs out on an authenticated 403. Refuse those requests here, before they leave the
 * browser, with an error the client does not treat as a logout.
 */
export function exportOnlyFetchGate(): FetchMiddleware {
  return (request, next) => {
    const auth = request.headers.get("Authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : null;
    const path = new URL(request.url).pathname;
    const exportRoute =
      (request.method === "GET" &&
        (path.endsWith(EXPORT_PATH) ||
          path.endsWith(EXPORT_SESSION_PATH) ||
          EXPORT_ATTACHMENT_PATH.test(path))) ||
      // The keyring handoff that opens a keyring-only export (KyVault-backend BindingHeaders).
      (request.method === "POST" && path.endsWith(KEYRING_BINDING_PATH));
    if (!isExportOnlyToken(token)) {
      return next(request);
    }
    if (exportRoute) {
      return next(request).then((response) => {
        // The export page says itself that access has ended; a logout would take it away mid-way.
        if ([401, 403].includes(response.status)) {
          const active = response.headers.get("X-Ky-Session-Ended") === "organization-active";
          throw new (active ? OrganizationActiveError : ErrorResponse)(
            { message: "Access has ended." },
            response.status,
          );
        }
        return response;
      });
    }
    return Promise.reject(
      new ErrorResponse({ message: "This session can only download an export." }, 423),
    );
  };
}

/** No notifications hub for an export-only session: the server refuses it anyway. */
export class ExportOnlySignalRConnectionService extends SignalRConnectionService {
  constructor(
    private readonly tokens: TokenService,
    apiService: ApiService,
    logService: LogService,
    platformUtilsService: PlatformUtilsService,
  ) {
    super(apiService, logService, platformUtilsService);
  }

  override connect$(userId: UserId, notificationsUrl: string) {
    return defer(() => isExportOnlySession(this.tokens, userId)).pipe(
      switchMap((exportOnly) => (exportOnly ? EMPTY : super.connect$(userId, notificationsUrl))),
    );
  }
}

export async function activeExportOnly(): Promise<boolean> {
  const accounts = inject(AccountService);
  const tokens = inject(TokenService);
  const account = await firstValueFrom(accounts.activeAccount$);
  const token = account == null ? null : await tokens.getAccessToken(account.id);
  if (!isExportOnlyToken(token)) {
    return false;
  }
  exportSecondsLeft(token); // The token's time starts here.
  return true;
}

/** On the lock route: an export-only session never unlocks the vault, it goes to the export. */
export const exportOnlyRedirectGuard: CanActivateFn = async () => {
  const router = inject(Router);
  return (await activeExportOnly()) ? router.createUrlTree(["/" + EXPORT_ROUTE]) : true;
};

/** The export screen is only for export-only sessions. */
export const exportOnlySessionGuard: CanActivateFn = async () => {
  const router = inject(Router);
  return (await activeExportOnly()) || router.createUrlTree(["/"]);
};
