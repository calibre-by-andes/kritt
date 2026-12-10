// Rate limiting helpers for the Twenty REST client: a sliding-window throttle and the wait after an HTTP 429.

export type Clock = { now: () => number; sleep: (ms: number) => Promise<void> };
const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/** Sliding-window limiter: at most `max` acquisitions in any `windowMs`. Callers are served in order. */
export function createThrottle(max = 90, windowMs = 60_000, clock: Clock = realClock): () => Promise<void> {
  const stamps: number[] = [];
  let chain: Promise<void> = Promise.resolve();
  return () => {
    const turn = chain.then(async () => {
      for (;;) {
        const now = clock.now();
        while (stamps.length && now - stamps[0] >= windowMs) stamps.shift();
        if (stamps.length < max) { stamps.push(now); return; }
        await clock.sleep(Math.max(1, stamps[0] + windowMs - now));
      }
    });
    chain = turn.catch(() => {});
    return turn;
  };
}

/** Milliseconds to wait after a 429: Retry-After header (seconds or date), else exponential backoff from 5s, capped at 60s. */
export function backoffMs(retryAfter: string | null, attempt: number, nowMs = Date.now()): number {
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs >= 0) return Math.min(secs, 120) * 1000 + 250;
    const at = Date.parse(retryAfter);
    if (Number.isFinite(at)) return Math.min(Math.max(at - nowMs, 0), 120_000) + 250;
  }
  return Math.min(60, 5 * 2 ** attempt) * 1000;
}
