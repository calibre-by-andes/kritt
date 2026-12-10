/**
 * The history of an account: one timeline, newest first, merged from what Kritt already holds:
 *   meetings   ended real meetings, each with its goal and whether it was met (src/live-store.ts),
 *   events     the steps logged on the deal: emails, calls, decks, decisions (src/case-events-store.ts),
 *   workstream the log of the account's workstreams: added, status changes, other changes (src/workstream-store.ts).
 * Read-only: nothing here writes, and there is no store of its own. What each source may show a caller is decided where it is read
 * (the live store's space rule, the deal read's event narrowing, the workstream store's wall); this file only shapes and merges. No space id,
 * owner id or creator is ever put in an entry. Pure: no database, no network. Text is never logged.
 */
import type { CaseEvent } from "./case-events-store.ts";
import type { LiveRow } from "./live-store.ts";
import type { GoalResult } from "./meeting-goal.ts";
import type { WorkstreamChange } from "./workstream-store.ts";

export const HISTORY_KINDS = ["meeting", "event", "workstream", "signal","research"] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];
export const isHistoryKind = (v: unknown): v is HistoryKind => (HISTORY_KINDS as readonly unknown[]).includes(v);
/** The most entries one answer carries. */
export const HISTORY_MAX = 300;

/**
 * One line of the timeline. `ref` is the id of the thing it came from, `href` where it leads (the live screen of a meeting, the source of an event,
 * the Workstreams tab), or null. The fields after `by` belong to one kind only and are null for the others.
 */
export type HistoryEntry = {
  kind: HistoryKind;
  at: string;
  ref: string;
  href: string | null;
  /** Meetings: the meeting type. Events: the event kind. Workstreams: created, status or updated. */
  label: string;
  /** The line itself, in plain words (English). The page builds its own from the fields below where it has words for them. */
  text: string;
  by: string;
  goal: string | null;
  goal_result: GoalResult["result"] | null;
  goal_line: string | null;
  title: string | null;
  from_status: string | null;
  to_status: string | null;
};

const base = (k: HistoryKind, at: string, ref: string, href: string | null, label: string, text: string): HistoryEntry => ({ kind: k, at, ref, href, label, text, by: "", goal: null, goal_result: null, goal_line: null, title: null, from_status: null, to_status: null });
const oneLine = (v: string, n: number) => v.replace(/\s+/g, " ").trim().slice(0, n);

/** An ended real meeting. A practice meeting is never history, and a meeting still running is not yet. */
export function meetingEntry(row: LiveRow): HistoryEntry | null {
  if (row.mode !== "real" || row.status !== "ended") return null;
  const goal = (row.summary as { goal?: GoalResult } | null)?.goal;
  const e = base("meeting", row.ended_at ?? row.created_at, row.id, `/case/${row.workspace}/${row.opportunity_id}/live?mode=${row.mode}&m=${row.id}`, row.meeting_type, "");
  e.goal = row.goal;
  if (row.goal && goal) Object.assign(e, { goal_result: goal.result, goal_line: goal.line || null });
  const result = e.goal_result === "met" ? "goal met" : e.goal_result === "partly" ? "goal partly met" : e.goal_result === "not_met" ? "goal not met" : "";
  e.text = `Meeting (${row.meeting_type.replace(/_/g, " ")})${row.goal ? `. Goal: ${oneLine(row.goal, 160)}` : ""}${result ? `. ${result[0].toUpperCase()}${result.slice(1)}` : ""}${e.goal_line ? `: ${oneLine(e.goal_line, 160)}` : ""}`;
  return e;
}

/** A step logged on the deal. Only an https source becomes a link; any other source (a Gmail id, a file path) stays text on the page and out of href. */
export function eventEntry(e: Pick<CaseEvent, "event_id" | "ts" | "kind" | "summary" | "source">, by: string): HistoryEntry {
  const r = base("event", e.ts, e.event_id, e.source.startsWith("https://") ? e.source : null, e.kind, `${e.kind[0].toUpperCase()}${e.kind.slice(1)}: ${oneLine(e.summary, 200)}`);
  r.by = by;
  return r;
}

/** A change to a workstream: added, status moved, or another field changed. */
export function changeEntry(c: WorkstreamChange, by: string): HistoryEntry {
  const r = base("workstream", c.at, c.id, `#workstreams`, c.kind, oneLine(c.summary, 200));
  Object.assign(r, { by, title: c.title, from_status: c.from_status, to_status: c.to_status });
  return r;
}

export const signalEntry = (s:{id:string;title:string;feed:string;state_at:string|null;fetched_at:string}):HistoryEntry =>
  base("signal",s.state_at??s.fetched_at,s.id,"#signals",s.feed,oneLine(s.title,200));
export const researchEntry=(s:{id:string;title:string;factor:string;state_at:string|null}):HistoryEntry =>
  base("research",s.state_at??"",s.id,"#signals",s.factor,oneLine(s.title,200));
const KIND_ORDER: Record<HistoryKind, number> = { meeting: 0, event: 1, workstream: 2, signal: 3,research:4 };

/**
 * The timeline: every entry, newest first (a tie goes meeting, event, workstream, then by id, so the order never shuffles), at most HISTORY_MAX,
 * optionally one kind only. An unknown kind filter is no filter.
 */
export function mergeHistory(parts: { meetings?: HistoryEntry[]; events?: HistoryEntry[]; changes?: HistoryEntry[]; signals?:HistoryEntry[];research?:HistoryEntry[] }, opts: { kind?: unknown; limit?: number } = {}): HistoryEntry[] {
  const all = [...(parts.meetings ?? []), ...(parts.events ?? []), ...(parts.changes ?? []), ...(parts.signals ?? []),...(parts.research??[])];
  const want = isHistoryKind(opts.kind) ? opts.kind : null;
  return all
    .filter((e) => !want || e.kind === want)
    .sort((a, b) => b.at.localeCompare(a.at) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.ref.localeCompare(b.ref))
    .slice(0, Math.max(1, Math.min(opts.limit ?? HISTORY_MAX, HISTORY_MAX)));
}
