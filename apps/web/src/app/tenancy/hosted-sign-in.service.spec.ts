import { ChangeDetectionStrategy, Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";

import { WINDOW } from "@bitwarden/angular/services/injection-tokens";
import { AuthResult } from "@bitwarden/common/auth/models/domain/auth-result";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";

import {
  HOSTED_SIGN_IN_ROUTE,
  HostedSignInService,
  RETRY_MS,
  WAIT_MS,
  dropLeftSignIn,
  hostedSignInGuard,
} from "./hosted-sign-in.service";

@Component({ template: "", changeDetection: ChangeDetectionStrategy.OnPush })
class BlankComponent {}

/** The server's body for a refused sign-in, as `ErrorResponse` gets it from the token request. */
const refusal = (status: number, ky_error?: string, message = "No.") =>
  new ErrorResponse(
    { error: "", error_description: "", errorModel: { message, object: "error" }, ky_error },
    status,
    true,
  );
/** What KyIdentity sent back instead of a code, in the server's words. */
const denied = (text: string, code = "access_denied") =>
  refusal(400, undefined, `SSO authorization failed: ${code}, ${text}`);
const signedIn = new AuthResult();

describe("HostedSignInService", () => {
  let service: HostedSignInService;
  let router: Router;
  const reload = jest.fn();

  beforeEach(() => {
    jest.useFakeTimers();
    reload.mockClear();
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        { provide: WINDOW, useValue: { location: { reload }, sessionStorage } },
        provideRouter([
          {
            path: HOSTED_SIGN_IN_ROUTE,
            canActivate: [hostedSignInGuard],
            component: BlankComponent,
          },
          { path: "**", component: BlankComponent },
        ]),
      ],
    });
    service = TestBed.inject(HostedSignInService);
    router = TestBed.inject(Router);
  });

  afterEach(() => jest.useRealTimers());

  it("asks once and shows nothing when the sign-in works", async () => {
    const attempt = jest.fn().mockResolvedValue(signedIn);
    await expect(service.logIn(attempt)).resolves.toBe(signedIn);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(service.notice()).toBeNull();
    expect(router.url).toBe("/");
  });

  it("waits for the organisation on its page and goes on by itself", async () => {
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(refusal(403, "org_not_ready"))
      .mockRejectedValueOnce(refusal(403, "org_not_ready"))
      .mockResolvedValue(signedIn);
    const result = service.logIn(attempt);
    await jest.advanceTimersByTimeAsync(RETRY_MS - 1);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(service.notice()).toBe("waiting");
    expect(router.url).toBe("/" + HOSTED_SIGN_IN_ROUTE);
    await jest.advanceTimersByTimeAsync(RETRY_MS + 1);
    await expect(result).resolves.toBe(signedIn);
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it("stops after three minutes and offers to try again", async () => {
    const attempt = jest.fn().mockRejectedValue(refusal(403, "org_not_ready"));
    const result = service.logIn(attempt);
    await jest.advanceTimersByTimeAsync(WAIT_MS - 1);
    expect(service.notice()).toBe("waiting");
    await jest.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBeUndefined();
    expect(service.notice()).toBe("late");
    const asked = attempt.mock.calls.length;
    await jest.advanceTimersByTimeAsync(WAIT_MS);
    expect(attempt).toHaveBeenCalledTimes(asked);
  });

  it("stops when the person leaves the page", async () => {
    const attempt = jest.fn().mockRejectedValue(refusal(403, "org_not_ready"));
    const result = service.logIn(attempt);
    await jest.advanceTimersByTimeAsync(1);
    service.leave();
    await jest.advanceTimersByTimeAsync(RETRY_MS);
    await expect(result).resolves.toBeUndefined();
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(service.notice()).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("drops an answer that is on its way when the page is left", async () => {
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(refusal(403, "org_not_ready"))
      .mockReturnValue(new Promise(() => {}));
    void service.logIn(attempt);
    await jest.advanceTimersByTimeAsync(RETRY_MS);
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
    service.leave();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("keeps nothing of a session that was being stored when the page was left", async () => {
    let store = () => {};
    const stored = new Promise<void>((resolve) => (store = resolve));
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(refusal(403, "org_not_ready"))
      .mockImplementation(async () => {
        sessionStorage.setItem("account", "first");
        await stored;
        sessionStorage.setItem("token", "first");
        return signedIn;
      });
    const result = service.logIn(attempt);
    await jest.advanceTimersByTimeAsync(RETRY_MS);
    service.leave();
    // The old page still writes until the new one takes its place.
    store();
    await expect(result).resolves.toBeUndefined();
    expect(sessionStorage.getItem("token")).toBe("first");
    dropLeftSignIn(sessionStorage);
    expect(sessionStorage.length).toBe(0);

    // The next sign-in in the new page stays, also over a further start.
    sessionStorage.setItem("account", "second");
    dropLeftSignIn(sessionStorage);
    expect(sessionStorage.getItem("account")).toBe("second");
  });

  it("keeps the session when the page goes because the sign-in worked", async () => {
    await service.logIn(jest.fn().mockResolvedValue(signedIn));
    sessionStorage.setItem("account", "first");
    service.leave();
    dropLeftSignIn(sessionStorage);
    expect(sessionStorage.getItem("account")).toBe("first");
  });

  it("does not load the app anew once the sign-in has worked or was refused", async () => {
    await service.logIn(jest.fn().mockResolvedValue(signedIn));
    service.leave();
    await expect(service.logIn(jest.fn().mockRejectedValue(refusal(403)))).rejects.toBeDefined();
    service.leave();
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not take up a wait again for the next sign-in", async () => {
    const first = jest.fn().mockRejectedValue(refusal(403, "org_not_ready"));
    const given = service.logIn(first);
    await jest.advanceTimersByTimeAsync(1);
    service.leave();
    const next = service.logIn(jest.fn().mockRejectedValue(refusal(403, "org_not_ready")));
    await jest.advanceTimersByTimeAsync(RETRY_MS);
    await expect(given).resolves.toBeUndefined();
    expect(first).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(WAIT_MS);
    await expect(next).resolves.toBeUndefined();
  });

  it("names an unconfirmed address and does not ask again", async () => {
    const attempt = jest.fn().mockRejectedValue(refusal(400, "email_not_verified"));
    await expect(service.logIn(attempt)).resolves.toBeUndefined();
    expect(service.notice()).toBe("unverified");
    expect(router.url).toBe("/" + HOSTED_SIGN_IN_ROUTE);
    await jest.advanceTimersByTimeAsync(WAIT_MS);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it.each(["Keyring handoff was cancelled", "Sign-in was cancelled"])(
    "says that a cancelled sign-in was cancelled, and does not start another: %s",
    async (text) => {
      const attempt = jest.fn().mockRejectedValue(denied(text));
      await expect(service.logIn(attempt)).resolves.toBeUndefined();
      expect(attempt).toHaveBeenCalledTimes(1);
      expect(service.notice()).toBe("cancelled");
      expect(router.url).toBe("/" + HOSTED_SIGN_IN_ROUTE);
      await jest.advanceTimersByTimeAsync(WAIT_MS);
      expect(attempt).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    "You do not have access to this application. Ask an administrator for access",
    "You do not have access to this application. You can request it from your Krotri Account dashboard",
  ])("tells a person without access to Vault why: %s", async (text) => {
    const attempt = jest.fn().mockRejectedValue(denied(text));
    await expect(service.logIn(attempt)).resolves.toBeUndefined();
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(service.notice()).toBe("no_access");
    expect(router.url).toBe("/" + HOSTED_SIGN_IN_ROUTE);
  });

  // Suspended, removed and erased people, and servers without these answers.
  it.each([
    ["a plain refusal", refusal(403)],
    ["a plain bad request", refusal(400)],
    ["another reason", refusal(403, "something_else")],
    ["access denied for a reason it does not know", denied("Something new")],
    ["access denied without a reason", denied("")],
    ["another answer of the sign-in", denied("Sign-in is required", "login_required")],
    ["a server error", refusal(502)],
    ["a lost connection", new TypeError("Failed to fetch")],
  ])("leaves %s to the caller, without a page", async (_name, error) => {
    const attempt = jest.fn().mockRejectedValue(error);
    await expect(service.logIn(attempt)).rejects.toBe(error);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(service.notice()).toBeNull();
    expect(router.url).toBe("/");
  });

  it("ends the wait at once when access is refused meanwhile", async () => {
    const error = refusal(403);
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(refusal(403, "org_not_ready"))
      .mockRejectedValue(error);
    const result = service.logIn(attempt);
    const refused = expect(result).rejects.toBe(error);
    await jest.advanceTimersByTimeAsync(RETRY_MS);
    await refused;
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it("keeps waiting through a busy server and a lost connection", async () => {
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(refusal(403, "org_not_ready"))
      .mockRejectedValueOnce(refusal(429))
      .mockRejectedValueOnce(refusal(502))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(signedIn);
    const result = service.logIn(attempt);
    await jest.advanceTimersByTimeAsync(4 * RETRY_MS);
    await expect(result).resolves.toBe(signedIn);
  });

  it("sends a direct visit to the page to the login", async () => {
    await router.navigateByUrl("/" + HOSTED_SIGN_IN_ROUTE);
    expect(router.url).toBe("/login");
  });
});
