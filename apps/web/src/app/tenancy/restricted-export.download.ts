import { ErrorResponse } from "@bitwarden/common/models/response/error.response";

/** A request that brings no data for this long is given up. */
export const STALL_LIMIT = 60_000;
/** How often a request may fail without any answer from the server. */
const NETWORK_TRIES = 3;
/** The pauses before a request is made again double up to this. */
const LONGEST_PAUSE = 30_000;

/** The page locked, signed out or went away: whatever was going on ends without a word. */
export class StoppedError extends Error {}
/** The server refused the session: the export is closed. */
export class AccessEndedError extends Error {
  /** `reason` is the server's own answer. */
  constructor(readonly reason: unknown) {
    super("Access has ended");
  }
}

/** No data came for `STALL_LIMIT`. */
class StalledError extends Error {}
/** The bucket answered with something else than the file. */
class StatusError extends Error {
  constructor(readonly statusCode: number) {
    super(`Status ${statusCode}`);
  }
}

const statusOf = (error: unknown): number | null =>
  error instanceof ErrorResponse || error instanceof StatusError ? error.statusCode : null;

/** Only the server decides that access has ended, never this computer's clock or the bucket. */
export const refused = (error: unknown): boolean =>
  error instanceof ErrorResponse && [401, 403].includes(error.statusCode);

/** Waits for `promise`, but no longer than until `signal` ends. */
export function orStopped<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new StoppedError());
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
    if (signal.aborted) {
      return stop();
    }
    signal.addEventListener("abort", stop, { once: true });
  });
}

export const pause = (ms: number, signal: AbortSignal): Promise<void> => {
  let timer: ReturnType<typeof setTimeout>;
  return orStopped(
    new Promise<void>((resolve) => (timer = setTimeout(resolve, ms))),
    signal,
  ).finally(() => clearTimeout(timer));
};

/** Runs one request until it is done, `signal` ends, or `alive` was not called for `STALL_LIMIT`. */
export async function withStallLimit<T>(
  signal: AbortSignal,
  request: (signal: AbortSignal, alive: () => void) => Promise<T>,
): Promise<T> {
  const own = new AbortController();
  const stop = () => own.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(stop, STALL_LIMIT);
  };
  if (signal.aborted) {
    throw new StoppedError();
  }
  signal.addEventListener("abort", stop, { once: true });
  alive();
  try {
    return await orStopped(request(own.signal, alive), own.signal);
  } catch (error) {
    throw signal.aborted ? new StoppedError() : own.signal.aborted ? new StalledError() : error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

/** The body at `url`, read piece by piece so that a slow download is told from a dead one. */
export const fetchBody = (url: string, signal: AbortSignal): Promise<Uint8Array> =>
  withStallLimit(signal, async (own, alive) => {
    const response = await fetch(url, { cache: "no-store", signal: own });
    if (response.status !== 200 || response.body == null) {
      throw new StatusError(response.status);
    }
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      alive();
      parts.push(value);
      size += value.length;
    }
    const body = new Uint8Array(size);
    let at = 0;
    for (const part of parts) {
      body.set(part, at);
      at += part.length;
    }
    return body;
  });

/** Counts the failures of one request and says how long to wait before the next try. */
export class Retry {
  private tries = 0;
  private unanswered = 0;

  /** Milliseconds, or null when trying again is no use. A busy or broken server is always asked again. */
  after(error: unknown): number | null {
    const status = statusOf(error);
    if (status === null) {
      const network = error instanceof TypeError || error instanceof StalledError;
      if (!network || ++this.unanswered >= NETWORK_TRIES) {
        return null;
      }
    } else if (status !== 429 && status < 500) {
      return null;
    }
    return Math.min(1000 * 2 ** this.tries++, LONGEST_PAUSE);
  }
}

/**
 * Gets every file and hands it to `use`: `parallel` at a time, those that have to wait behind the
 * others. No request starts once `secondsLeft` is under `margin`; one that has begun finishes.
 * `finished` is called for each file that is done or given up. Returns whether the time ran out
 * first. A refusal by the server stops everything with `AccessEndedError`.
 */
export async function getAll<T>(
  files: T[],
  {
    get,
    use,
    finished,
    secondsLeft,
    margin,
    parallel,
    signal,
  }: {
    get: (file: T, signal: AbortSignal) => Promise<Uint8Array>;
    use: (file: T, body: Uint8Array) => void;
    finished: () => void;
    secondsLeft: () => number;
    margin: number;
    parallel: number;
    signal: AbortSignal;
  },
): Promise<boolean> {
  const queue = files.map((file) => ({ file, retry: new Retry(), at: 0 }));
  const run = new AbortController();
  const stop = () => run.abort();
  let timeUp = false;
  let refusal: unknown = null;

  const worker = async () => {
    while (queue.length > 0 && !run.signal.aborted) {
      const left = secondsLeft() - margin;
      if (left < 0) {
        timeUp = true;
        return;
      }
      const wait = Math.min(...queue.map((job) => job.at)) - performance.now();
      if (wait > 0) {
        await pause(Math.min(wait, left * 1000 + 1), run.signal);
        continue;
      }
      const [job] = queue.splice(
        queue.findIndex((j) => j.at <= performance.now()),
        1,
      );
      let body: Uint8Array;
      try {
        body = await get(job.file, run.signal);
      } catch (error) {
        if (refused(error)) {
          refusal = error;
          stop();
          return;
        }
        const again = run.signal.aborted ? null : job.retry.after(error);
        if (again === null) {
          finished();
        } else {
          job.at = performance.now() + again;
          queue.push(job);
        }
        continue;
      }
      if (run.signal.aborted) {
        return;
      }
      use(job.file, body);
      finished();
    }
  };

  if (signal.aborted) {
    throw new StoppedError();
  }
  signal.addEventListener("abort", stop, { once: true });
  try {
    await Promise.all(Array.from({ length: parallel }, worker));
  } catch (error) {
    if (refusal === null) {
      throw error;
    }
  } finally {
    stop();
    signal.removeEventListener("abort", stop);
  }
  if (signal.aborted) {
    throw new StoppedError();
  }
  if (refusal !== null) {
    throw new AccessEndedError(refusal);
  }
  return timeUp;
}
