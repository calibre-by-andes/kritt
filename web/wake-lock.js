// Keeps the screen on while a meeting records, with the Screen Wake Lock API. Where the browser has none, it says so and the page
// shows a hint to set Auto-Lock to Never. No silent video or audio tricks. The browser drops the lock whenever the page is hidden,
// so it is asked for again when the page becomes visible. The navigator and document are passed in so the tests drive it.

/** @param {{ nav?: any, doc?: any, onChange?: (held: boolean) => void }} [o] */
export function createWakeLock(o = {}) {
  const nav = o.nav ?? (typeof navigator !== "undefined" ? navigator : undefined);
  const doc = o.doc ?? (typeof document !== "undefined" ? document : undefined);
  const supported = Boolean(nav?.wakeLock && typeof nav.wakeLock.request === "function");
  let wanted = false;
  let sentinel = null;
  let pending = false;

  const set = (held) => o.onChange?.(held);

  async function acquire() {
    if (!wanted || !supported || sentinel || pending) return;
    if (doc && doc.visibilityState && doc.visibilityState !== "visible") return;
    pending = true;
    try {
      const lock = await nav.wakeLock.request("screen");
      // Stopped while the request was in flight: hand it straight back.
      if (!wanted) {
        await lock.release?.();
        return;
      }
      sentinel = lock;
      lock.addEventListener?.("release", () => {
        if (sentinel === lock) sentinel = null;
        set(false);
      });
      set(true);
    } catch {
      set(false);
    } finally {
      pending = false;
    }
  }

  const onVisible = () => {
    if (doc?.visibilityState === "visible") void acquire();
  };

  return {
    supported,
    /** A meeting is recording: hold the lock, and take it again whenever the page comes back. */
    start() {
      wanted = true;
      doc?.addEventListener?.("visibilitychange", onVisible);
      return acquire();
    },
    /** The recording stopped: let the screen sleep again. */
    async stop() {
      wanted = false;
      doc?.removeEventListener?.("visibilitychange", onVisible);
      const lock = sentinel;
      sentinel = null;
      try {
        await lock?.release?.();
      } catch {
        /* already released */
      }
      set(false);
    },
    get held() {
      return sentinel !== null;
    },
  };
}
