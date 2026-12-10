/**
 * Account workstreams: the service-delivery work done on an account between meetings, kept by Kritt (never written to Twenty).
 * Three additive tables:
 *   workstreams          one row per piece of work, scoped by workspace and opportunity (the deal) and stamped with the deal's space.
 *   workstream_changes   an append-only log of what happened to each one (created, status, other fields): the account history reads it.
 *   workstream_proposals what the listener (after a real meeting) or a bot proposes. A proposal changes nothing until a person who may write
 *                        the deal confirms it with one click; a dismissed one stays as a record.
 * Every read and write passes the wall deals pass (SpaceStore.mayDeal: a held person only in spaces they belong to, a space-bound bot only in its
 * space, a viewer reads and never writes), so a deal outside that is a 404 and ids cannot be probed. The deal's own workspace is part of
 * every key, so a deal id from the other workspace never matches a row. No space id, owner id or creator is ever returned. Text is never logged.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { currentActor } from "./actor.ts";
import { nid } from "./ids.ts";
import type { SpaceStore } from "./spaces-store.ts";
import { HttpError } from "./store.ts";
import { diffOf, isOpenStatus, openOf, parseWorkstream, parseWorkstreamPatch, WORKSTREAMS_PER_DEAL_MAX, type Workstream, type WorkstreamInput, type WorkstreamPatch } from "./workstream-model.ts";

export const WORKSTREAM_SCHEMA = `
CREATE TABLE IF NOT EXISTS workstreams (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  space_id TEXT,
  opportunity_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  owner_us TEXT NOT NULL DEFAULT '',
  owner_them TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  next_step TEXT NOT NULL DEFAULT '',
  due TEXT,
  proof_ref TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workstreams_deal ON workstreams(workspace, opportunity_id, status);
CREATE INDEX IF NOT EXISTS workstreams_by ON workstreams(created_by);
CREATE TABLE IF NOT EXISTS workstream_changes (
  id TEXT PRIMARY KEY,
  workstream_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  space_id TEXT,
  opportunity_id TEXT NOT NULL,
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_bot_id TEXT,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  summary TEXT NOT NULL,
  meeting_id TEXT
);
CREATE INDEX IF NOT EXISTS workstream_changes_deal ON workstream_changes(workspace, opportunity_id, at);
CREATE INDEX IF NOT EXISTS workstream_changes_ws ON workstream_changes(workstream_id);
CREATE TABLE IF NOT EXISTS workstream_proposals (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  workspace TEXT NOT NULL,
  space_id TEXT,
  opportunity_id TEXT NOT NULL,
  workstream_id TEXT,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  quote TEXT NOT NULL DEFAULT '',
  meeting_id TEXT,
  owner_id TEXT NOT NULL,
  proposed_by TEXT NOT NULL,
  bot_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT
);
-- One PENDING proposal per content: a replay returns it, but once it is decided the same proposal may be made again (a dismissed idea can return).
CREATE UNIQUE INDEX IF NOT EXISTS workstream_proposals_pending_key ON workstream_proposals(workspace, opportunity_id, key) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS workstream_proposals_deal ON workstream_proposals(workspace, opportunity_id, status);
`;

export const CHANGE_KINDS = ["created", "status", "updated"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
export const CHANGE_SOURCES = ["manual", "proposal"] as const;
export type WorkstreamChange = { id: string; workstream_id: string; at: string; kind: ChangeKind; source: string; title: string; from_status: string | null; to_status: string | null; summary: string; meeting_id: string | null; /** The bot that made the change (its id), or null for a person. Routes turn it into the bot's name. */ bot_id: string | null };

export const PROPOSAL_KINDS = ["new", "update"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
export const PROPOSAL_STATUSES = ["pending", "confirmed", "dismissed"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];
/** At most this many pending proposals wait on one deal: a runaway listener or bot cannot bury the page. */
export const PENDING_MAX = 40;
export const QUOTE_MAX = 240;
export type Proposal = { id: string; kind: ProposalKind; workstream_id: string | null; /** For an update: the title of the workstream it changes. */ workstream_title: string | null; payload: WorkstreamInput | WorkstreamPatch; quote: string; meeting_id: string | null; proposed_by: string; /** The bot that proposed it (its id), or null. Routes turn it into the bot's name. */ bot_id: string | null; status: ProposalStatus; created_at: string; decided_at: string | null };
export type ProposalSource = { by: "listener" | "bot" | "person"; meeting_id?: string | null; quote?: string };

const now = () => new Date().toISOString();
const clipText = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : "");

type RawRow = Omit<Workstream, "kind" | "status"> & { kind: string; status: string };
const toRow = (r: Record<string, unknown>): Workstream => ({ ...(r as unknown as RawRow), space_id: (r.space_id as string | null) ?? null, due: (r.due as string | null) ?? null }) as Workstream;

/** What a caller sees of a workstream: never the space, the creator or the workspace row keys. */
export const workstreamView = (w: Workstream) => ({ id: w.id, deal_id: w.opportunity_id, kind: w.kind, title: w.title, owner_us: w.owner_us, owner_them: w.owner_them, status: w.status, open: isOpenStatus(w.status), next_step: w.next_step, due: w.due, proof_ref: w.proof_ref, created_at: w.created_at, updated_at: w.updated_at });
export type WorkstreamView = ReturnType<typeof workstreamView>;

export class WorkstreamStore {
  /** Set by the Store: the space rule (src/spaces-store.ts). Without it only the platform's own single-user world exists, so the deal is open. */
  access?: SpaceStore;
  constructor(private db: DatabaseSync) {}

  /** A deal the caller may not reach is a 404, the same answer a deal gives. A write needs a role that writes. */
  private assert(userId: string, ws: string, dealId: string, mode: "read" | "write"): void {
    if (this.access) this.access.assertDeal(userId, ws, dealId, mode);
  }
  private spaceOf(ws: string, dealId: string): string | null {
    return this.access?.dealSpaceId(ws, dealId) ?? null;
  }
  /** Whether this caller may read the deal's workstreams: false (not a throw) for a caller outside the deal's space. */
  mayRead(userId: string, ws: string, dealId: string): boolean {
    return this.access ? this.access.mayDeal(userId, ws, dealId, "read") : true;
  }

  // ---- reads ----

  /** Every workstream of the deal, open ones first (due soonest), then done and dropped (newest first). */
  list(userId: string, ws: string, dealId: string): Workstream[] {
    this.assert(userId, ws, dealId, "read");
    const rows = (this.db.prepare("SELECT * FROM workstreams WHERE workspace = ? AND opportunity_id = ?").all(ws, dealId) as Record<string, unknown>[]).map(toRow);
    const open = openOf(rows);
    return [...open, ...rows.filter((r) => !isOpenStatus(r.status)).sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id))];
  }

  get(userId: string, ws: string, dealId: string, id: string): Workstream {
    this.assert(userId, ws, dealId, "read");
    const r = this.db.prepare("SELECT * FROM workstreams WHERE id = ? AND workspace = ? AND opportunity_id = ?").get(id, ws, dealId) as Record<string, unknown> | undefined;
    if (!r) throw new HttpError(404, "Workstream not found");
    return toRow(r);
  }

  /** How many workstreams of the deal are open. 0 for a caller outside the deal's space: they see nothing of it. */
  openCount(userId: string, ws: string, dealId: string): number {
    if (!this.mayRead(userId, ws, dealId)) return 0;
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM workstreams WHERE workspace = ? AND opportunity_id = ? AND status IN ('idea','proposed','agreed','scheduled')").get(ws, dealId) as { n: number }).n);
  }

  /** How many workstreams of the deal are agreed or scheduled (work to deliver): what turns a meeting's guessed type to delivery. 0 outside the caller's space. */
  agreedCount(userId: string, ws: string, dealId: string): number {
    if (!this.mayRead(userId, ws, dealId)) return 0;
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM workstreams WHERE workspace = ? AND opportunity_id = ? AND status IN ('agreed','scheduled')").get(ws, dealId) as { n: number }).n);
  }

  /** The append-only log of the deal, newest first. */
  changes(userId: string, ws: string, dealId: string, limit = 500): WorkstreamChange[] {
    this.assert(userId, ws, dealId, "read");
    return (this.db.prepare("SELECT * FROM workstream_changes WHERE workspace = ? AND opportunity_id = ? ORDER BY at DESC, rowid DESC LIMIT ?").all(ws, dealId, limit) as Record<string, unknown>[]).map((r) => ({
      id: String(r.id), workstream_id: String(r.workstream_id), at: String(r.at), kind: r.kind as ChangeKind, source: String(r.source), title: String(r.title),
      from_status: (r.from_status as string | null) ?? null, to_status: (r.to_status as string | null) ?? null, summary: String(r.summary), meeting_id: (r.meeting_id as string | null) ?? null, bot_id: (r.actor_bot_id as string | null) ?? null,
    }));
  }

  // ---- writes ----

  private append(w: Workstream, a: { actor_id: string; kind: ChangeKind; source: string; from_status?: string | null; to_status?: string | null; summary: string; meeting_id?: string | null }) {
    this.db
      .prepare("INSERT INTO workstream_changes (id, workstream_id, workspace, space_id, opportunity_id, at, actor_id, actor_bot_id, source, kind, title, from_status, to_status, summary, meeting_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(nid("wc"), w.id, w.workspace, w.space_id, w.opportunity_id, now(), a.actor_id, currentActor()?.bot_id ?? null, a.source, a.kind, w.title, a.from_status ?? null, a.to_status ?? null, clipText(a.summary, 200), a.meeting_id ?? null);
  }

  /** Adds a workstream (a person, by hand). Logs "created". */
  create(userId: string, ws: string, dealId: string, input: WorkstreamInput, opts: { source?: string; meeting_id?: string | null } = {}): Workstream {
    this.assert(userId, ws, dealId, "write");
    const have = Number((this.db.prepare("SELECT COUNT(*) AS n FROM workstreams WHERE workspace = ? AND opportunity_id = ?").get(ws, dealId) as { n: number }).n);
    if (have >= WORKSTREAMS_PER_DEAL_MAX) throw new HttpError(400, `An account holds at most ${WORKSTREAMS_PER_DEAL_MAX} workstreams. Drop some first.`);
    const id = nid("wk");
    const t = now();
    this.db
      .prepare("INSERT INTO workstreams (id, workspace, space_id, opportunity_id, kind, title, owner_us, owner_them, status, next_step, due, proof_ref, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, ws, this.spaceOf(ws, dealId), dealId, input.kind, input.title, input.owner_us, input.owner_them, input.status, input.next_step, input.due, input.proof_ref, userId, t, t);
    const made = this.get(userId, ws, dealId, id);
    this.append(made, { actor_id: userId, kind: "created", source: opts.source ?? "manual", to_status: made.status, summary: `Added: ${made.title}`, meeting_id: opts.meeting_id });
    return made;
  }

  /**
   * Changes the fields that were sent. Logs one entry: "status" when the status moved (and the other fields with it), "updated" for the rest.
   * A patch that changes nothing writes nothing and logs nothing. Returns the row as it now stands.
   */
  update(userId: string, ws: string, dealId: string, id: string, patch: WorkstreamPatch, opts: { source?: string; meeting_id?: string | null } = {}): Workstream {
    this.assert(userId, ws, dealId, "write");
    const was = this.get(userId, ws, dealId, id);
    const diff = diffOf(was, patch);
    const fields = Object.keys(diff);
    if (!fields.length) return was;
    const next = { ...was, ...patch } as Workstream;
    this.db.prepare("UPDATE workstreams SET kind = ?, title = ?, owner_us = ?, owner_them = ?, status = ?, next_step = ?, due = ?, proof_ref = ?, updated_at = ? WHERE id = ?").run(next.kind, next.title, next.owner_us, next.owner_them, next.status, next.next_step, next.due, next.proof_ref, now(), id);
    const moved = "status" in diff;
    this.append(next, { actor_id: userId, kind: moved ? "status" : "updated", source: opts.source ?? "manual", from_status: moved ? was.status : null, to_status: moved ? next.status : null, summary: moved ? `${next.title}: ${was.status} to ${next.status}` : `${next.title}: changed ${fields.join(", ")}`, meeting_id: opts.meeting_id });
    return this.get(userId, ws, dealId, id);
  }

  // ---- proposals ----

  private proposalKey(kind: ProposalKind, workstreamId: string | null, payload: unknown, meetingId: string | null): string {
    return createHash("sha256").update(JSON.stringify([kind, workstreamId ?? "", meetingId ?? "", payload])).digest("hex").slice(0, 40);
  }

  private pendingCount(ws: string, dealId: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM workstream_proposals WHERE workspace = ? AND opportunity_id = ? AND status = 'pending'").get(ws, dealId) as { n: number }).n);
  }

  /**
   * Records a proposal: a new workstream (`input`, validated here) or a change to one (`patch`, validated here and against an existing row).
   * Writes nothing to the workstreams themselves. A replay (same meeting, same content) returns the first proposal. The caller has passed
   * its own permission check; the deal wall is applied here. `owner` is whose account the proposal belongs to (the meeting's owner, the bot's owner).
   */
  propose(userId: string, ws: string, dealId: string, p: { workstream_id?: string | null; raw: unknown }, source: ProposalSource): { proposal: Proposal; created: boolean } {
    this.assert(userId, ws, dealId, "write");
    const update = Boolean(p.workstream_id);
    let payload: WorkstreamInput | WorkstreamPatch;
    if (update) {
      this.get(userId, ws, dealId, p.workstream_id!);
      payload = parseWorkstreamPatch(p.raw);
    } else payload = parseWorkstream(p.raw);
    const kind: ProposalKind = update ? "update" : "new";
    const meeting = source.meeting_id ?? null;
    const key = this.proposalKey(kind, p.workstream_id ?? null, payload, meeting);
    const first = this.db.prepare("SELECT * FROM workstream_proposals WHERE workspace = ? AND opportunity_id = ? AND key = ? AND status = 'pending'").get(ws, dealId, key) as Record<string, unknown> | undefined;
    if (first) return { proposal: this.proposalOf(first, ws, dealId), created: false };
    if (this.pendingCount(ws, dealId) >= PENDING_MAX) throw new HttpError(429, `Too many proposals wait on this account (${PENDING_MAX}). Confirm or dismiss some first.`);
    const id = nid("wp");
    this.db
      .prepare("INSERT INTO workstream_proposals (id, key, workspace, space_id, opportunity_id, workstream_id, kind, payload_json, quote, meeting_id, owner_id, proposed_by, bot_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)")
      .run(id, key, ws, this.spaceOf(ws, dealId), dealId, p.workstream_id ?? null, kind, JSON.stringify(payload), clipText(source.quote, QUOTE_MAX), meeting, userId, source.by, currentActor()?.bot_id ?? null, now());
    return { proposal: this.proposalOf(this.db.prepare("SELECT * FROM workstream_proposals WHERE id = ?").get(id) as Record<string, unknown>, ws, dealId), created: true };
  }

  /** `viewer` set: the quote (words from a meeting the viewer may not open) is shown only when the viewer passes the row rule on the proposal's owner. */
  private proposalOf(r: Record<string, unknown>, ws: string, dealId: string, viewer?: string): Proposal {
    let payload: WorkstreamInput | WorkstreamPatch = {};
    try {
      payload = JSON.parse(String(r.payload_json)) as WorkstreamInput | WorkstreamPatch;
    } catch {
      /* a row that cannot be read proposes nothing */
    }
    const target = r.workstream_id ? (this.db.prepare("SELECT title FROM workstreams WHERE id = ? AND workspace = ? AND opportunity_id = ?").get(String(r.workstream_id), ws, dealId) as { title: string } | undefined) : undefined;
    return { id: String(r.id), kind: r.kind as ProposalKind, workstream_id: (r.workstream_id as string | null) ?? null, workstream_title: target?.title ?? null, payload, quote: viewer === undefined || this.mayQuote(viewer, r, ws, dealId) ? String(r.quote ?? "") : "", meeting_id: (r.meeting_id as string | null) ?? null, proposed_by: String(r.proposed_by), bot_id: (r.bot_id as string | null) ?? null, status: r.status as ProposalStatus, created_at: String(r.created_at), decided_at: (r.decided_at as string | null) ?? null };
  }

  /** The quote of a proposal is a line of the meeting it came from: the caller sees it only when they may reach a row of that owner in this deal's space. */
  private mayQuote(userId: string, r: Record<string, unknown>, ws: string, dealId: string): boolean {
    return this.access ? this.access.mayRow(userId, { owner_id: String(r.owner_id), workspace: ws, opportunity_id: dealId }, "read") : String(r.owner_id) === userId;
  }

  /** The proposals of a deal that still wait, oldest first. The quote is left out for a caller who may not open the owner's meeting. */
  pending(userId: string, ws: string, dealId: string): Proposal[] {
    this.assert(userId, ws, dealId, "read");
    return (this.db.prepare("SELECT * FROM workstream_proposals WHERE workspace = ? AND opportunity_id = ? AND status = 'pending' ORDER BY created_at, rowid").all(ws, dealId) as Record<string, unknown>[]).map((r) => this.proposalOf(r, ws, dealId, userId));
  }

  /**
   * Confirms one proposal: a new workstream is made, or the change is applied, and the log says so (source "proposal"). One click, atomic:
   * the proposal turns confirmed and the workstream changes together or not at all. A proposal already decided is a 409 and changes nothing.
   * A bot never confirms (a proposal is only ever decided by a person).
   */
  confirm(userId: string, ws: string, dealId: string, proposalId: string): { proposal: Proposal; workstream: Workstream } {
    this.assert(userId, ws, dealId, "write");
    if (currentActor()) throw new HttpError(403, "A bot proposes; a person confirms.");
    const row = this.db.prepare("SELECT * FROM workstream_proposals WHERE id = ? AND workspace = ? AND opportunity_id = ?").get(proposalId, ws, dealId) as Record<string, unknown> | undefined;
    if (!row) throw new HttpError(404, "Proposal not found");
    if (row.status !== "pending") throw new HttpError(409, `That proposal was already ${String(row.status)}.`);
    const p = this.proposalOf(row, ws, dealId);
    // A change is a reading of the account as it stood then: if the workstream was closed or edited since, the person looks again.
    if (p.kind === "update") {
      const target = this.get(userId, ws, dealId, p.workstream_id!);
      if (!isOpenStatus(target.status)) throw new HttpError(409, "That workstream is no longer open. Dismiss the proposal.");
      if (target.updated_at > p.created_at) throw new HttpError(409, "That workstream changed after this was proposed. Dismiss it and look again.");
    }
    this.db.exec("BEGIN");
    try {
      // The payload was validated when it was proposed; it is read again here so a row edited by hand cannot write what the API would refuse.
      const made = p.kind === "new" ? this.create(userId, ws, dealId, parseWorkstream(p.payload), { source: "proposal", meeting_id: p.meeting_id }) : this.update(userId, ws, dealId, p.workstream_id!, parseWorkstreamPatch(p.payload), { source: "proposal", meeting_id: p.meeting_id });
      this.db.prepare("UPDATE workstream_proposals SET status = 'confirmed', decided_by = ?, decided_at = ? WHERE id = ?").run(userId, now(), proposalId);
      this.db.exec("COMMIT");
      return { proposal: this.proposalOf(this.db.prepare("SELECT * FROM workstream_proposals WHERE id = ?").get(proposalId) as Record<string, unknown>, ws, dealId), workstream: made };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Dismisses one proposal. The row stays as a record. A proposal already decided is a 409. */
  dismiss(userId: string, ws: string, dealId: string, proposalId: string): Proposal {
    this.assert(userId, ws, dealId, "write");
    if (currentActor()) throw new HttpError(403, "A bot proposes; a person decides.");
    const row = this.db.prepare("SELECT * FROM workstream_proposals WHERE id = ? AND workspace = ? AND opportunity_id = ?").get(proposalId, ws, dealId) as Record<string, unknown> | undefined;
    if (!row) throw new HttpError(404, "Proposal not found");
    if (row.status !== "pending") throw new HttpError(409, `That proposal was already ${String(row.status)}.`);
    this.db.prepare("UPDATE workstream_proposals SET status = 'dismissed', decided_by = ?, decided_at = ? WHERE id = ?").run(userId, now(), proposalId);
    return this.proposalOf(this.db.prepare("SELECT * FROM workstream_proposals WHERE id = ?").get(proposalId) as Record<string, unknown>, ws, dealId);
  }

  // ---- the account's own data ----

  exportFor(userId: string) {
    return {
      workstreams: this.db.prepare("SELECT * FROM workstreams WHERE created_by = ? ORDER BY created_at").all(userId),
      workstream_changes: this.db.prepare("SELECT * FROM workstream_changes WHERE actor_id = ? ORDER BY at").all(userId),
      workstream_proposals: this.db.prepare("SELECT * FROM workstream_proposals WHERE owner_id = ? ORDER BY created_at").all(userId),
    };
  }
  /**
   * Account deletion. Workstreams and their log are shared with the people who work the account, so they stay and only lose the person (the author is
   * blanked, as for case notes). A proposal already decided holds no shared value and goes; one still waiting stays, with no owner.
   */
  deleteFor(userId: string) {
    this.db.prepare("UPDATE workstreams SET created_by = '' WHERE created_by = ?").run(userId);
    this.db.prepare("UPDATE workstream_changes SET actor_id = '' WHERE actor_id = ?").run(userId);
    this.db.prepare("DELETE FROM workstream_proposals WHERE owner_id = ? AND status <> 'pending'").run(userId);
    this.db.prepare("UPDATE workstream_proposals SET owner_id = '', decided_by = NULL WHERE owner_id = ?").run(userId);
    this.db.prepare("UPDATE workstream_proposals SET decided_by = NULL WHERE decided_by = ?").run(userId);
  }
  countFor(userId: string): { workstreams: number; workstream_changes: number; workstream_proposals: number } {
    const n = (sql: string) => Number((this.db.prepare(sql).get(userId) as { n: number }).n);
    return { workstreams: n("SELECT COUNT(*) AS n FROM workstreams WHERE created_by = ?"), workstream_changes: n("SELECT COUNT(*) AS n FROM workstream_changes WHERE actor_id = ?"), workstream_proposals: n("SELECT COUNT(*) AS n FROM workstream_proposals WHERE owner_id = ?") };
  }
}
