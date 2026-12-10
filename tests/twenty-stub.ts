// A stand-in for one Twenty workspace: the REST routes Kritt uses, an in-memory store, and a log of every request.
// Wrong key answers 401, so a call that used the other workspace's key shows up as a rejected call.
import http from "node:http";
import { randomUUID } from "node:crypto";

export type Call = { method: string; path: string; query: Record<string, string>; auth: string; body: unknown };
type Rec = Record<string, any>;

// Verified against live Twenty v2.58.2 (2026-11-15). Lists answer { data: { <objects> }, totalCount, pageInfo }, writes answer
// data.create<Object> / update<Object> / delete<Object>, a single GET answers data.<object>, page size tops out at 200,
// filter values may be quoted or bare, id[in] takes ["a","b"], an unknown stage is a 400 with messages[], and a company
// domain is stored without its scheme. DELETE removes the row for good unless soft_delete=true.
const STAGES = ["NEW", "SCREENING", "MEETING", "PROPOSAL", "CUSTOMER", "LOST", "WON"];
const PLURAL: Record<string, string> = { companies: "company", people: "person", opportunities: "opportunity", notes: "note", noteTargets: "noteTarget" };

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let cur = "";
  for (const c of s) {
    if (c === '"') quoted = !quoted;
    if (!quoted && (c === "(" || c === "[")) depth++;
    if (!quoted && (c === ")" || c === "]")) depth--;
    if (!quoted && depth === 0 && c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function pathGet(rec: Rec, dotted: string): unknown {
  return dotted.split(".").reduce<any>((acc, k) => (acc == null ? acc : acc[k]), rec);
}

function matches(rec: Rec, filter: string): boolean {
  const and = filter.match(/^and\((.*)\)$/s);
  if (and) return splitTop(and[1]).every((c) => matches(rec, c));
  const m = filter.match(/^([\w.]+)\[(\w+)\]:(.+)$/s);
  if (!m) throw new Error(`bad filter ${filter}`);
  const [, field, cmp, raw] = m;
  const have = pathGet(rec, field);
  const lit = (v: string) => v.replace(/^"|"$/g, "");
  if (cmp === "eq") return String(have ?? "").toLowerCase() === lit(raw).toLowerCase();
  if (cmp === "ilike") return String(have ?? "").toLowerCase().includes(lit(raw).replace(/%/g, "").toLowerCase());
  if (cmp === "in") return (JSON.parse(raw) as string[]).includes(String(have));
  throw new Error(`unsupported comparator ${cmp}`);
}

export async function startStub(key: string, name: string) {
  const calls: Call[] = [];
  const data: Record<string, Rec[]> = { companies: [], people: [], opportunities: [], notes: [], noteTargets: [] };
  // Rows removed with soft_delete=true: Twenty keeps them in its trash. A plain DELETE drops the row for good.
  /** Set true to act like a workspace whose person object has no `city` field. */
  const flags = { noPersonCity: false };
  const trash: Record<string, Rec[]> = { companies: [], people: [], opportunities: [], notes: [], noteTargets: [] };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url || "/", "http://x");
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : undefined;
      const query = Object.fromEntries(url.searchParams);
      const auth = String(req.headers.authorization || "");
      calls.push({ method: req.method || "GET", path: url.pathname, query, auth, body });
      const reply = (status: number, json: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(json));
      };
      if (auth !== `Bearer ${key}`) return reply(401, { statusCode: 401, message: "Unauthorized", workspace: name });
      const parts = url.pathname.replace(/^\/rest\//, "").split("/");
      const [objects, id] = parts;
      const list = data[objects];
      if (!url.pathname.startsWith("/rest/") || !list) return reply(404, { message: "no such object" });
      const single = PLURAL[objects];
      const Cap = single[0].toUpperCase() + single.slice(1);
      if (req.method === "GET" && !id) {
        let rows = list.filter((r) => !url.searchParams.get("filter") || matches(r, url.searchParams.get("filter")!));
        const total = rows.length;
        rows = rows.slice(0, Math.min(200, Number(query.limit || 60)));
        return reply(200, { data: { [objects]: rows }, totalCount: total, pageInfo: { startCursor: rows[0]?.id ?? null, endCursor: rows.at(-1)?.id ?? null, hasNextPage: total > rows.length, hasPreviousPage: false } });
      }
      if (req.method === "GET") {
        const row = list.find((r) => r.id === id);
        return row ? reply(200, { data: { [single]: row } }) : reply(404, { message: "not found" });
      }
      const badStage = objects === "opportunities" && body && "stage" in body && !STAGES.includes(body.stage);
      if (badStage && (req.method === "POST" || req.method === "PATCH")) return reply(400, { statusCode: 400, error: "BadRequestException", messages: [`Invalid value "${body.stage}" for field "stage". Valid values are: ${STAGES.join(", ")}`] });
      if (req.method === "POST" && objects === "people" && flags.noPersonCity && body && "city" in body) return reply(400, { statusCode: 400, error: "BadRequestException", messages: ["Object person doesn't have any \"city\" field."] });
      if (req.method === "POST") {
        const row: Rec = { id: randomUUID(), createdAt: new Date().toISOString(), ...body };
        if (row.domainName?.primaryLinkUrl) row.domainName = { primaryLinkLabel: "", secondaryLinks: [], ...row.domainName, primaryLinkUrl: String(row.domainName.primaryLinkUrl).replace(/^https?:\/\//i, "") };
        if (objects === "opportunities") row.stage = row.stage ?? "NEW";
        list.push(row);
        return reply(201, { data: { [`create${Cap}`]: row } });
      }
      const row = list.find((r) => r.id === id);
      if (!row) return reply(404, { message: "not found" });
      if (req.method === "PATCH") {
        Object.assign(row, body);
        return reply(200, { data: { [`update${Cap}`]: row } });
      }
      if (req.method === "DELETE") {
        list.splice(list.indexOf(row), 1);
        if (query.soft_delete === "true") trash[objects].push({ ...row, deletedAt: new Date().toISOString() });
        return reply(200, { data: { [`delete${Cap}`]: { id } } });
      }
      return reply(405, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    key,
    calls,
    data,
    trash,
    flags,
    writes: () => calls.filter((c) => c.method !== "GET"),
    reset: () => (calls.length = 0),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
export type Stub = Awaited<ReturnType<typeof startStub>>;
