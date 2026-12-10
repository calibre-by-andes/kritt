// What a bot reports through POST /api/activity: a kind, a count and references (Gmail ids, receipt paths), never a text body.
// A report with at least one reference counts as reported. A report without any counts as unverified, and the rota says so.
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";
import { OUTCOME_KINDS, REPORTED_ROUTINES, type Lane } from "./mandate.ts";
import { HttpError } from "./store.ts";
import { isWorkspace, workspaceList } from "./workspaces.ts";

export const ACTIVITY_SCHEMA = `
CREATE TABLE IF NOT EXISTS bot_activity (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  count INTEGER NOT NULL,
  refs_json TEXT NOT NULL,
  routine_id TEXT,
  workspace TEXT,
  deal_id TEXT
);
CREATE INDEX IF NOT EXISTS bot_activity_bot ON bot_activity(bot_id, at);
`;

/** Read lazily: this file and mandate.ts import each other through the store, so nothing from mandate.ts may run at load. */
export const activityKinds = (): readonly string[] => [...REPORTED_ROUTINES, ...OUTCOME_KINDS];
export const REF_MAX = 20;
export const REF_LEN = 200;
export const COUNT_MAX = 10_000;
/** A report may be back-dated by up to this many days, and never into the future. */
export const BACKDATE_DAYS = 35;
/** A report that carries a backfill case event may reach this far back. It never counts on the rota. */
export const BACKFILL_DAYS = 1095;

export type ActivityRow = { id: string; bot_id: string; at: string; kind: string; count: number; refs: number; routine_id: string | null; workspace: string | null; deal_id: string | null };
export type ActivityInput = { kind: string; count: number; refs: string[]; refs_ignored: number; routine_id: string | null; workspace: string | null; deal_id: string | null; at: string | null };

/** A Gmail id (hex, or gmail:, msg:, thread:, receipt:, portal: with an id), a URL, or a file path. Free words are not references. */
export function looksLikeRef(r: string): boolean {
  if (/\s/.test(r)) return false;
  if (/^https?:\/\/[^/]+\S*$/i.test(r)) return true;
  if (/^(gmail|msg|thread|receipt|portal|doffin|file):\S{4,}$/i.test(r)) return true;
  if (/^[0-9a-f]{12,40}$/i.test(r)) return true;
  return /^([A-Za-z]:[\\/]|\/|\.{1,2}[\\/]|~[\\/])\S+/.test(r) || /^[\w.-]+[\\/][\w.\\/-]*\.\w{1,8}$/.test(r);
}

/** A report as the API accepts it. Only known fields count; text sent in any other field is dropped, never stored. */
export function parseActivity(raw: unknown, lane: Lane, nowMs = Date.now(), opts: { backfill?: boolean } = {}): ActivityInput {
  const b = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (typeof b.kind !== "string" || !activityKinds().includes(b.kind)) throw new HttpError(400, `kind must be one of: ${activityKinds().join(", ")}. Kritt counts deals, stage moves, post-its and prep files itself.`);
  const count = b.count === undefined ? 1 : Number(b.count);
  if (!Number.isInteger(count) || count < 1 || count > COUNT_MAX) throw new HttpError(400, `count is a whole number from 1 to ${COUNT_MAX}.`);
  if (b.refs !== undefined && !Array.isArray(b.refs)) throw new HttpError(400, "refs is a list of references such as Gmail ids or receipt paths.");
  const given = [...new Set(((b.refs as unknown[]) ?? []).map((r) => (typeof r === "string" ? r.trim() : "")).filter(Boolean))];
  if (given.length > REF_MAX || given.some((r) => r.length > REF_LEN)) throw new HttpError(400, `At most ${REF_MAX} references of ${REF_LEN} characters each.`);
  // Only what looks like a reference counts. A report whose references are all free text is unverified.
  const refs = given.filter(looksLikeRef);
  let routine_id: string | null = null;
  if (b.routine_id !== undefined && b.routine_id !== null && b.routine_id !== "") {
    const r = lane.routines.find((x) => x.id === b.routine_id);
    if (!r) throw new HttpError(400, "That routine is not in this bot's lane.");
    if (r.kind !== b.kind) throw new HttpError(400, `That routine counts ${r.kind}, not ${b.kind}.`);
    routine_id = r.id;
  }
  const workspace = b.workspace === undefined || b.workspace === null || b.workspace === "" ? null : b.workspace;
  if (workspace !== null && !isWorkspace(workspace)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
  const deal_id = b.deal_id === undefined || b.deal_id === null || b.deal_id === "" ? null : b.deal_id;
  if (deal_id !== null && (typeof deal_id !== "string" || !/^[0-9a-f-]{36}$/i.test(deal_id) || !workspace)) throw new HttpError(400, "deal_id is a deal id and needs a workspace.");
  let at: string | null = null;
  if (b.occurred_at !== undefined && b.occurred_at !== null && b.occurred_at !== "") {
    const t = typeof b.occurred_at === "string" && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(b.occurred_at) ? Date.parse(b.occurred_at) : NaN;
    if (!Number.isFinite(t)) throw new HttpError(400, "occurred_at is a date or an ISO time such as 2026-11-19 or 2026-11-19T09:30:00Z.");
    if (t > nowMs + 5 * 60_000) throw new HttpError(400, "occurred_at cannot be in the future.");
    const limit = opts.backfill ? BACKFILL_DAYS : BACKDATE_DAYS;
    if (t < nowMs - limit * 86_400_000) throw new HttpError(400, `occurred_at cannot be more than ${limit} days back${opts.backfill ? " for a backfill event" : ""}.`);
    at = new Date(t).toISOString();
  }
  return { kind: b.kind, count, refs, refs_ignored: given.length - refs.length, routine_id, workspace: workspace as string | null, deal_id: deal_id as string | null, at };
}

export class ActivityStore {
  constructor(private db: DatabaseSync) {}

  add(botId: string, ownerId: string, a: ActivityInput): { id: string; verified: boolean } {
    const id = nid("act");
    this.db.prepare("INSERT INTO bot_activity (id, bot_id, owner_id, at, kind, count, refs_json, routine_id, workspace, deal_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, botId, ownerId, a.at ?? new Date().toISOString(), a.kind, a.count, JSON.stringify(a.refs), a.routine_id, a.workspace, a.deal_id);
    return { id, verified: a.refs.length > 0 };
  }

  /** The reports of some bots between two moments (ISO strings, end excluded). The references stay in the row; callers see only how many. */
  between(botIds: string[], fromIso: string, toIso: string): ActivityRow[] {
    if (!botIds.length) return [];
    const q = botIds.map(() => "?").join(",");
    const rows = this.db.prepare(`SELECT * FROM bot_activity WHERE bot_id IN (${q}) AND at >= ? AND at < ? ORDER BY at`).all(...botIds, fromIso, toIso) as Record<string, unknown>[];
    return rows.map((r) => ({ id: r.id as string, bot_id: r.bot_id as string, at: r.at as string, kind: r.kind as string, count: Number(r.count), refs: (JSON.parse(r.refs_json as string) as string[]).length, routine_id: (r.routine_id as string | null) ?? null, workspace: (r.workspace as string | null) ?? null, deal_id: (r.deal_id as string | null) ?? null }));
  }

  exportFor(userId: string) {
    return this.db.prepare("SELECT * FROM bot_activity WHERE owner_id = ? ORDER BY at").all(userId);
  }
  deleteFor(userId: string) {
    this.db.prepare("DELETE FROM bot_activity WHERE owner_id = ?").run(userId);
  }
  countFor(userId: string): { bot_activity: number } {
    return { bot_activity: Number((this.db.prepare("SELECT COUNT(*) AS n FROM bot_activity WHERE owner_id = ?").get(userId) as { n: number }).n) };
  }
}
