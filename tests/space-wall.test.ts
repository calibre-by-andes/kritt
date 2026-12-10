// The space wall. Two workspaces (harbor, summit) hold named spaces; people belong to spaces with a role; the server enforces it on every route.
// This file proves: an harbor associate reaches nothing of summit, nothing of another space in harbor; a viewer cannot write; a space-bound lane
// cannot leave its space; a deal cannot cross workspaces; an archived space is hidden but intact; legacy rows land in the default spaces; and
// every route the server answers has a declared scope (a new unscoped route fails here). Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mockCaseModel } from "../src/case-builder.ts";
import { POLICY, scopeOf } from "../src/space-policy.ts";
import { validateLane } from "../src/mandate.ts";
import { syncDealSpaceToTwenty } from "../src/space-twenty.ts";
import { emptyBusinessCase } from "../src/business-case-model.ts";
import { setup } from "./bot-fixture.ts";

type Json = Record<string, any>;
const SERVICE = "svc-" + "s".repeat(40);

const seenBuilds: Json[] = [];
// Ask Kritt's model, stood in: it asks for the deal list once, then answers. What the tool returned is kept, to show what a caller's Ask can read.
const askSeen: Json[] = [];
const askClient = {
  async create(body: Json) {
    const msgs = body.messages as Json[];
    askSeen.push(msgs[msgs.length - 1]);
    const last = msgs[msgs.length - 1];
    if (!Array.isArray(last.content)) return { content: [{ type: "tool_use", id: "tu-1", name: "list_deals", input: {} }], usage: { input_tokens: 10, output_tokens: 5 } };
    return { content: [{ type: "text", text: "done" }], usage: { input_tokens: 10, output_tokens: 5 } };
  },
};
const t = await setup({ legacy: false, mcp: true, env: { KRITT_SERVICE_TOKEN: SERVICE, KRITT_SERVICE_OWNER: "owner@example.com" }, overrides: { askClient, caseBuilder: async (input: never) => { seenBuilds.push(input as Json); return { model: mockCaseModel(input), by: "mock" }; } } });
const { call, store, app } = t;
test.after(() => t.close());

const owner = await t.signUp("owner@example.com");
const a1 = await t.signUp("assoc-one@example.com"); // harbor, space A, associate
const a2 = await t.signUp("assoc-two@example.com"); // harbor, space B, associate
const vw = await t.signUp("viewer@example.com"); //    harbor, space A, viewer
const gx = await t.signUp("summit-assoc@example.com"); // summit, space G, associate
const plain = await t.signUp("plain@example.com"); //   a second person NOT added to any space: today's behaviour
const id = (email: string) => store.userByEmail(email)!.id;
const ownerId = id("owner@example.com");
// Every account here has "signed in with Harbor" (the only way an email counts as proved), except the people a test makes on purpose without it.
const verify = (email: string) => store.database.prepare("UPDATE users SET oidc_sub = ? WHERE email = ?").run(`sub-${email}`, email);
for (const e of ["assoc-one@example.com", "assoc-two@example.com", "viewer@example.com", "summit-assoc@example.com", "plain@example.com"]) verify(e);
// "plain" stands for a person who was active before spaces: the upgrade marked them legacy. Everyone else is held by default.
store.database.prepare("UPDATE users SET seat = 'legacy' WHERE email = 'plain@example.com'").run();

// ---- the world: three spaces and one deal, board, case and meeting in each place ----
const mk = async (cookie: string, path: string, body: Json) => {
  const r = await call(cookie, path, "POST", body);
  assert.equal(r.status, 201, `${path}: ${r.status} ${r.text}`);
  return r.json as Json;
};
const spaceA = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Sales A", brand: "harbor" });
const spaceB = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Intern B", brand: "neutral" });
const spaceG = await mk(owner, "/api/spaces", { workspace: "summit", name: "Summit G" });
const join = async (space: Json, email: string, role: string) => {
  const r = await call(owner, `/api/spaces/${space.id}/members`, "POST", { email, role });
  assert.equal(r.status, 200, r.text);
};
await join(spaceA, "assoc-one@example.com", "associate");
await join(spaceA, "viewer@example.com", "viewer");
await join(spaceB, "assoc-two@example.com", "associate");
await join(spaceG, "summit-assoc@example.com", "associate");

const DEAL = { A: t.addDeal("harbor", "Alpha-Marker deal"), B: t.addDeal("harbor", "Bravo-Marker deal"), DEF: t.addDeal("harbor", "Default-Marker deal"), G: t.addDeal("summit", "Gamma-Marker deal"), GDEF: t.addDeal("summit", "GammaDefault-Marker deal") };
store.spaces.placeDeal("harbor", DEAL.A, spaceA.id, ownerId);
store.spaces.placeDeal("harbor", DEAL.B, spaceB.id, ownerId);
store.spaces.placeDeal("summit", DEAL.G, spaceG.id, ownerId);

const board = (who: string, name: string, ws: string, deal: string | null) => {
  const b = store.createBoard(who, { opportunity_name: name });
  store.setCrmLink(b.id, { workspace: ws, company_id: null, opportunity_id: deal });
  return b.id;
};
const prep = (who: string, title: string, ws: string, deal: string) => store.cases.create(who, { workspace: ws, company_id: null, opportunity_id: deal, title, company_name: "Synthetic Co", language: "en" }).id;
const mkLive = (who: string, ws: string, deal: string, boardId: string) => {
  const dc = store.dealCases.ensure(who, { workspace: ws, opportunity_id: deal, company_id: null, title: "dc" })!.row;
  return store.live.create({ owner_id: who, workspace: ws, opportunity_id: deal, deal_case_id: dc.id, mode: "real", board_id: boardId }).id;
};
const W: Record<string, { deal: string; board: string; session: string; case: string; live: string }> = {};
for (const [key, who, ws, deal] of [["A", ownerId, "harbor", DEAL.A], ["B", id("assoc-two@example.com"), "harbor", DEAL.B], ["DEF", ownerId, "harbor", DEAL.DEF], ["G", ownerId, "summit", DEAL.G], ["GDEF", ownerId, "summit", DEAL.GDEF]] as const) {
  const b = board(who, `${key}-board-Marker`, ws, deal);
  W[key] = { deal, board: b, session: store.createSession(who, b, "upload").id, case: prep(who, `${key}-case-Marker`, ws, deal), live: mkLive(who, ws, deal, b) };
}
const MARKERS = ["Alpha-Marker", "Bravo-Marker", "Default-Marker", "Gamma-Marker", "GammaDefault-Marker", "A-board-Marker", "B-board-Marker", "DEF-board-Marker", "G-board-Marker", "GDEF-board-Marker", "A-case-Marker", "B-case-Marker", "DEF-case-Marker", "G-case-Marker", "GDEF-case-Marker"];
const without = (what: string, body: string, marks: string[]) => { for (const m of marks) assert.ok(!body.includes(m), `${what} must not contain "${m}"`); };

// items and events are left out on purpose: the background reader of a meeting can add them at any moment, whoever asked.
const TABLES = ["boards", "sessions", "cases", "case_files", "case_models", "deal_cases", "live_meetings", "postits", "share_links", "deal_spaces", "spaces", "space_members", "crm_notes", "business_case", "workspace_partners", "workspace_partner_invites", "change_log", "shelf_entries", "bots", "mandate", "bot_lanes", "sell_profile", "rehearsals"];
const fingerprint = () => JSON.stringify(TABLES.map((tb) => { try { return [tb, Number((store.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get() as { n: number }).n)]; } catch { return [tb, -1]; } }));

// ---- 1. legacy data lands in the default spaces ----
test("legacy rows land in the default space of their workspace, and nothing is lost", () => {
  const db = store.database;
  const before = (tb: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get() as { n: number }).n);
  // A row written before spaces existed has no space stamp. Simulate it, then run the backfill the way a start does.
  const legacy = board(ownerId, "legacy-board", "harbor", null);
  const legacyG = board(ownerId, "legacy-g-board", "summit", null);
  const legacyCase = prep(ownerId, "legacy-case", "summit", DEAL.GDEF);
  db.prepare("UPDATE boards SET space_id = NULL WHERE id IN (?, ?)").run(legacy, legacyG);
  db.prepare("UPDATE cases SET space_id = NULL WHERE id = ?").run(legacyCase);
  db.prepare("UPDATE deal_cases SET space_id = NULL").run();
  const counts = ["boards", "cases", "deal_cases", "live_meetings", "sessions"].map(before);
  store.spaces.init();
  assert.deepEqual(["boards", "cases", "deal_cases", "live_meetings", "sessions"].map(before), counts, "the backfill adds and removes no row");
  assert.equal((db.prepare("SELECT space_id FROM boards WHERE id = ?").get(legacy) as { space_id: string }).space_id, "spc-default-harbor");
  assert.equal((db.prepare("SELECT space_id FROM boards WHERE id = ?").get(legacyG) as { space_id: string }).space_id, "spc-default-summit");
  assert.equal((db.prepare("SELECT space_id FROM cases WHERE id = ?").get(legacyCase) as { space_id: string }).space_id, "spc-default-summit");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM deal_cases WHERE space_id IS NULL").get() as { n: number }).n, 0);
  // A deal with no row is in the default space; a placed one is not.
  assert.equal(store.spaces.dealSpaceId("harbor", DEAL.DEF), "spc-default-harbor");
  assert.equal(store.spaces.dealSpaceId("summit", DEAL.GDEF), "spc-default-summit");
  assert.equal(store.spaces.dealSpaceId("harbor", DEAL.A), spaceA.id);
  // Running it again changes nothing.
  assert.deepEqual(store.spaces.backfill(), { boards: 0, cases: 0, deal_cases: 0 });
  // The default spaces exist and cannot be archived.
  assert.deepEqual(store.spaces.list().filter((s) => s.is_default).map((s) => [s.id, s.workspace, s.brand]), [["spc-default-harbor", "harbor", "harbor"], ["spc-default-summit", "summit", "summit"]]);
});

test("a second person who was never added to a space keeps today's behaviour exactly", async () => {
  assert.equal(store.spaces.scoped(id("plain@example.com")), false);
  const own = await call(plain, "/api/boards", "POST", { opportunity_name: "plain own board" });
  assert.equal(own.status, 201);
  assert.equal(own.json.space_id, null, "no stamp: nothing changes for a person outside spaces");
  const list = (await call(plain, "/api/boards")).json.boards as Json[];
  assert.deepEqual(list.map((b) => b.opportunity_name), ["plain own board"], "own boards only, as before");
  assert.equal((await call(plain, `/api/boards/${W.A.board}`)).status, 404, "another person's board is a 404, as before");
  assert.equal((await call(plain, "/api/spaces")).json.spaces.length, 0);
});

// ---- 2. the route table ----
test("every route the server answers has a declared scope, and the table lists no route that does not exist", () => {
  const routes = app.routes();
  const missing = routes.filter((r) => !scopeOf(r.method, r.pattern)).map((r) => `${r.method} ${r.pattern}`);
  assert.deepEqual(missing, [], "a new route needs a scope in src/space-policy.ts");
  const have = new Set(routes.map((r) => `${r.method} ${r.pattern}`));
  assert.deepEqual(Object.keys(POLICY).filter((k) => !have.has(k)), [], "a scope for a route that does not exist");
  assert.ok(routes.length > 200, "the table is enumerated from the server, not copied");
});

// ---- 3. the sweep: every route, as an associate, against what is not theirs ----
const hex = () => randomUUID();
type Ctx = { ws: string; deal: string; board: string; session: string; case: string; live: string; /** Markers the caller may legitimately see in a body (their own space). */ ok?: string[] };
function fill(pattern: string, ctx: Ctx) {
  return pattern.replace(/:(\w+)/g, (_m, k: string) => {
    if (k === "ws") return ctx.ws;
    if (k === "id") {
      if (/^\/api\/(boards|items)/.test(pattern)) return ctx.board;
      if (pattern.startsWith("/api/sessions")) return ctx.session;
      if (/^\/api\/cases\/:id\/(script|rehearsals)/.test(pattern) || pattern.startsWith("/api/cases")) return ctx.case;
      if (pattern.startsWith("/api/live")) return ctx.live;
      if (/^\/api\/(crm\/:ws\/deals|deal-cases)/.test(pattern)) return ctx.deal;
      return hex();
    }
    if (k === "version" || k === "seq") return "1";
    if (k === "email") return "x%40example.com";
    return hex();
  });
}

async function sweep(cookie: string, ctx: Ctx, opts: { writesOnly?: boolean; memberWs?: string[]; /** Text removed from a body before it is checked: allowed markers that contain a forbidden one ("GDEF-case-Marker" holds "DEF-case-Marker"). */ scrub?: string[] } = {}) {
  const before = fingerprint();
  const seen: string[] = [];
  for (const r of app.routes()) {
    const scope = scopeOf(r.method, r.pattern)!;
    if (scope === "open" || scope === "self" || r.method === "OPTIONS") continue;
    const write = r.method !== "GET";
    if (opts.writesOnly && !write) continue;
    const path = fill(r.pattern, ctx);
    const res = await call(cookie, path, r.method, write ? {} : undefined);
    const label = `${r.method} ${r.pattern} -> ${res.status}`;
    seen.push(label);
    if (opts.scrub) res.text = opts.scrub.reduce((acc, m) => acc.split(m).join(""), res.text);
    assert.ok(res.status < 500, `${label}: a server error`);
    if (scope === "own" || scope === "list" || scope === "partner-any") { assert.ok(res.status < 500, label); without(label, res.text, MARKERS.filter((m) => !ctx.ok?.includes(m))); continue; }
    // A route on a whole workspace: foreign workspace is a 404; the caller's own workspace answers, filtered (checked for markers below).
    if (scope === "workspace" && (opts.memberWs ?? []).includes(ctx.ws)) { assert.ok(res.status < 500, label); without(label, res.text, MARKERS.filter((m) => !ctx.ok?.includes(m))); continue; }
    if (scope === "platform" || scope === "mcp") { assert.equal(res.status, 403, label); continue; }
    if (opts.writesOnly) assert.ok(res.status >= 400 && res.status < 500, `${label}: a viewer must not write`);
    else if (!write) assert.ok(res.status === 403 || res.status === 404, label);
    else assert.ok(res.status >= 400 && res.status < 500, label);
    without(label, res.text, MARKERS.filter((m) => !ctx.ok?.includes(m)));
  }
  assert.equal(fingerprint(), before, "the sweep changed data");
  return seen;
}

test("sweep: an harbor associate in space A cannot reach anything of summit, on any route", async () => {
  const seen = await sweep(a1, { ws: "summit", deal: W.G.deal, board: W.G.board, session: W.G.session, case: W.G.case, live: W.G.live, ok: ["Alpha-Marker", "A-board-Marker", "A-case-Marker"] }, { memberWs: ["harbor"] });
  assert.ok(seen.length > 100, `swept ${seen.length} routes`);
});

test("sweep: the same associate cannot reach space B, or the default space, of their own workspace", async () => {
  const ok = ["Alpha-Marker", "A-board-Marker", "A-case-Marker"];
  await sweep(a1, { ws: "harbor", deal: W.B.deal, board: W.B.board, session: W.B.session, case: W.B.case, live: W.B.live, ok }, { memberWs: ["harbor"] });
  await sweep(a1, { ws: "harbor", deal: W.DEF.deal, board: W.DEF.board, session: W.DEF.session, case: W.DEF.case, live: W.DEF.live, ok }, { memberWs: ["harbor"] });
});

test("sweep: a summit associate cannot reach harbor data", async () => {
  await sweep(gx, { ws: "harbor", deal: W.A.deal, board: W.A.board, session: W.A.session, case: W.A.case, live: W.A.live, ok: ["Gamma-Marker", "G-board-Marker", "G-case-Marker"] }, { memberWs: ["summit"] });
});

test("sweep: a viewer of space A reaches no write route on A's own deal, board, session, case or meeting", async () => {
  await sweep(vw, { ws: "harbor", deal: W.A.deal, board: W.A.board, session: W.A.session, case: W.A.case, live: W.A.live, ok: MARKERS }, { writesOnly: true, memberWs: ["harbor"] });
});

// ---- 4. what an associate can see and do ----
test("lists: an associate sees only their own space; the owner sees every space", async () => {
  const boards = JSON.stringify((await call(a1, "/api/boards")).json);
  assert.ok(boards.includes("A-board-Marker"));
  without("boards of A's associate", boards, ["B-board-Marker", "DEF-board-Marker", "G-board-Marker", "GDEF-board-Marker"]);
  const cases = JSON.stringify((await call(a1, "/api/cases")).json);
  assert.ok(cases.includes("A-case-Marker"));
  without("cases of A's associate", cases, ["B-case-Marker", "DEF-case-Marker", "G-case-Marker"]);
  const deals = JSON.stringify((await call(a1, "/api/crm/harbor/deals")).json);
  assert.ok(deals.includes("Alpha-Marker"));
  without("harbor deals of A's associate", deals, ["Bravo-Marker", "Default-Marker"]);
  assert.equal((await call(a1, "/api/crm/summit/deals")).status, 404, "a workspace with no membership is not found");
  const dealCases = JSON.stringify((await call(a1, "/api/deal-cases")).json);
  without("deal cases of A's associate", dealCases, [W.B.deal, W.DEF.deal, W.G.deal]);
  const mine = (await call(a1, "/api/spaces")).json;
  assert.deepEqual(mine.spaces.map((s: Json) => [s.name, s.role]), [["Sales A", "associate"]]);
  const ownerBoards = JSON.stringify((await call(owner, "/api/boards")).json);
  for (const m of ["A-board-Marker", "B-board-Marker", "DEF-board-Marker", "G-board-Marker"]) assert.ok(ownerBoards.includes(m), `the owner sees ${m}`);
  const ownerSpaces = (await call(owner, "/api/spaces")).json.spaces as Json[];
  assert.deepEqual(ownerSpaces.map((s) => s.name).sort(), ["Harbor", "Intern B", "Sales A", "Summit", "Summit G"]);
});

test("an associate runs a meeting, uploads, builds a case and works a deal in their own space", async () => {
  // A meeting: made in the only space they can write in, then worked like any board.
  const b = (await call(a1, "/api/boards", "POST", { opportunity_name: "assoc meeting" })).json;
  assert.equal(b.space_id, spaceA.id);
  assert.equal((await call(a1, "/api/items", "POST", { board_id: b.id, field: "internal_notes", text: "Slow reporting", label: "GUESS" })).status, 201);
  const s = (await call(a1, `/api/boards/${b.id}/sessions`, "POST", { kind: "upload" })).json;
  assert.equal((await call(a1, `/api/sessions/${s.id}/consent`, "POST", { checkbox: true, spoken_line: "ok" })).status, 200);
  assert.equal((await call(a1, `/api/sessions/${s.id}/segments`, "POST", { segments: [{ speaker: "client-1", channel: "mixed", start_ms: 0, end_ms: 2000, text: "We lose a day each week on reports." }] })).status, 201);
  // Another associate and a viewer: the viewer reads it, the other space cannot.
  assert.equal((await call(vw, `/api/boards/${b.id}`)).status, 200, "a viewer reads a board of the space");
  assert.equal((await call(a2, `/api/boards/${b.id}`)).status, 404, "another space does not");
  assert.equal((await call(owner, `/api/boards/${b.id}`)).status, 200, "the owner reads every space");
  // A deal: linked on the deal of the space; the deal of another space is a 404 and nothing changes.
  assert.equal((await call(a1, `/api/boards/${b.id}/crm/link`, "POST", { workspace: "harbor", company_id: randomUUID(), opportunity_id: W.B.deal })).status, 404);
  assert.equal((await call(a1, `/api/boards/${b.id}/crm/workspace`, "POST", { workspace: "summit", confirm: true })).status, 403, "a meeting stays in its workspace");
  // A prep case: made, noted and built.
  const c = (await call(a1, "/api/cases", "POST", { company_name: "Synthetic Prospect AS", workspace: "harbor" })).json.case;
  assert.equal(store.cases.forOwner(id("assoc-one@example.com"), c.id).space_id, spaceA.id);
  assert.equal((await call(a1, `/api/cases/${c.id}/notes`, "POST", { text: "They run twelve plants and want one view." })).status, 201);
  assert.equal((await call(a1, `/api/cases/${c.id}/build`, "POST", {})).status, 200);
  assert.equal((await call(a2, `/api/cases/${c.id}`)).status, 404);
  assert.equal((await call(vw, `/api/cases/${c.id}`)).status, 200);
  assert.equal((await call(vw, `/api/cases/${c.id}/notes`, "POST", { text: "viewer note" })).status, 404, "a viewer cannot write to it");
  // A deal in their space: read, a post-it, a new meeting. A new deal lands in their space.
  assert.equal((await call(a1, `/api/crm/harbor/deals/${DEAL.A}`)).status, 200);
  assert.equal((await call(a1, `/api/crm/harbor/deals/${DEAL.A}/postits`, "POST", { text: "Send the one-pager", due: "2026-12-01" })).status, 201);
  assert.equal((await call(a1, `/api/crm/harbor/deals/${DEAL.B}/postits`, "POST", { text: "no", due: "2026-12-01" })).status, 404);
  const made = await call(a1, "/api/crm/harbor/deals", "POST", { name: "Delta assoc deal", company_name: "Delta Co" });
  assert.equal(made.status, 201, made.text);
  assert.equal(store.spaces.dealSpaceId("harbor", made.json.id), spaceA.id, "a deal made by an associate sits in their space");
  assert.equal((await call(a2, `/api/crm/harbor/deals/${made.json.id}`)).status, 404);
  assert.equal((await call(vw, "/api/crm/harbor/deals", "POST", { name: "viewer deal", company_name: "V Co" })).status, 400, "a viewer has no space to write in");
  // The deal case: viewable, and the associate may start a build on it; the other space may not.
  assert.equal((await call(a1, `/api/deal-cases/harbor/${DEAL.A}`)).status, 200);
  assert.equal((await call(a2, `/api/deal-cases/harbor/${DEAL.A}`)).status, 404);
  assert.equal((await call(vw, `/api/deal-cases/harbor/${DEAL.A}/rebuild`, "POST")).status, 404, "a viewer cannot build");
});

test("an associate cannot see the mandate, prices, hard lines, scores of other cases, bots, the rota or anything an owner manages", async () => {
  for (const [method, path] of [["GET", "/api/mandate/harbor"], ["GET", "/api/mandate/summit"], ["GET", "/api/sell-profile/harbor"], ["GET", "/api/shelf"], ["GET", "/api/rota"], ["GET", "/api/bots"], ["GET", "/api/changes"], ["POST", "/api/ask"], ["GET", "/api/lane-proposals"], ["GET", "/api/admin/access"], ["GET", "/api/erasure"], ["GET", "/api/crm/harbor/companies"], ["POST", "/api/spaces"], ["GET", `/api/spaces/${spaceB.id}/members`], ["GET", "/mcp"]] as const) {
    const r = await call(a1, path, method, method === "POST" ? {} : undefined);
    assert.ok(r.status === 403 || r.status === 404, `${method} ${path} -> ${r.status}`);
  }
  const mine = JSON.stringify((await call(a1, "/api/deal-cases")).json);
  without("scores of other cases", mine, [W.B.deal, W.G.deal, W.DEF.deal]);
});

// ---- 5. operations are the owner's ----
test("only the owner creates, renames, re-brands, archives, adds, removes and moves; nobody else can", async () => {
  for (const [method, path, body] of [
    ["POST", "/api/spaces", { workspace: "harbor", name: "Sneaky" }],
    ["PATCH", `/api/spaces/${spaceA.id}`, { name: "Renamed" }],
    ["POST", `/api/spaces/${spaceA.id}/archive`, {}],
    ["POST", `/api/spaces/${spaceA.id}/members`, { email: "plain@example.com", role: "owner" }],
    ["DELETE", `/api/spaces/${spaceA.id}/members/${id("viewer@example.com")}`, undefined],
    ["POST", `/api/crm/harbor/deals/${DEAL.A}/space`, { space_id: spaceB.id }],
  ] as const) {
    for (const cookie of [a1, vw, plain]) {
      const r = await call(cookie, path, method, body);
      assert.ok(r.status === 403 || r.status === 404, `${method} ${path} -> ${r.status}`);
    }
  }
  assert.equal(store.spaces.byId(spaceA.id)!.name, "Sales A");
  assert.equal(store.spaces.roleOf(id("viewer@example.com"), spaceA.id), "viewer");
});

test("a deal cannot cross workspaces; inside a workspace it moves with its meetings and cases", async () => {
  const before = fingerprint();
  const cross = await call(owner, `/api/crm/harbor/deals/${DEAL.A}/space`, "POST", { space_id: spaceG.id });
  assert.equal(cross.status, 409);
  assert.match(cross.json.error, /workspace/);
  assert.equal((await call(owner, `/api/crm/summit/deals/${DEAL.G}/space`, "POST", { space_id: spaceA.id })).status, 409);
  assert.equal((await call(owner, `/api/crm/summit/deals/${DEAL.G}/space`, "POST", { space_id: "spc-default-harbor" })).status, 409);
  assert.equal(fingerprint(), before, "a refused move changes nothing");
  assert.equal(store.spaces.dealSpaceId("harbor", DEAL.A), spaceA.id);
  // Within harbor: A -> B, then back. The meeting and the case follow, and access follows with them.
  const moved = await call(owner, `/api/crm/harbor/deals/${DEAL.A}/space`, "POST", { space_id: spaceB.id });
  assert.equal(moved.status, 200, moved.text);
  assert.deepEqual([moved.json.from, moved.json.to, moved.json.twenty], [spaceA.id, spaceB.id, { wrote: false, reason: "flag_off" }]);
  assert.equal((await call(a2, `/api/boards/${W.A.board}`)).status, 200, "the meeting followed its deal to space B");
  assert.equal((await call(a1, `/api/boards/${W.A.board}`)).status, 404);
  assert.equal((await call(a1, `/api/crm/harbor/deals/${DEAL.A}`)).status, 404);
  assert.equal((await call(a2, `/api/cases/${W.A.case}`)).status, 200);
  assert.equal(store.prepare("SELECT space_id FROM boards WHERE id = ?").get(W.A.board)!.space_id, spaceB.id, "the stamp follows");
  assert.equal((await call(owner, `/api/crm/harbor/deals/${DEAL.A}/space`, "POST", { space_id: spaceA.id })).status, 200);
  assert.equal((await call(a1, `/api/boards/${W.A.board}`)).status, 200);
});

test("archiving hides a space and everything in it, and deletes nothing; unarchiving brings it back", async () => {
  const before = fingerprint();
  assert.equal((await call(owner, `/api/spaces/${spaceB.id}/archive`, "POST")).status, 200);
  assert.equal(fingerprint(), before, "archive removes no row");
  assert.equal((await call(a2, `/api/boards/${W.B.board}`)).status, 404, "hidden from its members");
  assert.equal((await call(a2, `/api/crm/harbor/deals/${DEAL.B}`)).status, 404);
  assert.deepEqual((await call(a2, "/api/spaces")).json.spaces, []);
  assert.equal((await call(a2, "/api/boards", "POST", { opportunity_name: "into archive" })).status, 400, "nothing new can be made in it");
  assert.ok(!JSON.stringify((await call(owner, "/api/spaces")).json).includes("Intern B"), "the owner's list hides it too");
  assert.ok(JSON.stringify((await call(owner, "/api/spaces?archived=1")).json).includes("Intern B"), "unless asked");
  assert.equal((await call(owner, `/api/boards/${W.B.board}`)).status, 200, "the owner still reads it: it is intact");
  assert.equal((await call(owner, "/api/spaces/spc-default-harbor/archive", "POST")).status, 409, "the default space cannot be archived");
  assert.equal((await call(owner, `/api/spaces/${spaceB.id}/unarchive`, "POST")).status, 200);
  assert.equal((await call(a2, `/api/boards/${W.B.board}`)).status, 200, "back, whole");
});

test("members: removing a person closes the door; their seat stays, so they never fall back to a wider view", async () => {
  const email = "temp-assoc@example.com";
  const temp = await t.signUp(email);
  verify(email);
  await join(spaceA, email, "associate");
  assert.equal((await call(temp, `/api/boards/${W.A.board}`)).status, 200);
  assert.equal((await call(owner, `/api/spaces/${spaceA.id}/members/${id(email)}`, "DELETE")).status, 200);
  assert.equal((await call(temp, `/api/boards/${W.A.board}`)).status, 404);
  assert.equal(store.spaces.scoped(id(email)), true, "still held to the wall");
  assert.equal((await call(temp, "/api/crm/harbor/deals")).status, 404, "and sees no deal of harbor");
  // An owner account cannot be made a member: it already sees everything.
  assert.equal((await call(owner, `/api/spaces/${spaceA.id}/members`, "POST", { email: "owner@example.com", role: "viewer" })).status, 409);
  // An address with no account gets an invite, not a password. The first verified sign-in turns it into the membership.
  const inv = await call(owner, `/api/spaces/${spaceA.id}/members`, "POST", { email: "Newbie@Example.com", role: "associate" });
  assert.equal(inv.status, 202);
  assert.deepEqual(inv.json.invite, { email: "newbie@example.com", role: "associate" });
  assert.equal(store.spaces.hasInvite("newbie@example.com"), true);
  const members = (await call(owner, `/api/spaces/${spaceA.id}/members`)).json;
  assert.deepEqual(members.invites.map((i: Json) => i.email), ["newbie@example.com"]);
  const created = store.createUser("newbie@example.com", "Newbie", "a-long-password-1", "active");
  assert.equal(store.spaces.consumeInvites(created.id, "newbie@example.com"), 1);
  assert.equal(store.spaces.roleOf(created.id, spaceA.id), "associate");
  assert.equal(store.spaces.scoped(created.id), true);
  assert.equal(store.spaces.hasInvite("newbie@example.com"), false);
  const out = JSON.stringify(members);
  assert.ok(!/password|hash/i.test(out), "no secret in the member list");
});

// ---- 6. lanes bound to a space ----
const LANE = { purpose: "Keeps the case log", why: "Every step of a case is written down", allowed_actions: ["create_deal", "add_postit", "upload_prep", "report_activity"], routines: [{ id: "mail", kind: "first_touch", label: "First touch", target: 5, days: [1, 2, 3, 4, 5, 6, 7] }] };
async function lane(name: string, lane: Json) {
  const bot = await t.makeBot(owner, name);
  const r = await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane });
  return { bot, status: r.status, json: r.json };
}
let rpc = 1;
async function tool(token: string, name: string, args: Json = {}) {
  const send = () => fetch(`${t.base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name, arguments: args } }) });
  const res = await send().catch(() => send());
  const json = JSON.parse(await res.text()) as Json;
  return { status: res.status, isError: Boolean(json.result?.isError) || Boolean(json.error), text: (json.result?.content?.[0]?.text ?? json.error?.message ?? "") as string };
}

test("a lane can be bound to a space, only in that space's workspace; a lane without a space is unchanged", async () => {
  const bad = await lane("Wrong Workspace", { ...LANE, workspaces: ["summit"], space_id: spaceA.id });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /harbor workspace only/);
  assert.equal((await lane("Ghost Space", { ...LANE, workspaces: ["harbor"], space_id: "spc-nope" })).status, 400);
  const ok = await lane("Fills Workspace", { ...LANE, space_id: spaceA.id });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.deepEqual(store.mandate.lane(ok.bot.id).value.workspaces, ["harbor"], "the workspace follows the space");
  const plainLane = await lane("Plain Lane", { ...LANE, workspaces: ["harbor"] });
  assert.equal(plainLane.status, 200);
  assert.equal(store.mandate.lane(plainLane.bot.id).value.space_id ?? null, null);
});

test("a space-bound lane reads and writes only inside its space: cases, deals, activity, people", async () => {
  const bound = await lane("Space Bot", { ...LANE, workspaces: ["harbor"], space_id: spaceA.id });
  assert.equal(bound.status, 200);
  const tk = bound.bot.token;
  // Cases: a new one lands in its space; the list shows only that space; another space and another workspace are refused.
  const made = await call(tk, "/api/cases", "POST", { company_name: "Bot Prospect AS", workspace: "harbor" });
  assert.equal(made.status, 201, made.text);
  assert.equal(store.cases.forOwner(ownerId, made.json.case.id).space_id, spaceA.id);
  assert.equal((await call(tk, "/api/cases", "POST", { company_name: "Bot Prospect Two AS", workspace: "harbor", space_id: spaceB.id })).status, 403, "another space of the same workspace");
  assert.ok([403, 404].includes((await call(tk, "/api/cases", "POST", { company_name: "Bot Prospect Three AS", workspace: "summit" })).status), "another workspace");
  const listed = JSON.stringify((await call(tk, "/api/cases?ws=harbor")).json);
  assert.ok(listed.includes("A-case-Marker"));
  without("a space-bound bot's case list", listed, ["B-case-Marker", "DEF-case-Marker", "G-case-Marker"]);
  assert.equal((await call(tk, `/api/cases/${W.B.case}`)).status, 404, "a case of another space");
  assert.equal((await call(tk, `/api/cases/${W.DEF.case}`)).status, 404, "a case of the default space");
  assert.equal((await call(tk, `/api/cases/${W.A.case}`)).status, 200);
  assert.equal((await call(tk, `/api/cases/${W.B.case}/notes`, "POST", { text: "no" })).status, 404);
  // Deals and the rest: the CRM routes of its workspace are filtered; platform routes are closed.
  const deals = JSON.stringify((await call(tk, "/api/crm/harbor/deals")).json);
  assert.ok(deals.includes("Alpha-Marker"));
  without("a space-bound bot's deals", deals, ["Bravo-Marker", "Default-Marker"]);
  assert.equal((await call(tk, `/api/crm/harbor/deals/${DEAL.B}`)).status, 404);
  assert.equal((await call(tk, `/api/crm/harbor/deals/${DEAL.B}/postits`, "POST", { text: "no", due: "2026-12-01" })).status, 404);
  assert.equal((await call(tk, `/api/crm/harbor/deals/${DEAL.A}/postits`, "POST", { text: "yes", due: "2026-12-01" })).status, 201);
  for (const path of ["/api/mandate/harbor", "/api/rota", "/api/shelf", "/api/bots", "/api/sell-profile/harbor", "/api/changes"]) assert.equal((await call(tk, path)).status, 403, path);
  assert.ok([403, 404].includes((await call(tk, `/api/crm/summit/deals/${DEAL.G}`)).status));
  // The bot tools: activity on a deal of its space works; on another space, another workspace or a case outside, it does not. People lookup is closed.
  const hit = (a: Json) => tool(tk, "report_activity", { type: "other", ...a });
  assert.equal((await hit({ deal_id: DEAL.A, workspace: "harbor", note: "ok" })).isError, false);
  assert.equal((await hit({ deal_id: DEAL.B, workspace: "harbor" })).isError, true, "a deal of another space");
  assert.equal((await hit({ deal_id: DEAL.DEF, workspace: "harbor" })).isError, true, "a deal of the default space");
  assert.equal((await hit({ deal_id: DEAL.G, workspace: "summit" })).isError, true, "a deal of another workspace");
  assert.equal((await hit({ case_id: W.B.case })).isError, true, "a case of another space");
  assert.equal((await tool(tk, "lookup_person", { query: "Anyone Named", workspace: "harbor" })).isError, true);
  assert.match((await tool(tk, "case_page", { deal_id: DEAL.B, workspace: "harbor" })).text, /not found/i);
  // A bot bound to the workspace only, with no space, still sees the whole workspace (nothing changed for it).
  const wide = await lane("Wide Bot", { ...LANE, workspaces: ["harbor"] });
  const wideDeals = JSON.stringify((await call(wide.bot.token, "/api/crm/harbor/deals")).json);
  for (const m of ["Alpha-Marker", "Bravo-Marker", "Default-Marker"]) assert.ok(wideDeals.includes(m), `a workspace-only bot still sees ${m}`);
});

test("a bot lane locked to space A cannot be widened by what a person with a seat does", async () => {
  // Spaces never loosen a lane: an associate cannot reach lane or bot routes at all.
  const bound = await lane("Space Bot Two", { ...LANE, workspaces: ["harbor"], space_id: spaceA.id });
  assert.equal((await call(a1, `/api/bots/${bound.bot.id}/lane`)).status, 403);
  assert.equal((await call(a1, `/api/bots/${bound.bot.id}/lane`, "PUT", { lane: { ...LANE, workspaces: ["harbor", "summit"] } })).status, 403);
});

// ---- 7. summit assets stay in summit ----
// ---- 8. Twenty ----
test("the Twenty sync is one function, off by default, and writes nothing without a wired writer", async () => {
  const input = { workspace: "harbor", opportunityId: DEAL.A, spaceId: spaceA.id, spaceName: "Sales A" };
  const off = await syncDealSpaceToTwenty({ enabled: false }, input);
  assert.deepEqual(off, { wrote: false, reason: "flag_off", would_write: { workspace: "harbor", opportunity_id: DEAL.A, field: "krittSpace", value: "Sales A" } });
  const noWriter = await syncDealSpaceToTwenty({ enabled: true }, input);
  assert.deepEqual([noWriter.wrote, noWriter.reason], [false, "no_writer"]);
  const calls: unknown[] = [];
  const on = await syncDealSpaceToTwenty({ enabled: true, writer: async (ws, id, f) => void calls.push([ws, id, f]) }, input);
  assert.deepEqual([on.wrote, calls], [true, [["harbor", DEAL.A, { krittSpace: "Sales A" }]]]);
  // The stub Twenty saw no request for a space move done above.
  assert.equal(t.harbor.data.opportunities.some((o: Json) => "krittSpace" in o), false);
});

// ---- 9. what is deliberately not changed ----
test("the owner does not gain another plain person's boards: rows of someone outside spaces stay theirs, as today", async () => {
  const mine = (await call(plain, "/api/boards", "POST", { opportunity_name: "plain private board" })).json;
  assert.equal((await call(owner, `/api/boards/${mine.id}`)).status, 404);
  assert.ok(!JSON.stringify((await call(owner, "/api/boards")).json).includes("plain private board"));
  // The same person's board becomes the owner's to read once the person is held to the wall (an associate's rows sit in a space).
  assert.equal(store.spaces.sharesSpaces(id("plain@example.com")), false);
});

test("KRITT_SCOPE_ALL_HUMANS holds every non-owner person to the wall, with no change to the owner", async () => {
  assert.equal((await call(plain, "/api/mandate/harbor")).status, 200, "off: today's behaviour for a person outside spaces");
  store.spaces.scopeAll = true;
  try {
    assert.equal(store.spaces.scoped(id("plain@example.com")), true);
    assert.equal(store.spaces.scoped(ownerId), false);
    assert.equal((await call(plain, "/api/mandate/harbor")).status, 403);
    assert.equal((await call(plain, "/api/crm/harbor/deals")).status, 404);
    assert.equal((await call(owner, "/api/mandate/harbor")).status, 200);
  } finally {
    store.spaces.scopeAll = false;
  }
});

test("the lane and the mandate stay as they were for a bot with no space: same routes, same refusals", async () => {
  const wide = await lane("Plain Summit Bot", { ...LANE, workspaces: ["summit"] });
  assert.equal(wide.status, 200);
  assert.equal(store.mandate.lane(wide.bot.id).value.space_id ?? null, null);
  const g = JSON.stringify((await call(wide.bot.token, "/api/crm/summit/deals")).json);
  assert.ok(g.includes("Gamma-Marker") && g.includes("GammaDefault-Marker"), "a workspace bot sees the whole workspace");
  assert.match((await call(wide.bot.token, `/api/crm/harbor/deals/${DEAL.A}`)).json.error, /not bound to the harbor workspace/);
});

test("the transcript intake: an associate files only on a deal of their own space; a viewer files nothing", async () => {
  const body = (deal: string | null) => ({ workspace: "harbor", text: "", company: { id: randomUUID() }, ...(deal ? { deal: { id: deal } } : {}) });
  assert.equal((await call(a1, "/api/intake/boards", "POST", body(DEAL.B))).status, 404, "a deal of another space");
  assert.equal((await call(a1, "/api/intake/boards", "POST", body(DEAL.DEF))).status, 404, "a deal of the default space");
  assert.equal((await call(a1, "/api/intake/boards", "POST", body(DEAL.A))).status, 400, "the guard passes on a deal of their space; the empty text is what stops it");
  const noSpace = await call(a1, "/api/intake/boards", "POST", { ...body(null), workspace: "summit" });
  assert.deepEqual([noSpace.status, /not been added/i.test(noSpace.json.error)], [400, true], "no space in that workspace");
  assert.equal((await call(vw, "/api/intake/boards", "POST", body(DEAL.A))).status, 404, "a viewer cannot write to the deal");
});

// =====================================================================================================================================
// Security review fixes. Each test below fails on the commit before its fix.
// =====================================================================================================================================
const mkUser = async (email: string, role: string | null, space: Json = spaceA) => {
  const cookie = await t.signUp(email);
  verify(email);
  if (role) await join(space, email, role);
  return cookie;
};
/** Counts of everything NOT owned by this person: a deletion of their account must leave all of it as it was. */
const othersRows = (uid: string) => {
  const n = (sql: string) => Number((store.prepare(sql).get(uid) as { n: number }).n);
  return JSON.stringify([
    n("SELECT COUNT(*) AS n FROM boards WHERE owner_id != ?"), n("SELECT COUNT(*) AS n FROM cases WHERE owner_id != ?"), n("SELECT COUNT(*) AS n FROM deal_cases WHERE owner_id != ?"),
    n("SELECT COUNT(*) AS n FROM live_meetings WHERE owner_id != ?"), n("SELECT COUNT(*) AS n FROM business_case b JOIN deal_cases c ON c.id = b.deal_case_id WHERE c.owner_id != ?"),
    n("SELECT COUNT(*) AS n FROM case_files f JOIN cases c ON c.id = f.case_id WHERE c.owner_id != ?"),
  ]);
};
const dcA = store.dealCases.byDeal("harbor", DEAL.A)!;
store.dealCases.save(dcA.id, emptyBusinessCase(), "user");
store.cases.addFile(W.A.case, { filename: "owner-file.txt", type: "note", size: 4, text: "text" });

test("1. a viewer's and an associate's account deletion touch only their own rows, and the export holds only their own", async () => {
  const viewer = await mkUser("del-viewer@example.com", "viewer");
  const assoc = await mkUser("del-assoc@example.com", "associate");
  const aid = id("del-assoc@example.com");
  const vid = id("del-viewer@example.com");
  const mine = store.cases.create(aid, { workspace: "harbor", company_id: null, opportunity_id: DEAL.A, title: "del-assoc own case", company_name: "X", language: "en" });
  for (const uid of [vid, aid]) {
    const out = store.exportUser(uid) as Json;
    assert.ok(out.cases.every((c: Json) => c.case.owner_id === uid), "export: cases are their own");
    assert.ok(out.deal_cases.every((c: Json) => c.deal_case.owner_id === uid), "export: deal cases are their own");
    assert.ok(out.boards.every((b: Json) => b.board.owner_id === uid), "export: boards are their own");
  }
  assert.equal((store.exportUser(vid) as Json).cases.length, 0);
  assert.deepEqual((store.exportUser(aid) as Json).cases.map((c: Json) => c.case.id), [mine.id]);
  for (const [cookie, email] of [[viewer, "del-viewer@example.com"], [assoc, "del-assoc@example.com"]] as const) {
    const uid = id(email);
    const before = othersRows(uid);
    const r = await call(cookie, "/api/me", "DELETE", { confirm: email });
    assert.equal(r.status, 200, r.text);
    assert.equal(store.userByEmail(email), null);
    assert.equal(othersRows(uid), before, `${email}: what other people own is untouched`);
  }
  assert.ok(store.cases.forOwner(ownerId, W.A.case), "the owner's case survived");
  assert.equal(store.dealCases.byDeal("harbor", DEAL.A)!.id, dcA.id, "the owner's deal case survived");
  assert.ok(store.dealCases.latest(dcA.id), "and its business case");
  assert.equal(Number((store.prepare("SELECT COUNT(*) AS n FROM cases WHERE id = ?").get(mine.id) as { n: number }).n), 0, "their own case went");
});

test("2. everyone but the owner is held by default; approving never makes a person legacy; deleting an account leaves no seat or invite behind", async () => {
  const fresh = await t.signUp("fresh@example.com");
  assert.equal(store.spaces.scoped(id("fresh@example.com")), true);
  assert.equal((await call(fresh, "/api/crm/summit/deals")).status, 404);
  assert.equal((await call(fresh, "/api/crm/harbor/deals")).status, 404);
  assert.equal((await call(fresh, "/api/fonts/summit.css")).status, 404);
  assert.equal((await call(fresh, "/api/mandate/summit")).status, 403);
  const me = (await call(fresh, "/api/auth/me")).json;
  assert.deepEqual([me.user.scoped, me.adapters.crm], [true, []], "the page can say 'you have not been added to a space yet'");
  const pending = store.createUser("pending@example.com", "Pending", "long-password-1", "pending");
  assert.equal((await call(owner, `/api/admin/access/${pending.id}`, "POST", { decision: "approve" })).status, 200);
  assert.equal(store.spaces.scoped(pending.id), true, "the Approve button does not grant legacy");
  const db = store.database;
  const seat = (uid: string) => (db.prepare("SELECT seat FROM users WHERE id = ?").get(uid) as { seat: string | null }).seat;
  assert.notEqual(seat(pending.id), "legacy");
  db.prepare("DELETE FROM space_meta WHERE key = 'legacy_seats'").run();
  const before = store.createUser("before-upgrade@example.com", "Before", "long-password-1", "active");
  const pend2 = store.createUser("pending2@example.com", "P2", "long-password-1", "pending");
  assert.ok(store.spaces.markLegacyOnce() >= 1);
  assert.equal(seat(before.id), "legacy");
  assert.notEqual(seat(pend2.id), "legacy", "a pending account is not active at the upgrade");
  assert.equal(store.spaces.markLegacyOnce(), 0, "idempotent: it ran");
  const later = store.createUser("after-upgrade@example.com", "After", "long-password-1", "active");
  store.spaces.markLegacyOnce();
  assert.notEqual(seat(later.id), "legacy", "a person who signs up later is never legacy");
  const again = await mkUser("again@example.com", "associate");
  store.spaces.invite(spaceB.id, "again@example.com", "viewer", null);
  assert.equal((await call(again, "/api/me", "DELETE", { confirm: "again@example.com" })).status, 200);
  assert.equal(Number((db.prepare("SELECT COUNT(*) AS n FROM space_members WHERE user_id NOT IN (SELECT id FROM users)").get() as { n: number }).n), 0, "no orphan membership");
  assert.equal(store.spaces.hasInvite("again@example.com"), false, "no invite left");
  const back = await t.signUp("again@example.com");
  assert.equal(store.spaces.scoped(id("again@example.com")), true);
  assert.equal((await call(back, `/api/boards/${W.A.board}`)).status, 404);
  assert.deepEqual((await call(back, "/api/spaces")).json.spaces, []);
});

// ---- 3. the company leak ----
const SECRET = randomUUID(), SAM = randomUUID(), SUE = randomUUID(), SHARED_CO = randomUUID();
t.harbor.data.companies.push({ id: SECRET, name: "Secretco Holdings", domainName: { primaryLinkUrl: "secretco.test" } }, { id: SHARED_CO, name: "Sharedco", domainName: { primaryLinkUrl: "sharedco.test" } });
t.harbor.data.people.push(
  { id: SAM, name: { firstName: "Sam", lastName: "Secretperson" }, companyId: SECRET, emails: { primaryEmail: "sam@secretco.test" }, jobTitle: "CFO" },
  { id: SUE, name: { firstName: "Sue", lastName: "Otherperson" }, companyId: SHARED_CO, emails: { primaryEmail: "sue@sharedco.test" }, jobTitle: "CTO" },
  { id: randomUUID(), name: { firstName: "Pat", lastName: "Contactperson" }, companyId: SHARED_CO, emails: { primaryEmail: "pat@sharedco.test" }, jobTitle: "COO" },
);
t.harbor.data.opportunities.push({ id: randomUUID(), name: "Secretco renewal", stage: "NEW", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: SECRET, pointOfContactId: SAM, ownerId: null });
{
  const o = t.harbor.data.opportunities.find((x: Json) => x.id === DEAL.A)!;
  o.companyId = SHARED_CO;
  o.pointOfContactId = SUE;
}
test("3. a held caller cannot attach a company they cannot see, and sees only the deal's own contact", async () => {
  const made = await call(a1, "/api/crm/harbor/deals", "POST", { name: "Probe deal", company_name: "Secretco Holdings" });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.json.company_created, true, "a name never matches an existing company: a new record is made");
  assert.notEqual(made.json.company.id, SECRET);
  const page = JSON.stringify((await call(a1, `/api/crm/harbor/deals/${made.json.id}`)).json);
  without("the probe deal page", page, ["Sam", "Secretperson", "secretco.test", "Secretco renewal"]);
  const b = (await call(a1, "/api/boards", "POST", { opportunity_name: "probe meeting" })).json;
  assert.equal((await call(a1, `/api/boards/${b.id}/crm/link`, "POST", { workspace: "harbor", company_id: SECRET })).status, 404);
  const c = await call(a1, "/api/cases", "POST", { workspace: "harbor", company_id: SECRET, new_deal: { name: "Probe two" } });
  assert.ok(c.status >= 400 && c.status < 500, `a case on a company id outside their spaces: ${c.status}`);
  const intake = await call(a1, "/api/intake/boards", "POST", { workspace: "harbor", text: "x", company: { id: SECRET } });
  assert.ok(intake.status === 404 || intake.status === 400, `intake on a foreign company: ${intake.status}`);
  assert.equal(t.harbor.data.companies.filter((x: Json) => x.id === SECRET).length, 1);
  // Allowed: the company of a deal in their own space. The page shows that deal's contact, not everyone at the company.
  assert.equal((await call(a1, `/api/boards/${b.id}/crm/link`, "POST", { workspace: "harbor", company_id: SHARED_CO })).status, 200);
  const own = (await call(a1, `/api/crm/harbor/deals/${DEAL.A}`)).json;
  assert.deepEqual(own.people.map((p: Json) => p.name), ["Sue Otherperson"]);
  assert.deepEqual(own.company_notes, []);
  assert.equal((await call(owner, `/api/crm/harbor/deals/${DEAL.A}`)).json.people.length, 3, "the owner still sees the whole company");
});

// ---- 4. invite takeover ----
test("4. an invite never turns a password registration into a member; the first OIDC sign-in cuts the old login", async () => {
  const victim = await t.signUp("victim@example.com");
  const tok = (await call(victim, "/api/tokens", "POST", { label: "x" })).json.token as string;
  const r = await call(owner, `/api/spaces/${spaceA.id}/members`, "POST", { email: "Victim@example.com", role: "associate" });
  assert.equal(r.status, 202, "an invite, not a membership");
  assert.equal(store.spaces.roleOf(id("victim@example.com"), spaceA.id), null);
  assert.equal((await call(victim, `/api/boards/${W.A.board}`)).status, 404);
  store.spaces.invite(spaceB.id, "ｖｉｃｔｉｍ@example.com", "viewer", null);
  assert.equal(store.spaces.invites(spaceB.id)[0].email, "victim@example.com", "NFKC: a full-width spelling is the same address");
  const linked = store.upsertOidcUser({ sub: "harbor-victim", email: "VICTIM@example.com", name: "Victim", isOwner: false });
  assert.equal(linked.id, id("victim@example.com"));
  assert.equal((await call(victim, "/api/auth/me")).json.user, null, "the registrant's session is gone");
  assert.equal((await call(tok, "/api/tokens")).status, 401, "and their token");
  const login = await fetch(`${t.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "victim@example.com", password: "long-password" }) });
  assert.equal(login.status, 401, "and their password");
  assert.equal(store.spaces.consumeInvites(linked.id, "victim@example.com"), 2);
  assert.equal(store.spaces.roleOf(linked.id, spaceA.id), "associate");
});

// ---- 5. the connector ----
test("5. an OAuth grant of a held person gets no tools; the consent page is closed to them; seating cuts old grants", async () => {
  const { OauthStore } = await import("../src/oauth-store.ts");
  const oauth = new OauthStore(store);
  const client = oauth.registerClient("Test assistant", ["https://claude.ai/api/mcp/auth_callback"], null);
  const token = (uid: string) => oauth.issueTokens(oauth.createGrant({ client_id: client.id, user_id: uid, scope: "kritt.read", resource: "" }), "kritt.read").access_token;
  const mcp = (tk: string) => fetch(`${t.base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${tk}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal((await mcp(token(id("assoc-one@example.com")))).status, 403);
  assert.equal((await mcp(token(id("viewer@example.com")))).status, 403);
  assert.equal((await mcp(token(ownerId))).status, 200);
  const req = oauth.createRequest({ client_id: client.id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", challenge: "c".repeat(43), scope: "kritt.read", state: null, resource: "" });
  assert.equal((await fetch(`${t.base}/oauth/consent/${req}`, { headers: { cookie: a1 } })).status, 403);
  assert.equal((await fetch(`${t.base}/oauth/consent/${req}`, { method: "POST", headers: { cookie: a1, "content-type": "application/x-www-form-urlencoded" }, body: "decision=allow" })).status, 403);
  assert.equal((await fetch(`${t.base}/oauth/consent/${req}`, { headers: { cookie: owner } })).status, 200);
  await mkUser("had-grant@example.com", null);
  oauth.createGrant({ client_id: client.id, user_id: id("had-grant@example.com"), scope: "kritt.read", resource: "" });
  assert.equal(oauth.listGrants(id("had-grant@example.com")).length, 1);
  await join(spaceA, "had-grant@example.com", "viewer");
  assert.equal(oauth.listGrants(id("had-grant@example.com")).length, 0);
});

// ---- 6. the rollback script ----
// ---- 7. seating a person who already works ----
test("7. seating a person who owns rows elsewhere warns and asks first; removing the last membership leaves them held", async () => {
  const mover = await mkUser("mover@example.com", null);
  store.database.prepare("UPDATE users SET seat = 'legacy' WHERE email = 'mover@example.com'").run();
  const mid = id("mover@example.com");
  const mine = (await call(mover, "/api/boards", "POST", { opportunity_name: "mover own board" })).json;
  assert.equal((await call(mover, `/api/boards/${mine.id}`)).status, 200, "a legacy person reaches their own board");
  const ask = await call(owner, `/api/spaces/${spaceA.id}/members`, "POST", { email: "mover@example.com", role: "associate" });
  assert.equal(ask.status, 409);
  assert.equal(ask.json.needs_confirm, true);
  assert.ok(ask.json.rows_outside.boards >= 1);
  assert.match(ask.json.error, /lose access/);
  assert.equal(store.spaces.roleOf(mid, spaceA.id), null, "nothing was written");
  assert.equal(store.spaces.scoped(mid), false);
  assert.equal((await call(owner, `/api/spaces/${spaceA.id}/members`, "POST", { email: "mover@example.com", role: "associate", confirm: true })).status, 200);
  assert.equal(store.spaces.scoped(mid), true);
  assert.equal((await call(mover, `/api/boards/${mine.id}`)).status, 404, "as the warning said");
  assert.equal((await call(owner, `/api/spaces/${spaceA.id}/members/${mid}`, "DELETE")).status, 200);
  assert.equal(store.spaces.scoped(mid), true, "removing the last membership leaves them held");
  assert.equal((await call(mover, "/api/crm/harbor/deals")).status, 404);
});

// ---- 8. the smaller ones ----
test("8a. locking a lane proposal runs the same space check as saving a lane", async () => {
  const bot = await t.makeBot(owner, "Proposer");
  const made = await call(bot.token, "/api/lane/proposals", "POST", { lane: { ...LANE, workspaces: ["summit"], space_id: spaceA.id } });
  assert.equal(made.status, 201, made.text);
  const lock = await call(owner, `/api/lane-proposals/${made.json.id}/lock`, "POST", {});
  assert.equal(lock.status, 400, lock.text);
  assert.match(lock.json.error, /harbor workspace only/);
  assert.equal(store.mandate.lane(bot.id).version, 0, "nothing was locked");
});

test("8b. a deal move checks the deal exists in that workspace's CRM first, and writes nothing for an id that is not there", async () => {
  const before = Number((store.prepare("SELECT COUNT(*) AS n FROM deal_spaces").get() as { n: number }).n);
  const r = await call(owner, `/api/crm/harbor/deals/${randomUUID()}/space`, "POST", { space_id: spaceB.id });
  assert.equal(r.status, 404);
  const wrongWs = await call(owner, `/api/crm/summit/deals/${DEAL.A}/space`, "POST", { space_id: "spc-default-summit" });
  assert.equal(wrongWs.status, 404, "a deal of harbor is not in the summit CRM");
  assert.equal(Number((store.prepare("SELECT COUNT(*) AS n FROM deal_spaces").get() as { n: number }).n), before);
});

test("8c. share links record who made them; removing a member or archiving a space revokes the public links there", async () => {
  const sp = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Links S", brand: "harbor" });
  const maker = await mkUser("link-maker@example.com", "associate", sp);
  const mid = id("link-maker@example.com");
  const b = (await call(maker, "/api/boards", "POST", { opportunity_name: "link board" })).json;
  const link = (await call(maker, `/api/boards/${b.id}/shares`, "POST", { mode: "live" })).json;
  const row = () => store.prepare("SELECT revoked, created_by FROM share_links WHERE id = ?").get(link.id) as { revoked: number; created_by: string };
  assert.deepEqual([row().revoked, row().created_by], [0, mid]);
  assert.equal((await call(owner, `/api/spaces/${sp.id}/members/${mid}`, "DELETE")).status, 200);
  assert.equal(row().revoked, 1, "the member's public link stopped with their access");
  const ob = store.createBoard(ownerId, { opportunity_name: "owner link board", space_id: sp.id });
  const l2 = (await call(owner, `/api/boards/${ob.id}/shares`, "POST", { mode: "live" })).json;
  assert.equal(Number((store.prepare("SELECT revoked FROM share_links WHERE id = ?").get(l2.id) as { revoked: number }).revoked), 0);
  assert.equal((await call(owner, `/api/spaces/${sp.id}/archive`, "POST")).status, 200);
  assert.equal(Number((store.prepare("SELECT revoked FROM share_links WHERE id = ?").get(l2.id) as { revoked: number }).revoked), 1, "archiving revokes every public link of the space");
});

test("8d. a missing id and a foreign one read the same on links, sessions, proposals and suggestions", async () => {
  const sh = (await call(owner, `/api/boards/${W.B.board}/shares`, "POST", { mode: "live" })).json;
  const same = async (method: string, foreign: string, missing: string, body: Json = {}) => {
    const f = await call(a1, foreign, method, body);
    const m = await call(a1, missing, method, body);
    assert.equal(f.status, 404, foreign);
    assert.deepEqual([f.status, f.json], [m.status, m.json], `${method} ${foreign}`);
    assert.equal(f.json.error, "Not found");
  };
  await same("POST", `/api/shares/${sh.id}/revoke`, `/api/shares/${randomUUID()}/revoke`);
  for (const leaf of ["consent", "segments", "audio", "extract", "end"]) await same("POST", `/api/sessions/${W.B.session}/${leaf}`, `/api/sessions/${randomUUID()}/${leaf}`);
  await same("POST", `/api/proposals/${randomUUID()}/accept`, `/api/proposals/${randomUUID()}/accept`);
  await same("POST", `/api/suggestions/${randomUUID()}`, `/api/suggestions/${randomUUID()}`, { status: "asked" });
});

test("8e. the live panel lists snapshots as the caller, not as the row's owner", async () => {
  const sp = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Panel S", brand: "harbor" });
  const ex = await mkUser("panel-ex@example.com", "associate", sp);
  const exId = id("panel-ex@example.com");
  const deal = t.addDeal("harbor", "Panel deal");
  store.spaces.placeDeal("harbor", deal, sp.id, ownerId);
  const b = board(exId, "panel board", "harbor", deal);
  const lv = mkLive(exId, "harbor", deal, b);
  assert.equal((await call(ex, `/api/live/${lv}/present/panel`)).status, 200);
  await call(owner, `/api/spaces/${sp.id}/members/${exId}`, "DELETE");
  const panel = await call(owner, `/api/live/${lv}/present/panel`);
  assert.equal(panel.status, 200, "the owner reads a meeting whose owner is no longer a member");
  assert.equal((await call(ex, `/api/live/${lv}/present/panel`)).status, 404);
});

test("8f. a deal does not move while an upload, import or build runs for it", async () => {
  const deal = t.addDeal("harbor", "Busy deal");
  store.spaces.placeDeal("harbor", deal, spaceA.id, ownerId);
  const b = board(ownerId, "busy board", "harbor", deal);
  const s = store.createSession(ownerId, b, "upload");
  store.database.prepare("UPDATE sessions SET transcribe_status = 'processing' WHERE id = ?").run(s.id);
  const refused = await call(owner, `/api/crm/harbor/deals/${deal}/space`, "POST", { space_id: spaceB.id });
  assert.equal(refused.status, 409, refused.text);
  assert.equal(store.spaces.dealSpaceId("harbor", deal), spaceA.id, "nothing moved");
  assert.equal(store.prepare("SELECT space_id FROM boards WHERE id = ?").get(b)!.space_id, spaceA.id);
  store.database.prepare("UPDATE sessions SET transcribe_status = 'done' WHERE id = ?").run(s.id);
  assert.equal((await call(owner, `/api/crm/harbor/deals/${deal}/space`, "POST", { space_id: spaceB.id })).status, 200);
});


// ---- no test-only seat switch in production code ----
test("9. nothing under src/ reads a test-only seat switch or treats a missing seat as legacy", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  const bad = /KRITT_TEST_|TEST_LEGACY|legacySeatsDefault|noSeatIsLegacy|NO_SEAT_IS_LEGACY/i;
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(ts|js|mjs|cjs)$/.test(e.name) && bad.test(readFileSync(full, "utf8"))) hits.push(path.relative(root, full));
    }
  };
  walk(root);
  assert.deepEqual(hits, [], "a switch that makes every no-seat account legacy is a wall bypass waiting to be set");
  await t.signUp("held-check@example.com");
  assert.equal(store.spaces.scoped(id("held-check@example.com")), true, "and a no-seat account is held under this fixture");
});

// ---- the per-deal guard, both orders ----
test("10. a move and a job never overlap: whichever starts second gets the 409, in both orders", async () => {
  const deal = t.addDeal("harbor", "Guard deal");
  store.spaces.placeDeal("harbor", deal, spaceA.id, ownerId);
  const b = board(ownerId, "guard board", "harbor", deal);
  const s = store.createSession(ownerId, b, "upload");
  store.setConsent(ownerId, s.id, { checkbox: true });
  const move = () => call(owner, `/api/crm/harbor/deals/${deal}/space`, "POST", { space_id: spaceB.id });
  const rebuild = () => call(owner, `/api/deal-cases/harbor/${deal}/rebuild`, "POST");
  const audio = () => call(owner, `/api/sessions/${s.id}/audio?filename=a.wav`, "POST", undefined, { headers: { "content-type": "application/octet-stream" }, bytes: Buffer.from("not really audio") });

  // Order 1: a job is already in flight, then the move starts: the move is refused and writes nothing.
  const job = store.spaces.beginJob("harbor", deal);
  assert.equal((await move()).status, 409);
  assert.equal(store.spaces.dealSpaceId("harbor", deal), spaceA.id);
  assert.equal(store.prepare("SELECT space_id FROM boards WHERE id = ?").get(b)!.space_id, spaceA.id);
  job();
  job(); // giving it back twice is harmless

  // Order 2: the move is in flight, then a build or an upload starts: both are refused, and the upload is not claimed.
  const moving = store.spaces.beginMove("harbor", deal);
  assert.equal((await rebuild()).status, 409);
  assert.equal((await audio()).status, 409);
  assert.notEqual((store.prepare("SELECT transcribe_status FROM sessions WHERE id = ?").get(s.id) as { transcribe_status: string | null }).transcribe_status, "processing");
  assert.throws(() => store.spaces.beginMove("harbor", deal), /409|build or an upload/i, "two moves do not overlap either");
  moving();

  // With nothing in flight both go through, and the guard is free again afterwards.
  assert.equal((await rebuild()).status, 202);
  const second = await move();
  assert.ok(second.status === 409 || second.status === 200, "a move right after a build starts is refused while it runs, allowed after");
  for (let i = 0; i < 100 && (await move()).status === 409; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(store.spaces.dealSpaceId("harbor", deal), spaceB.id);
});


// ---- the case tree surfaces (merged from main) obey the wall ----
test("11. the tree edit and the ingestion re-run: a writer in the space may, a viewer and another space may not, and a move blocks a re-run", async () => {
  const treeUrl = (deal: string) => `/api/deal-cases/harbor/${deal}/tree`;
  const rerunUrl = (deal: string) => `/api/deal-cases/harbor/${deal}/rerun-ingestion`;
  // A viewer of space A: neither, and the case view says so.
  assert.equal((await call(vw, treeUrl(DEAL.A), "POST", { op: "add" })).status, 404);
  assert.equal((await call(vw, rerunUrl(DEAL.A), "POST", {})).status, 404);
  const seen = (await call(vw, `/api/deal-cases/harbor/${DEAL.A}`)).json;
  assert.deepEqual([seen.can_rebuild, seen.can_rerun], [false, false]);
  // Another space of the same workspace, and the other workspace: not found.
  assert.equal((await call(a2, treeUrl(DEAL.A), "POST", { op: "add" })).status, 404);
  assert.equal((await call(a2, rerunUrl(DEAL.A), "POST", {})).status, 404);
  assert.equal((await call(a1, `/api/deal-cases/summit/${DEAL.G}/tree`, "POST", { op: "add" })).status, 404);
  assert.equal((await call(a1, `/api/deal-cases/summit/${DEAL.G}/rerun-ingestion`, "POST", {})).status, 404);
  // A writer in the space: past the gate and the ownership check (the deal case is the owner's), so the answer is about the request itself.
  const edit = await call(a1, treeUrl(DEAL.A), "POST", { op: "nonsense" });
  assert.ok(edit.status === 400, `a writer reaches the tree: ${edit.status} ${edit.text}`);
  const mine = (await call(a1, `/api/deal-cases/harbor/${DEAL.A}`)).json;
  assert.deepEqual([mine.can_rebuild, mine.can_rerun], [true, true], "re-run is decided like Rebuild: a writer in the deal's space");
  // The per-deal guard: a move in flight refuses the re-run, a re-run in flight refuses the move.
  const moving = store.spaces.beginMove("harbor", DEAL.A);
  assert.equal((await call(a1, rerunUrl(DEAL.A), "POST", {})).status, 409);
  moving();
  const job = store.spaces.beginJob("harbor", DEAL.A);
  assert.equal((await call(owner, `/api/crm/harbor/deals/${DEAL.A}/space`, "POST", { space_id: spaceA.id })).status, 409);
  job();
  // A bot bound to space A: the re-run tool stays inside it.
  const bound = await lane("Rerun Bot", { ...LANE, workspaces: ["harbor"], space_id: spaceA.id });
  const rerunTool = (deal: string) => tool(bound.bot.token, "rerun_ingestion", { deal_id: deal, workspace: "harbor" });
  assert.equal((await rerunTool(DEAL.B)).isError, true, "a deal of another space");
  assert.equal((await rerunTool(DEAL.DEF)).isError, true, "a deal of the default space");
});


// =====================================================================================================================================
// Second security review.
// =====================================================================================================================================
// ---- A. a company shared by two spaces ----
const BEA = randomUUID();
const DEAL_B_SHARED = randomUUID();
const noteA = randomUUID(), noteB = randomUUID(), noteCo = randomUUID();
{
  const now = new Date().toISOString();
  t.harbor.data.people.push({ id: BEA, name: { firstName: "Bea", lastName: "Secretcontact" }, companyId: SHARED_CO, emails: { primaryEmail: "bea@sharedco.test" }, jobTitle: "CEO" });
  t.harbor.data.opportunities.push({ id: DEAL_B_SHARED, name: "SharedB-SECRET deal", stage: "PROPOSAL", amount: { amountMicros: 9_000_000_000, currencyCode: "USD" }, closeDate: null, companyId: SHARED_CO, pointOfContactId: BEA, ownerId: null, createdAt: now });
  store.spaces.placeDeal("harbor", DEAL_B_SHARED, spaceB.id, ownerId);
  t.harbor.data.notes.push(
    { id: noteA, title: "A-note visible", createdAt: now, bodyV2: { markdown: "A space talked about the pilot" } },
    { id: noteB, title: "B-SECRET note", createdAt: now, bodyV2: { markdown: "B space price floor is 4 million" } },
    { id: noteCo, title: "Company-alone note", createdAt: now, bodyV2: { markdown: "A note on the company only" } },
  );
  t.harbor.data.noteTargets.push({ id: randomUUID(), noteId: noteA, targetOpportunityId: DEAL.A }, { id: randomUUID(), noteId: noteB, targetOpportunityId: DEAL_B_SHARED }, { id: randomUUID(), noteId: noteCo, targetCompanyId: SHARED_CO });
}
test("12. a company shared by two spaces: prep, rebuild and practice read only what the caller's space owns", async () => {
  const a1id = id("assoc-one@example.com");
  const sharedMarks = ["SharedB-SECRET", "B-SECRET", "Bea", "Secretcontact", "bea@sharedco", "Company-alone", "price floor", "4 million"];
  // Prep: the earlier-meetings text that feeds POST /api/boards/:id/prep.
  const b = store.createBoard(a1id, { opportunity_name: "shared prep", space_id: spaceA.id });
  store.setCrmLink(b.id, { workspace: "harbor", company_id: SHARED_CO, opportunity_id: DEAL.A });
  const held = (await t.app.crm.contextText(a1id, b.id)) ?? "";
  assert.ok(held.includes("A-note visible") && held.includes("Alpha-Marker"), "their own deal and its note");
  without("prep context of a held caller", held, sharedMarks);
  const ob = store.createBoard(ownerId, { opportunity_name: "owner prep", space_id: spaceA.id });
  store.setCrmLink(ob.id, { workspace: "harbor", company_id: SHARED_CO, opportunity_id: DEAL.A });
  const all = (await t.app.crm.contextText(ownerId, ob.id)) ?? "";
  for (const m of ["SharedB-SECRET", "Company-alone note"]) assert.ok(all.includes(m), `the owner still reads ${m}`);
  // Rebuild: the evidence the business case is built from.
  const { gatherEvidence } = await import("../src/business-case.ts");
  store.database.prepare("UPDATE deal_cases SET company_id = ? WHERE workspace = 'harbor' AND opportunity_id = ?").run(SHARED_CO, DEAL.A);
  const dc = store.dealCases.byDeal("harbor", DEAL.A)!;
  const deps = { store, ai: {} as never, clientFor: (uid: string, ws: string) => t.app.crm.clientFor(uid, null, ws as never), caller: async () => ({ raw: {}, by: "x" }) } as never;
  const mine = await gatherEvidence(deps, a1id, dc);
  without("rebuild input of a held caller", JSON.stringify(mine.input), sharedMarks);
  assert.ok(JSON.stringify(mine.input).includes("A-note visible"));
  const theirs = await gatherEvidence(deps, ownerId, dc);
  assert.ok(JSON.stringify(theirs.input).includes("Company-alone"), "the owner's rebuild still reads the company-alone note");
  // Practice persona and the prep case: the people at the company.
  const { readableCompany, readablePeople } = await import("../src/space-company.ts");
  const client = t.app.crm.clientFor(a1id, null, "harbor" as never)!;
  const people = await client.listPeople(SHARED_CO);
  const scope = await readableCompany(store, client, a1id, "harbor", SHARED_CO);
  assert.deepEqual(readablePeople(people, scope).map((p) => p.name), ["Sue Otherperson"], "only the contact of a readable deal");
  assert.equal(readablePeople(people, await readableCompany(store, client, ownerId, "harbor", SHARED_CO)).length, people.length, "not held: everyone");
  const c = (await call(a1, "/api/cases", "POST", { workspace: "harbor", opportunity_id: DEAL.A })).json.case;
  assert.equal((await call(a1, `/api/cases/${c.id}/notes`, "POST", { text: "Notes for the shared company." })).status, 201);
  seenBuilds.length = 0;
  assert.equal((await call(a1, `/api/cases/${c.id}/build`, "POST", {})).status, 200);
  const built = JSON.stringify(seenBuilds);
  assert.ok(built.includes("Sue Otherperson"), "the contact of their own deal reaches the prep build");
  without("the prep case build of a held caller", built, sharedMarks);
});

test("12b. the company scope is cached for a short time, so a caller cannot spend the Twenty budget", async () => {
  const { readableCompany, COMPANY_SCOPE_CACHE_MS } = await import("../src/space-company.ts");
  const a1id = id("assoc-one@example.com");
  let reads = 0;
  const client = t.app.crm.clientFor(a1id, null, "harbor" as never)!;
  const counting = { ...client, listDeals: async () => { reads++; return client.listDeals(); } } as typeof client;
  const t0 = Date.now() + 10 * COMPANY_SCOPE_CACHE_MS;
  for (let i = 0; i < 20; i++) await readableCompany(store, counting, a1id, "harbor", SHARED_CO, t0);
  assert.equal(reads, 1, "twenty calls, one Twenty read");
  await readableCompany(store, counting, a1id, "harbor", SHARED_CO, t0 + COMPANY_SCOPE_CACHE_MS + 1);
  assert.equal(reads, 2, "and it expires");
});

// ---- B. the owner address ----
test("13. an owner address cannot be claimed through the registration form, in either mode; a link clears a non-bootstrap owner row", async () => {
  for (const mode of ["open", "request"] as const) {
    const tt = await setup({ legacy: false, env: { KRITT_REGISTRATION: mode } });
    try {
      for (const email of ["owner@example.com", "OWNER@Example.com", " owner@example.com "]) {
        const r = await fetch(`${tt.base}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, name: "x", password: "long-password" }) });
        assert.equal(r.status, 409, `${mode}: ${email}`);
      }
      assert.equal(tt.store.userByEmail("owner@example.com"), null, "nothing was created");
      // A row for the owner address made any other way: its password, sessions and tokens go when OIDC links it.
      const made = tt.store.createUser("owner@example.com", "Made", "long-password-1");
      const login = tt.store.login("owner@example.com", "long-password-1")!;
      assert.ok(login);
      tt.store.upsertOidcUser({ sub: "owner-sub", email: "owner@example.com", name: "Owner", isOwner: true });
      assert.equal(tt.store.login("owner@example.com", "long-password-1"), null, "the password is gone");
      assert.equal(tt.store.userBySession(login.sessionId), null, "and the session");
      assert.equal(made.id, tt.store.userByEmail("owner@example.com")!.id);
      // The row the server's own bootstrap makes keeps its break-glass password through the link.
      const tb = await setup({ legacy: false, env: { KRITT_OWNER_EMAIL: "boot@example.com", KRITT_OWNER_PASSWORD: "boot-password-1", KRITT_OWNER_EMAILS: "boot@example.com" } });
      try {
        tb.store.upsertOidcUser({ sub: "boot-sub", email: "boot@example.com", name: "Boot", isOwner: true });
        assert.ok(tb.store.login("boot@example.com", "boot-password-1"), "the bootstrap owner keeps the break-glass password");
      } finally {
        await tb.close();
      }
    } finally {
      await tt.close();
    }
  }
});

// ---- C. the minor ones ----
test("15. the legacy step runs in one transaction and a second start does nothing and does not fail", async () => {
  const { openStore } = await import("../src/store.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const file = path.join(mkdtempSync(path.join(tmpdir(), "kritt-lg-")), "l.sqlite");
  const a = openStore(file);
  a.database.prepare("DELETE FROM space_meta WHERE key = 'legacy_seats'").run();
  const u = a.createUser("early@example.com", "E", "long-password-1", "active");
  const b = openStore(file); // a second server starting while the first is open: the first to take the lock runs it, the other does nothing
  assert.equal((a.database.prepare("SELECT seat FROM users WHERE id = ?").get(u.id) as { seat: string | null }).seat, "legacy");
  assert.equal(b.spaces.markLegacyOnce(), 0);
  assert.equal(a.spaces.markLegacyOnce(), 0);
  assert.equal(Number((a.database.prepare("SELECT COUNT(*) AS n FROM space_meta WHERE key = 'legacy_seats'").get() as { n: number }).n), 1);
  a.close();
  b.close();
});

test("16. a hung job cannot block a move for ever: the guard and a stuck transcription both time out after 30 minutes", async () => {
  const { SpaceStore } = await import("../src/spaces-store.ts");
  assert.equal(SpaceStore.GUARD_TIMEOUT_MS, 30 * 60_000);
  const deal = t.addDeal("harbor", "Hung deal");
  store.spaces.placeDeal("harbor", deal, spaceA.id, ownerId);
  let clock = Date.now();
  store.spaces.guardClock = () => clock;
  try {
    store.spaces.beginJob("harbor", deal); // never released: a hung job
    assert.equal((await call(owner, `/api/crm/harbor/deals/${deal}/space`, "POST", { space_id: spaceB.id })).status, 409);
    clock += SpaceStore.GUARD_TIMEOUT_MS + 1000;
    assert.equal((await call(owner, `/api/crm/harbor/deals/${deal}/space`, "POST", { space_id: spaceB.id })).status, 200, "after the timeout the move goes through");
  } finally {
    store.spaces.guardClock = Date.now;
  }
  // A transcription stuck in 'processing'.
  const deal2 = t.addDeal("harbor", "Hung upload deal");
  store.spaces.placeDeal("harbor", deal2, spaceA.id, ownerId);
  const b = board(ownerId, "hung board", "harbor", deal2);
  const s = store.createSession(ownerId, b, "upload");
  store.database.prepare("UPDATE sessions SET transcribe_status = 'processing', transcribe_at = ? WHERE id = ?").run(Date.now(), s.id);
  assert.equal((await call(owner, `/api/crm/harbor/deals/${deal2}/space`, "POST", { space_id: spaceB.id })).status, 409);
  store.database.prepare("UPDATE sessions SET transcribe_at = ? WHERE id = ?").run(Date.now() - SpaceStore.GUARD_TIMEOUT_MS - 1000, s.id);
  assert.equal((await call(owner, `/api/crm/harbor/deals/${deal2}/space`, "POST", { space_id: spaceB.id })).status, 200);
});

test("17. an invite whose first sign-in would seat a person who already owns rows outside the space stays pending, and the owner sees the rows", async () => {
  const email = "owns-rows@example.com";
  await mkUser(email, null);
  store.database.prepare("UPDATE users SET seat = 'legacy' WHERE email = ?").run(email);
  const uid = id(email);
  store.createBoard(uid, { opportunity_name: "owns rows board" });
  store.spaces.invite(spaceA.id, email, "associate", ownerId);
  assert.equal(store.spaces.consumeInvites(uid, email), 0, "not seated silently");
  assert.equal(store.spaces.roleOf(uid, spaceA.id), null);
  assert.equal(store.spaces.scoped(uid), false, "still as they were");
  const shown = (await call(owner, `/api/spaces/${spaceA.id}/members`)).json.invites.find((i: Json) => i.email === email);
  assert.ok(shown.rows_outside.boards >= 1, "the owner sees what seating would close");
  const ok = await call(owner, `/api/spaces/${spaceA.id}/members`, "POST", { email, role: "associate", confirm: true });
  assert.equal(ok.status, 200);
  assert.equal(store.spaces.roleOf(uid, spaceA.id), "associate");
  assert.equal(store.spaces.hasInvite(email), false, "the invite is used up once confirmed");
});

test("18. a follow-up build that cannot start because its deal is moving is logged, not thrown out of the process", async () => {
  // startRebuild runs inside setImmediate when a build was waiting. beginJob can throw 409 there; the guard must not become an uncaught exception.
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "case-routes.ts"), "utf8");
  assert.match(src, /setImmediate\(\(\) => \{\s*try \{[\s\S]*?startRebuild\(next, dc, "auto"\)[\s\S]*?\} catch/);
  const deal = t.addDeal("harbor", "Follow-up deal");
  store.spaces.placeDeal("harbor", deal, spaceA.id, ownerId);
  const errors: unknown[] = [];
  const onErr = (e: unknown) => errors.push(e);
  process.on("uncaughtException", onErr);
  try {
    const moving = store.spaces.beginMove("harbor", deal);
    assert.throws(() => store.spaces.beginJob("harbor", deal), /being moved/);
    moving();
    await new Promise((r) => setTimeout(r, 50));
  } finally {
    process.off("uncaughtException", onErr);
  }
  assert.deepEqual(errors, []);
});

test("19. .dockerignore keeps tests and most docs out of the image but not docs/bot-skill.md, which the server reads", async () => {
  const { readFileSync } = await import("node:fs");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const ignore = readFileSync(path.join(root, ".dockerignore"), "utf8").split(/\r?\n/).map((l) => l.trim());
  assert.ok(ignore.includes("tests") && ignore.includes("docs/*") && ignore.includes("!docs/bot-skill.md"));
  assert.match(readFileSync(path.join(root, "src", "skill.ts"), "utf8"), /"docs", "bot-skill\.md"/, "the one runtime read of docs/");
});


// ---- fourth review: the four residuals ----
test("20. leaving a space clears the company scope at once: the next prep context holds nothing from it", async () => {
  await mkUser("two-spaces@example.com", "associate", spaceA);
  await join(spaceB, "two-spaces@example.com", "associate");
  const rid = id("two-spaces@example.com");
  const b = store.createBoard(rid, { opportunity_name: "two spaces prep", space_id: spaceA.id });
  store.setCrmLink(b.id, { workspace: "harbor", company_id: SHARED_CO, opportunity_id: DEAL.A });
  const before = (await t.app.crm.contextText(rid, b.id)) ?? "";
  assert.ok(before.includes("SharedB-SECRET deal") && before.includes("B-SECRET note"), "a member of both reads both");
  assert.equal((await call(owner, `/api/spaces/${spaceB.id}/members/${rid}`, "DELETE")).status, 200);
  const after = (await t.app.crm.contextText(rid, b.id)) ?? "";
  assert.ok(after.includes("A-note visible"));
  without("prep context after leaving space B", after, ["SharedB-SECRET", "B-SECRET", "price floor"]);
  // The same holds for a role change, a deal move and an archive: each clears the cache.
  const { readableCompany } = await import("../src/space-company.ts");
  const client = t.app.crm.clientFor(rid, null, "harbor" as never)!;
  const seen = async () => [...((await readableCompany(store, client, rid, "harbor", SHARED_CO))?.dealIds ?? [])];
  assert.ok(!(await seen()).includes(DEAL_B_SHARED));
  store.spaces.addMember(spaceB.id, rid, "viewer", ownerId);
  assert.ok((await seen()).includes(DEAL_B_SHARED), "added again: visible at once");
  assert.equal((await call(owner, `/api/spaces/${spaceB.id}/archive`, "POST")).status, 200);
  assert.ok(!(await seen()).includes(DEAL_B_SHARED), "archived: gone at once");
  assert.equal((await call(owner, `/api/spaces/${spaceB.id}/unarchive`, "POST")).status, 200);
  assert.ok((await seen()).includes(DEAL_B_SHARED), "unarchived: back at once");
  assert.equal((await call(owner, `/api/crm/harbor/deals/${DEAL_B_SHARED}/space`, "POST", { space_id: spaceA.id })).status, 200);
  assert.ok((await seen()).includes(DEAL_B_SHARED), "moved to A: still readable, recomputed");
  await call(owner, `/api/crm/harbor/deals/${DEAL_B_SHARED}/space`, "POST", { space_id: spaceB.id });
  await call(owner, `/api/spaces/${spaceB.id}/members/${rid}`, "DELETE");
  assert.ok(!(await seen()).includes(DEAL_B_SHARED));
});

test("21. the meeting-type hint counts won deals of readable spaces only", async () => {
  const mkWon = (name: string, space: Json) => {
    const wid = randomUUID();
    t.harbor.data.opportunities.push({ id: wid, name, stage: "WON", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: SHARED_CO, pointOfContactId: null, ownerId: null, createdAt: new Date().toISOString() });
    store.spaces.placeDeal("harbor", wid, space.id, ownerId);
  };
  mkWon("WonA deal", spaceA);
  mkWon("WonB deal", spaceB);
  store.database.prepare("UPDATE deal_cases SET company_id = ? WHERE workspace = 'harbor' AND opportunity_id = ?").run(SHARED_CO, DEAL.A);
  const won = async (cookie: string) => JSON.stringify((await call(cookie, `/api/deal-cases/harbor/${DEAL.A}/live/options`)).json).match(/"won_deals":(\d+)/)?.[1];
  assert.equal(await won(owner), "2", "the owner counts both");
  assert.equal(await won(a1), "1", "an associate of A counts A's only");
});

test("22. sending to the CRM never matches a person outside the readable deals: a new person is made, never created:false with a foreign id", async () => {
  const client = t.app.crm.clientFor(ownerId, null, "harbor" as never)!;
  const foreign = { name: "Bea Secretcontact", email: "bea@sharedco.test", companyId: SHARED_CO };
  const held = await client.ensurePerson({ ...foreign, only: new Set([SUE]) });
  assert.equal(held.created, true);
  assert.notEqual(held.id, BEA);
  const byName = await client.ensurePerson({ name: "Bea Secretcontact", companyId: SHARED_CO, only: new Set([SUE]) });
  assert.notEqual(byName.id, BEA);
  const open = await client.ensurePerson({ ...foreign });
  assert.deepEqual([open.created, open.id], [false, BEA], "not held: matched as before");
  const allowed = await client.ensurePerson({ ...foreign, only: new Set([BEA]) });
  assert.deepEqual([allowed.created, allowed.id], [false, BEA], "a contact of a readable deal is matched");
});

test("23. the guard timeout counts silence, not age: a 40 minute job with heartbeats keeps the move refused, a hung one does not", async () => {
  const { SpaceStore } = await import("../src/spaces-store.ts");
  const { heartbeat, withHeartbeat } = await import("../src/heartbeat.ts");
  const dealLive = t.addDeal("harbor", "Long job deal");
  const dealHung = t.addDeal("harbor", "Silent job deal");
  for (const d of [dealLive, dealHung]) store.spaces.placeDeal("harbor", d, spaceA.id, ownerId);
  let clock = Date.now();
  store.spaces.guardClock = () => clock;
  const move = (d: string) => call(owner, `/api/crm/harbor/deals/${d}/space`, "POST", { space_id: spaceB.id });
  try {
    const long = store.spaces.beginJob("harbor", dealLive);
    store.spaces.beginJob("harbor", dealHung); // starts and then says nothing
    const beat = () => withHeartbeat(() => store.spaces.beat("harbor", dealLive), () => heartbeat()); // what the loops do
    clock += 29 * 60_000;
    beat();
    assert.equal((await move(dealHung)).status, 409, "29 minutes of silence: still held");
    clock += 3 * 60_000;
    beat();
    assert.equal((await move(dealHung)).status, 200, "32 minutes with no sign of life: allowed");
    clock += 8 * 60_000;
    beat();
    assert.equal((await move(dealLive)).status, 409, "40 minutes in and still working: the move is refused");
    long();
    assert.equal((await move(dealLive)).status, 200, "and the live one moves once it has finished");
  } finally {
    store.spaces.guardClock = Date.now;
  }
  // The transcription clock restarts on a beat as well.
  const d3 = t.addDeal("harbor", "Beating upload deal");
  store.spaces.placeDeal("harbor", d3, spaceA.id, ownerId);
  const b3 = board(ownerId, "beating board", "harbor", d3);
  const s3 = store.createSession(ownerId, b3, "upload");
  store.database.prepare("UPDATE sessions SET transcribe_status = 'processing', transcribe_at = ? WHERE id = ?").run(Date.now() - SpaceStore.GUARD_TIMEOUT_MS - 1000, s3.id);
  store.touchTranscription(s3.id);
  assert.equal((await move(d3)).status, 409, "a beat from the transcription keeps the stuck-upload clock from running out");
});


// ---- the live socket and its resume obey the wall (merged from main) ----
test("24. the live socket resumes only for a person who may still write the session's space: removed member, another space and a viewer are refused", async () => {
  const WebSocket = (await import("ws")).default;
  const wsBase = t.base.replace("http", "ws");
  /** Opens the live socket and says how it ended: the close code, or null when it stayed open for the wait. */
  const open = (cookie: string, sessionId: string, waitMs = 400) =>
    new Promise<{ code: number | null; sock: InstanceType<typeof WebSocket> }>((resolve) => {
      const sock = new WebSocket(`${wsBase}/api/live?session=${sessionId}`, { headers: { cookie } });
      let done = false;
      const end = (code: number | null) => { if (!done) { done = true; resolve({ code, sock }); } };
      sock.on("close", (code) => end(code));
      sock.on("error", () => end(-1));
      setTimeout(() => end(null), waitMs);
    });
  const mk = async (email: string, space: Json, role: string) => {
    const cookie = await mkUser(email, role, space);
    const uid = id(email);
    const deal = t.addDeal("harbor", `ws deal ${email}`);
    store.spaces.placeDeal("harbor", deal, space.id, ownerId);
    const b = board(uid, `ws board ${email}`, "harbor", deal);
    const s = store.createSession(uid, b, "live");
    store.setConsent(uid, s.id, { checkbox: true });
    mkLive(uid, "harbor", deal, b);
    return { cookie, uid, sid: s.id, deal };
  };
  const m = await mk("ws-member@example.com", spaceA, "associate");
  // The member opens it: allowed, and a second open (a resume) is too.
  const first = await open(m.cookie, m.sid);
  assert.equal(first.code, null, "a member who may write opens the socket");
  first.sock.close();
  await new Promise((r) => setTimeout(r, 100));
  const again = await open(m.cookie, m.sid);
  assert.equal(again.code, null, "and resumes it");
  again.sock.close();
  // Another space: refused. A viewer of the same space: refused.
  const other = await open(a2, m.sid);
  assert.equal(other.code, 4404, "another space");
  const viewer = await open(vw, m.sid);
  assert.equal(viewer.code, 4404, "a viewer may read the session, not write to it");
  // Removed mid-meeting: the next resume is refused...
  assert.equal((await call(owner, `/api/spaces/${spaceA.id}/members/${m.uid}`, "DELETE")).status, 200);
  const removed = await open(m.cookie, m.sid);
  assert.equal(removed.code, 4404, "a removed member cannot resume");
  // ...and a socket that was already open loses it within the re-check window.
  const m2 = await mk("ws-member-two@example.com", spaceA, "associate");
  const live = await open(m2.cookie, m2.sid);
  assert.equal(live.code, null);
  const closed = new Promise<number>((resolve) => live.sock.on("close", (c) => resolve(c)));
  await call(owner, `/api/spaces/${spaceA.id}/members/${m2.uid}`, "DELETE");
  await new Promise((r) => setTimeout(r, 5200));
  live.sock.send(JSON.stringify({ type: "ping" }));
  assert.equal(await closed, 4403, "an open socket is closed once the person is no longer allowed");
  // A bot bound to a space still opens no live socket.
  const bound = await lane("Socket Bot", { ...LANE, workspaces: ["harbor"], space_id: spaceA.id });
  const botSock = await new Promise<number>((resolve) => {
    const sock = new WebSocket(`${wsBase}/api/live?session=${m.sid}&token=${bound.bot.token}`);
    sock.on("close", (c) => resolve(c));
    sock.on("error", () => resolve(-1));
  });
  assert.ok(botSock === 4403 || botSock === 4404);
});

test("25. gaps follow their session: not reachable from another space, gone with the board", async () => {
  const email = "gap-member@example.com";
  const cookie = await mkUser(email, "associate", spaceA);
  const uid = id(email);
  const deal = t.addDeal("harbor", "gap deal");
  store.spaces.placeDeal("harbor", deal, spaceA.id, ownerId);
  const b = board(uid, "gap board", "harbor", deal);
  const s = store.createSession(uid, b, "live");
  const lv = mkLive(uid, "harbor", deal, b);
  store.gaps.add(s.id, { start_ms: 1000, end_ms: 5000, reason: "hidden" });
  const read = (c: string) => call(c, `/api/live/${lv}`);
  assert.ok(JSON.stringify((await read(cookie)).json).includes('"reason":"hidden"'), "the member reads the gap with the meeting");
  assert.equal((await read(a2)).status, 404, "another space reads neither the meeting nor its gaps");
  assert.equal((await read(owner)).status, 200);
  assert.deepEqual((store.exportUser(uid) as Json).boards.flatMap((x: Json) => x.gaps ?? []).map((g: Json) => g.session_id), [s.id], "the export holds the person's own");
  assert.equal((store.exportUser(ownerId) as Json).boards.flatMap((x: Json) => x.gaps ?? []).some((g: Json) => g.session_id === s.id), false, "and not another person's");
  assert.equal((await call(cookie, "/api/me", "DELETE", { confirm: email })).status, 200);
  assert.equal(Number((store.prepare("SELECT COUNT(*) AS n FROM session_gaps WHERE session_id = ?").get(s.id) as { n: number }).n), 0, "deleted with the board");
});

test("26. ending a dropped meeting takes the per-deal guard: a move waits, and the end is not skipped", async () => {
  const email = "end-member@example.com";
  await mkUser(email, "associate", spaceA);
  const uid = id(email);
  const deal = t.addDeal("harbor", "end deal");
  store.spaces.placeDeal("harbor", deal, spaceA.id, ownerId);
  const b = board(uid, "end board", "harbor", deal);
  store.createSession(uid, b, "live");
  const lv = mkLive(uid, "harbor", deal, b);
  const moving = store.spaces.beginMove("harbor", deal);
  assert.equal((await call(owner, `/api/live/${lv}/end`, "POST", {})).status, 409, "ending while the deal is moving is refused, not half done");
  moving();
  const ended = await call(owner, `/api/live/${lv}/end`, "POST", {});
  assert.equal(ended.status, 200, ended.text);
  // While the whole-meeting pass still runs, the guard is held.
  assert.ok(store.live.get(ownerId, lv).status === "ended");
});

// ================================================================================================================================
// Partners: a seat on a whole workspace. The partner works in every space of it, present and future, and is held like any other person
// everywhere else. Synthetic data only.
// ================================================================================================================================
const HARBOR_MARKERS = ["Alpha-Marker", "Bravo-Marker", "Default-Marker", "A-board-Marker", "B-board-Marker", "DEF-board-Marker", "A-case-Marker", "B-case-Marker", "DEF-case-Marker"];
const SUMMIT_MARKERS = ["Gamma-Marker", "GammaDefault-Marker", "G-board-Marker", "GDEF-board-Marker", "G-case-Marker", "GDEF-case-Marker"];
const grant = async (ws: string, email: string, extra: Json = {}) => call(owner, `/api/workspaces/${ws}/partners`, "POST", { email, ...extra });
// Created inside the first partner test, not at load: an earlier test re-runs the legacy step, which would mark an account made at load as legacy.
let pa = "", pg = "", paId = "";
const partnerCounts = () => JSON.stringify([store.spaces.partners("harbor").length, store.spaces.partners("summit").length, Number((store.prepare("SELECT COUNT(*) AS n FROM space_members").get() as { n: number }).n)]);
const memberRows = () => Number((store.prepare("SELECT COUNT(*) AS n FROM space_members").get() as { n: number }).n);

test("P1. granting is owner-only and browser-session-only; it seats the person, refuses owners, invites without an OIDC sign-in, and warns about rows elsewhere", async () => {
  pa = await t.signUp("partner-harbor@example.com");
  pg = await t.signUp("partner-summit@example.com");
  for (const e of ["partner-harbor@example.com", "partner-summit@example.com"]) verify(e);
  paId = id("partner-harbor@example.com");
  // Nobody but the owner's own session grants, reads or removes a seat.
  for (const cookie of [a1, vw, plain, gx]) {
    for (const [method, path, body] of [["POST", "/api/workspaces/harbor/partners", { email: "partner-harbor@example.com" }], ["GET", "/api/workspaces/harbor/partners", undefined], ["DELETE", `/api/workspaces/harbor/partners/${paId}`, undefined], ["DELETE", "/api/workspaces/harbor/partner-invites/x%40example.com", undefined]] as const) {
      const r = await call(cookie, path, method, body);
      assert.ok(r.status === 403 || r.status === 404, `${method} ${path} -> ${r.status}`);
    }
  }
  const token = store.createToken(ownerId, "owner token").token;
  assert.equal((await call(token, "/api/workspaces/harbor/partners", "POST", { email: "partner-harbor@example.com" })).status, 403, "a token of the owner cannot grant");
  assert.equal(store.spaces.partners("harbor").length, 0);
  // An owner address is refused, with an account or without one.
  assert.equal((await grant("harbor", "owner@example.com")).status, 409);
  assert.equal((await grant("harbor", "Owner@Example.com")).status, 409);
  assert.equal((await grant("nowhere", "partner-harbor@example.com")).status, 404);
  assert.equal((await grant("harbor", "not-an-email")).status, 400);
  // An account with no OIDC sign-in (a password registration) gets an invite, never a seat.
  await t.signUp("partner-password@example.com");
  const inv = await grant("harbor", "partner-password@example.com");
  assert.equal(inv.status, 202, inv.text);
  assert.equal(store.spaces.isPartner(id("partner-password@example.com"), "harbor"), false);
  assert.equal(store.spaces.hasInvite("partner-password@example.com"), true);
  assert.equal((await call(owner, "/api/workspaces/harbor/partners")).json.invites.length, 1);
  assert.equal((await call(owner, "/api/workspaces/harbor/partner-invites/partner-password%40example.com", "DELETE")).status, 200);
  // No account at all: an invite that a verified first sign-in turns into the seat.
  assert.equal((await grant("harbor", "Fresh.Partner@Example.com")).status, 202);
  const fresh = store.createUser("fresh.partner@example.com", "Fresh", "a-long-password-1", "active");
  assert.equal(store.spaces.consumeInvites(fresh.id, "fresh.partner@example.com"), 1);
  assert.equal(store.spaces.isPartner(fresh.id, "harbor"), true);
  assert.equal(store.spaces.scoped(fresh.id), true);
  assert.equal(store.spaces.hasInvite("fresh.partner@example.com"), false);
  store.spaces.removePartner("harbor", fresh.id);
  // A person who owns rows outside the workspace is asked about first, and nothing is written until the owner confirms.
  const mover = await mkUser("partner-mover@example.com", null);
  store.database.prepare("UPDATE users SET seat = 'legacy' WHERE email = 'partner-mover@example.com'").run();
  const mid = id("partner-mover@example.com");
  assert.equal((await call(mover, "/api/boards", "POST", { opportunity_name: "mover own board" })).status, 201);
  const ask = await grant("harbor", "partner-mover@example.com");
  assert.equal(ask.status, 409);
  assert.equal(ask.json.needs_confirm, true);
  assert.ok(ask.json.rows_outside.boards >= 1);
  assert.equal(store.spaces.isPartner(mid, "harbor"), false, "nothing written");
  assert.equal(store.spaces.scoped(mid), false);
  assert.equal((await grant("harbor", "partner-mover@example.com", { confirm: true })).status, 200);
  assert.equal(store.spaces.scoped(mid), true, "a partner is held to the wall");
  store.spaces.removePartner("harbor", mid);
  assert.equal(store.spaces.scoped(mid), true, "removing the seat leaves them held");
  // The real grants for the rest of this section: one partner per workspace, and no per-space membership row for either.
  const before = memberRows();
  const g1 = await grant("harbor", "partner-harbor@example.com");
  assert.equal(g1.status, 200, g1.text);
  assert.equal((await grant("summit", "partner-summit@example.com")).status, 200);
  assert.equal(memberRows(), before, "no per-space membership rows");
  assert.equal((await grant("harbor", "partner-harbor@example.com")).status, 200, "granting twice is harmless");
  assert.deepEqual((await call(owner, "/api/workspaces/harbor/partners")).json.partners.map((x: Json) => x.email), ["partner-harbor@example.com"]);
  assert.equal(store.spaces.isPartner(paId, "summit"), false);
});

test("P2. a partner sees and works in every space of the workspace: default, others, archived, and one created after the grant, with no membership rows", async () => {
  const spaces = (await call(pa, "/api/spaces")).json;
  assert.equal(spaces.owner, false);
  assert.deepEqual(spaces.partner_of, ["harbor"]);
  const names = spaces.spaces.map((x: Json) => x.name);
  for (const n of ["Harbor", "Sales A", "Intern B"]) assert.ok(names.includes(n), `My spaces lists ${n}`);
  assert.ok(!names.some((n: string) => /Summit/.test(n)), "no summit space in My spaces");
  const me = (await call(pa, "/api/auth/me")).json;
  assert.deepEqual(me.adapters.crm, ["harbor"], "the workspace toggle shows only their workspace");
  assert.deepEqual(me.user.partner_of, ["harbor"]);
  // Deals, meetings and prep cases of every harbor space (also those another person owns), none of summit.
  const deals = JSON.stringify((await call(pa, "/api/crm/harbor/deals")).json);
  for (const m of ["Alpha-Marker", "Bravo-Marker", "Default-Marker"]) assert.ok(deals.includes(m), `deal board lists ${m}`);
  without("the partner's deal board", deals, SUMMIT_MARKERS);
  for (const key of ["A", "B", "DEF"] as const) {
    assert.equal((await call(pa, `/api/boards/${W[key].board}`)).status, 200, `${key} board`);
    assert.equal((await call(pa, `/api/cases/${W[key].case}`)).status, 200, `${key} case`);
    assert.equal((await call(pa, `/api/crm/harbor/deals/${W[key].deal}`)).status, 200, `${key} deal`);
    assert.equal((await call(pa, `/api/deal-cases/harbor/${W[key].deal}`)).status, 200, `${key} deal case`);
  }
  for (const key of ["G", "GDEF"] as const) {
    assert.equal((await call(pa, `/api/boards/${W[key].board}`)).status, 404, `${key} board`);
    assert.equal((await call(pa, `/api/cases/${W[key].case}`)).status, 404, `${key} case`);
    assert.equal((await call(pa, `/api/crm/summit/deals/${W[key].deal}`)).status, 404, `${key} deal`);
  }
  const lists = JSON.stringify([(await call(pa, "/api/boards")).json, (await call(pa, "/api/cases")).json, (await call(pa, "/api/deal-cases")).json]);
  without("the partner's lists", lists, SUMMIT_MARKERS);
  for (const m of ["A-board-Marker", "B-board-Marker", "DEF-board-Marker", "A-case-Marker", "B-case-Marker"]) assert.ok(lists.includes(m), `the lists hold ${m}`);
  // They write like an associate with a write role: a post-it on a deal of space B, a note on a case.
  assert.equal((await call(pa, `/api/crm/harbor/deals/${DEAL.B}/postits`, "POST", { text: "partner note", due: "2026-12-01" })).status, 201);
  assert.equal((await call(pa, `/api/cases/${W.B.case}/notes`, "POST", { text: "partner case note" })).status, 201);
  assert.equal((await call(pa, "/api/crm/summit/deals/" + DEAL.G + "/postits", "POST", { text: "no", due: "2026-12-01" })).status, 404);
  // A space made AFTER the grant, with a deal, a meeting and a case in it: visible at once, with no membership row.
  const late = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Late C", brand: "harbor" });
  const lateDeal = t.addDeal("harbor", "Late-Marker deal");
  store.spaces.placeDeal("harbor", lateDeal, late.id, ownerId);
  const lateBoard = board(ownerId, "Late-board-Marker", "harbor", lateDeal);
  const lateCase = prep(ownerId, "Late-case-Marker", "harbor", lateDeal);
  assert.ok((await call(pa, "/api/spaces")).json.spaces.some((x: Json) => x.id === late.id), "listed in My spaces");
  assert.equal((await call(pa, `/api/boards/${lateBoard}`)).status, 200);
  assert.equal((await call(pa, `/api/cases/${lateCase}`)).status, 200);
  // The deal board is cached for a short time, so the new deal is read by its page: the space of the DEAL decides.
  assert.equal((await call(pa, `/api/crm/harbor/deals/${lateDeal}`)).status, 200);
  assert.equal((await call(a1, `/api/crm/harbor/deals/${lateDeal}`)).status, 404, "a member of another space does not get it");
  assert.ok(JSON.stringify((await call(pa, "/api/boards")).json).includes("Late-board-Marker"), "the meeting is in their list");
  assert.ok(JSON.stringify((await call(pa, "/api/cases")).json).includes("Late-case-Marker"), "and the prep case");
  assert.equal(Number((store.prepare("SELECT COUNT(*) AS n FROM space_members WHERE user_id = ?").get(paId) as { n: number }).n), 0, "no membership rows, ever");
  // A new meeting can be made in the new space, and lands there.
  const made = await call(pa, "/api/boards", "POST", { opportunity_name: "partner meeting", space_id: late.id });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.json.space_id, late.id);
  // An archived space is still theirs to read (it is hidden from My spaces); unarchiving brings it back.
  assert.equal((await call(owner, `/api/spaces/${late.id}/archive`, "POST")).status, 200);
  assert.equal((await call(pa, `/api/boards/${lateBoard}`)).status, 200, "archived spaces stay readable for a partner");
  assert.ok(!(await call(pa, "/api/spaces")).json.spaces.some((x: Json) => x.id === late.id), "but My spaces hides it");
  assert.equal((await call(owner, `/api/spaces/${late.id}/unarchive`, "POST")).status, 200);
});

test("P3. a partner cannot manage users, spaces, members, partners, bots, lanes, the mandate, prices, erasure or the connector", async () => {
  const bot = await t.makeBot(owner, "Partner Probe Bot");
  const before = fingerprint() + partnerCounts();
  const names = [spaceA.name, spaceB.name];
  const calls: [string, string, Json | undefined][] = [
    ["POST", "/api/spaces", { workspace: "harbor", name: "Partner Sneaky" }],
    ["PATCH", `/api/spaces/${spaceA.id}`, { name: "Renamed", brand: "neutral" }],
    ["POST", `/api/spaces/${spaceA.id}/archive`, {}],
    ["POST", `/api/spaces/${spaceA.id}/unarchive`, {}],
    ["GET", `/api/spaces/${spaceB.id}/members`, undefined],
    ["POST", `/api/spaces/${spaceA.id}/members`, { email: "plain@example.com", role: "associate" }],
    ["PATCH", `/api/spaces/${spaceA.id}/members/${id("viewer@example.com")}`, { role: "owner" }],
    ["DELETE", `/api/spaces/${spaceA.id}/members/${id("viewer@example.com")}`, undefined],
    ["DELETE", `/api/spaces/${spaceA.id}/invites/x%40example.com`, undefined],
    ["POST", `/api/crm/harbor/deals/${DEAL.A}/space`, { space_id: spaceB.id }],
    ["POST", "/api/workspaces/harbor/partners", { email: "plain@example.com" }],
    ["GET", "/api/workspaces/harbor/partners", undefined],
    ["DELETE", `/api/workspaces/harbor/partners/${paId}`, undefined],
    ["POST", "/api/bots", { name: "Partner Bot" }],
    ["GET", "/api/bots", undefined],
    ["PATCH", `/api/bots/${bot.id}`, { name: "x" }],
    ["DELETE", `/api/bots/${bot.id}`, undefined],
    ["POST", `/api/bots/${bot.id}/tokens`, {}],
    ["GET", `/api/bots/${bot.id}/lane`, undefined],
    ["PUT", `/api/bots/${bot.id}/lane`, { lane: { ...LANE, workspaces: ["harbor"] } }],
    ["POST", `/api/bots/${bot.id}/lane/restore/1`, {}],
    ["PUT", "/api/mandate/harbor", { floor: {} }],
    ["POST", "/api/mandate/harbor/restore/1", {}],
    ["POST", "/api/mandate/check", {}],
    ["PUT", "/api/sell-profile/harbor", { profile: {} }],
    ["POST", "/api/sell-profile/harbor/restore/1", {}],
    ["POST", "/api/shelf", {}],
    ["PATCH", "/api/shelf/x", { title: "x" }],
    ["POST", "/api/shelf/x/standard", {}],
    ["POST", "/api/erasure", {}],
    ["GET", "/api/erasure", undefined],
    ["GET", "/api/admin/access", undefined],
    ["POST", "/api/admin/access/" + id("plain@example.com"), { decision: "revoke" }],
    ["POST", "/api/admin/users/merge", {}],
    ["POST", "/api/ask/settings", { monthly_cap_usd: 500 }],
    ["GET", "/api/ask/usage", undefined],
    ["DELETE", `/api/crm/harbor/deals/${DEAL.A}`, undefined],
    ["PUT", `/api/crm/harbor/deals/${DEAL.A}/owner`, {}],
    ["PUT", `/api/cases/${W.A.case}/owner`, {}],
    ["GET", "/api/lane-proposals", undefined],
    ["POST", "/api/lane-proposals/x/lock", {}],
    ["POST", "/api/activity", {}],
    ["GET", "/api/mcp", undefined],
    ["POST", "/mcp", {}],
    ["POST", "/api/admin/cases/migrate", {}],
  ];
  for (const [method, path, body] of calls) {
    const r = await call(pa, path, method, body);
    assert.ok(r.status === 403 || r.status === 404, `${method} ${path} -> ${r.status} ${r.text.slice(0, 80)}`);
  }
  assert.equal(fingerprint() + partnerCounts(), before, "no table changed");
  assert.deepEqual([store.spaces.byId(spaceA.id)!.name, store.spaces.byId(spaceB.id)!.name], names);
  assert.equal(store.spaces.isPartner(paId, "harbor"), true);
  assert.equal(store.spaces.scoped(paId), true, "an OAuth grant for the connector is closed to a partner, as to any held person");
});

test("P4. a partner reads the mandate, the sell profile, the shelf, the rota and the company lists of their workspace, and only those", async () => {
  // Mandate and sell profile: read-only, their workspace only.
  const m = await call(pa, "/api/mandate/harbor");
  assert.equal(m.status, 200);
  assert.equal(m.json.can_edit, false);
  assert.equal((await call(pa, "/api/mandate/harbor/versions")).status, 200);
  assert.equal((await call(pa, "/api/sell-profile/harbor")).status, 200);
  assert.equal((await call(pa, "/api/sell-profile/harbor")).json.can_edit, false);
  assert.equal((await call(pa, "/api/sell-profile/harbor/versions")).status, 200);
  for (const path of ["/api/mandate/summit", "/api/mandate/summit/versions", "/api/mandate/summit/versions/1", "/api/sell-profile/summit", "/api/sell-profile/summit/versions", "/api/sell-profile/summit/versions/1"]) {
    const r = await call(pa, path);
    assert.equal(r.status, 403, `${path} -> ${r.status}`);
    assert.equal(r.json.error, (await call(a1, path)).json.error, `${path}: the same words as for a stranger`);
  }
  // The shelf: the owner's entries of their workspace only.
  const fields = (title: string) => ({ kind: "template" as const, deliverable_type: "email", title, when_to_use: "When writing", body: `Body of ${title}`, link: "" });
  const shA = store.shelf.create({ owner_id: ownerId, workspace: "harbor", fields: fields("Harbor-Shelf-Marker"), bot_id: null, user_id: ownerId });
  const shG = store.shelf.create({ owner_id: ownerId, workspace: "summit", fields: fields("Summit-Shelf-Marker"), bot_id: null, user_id: ownerId });
  const shelf = JSON.stringify((await call(pa, "/api/shelf")).json);
  assert.ok(shelf.includes("Harbor-Shelf-Marker"));
  without("the partner's shelf", shelf, ["Summit-Shelf-Marker"]);
  assert.equal((await call(pa, `/api/shelf/${shA.id}`)).status, 200);
  assert.equal((await call(pa, `/api/shelf/${shG.id}`)).status, 404);
  assert.equal((await call(pa, "/api/shelf?ws=summit")).status, 403);
  assert.equal((await call(pa, `/api/shelf/${shA.id}`, "PATCH", { title: "changed" })).status, 403);
  assert.ok(JSON.stringify((await call(pg, "/api/shelf")).json).includes("Summit-Shelf-Marker"), "a summit partner reads the summit shelf");
  without("a summit partner's shelf", JSON.stringify((await call(pg, "/api/shelf")).json), ["Harbor-Shelf-Marker"]);
  // The rota: only the owner's bots whose locked lane binds them to this workspace and to no other.
  const only = await lane("Rota Harbor Only", { ...LANE, workspaces: ["harbor"] });
  const both = await lane("Rota Both Workspaces", { ...LANE, workspaces: ["harbor", "summit"] });
  assert.equal(only.status, 200);
  assert.equal(both.status, 200);
  const rota = JSON.stringify((await call(pa, "/api/rota")).json);
  assert.ok(rota.includes("Rota Harbor Only"), "a bot of their workspace is on their rota");
  without("the partner's rota", rota, ["Rota Both Workspaces", "Summit-Shelf-Marker", "Gamma-Marker"]);
  assert.equal((await call(pa, "/api/rota?ws=summit")).status, 403);
  assert.equal((await call(pa, "/api/rota")).json.proposals.length, 0, "no lane proposals for a partner");
  // The company and people lists of the workspace, as for the owner.
  const owned = (await call(owner, "/api/crm/harbor/companies?q=Secretco")).json.companies;
  const mine = await call(pa, "/api/crm/harbor/companies?q=Secretco");
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.json.companies, owned);
  assert.equal(mine.json.companies[0].id, SECRET);
  assert.equal((await call(pa, `/api/crm/harbor/companies/${SECRET}/people`)).json.people.length, 1);
  assert.equal((await call(pa, `/api/crm/harbor/companies/${SHARED_CO}/opportunities`)).status, 200);
  assert.equal((await call(pa, "/api/crm/summit/companies")).status, 403);
  assert.equal((await call(pa, `/api/crm/summit/companies/${t.company.id}/people`)).status, 403);
  assert.equal((await call(pa, "/api/crm/summit/companies", "POST", { name: "Nope Summit Co" })).status, 403);
  assert.equal(t.summit.data.companies.filter((c: Json) => c.name === "Nope Summit Co").length, 0);
  // Contacts: the deal page shows everyone at the company, as for the owner (an associate sees the deal's contact only).
  assert.equal((await call(pa, `/api/crm/harbor/deals/${DEAL.A}`)).json.people.length, (await call(owner, `/api/crm/harbor/deals/${DEAL.A}`)).json.people.length);
  // "Reuse an existing company by name": no duplicate-company rule for a partner; an associate still gets a new record.
  // A company with a name of its own: the earlier tests of this file made duplicate names on purpose, and a name that matches twice is never reused.
  const REUSE = randomUUID();
  t.harbor.data.companies.push({ id: REUSE, name: "Partnerco Reuse", domainName: { primaryLinkUrl: "partnerco.test" } });
  const reused = await call(pa, "/api/crm/harbor/deals", "POST", { name: "Partner reuse deal", company_name: "Partnerco Reuse" });
  assert.equal(reused.status, 201, reused.text);
  assert.equal(reused.json.company_created, false, "an existing company is reused by name");
  assert.equal(reused.json.company.id, REUSE);
  const dup = await call(a1, "/api/crm/harbor/deals", "POST", { name: "Assoc dup deal", company_name: "Partnerco Reuse" });
  assert.equal(dup.json.company_created, true, "an associate still never matches a name");
  // The company picker on a meeting: a partner may link any company of their workspace, never one of the other.
  const b = (await call(pa, "/api/boards", "POST", { opportunity_name: "partner link probe", space_id: spaceA.id })).json;
  assert.equal((await call(pa, `/api/boards/${b.id}/crm/link`, "POST", { workspace: "harbor", company_id: SECRET })).status, 200);
  assert.ok([403, 404, 400].includes((await call(pa, `/api/boards/${b.id}/crm/link`, "POST", { workspace: "summit", company_id: t.company.id })).status));
  // Triage: a batch applies to deals the partner may write; the other workspace is closed.
  const tri = await call(pa, "/api/crm/harbor/deals/triage/apply", "POST", { changes: [{ id: DEAL.B, action: "live", next_step: "Call back", next_step_date: "2026-12-02" }] });
  assert.equal(tri.status, 200, tri.text);
  assert.equal(tri.json.applied, 1);
  assert.equal((await call(pa, "/api/crm/summit/deals/triage/apply", "POST", { changes: [{ id: DEAL.G, action: "live", next_step: "No" }] })).status, 403);
  // Company scope: inside their workspace a partner reads the whole company (every contact, every note), as the owner does.
  const { readableCompany, readablePeople } = await import("../src/space-company.ts");
  const cb = store.createBoard(paId, { opportunity_name: "partner shared prep", space_id: spaceA.id });
  store.setCrmLink(cb.id, { workspace: "harbor", company_id: SHARED_CO, opportunity_id: DEAL.A });
  const ctx = (await t.app.crm.contextText(paId, cb.id)) ?? "";
  for (const m of ["SharedB-SECRET", "Company-alone note"]) assert.ok(ctx.includes(m), `a partner reads ${m}`);
  const client = t.app.crm.clientFor(paId, null, "harbor" as never)!;
  const everyone = await client.listPeople(SHARED_CO);
  assert.equal(await readableCompany(store, client, paId, "harbor", SHARED_CO), null, "no limit inside their workspace");
  assert.equal(readablePeople(everyone, await readableCompany(store, client, paId, "harbor", SHARED_CO)).length, everyone.length);
  assert.notEqual(await readableCompany(store, client, id("assoc-one@example.com"), "harbor", SHARED_CO), null, "an associate is still limited");
});

test("P5. rehearsal and scripts of the workspace's deals work for a partner; a case of the other workspace is refused", async () => {
  assert.equal((await call(pa, `/api/cases/${W.B.case}/script`)).status, 200);
  assert.equal((await call(pa, `/api/cases/${W.B.case}/rehearsals`)).status, 200);
  for (const [method, path] of [["GET", "script"], ["POST", "script/generate"], ["PUT", "script"], ["GET", "script/1"], ["GET", "script.md"], ["GET", "rehearsals"], ["POST", "rehearsals"]] as const) {
    const r = await call(pa, `/api/cases/${W.G.case}/${path}`, method, method === "GET" ? undefined : {});
    assert.equal(r.status, 403, `${method} ${path} on a summit case -> ${r.status}`);
    assert.equal(r.json.error, (await call(a1, `/api/cases/${W.G.case}/${path}`, method, method === "GET" ? undefined : {})).json.error, "the same words as for a stranger");
  }
  assert.equal((await call(gx, `/api/cases/${W.B.case}/script`)).status, 403);
  assert.equal((await call(pg, `/api/cases/${W.B.case}/script`)).status, 403, "a summit partner has no say on an harbor case");
  assert.equal((await call(pg, `/api/cases/${W.G.case}/script`)).status, 200);
  // A rehearsal of another workspace's case: the gate reads the workspace off the record.
  const reh = randomUUID();
  store.database.prepare("INSERT INTO rehearsals (id, case_id, owner_id, board_id, session_id, language, difficulty, stakeholder_ids, start_segment, case_version, status, created_at) VALUES (?, ?, ?, ?, ?, 'en', 'realistic', '[]', '', 1, 'running', ?)").run(reh, W.G.case, ownerId, W.G.board, W.G.session, new Date().toISOString());
  for (const [method, path] of [["GET", ""], ["POST", "/turn"], ["POST", "/coach"], ["POST", "/autoplay"], ["POST", "/end"], ["DELETE", ""]] as const) {
    const r = await call(pa, `/api/rehearsals/${reh}${path}`, method, method === "GET" || method === "DELETE" ? undefined : {});
    assert.equal(r.status, 403, `${method} /api/rehearsals/:summit${path} -> ${r.status}`);
  }
  store.database.prepare("DELETE FROM rehearsals WHERE id = ?").run(reh);
});

test("P6. Ask Kritt for a partner reads and proposes inside their workspace only, and the change log is filtered to it", async () => {
  askSeen.length = 0;
  const harbor = await call(pa, "/api/ask", "POST", { message: "list deals", context: { page: "deals", workspace: "harbor", deal_ids: [] } });
  assert.equal(harbor.status, 200, harbor.text);
  const toolText = JSON.stringify(askSeen);
  for (const m of ["Alpha-Marker", "Bravo-Marker", "Default-Marker"]) assert.ok(toolText.includes(m), `Ask reads ${m}`);
  without("the partner's Ask", toolText + harbor.text, SUMMIT_MARKERS);
  // A named foreign workspace is refused, and a missing one falls back to theirs, not to the first switched on.
  assert.equal((await call(pa, "/api/ask", "POST", { message: "list deals", context: { page: "deals", workspace: "summit" } })).status, 403);
  askSeen.length = 0;
  assert.equal((await call(pa, "/api/ask", "POST", { message: "list deals", context: { page: "deals" } })).status, 200);
  without("the default workspace of a partner's Ask", JSON.stringify(askSeen), SUMMIT_MARKERS);
  assert.equal((await call(pg, "/api/ask", "POST", { message: "list deals", context: { page: "deals", workspace: "harbor" } })).status, 403);
  assert.equal((await call(a1, "/api/ask", "POST", { message: "x", context: { workspace: "harbor" } })).status, 403);
  assert.equal((await call(pa, "/api/ask/apply", "POST", { proposal_id: "nope" })).status, 404);
  // The change log: their workspace only; undo only their own.
  const row = (idv: string, ws: string, deal: string) => store.database.prepare("INSERT INTO change_log (id, user_id, workspace, record_type, record_id, op, before_json, after_json, source, created_at) VALUES (?, ?, ?, 'deal', ?, 'set_stage', '{}', '{}', 'ui', ?)").run(idv, ownerId, ws, deal, new Date().toISOString());
  row("chg-harbor-p", "harbor", DEAL.A);
  row("chg-summit-p", "summit", DEAL.G);
  const feed = (await call(pa, "/api/changes")).json.changes as Json[];
  assert.ok(feed.some((c) => c.id === "chg-harbor-p"));
  assert.ok(feed.every((c) => c.workspace === "harbor"), "only their workspace");
  assert.equal((await call(pa, "/api/changes/chg-summit-p/undo", "POST", {})).status, 403);
  assert.equal((await call(pa, "/api/changes/chg-harbor-p/undo", "POST", {})).status, 404, "another person's change is not theirs to take back");
  assert.equal((await call(pg, "/api/changes")).json.changes.every((c: Json) => c.workspace === "summit"), true);
  assert.equal((await call(a1, "/api/changes")).status, 403);
  store.database.prepare("DELETE FROM change_log WHERE id IN ('chg-harbor-p', 'chg-summit-p')").run();
});

test("P7. sweep: an harbor partner cannot reach anything of summit on any route, and no table changes", async () => {
  const seen = await sweep(pa, { ws: "summit", deal: W.G.deal, board: W.G.board, session: W.G.session, case: W.G.case, live: W.G.live, ok: HARBOR_MARKERS }, { memberWs: ["harbor"] });
  assert.ok(seen.length > 100, `swept ${seen.length} routes`);
});

test("P8. sweep: a summit partner cannot reach harbor data, in any space of it", async () => {
  await sweep(pg, { ws: "harbor", deal: W.A.deal, board: W.A.board, session: W.A.session, case: W.A.case, live: W.A.live, ok: SUMMIT_MARKERS }, { memberWs: ["summit"], scrub: SUMMIT_MARKERS });
  await sweep(pg, { ws: "harbor", deal: W.DEF.deal, board: W.DEF.board, session: W.DEF.session, case: W.DEF.case, live: W.DEF.live, ok: SUMMIT_MARKERS }, { memberWs: ["summit"], scrub: SUMMIT_MARKERS });
  assert.equal(JSON.stringify((await call(pg, "/api/crm/harbor/deals")).json).includes("Alpha-Marker"), false);
});

// ---- notes and attendees (src/case-notes.ts) obey the wall ----
test("N1. notes and attendees: a writer of the space may; a viewer, another space, the other workspace and a partner of the other workspace may not; a partner of Harbor may on every Harbor space", async () => {
  const url = (ws: string, deal: string, tail = "notes") => `/api/deal-cases/${ws}/${deal}/${tail}`;
  const text = { text: "Pricing is the main worry for the finance lead." };
  // A viewer of space A reads nothing it may not write: every write is a 404.
  assert.equal((await call(vw, url("harbor", DEAL.A), "POST", text)).status, 404);
  assert.equal((await call(vw, url("harbor", DEAL.A, "attendees"), "POST", { name: "Viewer Added" })).status, 404);
  // Another space of the same workspace, and the other workspace: not found, on every verb.
  for (const [who, ws, deal] of [[a2, "harbor", DEAL.A], [a1, "summit", DEAL.G]] as const) {
    assert.equal((await call(who, url(ws, deal), "GET")).status, 404, `list ${ws}`);
    assert.equal((await call(who, url(ws, deal), "POST", text)).status, 404, `add ${ws}`);
    assert.equal((await call(who, url(ws, deal, "notes/cn_x"), "DELETE")).status, 404, `delete ${ws}`);
    assert.equal((await call(who, url(ws, deal, "attendees"), "POST", { name: "Nope" })).status, 404, `person ${ws}`);
    assert.equal((await call(who, url(ws, deal, "attendees/at_x"), "PATCH", { role: "x" })).status, 404, `edit ${ws}`);
    assert.equal((await call(who, url(ws, deal, "attendees/move"), "POST", { ids: ["at_x"] })).status, 404, `move ${ws}`);
  }
  // A writer in the deal's space adds a note and a person, and lists them.
  const added = await call(a1, url("harbor", DEAL.A), "POST", text);
  assert.equal(added.status, 200, added.text);
  const noteId = added.json.note.id as string;
  // Who was in a meeting is the owner's and a partner's feature. A partner adds people; the writer can create, change, move or delete none, by any route.
  const person = await call(pa, url("harbor", DEAL.A, "attendees"), "POST", { name: "Wall Person", role: "CFO" });
  assert.equal(person.status, 200, person.text);
  const clientRow = await call(pa, url("harbor", DEAL.A, "attendees"), "POST", { name: "Wall Client", role: "CFO", side: "client" });
  assert.equal(clientRow.status, 200, clientRow.text);
  const wc = clientRow.json.attendee;
  for (const [method, tail, body] of [["POST", "attendees", { name: "Wall Us" }], ["PATCH", `attendees/${person.json.attendee.id}`, { role: "COO" }], ["PATCH", `attendees/${wc.id}`, { role: "COO" }], ["DELETE", `attendees/${person.json.attendee.id}`, undefined], ["POST", "attendees/move", { ids: [person.json.attendee.id], board_id: null }]] as const) {
    assert.equal((await call(a1, url("harbor", DEAL.A, tail), method, body)).status, 403, `a writer: ${method} ${tail}`);
  }
  assert.equal((await call(a1, url("harbor", DEAL.A), "POST", { text: "We must act on pricing", board_id: W.A.board, said_by: wc.id })).status, 403, "crediting a note");
  assert.equal((await call(a1, url("harbor", DEAL.A), "POST", { text: "Pricing is a worry for us", board_id: W.A.board, said_by: person.json.attendee.id })).status, 403, "said by is for the owner or a partner, for any attendee");
  assert.equal((await call(a1, url("harbor", DEAL.A), "POST", { text: "x", board_id: W.A.board, said_by: 7 })).status, 400, "a non-text said_by");
  assert.equal((await call(pa, url("harbor", DEAL.A), "POST", { text: "Pricing is a worry for us", board_id: W.A.board, said_by: person.json.attendee.id })).status, 200, "a partner may");
  // Their note's people part is ignored, its facts are not.
  const mixed = await call(a1, url("harbor", DEAL.A), "POST", { text: "Attendees: Ghost Person (CFO, client)\nPricing is the main worry." });
  assert.equal(mixed.status, 200, mixed.text);
  assert.equal(mixed.json.attendees.length, 0);
  assert.equal(((await call(owner, `/api/deal-cases/harbor/${DEAL.A}`)).json.attendees as Json[]).some((x) => x.name === "Ghost Person"), false);
  assert.equal((await call(pa, url("harbor", DEAL.A, `attendees/${person.json.attendee.id}`), "PATCH", { side: "client" })).status, 200, "a partner of the workspace may");
  assert.equal((await call(a1, url("harbor", DEAL.A))).json.notes.length, 3);
  // The viewer may read the case, but not delete; another space may not read or delete.
  assert.equal((await call(vw, url("harbor", DEAL.A, `notes/${noteId}`), "DELETE")).status, 404);
  assert.equal((await call(a2, url("harbor", DEAL.A, `notes/${noteId}`), "DELETE")).status, 404);
  assert.equal((await call(a2, url("harbor", DEAL.A, `attendees/${person.json.attendee.id}`), "DELETE")).status, 404);
  assert.equal((await call(pg, url("harbor", DEAL.A), "GET")).status, 404, "a summit partner reads no harbor note");
  assert.equal((await call(pg, url("harbor", DEAL.A), "POST", text)).status, 404, "nor adds one");
  assert.equal((await call(pa, url("summit", DEAL.G), "POST", text)).status, 404, "an harbor partner adds none to summit");
  // A reader of the case sees its notes and its people, as they see the case; they cannot write (can_note false). A seat with no read on the case gets neither.
  const seen = (await call(vw, `/api/deal-cases/harbor/${DEAL.A}`)).json;
  assert.equal(seen.can_note, false);
  assert.equal(seen.notes.length, 3, "the viewer reads the notes");
  assert.ok(seen.attendees.some((a: Json) => a.name === "Wall Person"), "and the people");
  assert.equal((await call(vw, url("harbor", DEAL.A))).json.notes.length, 3);
  const blind = await call(a2, `/api/deal-cases/harbor/${DEAL.A}`);
  assert.equal(blind.status, 404);
  assert.ok(!/Wall Person|Pricing is the main worry/.test(blind.text), "another space sees neither");
  // A partner of Harbor works in every space of it: another space's deal, the default space's deal.
  for (const deal of [DEAL.B, DEAL.DEF]) {
    const r = await call(pa, url("harbor", deal), "POST", text);
    assert.equal(r.status, 200, `partner adds on ${deal}: ${r.text}`);
    assert.equal((await call(pa, url("harbor", deal, "attendees"), "POST", { name: "Partner Added", side: "us" })).status, 200);
  }
  // The author or the owner deletes. The writer deletes their own note; the partner is not its author, and is not the owner.
  assert.equal((await call(pa, url("harbor", DEAL.A, `notes/${noteId}`), "DELETE")).status, 403);
  assert.equal((await call(a1, url("harbor", DEAL.A, `notes/${noteId}`), "DELETE")).status, 200);
  assert.equal((await call(owner, url("harbor", DEAL.A, `attendees/${person.json.attendee.id}`), "DELETE")).status, 200);
});


test("P9. removing a partner takes effect on the very next request, closes their live stream, clears the company cache, and leaves them held", async () => {
  const email = "partner-gone@example.com";
  const gone = await mkUser(email, null);
  assert.equal((await grant("harbor", email)).status, 200);
  const gid = id(email);
  assert.equal((await call(gone, `/api/boards/${W.B.board}`)).status, 200);
  assert.equal((await call(gone, "/api/crm/harbor/companies?q=Secret")).status, 200);
  const GONE_CO = randomUUID();
  t.harbor.data.companies.push({ id: GONE_CO, name: "Partnerco Gone", domainName: { primaryLinkUrl: "gone.test" } });
  const reuse = await call(gone, "/api/crm/harbor/deals", "POST", { name: "Gone reuse", company_name: "Partnerco Gone" });
  assert.equal(reuse.json.company_created, false, reuse.text);
  assert.equal((await call(gone, "/api/mandate/harbor")).status, 200);
  const ctl = new AbortController();
  const stream = await fetch(`${t.base}/api/boards/${W.B.board}/events`, { headers: { cookie: gone }, signal: ctl.signal });
  assert.equal(stream.status, 200);
  const reader = stream.body!.getReader();
  await reader.read();
  assert.equal((await call(owner, `/api/workspaces/harbor/partners/${gid}`, "DELETE")).status, 200);
  const closed = await Promise.race([(async () => { for (;;) { const r = await reader.read(); if (r.done) return true; } })().catch(() => true), new Promise((r) => setTimeout(() => r(false), 3000))]);
  assert.equal(closed, true, "the live stream ended with the seat");
  ctl.abort();
  assert.equal((await call(gone, `/api/boards/${W.B.board}`)).status, 404);
  assert.equal((await call(gone, `/api/cases/${W.B.case}`)).status, 404);
  assert.equal((await call(gone, "/api/crm/harbor/deals")).status, 404);
  assert.equal((await call(gone, "/api/crm/harbor/companies?q=Secret")).status, 403, "the cached company lists do not outlive the seat");
  assert.equal((await call(gone, "/api/mandate/harbor")).status, 403);
  assert.deepEqual((await call(gone, "/api/spaces")).json.spaces, []);
  assert.equal(store.spaces.scoped(gid), true, "still held to the wall");
  assert.equal((await call(owner, `/api/workspaces/harbor/partners/${gid}`, "DELETE")).status, 404, "a second removal finds nothing");
  assert.equal(store.spaces.readableSpaces(gid, "harbor").length, 0);
});

test("P10. a space-bound bot of a partner stays inside its space, whatever its owner may reach", async () => {
  const bot = store.bots.create(paId, "Partner Space Bot");
  const tk = store.createToken(paId, "partner space bot", bot.id).token;
  const floors = ["harbor", "summit"].map((w) => store.mandate.floor(w).value);
  const bound = store.spaces.bindLane(validateLane({ ...LANE, workspaces: ["harbor"], space_id: spaceA.id }, floors));
  store.mandate.saveLane(bot.id, bound, paId, "partner bot");
  assert.equal((await call(pa, `/api/cases/${W.B.case}`)).status, 200);
  assert.equal((await call(tk, `/api/cases/${W.B.case}`)).status, 404);
  assert.equal((await call(tk, `/api/cases/${W.DEF.case}`)).status, 404);
  assert.equal((await call(tk, `/api/cases/${W.A.case}`)).status, 200);
  const deals = JSON.stringify((await call(tk, "/api/crm/harbor/deals")).json);
  assert.ok(deals.includes("Alpha-Marker"));
  without("a space-bound bot of a partner", deals, ["Bravo-Marker", "Default-Marker", ...SUMMIT_MARKERS]);
  assert.equal((await call(tk, `/api/crm/harbor/deals/${DEAL.B}`)).status, 404);
  assert.ok([403, 404].includes((await call(tk, `/api/crm/summit/deals/${DEAL.G}`)).status));
  assert.equal((await call(tk, "/api/cases", "POST", { company_name: "Partner Bot Prospect", workspace: "harbor", space_id: spaceB.id })).status, 403);
  // The partner-only surfaces are closed to the bot, even though its owner is a partner.
  for (const path of ["/api/crm/harbor/companies", "/api/mandate/harbor", "/api/shelf", "/api/rota", "/api/changes", "/api/sell-profile/harbor"]) assert.equal((await call(tk, path)).status, 403, path);
  assert.equal((await call(tk, "/api/ask", "POST", { message: "x", context: { workspace: "harbor" } })).status, 403);
  assert.equal((await call(tk, `/api/cases/${W.A.case}/script`)).status, 403);
});

test("P11. a partner of one workspace is a plain member in the other only if the owner does both explicitly", async () => {
  const email = "partner-both@example.com";
  const both = await mkUser(email, null);
  const bid = id(email);
  assert.equal((await grant("harbor", email)).status, 200);
  assert.deepEqual(store.spaces.partnerWorkspaces(bid), ["harbor"]);
  assert.equal(store.spaces.readableSpaces(bid, "summit").length, 0, "the grant gives nothing in the other workspace");
  assert.equal((await call(both, `/api/boards/${W.G.board}`)).status, 404);
  await join(spaceG, email, "viewer");
  assert.equal((await call(both, `/api/boards/${W.G.board}`)).status, 200, "explicit membership in the other workspace");
  assert.equal((await call(both, `/api/crm/summit/deals/${DEAL.G}/postits`, "POST", { text: "no", due: "2026-12-01" })).status, 404, "as a viewer, not as a partner");
  assert.equal((await call(both, `/api/boards/${W.B.board}`)).status, 200);
  assert.equal((await call(owner, `/api/workspaces/harbor/partners/${bid}`, "DELETE")).status, 200);
  assert.equal((await call(both, `/api/boards/${W.B.board}`)).status, 404);
  assert.equal((await call(both, `/api/boards/${W.G.board}`)).status, 200, "the explicit membership stays, and only that");
});

test("P13. every former platform route has one decision: partner-scoped or owner-only, on purpose", () => {
  const partnerRoutes = Object.entries(POLICY).filter(([, sc]) => sc.startsWith("partner"));
  assert.ok(partnerRoutes.length >= 25, `${partnerRoutes.length} partner routes`);
  // Nothing that creates, renames, archives or re-brands a space, adds a member or a partner, edits the mandate, bots, lanes, prices or erasure is a partner route.
  const closed = /^(POST|PATCH|PUT|DELETE) \/api\/(spaces|workspaces|bots|mandate|sell-profile|shelf|erasure|admin|lane|lane-proposals|floor|activity)|^(GET|POST|DELETE) \/api\/(mcp|erasure|admin|bots|lane-proposals|workspaces)|\/owner$|\/space$|\/mcp$/;
  for (const [route, sc] of partnerRoutes) assert.ok(!closed.test(route), `${route} must stay owner-only, not ${sc}`);
  for (const [m, p, want] of [["POST", "/mcp", "mcp"], ["GET", "/mcp", "mcp"], ["GET", "/api/ask/usage", "platform"], ["POST", "/api/ask/settings", "platform"], ["DELETE", "/api/crm/:ws/deals/:id", "platform"], ["POST", "/api/mandate/check", "platform"], ["POST", "/api/workspaces/:ws/partners", "platform"]] as const) assert.equal(scopeOf(m, p), want, `${m} ${p}`);
});

const streamEnds = async (cookie: string, path: string, removeNow: () => Promise<unknown>) => {
  const ctl = new AbortController();
  const open = () => fetch(`${t.base}${path}`, { headers: { cookie }, signal: ctl.signal });
  // A keep-alive socket the server closed while the test was busy is reset on first use: open once more on a fresh one.
  const res = await open().catch(open).catch(open).catch(open);
  assert.equal(res.status, 200, path);
  const reader = res.body!.getReader();
  await reader.read();
  await removeNow();
  const closed = await Promise.race([(async () => { for (;;) { const r = await reader.read(); if (r.done) return true; } })().catch(() => true), new Promise((r) => setTimeout(() => r(false), 3000))]);
  ctl.abort();
  return closed;
};

test("P14. the Present stream of a removed partner or a removed space member is closed with their access", async () => {
  // A fresh meeting in space B: earlier tests end the shared ones.
  const liveB = mkLive(id("assoc-two@example.com"), "harbor", DEAL.B, board(id("assoc-two@example.com"), "P14-board-Marker", "harbor", DEAL.B));
  // The first requests after a long pause can meet a socket the server closed: sign-up is repeated, it is safe to.
  const again = async <T>(work: () => Promise<T>): Promise<T> => { for (let i = 0; i < 3; i++) { try { return await work(); } catch { /* reset socket */ } } return work(); };
  const pm = await again(() => mkUser("present-member@example.com", null));
  await join(spaceB, "present-member@example.com", "associate");
  const mid = id("present-member@example.com");
  assert.equal(await streamEnds(pm, `/api/live/${liveB}/present/events`, async () => assert.equal((await call(owner, `/api/spaces/${spaceB.id}/members/${mid}`, "DELETE")).status, 200)), true, "member");
  const pp = await again(() => mkUser("present-partner@example.com", null));
  assert.equal((await grant("harbor", "present-partner@example.com")).status, 200);
  const ppid = id("present-partner@example.com");
  assert.equal(await streamEnds(pp, `/api/live/${liveB}/present/events`, async () => assert.equal((await call(owner, `/api/workspaces/harbor/partners/${ppid}`, "DELETE")).status, 200)), true, "partner");
  assert.equal((await call(pp, `/api/live/${liveB}/present/events`)).status, 404, "and no new stream");
});

test("P15. a held caller's Ask reply carries the mode and the message only; the owner keeps the whole spend", async () => {
  const mine = await call(pa, "/api/ask", "POST", { message: "list deals", context: { page: "deals", workspace: "harbor" } });
  assert.equal(mine.status, 200, mine.text);
  assert.deepEqual(Object.keys(mine.json.spend).sort(), ["message", "mode"]);
  const theirs = await call(owner, "/api/ask", "POST", { message: "list deals", context: { page: "deals", workspace: "harbor" } });
  assert.equal(theirs.status, 200, theirs.text);
  for (const k of ["month_usd", "day_usd", "monthly_cap_usd", "daily_cap_usd", "by_kind"]) assert.ok(k in theirs.json.spend, k);
});

test("P16. a partner's change log leaves out rows written by a person outside spaces; the owner reads all", async () => {
  const row = (idv: string, who: string) => store.database.prepare("INSERT INTO change_log (id, user_id, workspace, record_type, record_id, op, before_json, after_json, source, created_at) VALUES (?, ?, 'harbor', 'case', ?, 'set_title', '{}', '{}', 'ui', ?)").run(idv, who, W.A.case, new Date().toISOString());
  row("chg-private-legacy", id("plain@example.com"));
  row("chg-shared-owner", ownerId);
  row("chg-shared-assoc", id("assoc-one@example.com"));
  const ids = (j: Json) => (j.changes as Json[]).map((c) => c.id);
  const feed = ids((await call(pa, "/api/changes")).json);
  assert.ok(feed.includes("chg-shared-owner") && feed.includes("chg-shared-assoc"));
  assert.ok(!feed.includes("chg-private-legacy"), "a legacy person's row is not listed");
  assert.ok(ids((await call(owner, "/api/changes")).json).includes("chg-private-legacy"), "the owner still reads it");
  store.database.prepare("DELETE FROM change_log WHERE id LIKE 'chg-private-%' OR id LIKE 'chg-shared-%'").run();
});

// The owner deletes their own account last: it removes the world these tests share.
test("P-list. GET /api/spaces gives a partner every non-archived space of their workspace as role partner, a space made after the grant included, and never one of another workspace", async () => {
  const email = "partner-list@example.com";
  const plist = await t.signUp(email);
  verify(email);
  const g = await grant("harbor", email);
  assert.equal(g.status, 200, g.text);
  const listed = async () => (await call(plist, "/api/spaces")).json as Json;
  const before = await listed();
  assert.equal(before.owner, false);
  assert.deepEqual(before.partner_of, ["harbor"]);
  assert.ok(before.spaces.length > 0 && before.spaces.every((s: Json) => s.workspace === "harbor" && s.role === "partner" && !s.archived), "only harbor, all as partner");
  const after = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Made after the grant", brand: "harbor" });
  const now = (await listed()).spaces as Json[];
  assert.equal(now.find((s) => s.id === after.id)?.role, "partner", "a space created after the grant is listed");
  assert.ok(!now.some((s) => s.id === spaceG.id || s.workspace === "summit"), "a summit space never appears for an harbor partner");
  const archived = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Archived later", brand: "harbor" });
  assert.equal((await call(owner, `/api/spaces/${archived.id}/archive`, "POST")).status, 200);
  assert.ok(!((await listed()).spaces as Json[]).some((s) => s.id === archived.id), "archived spaces are left out");
  // Others keep their roles.
  assert.ok((await call(a1, "/api/spaces")).json.spaces.every((s: Json) => s.role !== "partner"));
});

test("1b. the platform owner's own account deletion leaves every other person's rows as they were", async () => {
  const before = othersRows(ownerId);
  const sid = id("assoc-two@example.com");
  const theirs = store.createBoard(sid, { opportunity_name: "assoc-two own board", space_id: spaceB.id });
  const r = await call(owner, "/api/me", "DELETE", { confirm: "owner@example.com" });
  assert.equal(r.status, 200, r.text);
  assert.equal(othersRows(ownerId), JSON.stringify(JSON.parse(before).map((n: number, i: number) => (i === 0 ? n + 1 : n))), "only the new board of another person was added; none of theirs went");
  assert.ok(store.prepare("SELECT id FROM boards WHERE id = ?").get(theirs.id), "another person's board is still there");
});

