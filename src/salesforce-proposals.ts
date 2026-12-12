// The same pending / human decision / change log / undo lifecycle as Kritt's other
// proposals. A Salesforce target has no Twenty deal id. Its values stay in a
// seller-only, sealed part of the feed, never in a workspace's shared log.
import { createHmac, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { UNDO_DAYS, type ChangeInput, type ChangeRow } from "./changes.ts";
import { PENDING_MAX } from "./workstream-store.ts";
import { sealSecret, openSecret } from "./seal.ts";
import { apply, prepare, reverse, type Prepared, type Applied, type Mutation, type SfRest } from "./salesforce-mutation.ts";
import type { SalesforceLink } from "./salesforce-store.ts";
import { Fault } from "./salesforce-net.ts";

type Status = "pending" | "applying" | "approved" | "rejected" | "undoing" | "undone" | "failed";
type Row = {
  id: string; user_id: string; payload: string; status: Status; change_id: string | null;
  created_at: string; decided_at: string | null; undone_at: string | null;
};
type Snapshot = { proposal: Prepared; result?: Applied };
type Deps = {
  db: DatabaseSync; key: Buffer; now: () => number;
  usable: (userId: string) => SalesforceLink | null;
  session: <T>(userId: string, work: (link: SalesforceLink, rest: SfRest) => Promise<T>) => Promise<T>;
  journal: (input: ChangeInput) => ChangeRow;
};

export function createSalesforceProposals({ db, key, now, usable, session, journal }: Deps) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS salesforce_proposals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES salesforce_links(user_id) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL,
      created_at TEXT NOT NULL, decided_at TEXT, undone_at TEXT, change_id TEXT UNIQUE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS salesforce_pending ON salesforce_proposals(user_id, fingerprint)
      WHERE status IN ('pending','applying');
    CREATE INDEX IF NOT EXISTS salesforce_feed ON salesforce_proposals(user_id, created_at DESC);
    -- A previous process may have dispatched these writes before it stopped.
    -- The seller must check Salesforce. Never retry an uncertain decision.
    UPDATE salesforce_proposals SET status='failed' WHERE status IN ('applying','undoing');
  `);
  const time = () => new Date(now()).toISOString();
  const missing = () => new Fault("proposal_not_found", 404);
  const conflict = () => new Fault("proposal_decided", 409);
  const linkFor = (id: string) => {
    const link = usable(id);
    if (!link) throw new Fault("not_linked", 404);
    return link;
  };
  const aad = (link: SalesforceLink, id: string) => JSON.stringify(["kritt-sf-proposal/v1", link, id]);
  const seal = (link: SalesforceLink, id: string, data: Snapshot) => sealSecret(JSON.stringify(data), key, aad(link, id));
  function open(link: SalesforceLink, row: Row): Snapshot {
    const data = openSecret(row.payload, key, aad(link, row.id));
    if (!data) throw missing();
    return JSON.parse(data) as Snapshot;
  }
  const canUndo = (r: Row) => r.status === "approved" && !!r.decided_at && now() - Date.parse(r.decided_at) <= UNDO_DAYS * 86_400_000;
  function view(link: SalesforceLink, row: Row) {
    const { proposal: p, result } = open(link, row);
    return {
      id: row.id, op: p.op, targetId: p.targetId, targetName: p.targetName, before: p.before, after: p.after,
      status: row.status, created_at: row.created_at, decided_at: row.decided_at, undone_at: row.undone_at,
      record_id: result?.recordId ?? null, can_undo: canUndo(row),
    };
  }
  function get(userId: string, id: string) {
    const row = db.prepare("SELECT * FROM salesforce_proposals WHERE user_id=? AND id=?").get(userId, id) as Row | undefined;
    if (!row) throw missing();
    return row;
  }
  function list(userId: string) {
    const link = linkFor(userId);
    const cutoff = new Date(now() - UNDO_DAYS * 86_400_000).toISOString();
    const rows = db.prepare(`SELECT * FROM salesforce_proposals WHERE user_id=? AND
      (status='pending' OR (status='approved' AND decided_at>=?) OR id IN
       (SELECT id FROM salesforce_proposals WHERE user_id=? ORDER BY created_at DESC, rowid DESC LIMIT 100))
      ORDER BY status='pending' DESC, COALESCE(undone_at,decided_at,created_at) DESC, rowid DESC`).all(userId, cutoff, userId) as Row[];
    return rows.map((row) => view(link, row));
  }

  // The agent can only propose. An identical pending request reuses its review card.
  async function propose(userId: string, mutation: Mutation) {
    return session(userId, async (link, rest) => {
      const proposal = await prepare(rest, mutation);
      if (aad(linkFor(userId), "") !== aad(link, "")) throw missing();
      const fingerprint = createHmac("sha256", key).update(JSON.stringify([link, proposal])).digest("hex");
      const prior = db.prepare("SELECT * FROM salesforce_proposals WHERE user_id=? AND fingerprint=? AND status IN ('pending','applying')").get(userId, fingerprint) as Row | undefined;
      if (prior) return view(link, prior);
      const count = db.prepare("SELECT count(*) AS n FROM salesforce_proposals WHERE user_id=? AND status='pending'").get(userId) as { n: number };
      if (count.n >= PENDING_MAX) throw new Fault("too_many_proposals", 429);
      const id = randomUUID();
      db.prepare("INSERT INTO salesforce_proposals (id,user_id,fingerprint,payload,status,created_at) VALUES (?,?,?,?,'pending',?)")
        .run(id, userId, fingerprint, seal(link, id, { proposal }), time());
      return view(link, get(userId, id));
    });
  }
  function reject(userId: string, id: string) {
    const link = linkFor(userId);
    open(link, get(userId, id));
    if (!db.prepare("UPDATE salesforce_proposals SET status='rejected',decided_at=? WHERE id=? AND user_id=? AND status='pending'").run(time(), id, userId).changes) throw conflict();
  }

  // Claim the decision before the first network await. No transaction spans I/O.
  // If the process dies after dispatch, never turn an in-flight write back into a pending one.
  async function decide(userId: string, id: string, undo: boolean): Promise<ChangeRow> {
    const link = linkFor(userId);
    const row = get(userId, id);
    const snapshot = open(link, row);
    const { proposal } = snapshot;
    if (undo && row.status === "approved" && !canUndo(row)) throw new Fault("undo_expired", 410);
    const from = undo ? "approved" : "pending";
    const busy = undo ? "undoing" : "applying";
    if (row.status !== from || (undo && (!snapshot.result || !row.change_id))) throw conflict();
    if (!db.prepare("UPDATE salesforce_proposals SET status=? WHERE id=? AND user_id=? AND status=?").run(busy, id, userId, from).changes) throw conflict();
    let dispatched = false;
    try {
      await session(userId, async (actual, rest) => {
        if (aad(actual, id) !== aad(link, id)) throw missing();
        if (undo) await reverse(rest, proposal, snapshot.result!);
        else snapshot.result = await apply(rest, proposal);
        dispatched = true;
      });
      const at = time();
      const payload = seal(link, id, snapshot);
      db.exec("BEGIN IMMEDIATE");
      try {
        const action = "sf_" + proposal.op;
        const entry = journal({
          user_id: userId, workspace: "salesforce", record_type: "salesforce", record_id: id,
          op: undo ? "undo:" + action : action, source: "ui", request_id: id,
          before: { status: from }, after: { status: undo ? "undone" : "approved" },
        });
        if (undo) db.prepare("UPDATE change_log SET undone_at=? WHERE id=? AND user_id=?").run(at, row.change_id, userId);
        const saved = db.prepare("UPDATE salesforce_proposals SET status=?, payload=?, decided_at=?, undone_at=?, change_id=? WHERE user_id=? AND id=? AND status=?")
          .run(undo ? "undone" : "approved", payload, undo ? row.decided_at : at, undo ? at : null, row.change_id ?? entry.id, userId, id, busy);
        if (!saved.changes) throw missing();
        db.exec("COMMIT");
        return entry;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } catch (error) {
      const uncertain = dispatched || (error instanceof Fault && error.code === "write_uncertain");
      db.prepare("UPDATE salesforce_proposals SET status=? WHERE id=? AND user_id=? AND status=?").run(uncertain ? "failed" : from, id, userId, busy);
      if (uncertain) throw new Fault("write_uncertain");
      throw error;
    }
  }
  return { propose, list, reject, approve: (userId: string, id: string) => decide(userId, id, false), undo: (userId: string, id: string) => decide(userId, id, true) };
}
