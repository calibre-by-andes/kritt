// Pure helpers for /rota: what a cell says, how its state reads, and the labels of the results. No DOM, so tests import it in Node.
export const STATE_LABEL = { on_target: "on target", short: "short", missed: "missed", over_cap: "over cap", pending: "today", upcoming: "", extra: "extra, not planned" };
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "12 / 20" for a planned day. Unverified reports are never part of the number. */
export const cellText = (c) => (c.planned === 0 ? `${c.done} extra` : `${c.done} / ${c.planned}`);

/** The marks under a number: where the completed work came from, and what was reported without references. Empty marks are left out. */
export function marks(c) {
  const out = [];
  if (c.completed.observed) out.push({ kind: "observed", label: "observed", n: c.completed.observed });
  if (c.completed.reported) out.push({ kind: "reported", label: "reported", n: c.completed.reported });
  if (c.completed.unverified) out.push({ kind: "unverified", label: "unverified", n: c.completed.unverified });
  return out;
}

export const RESULT_ROWS = [
  ["deals_created", "Deals created"],
  ["moved_to_meeting", "Moved to meeting"],
  ["moved_to_proposal", "Moved to proposal"],
  ["won", "Won"],
  ["lost", "Lost"],
  ["prep_delivered", "Prep delivered"],
];
export const REPORTED_ROWS = [
  ["replies", "Replies"],
  ["meetings_booked", "Meetings booked"],
];

/** A short label for a link: the deal's name when the board knows it, else the end of its id. */
export const linkLabel = (l, names) => (l.kind === "deal" ? names?.get(l.id) || `Deal ${String(l.id).slice(0, 8)}` : `Prep ${String(l.id).slice(-6)}`);

export const dayLabel = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en", { day: "numeric", month: "short", timeZone: "UTC" }) : "");
export const addDaysIso = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
