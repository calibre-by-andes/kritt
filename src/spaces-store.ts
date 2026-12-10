/**
 * Spaces: named boards inside a workspace (docs: DESIGN-meeting-tree-followups-2026-11-24.md, section 6).
 *
 * Two levels. A WORKSPACE (harbor, summit) is the legal wall with its own CRM workspace in Twenty. A SPACE is a Kritt record inside one
 * workspace: it has a brand, members with a role, and its own deals, cases and meetings. The wall between spaces is soft and enforced by
 * this server on every route that returns or changes space-scoped data (src/space-gate.ts, and the accessors in the stores).
 *
 * Where the space of a record lives:
 *  - a deal: deal_spaces (workspace, opportunity_id). A deal with no row belongs to the workspace's default space.
 *  - a meeting (board), prep case and deal case on a deal: the deal's space. Their own `space_id` column is a stamp kept in step by
 *    moveDeal and the backfill; the check reads the deal's space, so a move can never leave a row behind.
 *  - a meeting or prep case with no deal: its own `space_id` column (stamped with the workspace's default space when it names a workspace).
 *
 * Every table and column here is additive. Rolling back is "stop reading them": nothing older reads these columns, and nothing is lost.
 */
import type { DatabaseSync } from "node:sqlite";
import { currentActor, currentWrite } from "./actor.ts";
import { nid, normEmail } from "./ids.ts";
import { HttpError } from "./store.ts";
import { SHARED_BRAND, WORKSPACES, brandAllowed as brandAllowedFor, workspaceName, workspaceList, type Workspace } from "./workspaces.ts";

/** The workspaces come from configuration (src/workspaces.ts). This array is the live registry. */
export const SPACE_WORKSPACES = WORKSPACES;
export type SpaceWorkspace = Workspace;
/** A brand is a workspace id or the shared brand. */
export const allBrands = (): string[] => [...WORKSPACES, SHARED_BRAND];
export type Brand = string;
export const ROLES = ["owner", "associate", "viewer"] as const;
export type SpaceRole = (typeof ROLES)[number];
export type Mode = "read" | "write";

export const SPACES_SCHEMA = `
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  name TEXT NOT NULL,
  brand TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS spaces_default_workspace ON spaces(workspace) WHERE is_default = 1;
CREATE TABLE IF NOT EXISTS space_members (
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  added_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (space_id, user_id)
);
CREATE INDEX IF NOT EXISTS space_members_user ON space_members(user_id);
CREATE TABLE IF NOT EXISTS space_invites (
  space_id TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  invited_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (space_id, email)
);
CREATE TABLE IF NOT EXISTS deal_spaces (
  workspace TEXT NOT NULL,
  opportunity_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  moved_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace, opportunity_id)
);
CREATE INDEX IF NOT EXISTS deal_spaces_space ON deal_spaces(space_id);
CREATE TABLE IF NOT EXISTS space_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS workspace_partners (
  user_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT,
  PRIMARY KEY (user_id, workspace)
);
CREATE INDEX IF NOT EXISTS workspace_partners_ws ON workspace_partners(workspace);
CREATE TABLE IF NOT EXISTS workspace_partner_invites (
  workspace TEXT NOT NULL,
  email TEXT NOT NULL,
  invited_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace, email)
);
`;

export type SpaceRow = { id: string; workspace: SpaceWorkspace; name: string; brand: Brand; is_default: boolean; archived: boolean; archived_at: string | null; created_by: string | null; created_at: string; updated_at: string };
export type PartnerRow = { user_id: string; workspace: SpaceWorkspace; email: string; name: string; created_at: string; created_by: string | null };
export type MemberRow = { space_id: string; user_id: string; role: SpaceRole; email: string; name: string; created_at: string };
/** What a space check needs from a row of any space-scoped table. */
export type RowFacts = { owner_id: string | null; workspace?: string | null; opportunity_id?: string | null; space_id?: string | null };

const now = () => new Date().toISOString();
const toRow = (r: Record<string, unknown>): SpaceRow => ({
  id: String(r.id),
  workspace: r.workspace as SpaceWorkspace,
  name: String(r.name),
  brand: r.brand as Brand,
  is_default: Number(r.is_default) === 1,
  archived: r.archived_at != null,
  archived_at: (r.archived_at as string | null) ?? null,
  created_by: (r.created_by as string | null) ?? null,
  created_at: String(r.created_at),
  updated_at: String(r.updated_at),
});

export const isSpaceWorkspace = (v: unknown): v is SpaceWorkspace => typeof v === "string" && SPACE_WORKSPACES.includes(v);
export const isBrand = (v: unknown): v is Brand => typeof v === "string" && allBrands().includes(v);
export const isRole = (v: unknown): v is SpaceRole => typeof v === "string" && (ROLES as readonly string[]).includes(v);

/**
 * The brand rule. A space carries its own workspace's brand or the shared brand, never another workspace's: a brand can carry that
 * workspace's colours and assets, and those stay behind the wall.
 */
export const brandAllowed = (workspace: SpaceWorkspace, brand: Brand): boolean => brandAllowedFor(workspace, brand);
const brandRefusal = (workspace: string) => `A space in the ${workspace} workspace carries the ${workspace} brand or the shared "${SHARED_BRAND}" brand only.`;

export const defaultSpaceId = (workspace: string) => `spc-default-${workspace}`;

export class SpaceStore {
  /** Set by the server: is this user one of the configured platform owners (KRITT_OWNER_EMAILS)? */
  isPlatformOwner: (userId: string) => boolean = () => false;
  /** KRITT_SCOPE_ALL_HUMANS: also hold the people marked legacy (the ones that were active before spaces). */
  scopeAll = false;
  /** KRITT_REVIEWER_EMAILS (Gate 2): exact synthetic reviewer addresses. A reviewer stays held to the space wall; the only thing it gains is /mcp/core. */
  reviewerEmails: ReadonlySet<string> = new Set();
  /** Set by the server: called after anything that changes who can read what (member removed or re-roled, deal moved, space archived or unarchived). */
  onAccessChange: () => void = () => {};

  constructor(private db: DatabaseSync) {}

  // ---- setup ----

  /** One default space per workspace, then the stamps. Safe to run on every start: it only fills what is missing. */
  init() {
    const t = now();
    for (const ws of SPACE_WORKSPACES) {
      this.db
        .prepare("INSERT OR IGNORE INTO spaces (id, workspace, name, brand, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)")
        .run(defaultSpaceId(ws), ws, workspaceName(ws), ws, t, t);
    }
    this.markLegacyOnce();
    this.backfill();
  }

  /**
   * The upgrade step. Only the people who were already active, with no seat, the first time this ran keep today's wide view (seat 'legacy').
   * It runs once and records that it did, so a person who signs up or is approved later is held by default and never becomes legacy.
   */
  markLegacyOnce(): number {
    // One transaction that takes the write lock first: two servers starting together cannot both run it. The marker is inserted with OR IGNORE and
    // the update runs only for the process that inserted it, so a concurrent start does nothing and does not fail.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const first = Number(this.db.prepare("INSERT OR IGNORE INTO space_meta (key, value) VALUES ('legacy_seats', ?)").run(now()).changes) === 1;
      const n = first ? Number(this.db.prepare("UPDATE users SET seat = 'legacy' WHERE seat IS NULL AND status = 'active'").run().changes) : 0;
      this.db.exec("COMMIT");
      return n;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Puts every existing meeting, prep case and deal case that names a workspace into that workspace's default space, unless it already
   * has a space. Deals need no row: a deal without one is in the default space. Nothing is ever overwritten or removed.
   */
  backfill(): { boards: number; cases: number; deal_cases: number } {
    const run = (sql: string) => Number(this.db.prepare(sql).run().changes);
    const out = { boards: 0, cases: 0, deal_cases: 0 };
    for (const ws of SPACE_WORKSPACES) {
      const id = defaultSpaceId(ws);
      // A row on a deal takes the deal's space (a placed deal), else the workspace's default.
      const dealSpace = (wsCol: string, oppCol: string) => `COALESCE((SELECT d.space_id FROM deal_spaces d WHERE d.workspace = ${wsCol} AND d.opportunity_id = ${oppCol}), '${id}')`;
      out.boards += run(`UPDATE boards SET space_id = ${dealSpace("boards.crm_workspace", "boards.crm_opportunity_id")} WHERE space_id IS NULL AND crm_workspace = '${ws}'`);
      out.cases += run(`UPDATE cases SET space_id = ${dealSpace("cases.workspace", "cases.opportunity_id")} WHERE space_id IS NULL AND workspace = '${ws}'`);
      out.deal_cases += run(`UPDATE deal_cases SET space_id = ${dealSpace("deal_cases.workspace", "deal_cases.opportunity_id")} WHERE space_id IS NULL AND workspace = '${ws}'`);
    }
    return out;
  }

  // ---- spaces ----

  byId(id: string): SpaceRow | null {
    const r = this.db.prepare("SELECT * FROM spaces WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? toRow(r) : null;
  }

  defaultFor(workspace: string): SpaceRow | null {
    const r = this.db.prepare("SELECT * FROM spaces WHERE workspace = ? AND is_default = 1").get(workspace) as Record<string, unknown> | undefined;
    return r ? toRow(r) : null;
  }

  list(opts: { includeArchived?: boolean; workspace?: string } = {}): SpaceRow[] {
    return (this.db.prepare("SELECT * FROM spaces ORDER BY workspace, is_default DESC, name COLLATE NOCASE").all() as Record<string, unknown>[])
      .map(toRow)
      .filter((s) => (opts.includeArchived || !s.archived) && (!opts.workspace || s.workspace === opts.workspace));
  }

  private cleanName(raw: unknown): string {
    const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
    if (name.length < 2 || name.length > 60) throw new HttpError(400, "Name the space in 2 to 60 characters.");
    return name;
  }

  private nameTaken(workspace: string, name: string, exceptId?: string): boolean {
    const r = this.db.prepare("SELECT id FROM spaces WHERE workspace = ? AND name = ? COLLATE NOCASE AND id != ?").get(workspace, name, exceptId ?? "") as { id: string } | undefined;
    return Boolean(r);
  }

  create(input: { workspace: unknown; name: unknown; brand?: unknown; created_by: string | null }): SpaceRow {
    if (!isSpaceWorkspace(input.workspace)) throw new HttpError(400, `A space belongs to one of the workspaces: ${workspaceList()}.`);
    const workspace = input.workspace;
    const name = this.cleanName(input.name);
    const brand = input.brand === undefined || input.brand === null || input.brand === "" ? workspace : input.brand;
    if (!isBrand(brand)) throw new HttpError(400, `Brand is one of ${allBrands().join(", ")}.`);
    if (!brandAllowed(workspace, brand)) throw new HttpError(409, brandRefusal(workspace));
    if (this.nameTaken(workspace, name)) throw new HttpError(409, "A space with that name already exists in this workspace.");
    const id = nid("spc");
    const t = now();
    this.db.prepare("INSERT INTO spaces (id, workspace, name, brand, is_default, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)").run(id, workspace, name, brand, input.created_by, t, t);
    return this.byId(id)!;
  }

  private mustGet(id: string): SpaceRow {
    const s = this.byId(id);
    if (!s) throw new HttpError(404, "Space not found");
    return s;
  }

  rename(id: string, name: unknown): SpaceRow {
    const s = this.mustGet(id);
    const clean = this.cleanName(name);
    if (this.nameTaken(s.workspace, clean, id)) throw new HttpError(409, "A space with that name already exists in this workspace.");
    this.db.prepare("UPDATE spaces SET name = ?, updated_at = ? WHERE id = ?").run(clean, now(), id);
    return this.byId(id)!;
  }

  setBrand(id: string, brand: unknown): SpaceRow {
    const s = this.mustGet(id);
    if (!isBrand(brand)) throw new HttpError(400, `Brand is one of ${allBrands().join(", ")}.`);
    if (!brandAllowed(s.workspace, brand)) throw new HttpError(409, brandRefusal(s.workspace));
    this.db.prepare("UPDATE spaces SET brand = ?, updated_at = ? WHERE id = ?").run(brand, now(), id);
    return this.byId(id)!;
  }

  /** Hides a space and keeps everything in it. A workspace's default space cannot be archived: legacy data lives there. */
  archive(id: string): SpaceRow {
    const s = this.mustGet(id);
    if (s.is_default) throw new HttpError(409, "The default space of a workspace cannot be archived.");
    this.db.prepare("UPDATE spaces SET archived_at = COALESCE(archived_at, ?), updated_at = ? WHERE id = ?").run(now(), now(), id);
    // A hidden space has no public client links either.
    this.revokeLinks(id);
    this.onAccessChange();
    return this.byId(id)!;
  }

  unarchive(id: string): SpaceRow {
    this.mustGet(id);
    this.db.prepare("UPDATE spaces SET archived_at = NULL, updated_at = ? WHERE id = ?").run(now(), id);
    this.onAccessChange();
    return this.byId(id)!;
  }

  // ---- members ----

  roleOf(userId: string, spaceId: string): SpaceRole | null {
    const r = this.db.prepare("SELECT role FROM space_members WHERE space_id = ? AND user_id = ?").get(spaceId, userId) as { role: SpaceRole } | undefined;
    return r?.role ?? null;
  }

  members(spaceId: string): MemberRow[] {
    return (this.db.prepare("SELECT m.space_id, m.user_id, m.role, m.created_at, u.email, u.name FROM space_members m JOIN users u ON u.id = m.user_id WHERE m.space_id = ? ORDER BY m.created_at").all(spaceId) as Record<string, unknown>[]).map((r) => ({
      space_id: String(r.space_id),
      user_id: String(r.user_id),
      role: r.role as SpaceRole,
      email: String(r.email),
      name: String(r.name),
      created_at: String(r.created_at),
    }));
  }

  invites(spaceId: string): { email: string; role: SpaceRole; created_at: string }[] {
    return this.db.prepare("SELECT email, role, created_at FROM space_invites WHERE space_id = ? ORDER BY created_at").all(spaceId) as { email: string; role: SpaceRole; created_at: string }[];
  }

  /**
   * The spaces a person works in, archived ones left out, with their role: the ones they are a member of, and, for a partner, every space of
   * their workspace (present and future) as a write role. A membership with a higher role than the partner's wins.
   */
  mine(userId: string): (SpaceRow & { role: SpaceRole })[] {
    const own = (this.db.prepare("SELECT s.*, m.role AS role FROM space_members m JOIN spaces s ON s.id = m.space_id WHERE m.user_id = ? AND s.archived_at IS NULL ORDER BY s.workspace, s.name COLLATE NOCASE").all(userId) as Record<string, unknown>[]).map((r) => ({ ...toRow(r), role: r.role as SpaceRole }));
    const partner = this.partnerWorkspaces(userId);
    if (!partner.length) return own;
    const byId = new Map(own.map((s) => [s.id, s]));
    for (const s of this.list()) {
      if (!partner.includes(s.workspace)) continue;
      const have = byId.get(s.id);
      if (!have) byId.set(s.id, { ...s, role: "associate" });
      else if (have.role === "viewer") byId.set(s.id, { ...have, role: "associate" });
    }
    return [...byId.values()].sort((a, b) => a.workspace.localeCompare(b.workspace) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  }

  /** Marks the person as a space member for good (this replaces 'legacy'). Removing them from every space does not clear it. */
  seat(userId: string) {
    this.db.prepare("UPDATE users SET seat = 'associate' WHERE id = ?").run(userId);
  }

  /** Whether the person owns rows outside the given space (what seating them would close to them). */
  rowsOutside(userId: string, spaceId: string): { boards: number; cases: number; deal_cases: number } {
    const n = (sql: string) => Number((this.db.prepare(sql).get(userId, spaceId) as { n: number }).n);
    return {
      boards: n("SELECT COUNT(*) AS n FROM boards b WHERE b.owner_id = ? AND b.rehearsal_case_id IS NULL AND COALESCE(b.space_id, '') != ?"),
      cases: n("SELECT COUNT(*) AS n FROM cases WHERE owner_id = ? AND COALESCE(space_id, '') != ?"),
      deal_cases: n("SELECT COUNT(*) AS n FROM deal_cases WHERE owner_id = ? AND COALESCE(space_id, '') != ?"),
    };
  }

  addMember(spaceId: string, userId: string, role: unknown, addedBy: string | null): MemberRow {
    this.mustGet(spaceId);
    if (!isRole(role)) throw new HttpError(400, `Role is one of ${ROLES.join(", ")}.`);
    if (!this.db.prepare("SELECT id FROM users WHERE id = ?").get(userId)) throw new HttpError(404, "Account not found");
    if (this.isPlatformOwner(userId)) throw new HttpError(409, "An owner already sees every space. Members are the people who work in one.");
    this.db.prepare("INSERT INTO space_members (space_id, user_id, role, added_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(space_id, user_id) DO UPDATE SET role = excluded.role").run(spaceId, userId, role, addedBy, now());
    this.seat(userId);
    this.onAccessChange();
    return this.members(spaceId).find((m) => m.user_id === userId)!;
  }

  removeMember(spaceId: string, userId: string): boolean {
    this.mustGet(spaceId);
    const removed = Number(this.db.prepare("DELETE FROM space_members WHERE space_id = ? AND user_id = ?").run(spaceId, userId).changes) > 0;
    // The public links they made on this space's meetings stop working with their access.
    if (removed) this.revokeLinks(spaceId, userId);
    this.onAccessChange();
    return removed;
  }

  /** Revokes the client share links on meetings of this space (only those made by one person, when given). Returns how many. */
  revokeLinks(spaceId: string, createdBy?: string): number {
    const rows = this.db
      .prepare(`SELECT l.id, b.crm_workspace AS workspace, b.crm_opportunity_id AS opportunity_id, b.space_id AS space_id FROM share_links l JOIN boards b ON b.id = l.board_id WHERE l.revoked = 0${createdBy ? " AND l.created_by = ?" : ""}`)
      .all(...(createdBy ? [createdBy] : [])) as { id: string; workspace: string | null; opportunity_id: string | null; space_id: string | null }[];
    let n = 0;
    for (const r of rows) {
      if (this.rowSpace({ owner_id: null, ...r }) !== spaceId) continue;
      this.db.prepare("UPDATE share_links SET revoked = 1 WHERE id = ?").run(r.id);
      n++;
    }
    return n;
  }

  /** An invite waits for the person's first verified sign-in. The email is the key; no password is ever created or sent. */
  invite(spaceId: string, email: unknown, role: unknown, by: string | null): { email: string; role: SpaceRole } {
    this.mustGet(spaceId);
    const clean = typeof email === "string" ? normEmail(email) : "";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) throw new HttpError(400, "Use a full email address.");
    if (!isRole(role)) throw new HttpError(400, `Role is one of ${ROLES.join(", ")}.`);
    this.db.prepare("INSERT INTO space_invites (space_id, email, role, invited_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(space_id, email) DO UPDATE SET role = excluded.role").run(spaceId, clean, role, by, now());
    return { email: clean, role };
  }

  revokeInvite(spaceId: string, email: string): boolean {
    return Number(this.db.prepare("DELETE FROM space_invites WHERE space_id = ? AND email = ?").run(spaceId, normEmail(email)).changes) > 0;
  }

  hasInvite(email: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM space_invites WHERE email = ? LIMIT 1").get(normEmail(email))) || this.hasPartnerInvite(email);
  }

  /** Turns the invites held for this email into memberships. Called after a verified sign-in. Returns how many were applied. */
  consumeInvites(userId: string, email: string): number {
    const rows = this.db.prepare("SELECT space_id, role, invited_by FROM space_invites WHERE email = ?").all(normEmail(email)) as { space_id: string; role: SpaceRole; invited_by: string | null }[];
    let consumed = 0;
    for (const r of rows) {
      if (this.isPlatformOwner(userId)) break;
      // A person who already owns rows outside the space is not seated silently: the invite stays, and the owner confirms it with the same
      // "rows outside" warning as adding them by hand (POST /api/spaces/:id/members with confirm).
      const out = this.rowsOutside(userId, r.space_id);
      if (out.boards + out.cases + out.deal_cases > 0) continue;
      consumed++;
      this.db.prepare("INSERT INTO space_members (space_id, user_id, role, added_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(space_id, user_id) DO NOTHING").run(r.space_id, userId, r.role, r.invited_by, now());
      this.seat(userId);
    }
    for (const r of rows) if (this.roleOf(userId, r.space_id)) this.db.prepare("DELETE FROM space_invites WHERE space_id = ? AND email = ?").run(r.space_id, normEmail(email));
    consumed += this.consumePartnerInvites(userId, email);
    return consumed;
  }

  // ---- partners: a workspace-level seat ----

  /**
   * A partner of workspace W is treated, for every space-scoped check, as a write-role member of every space in W, present and future,
   * archived ones and the default space included, with no per-space rows. Nothing else changes for them: another workspace is closed to them
   * exactly as it is to any held person. Only a platform owner grants and removes it (src/space-routes.ts).
   */
  isPartner(userId: string, workspace: string): boolean {
    if (!userId || this.isPlatformOwner(userId)) return false;
    return Boolean(this.db.prepare("SELECT 1 FROM workspace_partners WHERE user_id = ? AND workspace = ?").get(userId, workspace));
  }

  /** The workspaces this person is a partner of. An owner of the platform is never a partner: they see everything already. */
  partnerWorkspaces(userId: string): SpaceWorkspace[] {
    if (!userId || this.isPlatformOwner(userId)) return [];
    return (this.db.prepare("SELECT workspace FROM workspace_partners WHERE user_id = ? ORDER BY workspace").all(userId) as { workspace: SpaceWorkspace }[]).map((r) => r.workspace).filter(isSpaceWorkspace);
  }

  partners(workspace: string): PartnerRow[] {
    return (this.db.prepare("SELECT p.user_id, p.workspace, p.created_at, p.created_by, u.email, u.name FROM workspace_partners p JOIN users u ON u.id = p.user_id WHERE p.workspace = ? ORDER BY p.created_at").all(workspace) as Record<string, unknown>[]).map((r) => ({
      user_id: String(r.user_id),
      workspace: r.workspace as SpaceWorkspace,
      email: String(r.email),
      name: String(r.name),
      created_at: String(r.created_at),
      created_by: (r.created_by as string | null) ?? null,
    }));
  }

  partnerInvites(workspace: string): { email: string; created_at: string }[] {
    return this.db.prepare("SELECT email, created_at FROM workspace_partner_invites WHERE workspace = ? ORDER BY created_at").all(workspace) as { email: string; created_at: string }[];
  }

  /** Makes a person a partner of the workspace. Seats them (held to the wall) so an old legacy mark cannot widen their view. */
  addPartner(workspace: unknown, userId: string, by: string | null): PartnerRow {
    if (!isSpaceWorkspace(workspace)) throw new HttpError(400, `A partner belongs to one of the workspaces: ${workspaceList()}.`);
    if (!this.db.prepare("SELECT id FROM users WHERE id = ?").get(userId)) throw new HttpError(404, "Account not found");
    if (this.isPlatformOwner(userId)) throw new HttpError(409, "An owner already sees every workspace. A partner is a person who works in one.");
    this.db.prepare("INSERT INTO workspace_partners (user_id, workspace, created_at, created_by) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, workspace) DO NOTHING").run(userId, workspace, now(), by);
    this.seat(userId);
    this.onAccessChange();
    return this.partners(workspace).find((p) => p.user_id === userId)!;
  }

  /** Takes the seat away. It cuts access at once: the next request is answered as for a stranger, and the company-scope caches are cleared. */
  removePartner(workspace: string, userId: string): boolean {
    const removed = Number(this.db.prepare("DELETE FROM workspace_partners WHERE user_id = ? AND workspace = ?").run(userId, workspace).changes) > 0;
    // The public client links the partner made on meetings of this workspace stop working with their access.
    if (removed) for (const s of this.list({ includeArchived: true, workspace })) if (!this.memberMay(userId, s.id, "read")) this.revokeLinks(s.id, userId);
    // Their sessions are not touched: the server answers every request from the table above, so access ends with the next one.
    this.onAccessChange();
    return removed;
  }

  invitePartner(workspace: unknown, email: unknown, by: string | null): { email: string; workspace: SpaceWorkspace } {
    if (!isSpaceWorkspace(workspace)) throw new HttpError(400, `A partner belongs to one of the workspaces: ${workspaceList()}.`);
    const clean = typeof email === "string" ? normEmail(email) : "";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) throw new HttpError(400, "Use a full email address.");
    this.db.prepare("INSERT INTO workspace_partner_invites (workspace, email, invited_by, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(workspace, email) DO NOTHING").run(workspace, clean, by, now());
    return { email: clean, workspace };
  }

  revokePartnerInvite(workspace: string, email: string): boolean {
    return Number(this.db.prepare("DELETE FROM workspace_partner_invites WHERE workspace = ? AND email = ?").run(workspace, normEmail(email)).changes) > 0;
  }

  hasPartnerInvite(email: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM workspace_partner_invites WHERE email = ? LIMIT 1").get(normEmail(email)));
  }

  /** What seating this person as a partner of the workspace would close to them: rows they own that sit outside it. */
  rowsOutsideWorkspace(userId: string, workspace: string): { boards: number; cases: number; deal_cases: number } {
    const inside = "(SELECT id FROM spaces WHERE workspace = ?)";
    const n = (sql: string) => Number((this.db.prepare(sql).get(userId, workspace) as { n: number }).n);
    return {
      boards: n(`SELECT COUNT(*) AS n FROM boards b WHERE b.owner_id = ? AND b.rehearsal_case_id IS NULL AND COALESCE(b.space_id, '') NOT IN ${inside}`),
      cases: n(`SELECT COUNT(*) AS n FROM cases WHERE owner_id = ? AND COALESCE(space_id, '') NOT IN ${inside}`),
      deal_cases: n(`SELECT COUNT(*) AS n FROM deal_cases WHERE owner_id = ? AND COALESCE(space_id, '') NOT IN ${inside}`),
    };
  }

  /** The platform owners' account ids. A partner reads what the owner's bots keep (rota, shelf), limited to their workspace. */
  platformOwnerIds(): string[] {
    return (this.db.prepare("SELECT id FROM users").all() as { id: string }[]).map((r) => r.id).filter((id) => this.isPlatformOwner(id));
  }

  /**
   * Is this person held to the wall INSIDE this workspace? A bot bound to a space always is. A partner of the workspace is not: companies,
   * people and contacts of that workspace are theirs to read in full. Everyone else held is, as before.
   */
  heldIn(userId: string, workspace?: string | null): boolean {
    if (this.boundSpace()) return true;
    if (workspace && this.isPartner(userId, workspace)) return false;
    return this.scoped(userId);
  }

  /** Partner invites wait for the first verified sign-in too. Same safeguard: a person who owns rows outside the workspace is not seated silently. */
  consumePartnerInvites(userId: string, email: string): number {
    if (this.isPlatformOwner(userId)) return 0;
    const rows = this.db.prepare("SELECT workspace, invited_by FROM workspace_partner_invites WHERE email = ?").all(normEmail(email)) as { workspace: SpaceWorkspace; invited_by: string | null }[];
    let n = 0;
    for (const r of rows) {
      const out = this.rowsOutsideWorkspace(userId, r.workspace);
      if (out.boards + out.cases + out.deal_cases > 0) continue;
      this.addPartner(r.workspace, userId, r.invited_by);
      this.revokePartnerInvite(r.workspace, email);
      n++;
    }
    return n;
  }

  // ---- the per-deal guard: a move and a job never overlap ----

  /** A hold with no heartbeat for this long is treated as a hung job and ignored, so one stuck job cannot block moves until the next restart. */
  static readonly GUARD_TIMEOUT_MS = 30 * 60_000;
  /** Test hook: the clock the guard reads. */
  guardClock: () => number = Date.now;
  private moving = new Map<string, number>();
  private jobs = new Map<string, Map<symbol, number>>();
  private liveJobs(k: string): number {
    const m = this.jobs.get(k);
    if (!m) return 0;
    // A hold lasts while the job shows progress (see src/heartbeat.ts); only one silent for the whole timeout is dropped.
    const t = this.guardClock();
    for (const [id, at] of m) if (t - at > SpaceStore.GUARD_TIMEOUT_MS) m.delete(id);
    if (!m.size) this.jobs.delete(k);
    return m.size;
  }
  private isMoving(k: string): boolean {
    const at = this.moving.get(k);
    if (at === undefined) return false;
    if (this.guardClock() - at > SpaceStore.GUARD_TIMEOUT_MS) {
      this.moving.delete(k);
      return false;
    }
    return true;
  }
  private key = (workspace: string, opportunityId: string) => `${workspace}:${opportunityId}`;

  /**
   * A job (build, upload, import) takes this before it starts and gives it back when it ends. Synchronous: if a move of the deal is in
   * flight it throws 409, so the job never starts half in the old space and half in the new one.
   */
  beginJob(workspace: string, opportunityId: string): () => void {
    const k = this.key(workspace, opportunityId);
    if (this.isMoving(k)) throw new HttpError(409, "This deal is being moved to another space. Try again in a moment.");
    const id = Symbol("job");
    const m = this.jobs.get(k) ?? new Map<symbol, number>();
    m.set(id, this.guardClock());
    this.jobs.set(k, m);
    return () => {
      const cur = this.jobs.get(k);
      cur?.delete(id);
      if (cur && !cur.size) this.jobs.delete(k);
    };
  }

  /** A sign of life from a job on this deal: every hold on it counts from now. */
  beat(workspace: string, opportunityId: string): void {
    const m = this.jobs.get(this.key(workspace, opportunityId));
    if (!m) return;
    const t = this.guardClock();
    for (const id of m.keys()) m.set(id, t);
  }

  /** A move takes this in the same synchronous step that writes deal_spaces. If a job holds the deal, it throws 409 and nothing is written. */
  beginMove(workspace: string, opportunityId: string): () => void {
    const k = this.key(workspace, opportunityId);
    if (this.isMoving(k) || this.liveJobs(k) > 0) throw new HttpError(409, "A build or an upload is running for this deal. Move it when that has finished.");
    const at = this.guardClock();
    this.moving.set(k, at);
    return () => {
      if (this.moving.get(k) === at) this.moving.delete(k);
    };
  }

  // ---- where a deal lives ----

  /** The space of a deal: its row, or the workspace's default space. */
  dealSpaceId(workspace: string, opportunityId: string): string | null {
    const r = this.db.prepare("SELECT space_id FROM deal_spaces WHERE workspace = ? AND opportunity_id = ?").get(workspace, opportunityId) as { space_id: string } | undefined;
    return r?.space_id ?? this.defaultFor(workspace)?.id ?? null;
  }

  /** Puts a new deal in a space of its own workspace. */
  placeDeal(workspace: string, opportunityId: string, spaceId: string, by: string | null) {
    const s = this.mustGet(spaceId);
    if (s.workspace !== workspace) throw new HttpError(409, "A deal stays in its own workspace. It cannot be placed in a space of another one.");
    this.db.prepare("INSERT INTO deal_spaces (workspace, opportunity_id, space_id, moved_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(workspace, opportunity_id) DO UPDATE SET space_id = excluded.space_id, moved_by = excluded.moved_by, updated_at = excluded.updated_at").run(workspace, opportunityId, spaceId, by, now());
    this.onAccessChange();
  }

  /**
   * Moves a deal, with its meetings, prep cases and deal case, to another space. Only inside the deal's own workspace: a target in
   * another workspace is refused and nothing changes. An archived target is refused too.
   */
  moveDeal(workspace: string, opportunityId: string, toSpaceId: string, by: string | null): { from: string | null; to: string } {
    const to = this.mustGet(toSpaceId);
    if (to.workspace !== workspace) throw new HttpError(409, "A deal cannot move between workspaces. Pick a space in the same workspace.");
    if (to.archived) throw new HttpError(409, "That space is archived. Unarchive it first.");
    const from = this.dealSpaceId(workspace, opportunityId);
    this.db.exec("BEGIN");
    try {
      this.placeDeal(workspace, opportunityId, toSpaceId, by);
      this.db.prepare("UPDATE boards SET space_id = ? WHERE crm_workspace = ? AND crm_opportunity_id = ?").run(toSpaceId, workspace, opportunityId);
      this.db.prepare("UPDATE cases SET space_id = ? WHERE workspace = ? AND opportunity_id = ?").run(toSpaceId, workspace, opportunityId);
      this.db.prepare("UPDATE deal_cases SET space_id = ? WHERE workspace = ? AND opportunity_id = ?").run(toSpaceId, workspace, opportunityId);
      // The deal's workstreams, their log and their proposals carry the space stamp too (src/workstream-store.ts); the rows themselves never change.
      for (const table of ["workstreams", "workstream_changes", "workstream_proposals"]) this.db.prepare(`UPDATE ${table} SET space_id = ? WHERE workspace = ? AND opportunity_id = ?`).run(toSpaceId, workspace, opportunityId);
      for (const table of ["signal_targets", "signals", "research_runs", "research_results", "research_findings"]) {
        if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
          this.db.prepare(`UPDATE ${table} SET space_id = ? WHERE workspace = ? AND opportunity_id = ?`).run(toSpaceId,workspace,opportunityId);
        }
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.onAccessChange();
    return { from, to: toSpaceId };
  }

  // ---- who is held to the wall, and what a row's space is ----

  /** Whether this account is a configured directory reviewer (by its verified, synthetic address). Never true for an owner. */
  isReviewer(userId: string): boolean {
    if (!userId || this.reviewerEmails.size === 0 || this.isPlatformOwner(userId)) return false;
    const r = this.db.prepare("SELECT email FROM users WHERE id = ?").get(userId) as { email: string } | undefined;
    return Boolean(r && this.reviewerEmails.has(normEmail(r.email)));
  }

  /** True for a person held to the space wall: every non-owner, except the people marked legacy at the upgrade (unless the flag holds them too). */
  scoped(userId: string): boolean {
    if (this.isPlatformOwner(userId)) return false;
    if (this.scopeAll) return true;
    const r = this.db.prepare("SELECT seat FROM users WHERE id = ?").get(userId) as { seat: string | null } | undefined;
    // A partner is always held: a grant seats them, and an old 'legacy' mark never widens a partner's view beyond their workspace.
    return r?.seat !== "legacy" || this.partnerWorkspaces(userId).length > 0;
  }

  /** The space a row sits in: its deal's space when it is on a deal, else its own stamp, else its workspace's default space. */
  rowSpace(f: RowFacts): string | null {
    if (f.workspace && f.opportunity_id) return this.dealSpaceId(f.workspace, f.opportunity_id);
    return f.space_id ?? (f.workspace ? this.defaultFor(f.workspace)?.id ?? null : null);
  }

  /** Whether this person holds a role in the space that allows the mode. An archived space allows nothing: it is hidden. */
  memberMay(userId: string, spaceId: string | null, mode: Mode): boolean {
    if (!spaceId) return false;
    const s = this.byId(spaceId);
    if (!s) return false;
    // A partner of the workspace works in every space of it, archived ones too, with a write role.
    if (this.isPartner(userId, s.workspace)) return true;
    if (s.archived) return false;
    const role = this.roleOf(userId, spaceId);
    if (!role) return false;
    return mode === "read" || role !== "viewer";
  }

  /** The mode of the request in flight: a write for anything but GET, HEAD and OPTIONS. Outside a request it is a write (the strict one). */
  requestMode(): Mode {
    return currentWrite() ? "write" : "read";
  }

  /** The space a bot's lane binds it to, for this request; null for a person or an unbound bot. */
  boundSpace(): string | null {
    return currentActor()?.space_id ?? null;
  }

  /**
   * Whether this person may reach this row in this mode. The one rule behind every accessor:
   *  1. A request made by a space-bound bot reaches only rows of that space, whoever owns the bot.
   *  2. A platform owner reaches their own rows, and every row in a space that belongs to a person working in spaces (an associate).
   *     Rows of a second person who was never added to a space stay theirs alone, as today.
   *  3. A person not held to the wall keeps today's rule: their own rows.
   *  4. A person held to the wall reaches the rows of spaces they belong to (any role to read, owner or associate to write), when the
   *     row is theirs, an owner's, or another associate's; never a row of a person outside spaces.
   */
  mayRow(userId: string, row: RowFacts, mode: Mode = this.requestMode()): boolean {
    const space = this.rowSpace(row);
    const bound = this.boundSpace();
    if (bound && space !== bound) return false;
    if (row.owner_id === userId) return this.isPlatformOwner(userId) || !this.scoped(userId) || this.memberMay(userId, space, mode);
    if (!row.owner_id || !this.sharesSpaces(row.owner_id)) return false;
    if (this.isPlatformOwner(userId)) return space !== null;
    if (!this.scoped(userId)) return false;
    return this.memberMay(userId, space, mode);
  }

  /** The people whose rows are shared inside spaces (every held account and the platform owners), for SQL that has to name them. */
  sharedOwnerIds(): string[] {
    return (this.db.prepare("SELECT id FROM users").all() as { id: string }[]).map((r) => r.id).filter((uid) => this.sharesSpaces(uid));
  }

  /** Whether this person's rows are shared inside spaces: an owner of the platform, or a person held to the wall. */
  sharesSpaces(userId: string): boolean {
    return this.isPlatformOwner(userId) || this.scoped(userId);
  }

  /** Whether a list for this person has to look beyond their own rows. */
  seesOthers(userId: string): boolean {
    return this.isPlatformOwner(userId) || this.scoped(userId);
  }

  /** The space ids a held person can read in one workspace. A partner of the workspace reads every one of them, archived ones too. */
  readableSpaces(userId: string, workspace: string): string[] {
    if (this.isPartner(userId, workspace)) return this.list({ includeArchived: true, workspace }).map((s) => s.id);
    return this.mine(userId).filter((s) => s.workspace === workspace).map((s) => s.id);
  }

  /** May this person read or write the deal? Deals live in Twenty, so the check is by the deal's space. */
  mayDeal(userId: string, workspace: string, opportunityId: string, mode: Mode = this.requestMode()): boolean {
    const space = this.dealSpaceId(workspace, opportunityId);
    const bound = this.boundSpace();
    if (bound && space !== bound) return false;
    if (this.isPlatformOwner(userId)) return true;
    if (!this.scoped(userId)) return true;
    return this.memberMay(userId, space, mode);
  }

  /** A deal the caller may not reach is a 404, so a deal id cannot be probed across spaces. */
  assertDeal(userId: string, workspace: string, opportunityId: string, mode: Mode = this.requestMode()) {
    if (!this.mayDeal(userId, workspace, opportunityId, mode)) throw new HttpError(404, "Deal not found");
  }

  /**
   * The space for a new meeting or prep case that is not tied to a deal. A person not held to the wall, naming no space, gets null (no stamp;
   * the workspace's default applies). A held person or a bound bot always gets a space they may write in, or an error.
   */
  spaceForNew(userId: string, workspace: string | null, named: unknown): string | null {
    const held = this.scoped(userId) || Boolean(this.boundSpace());
    const given = typeof named === "string" && named ? named : null;
    if (!held && !given) return null;
    if (workspace) return this.chooseSpace(userId, workspace, given);
    if (given) {
      const s = this.byId(given);
      if (!s) throw new HttpError(404, "Space not found");
      return this.chooseSpace(userId, s.workspace, given);
    }
    const bound = this.boundSpace();
    if (bound) return bound;
    const writable = this.mine(userId).filter((m) => m.role !== "viewer");
    if (writable.length === 1) return writable[0].id;
    throw new HttpError(400, writable.length ? "Say which space: you work in more than one." : "You have not been added to a space yet.");
  }

  /** The brand of the space a deal sits in. A brand the workspace may not carry is never returned, whatever a row says. */
  brandFor(workspace: string, opportunityId: string | null): Brand {
    const space = this.byId((opportunityId ? this.dealSpaceId(workspace, opportunityId) : this.defaultFor(workspace)?.id) ?? "");
    const brand = space?.brand ?? workspace;
    return brandAllowed(workspace, brand) ? brand : workspace;
  }

  /** A lane bound to a space must name a real space and, of the workspaces, only that space's own. Save and lock both run this. */
  bindLane<L extends { space_id?: string | null; workspaces: string[] }>(lane: L): L {
    if (!lane.space_id) return lane;
    const space = this.byId(lane.space_id);
    if (!space) throw new HttpError(400, "That space does not exist.");
    if (lane.workspaces.some((w) => w !== space.workspace)) throw new HttpError(400, `A lane bound to the space "${space.name}" works in the ${space.workspace} workspace only.`);
    return { ...lane, workspaces: [space.workspace] };
  }

  /**
   * For a list of deals in one workspace: a test for "may this caller see this deal". Everyone not held to the wall sees every deal
   * (as today); a held person or a space-bound bot sees only the deals sitting in a space they can read.
   */
  dealFilter(userId: string, workspace: string): (opportunityId: string) => boolean {
    const bound = this.boundSpace();
    if (!bound && !this.scoped(userId)) return () => true;
    const allowed = new Set(bound ? [bound] : this.readableSpaces(userId, workspace));
    return (id) => allowed.has(this.dealSpaceId(workspace, id) ?? "");
  }

  /**
   * The space a new record should go in, for a held person: the one they name, or their only writable space in the workspace. A person who
   * is not held to the wall gets the space they name or the default one. Throws when the choice is not theirs to make.
   */
  chooseSpace(userId: string, workspace: string, named: unknown): string {
    const wsDefault = this.defaultFor(workspace)?.id ?? null;
    const bound = this.boundSpace();
    if (typeof named === "string" && named) {
      const s = this.byId(named);
      if (!s || s.workspace !== workspace) throw new HttpError(404, "Space not found in this workspace");
      if (bound && bound !== s.id) throw new HttpError(403, "This bot works in one space only.");
      if (!this.isPlatformOwner(userId) && this.scoped(userId) && !this.memberMay(userId, s.id, "write")) throw new HttpError(404, "Space not found in this workspace");
      if (s.archived) throw new HttpError(409, "That space is archived.");
      return s.id;
    }
    if (bound) return bound;
    if (this.isPlatformOwner(userId) || !this.scoped(userId)) return wsDefault ?? "";
    // A partner works across the whole workspace: with no space named, the record goes to the workspace's default space.
    if (this.isPartner(userId, workspace)) return wsDefault ?? "";
    const writable = this.mine(userId).filter((s) => s.workspace === workspace && s.role !== "viewer");
    if (writable.length === 1) return writable[0].id;
    throw new HttpError(400, writable.length ? "Say which space: you work in more than one in this workspace." : "You have not been added to a space yet.");
  }
}
