// The shelf: what bots use to make deliverables (skills, templates, example documents, email patterns), kept per owner and workspace.
// Bots add and edit their own entries; only a person signed in marks one Standard, retires or restores it. One Standard per
// workspace, deliverable type and kind. Every edit keeps the earlier text in shelf_versions, so nothing is lost.
// Entry text is never written to a log: the change log carries ids, versions and statuses only.
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";
import { HttpError } from "./store.ts";

export const SHELF_SCHEMA = `
CREATE TABLE IF NOT EXISTS shelf_entries (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('skill', 'template', 'example', 'email', 'other')),
  deliverable_type TEXT NOT NULL,
  title TEXT NOT NULL,
  when_to_use TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT,
  added_by_bot_id TEXT,
  added_by_user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'standard', 'retired')),
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  retired_at TEXT
);
CREATE INDEX IF NOT EXISTS shelf_owner_ws ON shelf_entries(owner_id, workspace, deliverable_type);
CREATE INDEX IF NOT EXISTS shelf_bot ON shelf_entries(added_by_bot_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS shelf_one_standard ON shelf_entries(owner_id, workspace, deliverable_type, kind) WHERE status = 'standard';
CREATE TABLE IF NOT EXISTS shelf_versions (
  entry_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  edited_by_bot_id TEXT,
  edited_by_user_id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (entry_id, version)
);
`;

export const SHELF_KINDS = ["skill", "template", "example", "email", "other"] as const;
export type ShelfKind = (typeof SHELF_KINDS)[number];
export type ShelfStatus = "active" | "standard" | "retired";
export const SHELF_LIMITS = { title: 120, when_to_use: 600, body_bytes: 40 * 1024, type: 80, link: 500, adds_per_day: 50 } as const;

export type ShelfEntry = {
  id: string;
  owner_id: string;
  workspace: string;
  kind: ShelfKind;
  deliverable_type: string;
  title: string;
  when_to_use: string;
  body: string;
  link: string | null;
  added_by_bot_id: string | null;
  added_by_user_id: string;
  status: ShelfStatus;
  version: number;
  created_at: string;
  updated_at: string;
  retired_at: string | null;
};
export type ShelfFields = Pick<ShelfEntry, "kind" | "deliverable_type" | "title" | "when_to_use" | "body" | "link">;

const now = () => new Date().toISOString();
const line = (v: unknown, what: string, min: number, max: number): string => {
  if (typeof v !== "string") throw new HttpError(400, `${what} must be text.`);
  const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (t.length < min) throw new HttpError(400, min === 1 ? `${what} is needed.` : `${what} needs at least ${min} characters.`);
  if (t.length > max) throw new HttpError(400, `${what} is longer than ${max} characters.`);
  return t;
};

/** One field as the API accepts it. Used for both a new entry and an edit, so the limits are the same. */
export function cleanShelfField<K extends keyof ShelfFields>(key: K, v: unknown): ShelfFields[K] {
  const L = SHELF_LIMITS;
  switch (key) {
    case "kind":
      if (typeof v !== "string" || !(SHELF_KINDS as readonly string[]).includes(v)) throw new HttpError(400, `kind must be one of: ${SHELF_KINDS.join(", ")}.`);
      return v as ShelfFields[K];
    case "deliverable_type":
      return line(v, "deliverable_type", 2, L.type).toLowerCase() as ShelfFields[K];
    case "title":
      return line(v, "title", 1, L.title) as ShelfFields[K];
    case "when_to_use":
      return line(v, "when_to_use", 3, L.when_to_use) as ShelfFields[K];
    case "body": {
      if (typeof v !== "string") throw new HttpError(400, "body must be text (markdown).");
      const t = v.replace(/\u0000/g, "");
      if (Buffer.byteLength(t, "utf8") > L.body_bytes) throw new HttpError(413, `body is larger than ${L.body_bytes / 1024} KB. Keep the structure, not the whole document, or link the file.`);
      return t as ShelfFields[K];
    }
    case "link": {
      if (v === null || v === undefined || v === "") return null as ShelfFields[K];
      if (typeof v !== "string" || v.length > L.link) throw new HttpError(400, `link must be an https URL of at most ${L.link} characters.`);
      let u: URL;
      try {
        u = new URL(v.trim());
      } catch {
        throw new HttpError(400, "link must be an https URL.");
      }
      if (u.protocol !== "https:" || u.username || u.password) throw new HttpError(400, "link must be an https URL without a login in it.");
      return u.toString() as ShelfFields[K];
    }
    default:
      throw new HttpError(400, `Unknown field ${String(key)}.`);
  }
}

const fromRow = (r: Record<string, unknown>): ShelfEntry => ({ ...(r as unknown as ShelfEntry), version: Number(r.version) });
const snapshot = (e: ShelfFields & { status: ShelfStatus }) => JSON.stringify({ kind: e.kind, deliverable_type: e.deliverable_type, title: e.title, when_to_use: e.when_to_use, body: e.body, link: e.link, status: e.status });

export class ShelfStore {
  constructor(private db: DatabaseSync) {}

  private tx<T>(work: () => T): T {
    this.db.exec("BEGIN");
    try {
      const out = work();
      this.db.exec("COMMIT");
      return out;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  get(id: string): ShelfEntry | null {
    const r = this.db.prepare("SELECT * FROM shelf_entries WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? fromRow(r) : null;
  }

  /** The entry if this owner has it. Anything else is a 404, so ids of another owner cannot be probed. */
  forOwner(ownerId: string, id: string): ShelfEntry {
    const e = this.get(id);
    if (!e || e.owner_id !== ownerId) throw new HttpError(404, "Shelf entry not found");
    return e;
  }

  /** One entry for a partner: an entry of one of the platform owners, in one of the partner's workspaces, and not retired. Anything else is the same 404. */
  forPartner(ownerIds: string[], workspaces: string[], id: string): ShelfEntry {
    const e = this.get(id);
    if (!e || !ownerIds.includes(e.owner_id) || !workspaces.includes(e.workspace) || e.status === "retired") throw new HttpError(404, "Shelf entry not found");
    return e;
  }

  addsToday(botId: string): number {
    const since = new Date(Date.now() - 86_400_000).toISOString();
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM shelf_entries WHERE added_by_bot_id = ? AND created_at >= ?").get(botId, since) as { n: number }).n);
  }

  create(p: { owner_id: string; workspace: string; fields: ShelfFields; bot_id: string | null; user_id: string }): ShelfEntry {
    if (p.bot_id && this.addsToday(p.bot_id) >= SHELF_LIMITS.adds_per_day) throw new HttpError(429, `A bot may add at most ${SHELF_LIMITS.adds_per_day} shelf entries a day. Edit your own entry instead of adding a near-duplicate.`);
    const id = nid("shf");
    const at = now();
    const f = p.fields;
    return this.tx(() => {
      this.db
        .prepare("INSERT INTO shelf_entries (id, owner_id, workspace, kind, deliverable_type, title, when_to_use, body, link, added_by_bot_id, added_by_user_id, status, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?)")
        .run(id, p.owner_id, p.workspace, f.kind, f.deliverable_type, f.title, f.when_to_use, f.body, f.link, p.bot_id, p.user_id, at, at);
      this.db.prepare("INSERT INTO shelf_versions (entry_id, version, snapshot_json, edited_by_bot_id, edited_by_user_id, at) VALUES (?, 1, ?, ?, ?, ?)").run(id, snapshot({ ...f, status: "active" }), p.bot_id, p.user_id, at);
      return this.get(id)!;
    });
  }

  /** Applies an edit and bumps the version. An edit by a bot, or one that moves a Standard to another slot, takes the Standard off: The owner marks it again. */
  edit(e: ShelfEntry, change: Partial<ShelfFields>, by: { bot_id: string | null; user_id: string }): ShelfEntry {
    const next = { ...e, ...change };
    const slotMoved = next.kind !== e.kind || next.deliverable_type !== e.deliverable_type;
    const status: ShelfStatus = e.status === "standard" && (by.bot_id || slotMoved) ? "active" : e.status;
    const version = e.version + 1;
    const at = now();
    return this.tx(() => {
      this.db
        .prepare("UPDATE shelf_entries SET kind = ?, deliverable_type = ?, title = ?, when_to_use = ?, body = ?, link = ?, status = ?, version = ?, updated_at = ? WHERE id = ?")
        .run(next.kind, next.deliverable_type, next.title, next.when_to_use, next.body, next.link, status, version, at, e.id);
      this.db.prepare("INSERT INTO shelf_versions (entry_id, version, snapshot_json, edited_by_bot_id, edited_by_user_id, at) VALUES (?, ?, ?, ?, ?, ?)").run(e.id, version, snapshot({ ...next, status }), by.bot_id, by.user_id, at);
      return this.get(e.id)!;
    });
  }

  /** One Standard per owner, workspace, deliverable type and kind: the old one becomes active. */
  markStandard(e: ShelfEntry): { entry: ShelfEntry; demoted: string | null } {
    if (e.status === "retired") throw new HttpError(409, "Restore this entry before marking it Standard.");
    return this.tx(() => {
      const old = this.db.prepare("SELECT id FROM shelf_entries WHERE owner_id = ? AND workspace = ? AND deliverable_type = ? AND kind = ? AND status = 'standard' AND id != ?").get(e.owner_id, e.workspace, e.deliverable_type, e.kind, e.id) as { id: string } | undefined;
      if (old) this.db.prepare("UPDATE shelf_entries SET status = 'active' WHERE id = ?").run(old.id);
      this.db.prepare("UPDATE shelf_entries SET status = 'standard' WHERE id = ?").run(e.id);
      return { entry: this.get(e.id)!, demoted: old?.id ?? null };
    });
  }

  retire(e: ShelfEntry): ShelfEntry {
    this.db.prepare("UPDATE shelf_entries SET status = 'retired', retired_at = ? WHERE id = ?").run(now(), e.id);
    return this.get(e.id)!;
  }

  restore(e: ShelfEntry): ShelfEntry {
    if (e.status !== "retired") throw new HttpError(409, "That entry is not retired.");
    this.db.prepare("UPDATE shelf_entries SET status = 'active', retired_at = NULL WHERE id = ?").run(e.id);
    return this.get(e.id)!;
  }

  /** Standard first, then active, newest first. Retired entries only when asked. */
  list(ownerId: string | string[], f: { workspaces: string[]; type?: string; kind?: string; all?: boolean }): ShelfEntry[] {
    const owners = Array.isArray(ownerId) ? ownerId : [ownerId];
    if (!f.workspaces.length || !owners.length) return [];
    const where = [`owner_id IN (${owners.map(() => "?").join(",")})`, `workspace IN (${f.workspaces.map(() => "?").join(",")})`];
    const args: string[] = [...owners, ...f.workspaces];
    if (f.type) {
      where.push("deliverable_type = ?");
      args.push(f.type);
    }
    if (f.kind) {
      where.push("kind = ?");
      args.push(f.kind);
    }
    if (!f.all) where.push("status != 'retired'");
    const rows = this.db.prepare(`SELECT * FROM shelf_entries WHERE ${where.join(" AND ")} ORDER BY CASE status WHEN 'standard' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, created_at DESC, rowid DESC`).all(...args) as Record<string, unknown>[];
    return rows.map(fromRow);
  }

  standards(ownerId: string, workspaces: string[]): ShelfEntry[] {
    if (!workspaces.length) return [];
    const rows = this.db.prepare(`SELECT * FROM shelf_entries WHERE owner_id = ? AND status = 'standard' AND workspace IN (${workspaces.map(() => "?").join(",")}) ORDER BY workspace, deliverable_type, kind`).all(ownerId, ...workspaces) as Record<string, unknown>[];
    return rows.map(fromRow);
  }

  versions(id: string): { version: number; at: string; bot_id: string | null }[] {
    return (this.db.prepare("SELECT version, at, edited_by_bot_id AS bot_id FROM shelf_versions WHERE entry_id = ? ORDER BY version DESC").all(id) as { version: number; at: string; bot_id: string | null }[]).map((r) => ({ ...r, version: Number(r.version) }));
  }

  exportFor(userId: string) {
    return {
      entries: this.db.prepare("SELECT * FROM shelf_entries WHERE owner_id = ?").all(userId),
      versions: this.db.prepare("SELECT * FROM shelf_versions WHERE entry_id IN (SELECT id FROM shelf_entries WHERE owner_id = ?)").all(userId),
    };
  }

  deleteFor(userId: string) {
    this.db.prepare("DELETE FROM shelf_versions WHERE entry_id IN (SELECT id FROM shelf_entries WHERE owner_id = ?)").run(userId);
    this.db.prepare("DELETE FROM shelf_entries WHERE owner_id = ?").run(userId);
  }

  countFor(userId: string): { shelf_entries: number } {
    return { shelf_entries: Number((this.db.prepare("SELECT COUNT(*) AS n FROM shelf_entries WHERE owner_id = ?").get(userId) as { n: number }).n) };
  }
}
