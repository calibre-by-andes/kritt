// Pure meeting-timer and topic helpers. No DOM and no imports, so the browser pages and Node (demo recorder, tests) share one copy.
export const topicState = (t) => t.state || (t.covered || (t.total && t.have === t.total) ? "done" : t.have > 0 || (t.checks || []).some((c) => c.status === "ask") ? "active" : "open");
export const orderedTopics = (view) => {
  const topics = view?.topics || [];
  if (!Array.isArray(view?.order) || !view.order.length) return topics;
  const byId = new Map(topics.map((t) => [t.id, t]));
  const seq = view.order.map((id) => byId.get(id)).filter(Boolean);
  return seq.length === topics.length ? seq : topics;
};

export const fmt = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
export const lengthMin = (view) => Number(view?.meeting?.length_min) || 45;
export function elapsedMs(view, now = Date.now() + (Number(view?.__skew) || 0)) {
  const m = view?.meeting;
  if (!m?.started_at) return 0;
  const end = m.paused_at ? Date.parse(m.paused_at) : now;
  return Math.max(0, end - Date.parse(m.started_at) - (Number(m.paused_ms) || 0));
}
/** Planned end (ms) of each topic in order, after 3 intro minutes. Null when no minutes are planned. */
export function boundaries(view) {
  const topics = orderedTopics(view);
  if (!topics.some((t) => typeof t.minutes === "number")) return null;
  let at = 3 * 60000;
  return topics.map((t) => (at += (Number(t.minutes) || 0) * 60000));
}
/** Index of the topic whose planned window holds this elapsed time (the last topic once the plan has run out). */
export function currentTopicIndex(view, ms) {
  const b = boundaries(view);
  if (!b) return -1;
  const i = b.findIndex((end) => ms <= end);
  return i < 0 ? b.length - 1 : i;
}
/** True only when the topic being discussed now is over its window and not covered. Other topics never count. */
export function behind(view, ms) {
  const b = boundaries(view);
  if (!b || !view.meeting?.started_at) return false;
  const i = currentTopicIndex(view, ms);
  const t = orderedTopics(view)[i];
  if (!t || topicState(t) === "done") return false;
  const spent = (Number(t.talk?.ms) || 0) / 60000;
  return ms > b[i] || spent > (Number(t.minutes) || 0);
}
export const meetingStatus = (view) => (!view?.meeting?.started_at ? "idle" : view.meeting.paused_at ? "paused" : "running");

