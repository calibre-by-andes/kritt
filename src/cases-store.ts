/**
 * Storage for meeting prep cases (Prep Studio): cases, their files (with extracted text) and versioned case models.
 * Every read and write takes the owner id; another seller's case looks like a missing one. Text is never logged.
 */
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";
import { HttpError } from "./store.ts";
import type { SpaceStore } from "./spaces-store.ts";

export const CASES_SCHEMA = `
CREATE TABLE IF NOT EXISTS cases (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workspace TEXT,
  company_id TEXT,
  opportunity_id TEXT,
  title TEXT NOT NULL,
  company_name TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'en',
  use_crm INTEGER NOT NULL DEFAULT 1,
  use_boards INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cases_owner ON cases(owner_id);
CREATE TABLE IF NOT EXISTS case_files (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS case_files_case ON case_files(case_id);
CREATE TABLE IF NOT EXISTS case_models (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (case_id, version)
);
`;

export type CaseRow = {
  id: string;
  owner_id: string;
  workspace: string | null;
  company_id: string | null;
  opportunity_id: string | null;
  title: string;
  company_name: string;
  language: string;
  use_crm: boolean;
  use_boards: boolean;
  /** The space of a prep case that is on no deal. On a deal, the deal's space decides. */
  space_id: string | null;
  created_at: string;
  updated_at: string;
};
export type CaseFileRow = { id: string; case_id: string; filename: string; type: string; size: number; text: string; created_at: string };
export type CaseFileInfo = Omit<CaseFileRow, "text"> & { chars: number };
export type CaseModelRow = { id: string; case_id: string; version: number; model: unknown; created_by: string; created_at: string };

const now = () => new Date().toISOString();
const toCase = (r: Record<string, unknown>): CaseRow => ({ ...(r as unknown as CaseRow), use_crm: Boolean(r.use_crm), use_boards: Boolean(r.use_boards) });

export class CaseStore {
  /** Set by the Store: removes what hangs off a case outside this file (scripts, rehearsals and their practice boards). */
  onPurge?: (caseId: string) => void;
  /** Set by the Store: runs after a case is created (a case a bot creates is owned by that bot). */
  afterCreate?: (c: CaseRow) => void;
  /** Set by the Store: the space rule (src/spaces-store.ts). Unset, only the owner reaches a case. */
  access?: SpaceStore;
  constructor(private db: DatabaseSync) {}

  create(ownerId: string, input: { workspace: string | null; company_id: string | null; opportunity_id: string | null; title: string; company_name: string; language: string; space_id?: string | null }): CaseRow {
    const id = nid("case");
    const t = now();
    this.db
      .prepare("INSERT INTO cases (id, owner_id, workspace, company_id, opportunity_id, title, company_name, language, space_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, ownerId, input.workspace, input.company_id, input.opportunity_id, input.title, input.company_name, input.language, input.space_id ?? this.stampFor(input.workspace, input.opportunity_id), t, t);
    const made = this.forOwner(ownerId, id);
    this.afterCreate?.(made);
    return made;
  }

  /** The space a new case is stamped with: its deal's space, else its workspace's default. Null for a case with no workspace. */
  private stampFor(workspace: string | null, opportunityId: string | null): string | null {
    if (!workspace || !this.access) return null;
    return opportunityId ? this.access.dealSpaceId(workspace, opportunityId) : this.access.defaultFor(workspace)?.id ?? null;
  }

  private may(userId: string, c: CaseRow, mode?: "read" | "write"): boolean {
    return this.access ? this.access.mayRow(userId, { owner_id: c.owner_id, workspace: c.workspace, opportunity_id: c.opportunity_id, space_id: c.space_id }, mode) : c.owner_id === userId;
  }

  /** The case if this user may reach it: they own it, or it sits in a space they belong to (the owner reaches every space). Anything else is a 404, so ids cannot be probed. */
  forOwner(ownerId: string, id: string): CaseRow {
    const row = this.db.prepare("SELECT * FROM cases WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    const c = row ? toCase(row) : null;
    if (!c || !this.may(ownerId, c)) throw new HttpError(404, "Case not found");
    return c;
  }

  list(ownerId: string, filter: { workspace?: string; opportunity_id?: string } = {}): CaseRow[] {
    const others = this.access?.seesOthers(ownerId) ?? false;
    const rows = (others ? this.db.prepare("SELECT * FROM cases ORDER BY updated_at DESC").all() : this.db.prepare("SELECT * FROM cases WHERE owner_id = ? ORDER BY updated_at DESC").all(ownerId)) as Record<string, unknown>[];
    return rows
      .map(toCase)
      .filter((c) => (!filter.workspace || c.workspace === filter.workspace) && (!filter.opportunity_id || c.opportunity_id === filter.opportunity_id))
      .filter((c) => !others || this.may(ownerId, c, "read"));
  }

  update(ownerId: string, id: string, patch: Partial<Pick<CaseRow, "title" | "language" | "use_crm" | "use_boards">>): CaseRow {
    const c = this.forOwner(ownerId, id);
    this.db
      .prepare("UPDATE cases SET title = ?, language = ?, use_crm = ?, use_boards = ?, updated_at = ? WHERE id = ?")
      .run(patch.title ?? c.title, patch.language ?? c.language, (patch.use_crm ?? c.use_crm) ? 1 : 0, (patch.use_boards ?? c.use_boards) ? 1 : 0, now(), id);
    return this.forOwner(ownerId, id);
  }

  /** Set or clear the deal link. Callers check the workspace wall first. */
  setLink(id: string, link: { workspace: string | null; company_id: string | null; opportunity_id: string | null; company_name: string }) {
    this.db.prepare("UPDATE cases SET workspace = ?, company_id = ?, opportunity_id = ?, company_name = ?, updated_at = ? WHERE id = ?").run(link.workspace, link.company_id, link.opportunity_id, link.company_name, now(), id);
    // Linked to a deal, the case takes the deal's space; unlinked, it keeps its stamp (or its workspace's default).
    if (link.workspace && link.opportunity_id) this.db.prepare("UPDATE cases SET space_id = ? WHERE id = ?").run(this.stampFor(link.workspace, link.opportunity_id), id);
    else if (link.workspace) this.db.prepare("UPDATE cases SET space_id = COALESCE(space_id, ?) WHERE id = ?").run(this.stampFor(link.workspace, null), id);
    const heldIds = this.access?.sharedOwnerIds() ?? [];
    const held = heldIds.length ? heldIds.map(() => "?").join(",") : "NULL";
    // Keep the one-case-per-deal link right: the prep case follows its deal, or goes standalone when the deal has no case yet.
    // The deal case is the owner's, or one held by a person working in a space (the deal's space is the same for both).
    this.db
      .prepare(
        `UPDATE cases SET deal_case_id = (SELECT d.id FROM deal_cases d WHERE d.workspace = cases.workspace AND d.opportunity_id = cases.opportunity_id
           AND (d.owner_id = cases.owner_id OR (cases.owner_id IN (${held}) AND d.owner_id IN (${held})))) WHERE id = ?`,
      )
      .run(...heldIds, ...heldIds, id);
  }

  /** How many cases (any owner) are linked to this deal. */
  countOnDeal(workspace: string, opportunityId: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM cases WHERE workspace = ? AND opportunity_id = ?").get(workspace, opportunityId) as { n: number }).n;
  }

  touch(id: string) {
    this.db.prepare("UPDATE cases SET updated_at = ? WHERE id = ?").run(now(), id);
  }

  remove(ownerId: string, id: string) {
    this.forOwner(ownerId, id);
    this.purge(id);
  }

  private purge(id: string) {
    this.onPurge?.(id);
    this.db.prepare("DELETE FROM case_models WHERE case_id = ?").run(id);
    this.db.prepare("DELETE FROM case_files WHERE case_id = ?").run(id);
    this.db.prepare("DELETE FROM cases WHERE id = ?").run(id);
  }

  // ---- files ----

  files(caseId: string): CaseFileInfo[] {
    const rows = this.db.prepare("SELECT id, case_id, filename, type, size, length(text) AS chars, created_at FROM case_files WHERE case_id = ? ORDER BY created_at, rowid").all(caseId) as (Omit<CaseFileRow, "text"> & { chars: number })[];
    return rows.map((r) => ({ ...r, size: Number(r.size), chars: Number(r.chars) }));
  }

  filesWithText(caseId: string): CaseFileRow[] {
    return this.db.prepare("SELECT * FROM case_files WHERE case_id = ? ORDER BY created_at, rowid").all(caseId) as CaseFileRow[];
  }

  usage(caseId: string): { files: number; bytes: number; chars: number } {
    const r = this.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes, COALESCE(SUM(length(text)), 0) AS chars FROM case_files WHERE case_id = ?").get(caseId) as { n: number; bytes: number; chars: number };
    return { files: Number(r.n), bytes: Number(r.bytes), chars: Number(r.chars) };
  }

  addFile(caseId: string, f: { filename: string; type: string; size: number; text: string }): CaseFileInfo {
    const id = nid("cf");
    this.db.prepare("INSERT INTO case_files (id, case_id, filename, type, size, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, caseId, f.filename, f.type, f.size, f.text, now());
    this.touch(caseId);
    return this.files(caseId).find((x) => x.id === id)!;
  }

  removeFile(caseId: string, fileId: string): boolean {
    const r = this.db.prepare("DELETE FROM case_files WHERE id = ? AND case_id = ?").run(fileId, caseId);
    if (Number(r.changes)) this.touch(caseId);
    return Number(r.changes) > 0;
  }

  // ---- models ----

  versions(caseId: string): { version: number; created_by: string; created_at: string }[] {
    return (this.db.prepare("SELECT version, created_by, created_at FROM case_models WHERE case_id = ? ORDER BY version DESC").all(caseId) as { version: number; created_by: string; created_at: string }[]).map((r) => ({ ...r, version: Number(r.version) }));
  }

  model(caseId: string, version?: number): CaseModelRow | null {
    const row = (version
      ? this.db.prepare("SELECT * FROM case_models WHERE case_id = ? AND version = ?").get(caseId, version)
      : this.db.prepare("SELECT * FROM case_models WHERE case_id = ? ORDER BY version DESC LIMIT 1").get(caseId)) as { id: string; case_id: string; version: number; json: string; created_by: string; created_at: string } | undefined;
    if (!row) return null;
    return { id: row.id, case_id: row.case_id, version: Number(row.version), model: JSON.parse(row.json), created_by: row.created_by, created_at: row.created_at };
  }

  /** Appends a version. When `baseVersion` is given it must be the latest one, so two tabs cannot overwrite each other silently. */
  saveModel(caseId: string, model: unknown, createdBy: string, baseVersion?: number): CaseModelRow {
    const latest = this.versions(caseId)[0]?.version ?? 0;
    if (baseVersion !== undefined && baseVersion !== latest) throw new HttpError(409, "A newer version of this case exists. Reload before saving.");
    const version = latest + 1;
    this.db.prepare("INSERT INTO case_models (id, case_id, version, json, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(nid("cm"), caseId, version, JSON.stringify(model), createdBy, now());
    this.touch(caseId);
    return this.model(caseId, version)!;
  }

  // ---- user-wide: export, delete, counts ----

  /** Only the rows this person owns: for export, delete and counts, never the widened list(). */
  listOwn(ownerId: string): CaseRow[] {
    return (this.db.prepare("SELECT * FROM cases WHERE owner_id = ? ORDER BY updated_at DESC").all(ownerId) as Record<string, unknown>[]).map(toCase);
  }

  exportFor(ownerId: string) {
    return this.listOwn(ownerId).map((c) => ({
      case: c,
      files: this.filesWithText(c.id),
      models: (this.db.prepare("SELECT version, json, created_by, created_at FROM case_models WHERE case_id = ? ORDER BY version").all(c.id) as { version: number; json: string; created_by: string; created_at: string }[]).map((m) => ({ version: Number(m.version), model: JSON.parse(m.json), created_by: m.created_by, created_at: m.created_at })),
    }));
  }

  deleteFor(ownerId: string) {
    for (const c of this.listOwn(ownerId)) this.purge(c.id);
  }

  countFor(ownerId: string): { cases: number; case_files: number; case_models: number } {
    const one = (sql: string) => Number((this.db.prepare(sql).get(ownerId) as { n: number }).n);
    return {
      cases: one("SELECT COUNT(*) AS n FROM cases WHERE owner_id = ?"),
      case_files: one("SELECT COUNT(*) AS n FROM case_files f JOIN cases c ON c.id = f.case_id WHERE c.owner_id = ?"),
      case_models: one("SELECT COUNT(*) AS n FROM case_models m JOIN cases c ON c.id = m.case_id WHERE c.owner_id = ?"),
    };
  }
}
