/**
 * Storage for Prep Studio's karaoke scripts and rehearsals. Scripts are versioned per case. A rehearsal owns a practice board
 * (boards.rehearsal_case_id) and its turns. Every read goes through the case owner or the rehearsal owner. Text is never logged.
 */
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";
import { HttpError } from "./store.ts";

export const REHEARSE_SCHEMA = `
CREATE TABLE IF NOT EXISTS case_scripts (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  json TEXT NOT NULL,
  case_version INTEGER NOT NULL DEFAULT 0,
  input_key TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (case_id, version)
);
CREATE TABLE IF NOT EXISTS rehearsals (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  board_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  language TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  stakeholder_ids TEXT NOT NULL,
  start_segment TEXT NOT NULL DEFAULT '',
  case_version INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',
  scorecard TEXT,
  cost_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS rehearsals_case ON rehearsals(case_id);
CREATE TABLE IF NOT EXISTS rehearsal_turns (
  id TEXT PRIMARY KEY,
  rehearsal_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  speaker TEXT NOT NULL,
  text TEXT NOT NULL,
  objections TEXT NOT NULL DEFAULT '[]',
  autoplay INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (rehearsal_id, seq)
);
`;

const now = () => new Date().toISOString();

export type ScriptRow = { id: string; case_id: string; version: number; script: unknown; case_version: number; input_key: string; created_by: string; created_at: string };

export class ScriptStore {
  constructor(private db: DatabaseSync) {}

  versions(caseId: string): { version: number; created_by: string; created_at: string; case_version: number }[] {
    return (this.db.prepare("SELECT version, created_by, created_at, case_version FROM case_scripts WHERE case_id = ? ORDER BY version DESC").all(caseId) as { version: number; created_by: string; created_at: string; case_version: number }[]).map((r) => ({ ...r, version: Number(r.version), case_version: Number(r.case_version) }));
  }

  get(caseId: string, version?: number): ScriptRow | null {
    const row = (version
      ? this.db.prepare("SELECT * FROM case_scripts WHERE case_id = ? AND version = ?").get(caseId, version)
      : this.db.prepare("SELECT * FROM case_scripts WHERE case_id = ? ORDER BY version DESC LIMIT 1").get(caseId)) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { id: String(row.id), case_id: String(row.case_id), version: Number(row.version), script: JSON.parse(String(row.json)), case_version: Number(row.case_version), input_key: String(row.input_key), created_by: String(row.created_by), created_at: String(row.created_at) };
  }

  /** Appends a version. With `base` it must be the newest one, so two tabs cannot overwrite each other silently. */
  save(caseId: string, script: unknown, createdBy: string, caseVersion: number, inputKey = "", base?: number): ScriptRow {
    const latest = this.versions(caseId)[0]?.version ?? 0;
    if (base !== undefined && base !== latest) throw new HttpError(409, "A newer version of this script exists. Reload before saving.");
    const version = latest + 1;
    this.db.prepare("INSERT INTO case_scripts (id, case_id, version, json, case_version, input_key, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(nid("csc"), caseId, version, JSON.stringify(script), caseVersion, inputKey, createdBy, now());
    return this.get(caseId, version)!;
  }
}

export type RehearsalRow = {
  id: string; case_id: string; owner_id: string; board_id: string; session_id: string; language: string; difficulty: string;
  stakeholder_ids: string[]; start_segment: string; case_version: number; status: "running" | "ended"; scorecard: unknown | null; cost_usd: number; created_at: string; ended_at: string | null;
};
export type TurnRow = { seq: number; role: "seller" | "prospect"; speaker: string; text: string; objections: string[]; autoplay: boolean; created_at: string };

const toRehearsal = (r: Record<string, unknown>): RehearsalRow => ({
  id: String(r.id), case_id: String(r.case_id), owner_id: String(r.owner_id), board_id: String(r.board_id), session_id: String(r.session_id), language: String(r.language), difficulty: String(r.difficulty),
  stakeholder_ids: JSON.parse(String(r.stakeholder_ids)) as string[], start_segment: String(r.start_segment ?? ""), case_version: Number(r.case_version), status: r.status === "ended" ? "ended" : "running",
  scorecard: r.scorecard ? JSON.parse(String(r.scorecard)) : null, cost_usd: Number(r.cost_usd), created_at: String(r.created_at), ended_at: r.ended_at ? String(r.ended_at) : null,
});

export class RehearsalStore {
  constructor(private db: DatabaseSync) {}

  create(i: { case_id: string; owner_id: string; board_id: string; session_id: string; language: string; difficulty: string; stakeholder_ids: string[]; start_segment: string; case_version: number }): RehearsalRow {
    const id = nid("reh");
    this.db.prepare("INSERT INTO rehearsals (id, case_id, owner_id, board_id, session_id, language, difficulty, stakeholder_ids, start_segment, case_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, i.case_id, i.owner_id, i.board_id, i.session_id, i.language, i.difficulty, JSON.stringify(i.stakeholder_ids), i.start_segment, i.case_version, now());
    return this.get(i.owner_id, id);
  }

  /** The rehearsal if this user owns it. Anything else is a 404. */
  get(ownerId: string, id: string): RehearsalRow {
    const row = this.db.prepare("SELECT * FROM rehearsals WHERE id = ? AND owner_id = ?").get(id, ownerId) as Record<string, unknown> | undefined;
    if (!row) throw new HttpError(404, "Rehearsal not found");
    return toRehearsal(row);
  }

  forCase(ownerId: string, caseId: string): RehearsalRow[] {
    return (this.db.prepare("SELECT * FROM rehearsals WHERE case_id = ? AND owner_id = ? ORDER BY created_at DESC").all(caseId, ownerId) as Record<string, unknown>[]).map(toRehearsal);
  }

  turns(id: string): TurnRow[] {
    return (this.db.prepare("SELECT seq, role, speaker, text, objections, autoplay, created_at FROM rehearsal_turns WHERE rehearsal_id = ? ORDER BY seq").all(id) as Record<string, unknown>[]).map((r) => ({
      seq: Number(r.seq), role: r.role === "seller" ? "seller" : "prospect", speaker: String(r.speaker), text: String(r.text), objections: JSON.parse(String(r.objections)) as string[], autoplay: Number(r.autoplay) === 1, created_at: String(r.created_at),
    }));
  }

  addTurns(id: string, turns: { role: "seller" | "prospect"; speaker: string; text: string; objections?: string[]; autoplay?: boolean }[]): TurnRow[] {
    const first = Number((this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM rehearsal_turns WHERE rehearsal_id = ?").get(id) as { n: number }).n) + 1;
    const insert = this.db.prepare("INSERT INTO rehearsal_turns (id, rehearsal_id, seq, role, speaker, text, objections, autoplay, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    turns.forEach((t, i) => insert.run(nid("rt"), id, first + i, t.role, t.speaker, t.text, JSON.stringify(t.objections ?? []), t.autoplay ? 1 : 0, now()));
    return this.turns(id).filter((t) => t.seq >= first);
  }

  addCost(id: string, usd: number) {
    this.db.prepare("UPDATE rehearsals SET cost_usd = cost_usd + ? WHERE id = ?").run(usd, id);
  }

  finish(id: string, scorecard: unknown) {
    this.db.prepare("UPDATE rehearsals SET status = 'ended', scorecard = ?, ended_at = ? WHERE id = ?").run(JSON.stringify(scorecard), now(), id);
  }

  remove(id: string) {
    this.db.prepare("DELETE FROM rehearsal_turns WHERE rehearsal_id = ?").run(id);
    this.db.prepare("DELETE FROM rehearsals WHERE id = ?").run(id);
  }
}

/** Deletes a case's scripts, rehearsals and turns. Returns the practice board ids; the Store purges those boards. */
export function purgeRehearsalRows(db: DatabaseSync, caseId: string): string[] {
  const rows = db.prepare("SELECT id, board_id FROM rehearsals WHERE case_id = ?").all(caseId) as { id: string; board_id: string }[];
  for (const r of rows) db.prepare("DELETE FROM rehearsal_turns WHERE rehearsal_id = ?").run(r.id);
  db.prepare("DELETE FROM rehearsals WHERE case_id = ?").run(caseId);
  db.prepare("DELETE FROM case_scripts WHERE case_id = ?").run(caseId);
  return rows.map((r) => r.board_id);
}

export function exportRehearsal(db: DatabaseSync, ownerId: string) {
  const reh = db.prepare("SELECT * FROM rehearsals WHERE owner_id = ? ORDER BY created_at").all(ownerId) as Record<string, unknown>[];
  const store = new RehearsalStore(db);
  const scripts = db.prepare("SELECT s.case_id, s.version, s.json, s.created_by, s.created_at FROM case_scripts s JOIN cases c ON c.id = s.case_id WHERE c.owner_id = ? ORDER BY s.case_id, s.version").all(ownerId) as Record<string, unknown>[];
  return {
    rehearsals: reh.map((r) => ({ rehearsal: toRehearsal(r), turns: store.turns(String(r.id)) })),
    scripts: scripts.map((s) => ({ case_id: s.case_id, version: Number(s.version), script: JSON.parse(String(s.json)), created_by: s.created_by, created_at: s.created_at })),
  };
}

export function rehearsalCounts(db: DatabaseSync, ownerId: string): { rehearsals: number; rehearsal_turns: number; case_scripts: number } {
  const one = (sql: string) => Number((db.prepare(sql).get(ownerId) as { n: number }).n);
  return {
    rehearsals: one("SELECT COUNT(*) AS n FROM rehearsals WHERE owner_id = ?"),
    rehearsal_turns: one("SELECT COUNT(*) AS n FROM rehearsal_turns t JOIN rehearsals r ON r.id = t.rehearsal_id WHERE r.owner_id = ?"),
    case_scripts: one("SELECT COUNT(*) AS n FROM case_scripts s JOIN cases c ON c.id = s.case_id WHERE c.owner_id = ?"),
  };
}
