import { Injectable, inject, signal } from "@angular/core";
import { CanActivateFn, Router } from "@angular/router";

import { WINDOW } from "@bitwarden/angular/services/injection-tokens";
import { AuthResult } from "@bitwarden/common/auth/models/domain/auth-result";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";

export const HOSTED_SIGN_IN_ROUTE = "vault-setup";
export const RETRY_MS = 3_000;
export const WAIT_MS = 3 * 60_000;

/** Marks a tab whose sign-in was given up while its request was on its way. */
const LEFT_KEY = "ky-hosted-sign-in-left";

/**
 * KyIdentity answers `access_denied` for all of these, and the server passes its text on without a
 * code of its own. Any other text goes to the caller, which shows it.
 */
const DENIED = "SSO authorization failed: access_denied, ";
const CANCELLED = [DENIED + "Keyring handoff was cancelled", DENIED + "Sign-in was cancelled"];
const NO_ACCESS = DENIED + "You do not have access to this application.";

export type HostedSignInNotice = "waiting" | "late" | "unverified" | "no_access";

/**
 * The first sign-in of a new person can be faster than their organisation, which reaches Vault a
 * little later. The server says so (`org_not_ready`) and keeps the sign-in open, so the same token
 * request is sent again until it works. A sign-in the person cancelled ends on the login page
 * without a message. Every other refusal without a page here is the caller's, as without this.
 */
@Injectable({ providedIn: "root" })
export class HostedSignInService {
  private readonly router = inject(Router);
  private readonly window = inject<Window>(WINDOW);
  /** The sign-in the page belongs to, and whether its request is on its way. */
  private turn: { asking: boolean } | null = null;
  private readonly current = signal<HostedSignInNotice | null>(null);
  readonly notice = this.current.asReadonly();

  async logIn(attempt: () => Promise<AuthResult>): Promise<AuthResult | undefined> {
    const until = Date.now() + WAIT_MS;
    const turn = { asking: false };
    this.turn = turn;
    let waiting = false;
    for (;;) {
      turn.asking = true;
      try {
        const result = await attempt();
        return this.turn === turn ? result : undefined;
      } catch (error) {
        const reason = error instanceof ErrorResponse ? error.kyError : undefined;
        if (reason === "email_not_verified") {
          await this.show("unverified");
          return undefined;
        }
        const message = error instanceof ErrorResponse ? (error.message ?? "") : "";
        if (CANCELLED.includes(message)) {
          await this.router.navigate(["/login"], {
            queryParams: { sso_failed: "1" },
            replaceUrl: true,
          });
          return undefined;
        }
        if (message.startsWith(NO_ACCESS)) {
          await this.show("no_access");
          return undefined;
        }
        if (reason !== "org_not_ready" && !(waiting && passing(error))) {
          throw error;
        }
      } finally {
        turn.asking = false;
      }
      if (!waiting) {
        waiting = true;
        await this.show("waiting");
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      // Whoever left the page has given up this sign-in.
      if (this.turn !== turn) {
        return undefined;
      }
      if (Date.now() >= until) {
        this.current.set("late");
        return undefined;
      }
    }
  }

  /**
   * The page is gone. An answer that is still on its way would sign the person in after they left,
   * because the login strategy stores the session before it returns. Loading the app anew ends the
   * request, and `dropLeftSignIn` removes what the strategy had stored until then.
   */
  leave(): void {
    const asking = this.turn?.asking;
    this.turn = null;
    this.current.set(null);
    if (asking) {
      this.window.sessionStorage.setItem(LEFT_KEY, "1");
      this.window.location.reload();
    }
  }

  private async show(notice: HostedSignInNotice): Promise<void> {
    this.current.set(notice);
    await this.router.navigate(["/" + HOSTED_SIGN_IN_ROUTE], { replaceUrl: true });
  }
}

/**
 * Runs before the app starts. On web the account and its tokens are in this tab's session storage
 * or in memory. It is emptied here and not in `leave`, as the old page can write until it is gone.
 */
export function dropLeftSignIn(storage: Storage): void {
  if (storage.getItem(LEFT_KEY) !== null) {
    storage.clear();
  }
}

/** A busy server or a lost connection does not end a wait that has begun. */
function passing(error: unknown): boolean {
  return error instanceof ErrorResponse
    ? error.statusCode === 429 || error.statusCode >= 500
    : error instanceof TypeError;
}

/** The page has something to say only during such a sign-in; a reload starts a new one. */
export const hostedSignInGuard: CanActivateFn = () => {
  const router = inject(Router);
  return inject(HostedSignInService).notice() !== null || router.createUrlTree(["/login"]);
};
