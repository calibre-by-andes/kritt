/**
 * Post-its: the next things to do on a deal, kept by Kritt (never written to Twenty). A deal can carry several live post-its, each
 * with text, an optional due day, a created time and a position; discarding one (the tick) keeps the row as history. Rows are keyed
 * by workspace and opportunity id, so a deal id from the other workspace never reads or writes another workspace's post-it.
 * `created_by` is the seller who wrote it.
 */
import type { DatabaseSync } from "node:sqlite";
import { currentActor } from "./actor.ts";
import { nid } from "./ids.ts";
import { HttpError } from "./store.ts";

export const POSTIT_SCHEMA = `
CREATE TABLE IF NOT EXISTS deal_postits (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  opportunity_id TEXT NOT NULL,
  text TEXT NOT NULL,
  due TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  done_at TEXT,
  done_by TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS deal_postits_deal ON deal_postits(workspace, opportunity_id, created_at);
CREATE INDEX IF NOT EXISTS deal_postits_by ON deal_postits(created_by);
`;

/** Databases made when a deal had one post-it have a unique live index and no position column. Rows are kept as they are. */
export function migratePostits(db: DatabaseSync) {
  const cols = new Set((db.prepare("PRAGMA table_info(deal_postits)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("position")) db.exec("ALTER TABLE deal_postits ADD COLUMN position INTEGER NOT NULL DEFAULT 0");
  db.exec("DROP INDEX IF EXISTS deal_postits_live");
  db.exec("CREATE INDEX IF NOT EXISTS deal_postits_open ON deal_postits(workspace, opportunity_id, position) WHERE done_at IS NULL");
}

export type Postit = { id: string; workspace: string; opportunity_id: string; text: string; due: string | null; created_by: string; created_at: string; updated_at: string; done_at: string | null; done_by: string | null; position: number; created_bot_id?: string | null; escalation_key?: string | null };

export const POSTIT_MAX = 200;
/** Live post-its on one deal. A guard against a runaway client, far above what a seller keeps. */
export const POSTIT_LIVE_MAX = 30;
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** Validates request JSON: short text, optional real day. Throws 400 with a plain message. */
export function parsePostit(raw: unknown): { text: string; due: string | null } {
  const b = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const text = typeof b.text === "string" ? b.text.replace(/\s+/g, " ").trim() : "";
  if (!text) throw new HttpError(400, "Write the next step in a few words.");
  if (text.length > POSTIT_MAX) throw new HttpError(400, `Keep the next step under ${POSTIT_MAX} characters.`);
  const due = typeof b.due === "string" ? b.due.trim() : "";
  if (due && !isDay(due)) throw new HttpError(400, "The due date must be a real day, YYYY-MM-DD.");
  return { text, due: due || null };
}

const nowIso = () => new Date().toISOString();

export class PostitStore {
  constructor(private db: DatabaseSync) {}

  /** The live post-its of every deal in a workspace, for the board. By deal, then position. */
  liveIn(workspace: string): Postit[] {
    return this.db.prepare("SELECT * FROM deal_postits WHERE workspace = ? AND done_at IS NULL ORDER BY opportunity_id, position, created_at, rowid").all(workspace) as Postit[];
  }

  /** The live post-its of one deal in position order. */
  live(workspace: string, opportunityId: string): Postit[] {
    return this.db.prepare("SELECT * FROM deal_postits WHERE workspace = ? AND opportunity_id = ? AND done_at IS NULL ORDER BY position, created_at, rowid").all(workspace, opportunityId) as Postit[];
  }

  /** The live escalation post-it of a deal with this key, if any. The key is the bot and the set of reasons, never the text. */
  liveByKey(workspace: string, opportunityId: string, key: string): Postit | null {
    return (this.db.prepare("SELECT * FROM deal_postits WHERE workspace = ? AND opportunity_id = ? AND escalation_key = ? AND done_at IS NULL").get(workspace, opportunityId, key) as Postit | undefined) ?? null;
  }

  private one(workspace: string, opportunityId: string, id: string): Postit | null {
    return (this.db.prepare("SELECT * FROM deal_postits WHERE id = ? AND workspace = ? AND opportunity_id = ? AND done_at IS NULL").get(id, workspace, opportunityId) as Postit | undefined) ?? null;
  }

  /** Discarded post-its of one deal, newest first. */
  history(workspace: string, opportunityId: string, limit = 50): Postit[] {
    return this.db.prepare("SELECT * FROM deal_postits WHERE workspace = ? AND opportunity_id = ? AND done_at IS NOT NULL ORDER BY done_at DESC, created_at DESC LIMIT ?").all(workspace, opportunityId, limit) as Postit[];
  }

  /** Sticks a new post-it after the others. */
  add(workspace: string, opportunityId: string, userId: string, input: { text: string; due: string | null }, opts: { escalation_key?: string } = {}): Postit {
    const have = this.live(workspace, opportunityId);
    if (have.length >= POSTIT_LIVE_MAX) throw new HttpError(400, `A deal holds at most ${POSTIT_LIVE_MAX} next steps. Tick one off first.`);
    const t = nowIso();
    const id = nid("pi");
    const position = have.reduce((m, p) => Math.max(m, p.position), 0) + 1;
    this.db.prepare("INSERT INTO deal_postits (id, workspace, opportunity_id, text, due, created_by, created_at, updated_at, position, created_bot_id, escalation_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, workspace, opportunityId, input.text, input.due, userId, t, t, position, currentActor()?.bot_id ?? null, opts.escalation_key ?? null);
    return this.one(workspace, opportunityId, id)!;
  }

  /** Edits a live post-it in place. Null when it is not live on this deal. */
  edit(workspace: string, opportunityId: string, id: string, input: { text: string; due: string | null }): Postit | null {
    if (!this.one(workspace, opportunityId, id)) return null;
    this.db.prepare("UPDATE deal_postits SET text = ?, due = ?, updated_at = ? WHERE id = ?").run(input.text, input.due, nowIso(), id);
    return this.one(workspace, opportunityId, id);
  }

  /** The tick: one live post-it becomes history and the others stay. Returns it, or null when it was not live. */
  discard(workspace: string, opportunityId: string, id: string, userId: string): Postit | null {
    const have = this.one(workspace, opportunityId, id);
    if (!have) return null;
    const t = nowIso();
    this.db.prepare("UPDATE deal_postits SET done_at = ?, done_by = ?, updated_at = ? WHERE id = ?").run(t, userId, t, id);
    return { ...have, done_at: t, done_by: userId, updated_at: t };
  }

  /** Puts the named live post-its first, in that order; any live post-it not named keeps its order after them. */
  reorder(workspace: string, opportunityId: string, ids: string[]): Postit[] {
    const have = this.live(workspace, opportunityId);
    const known = new Set(have.map((p) => p.id));
    if (new Set(ids).size !== ids.length || ids.some((i) => !known.has(i))) throw new HttpError(400, "Those next steps are not all live on this deal.");
    const order = [...ids, ...have.map((p) => p.id).filter((i) => !ids.includes(i))];
    const set = this.db.prepare("UPDATE deal_postits SET position = ? WHERE id = ?");
    order.forEach((i, n) => set.run(n + 1, i));
    return this.live(workspace, opportunityId);
  }

  /** The open post-its that some bots wrote, across every workspace, for the rota's escalations and overdue lists. */
  openByBots(botIds: string[]): { id: string; workspace: string; opportunity_id: string; text: string; due: string | null; bot_id: string }[] {
    if (!botIds.length) return [];
    const q = botIds.map(() => "?").join(",");
    return this.db.prepare(`SELECT id, workspace, opportunity_id, text, due, created_bot_id AS bot_id FROM deal_postits WHERE done_at IS NULL AND created_bot_id IN (${q}) ORDER BY due IS NULL, due, created_at`).all(...botIds) as never;
  }

  exportFor(userId: string): Postit[] {
    return this.db.prepare("SELECT * FROM deal_postits WHERE created_by = ? ORDER BY created_at").all(userId) as Postit[];
  }

  deleteFor(userId: string) {
    this.db.prepare("DELETE FROM deal_postits WHERE created_by = ?").run(userId);
  }

  countFor(userId: string): { deal_postits: number } {
    return { deal_postits: Number((this.db.prepare("SELECT COUNT(*) AS n FROM deal_postits WHERE created_by = ?").get(userId) as { n: number }).n) };
  }
}
