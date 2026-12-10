/**
 * The "What we sell" profile per CRM workspace, versioned. Every save is a new row; a restore copies an old row forward as a new
 * version, so the history only grows. Also which offerings a deal case has in play (empty means all).
 * The profile belongs to the workspace, not to a seller: it is the company's own description of what it sells.
 */
import type { DatabaseSync } from "node:sqlite";
import { syncWalkAway, walkAwayTexts } from "./mandate-store.ts";
import { emptyProfile, validateProfile, type SellProfile } from "./sell-profile.ts";
import { HttpError } from "./store.ts";

export const SELL_PROFILE_SCHEMA = `
CREATE TABLE IF NOT EXISTS sell_profile (
  workspace TEXT NOT NULL,
  version INTEGER NOT NULL,
  json TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  PRIMARY KEY (workspace, version)
);
CREATE TABLE IF NOT EXISTS deal_case_offerings (
  deal_case_id TEXT PRIMARY KEY,
  ids_json TEXT NOT NULL
);
`;

export type SellProfileRow = { workspace: string; version: number; profile: SellProfile; note: string; created_at: string; created_by: string };
export type SellProfileVersion = { version: number; note: string; created_at: string; created_by: string };

type Raw = { workspace: string; version: number; json: string; note: string; created_at: string; created_by: string };
const now = () => new Date().toISOString();

export class SellProfileStore {
  constructor(private db: DatabaseSync) {}

  /** The hard lines of a workspace: the walk-away list of its mandate. Older profile rows carry their own until a mandate exists. */
  hardLines(workspace: string, own: string[] = []): string[] {
    return walkAwayTexts(this.db, workspace) ?? own;
  }

  /** Only the current version reads its hard lines from the mandate. An older version keeps the lines it was saved with. */
  private row(r: Raw, current: boolean): SellProfileRow {
    const profile = JSON.parse(r.json) as SellProfile;
    profile.hard_lines = current ? this.hardLines(r.workspace, profile.hard_lines ?? []) : (profile.hard_lines ?? []);
    return { workspace: r.workspace, version: Number(r.version), profile, note: r.note, created_at: r.created_at, created_by: r.created_by };
  }

  latest(workspace: string): SellProfileRow | null {
    const r = this.db.prepare("SELECT * FROM sell_profile WHERE workspace = ? ORDER BY version DESC LIMIT 1").get(workspace) as Raw | undefined;
    return r ? this.row(r, true) : null;
  }

  get(workspace: string, version: number): SellProfileRow | null {
    const r = this.db.prepare("SELECT * FROM sell_profile WHERE workspace = ? AND version = ?").get(workspace, version) as Raw | undefined;
    if (!r) return null;
    return this.row(r, Number(r.version) === (this.latest(workspace)?.version ?? -1));
  }

  versions(workspace: string): SellProfileVersion[] {
    return (this.db.prepare("SELECT version, note, created_at, created_by FROM sell_profile WHERE workspace = ? ORDER BY version DESC").all(workspace) as SellProfileVersion[]).map((v) => ({ ...v, version: Number(v.version) }));
  }

  /** Saves a checked profile as the next version. */
  save(workspace: string, profile: SellProfile, by: string, note = ""): SellProfileRow {
    const version = (this.latest(workspace)?.version ?? 0) + 1;
    // The current hard lines are the mandate's walk-away list. The row keeps the lines it was saved with, so history can restore them.
    syncWalkAway(this.db, workspace, profile.hard_lines, by);
    this.db.prepare("INSERT INTO sell_profile (workspace, version, json, note, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)").run(workspace, version, JSON.stringify(profile), note.slice(0, 200), now(), by);
    return this.latest(workspace)!;
  }

  /** An old version becomes the newest one. The old row stays as it was. */
  restore(workspace: string, version: number, by: string): SellProfileRow {
    const old = this.get(workspace, version);
    if (!old) throw new HttpError(404, "Version not found");
    return this.save(workspace, validateProfile(old.profile), by, `Restored from version ${version}`);
  }

  /** What a meeting or a build reads for a workspace: the latest profile and the offerings the deal case has in play. Null when none is saved. */
  contextFor(workspace: string | null | undefined, dealCaseId?: string | null): { profile: SellProfile; offeringIds: string[] } | null {
    if (!workspace) return null;
    const row = this.latest(workspace);
    if (!row) {
      // No profile yet, but the mandate's walk-away lines still apply.
      const lines = this.hardLines(workspace);
      return lines.length ? { profile: { ...emptyProfile(), hard_lines: lines }, offeringIds: dealCaseId ? this.offeringIds(dealCaseId) : [] } : null;
    }
    return { profile: row.profile, offeringIds: dealCaseId ? this.offeringIds(dealCaseId) : [] };
  }

  // ---- offerings in play on a deal case ----

  offeringIds(dealCaseId: string): string[] {
    const r = this.db.prepare("SELECT ids_json FROM deal_case_offerings WHERE deal_case_id = ?").get(dealCaseId) as { ids_json: string } | undefined;
    if (!r) return [];
    try {
      const v = JSON.parse(r.ids_json);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  setOfferingIds(dealCaseId: string, ids: string[]) {
    if (!ids.length) this.db.prepare("DELETE FROM deal_case_offerings WHERE deal_case_id = ?").run(dealCaseId);
    else this.db.prepare("INSERT INTO deal_case_offerings (deal_case_id, ids_json) VALUES (?, ?) ON CONFLICT(deal_case_id) DO UPDATE SET ids_json = excluded.ids_json").run(dealCaseId, JSON.stringify(ids));
  }

  clearOfferings(dealCaseId: string) {
    this.db.prepare("DELETE FROM deal_case_offerings WHERE deal_case_id = ?").run(dealCaseId);
  }
}
