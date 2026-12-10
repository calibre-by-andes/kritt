// What the nudge last posted, per owner, workspace and bot (`-` is the unowned lane). A group is posted when it has a gap and either was
// never posted, changed (a different digest), or was last posted more than `renudgeDays` ago. A group with no gaps is never posted.
import type { DatabaseSync } from "node:sqlite";

export const RECONCILE_SCHEMA = `
CREATE TABLE IF NOT EXISTS reconcile_posts (
  owner_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  bot_key TEXT NOT NULL,
  digest TEXT NOT NULL,
  posted_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, workspace, bot_key)
);
`;

export const UNOWNED = "-";
export type LastPost = { digest: string; posted_at: string };

/** Whether a group of `gaps` gaps with this digest is due, given what was last posted. Pure. */
export function shouldPost(gaps: number, digest: string, last: LastPost | null, nowMs: number, renudgeDays: number): boolean {
  if (gaps === 0) return false;
  if (!last || last.digest !== digest) return true;
  const at = Date.parse(last.posted_at);
  return !Number.isFinite(at) || nowMs - at > renudgeDays * 86_400_000;
}

export class ReconcileStore {
  constructor(private db: DatabaseSync) {}

  last(ownerId: string, workspace: string, botKey: string): LastPost | null {
    return (this.db.prepare("SELECT digest, posted_at FROM reconcile_posts WHERE owner_id = ? AND workspace = ? AND bot_key = ?").get(ownerId, workspace, botKey) as LastPost | undefined) ?? null;
  }

  ack(ownerId: string, workspace: string, botKey: string, digest: string, at: string) {
    this.db
      .prepare("INSERT INTO reconcile_posts (owner_id, workspace, bot_key, digest, posted_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner_id, workspace, bot_key) DO UPDATE SET digest = excluded.digest, posted_at = excluded.posted_at")
      .run(ownerId, workspace, botKey, digest, at);
  }

  exportFor(ownerId: string) {
    return this.db.prepare("SELECT * FROM reconcile_posts WHERE owner_id = ? ORDER BY workspace, bot_key").all(ownerId);
  }
  deleteFor(ownerId: string) {
    this.db.prepare("DELETE FROM reconcile_posts WHERE owner_id = ?").run(ownerId);
  }
  countFor(ownerId: string): { reconcile_posts: number } {
    return { reconcile_posts: Number((this.db.prepare("SELECT COUNT(*) AS n FROM reconcile_posts WHERE owner_id = ?").get(ownerId) as { n: number }).n) };
  }
}
