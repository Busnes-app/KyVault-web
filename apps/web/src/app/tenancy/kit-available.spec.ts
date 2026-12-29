import { ChangeDetectionStrategy, Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import { of } from "rxjs";

import { UserDecryptionOptionsServiceAbstraction } from "@bitwarden/auth/common";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";

import { kitAvailableGuard } from "./kit-available";

@Component({ template: "", changeDetection: ChangeDetectionStrategy.OnPush })
class BlankComponent {}

const KIT = "/settings/security/personal-recovery";

describe("kitAvailableGuard in the self-hosted build", () => {
  it("opens the kit for everybody", async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: KIT.slice(1), canActivate: [kitAvailableGuard], component: BlankComponent },
        ]),
        { provide: AccountService, useValue: { activeAccount$: of({ id: "user-1" }) } },
        {
          provide: UserDecryptionOptionsServiceAbstraction,
          useValue: { hasMasterPasswordById$: () => of(false) },
        },
      ],
    });
    const router = TestBed.inject(Router);
    await router.navigateByUrl(KIT);
    expect(router.url).toBe(KIT);
  });
});
