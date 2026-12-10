/**
 * Storage for meetings run from inside a Case (docs/ONE-CASE-DESIGN.md, "Running a meeting live"). One row per meeting: a real one sits
 * on a board linked to the deal, a simulated one sits on a practice board owned by a rehearsal and never reaches the CRM or the
 * business case. Every read takes the owner id: another seller's meeting looks like a missing one. Text is never logged.
 */
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";
import { clampSlot, isMeetingType } from "../web/phase-templates.js";
import { HttpError } from "./store.ts";
import { cleanGoal } from "./goal-text.ts";
import type { SpaceStore } from "./spaces-store.ts";

export const LIVE_SCHEMA = `
CREATE TABLE IF NOT EXISTS live_meetings (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  opportunity_id TEXT NOT NULL,
  deal_case_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  board_id TEXT NOT NULL,
  rehearsal_id TEXT,
  prep_case_id TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  summary TEXT,
  created_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS live_meetings_deal ON live_meetings(deal_case_id);
CREATE INDEX IF NOT EXISTS live_meetings_board ON live_meetings(board_id);
-- What the seller corrected on a person in the brief (src/meeting-brief-store.ts). Kept in Kritt only; never written to Twenty.
CREATE TABLE IF NOT EXISTS person_corrections (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  person_ref TEXT NOT NULL,
  deal_id TEXT NOT NULL DEFAULT '',
  field TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS person_corrections_by ON person_corrections(owner_id, workspace);
-- The "Who you're meeting" brief of a meeting (src/meeting-brief.ts): one cached brief per meeting, replaced when the seller refreshes it.
-- One brief per meeting AND per reader: it is built from the reader's own records, so two people who can open the same meeting never share one.
CREATE TABLE IF NOT EXISTS meeting_briefs (
  meeting_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  cache_key TEXT NOT NULL,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (meeting_id, user_id)
);
-- Workshop mode: what the seller did to the projected screen, kept so a restart or a reconnecting window never shows more.
CREATE TABLE IF NOT EXISTS present_controls (
  meeting_id TEXT PRIMARY KEY,
  hidden_json TEXT NOT NULL DEFAULT '[]',
  paused INTEGER NOT NULL DEFAULT 0,
  blank INTEGER NOT NULL DEFAULT 0,
  phase TEXT,
  frozen_json TEXT,
  updated_at TEXT NOT NULL
);
`;

/**
 * Additive columns of live_meetings, added to a database that already holds the table. The columns are checked first, so it runs on every start
 * and on any old database: meeting_type and slot_min (the pulse) and goal (what the seller must leave the meeting with). Existing rows are never rewritten.
 */
export function migrateLive(db: DatabaseSync) {
  const have = new Set((db.prepare("PRAGMA table_info(live_meetings)").all() as { name: string }[]).map((r) => r.name));
  if (!have.has("meeting_type")) db.exec("ALTER TABLE live_meetings ADD COLUMN meeting_type TEXT");
  if (!have.has("slot_min")) db.exec("ALTER TABLE live_meetings ADD COLUMN slot_min INTEGER");
  if (!have.has("goal")) db.exec("ALTER TABLE live_meetings ADD COLUMN goal TEXT");
  // Who wrote the goal: 'owner' when the seller rewrote it on the brief. The brief's hypothesis then reads straight from the goal.
  if (!have.has("goal_source")) db.exec("ALTER TABLE live_meetings ADD COLUMN goal_source TEXT");
  // Who the seller picked as the counterparts of this meeting: a JSON list of {ref, name}, at most 3. The brief follows it (src/meeting-cast.ts).
  if (!have.has("counterparts")) db.exec("ALTER TABLE live_meetings ADD COLUMN counterparts TEXT");
  // meeting_briefs is a disposable cache. An early shape without the per-reader key is dropped and made again; the briefs rebuild on the next open.
  const briefCols = new Set((db.prepare("PRAGMA table_info(meeting_briefs)").all() as { name: string }[]).map((r) => r.name));
  if (briefCols.size && !(briefCols.has("user_id") && briefCols.has("cache_key"))) {
    db.exec("DROP TABLE meeting_briefs");
    db.exec("CREATE TABLE meeting_briefs (meeting_id TEXT NOT NULL, user_id TEXT NOT NULL, cache_key TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (meeting_id, user_id))");
  }
}

export const LIVE_MODES = ["real", "sim"] as const;
export type LiveMode = (typeof LIVE_MODES)[number];

export type LiveRow = {
  id: string;
  owner_id: string;
  workspace: string;
  opportunity_id: string;
  deal_case_id: string;
  mode: LiveMode;
  board_id: string;
  rehearsal_id: string | null;
  prep_case_id: string | null;
  /** The pulse: the meeting's type and slot length. Set when the meeting starts and changeable from the live screen. */
  meeting_type: string;
  slot_min: number;
  /** What the seller must leave the meeting with: one sentence, or null. The coach's next-step target. */
  goal: string | null;
  /** "owner" when the seller wrote the goal on the brief. */
  goal_source?: "owner" | null;
  /** The people the seller picked as who the meeting is with. */
  counterparts?: { ref: string; name: string }[];
  status: "running" | "ended";
  summary: unknown | null;
  created_at: string;
  ended_at: string | null;
};

const parseCounterparts = (raw: unknown): { ref: string; name: string }[] => {
  try {
    const list = raw ? (JSON.parse(String(raw)) as unknown) : [];
    return Array.isArray(list) ? list.filter((x): x is { ref: string; name: string } => Boolean(x) && typeof x.ref === "string" && typeof x.name === "string").slice(0, 3) : [];
  } catch {
    return [];
  }
};
const now = () => new Date().toISOString();
const toRow = (r: Record<string, unknown>): LiveRow => ({
  id: String(r.id),
  owner_id: String(r.owner_id),
  workspace: String(r.workspace),
  opportunity_id: String(r.opportunity_id),
  deal_case_id: String(r.deal_case_id),
  mode: r.mode === "sim" ? "sim" : "real",
  board_id: String(r.board_id),
  rehearsal_id: r.rehearsal_id ? String(r.rehearsal_id) : null,
  prep_case_id: r.prep_case_id ? String(r.prep_case_id) : null,
  meeting_type: isMeetingType(r.meeting_type) ? r.meeting_type : "first",
  slot_min: clampSlot(r.slot_min),
  goal: cleanGoal(r.goal),
  goal_source: r.goal_source === "owner" ? "owner" : null,
  counterparts: parseCounterparts(r.counterparts),
  status: r.status === "ended" ? "ended" : "running",
  summary: r.summary ? JSON.parse(String(r.summary)) : null,
  created_at: String(r.created_at),
  ended_at: r.ended_at ? String(r.ended_at) : null,
});

export class LiveStore {
  /** Set by the Store: the space rule (src/spaces-store.ts). Unset, only the owner reaches a meeting. */
  access?: SpaceStore;
  constructor(private db: DatabaseSync) {}

  /** A live meeting sits in its deal's space (workspace and opportunity_id are always set on it). */
  private may(userId: string, r: LiveRow, mode?: "read" | "write"): boolean {
    return this.access ? this.access.mayRow(userId, { owner_id: r.owner_id, workspace: r.workspace, opportunity_id: r.opportunity_id }, mode) : r.owner_id === userId;
  }
  /** Rows of one query for this person: their own, plus every row in a space they can read when they are an owner or an associate. */
  private see(userId: string, where: string, ...args: unknown[]): LiveRow[] {
    const others = this.access?.seesOthers(userId) ?? false;
    const rows = (others ? this.db.prepare(`SELECT * FROM live_meetings WHERE ${where}`).all(...(args as never[])) : this.db.prepare(`SELECT * FROM live_meetings WHERE owner_id = ? AND ${where}`).all(userId, ...(args as never[]))) as Record<string, unknown>[];
    return rows.map(toRow).filter((r) => !others || this.may(userId, r, "read"));
  }

  create(i: { owner_id: string; workspace: string; opportunity_id: string; deal_case_id: string; mode: LiveMode; board_id: string; rehearsal_id?: string | null; prep_case_id?: string | null; meeting_type?: string; slot_min?: number; goal?: string | null }): LiveRow {
    const id = nid("lv");
    this.db
      .prepare("INSERT INTO live_meetings (id, owner_id, workspace, opportunity_id, deal_case_id, mode, board_id, rehearsal_id, prep_case_id, meeting_type, slot_min, goal, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, i.owner_id, i.workspace, i.opportunity_id, i.deal_case_id, i.mode, i.board_id, i.rehearsal_id ?? null, i.prep_case_id ?? null, isMeetingType(i.meeting_type) ? i.meeting_type : "first", clampSlot(i.slot_min), cleanGoal(i.goal), now());
    return this.get(i.owner_id, id);
  }

  /** The meeting if this user may reach it: they own it, or it is on a deal in a space they belong to. Anything else is a 404. */
  get(ownerId: string, id: string): LiveRow {
    const row = this.db.prepare("SELECT * FROM live_meetings WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    const r = row ? toRow(row) : null;
    if (!r || !this.may(ownerId, r)) throw new HttpError(404, "Meeting not found");
    return r;
  }

  /** The meeting still running on this deal case, if any. */
  running(ownerId: string, dealCaseId: string): LiveRow | null {
    return this.see(ownerId, "deal_case_id = ? AND status = 'running' ORDER BY created_at DESC", dealCaseId)[0] ?? null;
  }

  /** The live meeting that runs a board, if this user owns it. */
  byBoard(ownerId: string, boardId: string): LiveRow | null {
    return this.see(ownerId, "board_id = ? ORDER BY created_at DESC", boardId)[0] ?? null;
  }

  /** Every meeting still running on this deal case, newest first. More than one can exist from before starting a new one ended the old one. */
  open(ownerId: string, dealCaseId: string): LiveRow[] {
    return this.see(ownerId, "deal_case_id = ? AND status = 'running' ORDER BY created_at DESC", dealCaseId);
  }

  forDeal(ownerId: string, dealCaseId: string): LiveRow[] {
    return this.see(ownerId, "deal_case_id = ? ORDER BY created_at DESC", dealCaseId);
  }

  /** Change the meeting's type or slot (the pulse bar's one-click change). */
  setPulse(id: string, p: { meeting_type?: string; slot_min?: number; goal?: string | null }) {
    if (p.goal !== undefined) this.db.prepare("UPDATE live_meetings SET goal = ? WHERE id = ?").run(cleanGoal(p.goal), id);
    if (isMeetingType(p.meeting_type)) this.db.prepare("UPDATE live_meetings SET meeting_type = ? WHERE id = ?").run(p.meeting_type, id);
    if (p.slot_min !== undefined) this.db.prepare("UPDATE live_meetings SET slot_min = ? WHERE id = ?").run(clampSlot(p.slot_min), id);
  }

  /** The goal rewritten by the seller on the brief: the same goal column, marked as the owner's. */
  setGoalByOwner(id: string, goal: string) {
    this.db.prepare("UPDATE live_meetings SET goal = ?, goal_source = 'owner' WHERE id = ?").run(cleanGoal(goal), id);
  }
  /** "owner" when the seller set the goal on the brief, else null. */
  goalSource(id: string): "owner" | null {
    const r = this.db.prepare("SELECT goal_source FROM live_meetings WHERE id = ?").get(id) as { goal_source: string | null } | undefined;
    return r?.goal_source === "owner" ? "owner" : null;
  }

  /** The people the seller picked as who this meeting is with, in pick order. Empty when nothing is picked. */
  counterparts(id: string): { ref: string; name: string }[] {
    const r = this.db.prepare("SELECT counterparts FROM live_meetings WHERE id = ?").get(id) as { counterparts: string | null } | undefined;
    return parseCounterparts(r?.counterparts);
  }
  setCounterparts(id: string, list: { ref: string; name: string }[]) {
    this.db.prepare("UPDATE live_meetings SET counterparts = ? WHERE id = ?").run(list.length ? JSON.stringify(list.slice(0, 3).map((x) => ({ ref: x.ref, name: x.name }))) : null, id);
  }

  finish(id: string, summary: unknown) {
    this.db.prepare("UPDATE live_meetings SET status = 'ended', summary = ?, ended_at = ? WHERE id = ?").run(JSON.stringify(summary), now(), id);
  }

  exportFor(ownerId: string): LiveRow[] {
    return (this.db.prepare("SELECT * FROM live_meetings WHERE owner_id = ? ORDER BY created_at").all(ownerId) as Record<string, unknown>[]).map(toRow);
  }

  deleteFor(ownerId: string) {
    this.db.prepare("DELETE FROM present_controls WHERE meeting_id IN (SELECT id FROM live_meetings WHERE owner_id = ?)").run(ownerId);
    this.db.prepare("DELETE FROM live_meetings WHERE owner_id = ?").run(ownerId);
  }

  countFor(ownerId: string): { live_meetings: number } {
    return { live_meetings: Number((this.db.prepare("SELECT COUNT(*) AS n FROM live_meetings WHERE owner_id = ?").get(ownerId) as { n: number }).n) };
  }
}
