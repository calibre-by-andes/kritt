/**
 * Proposals: what a bot writes for its own lane (and, as suggestions, for the workspace floor). A proposal never takes effect by
 * itself. It sits here as pending until the owner locks it (a new lane or floor version is saved from it) or rejects it with a note.
 * Only locked versions live in bot_lanes and mandate, so enforcement, the check, GET /api/me and the rota never read this table.
 * The history keeps every proposal with its status, who proposed it, the reason, the owner's note and the version it produced.
 * Proposal bodies are never written to a log.
 */
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";
import { HttpError } from "./store.ts";

export const PROPOSAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS lane_proposals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('lane', 'floor')),
  bot_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  workspace TEXT,
  json TEXT NOT NULL,
  patch_json TEXT,
  base_version INTEGER NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'locked', 'rejected')),
  proposed_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  note TEXT NOT NULL DEFAULT '',
  result_version INTEGER,
  edited INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS lane_proposals_bot ON lane_proposals(bot_id, proposed_at);
CREATE INDEX IF NOT EXISTS lane_proposals_owner ON lane_proposals(owner_id, status);
`;

export type ProposalKind = "lane" | "floor";
export type ProposalStatus = "pending" | "locked" | "rejected";
export type Proposal = {
  id: string;
  kind: ProposalKind;
  bot_id: string;
  owner_id: string;
  workspace: string | null;
  /** The lane or floor as it stood when the bot wrote it. Shown in the history; a decision merges the patch onto the current version instead. */
  proposed: unknown;
  /** Only the parts the bot sent. */
  patch: Record<string, unknown>;
  base_version: number;
  reason: string;
  status: ProposalStatus;
  proposed_at: string;
  decided_at: string | null;
  decided_by: string | null;
  note: string;
  result_version: number | null;
  edited: boolean;
};

export const REASON_MAX = 300;
export const NOTE_MAX = 400;
/** A bot can send this many proposals a day. A runaway loop stops here, and the history stays readable. */
export const DAILY_MAX = 20;
const HISTORY_MAX = 200;
const now = () => new Date().toISOString();

const fromRow = (r: Record<string, unknown>): Proposal => ({
  id: r.id as string,
  kind: r.kind as ProposalKind,
  bot_id: r.bot_id as string,
  owner_id: r.owner_id as string,
  workspace: (r.workspace as string | null) ?? null,
  proposed: JSON.parse(r.json as string),
  patch: JSON.parse((r.patch_json as string | null) ?? (r.json as string)) as Record<string, unknown>,
  base_version: Number(r.base_version),
  reason: r.reason as string,
  status: r.status as ProposalStatus,
  proposed_at: r.proposed_at as string,
  decided_at: (r.decided_at as string | null) ?? null,
  decided_by: (r.decided_by as string | null) ?? null,
  note: (r.note as string) ?? "",
  result_version: r.result_version === null || r.result_version === undefined ? null : Number(r.result_version),
  edited: Boolean(r.edited),
});

/** A reason as the API accepts it: text, one line, short. */
export function cleanReason(v: unknown, required: boolean): string {
  if (v !== undefined && v !== null && typeof v !== "string") throw new HttpError(400, "reason must be text.");
  const t = typeof v === "string" ? v.replace(/\u0000/g, "").replace(/\s+/g, " ").trim() : "";
  if (t.length > REASON_MAX) throw new HttpError(400, `The reason is longer than ${REASON_MAX} characters. Keep it to a sentence or two.`);
  if (required && t.length < 3) throw new HttpError(400, "Say why in a short reason (reason): an amendment or a floor suggestion needs one.");
  return t;
}

export class ProposalStore {
  constructor(private db: DatabaseSync) {}

  /** A new pending proposal. A bot has one pending proposal per lane, and one per workspace floor: a newer one replaces the older, which is closed as rejected by the system. */
  create(p: { kind: ProposalKind; bot_id: string; owner_id: string; workspace: string | null; proposed: unknown; patch: Record<string, unknown>; base_version: number; reason: string }): Proposal {
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const recent = Number((this.db.prepare("SELECT COUNT(*) AS n FROM lane_proposals WHERE bot_id = ? AND proposed_at >= ?").get(p.bot_id, since) as { n: number }).n);
    if (recent >= DAILY_MAX) throw new HttpError(429, `A bot may send at most ${DAILY_MAX} proposals a day. Wait for the owner to decide the pending ones.`);
    const id = nid("prop");
    const at = now();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("UPDATE lane_proposals SET status = 'rejected', decided_at = ?, decided_by = 'system', note = ? WHERE bot_id = ? AND kind = ? AND COALESCE(workspace, '') = ? AND status = 'pending'")
        .run(at, "Replaced by a newer proposal from the same bot.", p.bot_id, p.kind, p.workspace ?? "");
      this.db
        .prepare("INSERT INTO lane_proposals (id, kind, bot_id, owner_id, workspace, json, patch_json, base_version, reason, status, proposed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)")
        .run(id, p.kind, p.bot_id, p.owner_id, p.workspace, JSON.stringify(p.proposed), JSON.stringify(p.patch), p.base_version, p.reason, at);
      // The history is long but not endless: decided rows past the newest few hundred of a bot go.
      this.db
        .prepare("DELETE FROM lane_proposals WHERE bot_id = ? AND status != 'pending' AND id NOT IN (SELECT id FROM lane_proposals WHERE bot_id = ? ORDER BY proposed_at DESC, rowid DESC LIMIT ?)")
        .run(p.bot_id, p.bot_id, HISTORY_MAX);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.get(id)!;
  }

  get(id: string): Proposal | null {
    const r = this.db.prepare("SELECT * FROM lane_proposals WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? fromRow(r) : null;
  }

  /** The proposal if this person owns the bot behind it. Anyone else's is the same 404 as a missing one. */
  forOwner(ownerId: string, id: string): Proposal {
    const p = this.get(id);
    if (!p || p.owner_id !== ownerId) throw new HttpError(404, "Proposal not found");
    return p;
  }

  /** A person's proposals, newest first, optionally of one bot and of one status. */
  listForOwner(ownerId: string, o: { bot_id?: string; status?: ProposalStatus; limit?: number } = {}): Proposal[] {
    const where = ["owner_id = ?"];
    const args: (string | number)[] = [ownerId];
    if (o.bot_id) (where.push("bot_id = ?"), args.push(o.bot_id));
    if (o.status) (where.push("status = ?"), args.push(o.status));
    // A retired bot's waiting proposals are closed when it retires; none is ever listed as waiting.
    if (o.status === "pending") where.push("bot_id IN (SELECT id FROM bots WHERE retired_at IS NULL)");
    const rows = this.db.prepare(`SELECT * FROM lane_proposals WHERE ${where.join(" AND ")} ORDER BY proposed_at DESC, rowid DESC LIMIT ?`).all(...args, Math.min(Math.max(o.limit ?? 100, 1), 300)) as Record<string, unknown>[];
    return rows.map(fromRow);
  }

  /** One bot's own history, newest first. */
  listForBot(botId: string, limit = 50): Proposal[] {
    const rows = this.db.prepare("SELECT * FROM lane_proposals WHERE bot_id = ? ORDER BY proposed_at DESC, rowid DESC LIMIT ?").all(botId, Math.min(Math.max(limit, 1), 200)) as Record<string, unknown>[];
    return rows.map(fromRow);
  }

  pendingCount(ownerId: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM lane_proposals WHERE owner_id = ? AND status = 'pending' AND bot_id IN (SELECT id FROM bots WHERE retired_at IS NULL)").get(ownerId) as { n: number }).n);
  }

  pendingOfBot(botId: string): Proposal[] {
    return (this.db.prepare("SELECT * FROM lane_proposals WHERE bot_id = ? AND status = 'pending' ORDER BY proposed_at").all(botId) as Record<string, unknown>[]).map(fromRow);
  }

  /** Decide a pending proposal. A decided one stays decided: a second decision is a 409. */
  decide(id: string, d: { status: "locked" | "rejected"; by: string; note: string; result_version?: number | null; edited?: boolean }) {
    const res = this.db
      .prepare("UPDATE lane_proposals SET status = ?, decided_at = ?, decided_by = ?, note = ?, result_version = ?, edited = ? WHERE id = ? AND status = 'pending'")
      .run(d.status, now(), d.by, d.note.slice(0, NOTE_MAX), d.result_version ?? null, d.edited ? 1 : 0, id);
    if (!res.changes) throw new HttpError(409, "That proposal has already been decided.");
    return this.get(id)!;
  }

  /** Closes every waiting proposal of a bot as rejected by the system, for example when the bot is retired. */
  closeForBot(botId: string, note: string) {
    this.db.prepare("UPDATE lane_proposals SET status = 'rejected', decided_at = ?, decided_by = 'system', note = ? WHERE bot_id = ? AND status = 'pending'").run(now(), note.slice(0, NOTE_MAX), botId);
  }

  /** Runs `work` as one unit. Nothing in it may await: a thrown error undoes everything it wrote, so a saved lane never sits beside an undecided proposal. */
  atomic<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = work();
      this.db.exec("COMMIT");
      return out;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  exportFor(userId: string) {
    return this.db.prepare("SELECT * FROM lane_proposals WHERE owner_id = ? ORDER BY proposed_at").all(userId);
  }
  deleteFor(userId: string) {
    this.db.prepare("DELETE FROM lane_proposals WHERE owner_id = ?").run(userId);
  }
  countFor(userId: string): { lane_proposals: number } {
    return { lane_proposals: Number((this.db.prepare("SELECT COUNT(*) AS n FROM lane_proposals WHERE owner_id = ?").get(userId) as { n: number }).n) };
  }
}
