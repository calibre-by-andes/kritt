// Who originated a deal and how its sale is shared (rules in src/deal-share-rules.ts). Three tables, all keyed by workspace and deal id, so one
// workspace's records can never be reached with another workspace's path:
//   deal_origin        One row per deal. Set only by an explicit act (recordOrigin), first write wins. The owner's record is confirmed at once; a partner's is a claim
//                      the owner confirms or rejects. Changed only by changeOrigin (owner, with a reason), by an account merge (moveOrigins) and by an account deletion
//                      (anonymiseUser). The database refuses every other update and any delete. Voiding a line never removes it.
//   deal_share_lines   The order lines. Never deleted, only voided with a reason; a voided line is closed.
//   deal_share_events  Append-only log of every change, with the actor. Refuses delete, and update except the anonymising of a deleted account.
// Additive only: CREATE TABLE IF NOT EXISTS, nothing altered (prepareDealShare adds columns to a table an earlier build made). Money is kept in minor units.
//
// The guard: one row in deal_share_guard with three flags. A trigger allows an update only while the flag for that table is exactly 1, and treats a missing row or
// any other value as closed. Only the methods below set a flag, inside a savepoint and around the one statement, so a rolled-back change also rolls the flag back to 0.
// INSERT OR REPLACE and UPDATE OR REPLACE cannot delete a row behind the guard: a BEFORE INSERT trigger refuses a duplicate key, and the identity columns cannot be updated.
// This stops mistakes and scripts that do not know the guard. A person with write access to the database file who knows it can still open the guard or drop the triggers.
import { createHmac, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";
import { HttpError } from "./store.ts";
import { sameFields, summarize, type LineFields, type LineView, type OriginStatus, type OriginView, type ShareKind } from "./deal-share-rules.ts";

export const DEAL_SHARE_SCHEMA = `
CREATE TABLE IF NOT EXISTS deal_origin (
  workspace TEXT NOT NULL,
  deal_id TEXT NOT NULL,
  originator_user_id TEXT,
  originator_label TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  recorded_by TEXT,
  changed_at TEXT,
  changed_by TEXT,
  change_reason TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('claimed', 'confirmed', 'rejected')),
  claimed_by TEXT,
  claimed_by_label TEXT,
  claimed_at TEXT,
  confirmed_by TEXT,
  confirmed_at TEXT,
  reject_reason TEXT,
  PRIMARY KEY (workspace, deal_id)
);
CREATE TABLE IF NOT EXISTS deal_share_lines (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  deal_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('listing', 'systems', 'services')),
  label TEXT NOT NULL,
  amount_minor INTEGER,
  currency TEXT,
  originator_pct REAL,
  fee_pct REAL,
  other_pct REAL,
  tail_months INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  voided_at TEXT,
  voided_by TEXT,
  void_reason TEXT
);
CREATE INDEX IF NOT EXISTS deal_share_lines_deal ON deal_share_lines(workspace, deal_id);
CREATE TABLE IF NOT EXISTS deal_share_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace TEXT NOT NULL,
  deal_id TEXT NOT NULL,
  line_id TEXT,
  event TEXT NOT NULL,
  actor_id TEXT,
  actor_label TEXT NOT NULL,
  via TEXT NOT NULL,
  at TEXT NOT NULL,
  reason TEXT,
  before_json TEXT,
  after_json TEXT
);
CREATE INDEX IF NOT EXISTS deal_share_events_deal ON deal_share_events(workspace, deal_id, id);
CREATE TABLE IF NOT EXISTS deal_share_guard (
  k INTEGER PRIMARY KEY CHECK (k = 1),
  origin_open INTEGER NOT NULL DEFAULT 0 CHECK (origin_open IN (0, 1)),
  events_open INTEGER NOT NULL DEFAULT 0 CHECK (events_open IN (0, 1)),
  lines_open INTEGER NOT NULL DEFAULT 0 CHECK (lines_open IN (0, 1))
);
INSERT INTO deal_share_guard (k, origin_open, events_open, lines_open) SELECT 1, 0, 0, 0 WHERE NOT EXISTS (SELECT 1 FROM deal_share_guard);
DROP TRIGGER IF EXISTS deal_share_guard_no_delete;
DROP TRIGGER IF EXISTS deal_share_guard_no_insert;
DROP TRIGGER IF EXISTS deal_share_guard_values;
DROP TRIGGER IF EXISTS deal_share_events_no_update;
DROP TRIGGER IF EXISTS deal_share_events_identity;
DROP TRIGGER IF EXISTS deal_share_events_no_delete;
DROP TRIGGER IF EXISTS deal_share_events_no_replace;
DROP TRIGGER IF EXISTS deal_origin_no_update;
DROP TRIGGER IF EXISTS deal_origin_identity;
DROP TRIGGER IF EXISTS deal_origin_no_delete;
DROP TRIGGER IF EXISTS deal_origin_no_replace;
DROP TRIGGER IF EXISTS deal_share_lines_identity;
DROP TRIGGER IF EXISTS deal_share_lines_no_update;
DROP TRIGGER IF EXISTS deal_share_lines_closed;
DROP TRIGGER IF EXISTS deal_share_lines_no_delete;
DROP TRIGGER IF EXISTS deal_share_lines_no_replace;
CREATE TRIGGER deal_share_guard_no_delete BEFORE DELETE ON deal_share_guard BEGIN SELECT RAISE(ABORT, 'the guard cannot be removed'); END;
CREATE TRIGGER deal_share_guard_no_insert BEFORE INSERT ON deal_share_guard BEGIN SELECT RAISE(ABORT, 'the guard cannot be replaced'); END;
CREATE TRIGGER deal_share_guard_values BEFORE UPDATE ON deal_share_guard WHEN NEW.k != 1 OR NEW.origin_open NOT IN (0, 1) OR NEW.events_open NOT IN (0, 1) OR NEW.lines_open NOT IN (0, 1) BEGIN SELECT RAISE(ABORT, 'the guard holds 0 or 1'); END;
CREATE TRIGGER deal_share_events_no_update BEFORE UPDATE ON deal_share_events WHEN COALESCE((SELECT events_open FROM deal_share_guard WHERE k = 1), 0) != 1 BEGIN SELECT RAISE(ABORT, 'deal_share_events is append-only'); END;
CREATE TRIGGER deal_share_events_identity BEFORE UPDATE OF id, workspace, deal_id, event, at ON deal_share_events BEGIN SELECT RAISE(ABORT, 'deal_share_events is append-only'); END;
CREATE TRIGGER deal_share_events_no_delete BEFORE DELETE ON deal_share_events BEGIN SELECT RAISE(ABORT, 'deal_share_events is append-only'); END;
CREATE TRIGGER deal_share_events_no_replace BEFORE INSERT ON deal_share_events WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM deal_share_events WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, 'deal_share_events is append-only'); END;
CREATE TRIGGER deal_origin_no_update BEFORE UPDATE ON deal_origin WHEN COALESCE((SELECT origin_open FROM deal_share_guard WHERE k = 1), 0) != 1 AND COALESCE((SELECT events_open FROM deal_share_guard WHERE k = 1), 0) != 1 BEGIN SELECT RAISE(ABORT, 'the originator changes only through the owner, a merge or an account deletion'); END;
CREATE TRIGGER deal_origin_identity BEFORE UPDATE OF workspace, deal_id ON deal_origin BEGIN SELECT RAISE(ABORT, 'the originator record stays on its deal'); END;
CREATE TRIGGER deal_origin_no_delete BEFORE DELETE ON deal_origin BEGIN SELECT RAISE(ABORT, 'the originator record is never deleted'); END;
CREATE TRIGGER deal_origin_no_replace BEFORE INSERT ON deal_origin WHEN EXISTS (SELECT 1 FROM deal_origin WHERE workspace = NEW.workspace AND deal_id = NEW.deal_id) BEGIN SELECT RAISE(ABORT, 'the first originator wins'); END;
CREATE TRIGGER deal_share_lines_identity BEFORE UPDATE OF id, workspace, deal_id, kind, created_at ON deal_share_lines BEGIN SELECT RAISE(ABORT, 'a share line keeps its identity'); END;
CREATE TRIGGER deal_share_lines_no_update BEFORE UPDATE ON deal_share_lines WHEN COALESCE((SELECT lines_open FROM deal_share_guard WHERE k = 1), 0) != 1 AND COALESCE((SELECT events_open FROM deal_share_guard WHERE k = 1), 0) != 1 BEGIN SELECT RAISE(ABORT, 'a share line changes only through an edit or a void, which are logged'); END;
CREATE TRIGGER deal_share_lines_closed BEFORE UPDATE ON deal_share_lines WHEN OLD.voided_at IS NOT NULL AND COALESCE((SELECT events_open FROM deal_share_guard WHERE k = 1), 0) != 1 BEGIN SELECT RAISE(ABORT, 'a voided line is closed'); END;
CREATE TRIGGER deal_share_lines_no_delete BEFORE DELETE ON deal_share_lines BEGIN SELECT RAISE(ABORT, 'a share line is voided, never deleted'); END;
CREATE TRIGGER deal_share_lines_no_replace BEFORE INSERT ON deal_share_lines WHEN EXISTS (SELECT 1 FROM deal_share_lines WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, 'a share line is voided, never replaced'); END;
`;

/** Run before DEAL_SHARE_SCHEMA: brings a table made by an earlier build up to the current shape (columns added, the old one-value guard replaced). Idempotent. */
export function prepareDealShare(db: DatabaseSync): void {
  const cols = (t: string) => new Set((db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((r) => r.name));
  const origin = cols("deal_origin");
  if (origin.size) {
    for (const [name, ddl] of [["status", "TEXT NOT NULL DEFAULT 'confirmed'"], ["claimed_by", "TEXT"], ["claimed_by_label", "TEXT"], ["claimed_at", "TEXT"], ["confirmed_by", "TEXT"], ["confirmed_at", "TEXT"], ["reject_reason", "TEXT"]]) {
      if (!origin.has(name)) db.exec(`ALTER TABLE deal_origin ADD COLUMN ${name} ${ddl}`);
    }
  }
  const guard = cols("deal_share_guard");
  if (guard.size && !guard.has("origin_open")) db.exec("DROP TABLE deal_share_guard");
}

export type ShareEventName = "origin_set" | "origin_claimed" | "origin_confirmed" | "origin_rejected" | "origin_changed" | "origin_not_moved" | "origin_anonymised" | "line_added" | "line_edited" | "line_voided";
export type ShareEvent = { id: number; line_id: string | null; event: ShareEventName; actor_label: string; via: string; at: string; reason: string | null; before: unknown; after: unknown };
/** Who is acting: a person, and how (the browser session, an account merge, an account deletion). */
export type ShareActor = { user_id: string | null; via: string; now?: Date; label?: string };
export type OriginRow = {
  originator_user_id: string | null; originator_label: string; recorded_at: string; recorded_by: string | null; changed_at: string | null; changed_by: string | null; change_reason: string | null;
  status: OriginStatus; claimed_by: string | null; claimed_by_label: string | null; claimed_at: string | null; confirmed_by: string | null; confirmed_at: string | null; reject_reason: string | null;
};

type LineRow = Omit<LineView, "kind"> & { kind: ShareKind; workspace: string; deal_id: string; created_by: string | null; voided_by: string | null };

const iso = (d?: Date) => (d ?? new Date()).toISOString();
const ORIGIN_COLS = "originator_user_id, originator_label, recorded_at, recorded_by, changed_at, changed_by, change_reason, status, claimed_by, claimed_by_label, claimed_at, confirmed_by, confirmed_at, reject_reason";

export class DealShareStore {
  constructor(private db: DatabaseSync) {}

  private label(userId: string | null): string {
    if (!userId) return "System";
    const u = this.db.prepare("SELECT name, email FROM users WHERE id = ?").get(userId) as { name: string | null; email: string } | undefined;
    return (u?.name || u?.email || "Unknown").slice(0, 120);
  }

  /**
   * The key behind "Former member" ids: random, made once and kept in this database (space_meta), so it needs no new setting and an id cannot be recomputed from
   * an old user id by anyone who does not have the database.
   */
  private anonKey(): string {
    const get = () => (this.db.prepare("SELECT value FROM space_meta WHERE key = 'deal_share_anon_key'").get() as { value: string } | undefined)?.value;
    return get() ?? (this.db.prepare("INSERT OR IGNORE INTO space_meta (key, value) VALUES ('deal_share_anon_key', ?)").run(randomBytes(32).toString("hex")), get()!);
  }

  /** "Former member" and a short id that is stable for one account and cannot be turned back into it. */
  formerMember(userId: string): string {
    return `Former member ${createHmac("sha256", this.anonKey()).update(`deal-share-anon:${userId}`).digest("hex").slice(0, 8)}`;
  }

  private tx<T>(work: () => T): T {
    // A savepoint works alone and inside another transaction (a caller may already hold one), and rolls the guard back with the work.
    this.db.exec("SAVEPOINT deal_share");
    try {
      const out = work();
      this.db.exec("RELEASE deal_share");
      return out;
    } catch (error) {
      this.db.exec("ROLLBACK TO deal_share");
      this.db.exec("RELEASE deal_share");
      throw error;
    }
  }

  /** Opens one guard for one piece of work and always closes it again. Call inside tx(). */
  private guarded<T>(which: "origin_open" | "events_open" | "lines_open", work: () => T): T {
    this.db.prepare(`UPDATE deal_share_guard SET ${which} = 1 WHERE k = 1`).run();
    try {
      return work();
    } finally {
      this.db.prepare(`UPDATE deal_share_guard SET ${which} = 0 WHERE k = 1`).run();
    }
  }

  private log(ws: string, deal: string, lineId: string | null, event: ShareEventName, actor: ShareActor, reason: string | null, before: unknown, after: unknown) {
    this.db
      .prepare("INSERT INTO deal_share_events (workspace, deal_id, line_id, event, actor_id, actor_label, via, at, reason, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(ws, deal, lineId, event, actor.user_id, actor.label ?? this.label(actor.user_id), actor.via.slice(0, 80), iso(actor.now), reason, before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after));
  }

  // ---- origin ----

  origin(ws: string, deal: string): OriginRow | null {
    return (this.db.prepare(`SELECT ${ORIGIN_COLS} FROM deal_origin WHERE workspace = ? AND deal_id = ?`).get(ws, deal) as OriginRow | undefined) ?? null;
  }

  /** What a page or a summary shows: a rejected claim is no originator. */
  originView(ws: string, deal: string): OriginView {
    const o = this.origin(ws, deal);
    return o && o.status !== "rejected" ? { originator_label: o.originator_label, recorded_at: o.recorded_at, status: o.status, claimed_by_label: o.claimed_by_label, claimed_at: o.claimed_at } : null;
  }

  /**
   * Records the originator of a deal, by an explicit act: the actor names the person and the date. `confirmed` is for the owner of the platform, who settles it at once;
   * anyone else's is a claim that waits for the owner. The first write wins: while the deal has an originator, claimed or confirmed, this returns false and writes nothing.
   * Only a claim the owner rejected can be replaced by a new one. Never called as a side effect of anything else.
   */
  recordOrigin(ws: string, deal: string, userId: string, recordedAt: string, actor: ShareActor, confirmed: boolean): boolean {
    return this.tx(() => {
      const have = this.origin(ws, deal);
      if (have && have.status !== "rejected") return false;
      const label = this.label(userId);
      const at = iso(actor.now);
      const actorLabel = actor.label ?? this.label(actor.user_id);
      const status: OriginStatus = confirmed ? "confirmed" : "claimed";
      const claim = confirmed ? [null, null, null] : [actor.user_id, actorLabel, at];
      const done = confirmed ? [actor.user_id, at] : [null, null];
      if (!have) {
        this.db.prepare("INSERT INTO deal_origin (workspace, deal_id, originator_user_id, originator_label, recorded_at, recorded_by, status, claimed_by, claimed_by_label, claimed_at, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(ws, deal, userId, label, recordedAt, actor.user_id, status, ...claim, ...done);
      } else {
        this.guarded("origin_open", () => this.db.prepare("UPDATE deal_origin SET originator_user_id = ?, originator_label = ?, recorded_at = ?, recorded_by = ?, status = ?, claimed_by = ?, claimed_by_label = ?, claimed_at = ?, confirmed_by = ?, confirmed_at = ?, reject_reason = NULL WHERE workspace = ? AND deal_id = ?").run(userId, label, recordedAt, actor.user_id, status, ...claim, ...done, ws, deal));
      }
      this.log(ws, deal, null, confirmed ? "origin_set" : "origin_claimed", actor, null, have, { originator_label: label, originator_user_id: userId, recorded_at: recordedAt, status });
      return true;
    });
  }

  /** The owner confirms an open claim. */
  confirmOrigin(ws: string, deal: string, actor: ShareActor): OriginRow {
    return this.tx(() => {
      const have = this.origin(ws, deal);
      if (!have || have.status !== "claimed") throw new HttpError(409, "There is no open claim to confirm.");
      this.guarded("origin_open", () => this.db.prepare("UPDATE deal_origin SET status = 'confirmed', confirmed_by = ?, confirmed_at = ? WHERE workspace = ? AND deal_id = ?").run(actor.user_id, iso(actor.now), ws, deal));
      const after = this.origin(ws, deal)!;
      this.log(ws, deal, null, "origin_confirmed", actor, null, have, after);
      return after;
    });
  }

  /** The owner rejects an open claim, with a reason. The deal then has no originator, and a new claim can be made. */
  rejectOrigin(ws: string, deal: string, reason: string, actor: ShareActor): OriginRow {
    return this.tx(() => {
      const have = this.origin(ws, deal);
      if (!have || have.status !== "claimed") throw new HttpError(409, "There is no open claim to reject.");
      this.guarded("origin_open", () => this.db.prepare("UPDATE deal_origin SET status = 'rejected', reject_reason = ?, confirmed_by = ?, confirmed_at = ? WHERE workspace = ? AND deal_id = ?").run(reason, actor.user_id, iso(actor.now), ws, deal));
      const after = this.origin(ws, deal)!;
      this.log(ws, deal, null, "origin_rejected", actor, reason, have, after);
      return after;
    });
  }

  /** The owner's correction. A reason is required, the earlier originator stays in the log, the result is confirmed, and the date is kept unless one is given. Works on a deal with none recorded too. */
  changeOrigin(ws: string, deal: string, input: { user_id: string; reason: string; recorded_at: string | null }, actor: ShareActor): OriginRow {
    return this.tx(() => {
      const before = this.origin(ws, deal);
      const label = this.label(input.user_id);
      const at = iso(actor.now);
      if (!before) {
        this.db.prepare("INSERT INTO deal_origin (workspace, deal_id, originator_user_id, originator_label, recorded_at, recorded_by, changed_at, changed_by, change_reason, status, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?)").run(ws, deal, input.user_id, label, input.recorded_at ?? at, actor.user_id, at, actor.user_id, input.reason, actor.user_id, at);
      } else {
        this.guarded("origin_open", () => this.db.prepare("UPDATE deal_origin SET originator_user_id = ?, originator_label = ?, recorded_at = ?, changed_at = ?, changed_by = ?, change_reason = ?, status = 'confirmed', confirmed_by = ?, confirmed_at = ?, reject_reason = NULL WHERE workspace = ? AND deal_id = ?").run(input.user_id, label, input.recorded_at ?? before.recorded_at, at, actor.user_id, input.reason, actor.user_id, at, ws, deal));
      }
      const after = this.origin(ws, deal)!;
      this.log(ws, deal, null, "origin_changed", actor, input.reason, before, after);
      return after;
    });
  }

  /**
   * An account merge. A deal whose originator is the source account moves to the target, with the label refreshed and the merge as the reason, only when the
   * target can work in that deal's workspace (`canOriginate`). Otherwise the originator is not moved: it stays as an anonymised "Former member" entry on the
   * source identity and origin_not_moved is logged with the reason. A claim made by the source account follows the same rule.
   */
  moveOrigins(fromId: string, toId: string, actor: ShareActor, reason: string, canOriginate: (userId: string, workspace: string) => boolean): number {
    return this.tx(() => {
      const rows = this.db.prepare("SELECT workspace, deal_id FROM deal_origin WHERE originator_user_id = ? OR claimed_by = ?").all(fromId, fromId) as { workspace: string; deal_id: string }[];
      const toLabel = this.label(toId);
      const gone = this.formerMember(fromId);
      let moved = 0;
      for (const r of rows) {
        const before = this.origin(r.workspace, r.deal_id)!;
        const ok = canOriginate(toId, r.workspace);
        const at = iso(actor.now);
        this.guarded("origin_open", () => {
          if (before.originator_user_id === fromId) {
            if (ok) this.db.prepare("UPDATE deal_origin SET originator_user_id = ?, originator_label = ?, changed_at = ?, changed_by = ?, change_reason = ? WHERE workspace = ? AND deal_id = ?").run(toId, toLabel, at, actor.user_id, reason, r.workspace, r.deal_id);
            else this.db.prepare("UPDATE deal_origin SET originator_user_id = NULL, originator_label = ?, changed_at = ?, changed_by = ?, change_reason = ? WHERE workspace = ? AND deal_id = ?").run(gone, at, actor.user_id, "Not moved in an account merge: the target account does not work in this workspace.", r.workspace, r.deal_id);
          }
          if (before.claimed_by === fromId) {
            if (ok) this.db.prepare("UPDATE deal_origin SET claimed_by = ?, claimed_by_label = ? WHERE workspace = ? AND deal_id = ?").run(toId, toLabel, r.workspace, r.deal_id);
            else this.db.prepare("UPDATE deal_origin SET claimed_by = NULL, claimed_by_label = ? WHERE workspace = ? AND deal_id = ?").run(gone, r.workspace, r.deal_id);
          }
        });
        const after = this.origin(r.workspace, r.deal_id);
        if (ok) { moved++; this.log(r.workspace, r.deal_id, null, "origin_changed", actor, reason, before, after); }
        else this.log(r.workspace, r.deal_id, null, "origin_not_moved", actor, "The target account does not work in this workspace, so the originator was not moved.", before, after);
      }
      return moved;
    });
  }

  /**
   * Account deletion: keep the record, drop the personal data. The originator's label becomes "Former member" and a short id that is stable and cannot be reversed,
   * the user id is cleared, the name or email is replaced in the log (labels and payloads), and one origin_anonymised event is written for each deal. The split history stays.
   * Call before the user row is deleted, or later for an account that no longer exists (anonymiseOrphans).
   */
  anonymiseUser(userId: string, now?: Date): number {
    return this.tx(() => {
      const anon = this.formerMember(userId);
      const origins = this.db.prepare("SELECT workspace, deal_id FROM deal_origin WHERE originator_user_id = ?").all(userId) as { workspace: string; deal_id: string }[];
      const scrub = (json: string | null): string | null => {
        if (!json) return json;
        const walk = (v: unknown): unknown => {
          if (Array.isArray(v)) return v.map(walk);
          if (v && typeof v === "object") {
            const o = v as Record<string, unknown>;
            const hit = o.originator_user_id === userId || o.claimed_by === userId;
            return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, hit && (k === "originator_label" || k === "claimed_by_label") ? anon : x === userId ? null : walk(x)]));
          }
          return v;
        };
        return JSON.stringify(walk(JSON.parse(json)));
      };
      this.guarded("events_open", () => {
        this.db.prepare("UPDATE deal_origin SET originator_user_id = NULL, originator_label = ? WHERE originator_user_id = ?").run(anon, userId);
        this.db.prepare("UPDATE deal_origin SET claimed_by = NULL, claimed_by_label = ? WHERE claimed_by = ?").run(anon, userId);
        for (const col of ["recorded_by", "changed_by", "confirmed_by"]) this.db.prepare(`UPDATE deal_origin SET ${col} = NULL WHERE ${col} = ?`).run(userId);
        this.db.prepare("UPDATE deal_share_events SET actor_label = ?, actor_id = NULL WHERE actor_id = ?").run(anon, userId);
        const rows = this.db.prepare("SELECT id, before_json, after_json FROM deal_share_events WHERE before_json LIKE ? OR after_json LIKE ?").all(`%${userId}%`, `%${userId}%`) as { id: number; before_json: string | null; after_json: string | null }[];
        for (const r of rows) this.db.prepare("UPDATE deal_share_events SET before_json = ?, after_json = ? WHERE id = ?").run(scrub(r.before_json), scrub(r.after_json), r.id);
        this.db.prepare("UPDATE deal_share_lines SET created_by = NULL WHERE created_by = ?").run(userId);
        this.db.prepare("UPDATE deal_share_lines SET voided_by = NULL WHERE voided_by = ?").run(userId);
      });
      for (const o of origins) this.log(o.workspace, o.deal_id, null, "origin_anonymised", { user_id: null, via: "account deleted", now, label: "System" }, "The account of the originator was deleted.", null, { originator_label: anon });
      return origins.length;
    });
  }

  /** At startup: anonymise every account the deal share still names although the user no longer exists (a deletion made by an earlier build, or after a rollback). */
  anonymiseOrphans(): number {
    const ids = new Set<string>();
    const add = (sql: string) => { for (const r of this.db.prepare(sql).all() as { id: string }[]) ids.add(r.id); };
    const gone = (col: string, table: string) => `SELECT DISTINCT ${col} AS id FROM ${table} WHERE ${col} IS NOT NULL AND ${col} NOT IN (SELECT id FROM users)`;
    for (const col of ["originator_user_id", "recorded_by", "changed_by", "claimed_by", "confirmed_by"]) add(gone(col, "deal_origin"));
    add(gone("actor_id", "deal_share_events"));
    add(gone("created_by", "deal_share_lines"));
    add(gone("voided_by", "deal_share_lines"));
    let n = 0;
    for (const id of ids) n += this.anonymiseUser(id);
    return n;
  }

  // ---- lines ----

  private view(r: LineRow): LineView {
    return { id: r.id, kind: r.kind, label: r.label, amount_minor: r.amount_minor, currency: r.currency, originator_pct: r.originator_pct, fee_pct: r.fee_pct, other_pct: r.other_pct, tail_months: r.tail_months, note: r.note, created_at: r.created_at, updated_at: r.updated_at, voided_at: r.voided_at, void_reason: r.void_reason };
  }

  /** The lines of one deal, oldest first. Voided ones are included and marked: they stay part of the record. */
  lines(ws: string, deal: string): LineView[] {
    return (this.db.prepare("SELECT * FROM deal_share_lines WHERE workspace = ? AND deal_id = ? ORDER BY created_at, rowid").all(ws, deal) as unknown as LineRow[]).map((r) => this.view(r));
  }

  /** One line of this deal in this workspace. A line id of another deal or workspace is a 404, so ids cannot be probed across the wall. */
  line(ws: string, deal: string, id: string): LineView {
    const r = this.db.prepare("SELECT * FROM deal_share_lines WHERE id = ? AND workspace = ? AND deal_id = ?").get(id, ws, deal) as unknown as LineRow | undefined;
    if (!r) throw new HttpError(404, "Line not found");
    return this.view(r);
  }

  /** Adds a line. When `origin` is given and the deal has none, the originator is recorded in the same step (an explicit choice of the request, never the caller by default). */
  addLine(ws: string, deal: string, f: LineFields, actor: ShareActor, origin?: { user_id: string; recorded_at: string; confirmed: boolean }): LineView {
    return this.tx(() => {
      if (origin && !this.recordOrigin(ws, deal, origin.user_id, origin.recorded_at, actor, origin.confirmed)) throw new HttpError(409, "An originator is already recorded for this deal.");
      const id = nid("dsl");
      const at = iso(actor.now);
      this.db
        .prepare("INSERT INTO deal_share_lines (id, workspace, deal_id, kind, label, amount_minor, currency, originator_pct, fee_pct, other_pct, tail_months, note, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, ws, deal, f.kind, f.label, f.amount_minor, f.currency, f.originator_pct, f.fee_pct, f.other_pct, f.tail_months, f.note, actor.user_id, at, at);
      const line = this.line(ws, deal, id);
      this.log(ws, deal, id, "line_added", actor, null, null, f);
      return line;
    });
  }

  /** Changes a line by a function of its current fields, so a patch is checked against what is stored. A voided line is closed. An edit that changes nothing writes nothing. */
  editLine(ws: string, deal: string, id: string, change: (current: LineFields) => LineFields, actor: ShareActor): LineView {
    return this.tx(() => {
      const cur = this.line(ws, deal, id);
      if (cur.voided_at) throw new HttpError(409, "This line is voided. Add a new line instead.");
      const before = fieldsOf(cur);
      const next = change(before);
      if (sameFields(before, next)) return cur;
      this.guarded("lines_open", () =>
        this.db
          .prepare("UPDATE deal_share_lines SET label = ?, amount_minor = ?, currency = ?, originator_pct = ?, fee_pct = ?, other_pct = ?, tail_months = ?, note = ?, updated_at = ? WHERE id = ?")
          .run(next.label, next.amount_minor, next.currency, next.originator_pct, next.fee_pct, next.other_pct, next.tail_months, next.note, iso(actor.now), id),
      );
      this.log(ws, deal, id, "line_edited", actor, null, before, next);
      return this.line(ws, deal, id);
    });
  }

  voidLine(ws: string, deal: string, id: string, reason: string, actor: ShareActor): LineView {
    return this.tx(() => {
      const cur = this.line(ws, deal, id);
      if (cur.voided_at) throw new HttpError(409, "This line is already voided.");
      this.guarded("lines_open", () => this.db.prepare("UPDATE deal_share_lines SET voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ? WHERE id = ?").run(iso(actor.now), actor.user_id, reason, iso(actor.now), id));
      this.log(ws, deal, id, "line_voided", actor, reason, fieldsOf(cur), null);
      return this.line(ws, deal, id);
    });
  }

  events(ws: string, deal: string, limit = 50): ShareEvent[] {
    const rows = this.db.prepare("SELECT id, line_id, event, actor_label, via, at, reason, before_json, after_json FROM deal_share_events WHERE workspace = ? AND deal_id = ? ORDER BY id DESC LIMIT ?").all(ws, deal, limit) as { id: number; line_id: string | null; event: ShareEventName; actor_label: string; via: string; at: string; reason: string | null; before_json: string | null; after_json: string | null }[];
    return rows.map((r) => ({ id: r.id, line_id: r.line_id, event: r.event, actor_label: r.actor_label, via: r.via, at: r.at, reason: r.reason, before: r.before_json ? JSON.parse(r.before_json) : null, after: r.after_json ? JSON.parse(r.after_json) : null }));
  }

  /** Read-only summary of a deal's share, for a bot tool to call later. Reads nothing outside this workspace and deal. */
  summary(ws: string, deal: string) {
    return summarize(this.originView(ws, deal), this.lines(ws, deal));
  }
}

const fieldsOf = (l: LineView): LineFields => ({ kind: l.kind, label: l.label, amount_minor: l.amount_minor, currency: l.currency, originator_pct: l.originator_pct, fee_pct: l.fee_pct, other_pct: l.other_pct, tail_months: l.tail_months, note: l.note });
