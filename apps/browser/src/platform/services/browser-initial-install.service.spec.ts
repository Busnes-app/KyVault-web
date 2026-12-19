import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { GlobalState, StateProvider } from "@bitwarden/common/platform/state";

import { BrowserApi } from "../browser/browser-api";
import { ExtensionInstallType } from "../browser/extension-install-type";

import BrowserInitialInstallService from "./browser-initial-install.service";

describe("BrowserInitialInstallService", () => {
  let service: BrowserInitialInstallService;
  let createNewTabSpy: jest.SpyInstance;

  beforeEach(() => {
    const stateProvider = mock<StateProvider>();
    const globalState = mock<GlobalState<boolean>>();
    Object.defineProperty(globalState, "state$", { value: of(false) });
    stateProvider.getGlobal.mockReturnValue(globalState);

    jest.spyOn(BrowserApi, "getInstallType").mockResolvedValue(ExtensionInstallType.Normal);
    createNewTabSpy = jest.spyOn(BrowserApi, "createNewTab").mockResolvedValue({} as any);

    service = new BrowserInitialInstallService(stateProvider);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  describe("displayWelcomePage", () => {
    it("never opens an external welcome tab on initial install", async () => {
      await service.displayWelcomePage();

      expect(createNewTabSpy).not.toHaveBeenCalled();
    });
  });
});
