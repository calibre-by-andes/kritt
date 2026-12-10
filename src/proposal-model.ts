/**
 * Pure helpers for proposals: a lane or a floor as readable lines per section, the diff between two of them (what the Mandate page shows
 * beside the locked version), what a sibling bot may learn about another bot's lane, and the lines of the prompt block that tell a bot
 * how to propose. No database, no clock.
 */
import { NEEDS_LABEL, type Floor, type Lane, type NoRule } from "./mandate.ts";

export type Section = { section: string; lines: string[] };
export type DiffRow = { section: string; removed: string[]; added: string[] };

const noLine = (r: NoRule) => `${r.kind.replace("_", " ")}: ${r.value}${r.reason ? ` (${r.reason})` : ""}`;
const ruleLine = (r: { text: string; reason: string }) => `${r.text}${r.reason ? ` (${r.reason})` : ""}`;
const DAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** A lane as sections of short lines, the same shape for a locked lane and a proposed one so the two can be compared line by line. */
export function laneSections(l: Lane, spaceName?: (id: string) => string | null | undefined): Section[] {
  return [
    { section: "Purpose", lines: l.purpose ? [l.purpose] : [] },
    { section: "Why", lines: l.why ? [l.why] : [] },
    { section: "Workspaces", lines: l.workspaces },
    { section: "Space", lines: l.space_id ? [spaceName?.(l.space_id) || l.space_id] : [] },
    { section: "Allowed actions", lines: l.allowed_actions },
    { section: "Highest stage", lines: l.max_stage ? [l.max_stage] : [] },
    { section: "No rules", lines: l.no.map(noLine) },
    { section: "Yes rules", lines: l.yes.map((y) => `${y.kind.replace("_", " ")}: ${y.values.join(", ")}`) },
    { section: "Walk away", lines: l.walk_away.map(ruleLine) },
    { section: "Also needs the owner", lines: l.needs_owner.map((k) => NEEDS_LABEL[k]) },
    { section: "Tender", lines: [...l.tender.criteria, ...(l.tender.max_value !== null ? [`Value limit ${l.tender.max_value}`] : [])] },
    { section: "Caps", lines: l.caps.deals_per_day !== null ? [`${l.caps.deals_per_day} new deals a day`] : [] },
    { section: "Routines", lines: l.routines.map((r) => `${r.label || r.kind}: ${r.target} per ${r.period}, ${r.days.map((d) => DAY[d - 1]).join(" ")}${r.cap !== null ? `, cap ${r.cap}` : ""} [${r.kind}]`) },
  ];
}

export function floorSections(f: Floor): Section[] {
  return [
    { section: "Intent", lines: f.intent.map((i) => `${i.line}${i.example ? ` (for example: ${i.example})` : ""}`) },
    { section: "No", lines: f.no.map(noLine) },
    { section: "Walk away", lines: f.walk_away.map(ruleLine) },
    { section: "Needs the owner", lines: f.needs_owner.map((k) => NEEDS_LABEL[k]) },
    { section: "Do not contact", lines: f.do_not_contact.map((s) => `${s.name}${s.until ? ` until ${s.until}` : ""}${s.reason ? ` (${s.reason})` : ""}`) },
  ];
}

/** What a proposal removes and adds, section by section. A section that does not change is left out. */
export function diffSections(before: Section[], after: Section[]): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const a of after) {
    const b = before.find((s) => s.section === a.section)?.lines ?? [];
    const removed = b.filter((x) => !a.lines.includes(x));
    const added = a.lines.filter((x) => !b.includes(x));
    if (removed.length || added.length) rows.push({ section: a.section, removed, added });
  }
  return rows;
}

/** What one bot may know about a sibling's locked lane: who it is and what it covers, not its walk-away lines or tender criteria. */
export function laneSummary(l: Lane, version: number) {
  return {
    locked: version > 0,
    lane_version: version,
    purpose: l.purpose,
    why: l.why,
    workspaces: l.workspaces,
    allowed_actions: l.allowed_actions,
    max_stage: l.max_stage,
    yes: l.yes,
    caps: l.caps,
    routines: l.routines.map((r) => ({ id: r.id, kind: r.kind, label: r.label, target: r.target, period: r.period, days: r.days, cap: r.cap })),
  };
}

/** What a bot is told when it writes before the owner has locked its lane. */
export const LANE_NOT_LOCKED = "Lane not locked yet: The owner has to lock this bot's lane before it can write. Propose one with POST /api/lane/proposals and read GET /api/me for its status.";

export type LaneStatus = { locked: boolean; version: number; pending: { id: string; proposed_at: string } | null; floor_suggestions_pending: number; last_rejected: { id: string; kind: string; note: string; decided_at: string } | null };

/** The endpoints a bot uses to write its lane and to see its siblings. One list, used in the prompt block and in GET /api/me. */
export const BOT_ENDPOINTS = [
  { method: "GET", path: "/api/me", what: "Read this at the start of every run: your lane, the floor, versions and your proposal status." },
  { method: "POST", path: "/api/lane/proposals", what: 'Propose your lane or an amendment: {"lane": {only the parts that change}, "reason": "one sentence"}. Nothing takes effect until the owner locks it.' },
  { method: "GET", path: "/api/lane/proposals", what: "Your proposals with their status (pending, locked, rejected) and the owner's notes." },
  { method: "POST", path: "/api/floor/proposals", what: 'Suggest a change to a workspace floor: {"workspace": "harbor", "floor": {intent, no, walk_away or do_not_contact}, "reason": "..."}. Only the owner can accept it.' },
  { method: "GET", path: "/api/bots", what: "Read-only: your sibling bots with name, purpose and locked lane summary." },
  { method: "GET", path: "/api/rota?ws=harbor", what: "Read-only: the rota of every bot of your owner in a workspace you are bound to." },
  { method: "POST", path: "/api/activity", what: "Report work done outside Kritt, with references (Gmail ids, URLs, file paths)." },
  { method: "POST", path: "/api/mandate/check", what: "Ask before an action; it answers go, no go, prepare only or needs the owner." },
  { method: "GET", path: "/api/crm/:ws/deals", what: "Read-only board. Each deal includes workstreams and workstream_history." },
  { method: "GET", path: "/api/crm/:ws/deals/:id", what: "Read-only one deal, including workstreams and workstream_history." },
  { method: "GET", path: "/api/crm/:ws/deals/:id/workstreams", what: "Read-only workstreams on one deal (workstreams, open_count, next_due). A bot does not see proposals and cannot write." },
  { method: "GET", path: "/api/crm/:ws/deals/:id/history", what: "Read-only account history. A bot sees the workstream log only. Optional ?kind=workstream|meeting|event." },
] as const;

/** The lines of the prompt block about the lane's status and the endpoints. */
export function proposalPromptLines(status: LaneStatus): string[] {
  const state = status.locked
    ? `Your lane is locked at version ${status.version}. Only the locked version is used.`
    : "Your lane is NOT LOCKED YET. You can read and propose, but every write is refused with 'lane not locked yet' until the owner locks it. Write your lane now with POST /api/lane/proposals.";
  const lines = [state];
  if (status.pending) lines.push(`You have a pending proposal (${status.pending.id}). Wait for the owner; do not send the same one again.`);
  if (status.last_rejected) lines.push(`The owner rejected proposal ${status.last_rejected.id}: ${status.last_rejected.note || "no note"}. Read GET /api/lane/proposals, fix it and propose again.`);
  lines.push("How to use Kritt as this bot:", ...BOT_ENDPOINTS.map((e) => `- ${e.method} ${e.path}: ${e.what}`));
  return lines;
}
