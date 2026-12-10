/**
 * One Case per deal (docs/ONE-CASE-DESIGN.md, step 1). A deal case belongs to one deal in one Twenty workspace and holds the
 * versioned business case. Boards (meetings) and prep cases link to it through `deal_case_id`; a board or prep case without a deal
 * keeps `deal_case_id` null and stays standalone. Every read takes the owner id: another seller's case looks like a missing one.
 */
import type { DatabaseSync } from "node:sqlite";
import { ensureTree, isTreeDoc, legacyView, type CaseTreeDoc } from "./case-tree.ts";
import { nid } from "./ids.ts";
import { HttpError } from "./store.ts";
import type { SpaceStore } from "./spaces-store.ts";

export const DEAL_CASES_SCHEMA = `
CREATE TABLE IF NOT EXISTS deal_cases (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  opportunity_id TEXT NOT NULL,
  company_id TEXT,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace, opportunity_id)
);
CREATE INDEX IF NOT EXISTS deal_cases_owner ON deal_cases(owner_id);
CREATE TABLE IF NOT EXISTS business_case (
  deal_case_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  PRIMARY KEY (deal_case_id, version)
);
CREATE TABLE IF NOT EXISTS meeting_findings (
  board_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  json TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (board_id, hash)
);
`;

export const CREATED_BY = ["migration", "meeting", "user"] as const;
export type CreatedBy = (typeof CREATED_BY)[number];

export type DealCaseRow = { id: string; owner_id: string; workspace: string; opportunity_id: string; company_id: string | null; title: string; space_id?: string | null; created_at: string; updated_at: string };
/** `json` is what readers of the old shape get (a tree document as its compatibility view); `tree` is the same version as a tree. */
export type BusinessCaseRow = { deal_case_id: string; version: number; json: unknown; tree: CaseTreeDoc; created_at: string; created_by: CreatedBy };

const now = () => new Date().toISOString();

/** A board or prep case of this person belongs to a deal case they do not own when someone works in a space: see linkBoards. */

export class DealCaseStore {
  /** Set by the Store: the space rule (src/spaces-store.ts). Unset, only the owner reaches a deal case. */
  access?: SpaceStore;
  constructor(private db: DatabaseSync) {}

  /** The ids of the people whose rows are shared inside spaces, as an SQL list with its bindings. */
  private heldIn(): { sql: string; ids: string[] } {
    const ids = this.access?.sharedOwnerIds() ?? [];
    return { sql: ids.length ? ids.map(() => "?").join(",") : "NULL", ids };
  }

  /** The space rule for one deal case (src/spaces-store.ts mayRow). */
  may(userId: string, c: DealCaseRow, mode?: "read" | "write"): boolean {
    return this.access ? this.access.mayRow(userId, { owner_id: c.owner_id, workspace: c.workspace, opportunity_id: c.opportunity_id, space_id: c.space_id ?? null }, mode) : c.owner_id === userId;
  }

  /** Whether this deal case is held outside a single seller's own data: its owner is held to the space wall, or is an owner of the platform. */
  private shared(ownerId: string): boolean {
    return Boolean(this.access && (this.access.scoped(ownerId) || this.access.isPlatformOwner(ownerId)));
  }

  /** The deal case for a deal, whoever owns it. Callers that serve a seller must check the owner. */
  byDeal(workspace: string, opportunityId: string): DealCaseRow | null {
    return (this.db.prepare("SELECT * FROM deal_cases WHERE workspace = ? AND opportunity_id = ?").get(workspace, opportunityId) as DealCaseRow | undefined) ?? null;
  }

  /** The deal case if this user may reach it: they own it, or it sits in a space they belong to. Anything else is a 404, so ids cannot be probed. */
  forOwner(ownerId: string, id: string): DealCaseRow {
    const row = this.db.prepare("SELECT * FROM deal_cases WHERE id = ?").get(id) as DealCaseRow | undefined;
    if (!row || !this.may(ownerId, row)) throw new HttpError(404, "Case not found");
    return row;
  }

  list(ownerId: string, workspace?: string): DealCaseRow[] {
    const others = this.access?.seesOthers(ownerId) ?? false;
    const rows = (others ? this.db.prepare("SELECT * FROM deal_cases ORDER BY updated_at DESC").all() : this.db.prepare("SELECT * FROM deal_cases WHERE owner_id = ? ORDER BY updated_at DESC").all(ownerId)) as DealCaseRow[];
    return rows.filter((c) => !workspace || c.workspace === workspace).filter((c) => !others || this.may(ownerId, c, "read"));
  }

  /** Finds or creates the case for a deal. A deal case held by another seller is never shared, unless both work in the deal's space: returns null then. */
  ensure(ownerId: string, input: { workspace: string; opportunity_id: string; company_id: string | null; title: string }): { row: DealCaseRow; created: boolean } | null {
    const found = this.byDeal(input.workspace, input.opportunity_id);
    if (found) {
      if (found.owner_id !== ownerId && !(this.shared(found.owner_id) || this.shared(ownerId)) ) return null;
      if (found.owner_id !== ownerId && !this.may(ownerId, found)) return null;
      if (input.company_id && !found.company_id) this.db.prepare("UPDATE deal_cases SET company_id = ? WHERE id = ?").run(input.company_id, found.id);
      return { row: this.byDeal(input.workspace, input.opportunity_id)!, created: false };
    }
    // A viewer, or a person outside the deal's space, never creates the case: that is a write.
    if (this.access && !this.access.mayRow(ownerId, { owner_id: ownerId, workspace: input.workspace, opportunity_id: input.opportunity_id }, "write")) return null;
    const id = nid("dc");
    const t = now();
    this.db
      .prepare("INSERT INTO deal_cases (id, owner_id, workspace, opportunity_id, company_id, title, space_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, ownerId, input.workspace, input.opportunity_id, input.company_id, input.title.slice(0, 200) || "Deal", this.access?.dealSpaceId(input.workspace, input.opportunity_id) ?? null, t, t);
    return { row: this.forOwner(ownerId, id), created: true };
  }

  touch(id: string) {
    this.db.prepare("UPDATE deal_cases SET updated_at = ? WHERE id = ?").run(now(), id);
  }

  // ---- links ----

  /** Links this owner's non-practice boards on the deal to the case. Returns how many boards changed. */
  linkBoards(c: DealCaseRow): number {
    const h = this.heldIn();
    const r = this.db
      .prepare(`UPDATE boards SET deal_case_id = ? WHERE (owner_id = ? OR (? AND owner_id IN (${h.sql}))) AND crm_workspace = ? AND crm_opportunity_id = ? AND rehearsal_case_id IS NULL AND deal_case_id IS NOT ?`)
      .run(c.id, c.owner_id, this.shared(c.owner_id) ? 1 : 0, ...h.ids, c.workspace, c.opportunity_id, c.id);
    return Number(r.changes);
  }

  /** Links this owner's prep cases on the deal to the case. Returns how many changed. */
  linkPrepCases(c: DealCaseRow): number {
    const h = this.heldIn();
    const r = this.db
      .prepare(`UPDATE cases SET deal_case_id = ? WHERE (owner_id = ? OR (? AND owner_id IN (${h.sql}))) AND workspace = ? AND opportunity_id = ? AND deal_case_id IS NOT ?`)
      .run(c.id, c.owner_id, this.shared(c.owner_id) ? 1 : 0, ...h.ids, c.workspace, c.opportunity_id, c.id);
    return Number(r.changes);
  }

  boardIds(dealCaseId: string): string[] {
    return (this.db.prepare("SELECT id FROM boards WHERE deal_case_id = ? ORDER BY created_at").all(dealCaseId) as { id: string }[]).map((r) => r.id);
  }

  prepCaseIds(dealCaseId: string): string[] {
    return (this.db.prepare("SELECT id FROM cases WHERE deal_case_id = ? ORDER BY created_at").all(dealCaseId) as { id: string }[]).map((r) => r.id);
  }

  /** Keeps a board's link right after its deal link changed. A board with no deal, or on a deal without a case, is standalone. */
  syncBoard(boardId: string) {
    const h = this.heldIn();
    this.db
      .prepare(
        `UPDATE boards SET deal_case_id = (SELECT d.id FROM deal_cases d WHERE d.workspace = boards.crm_workspace AND d.opportunity_id = boards.crm_opportunity_id
           AND (d.owner_id = boards.owner_id OR (boards.owner_id IN (${h.sql}) AND d.owner_id IN (${h.sql}))))
         WHERE id = ? AND rehearsal_case_id IS NULL`,
      )
      .run(...h.ids, ...h.ids, boardId);
  }

  // ---- business case versions ----

  versions(dealCaseId: string): { version: number; created_by: CreatedBy; created_at: string }[] {
    return (this.db.prepare("SELECT version, created_by, created_at FROM business_case WHERE deal_case_id = ? ORDER BY version DESC").all(dealCaseId) as { version: number; created_by: CreatedBy; created_at: string }[]).map((r) => ({ ...r, version: Number(r.version) }));
  }

  latest(dealCaseId: string): BusinessCaseRow | null {
    const row = this.db.prepare("SELECT * FROM business_case WHERE deal_case_id = ? ORDER BY version DESC LIMIT 1").get(dealCaseId) as { deal_case_id: string; version: number; json: string; created_at: string; created_by: CreatedBy } | undefined;
    if (!row) return null;
    const stored = JSON.parse(row.json);
    return { deal_case_id: row.deal_case_id, version: Number(row.version), json: legacyView(stored), tree: ensureTree(stored), created_at: row.created_at, created_by: row.created_by };
  }

  save(dealCaseId: string, json: unknown, createdBy: CreatedBy): BusinessCaseRow {
    if (!CREATED_BY.includes(createdBy)) throw new HttpError(400, "Unknown author for a business case version.");
    const version = (this.versions(dealCaseId)[0]?.version ?? 0) + 1;
    this.db.prepare("INSERT INTO business_case (deal_case_id, version, json, created_at, created_by) VALUES (?, ?, ?, ?, ?)").run(dealCaseId, version, JSON.stringify(json), now(), createdBy);
    this.touch(dealCaseId);
    return this.latest(dealCaseId)!;
  }

  /**
   * A seller's own edits (move, place, link, edit) fold into the latest version when that version was itself a run of edits
   * under half an hour old, so a dozen drags are one version. A version built by a build or a re-run is never overwritten:
   * the first edit after it saves a new version.
   */
  saveEdit(dealCaseId: string, doc: CaseTreeDoc, windowMs = 30 * 60_000): BusinessCaseRow {
    const last = this.db.prepare("SELECT version, json, created_at, created_by FROM business_case WHERE deal_case_id = ? ORDER BY version DESC LIMIT 1").get(dealCaseId) as { version: number; json: string; created_at: string; created_by: string } | undefined;
    const stored = JSON.stringify({ ...doc, manual: true });
    if (last && last.created_by === "user" && Date.now() - Date.parse(last.created_at) < windowMs && (JSON.parse(last.json) as { manual?: boolean }).manual === true) {
      this.db.prepare("UPDATE business_case SET json = ? WHERE deal_case_id = ? AND version = ?").run(stored, dealCaseId, Number(last.version));
      this.touch(dealCaseId);
      return this.latest(dealCaseId)!;
    }
    return this.save(dealCaseId, { ...doc, manual: true }, "user");
  }

  // ---- meeting findings: the cached map step, one row per board and transcript hash ----

  findings(boardId: string, hash: string): { findings: unknown[]; by: string } | null {
    const row = this.db.prepare("SELECT json, model FROM meeting_findings WHERE board_id = ? AND hash = ?").get(boardId, hash) as { json: string; model: string } | undefined;
    return row ? { findings: JSON.parse(row.json), by: row.model } : null;
  }

  /** Keeps only the newest transcript's findings for a board: an edited transcript replaces the old result. */
  saveFindings(boardId: string, hash: string, findings: unknown[], model: string) {
    this.db.prepare("DELETE FROM meeting_findings WHERE board_id = ?").run(boardId);
    this.db.prepare("INSERT INTO meeting_findings (board_id, hash, json, model, created_at) VALUES (?, ?, ?, ?, ?)").run(boardId, hash, JSON.stringify(findings), model, now());
  }

  /** What the case spent so far on one deal: the build calls and the findings of its meetings. */
  costOf(dealCaseId: string): number {
    const notes = (this.db.prepare("SELECT id FROM case_notes WHERE deal_case_id = ?").all(dealCaseId) as { id: string }[]).map((r) => `listen:note:${r.id}`);
    const ids = [`case:${dealCaseId}`, ...notes, ...this.boardIds(dealCaseId).flatMap((b) => [`findings:${b}`, `listen:${b}`])];
    const row = this.db.prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS v FROM ask_usage WHERE request_id IN (${ids.map(() => "?").join(",")})`).get(...ids) as { v: number };
    return Math.round(Number(row.v) * 1e6) / 1e6;
  }

  // ---- user-wide: export, delete, counts ----

  /** Only the rows this person owns: for export, delete and counts, never the widened list(). */
  listOwn(ownerId: string): DealCaseRow[] {
    return this.db.prepare("SELECT * FROM deal_cases WHERE owner_id = ? ORDER BY updated_at DESC").all(ownerId) as DealCaseRow[];
  }

  exportFor(ownerId: string) {
    return this.listOwn(ownerId).map((c) => ({
      deal_case: c,
      business_case: (this.db.prepare("SELECT version, json, created_by, created_at FROM business_case WHERE deal_case_id = ? ORDER BY version").all(c.id) as { version: number; json: string; created_by: string; created_at: string }[]).map((m) => {
        const stored = JSON.parse(m.json);
        // A tree document also carries its old-shape view, so an export reads the same for anyone who parses the old shape.
        return { version: Number(m.version), json: stored, ...(isTreeDoc(stored) ? { legacy: legacyView(stored) } : {}), created_by: m.created_by, created_at: m.created_at };
      }),
    }));
  }

  deleteFor(ownerId: string) {
    for (const c of this.listOwn(ownerId)) {
      this.db.prepare("DELETE FROM business_case WHERE deal_case_id = ?").run(c.id);
      this.db.prepare("DELETE FROM case_attendees WHERE deal_case_id = ?").run(c.id);
      this.db.prepare("DELETE FROM case_notes WHERE deal_case_id = ?").run(c.id);
      this.db.prepare("DELETE FROM deal_case_offerings WHERE deal_case_id = ?").run(c.id);
      this.db.prepare("DELETE FROM deal_cases WHERE id = ?").run(c.id);
    }
  }

  countFor(ownerId: string): { deal_cases: number; business_case: number } {
    const one = (sql: string) => Number((this.db.prepare(sql).get(ownerId) as { n: number }).n);
    return {
      deal_cases: one("SELECT COUNT(*) AS n FROM deal_cases WHERE owner_id = ?"),
      business_case: one("SELECT COUNT(*) AS n FROM business_case b JOIN deal_cases c ON c.id = b.deal_case_id WHERE c.owner_id = ?"),
    };
  }
}
