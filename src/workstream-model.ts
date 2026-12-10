/**
 * Workstreams: the service-delivery work done on an account between meetings (an event, a peer group, a kickoff, an introduction).
 * Pure: the words, the validation of what the API accepts, and the rules the coach and the pages share. No database here
 * (src/workstream-store.ts), no model, no network. Text is never logged.
 */
import { HttpError } from "./store.ts";

export const WORKSTREAM_KINDS = ["event", "peer_group", "kickoff", "introduction", "research", "advisory", "other"] as const;
export type WorkstreamKind = (typeof WORKSTREAM_KINDS)[number];
export const WORKSTREAM_STATUSES = ["idea", "proposed", "agreed", "scheduled", "done", "dropped"] as const;
export type WorkstreamStatus = (typeof WORKSTREAM_STATUSES)[number];
/** A workstream is open until it is done or dropped. */
export const OPEN_STATUSES: readonly WorkstreamStatus[] = ["idea", "proposed", "agreed", "scheduled"];
export const isOpenStatus = (s: string): boolean => (OPEN_STATUSES as readonly string[]).includes(s);

export const TITLE_MAX = 160;
export const OWNER_MAX = 80;
export const NEXT_STEP_MAX = 200;
export const PROOF_MAX = 200;
/** A guard against a runaway client, far above what an account carries. */
export const WORKSTREAMS_PER_DEAL_MAX = 200;
/** The coach looks this far ahead for work that is due. */
export const COACH_DAYS = 30;
/** The coach is shown at most this many workstreams. */
export const COACH_MAX = 12;

export type Workstream = {
  id: string;
  workspace: string;
  space_id: string | null;
  opportunity_id: string;
  kind: WorkstreamKind;
  title: string;
  owner_us: string;
  owner_them: string;
  status: WorkstreamStatus;
  next_step: string;
  due: string | null;
  proof_ref: string;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/** What the API accepts to create one. Anything else the caller sent is dropped. */
export type WorkstreamInput = { kind: WorkstreamKind; title: string; owner_us: string; owner_them: string; status: WorkstreamStatus; next_step: string; due: string | null; proof_ref: string };
/** What the API accepts to change one: only the fields that were sent. */
export type WorkstreamPatch = Partial<WorkstreamInput>;

const oneLine = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function fieldOf(b: Record<string, unknown>, out: WorkstreamPatch) {
  if (b.kind !== undefined) {
    if (!(WORKSTREAM_KINDS as readonly unknown[]).includes(b.kind)) throw new HttpError(400, `kind is one of: ${WORKSTREAM_KINDS.join(", ")}.`);
    out.kind = b.kind as WorkstreamKind;
  }
  if (b.status !== undefined) {
    if (!(WORKSTREAM_STATUSES as readonly unknown[]).includes(b.status)) throw new HttpError(400, `status is one of: ${WORKSTREAM_STATUSES.join(", ")}.`);
    out.status = b.status as WorkstreamStatus;
  }
  if (b.title !== undefined) {
    const title = oneLine(b.title, TITLE_MAX + 1);
    if (!title || title.length > TITLE_MAX) throw new HttpError(400, `title is the work in a few words, 1 to ${TITLE_MAX} characters.`);
    out.title = title;
  }
  for (const [name, max] of [["owner_us", OWNER_MAX], ["owner_them", OWNER_MAX], ["next_step", NEXT_STEP_MAX], ["proof_ref", PROOF_MAX]] as const) {
    if (b[name] === undefined) continue;
    if (b[name] !== null && typeof b[name] !== "string") throw new HttpError(400, `${name} is text.`);
    const v = oneLine(b[name], max + 1);
    if (v.length > max) throw new HttpError(400, `${name} is at most ${max} characters.`);
    out[name] = v;
  }
  if (b.due !== undefined) {
    const due = b.due === null || b.due === "" ? null : b.due;
    if (due !== null && (typeof due !== "string" || !isDay(due.trim()))) throw new HttpError(400, "due is a real day, YYYY-MM-DD, or empty.");
    out.due = due === null ? null : (due as string).trim();
  }
}

/** A new workstream: a title is needed; the status starts as "idea" and the kind as "other". */
export function parseWorkstream(raw: unknown): WorkstreamInput {
  const out: WorkstreamPatch = {};
  fieldOf(obj(raw), out);
  if (!out.title) throw new HttpError(400, `title is the work in a few words, 1 to ${TITLE_MAX} characters.`);
  return { kind: out.kind ?? "other", title: out.title, owner_us: out.owner_us ?? "", owner_them: out.owner_them ?? "", status: out.status ?? "idea", next_step: out.next_step ?? "", due: out.due ?? null, proof_ref: out.proof_ref ?? "" };
}

/** A change to a workstream: at least one known field. */
export function parseWorkstreamPatch(raw: unknown): WorkstreamPatch {
  const out: WorkstreamPatch = {};
  fieldOf(obj(raw), out);
  if (!Object.keys(out).length) throw new HttpError(400, "Send at least one field to change: status, title, owner_us, owner_them, next_step, due, proof_ref or kind.");
  return out;
}

/** The change a patch makes to a row: only fields whose value differs. Empty when the patch changes nothing. */
export function diffOf(row: Workstream, patch: WorkstreamPatch): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, v] of Object.entries(patch)) if ((row as unknown as Record<string, unknown>)[k] !== v) out[k] = { from: (row as unknown as Record<string, unknown>)[k], to: v };
  return out;
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The sort the pages and the coach share: due day first (no day last), then the oldest. */
const byDue = (a: Workstream, b: Workstream) => (a.due ?? "9999-12-31").localeCompare(b.due ?? "9999-12-31") || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

/** Open workstreams, due soonest first. */
export const openOf = (rows: Workstream[]): Workstream[] => rows.filter((r) => isOpenStatus(r.status)).sort(byDue);

/** An open workstream is due within `days` of `today` when it has a day at or before that. A day already past counts: it is the most due. */
export const dueWithin = (r: Workstream, today: string, days = COACH_DAYS): boolean => isOpenStatus(r.status) && r.due !== null && r.due <= addDays(today, days);

/** The next open workstream with a due day (the next one due), or null. */
export const nextDue = (rows: Workstream[]): Workstream | null => openOf(rows).find((r) => r.due !== null) ?? null;

/** What the coach reads of one workstream. Never a space id, an owner id or a creator. */
export type CoachWorkstream = { id: string; title: string; kind: string; status: string; owner_us: string; owner_them: string; next_step: string; due: string | null };

/**
 * The workstreams the coach is told about. Any meeting: the open ones due within 30 days. A delivery meeting walks all the open ones, those due
 * within 30 days first. At most COACH_MAX, so the prompt stays small.
 */
export function coachWorkstreams(rows: Workstream[], today: string, delivery = false): CoachWorkstream[] {
  rows=rows.filter(row=>row.kind!=="research");
  const open = openOf(rows);
  const soon = open.filter((r) => dueWithin(r, today));
  const picked = delivery ? [...soon, ...open.filter((r) => !soon.includes(r))] : soon;
  return picked.slice(0, COACH_MAX).map((r) => ({ id: r.id, title: r.title, kind: r.kind, status: r.status, owner_us: r.owner_us, owner_them: r.owner_them, next_step: r.next_step, due: r.due }));
}
