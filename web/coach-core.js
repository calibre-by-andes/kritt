// Pure helpers for the "Say next" coach, shared by the rehearsal page and the live station. No DOM, no network, so tests import it in Node.

/** Live meetings: the server allows one coach call per board in this window; the page keeps the same gap. */
export const MIN_GAP_MS = 8000;
/** How long after the seller's last word or partial the seller counts as mid-sentence. */
export const SELLER_QUIET_MS = 2000;
export const MAX_AUTOPLAY = 24;
/** A send of the same line inside this window is a double click or a double tap, not a second answer. */
export const DUPLICATE_SEND_MS = 10_000;

/** What each suggestion type is called on screen. Open, probe and confirm are the O-P-C questions. */
export const TYPE_LABEL = { open: "Open", probe: "Probe", confirm: "Confirm", share: "Share", handle: "Handle", close: "Close", question: "Open", bridge: "Probe", "answer-objection": "Handle", "demo-step": "Share" };
export const CLOSED_NOTE = "Meeting closed: end it";

const squash = (t) => String(t ?? "").replace(/\s+/g, " ").trim().toLowerCase();
/** Whether a send repeats the last seller line within the window: it is dropped. */
export function isDuplicateSend({ text, lastText = "", lastAt = 0, now, windowMs = DUPLICATE_SEND_MS }) {
  const a = squash(text);
  return a !== "" && a === squash(lastText) && lastAt > 0 && now - lastAt >= 0 && now - lastAt < windowMs;
}

/** Whether a coach call may go out now. Returns { fire: true } or { fire: false, wait: ms } to try again after. */
export function shouldFire({ now, lastCallAt = 0, sellerSpokeAt = 0, minGapMs = MIN_GAP_MS, quietMs = SELLER_QUIET_MS }) {
  const gap = lastCallAt ? lastCallAt + minGapMs - now : 0;
  const quiet = sellerSpokeAt ? sellerSpokeAt + quietMs - now : 0;
  const wait = Math.max(gap, quiet, 0);
  return wait > 0 ? { fire: false, wait } : { fire: true };
}

/**
 * Who spoke a live line event: mic is the seller; a voice id (spk_N) takes the side of its entry in `voices` (the seller's naming,
 * else the model's guess, from the station view), and the client without one; the call tab is the client; anything else follows the label.
 */
export function sideOf(segment, voices = []) {
  if (!segment) return "client";
  if (segment.channel === "mic") return "seller";
  const voice = /^spk_\d{1,3}$/.test(segment.speaker || "") ? voices.find((v) => v.spk === segment.speaker) : null;
  if (voice) return voice.side === "seller" ? "seller" : "client";
  if (segment.channel === "tab") return "client";
  return segment.speaker === "seller" ? "seller" : "client";
}

/** The index a segment hint points at, or -1 for "stay". `segments` is the script's segment list. */
export function hintTarget(hint, segments, index) {
  if (hint === "advance") return Math.min(segments.length - 1, index + 1);
  const m = /^jump:(.+)$/.exec(hint || "");
  const at = m ? segments.findIndex((s) => s.id === m[1]) : -1;
  return at;
}

/** Clamp the number of autoplay turns to 1..12. */
export const clampTurns = (v, max = MAX_AUTOPLAY) => Math.min(max, Math.max(1, Math.round(Number(v)) || 1));

/**
 * The autoplay loop. `step(i)` plays one turn and resolves { stop } to end early (the coach is off, an error).
 * `isPaused()` is checked before every turn, so pausing lets the turn in flight finish and then stops.
 * `beforeStep(i)` is the step-by-step gate: it resolves false when the user stops, or when they ask for the next turn it resolves true.
 * Returns how many turns were played and why it ended: "n" (reached the count), "paused", "stopped" or the step's own reason.
 */
export async function runAutoplay({ n, step, isPaused = () => false, beforeStep }) {
  const total = clampTurns(n);
  let played = 0;
  while (played < total) {
    if (isPaused()) return { played, reason: "paused" };
    if (beforeStep && (await beforeStep(played)) === false) return { played, reason: "stopped" };
    if (isPaused()) return { played, reason: "paused" };
    const r = await step(played);
    if (r && r.stop) return { played, reason: r.stop };
    played++;
  }
  return { played, reason: "n" };
}
