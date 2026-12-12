/**
 * Owner-only account merge: move everything one Kritt user owns to another user. Only ownership changes; no row is
 * rewritten, dropped or deduplicated. Rows that hang off a moved board or case (sessions, items, events, station state,
 * prep, CRM notes, case files and models) have no user column and follow their parent.
 */
import type { DatabaseSync } from "node:sqlite";
import { countUserContracts, moveUserContracts } from "./contract-store.ts";
import { nid } from "./ids.ts";
import { HttpError, type Store } from "./store.ts";

/** Tables with a user column that the merge reassigns. Every table with such a column must be listed here or in REVOKED_TABLES. */
export const MOVED_TABLES: { table: string; column: string }[] = [
  { table: "boards", column: "owner_id" },
  { table: "cases", column: "owner_id" },
  { table: "deal_cases", column: "owner_id" },
  { table: "deal_origin", column: "originator_user_id" },
  { table: "rehearsals", column: "owner_id" },
  { table: "live_meetings", column: "owner_id" },
  { table: "person_corrections", column: "owner_id" },
  { table: "workstream_proposals", column: "owner_id" },
  { table: "workstreams", column: "created_by" },
  { table: "workstream_changes", column: "actor_id" },
  { table: "case_notes", column: "author_user_id" },
  { table: "api_tokens", column: "user_id" },
  { table: "bots", column: "owner_id" },
  { table: "mandate_checks", column: "owner_id" },
  { table: "bot_activity", column: "owner_id" },
  { table: "case_events", column: "owner_id" },
  { table: "reconcile_posts", column: "owner_id" },
  { table: "erasure_log", column: "owner_id" },
  { table: "event_source_pins", column: "owner_id" },
  { table: "lane_proposals", column: "owner_id" },
  { table: "shelf_entries", column: "owner_id" },
  { table: "shelf_entries", column: "added_by_user_id" },
  { table: "shelf_versions", column: "edited_by_user_id" },
  { table: "oauth_grants", column: "user_id" },
  { table: "oauth_codes", column: "user_id" },
  { table: "crm_audit", column: "user_id" },
  { table: "mcp_audit", column: "user_id" },
  { table: "change_log", column: "user_id" },
  { table: "ask_usage", column: "user_id" },
];

/**
 * Tables with a user column that are deleted for the source user instead of moved: live sign-ins, and the stored person and case pages,
 * which are derived copies keyed by owner (moving them could collide with the target's own) and are rebuilt from the merged events, and the
 * pin removal queue, keyed by owner and path (a moved row could collide with the target's). A removal still queued for the source user is
 * dropped by a merge: the file it names stays on the NUC until it is deleted by hand.
 */
export const REVOKED_TABLES: { table: string; column: string }[] = [{ table: "auth_sessions", column: "user_id" }, { table: "derived_pages", column: "owner_id" }, { table: "pin_removals", column: "owner_id" }, /* space memberships: the target keeps its own; add them to the spaces again if needed */ { table: "space_members", column: "user_id" }, { table: "workspace_partners", column: "user_id" }, /* the cached brief of a meeting is a cache, rebuilt from the target's own records */ { table: "meeting_briefs", column: "user_id" }, /* a Salesforce link is sealed to its own account and never moves; the server revokes it first */ { table: "salesforce_links", column: "user_id" }];

/** Rows that follow a moved parent, counted so the dry run shows the full picture. */
const TRAVELS_WITH: { table: string; sql: string }[] = [
  { table: "sessions", sql: "SELECT COUNT(*) AS n FROM sessions t JOIN boards b ON b.id = t.board_id WHERE b.owner_id = ?" },
  { table: "items", sql: "SELECT COUNT(*) AS n FROM items t JOIN boards b ON b.id = t.board_id WHERE b.owner_id = ?" },
  { table: "events", sql: "SELECT COUNT(*) AS n FROM events t JOIN boards b ON b.id = t.board_id WHERE b.owner_id = ?" },
  { table: "station_state", sql: "SELECT COUNT(*) AS n FROM station_state t JOIN boards b ON b.id = t.board_id WHERE b.owner_id = ?" },
  { table: "board_prep", sql: "SELECT COUNT(*) AS n FROM board_prep t JOIN boards b ON b.id = t.board_id WHERE b.owner_id = ?" },
  { table: "crm_notes", sql: "SELECT COUNT(*) AS n FROM crm_notes t JOIN boards b ON b.id = t.board_id WHERE b.owner_id = ?" },
  { table: "case_files", sql: "SELECT COUNT(*) AS n FROM case_files t JOIN cases c ON c.id = t.case_id WHERE c.owner_id = ?" },
  { table: "case_scripts", sql: "SELECT COUNT(*) AS n FROM case_scripts t JOIN cases c ON c.id = t.case_id WHERE c.owner_id = ?" },
  { table: "rehearsal_turns", sql: "SELECT COUNT(*) AS n FROM rehearsal_turns t JOIN rehearsals r ON r.id = t.rehearsal_id WHERE r.owner_id = ?" },
  { table: "case_models", sql: "SELECT COUNT(*) AS n FROM case_models t JOIN cases c ON c.id = t.case_id WHERE c.owner_id = ?" },
  { table: "case_attendees", sql: "SELECT COUNT(*) AS n FROM case_attendees t JOIN deal_cases c ON c.id = t.deal_case_id WHERE c.owner_id = ?" },
  { table: "business_case", sql: "SELECT COUNT(*) AS n FROM business_case t JOIN deal_cases c ON c.id = t.deal_case_id WHERE c.owner_id = ?" },
];

export type MergeCounts = { moves: Record<string, number>; travels_with: Record<string, number>; revoked: Record<string, number> };

export function countMerge(db: DatabaseSync, fromId: string): MergeCounts {
  const one = (sql: string) => Number((db.prepare(sql).get(fromId) as { n: number }).n);
  const moves: Record<string, number> = {};
  // A table listed twice (shelf_entries) reports its first column under the table name and the others as table.column.
  for (const { table, column } of MOVED_TABLES) moves[table in moves ? `${table}.${column}` : table] = one(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`);
  const travels_with: Record<string, number> = {};
  for (const { table, sql } of TRAVELS_WITH) travels_with[table] = one(sql);
  const cs = countUserContracts(db, fromId);
  // Contract rows are listed only when there are some, so a merge with none reads as before.
  if (cs.contracts) moves.contracts = cs.contracts;
  if (cs.events) moves["contract_events.actor"] = cs.events;
  const revoked: Record<string, number> = {};
  for (const { table, column } of REVOKED_TABLES) revoked[table] = one(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`);
  return { moves, travels_with, revoked };
}

/** Resolve and validate both accounts. Throws 400 (same user or missing email), 404 (unknown), 409 (target not active). */
export function resolveMerge(store: Store, fromEmail: unknown, toEmail: unknown) {
  const from = String(fromEmail ?? "").trim().toLowerCase();
  const to = String(toEmail ?? "").trim().toLowerCase();
  if (!from.includes("@") || !to.includes("@")) throw new HttpError(400, "from_email and to_email are required.");
  if (from === to) throw new HttpError(400, "from_email and to_email must be different accounts.");
  const fromUser = store.userByEmail(from);
  const toUser = store.userByEmail(to);
  if (!fromUser) throw new HttpError(404, "Source account not found");
  if (!toUser) throw new HttpError(404, "Target account not found");
  if (toUser.status !== "active") throw new HttpError(409, "The target account must be active.");
  return { fromUser, toUser };
}

/**
 * Move everything in one transaction. A row that would break a unique key stays on the source account (the target's row
 * wins); per-user settings on the users row (privacy consent, MCP transcript setting) are never copied. The source
 * account is suspended, its sign-ins are removed and an audit row (emails and counts only) is written.
 */
export function mergeUsers(store: Store, actorEmail: string, fromId: string, toId: string, canOriginate?: (userId: string, workspace: string) => boolean): MergeCounts & { kept_on_source: Record<string, number> } {
  const db = store.database;
  const counts = countMerge(db, fromId);
  const kept_on_source: Record<string, number> = {};
  const at = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const seen = new Set<string>();
    const actorId = (db.prepare("SELECT id FROM users WHERE email = ?").get(actorEmail) as { id: string } | undefined)?.id ?? null;
    // Assistant access moves, but the source seller cannot give consent for the destination's Salesforce account.
    db.prepare("UPDATE oauth_codes SET sf_consent_version = 0 WHERE user_id = ?").run(fromId);
    db.prepare("UPDATE oauth_grants SET sf_consent_version = 0 WHERE user_id = ?").run(fromId);
    for (const { table, column } of MOVED_TABLES) {
      // The originator of a deal is moved by the deal share, which refreshes the label and logs each move with the merge as the reason.
      const result = table === "deal_origin" ? { changes: store.dealShare.moveOrigins(fromId, toId, { user_id: actorId, via: "account merge" }, "Accounts merged by the owner.", canOriginate ?? ((userId, ws) => store.spaces.mine(userId).some((sp) => sp.workspace === ws && sp.role !== "viewer"))) } : db.prepare(`UPDATE OR IGNORE ${table} SET ${column} = ? WHERE ${column} = ?`).run(toId, fromId);
      const left = Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(fromId) as { n: number }).n);
      const key = seen.has(table) ? `${table}.${column}` : table;
      seen.add(table);
      if (left) kept_on_source[key] = left;
      counts.moves[key] = Number(result.changes);
    }
    // Contracts and the actor on their append-only log (src/contract-store.ts).
    const movedContracts = moveUserContracts(db, fromId, toId);
    if (movedContracts.contracts) counts.moves.contracts = movedContracts.contracts;
    if (movedContracts.events) counts.moves["contract_events.actor"] = movedContracts.events;
    for (const { table, column } of REVOKED_TABLES) db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(fromId);
    db.prepare("UPDATE users SET status = 'suspended', decided_at = ?, decided_by = ? WHERE id = ?").run(at, actorEmail, fromId);
    const emailOf = (id: string) => (db.prepare("SELECT email FROM users WHERE id = ?").get(id) as { email: string }).email;
    db.prepare("INSERT INTO admin_audit (id, at, actor_email, action, from_email, to_email, counts_json) VALUES (?, ?, ?, 'merge_users', ?, ?, ?)").run(
      nid("aud"),
      at,
      actorEmail,
      emailOf(fromId),
      emailOf(toId),
      JSON.stringify({ moves: counts.moves, kept_on_source }),
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { ...counts, kept_on_source };
}
