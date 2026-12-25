import { ErrorResponse } from "@bitwarden/common/models/response/error.response";

import {
  AccessEndedError,
  STALL_LIMIT,
  StoppedError,
  fetchBody,
  getAll,
  withStallLimit,
} from "./restricted-export.download";
import { fileResponse } from "./restricted-export.spec-util";

describe("downloads of the restricted export", () => {
  const body = new Uint8Array([1, 2, 3]);
  const failure = (status: number) => new ErrorResponse({ message: "x" }, status);
  let used: string[];
  let finished: number;
  let left: number;
  let work: AbortController;

  const all = (get: (file: string, signal: AbortSignal) => Promise<Uint8Array>, files: string[]) =>
    getAll(files, {
      get,
      use: (file) => used.push(file),
      finished: () => finished++,
      secondsLeft: () => left,
      margin: 20,
      parallel: 2,
      signal: work.signal,
    });

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
    used = [];
    finished = 0;
    left = 900;
    work = new AbortController();
  });
  afterEach(() => jest.useRealTimers());

  it("asks a busy or broken server again, after the other files", async () => {
    const answers: Record<string, unknown[]> = { a: [failure(429), failure(503)], b: [], c: [] };
    const got = all(
      async (file) => {
        const error = answers[file].shift();
        if (error) {
          throw error;
        }
        return body;
      },
      ["a", "b", "c"],
    );
    await jest.advanceTimersByTimeAsync(10_000);
    await expect(got).resolves.toBe(false);
    expect(used).toEqual(["b", "c", "a"]);
    expect(finished).toBe(3);
  });

  it("stops asking when the time runs out, and keeps what it has", async () => {
    const got = all(
      async (file) => {
        if (file === "a") {
          throw failure(500);
        }
        return body;
      },
      ["a", "b"],
    );
    await jest.advanceTimersByTimeAsync(5_000);
    left = 10;
    await jest.advanceTimersByTimeAsync(30_000);
    await expect(got).resolves.toBe(true);
    expect(used).toEqual(["b"]);
  });

  it("gives up a file that is refused by the bucket or gone, and one that never answers", async () => {
    let network = 0;
    const got = all(
      async (file) => {
        if (file === "offline") {
          network++;
          throw new TypeError("Failed to fetch");
        }
        throw failure(404);
      },
      ["gone", "offline"],
    );
    await jest.advanceTimersByTimeAsync(10_000);
    await expect(got).resolves.toBe(false);
    expect(network).toBe(3);
    expect(finished).toBe(2);
  });

  it("ends for the others too when the server refuses the session", async () => {
    let stopped = false;
    const got = all(
      (file, signal) =>
        file === "a"
          ? Promise.reject(failure(401))
          : new Promise((_, reject) =>
              signal.addEventListener("abort", () => {
                stopped = true;
                reject(new Error("aborted"));
              }),
            ),
      ["b", "a", "c"],
    );
    await expect(got).rejects.toThrow(AccessEndedError);
    expect(stopped).toBe(true);
    expect(used).toEqual([]);
  });

  it("ends at once with the signal, also a request that ignores it and one that waits", async () => {
    const got = all(
      (file, signal) =>
        file === "hangs"
          ? withStallLimit(signal, () => new Promise<Uint8Array>(() => {}))
          : Promise.reject(failure(503)),
      ["hangs", "waits"],
    );
    const ended = expect(got).rejects.toThrow(StoppedError);
    await jest.advanceTimersByTimeAsync(500);
    work.abort();
    await ended;
    expect(jest.getTimerCount()).toBe(0);
  });

  it("gives up a body that stops coming, but not a slow one", async () => {
    const real = global.fetch;
    let pieces = 0;
    let slow = true;
    const answer = fileResponse(new Uint8Array(4), 4);
    const { read } = answer.body.getReader();
    global.fetch = jest.fn(async () => ({
      status: 200,
      body: {
        getReader: () => ({
          read: async () => {
            await new Promise((resolve) => setTimeout(resolve, slow ? STALL_LIMIT - 1 : 1e9));
            pieces++;
            return read();
          },
        }),
      },
    })) as any;
    try {
      const got = fetchBody("https://bucket.test/a", work.signal);
      await jest.advanceTimersByTimeAsync(5 * STALL_LIMIT);
      await expect(got).resolves.toEqual(new Uint8Array(4));
      expect(pieces).toBe(5);

      slow = false;
      const dead = expect(fetchBody("https://bucket.test/a", work.signal)).rejects.toThrow();
      await jest.advanceTimersByTimeAsync(STALL_LIMIT);
      await dead;
    } finally {
      global.fetch = real;
    }
  });
});
