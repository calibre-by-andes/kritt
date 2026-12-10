// Karaoke cursor math for the station's live script mode. Pure functions, no DOM and no network, so tests import it in Node.
// A script is { segments: [{ id, title, minutes, checks: ["topic.check", ...], lines, questions }] }.
// `have` is the set of board checks that are green ("topic.check" keys).

/** The green checks of a station view, as a Set of "topic.check" keys. */
export function haveSet(view) {
  const out = new Set();
  for (const t of view?.topics || []) for (const c of t.checks || []) if (c.status === "have") out.add(`${t.id}.${c.id}`);
  return out;
}

/** A segment is done when it maps to checks and every one is green. A segment without checks is only stepped by hand. */
export function segmentDone(seg, have) {
  return Boolean(seg) && seg.checks.length > 0 && seg.checks.every((k) => have.has(k));
}

/** The first segment that is not done yet (the last one when all are). */
export function firstOpen(segments, have) {
  const i = segments.findIndex((s) => !segmentDone(s, have));
  return i < 0 ? Math.max(0, segments.length - 1) : i;
}

/**
 * The cursor after a new view. It moves forward only when the current segment turned green in this view (it was not done before),
 * so stepping back by hand to a green segment is not undone. Off-script answers never move it backwards.
 * Returns the new index; moves on to the next segment that is not already done.
 */
export function stepOnFill(segments, index, prevHave, have) {
  const cur = segments[index];
  if (!cur || segmentDone(cur, prevHave) || !segmentDone(cur, have)) return index;
  let next = index + 1;
  while (next < segments.length - 1 && segmentDone(segments[next], have)) next++;
  return Math.min(next, segments.length - 1);
}

/** Manual step, clamped. */
export const step = (segments, index, delta) => Math.min(Math.max(0, segments.length - 1), Math.max(0, index + delta));

/** Progress of one segment: how many of its checks are green. */
export function segmentProgress(seg, have) {
  const total = seg?.checks.length || 0;
  return { have: total ? seg.checks.filter((k) => have.has(k)).length : 0, total };
}

/** Time in the current segment against its plan, in seconds. */
export function segmentClock(enteredAtMs, nowMs, minutes) {
  const used = Math.max(0, Math.round((nowMs - enteredAtMs) / 1000));
  const planned = Math.max(0, Math.round((minutes || 0) * 60));
  return { used, planned, over: planned > 0 && used > planned };
}

/** The next line still to say (after `said` lines) and the next question (after `asked` questions), or null. */
export function upNext(seg, said, asked) {
  return { line: seg?.lines[said] ?? null, question: seg?.questions[asked] ?? null };
}
