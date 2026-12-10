/**
 * Storage for the seller mandate: the floor per workspace and the lane per bot, both versioned like "What we sell" (every save is a new
 * row, a restore copies an old row forward), and the log of every check a bot asked for. The floor belongs to the workspace; a lane
 * belongs to one bot and so to one person. The walk-away list of the floor is where the "What we sell" hard lines live now.
 */
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";
import { emptyFloor, emptyLane, validateFloor, validateLane, type Decision, type Facts, type Floor, type Lane, type Reason } from "./mandate.ts";
import { HttpError } from "./store.ts";

export const MANDATE_SCHEMA = `
CREATE TABLE IF NOT EXISTS mandate (
  workspace TEXT NOT NULL,
  version INTEGER NOT NULL,
  json TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  PRIMARY KEY (workspace, version)
);
CREATE TABLE IF NOT EXISTS bot_lanes (
  bot_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  json TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  PRIMARY KEY (bot_id, version)
);
CREATE TABLE IF NOT EXISTS mandate_checks (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  at TEXT NOT NULL,
  workspace TEXT NOT NULL,
  action TEXT NOT NULL,
  decision TEXT NOT NULL,
  floor_version INTEGER NOT NULL,
  lane_version INTEGER NOT NULL,
  facts_json TEXT NOT NULL,
  reasons_json TEXT NOT NULL,
  deal_id TEXT,
  postit_id TEXT
);
CREATE INDEX IF NOT EXISTS mandate_checks_bot ON mandate_checks(bot_id, at);
`;

type Raw = { version: number; json: string; note: string; created_at: string; created_by: string };
export type Versioned<T> = { version: number; value: T; note: string; created_at: string | null; created_by: string | null };
export type VersionInfo = { version: number; note: string; created_at: string; created_by: string };
export type CheckRow = { id: string; bot_id: string; at: string; workspace: string; action: string; decision: Decision; floor_version: number; lane_version: number; facts: Facts; reasons: Reason[]; deal_id: string | null; postit_id: string | null };

const now = () => new Date().toISOString();

/** The walk-away lines of a workspace's mandate as text, or null when it has no mandate. What the profile reads as its hard lines. */
export function walkAwayTexts(db: DatabaseSync, workspace: string): string[] | null {
  const r = db.prepare("SELECT json FROM mandate WHERE workspace = ? ORDER BY version DESC LIMIT 1").get(workspace) as { json: string } | undefined;
  if (!r) return null;
  try {
    return ((JSON.parse(r.json) as Floor).walk_away ?? []).map((w) => w.text);
  } catch {
    return null;
  }
}

/** Makes the walk-away list say exactly `texts`, keeping the reason of every line that stays. A new version only when something changed. */
export function syncWalkAway(db: DatabaseSync, workspace: string, texts: string[], by: string, note = "Hard lines from What we sell") {
  const store = new MandateStore(db);
  const current = store.floor(workspace);
  const have = current.value.walk_away;
  if (have.length === texts.length && have.every((w, i) => w.text === texts[i])) return;
  if (!current.version && !texts.length) return;
  const walk_away = texts.map((text) => ({ text, reason: have.find((w) => w.text === text)?.reason ?? "" }));
  store.saveFloor(workspace, validateFloor({ ...current.value, walk_away }), by, note);
}

/** Workspaces that have hard lines in "What we sell" and no mandate yet get a first mandate holding them. Run once at start; harmless to repeat. */
export function migrateHardLines(db: DatabaseSync) {
  const rows = db.prepare("SELECT workspace, json FROM sell_profile s WHERE version = (SELECT MAX(version) FROM sell_profile WHERE workspace = s.workspace)").all() as { workspace: string; json: string }[];
  for (const r of rows) {
    if (db.prepare("SELECT 1 FROM mandate WHERE workspace = ? LIMIT 1").get(r.workspace)) continue;
    let lines: string[] = [];
    try {
      lines = ((JSON.parse(r.json) as { hard_lines?: unknown }).hard_lines as unknown[] | undefined)?.filter((x): x is string => typeof x === "string" && x.trim() !== "") ?? [];
    } catch {
      /* an unreadable profile row has nothing to move */
    }
    if (lines.length) syncWalkAway(db, r.workspace, lines, "migration", "Hard lines moved from What we sell");
  }
}

export class MandateStore {
  constructor(private db: DatabaseSync) {}

  // ---- the floor, per workspace ----

  private floorRow(r: Raw | undefined): Versioned<Floor> {
    if (!r) return { version: 0, value: emptyFloor(), note: "", created_at: null, created_by: null };
    return { version: Number(r.version), value: validateFloor(JSON.parse(r.json)), note: r.note, created_at: r.created_at, created_by: r.created_by };
  }
  floor(workspace: string): Versioned<Floor> {
    return this.floorRow(this.db.prepare("SELECT * FROM mandate WHERE workspace = ? ORDER BY version DESC LIMIT 1").get(workspace) as Raw | undefined);
  }
  floorAt(workspace: string, version: number): Versioned<Floor> | null {
    const r = this.db.prepare("SELECT * FROM mandate WHERE workspace = ? AND version = ?").get(workspace, version) as Raw | undefined;
    return r ? this.floorRow(r) : null;
  }
  floorVersions(workspace: string): VersionInfo[] {
    return (this.db.prepare("SELECT version, note, created_at, created_by FROM mandate WHERE workspace = ? ORDER BY version DESC").all(workspace) as VersionInfo[]).map((v) => ({ ...v, version: Number(v.version) }));
  }
  saveFloor(workspace: string, floor: Floor, by: string, note = ""): Versioned<Floor> {
    const version = this.floor(workspace).version + 1;
    this.db.prepare("INSERT INTO mandate (workspace, version, json, note, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)").run(workspace, version, JSON.stringify(floor), note.slice(0, 200), now(), by);
    return this.floor(workspace);
  }
  restoreFloor(workspace: string, version: number, by: string): Versioned<Floor> {
    const old = this.floorAt(workspace, version);
    if (!old) throw new HttpError(404, "Version not found");
    return this.saveFloor(workspace, old.value, by, `Restored from version ${version}`);
  }

  // ---- the lane, per bot ----

  private laneRow(r: Raw | undefined): Versioned<Lane> {
    if (!r) return { version: 0, value: emptyLane(), note: "", created_at: null, created_by: null };
    return { version: Number(r.version), value: validateLane(JSON.parse(r.json)), note: r.note, created_at: r.created_at, created_by: r.created_by };
  }
  lane(botId: string): Versioned<Lane> {
    return this.laneRow(this.db.prepare("SELECT * FROM bot_lanes WHERE bot_id = ? ORDER BY version DESC LIMIT 1").get(botId) as Raw | undefined);
  }
  laneAt(botId: string, version: number): Versioned<Lane> | null {
    const r = this.db.prepare("SELECT * FROM bot_lanes WHERE bot_id = ? AND version = ?").get(botId, version) as Raw | undefined;
    return r ? this.laneRow(r) : null;
  }
  laneVersions(botId: string): VersionInfo[] {
    return (this.db.prepare("SELECT version, note, created_at, created_by FROM bot_lanes WHERE bot_id = ? ORDER BY version DESC").all(botId) as VersionInfo[]).map((v) => ({ ...v, version: Number(v.version) }));
  }
  saveLane(botId: string, lane: Lane, by: string, note = ""): Versioned<Lane> {
    const version = this.lane(botId).version + 1;
    this.db.prepare("INSERT INTO bot_lanes (bot_id, version, json, note, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)").run(botId, version, JSON.stringify(lane), note.slice(0, 200), now(), by);
    return this.lane(botId);
  }

  // ---- the check log: facts and reasons, never any text a bot wrote ----

  logCheck(c: { bot_id: string; owner_id: string; workspace: string; action: string; decision: Decision; floor_version: number; lane_version: number; facts: Facts; reasons: Reason[]; deal_id: string | null; postit_id: string | null }): string {
    const id = nid("chk");
    this.db
      .prepare("INSERT INTO mandate_checks (id, bot_id, owner_id, at, workspace, action, decision, floor_version, lane_version, facts_json, reasons_json, deal_id, postit_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, c.bot_id, c.owner_id, now(), c.workspace, c.action, c.decision, c.floor_version, c.lane_version, JSON.stringify(c.facts), JSON.stringify(c.reasons), c.deal_id, c.postit_id);
    return id;
  }

  checks(botId: string, limit = 50): CheckRow[] {
    const rows = this.db.prepare("SELECT * FROM mandate_checks WHERE bot_id = ? ORDER BY at DESC, rowid DESC LIMIT ?").all(botId, Math.min(Math.max(limit, 1), 200)) as Record<string, unknown>[];
    return rows.map((r) => ({ id: r.id as string, bot_id: botId, at: r.at as string, workspace: r.workspace as string, action: r.action as string, decision: r.decision as Decision, floor_version: Number(r.floor_version), lane_version: Number(r.lane_version), facts: JSON.parse(r.facts_json as string) as Facts, reasons: JSON.parse(r.reasons_json as string) as Reason[], deal_id: (r.deal_id as string | null) ?? null, postit_id: (r.postit_id as string | null) ?? null }));
  }

  /** How many times a bot made a change of one kind on a given Oslo day, from the change log. */
  countBotOps(botId: string, op: string, day: string, dayOf: (ms: number) => string): number {
    const since = new Date(Date.parse(`${day}T00:00:00Z`) - 36 * 3_600_000).toISOString();
    const rows = this.db.prepare("SELECT created_at FROM change_log WHERE bot_id = ? AND op = ? AND created_at >= ?").all(botId, op, since) as { created_at: string }[];
    return rows.filter((r) => dayOf(Date.parse(r.created_at)) === day).length;
  }

  exportFor(userId: string) {
    return this.db.prepare("SELECT * FROM mandate_checks WHERE owner_id = ? ORDER BY at").all(userId);
  }
  deleteFor(userId: string) {
    const bots = (this.db.prepare("SELECT id FROM bots WHERE owner_id = ?").all(userId) as { id: string }[]).map((b) => b.id);
    for (const id of bots) this.db.prepare("DELETE FROM bot_lanes WHERE bot_id = ?").run(id);
    this.db.prepare("DELETE FROM mandate_checks WHERE owner_id = ?").run(userId);
  }
  countFor(userId: string): { mandate_checks: number } {
    return { mandate_checks: Number((this.db.prepare("SELECT COUNT(*) AS n FROM mandate_checks WHERE owner_id = ?").get(userId) as { n: number }).n) };
  }
}
