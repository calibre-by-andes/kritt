// Stored pages: the nightly copy of each person page and case page, plus the one-row-per-day record of the nightly run.
// The rule: a page is read and written only with its owner AND its workspace; no method here returns a page without both.
// The text is exactly what the renderer produced for one lookup (so a stored page never says more than lookup does), and `log_mark` is the
// workspace's case-event log mark at build time: when the mark has moved on, the page is stale. Nothing here decides currency; callers do.
import type { DatabaseSync } from "node:sqlite";

export const PAGES_SCHEMA = `
CREATE TABLE IF NOT EXISTS derived_pages (
  owner_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  markdown TEXT NOT NULL,
  data_json TEXT NOT NULL,
  log_mark TEXT NOT NULL,
  built_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, workspace, kind, ref)
);
CREATE TABLE IF NOT EXISTS page_runs (
  day TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  summary_json TEXT
);
`;

export type PageKind = "person" | "case";
export type StoredPage = { kind: PageKind; ref: string; markdown: string; data_json: string; log_mark: string; built_at: string };
export type PageRun = { day: string; started_at: string; finished_at: string | null; summary: unknown };

export class PageStore {
  constructor(private db: DatabaseSync) {}

  get(ownerId: string, workspace: string, kind: PageKind, ref: string): StoredPage | null {
    return (this.db.prepare("SELECT kind, ref, markdown, data_json, log_mark, built_at FROM derived_pages WHERE owner_id = ? AND workspace = ? AND kind = ? AND ref = ?").get(ownerId, workspace, kind, ref) as StoredPage | undefined) ?? null;
  }

  put(ownerId: string, workspace: string, page: StoredPage): void {
    this.db
      .prepare("INSERT OR REPLACE INTO derived_pages (owner_id, workspace, kind, ref, markdown, data_json, log_mark, built_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(ownerId, workspace, page.kind, page.ref, page.markdown, page.data_json, page.log_mark, page.built_at);
  }

  deleteOne(ownerId: string, workspace: string, kind: PageKind, ref: string): void {
    this.db.prepare("DELETE FROM derived_pages WHERE owner_id = ? AND workspace = ? AND kind = ? AND ref = ?").run(ownerId, workspace, kind, ref);
  }

  deleteWorkspace(ownerId: string, workspace: string): void {
    this.db.prepare("DELETE FROM derived_pages WHERE owner_id = ? AND workspace = ?").run(ownerId, workspace);
  }

  /** What is stored of one kind in one workspace: refs and times only, never the text. */
  list(ownerId: string, workspace: string, kind: PageKind): { ref: string; log_mark: string; built_at: string }[] {
    return this.db.prepare("SELECT ref, log_mark, built_at FROM derived_pages WHERE owner_id = ? AND workspace = ? AND kind = ? ORDER BY ref").all(ownerId, workspace, kind) as { ref: string; log_mark: string; built_at: string }[];
  }

  /** Counts and the oldest and newest build time of one owner's workspace, for the service status route. */
  stats(ownerId: string, workspace: string): { persons: number; cases: number; oldest: string | null; newest: string | null } {
    const r = this.db
      .prepare("SELECT SUM(kind = 'person') AS p, SUM(kind = 'case') AS c, MIN(built_at) AS lo, MAX(built_at) AS hi FROM derived_pages WHERE owner_id = ? AND workspace = ?")
      .get(ownerId, workspace) as { p: number | null; c: number | null; lo: string | null; hi: string | null };
    return { persons: Number(r.p ?? 0), cases: Number(r.c ?? 0), oldest: r.lo, newest: r.hi };
  }

  /** Several writes as one: a rebuild lands whole or not at all, and one commit is far cheaper than thousands. */
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The nightly run of an Oslo day: the first insert wins, so a restart or a second replica does not run it again. */
  claimRun(day: string, startedAt: string): boolean {
    return Number(this.db.prepare("INSERT OR IGNORE INTO page_runs (day, started_at) VALUES (?, ?)").run(day, startedAt).changes) === 1;
  }
  finishRun(day: string, finishedAt: string, summary: unknown): void {
    this.db.prepare("UPDATE page_runs SET finished_at = ?, summary_json = ? WHERE day = ?").run(finishedAt, JSON.stringify(summary), day);
  }
  lastRun(): PageRun | null {
    const r = this.db.prepare("SELECT day, started_at, finished_at, summary_json FROM page_runs ORDER BY day DESC LIMIT 1").get() as { day: string; started_at: string; finished_at: string | null; summary_json: string | null } | undefined;
    if (!r) return null;
    let summary: unknown = null;
    try {
      summary = r.summary_json ? JSON.parse(r.summary_json) : null;
    } catch {
      /* an unreadable summary is shown as none */
    }
    return { day: r.day, started_at: r.started_at, finished_at: r.finished_at, summary };
  }

  exportFor(ownerId: string) {
    return this.db.prepare("SELECT * FROM derived_pages WHERE owner_id = ? ORDER BY workspace, kind, ref").all(ownerId);
  }
  deleteFor(ownerId: string) {
    this.db.prepare("DELETE FROM derived_pages WHERE owner_id = ?").run(ownerId);
  }
  countFor(ownerId: string): { derived_pages: number } {
    return { derived_pages: Number((this.db.prepare("SELECT COUNT(*) AS n FROM derived_pages WHERE owner_id = ?").get(ownerId) as { n: number }).n) };
  }
}
