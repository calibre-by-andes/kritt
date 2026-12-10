// Bots: named identities owned by one person, each with its own tokens. A bot can only act inside its owner's data.
// Also who owns a deal or a prep case (a bot, or nobody = the person), kept by Kritt because Twenty has no such field.
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";
import { HttpError, type User } from "./store.ts";

export const BOT_SCHEMA = `
CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  retired_at TEXT
);
CREATE INDEX IF NOT EXISTS bots_owner ON bots(owner_id);
CREATE TABLE IF NOT EXISTS record_owners (
  kind TEXT NOT NULL CHECK (kind IN ('deal', 'case')),
  ref TEXT NOT NULL,
  bot_id TEXT,
  set_by TEXT NOT NULL,
  set_at TEXT NOT NULL,
  PRIMARY KEY (kind, ref)
);
CREATE INDEX IF NOT EXISTS record_owners_bot ON record_owners(bot_id);
`;

/** external_id is the directory seat slug when the directory service made the bot, else null. */
export type Bot = { id: string; owner_id: string; name: string; created_at: string; retired_at: string | null; external_id: string | null };
/** The user a request runs as, plus the bot when a bot token was used, and how they signed in. */
export type Authed = User & { bot?: Bot | null; via?: "session" | "token" };
export type OwnerKind = "deal" | "case";

export const BOT_MAX = 20;
const now = () => new Date().toISOString();
const cleanName = (v: unknown): string => {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (t.length < 2 || t.length > 60) throw new HttpError(400, "Give the bot a name of 2 to 60 characters.");
  return t;
};

export const CHANGE_LOG_SQL = `CREATE TABLE IF NOT EXISTS change_log (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  op TEXT NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('ask', 'ui', 'bot', 'service')),
  request_id TEXT,
  created_at TEXT NOT NULL,
  undone_at TEXT,
  bot_id TEXT
)`;
export const CHANGE_LOG_INDEXES = `
CREATE INDEX IF NOT EXISTS change_log_time ON change_log(created_at);
CREATE INDEX IF NOT EXISTS change_log_user ON change_log(user_id, created_at);
`;

/** Adds the columns this feature needs to tables older databases already have, and lets the change log carry a bot. */
export function migrateBots(db: DatabaseSync) {
  const cols = (t: string) => new Set((db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name));
  if (!cols("api_tokens").has("bot_id")) db.exec("ALTER TABLE api_tokens ADD COLUMN bot_id TEXT");
  if (!cols("deal_postits").has("created_bot_id")) db.exec("ALTER TABLE deal_postits ADD COLUMN created_bot_id TEXT");
  if (!cols("deal_postits").has("escalation_key")) db.exec("ALTER TABLE deal_postits ADD COLUMN escalation_key TEXT");
  if (!cols("bots").has("external_id")) db.exec("ALTER TABLE bots ADD COLUMN external_id TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS bots_owner_external ON bots(owner_id, external_id) WHERE external_id IS NOT NULL AND retired_at IS NULL");
  // Which tokens the directory service minted, so a reissue can revoke exactly those.
  if (!cols("api_tokens").has("minted_by")) db.exec("ALTER TABLE api_tokens ADD COLUMN minted_by TEXT");
  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'change_log'").get() as { sql: string } | undefined)?.sql ?? "";
  if (sql && !sql.includes("'service'")) {
    // SQLite cannot change a CHECK constraint: copy the log into a table that allows the new source, keeping every row.
    db.exec("BEGIN");
    try {
      db.exec("ALTER TABLE change_log RENAME TO change_log_old");
      db.exec("DROP INDEX IF EXISTS change_log_time");
      db.exec("DROP INDEX IF EXISTS change_log_user");
      db.exec("DROP INDEX IF EXISTS change_log_bot");
      db.exec(CHANGE_LOG_SQL);
      const have = cols("change_log_old");
      const shared = (db.prepare("PRAGMA table_info(change_log)").all() as { name: string }[]).map((c) => c.name).filter((n) => have.has(n)).join(", ");
      db.exec(`INSERT INTO change_log (${shared}) SELECT ${shared} FROM change_log_old`);
      db.exec("DROP TABLE change_log_old");
      db.exec(CHANGE_LOG_INDEXES);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } else if (sql && !cols("change_log").has("bot_id")) db.exec("ALTER TABLE change_log ADD COLUMN bot_id TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS change_log_bot ON change_log(bot_id, created_at)");
}

export class BotStore {
  constructor(private db: DatabaseSync) {}

  create(ownerId: string, name: unknown): Bot {
    const clean = cleanName(name);
    const live = this.list(ownerId);
    if (live.length >= BOT_MAX) throw new HttpError(400, `At most ${BOT_MAX} bots per person.`);
    if (live.some((b) => b.name.toLowerCase() === clean.toLowerCase())) throw new HttpError(409, "You already have a bot with that name.");
    const id = nid("bot");
    this.db.prepare("INSERT INTO bots (id, owner_id, name, created_at) VALUES (?, ?, ?, ?)").run(id, ownerId, clean, now());
    return this.get(id)!;
  }

  /** A bot made for a directory seat. Slug and name are already checked by the service route. */
  createExternal(ownerId: string, externalId: string, name: string): Bot {
    if (this.list(ownerId).length >= BOT_MAX) throw new HttpError(400, `At most ${BOT_MAX} bots per person.`);
    if (this.list(ownerId).some((b) => b.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, "The owner already has a bot with that name.");
    const id = nid("bot");
    this.db.prepare("INSERT INTO bots (id, owner_id, name, created_at, external_id) VALUES (?, ?, ?, ?, ?)").run(id, ownerId, name, now(), externalId);
    return this.get(id)!;
  }

  /** The active bot of this owner for a directory seat, or null. */
  byExternal(ownerId: string, externalId: string): Bot | null {
    return (this.db.prepare("SELECT * FROM bots WHERE owner_id = ? AND external_id = ? AND retired_at IS NULL").get(ownerId, externalId) as Bot | undefined) ?? null;
  }

  /** Active bots plus retired directory bots, for the service list. */
  listForService(ownerId: string): Bot[] {
    return this.db.prepare("SELECT * FROM bots WHERE owner_id = ? AND (retired_at IS NULL OR external_id IS NOT NULL) ORDER BY created_at, rowid").all(ownerId) as Bot[];
  }

  /** Marks a freshly minted token as the directory service's and revokes this bot's earlier service tokens. */
  adoptServiceToken(botId: string, tokenId: string) {
    this.db.prepare("UPDATE api_tokens SET minted_by = 'service' WHERE id = ? AND bot_id = ?").run(tokenId, botId);
    this.db.prepare("DELETE FROM api_tokens WHERE bot_id = ? AND minted_by = 'service' AND id != ?").run(botId, tokenId);
  }

  get(id: string): Bot | null {
    return (this.db.prepare("SELECT * FROM bots WHERE id = ?").get(id) as Bot | undefined) ?? null;
  }

  /** The bot if this person owns it and it is not retired. Anything else is a 404, so ids cannot be probed. */
  forOwner(ownerId: string, id: string): Bot {
    const b = this.db.prepare("SELECT * FROM bots WHERE id = ? AND owner_id = ? AND retired_at IS NULL").get(id, ownerId) as Bot | undefined;
    if (!b) throw new HttpError(404, "Bot not found");
    return b;
  }

  list(ownerId: string): Bot[] {
    return this.db.prepare("SELECT * FROM bots WHERE owner_id = ? AND retired_at IS NULL ORDER BY created_at, rowid").all(ownerId) as Bot[];
  }

  rename(ownerId: string, id: string, name: unknown): Bot {
    this.forOwner(ownerId, id);
    const clean = cleanName(name);
    if (this.list(ownerId).some((b) => b.id !== id && b.name.toLowerCase() === clean.toLowerCase())) throw new HttpError(409, "You already have a bot with that name.");
    this.db.prepare("UPDATE bots SET name = ? WHERE id = ?").run(clean, id);
    return this.get(id)!;
  }

  /** The bot stops working at once: its tokens go. Its history stays, labelled by name. */
  retire(ownerId: string, id: string) {
    this.forOwner(ownerId, id);
    this.db.prepare("UPDATE bots SET retired_at = ? WHERE id = ?").run(now(), id);
    this.db.prepare("DELETE FROM api_tokens WHERE bot_id = ?").run(id);
  }

  tokens(botId: string) {
    return this.db.prepare("SELECT id, label, created_at FROM api_tokens WHERE bot_id = ? ORDER BY created_at, rowid").all(botId) as { id: string; label: string; created_at: string }[];
  }

  deleteToken(botId: string, tokenId: string) {
    this.db.prepare("DELETE FROM api_tokens WHERE id = ? AND bot_id = ?").run(tokenId, botId);
  }

  // ---- who owns a deal or a case ----

  /** A deal ref is `workspace:opportunity_id`; a case ref is the case id. */
  setOwner(kind: OwnerKind, ref: string, botId: string | null, by: string) {
    this.db
      .prepare("INSERT INTO record_owners (kind, ref, bot_id, set_by, set_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, ref) DO UPDATE SET bot_id = excluded.bot_id, set_by = excluded.set_by, set_at = excluded.set_at")
      .run(kind, ref, botId, by, now());
  }

  /** The bot id that owns the record, or null when a person does. */
  ownerOf(kind: OwnerKind, ref: string): string | null {
    const r = this.db.prepare("SELECT bot_id FROM record_owners WHERE kind = ? AND ref = ?").get(kind, ref) as { bot_id: string | null } | undefined;
    return r?.bot_id ?? null;
  }

  /** Every bot-owned deal of a workspace: deal id to bot id. */
  dealOwners(workspace: string): Map<string, string> {
    const rows = this.db.prepare("SELECT ref, bot_id FROM record_owners WHERE kind = 'deal' AND bot_id IS NOT NULL AND ref LIKE ?").all(`${workspace}:%`) as { ref: string; bot_id: string }[];
    return new Map(rows.map((r) => [r.ref.slice(workspace.length + 1), r.bot_id]));
  }

  /** Deal and case ids a bot owns, for the rota's links. */
  ownedBy(botId: string): { deals: { ws: string; id: string }[]; cases: string[] } {
    const rows = this.db.prepare("SELECT kind, ref FROM record_owners WHERE bot_id = ?").all(botId) as { kind: string; ref: string }[];
    return {
      deals: rows.filter((r) => r.kind === "deal").map((r) => ({ ws: r.ref.split(":")[0], id: r.ref.split(":").slice(1).join(":") })),
      cases: rows.filter((r) => r.kind === "case").map((r) => r.ref),
    };
  }

  /** What a viewer may learn about a bot id: its name when it is their own, otherwise only that it belongs to someone else. */
  chip(viewerId: string, botId: string | null): { id: string | null; name: string; mine: boolean } | null {
    if (!botId) return null;
    const b = this.get(botId);
    if (!b || b.owner_id !== viewerId) return { id: null, name: "Another seller's bot", mine: false };
    return { id: b.id, name: b.name, mine: true };
  }

  exportFor(userId: string) {
    return this.db.prepare("SELECT * FROM bots WHERE owner_id = ?").all(userId);
  }

  deleteFor(userId: string) {
    const ids = (this.db.prepare("SELECT id FROM bots WHERE owner_id = ?").all(userId) as { id: string }[]).map((r) => r.id);
    for (const id of ids) this.db.prepare("DELETE FROM record_owners WHERE bot_id = ?").run(id);
    this.db.prepare("DELETE FROM bots WHERE owner_id = ?").run(userId);
  }

  countFor(userId: string): { bots: number } {
    return { bots: Number((this.db.prepare("SELECT COUNT(*) AS n FROM bots WHERE owner_id = ?").get(userId) as { n: number }).n) };
  }
}
