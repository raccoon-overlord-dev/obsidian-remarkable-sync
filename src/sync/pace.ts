import { ResponseError } from "rmapi-js";

/** True if the service is rate-limiting us and the library's own backoff did not outlast it. */
export function isRateLimited(e: unknown): boolean {
  return e instanceof ResponseError && e.status === 429;
}

/** pause after each note that touched the cloud; doubles on every rate limit within a sync */
export const PACE_MS = 500;
export const MAX_PACE_MS = 8000;
/** how long to wait before rerunning a pass the cloud rate-limited; past the last, give up */
export const RESUME_WAITS_MS = [60_000, 120_000, 240_000];

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

/**
 * Run `pass`, and when the cloud rate-limits it, wait and run it again from the start. Rerunning
 * the whole pass is safe because each note's state is saved as it completes: it is the same resume
 * a later sync would do, just sooner. `onWait` is told how long each wait lasts.
 */
export async function resumeAfterRateLimits<T>(
  pass: () => Promise<T>,
  onWait: (ms: number) => void,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await pass();
    } catch (e) {
      const ms = RESUME_WAITS_MS[attempt];
      if (!isRateLimited(e) || ms === undefined) throw e;
      onWait(ms);
      await wait(ms);
    }
  }
}
