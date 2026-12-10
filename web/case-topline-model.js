// The top line of the Case page: the next meeting and its goal, and the next workstream that is due. One line, above the tabs. Strings in, strings out:
// no DOM and no imports, so tests import it in Node. `w` is the words (src/i18n-account-work.ts).
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
const OPEN = new Set(["idea", "proposed", "agreed", "scheduled"]);

/**
 * What the next meeting is. A meeting open right now comes first, with its goal. With none open, the next step recorded on the deal (what Twenty and the
 * meetings say comes next, with its day); that step has no goal of its own, because a goal is written when a meeting starts. Null when neither exists.
 * @param {{ meetings?: { live?: { status?: string, url?: string, goal?: string | null } | null }[] } | null} d  GET /api/deal-cases/:ws/:id
 * @param {{ next_steps?: { latest?: { text?: string, date?: string | null, by?: string | null } | null, crm?: string | null }, deal?: { crm_next_step?: string | null, crm_next_step_date?: string | null } } | null} crm  GET /api/crm/:ws/deals/:id
 */
export function nextMeeting(d, crm) {
  const open = (d?.meetings || []).map((m) => m.live).find((l) => l && l.status === "running");
  if (open) return { kind: "open", url: open.url || "", goal: open.goal || "", text: "", date: "" };
  const latest = crm?.next_steps?.latest;
  const text = (latest?.text || crm?.deal?.crm_next_step || "").trim();
  if (!text) return null;
  const date = latest?.date || latest?.by || crm?.deal?.crm_next_step_date || "";
  return { kind: "step", url: "", goal: "", text, date: isDay(date) ? date : "" };
}

/** The next workstream due: the open one with the earliest day (the server's `next_due`). Null when none has a day. */
export const nextDueOf = (work) => (work?.next_due && OPEN.has(work.next_due.status) && isDay(work.next_due.due) ? work.next_due : null);

/** The line. Both halves always say something, so the page never shifts when one is missing. */
export function toplineHtml({ next, due }, w, today = "") {
  const left = next
    ? next.kind === "open"
      ? `<span class="tl-k">${esc(w.topOpenNow)}</span>${next.url ? ` <a href="${esc(next.url)}">${esc(w.topResume)}</a>` : ""} · <span class="tl-k">${esc(w.topGoal)}</span> ${next.goal ? esc(next.goal) : `<span class="hint">${esc(w.topNoGoal)}</span>`}`
      : `<span class="tl-k">${esc(w.topNext)}</span> ${esc(next.text)}${next.date ? ` <span class="num">${esc(w.topOn)} ${esc(next.date)}</span>` : ""}`
    : `<span class="hint">${esc(w.topNoMeeting)}</span>`;
  const late = due && today && due.due < today;
  const right = due
    ? `<span class="tl-k">${esc(w.topDue)}</span> <a href="#workstreams">${esc(due.title)}</a> <span class="num ${late ? "warn" : ""}">${esc(w.topOn)} ${esc(due.due)}${late ? ` (${esc(w.wsOverdue)})` : ""}</span>`
    : `<span class="hint">${esc(w.topNoDue)}</span>`;
  return `<span class="tl-left">${left}</span><span class="tl-right">${right}</span>`;
}
