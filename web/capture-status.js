// What the small status line on the live screen says, from plain facts. Pure: the words come from REC_RAW (src/i18n-ui.ts).
// The line never claims more than is true: "Recording" only while audio is being captured, and it says how long the phone has not heard anything.

/**
 * @param {{ running: boolean, linkDown: boolean, retryAtMs: number | null, nowMs: number, micPaused: boolean }} f
 * @returns {{ kind: "recording" | "reconnecting" | "paused" | "stopped", seconds: number | null }}
 */
export function statusOf(f) {
  if (!f.running) return { kind: "stopped", seconds: null };
  // Nothing is being captured at all while the phone holds the microphone: that is the worse news, so it comes first.
  if (f.micPaused) return { kind: "paused", seconds: null };
  if (f.linkDown) return { kind: "reconnecting", seconds: f.retryAtMs == null ? null : Math.max(0, Math.ceil((f.retryAtMs - f.nowMs) / 1000)) };
  return { kind: "recording", seconds: null };
}

/** The status line's text. `w` is the words table (REC_RAW for one language), `fill` the {name} filler from i18n.js. */
export function statusText(s, w, fill) {
  if (s.kind === "reconnecting") return s.seconds == null ? w.reconnectingNow : fill(w.reconnecting, { n: s.seconds });
  return w[s.kind];
}

/** Which word explains a gap: the screen was locked or the app switched, the microphone was taken, the buffer overflowed, or "the phone". */
export const gapReasonKey = (reason) => ({ hidden: "gapHidden", mic: "gapMic", buffer: "gapBuffer", offline: "gapOffline" })[reason] || "gapPhone";
