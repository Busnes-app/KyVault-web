import { mock } from "jest-mock-extended";

import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";

import { WebFileDownloadService } from "./web-file-download.service";

describe("WebFileDownloadService", () => {
  it("releases the file's address after a minute", () => {
    jest.useFakeTimers();
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = () => "blob:the-file";
    URL.revokeObjectURL = jest.fn();
    jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      const platform = mock<PlatformUtilsService>();
      platform.supportsFileDownloads.mockReturnValue(true);
      new WebFileDownloadService(platform).download({ fileName: "a.txt", blobData: "a" });
      jest.advanceTimersByTime(59_999);
      expect(URL.revokeObjectURL).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:the-file");
    } finally {
      Object.assign(URL, { createObjectURL, revokeObjectURL });
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });
});
