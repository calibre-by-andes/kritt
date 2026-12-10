// When to try the live connection again, and when to stop trying. Pure: the timers and the connect call are passed in, so the tests drive it.

/** Exponential backoff from 0.5 s to 15 s, with jitter: each wait is a random 50 to 100 percent of the step, so a room of phones does not retry in step. */
export const BACKOFF = { baseMs: 500, factor: 2, maxMs: 15000, jitter: 0.5 };
/**
 * How long to keep trying before the connection is given up: 5 minutes. It equals the buffer cap (web/capture-outbox.js), so what is held
 * in memory is never more than could still be sent. The server keeps the meeting resumable for 6 minutes (src/live-resume.ts).
 */
export const GIVE_UP_MS = 5 * 60 * 1000;
/** Close codes the server uses to say "do not come back": signed out, not approved, no such session, meeting ended, resume window over. */
export const PERMANENT_CLOSE = [4401, 4403, 4404, 4409, 4410];

export const isPermanentClose = (code) => PERMANENT_CLOSE.includes(Number(code));

/** The wait before attempt number `attempt` (0 is the first retry). `rand` returns a number in [0, 1). */
export function backoffDelay(attempt, rand = Math.random, o = BACKOFF) {
  const step = Math.min(o.maxMs, o.baseMs * o.factor ** Math.max(0, attempt));
  return Math.round(step * (1 - o.jitter + o.jitter * rand()));
}

export const shouldGiveUp = (downSinceMs, nowMs, giveUpMs = GIVE_UP_MS) => nowMs - downSinceMs >= giveUpMs;

/**
 * The retry loop. `down()` is called when the connection drops, `up()` when it is back. `connect()` returns a promise of true when the
 * socket opened and the session resumed. `onWait(atMs)` tells the screen when the next attempt is; `onGiveUp()` fires once.
 * @param {{ now?: () => number, schedule?: (fn: () => void, ms: number) => unknown, cancel?: (id: unknown) => void, connect: () => Promise<boolean>,
 *   rand?: () => number, giveUpMs?: number, onWait?: (atMs: number | null) => void, onGiveUp?: () => void }} o
 */
export function createReconnector(o) {
  const now = o.now ?? Date.now;
  const schedule = o.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = o.cancel ?? ((id) => clearTimeout(id));
  const giveUpMs = o.giveUpMs ?? GIVE_UP_MS;
  let downSince = null;
  let attempt = 0;
  let timer = null;
  let busy = false;
  let dead = false;

  async function run() {
    timer = null;
    if (dead || busy || downSince === null) return;
    busy = true;
    o.onWait?.(null);
    let ok = false;
    try {
      ok = await o.connect();
    } catch {
      ok = false;
    }
    busy = false;
    if (dead) return;
    if (ok) return void api.up();
    next();
  }

  function next() {
    if (dead || downSince === null || timer !== null) return;
    if (shouldGiveUp(downSince, now(), giveUpMs)) {
      dead = true;
      o.onWait?.(null);
      o.onGiveUp?.();
      return;
    }
    const wait = backoffDelay(attempt, o.rand);
    attempt += 1;
    o.onWait?.(now() + wait);
    timer = schedule(run, wait);
  }

  const api = {
    /** The connection dropped (or a try failed). Starts the clock once; later calls while down do nothing new. */
    down() {
      if (dead) return;
      if (downSince === null) {
        downSince = now();
        attempt = 0;
      }
      next();
    },
    /** The connection is back. */
    up() {
      downSince = null;
      attempt = 0;
      if (timer !== null) cancel(timer);
      timer = null;
      o.onWait?.(null);
    },
    /** The network came back or the page was shown: try now instead of waiting out the backoff. */
    retryNow() {
      if (dead || downSince === null || busy) return;
      if (timer !== null) cancel(timer);
      timer = null;
      void run();
    },
    stop() {
      dead = true;
      if (timer !== null) cancel(timer);
      timer = null;
    },
    get isDown() {
      return downSince !== null && !dead;
    },
    get downSince() {
      return downSince;
    },
    get attempts() {
      return attempt;
    },
  };
  return api;
}
