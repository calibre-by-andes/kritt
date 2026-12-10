// Which method pack a workspace and a deal use. A workspace has a default pack; a deal may override it. When the default of a workspace
// changes, every deal that exists there and has no override of its own is pinned to the pack it used until now, so existing deals keep
// their pack until someone changes it. Every change is logged. The pack only changes how evidence is shown (src/methodology/project.ts).
import type { DatabaseSync } from "node:sqlite";
import { intentsFor } from "./methodology/intents.ts";
import { createPackRegistry, type PackRegistry } from "./methodology/registry.ts";
import type { MethodPack } from "./methodology/types.ts";

export const METHOD_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspace_method (
  workspace TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL,
  set_by TEXT,
  set_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS deal_method (
  workspace TEXT NOT NULL,
  opportunity_id TEXT NOT NULL,
  pack_id TEXT NOT NULL,
  set_by TEXT,
  set_at TEXT NOT NULL,
  PRIMARY KEY (workspace, opportunity_id)
);
CREATE TABLE IF NOT EXISTS method_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  scope TEXT NOT NULL,
  workspace TEXT NOT NULL,
  opportunity_id TEXT,
  from_pack TEXT NOT NULL,
  to_pack TEXT NOT NULL,
  reason TEXT NOT NULL,
  set_by TEXT
);
`;

export type MethodSource = "deal" | "workspace" | "server";
export type MethodChoice = { pack: MethodPack; source: MethodSource };
export type MethodLogRow = { id: number; at: string; scope: "workspace" | "deal"; workspace: string; opportunity_id: string | null; from_pack: string; to_pack: string; reason: string; set_by: string | null };

export class MethodStore {
  readonly registry: PackRegistry;
  constructor(private readonly db: DatabaseSync, registry?: PackRegistry) {
    this.registry = registry ?? createPackRegistry(process.env);
  }

  /** The pack a workspace uses unless a deal overrides it. */
  forWorkspace(workspace: string | null): MethodChoice {
    const row = workspace ? (this.db.prepare("SELECT pack_id FROM workspace_method WHERE workspace = ?").get(workspace) as { pack_id: string } | undefined) : undefined;
    const pack = row && this.registry.get(row.pack_id);
    return pack ? { pack, source: "workspace" } : { pack: this.registry.serverDefault, source: "server" };
  }

  /** The pack of one deal: its own override, else the workspace default, else the server default. */
  forDeal(workspace: string | null, opportunityId: string | null): MethodChoice {
    const row = workspace && opportunityId ? (this.db.prepare("SELECT pack_id FROM deal_method WHERE workspace = ? AND opportunity_id = ?").get(workspace, opportunityId) as { pack_id: string } | undefined) : undefined;
    const pack = row && this.registry.get(row.pack_id);
    return pack ? { pack, source: "deal" } : this.forWorkspace(workspace);
  }

  /** The pack of a board (a meeting): that of its deal when it is linked to one. */
  forBoard(boardId: string): MethodChoice {
    const b = this.db.prepare("SELECT crm_workspace AS ws, crm_opportunity_id AS opp FROM boards WHERE id = ?").get(boardId) as { ws: string | null; opp: string | null } | undefined;
    return this.forDeal(b?.ws ?? null, b?.opp ?? null);
  }

  private log(scope: "workspace" | "deal", workspace: string, opportunityId: string | null, from: string, to: string, reason: string, by: string | null, at: string) {
    this.db.prepare("INSERT INTO method_log (at, scope, workspace, opportunity_id, from_pack, to_pack, reason, set_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(at, scope, workspace, opportunityId, from, to, reason, by);
  }

  private dealsIn(workspace: string): string[] {
    const rows = this.db
      .prepare("SELECT opportunity_id AS id FROM deal_cases WHERE workspace = ? UNION SELECT crm_opportunity_id AS id FROM boards WHERE crm_workspace = ? AND crm_opportunity_id IS NOT NULL")
      .all(workspace, workspace) as { id: string }[];
    return rows.map((r) => r.id);
  }

  /** Sets the default pack of a workspace. Deals that exist there without an override are pinned to the pack they used. Returns how many were pinned. */
  setWorkspace(workspace: string, packId: string, by: string | null, now = new Date().toISOString()): { pinned: number } {
    if (!this.registry.get(packId)) throw new Error(`Unknown method pack "${packId}".`);
    const before = this.forWorkspace(workspace).pack;
    if (before.id === packId && this.db.prepare("SELECT 1 FROM workspace_method WHERE workspace = ?").get(workspace)) return { pinned: 0 };
    let pinned = 0;
    this.db.exec("BEGIN");
    try {
      if (before.id !== packId) {
        for (const id of this.dealsIn(workspace)) {
          if (this.db.prepare("SELECT 1 FROM deal_method WHERE workspace = ? AND opportunity_id = ?").get(workspace, id)) continue;
          this.db.prepare("INSERT INTO deal_method (workspace, opportunity_id, pack_id, set_by, set_at) VALUES (?, ?, ?, ?, ?)").run(workspace, id, before.id, by, now);
          this.log("deal", workspace, id, before.id, before.id, "pinned: the workspace default changed and this deal keeps its pack", by, now);
          pinned++;
        }
      }
      this.db.prepare("INSERT INTO workspace_method (workspace, pack_id, set_by, set_at) VALUES (?, ?, ?, ?) ON CONFLICT(workspace) DO UPDATE SET pack_id = excluded.pack_id, set_by = excluded.set_by, set_at = excluded.set_at").run(workspace, packId, by, now);
      this.log("workspace", workspace, null, before.id, packId, "workspace default changed", by, now);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { pinned };
  }

  /** Sets the pack of one deal. Passing null removes the override, so the deal follows its workspace again. */
  setDeal(workspace: string, opportunityId: string, packId: string | null, by: string | null, now = new Date().toISOString()): void {
    if (packId !== null && !this.registry.get(packId)) throw new Error(`Unknown method pack "${packId}".`);
    const before = this.forDeal(workspace, opportunityId).pack;
    if (packId === null) this.db.prepare("DELETE FROM deal_method WHERE workspace = ? AND opportunity_id = ?").run(workspace, opportunityId);
    else this.db.prepare("INSERT INTO deal_method (workspace, opportunity_id, pack_id, set_by, set_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(workspace, opportunity_id) DO UPDATE SET pack_id = excluded.pack_id, set_by = excluded.set_by, set_at = excluded.set_at").run(workspace, opportunityId, packId, by, now);
    const after = this.forDeal(workspace, opportunityId).pack;
    this.log("deal", workspace, opportunityId, before.id, after.id, packId === null ? "deal follows its workspace again" : "deal pack set", by, now);
  }

  workspaces(): { workspace: string; pack_id: string; set_at: string }[] {
    return this.db.prepare("SELECT workspace, pack_id, set_at FROM workspace_method ORDER BY workspace").all() as { workspace: string; pack_id: string; set_at: string }[];
  }

  history(workspace: string, opportunityId?: string | null, limit = 50): MethodLogRow[] {
    const rows = opportunityId
      ? this.db.prepare("SELECT * FROM method_log WHERE workspace = ? AND opportunity_id = ? ORDER BY id DESC LIMIT ?").all(workspace, opportunityId, limit)
      : this.db.prepare("SELECT * FROM method_log WHERE workspace = ? ORDER BY id DESC LIMIT ?").all(workspace, limit);
    return rows as unknown as MethodLogRow[];
  }
}

/**
 * Migration for databases made before intent tags: adds the column and files every existing item under the intents of its card (and
 * of the words in its text). Idempotent: rows that already carry a tag are left alone.
 */
export function migrateIntents(db: DatabaseSync): number {
  const cols = new Set((db.prepare("PRAGMA table_info(items)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("intents_json")) db.exec("ALTER TABLE items ADD COLUMN intents_json TEXT");
  const rows = db.prepare("SELECT id, field, text FROM items WHERE intents_json IS NULL").all() as { id: string; field: string; text: string }[];
  const set = db.prepare("UPDATE items SET intents_json = ? WHERE id = ?");
  for (const r of rows) set.run(JSON.stringify(intentsFor(r.field, r.text)), r.id);
  return rows.length;
}
