import type http from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { HttpError, type User } from "./store.ts";

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string,string>, user: User | null) => Promise<void>;
type Cursor = [number, number];
type Row = { seq: number; id: string; at: string; deal_id: string; deal_name: string | null;
  kind: string; note_id: string | null; workstream_id: string | null; title: string | null;
  from_stage: string | null; to_stage: string | null; status: string | null };
const idOk = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(s);
const clean = (s: unknown, max: number) => typeof s === "string"
  ? s.normalize("NFKC").replace(/[\p{C}<>&`]/gu, "").replace(/https?:\/\/[^\s]+/gi, "[link removed]").slice(0, max)
  : null;
const encode = (value: Cursor) => Buffer.from(JSON.stringify(value)).toString("base64url");
function decode(cursor: string): Cursor {
  const invalid = new HttpError(400, "Invalid feed cursor.");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(cursor)) throw invalid;
  let value: unknown;
  try { value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); } catch { throw invalid; }
  if (!Array.isArray(value) || value.length !== 2 || value.some(n => !Number.isSafeInteger(n) || n < 0) ||
      encode(value as Cursor) !== cursor) throw invalid;
  return value as Cursor;
}

const logSql = `
  WITH scoped AS (
    SELECT l.rowid AS seq, l.id, l.created_at AS at, l.op, l.record_type, l.record_id,
      CASE WHEN json_valid(l.before_json) THEN l.before_json ELSE '{}' END AS prev,
      CASE WHEN json_valid(l.after_json) THEN l.after_json ELSE '{}' END AS next
    FROM change_log l
    WHERE l.workspace = $ws AND l.undone_at IS NULL AND l.rowid > $after
      AND ((l.op = 'set_stage' AND l.record_type = 'deal') OR
           (l.op = 'add_note' AND l.record_type = 'note') OR
           (l.op = 'case_note_add' AND l.record_type = 'case'))
  )
  SELECT l.seq, l.id, l.at, ds.opportunity_id AS deal_id, d.title AS deal_name,
    CASE WHEN l.op = 'set_stage' THEN 'kritt.deal.stage_changed' ELSE 'kritt.note.added' END AS kind,
    CASE WHEN l.record_type='case' THEN json_extract(l.next, '$.note_id') WHEN l.record_type='note' THEN l.record_id END AS note_id,
    CASE WHEN l.op='set_stage' THEN json_extract(l.prev, '$.stage') END AS from_stage,
    CASE WHEN l.op='set_stage' THEN json_extract(l.next, '$.stage') END AS to_stage
  FROM scoped l
  LEFT JOIN deal_cases c ON l.record_type='case' AND c.workspace=$ws AND c.id=l.record_id
  JOIN deal_spaces ds ON ds.workspace=$ws AND ds.space_id=$space AND ds.opportunity_id=
    CASE l.record_type WHEN 'case' THEN
      CASE WHEN json_type(l.next, '$.opportunity_id') = 'text' THEN json_extract(l.next, '$.opportunity_id')
           WHEN l.at >= c.updated_at THEN c.opportunity_id END
      WHEN 'note' THEN json_extract(l.next, '$.deal_id') ELSE l.record_id END
  LEFT JOIN deal_cases d ON d.workspace=ds.workspace AND d.opportunity_id=ds.opportunity_id
  WHERE l.at >= ds.updated_at
    AND (l.op='set_stage' OR (l.record_type='note' OR json_type(l.next, '$.note_id')='text'))
`;
const workSql = `
  SELECT w.rowid AS seq, w.id, w.at, ds.opportunity_id AS deal_id, w.workstream_id,
    'kritt.workstream.changed' AS kind, w.title,
    COALESCE(w.to_status, w.from_status, current.status) AS status
  FROM workstream_changes w
  JOIN deal_spaces ds ON ds.workspace=$ws AND ds.opportunity_id=w.opportunity_id AND ds.space_id=$space
  LEFT JOIN workstreams current ON current.id=w.workstream_id AND current.workspace=ds.workspace
    AND current.opportunity_id=ds.opportunity_id
  WHERE w.workspace=$ws AND w.rowid>$after AND w.at>=ds.updated_at
    AND w.kind IN ('created','updated','status')
`;
function shape(r: Row) {
  const at = Date.parse(r.at);
  if (!idOk(r.id) || !idOk(r.deal_id) || !Number.isFinite(at)) return null;
  const base = { id: r.id, at: new Date(at).toISOString(), kind: r.kind, deal_id: r.deal_id };
  if (r.kind === "kritt.deal.stage_changed") return { ...base, deal_name: clean(r.deal_name,160),
    from_stage: clean(r.from_stage,60), to_stage: clean(r.to_stage,60) };
  if (r.kind === "kritt.note.added" && idOk(r.note_id)) return { ...base, note_id:r.note_id, deal_name:clean(r.deal_name,160) };
  if (r.kind === "kritt.workstream.changed" && idOk(r.workstream_id)) return { ...base, workstream_id:r.workstream_id,
    title: clean(r.title,160) ?? "", status:clean(r.status,60) };
  return null;
}

// Stable rowids are part of the feed contract. Do not VACUUM/rebuild these tables or delete
// their highest row until the feed uses its own explicit monotonic sequence column.
export function readSpaceFeed(db: DatabaseSync, space: string, after: string | null, limit: number) {
  db.exec("SAVEPOINT space_feed_read");
  try { return readSnapshot(db, space, after, limit); }
  finally { db.exec("RELEASE space_feed_read"); }
}
function readSnapshot(db: DatabaseSync, space: string, after: string | null, limit: number) {
  if (!idOk(space)) throw new HttpError(400, "A valid space is required.");
  if (limit < 1 || limit > 100 || !Number.isInteger(limit)) throw new HttpError(400, "Limit must be 1 to 100.");
  const found = db.prepare("SELECT workspace FROM spaces WHERE id=? AND archived_at IS NULL").get(space) as { workspace: string } | undefined;
  if (!found) throw new HttpError(404, "Space not available.");
  const checkpoints: Cursor = after === null ? [0, 0] : decode(after);
  const order = after === null ? "DESC" : "ASC";
  const pages = [logSql, workSql].map((q, i) => db.prepare(q + ` ORDER BY seq ${order} LIMIT $limit`)
    .all({ "$after": checkpoints[i]!, "$space": space, "$ws": found.workspace, "$limit": limit + 1 }) as Row[]);
  const a = pages[0]!, b = pages[1]!;
  const highWater = (): Cursor => ["SELECT COALESCE(MAX(rowid),0) AS seq FROM change_log",
    "SELECT COALESCE(MAX(rowid),0) AS seq FROM workstream_changes"].map((sql,i) =>
      Math.max(checkpoints[i]!, Number(db.prepare(sql).get()?.seq ?? 0))) as Cursor;
  if (after === null) {
    const merged = [...a, ...b].sort((x,y) => y.at.localeCompare(x.at) || y.id.localeCompare(x.id)).slice(0,limit);
    return { space_id:space, cursor:encode(highWater()),
      changes:merged.map(shape).filter(x => x !== null), has_more:false };
  }
  let i = 0, j = 0;
  const merged: Row[] = [];
  for (let n=0;n<limit;n++) {
    const x=a[i], y=b[j];
    if (!x && !y) break;
    if (x && (!y || x.at <= y.at)) { merged.push(x); checkpoints[0]=x.seq; i++; }
    else if (y) { merged.push(y); checkpoints[1]=y.seq; j++; }
  }
  const hasMore = i<a.length || j<b.length;
  return { space_id:space, cursor:encode(hasMore ? checkpoints : highWater()),
    changes:merged.map(shape).filter(x => x !== null), has_more:hasMore };
}

export function createSpaceFeedRoutes(deps: { db: DatabaseSync; authorize: (req: http.IncomingMessage) => User }) {
  return { mount({ on, send }: { on: (method: string, path: string, fn: Handler) => void;
    send: (res: http.ServerResponse, status: number, body: unknown) => void }) {
    on("GET", "/api/service/space-feed", async (req, res, url) => {
      deps.authorize(req);
      const params = url.searchParams;
      if ([...params.keys()].some(k => !["space","after","limit"].includes(k) || params.getAll(k).length > 1)) {
        throw new HttpError(400, "Invalid feed query.");
      }
      const limit = params.get("limit") ?? "20";
      if (!/^\d{1,3}$/.test(limit)) throw new HttpError(400, "Limit must be 1 to 100.");
      res.setHeader("Cache-Control", "no-store");
      send(res, 200, readSpaceFeed(deps.db, params.get("space") ?? "", params.get("after"), Number(limit)));
    });
  } };
}
