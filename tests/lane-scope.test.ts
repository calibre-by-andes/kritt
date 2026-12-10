// a bot token reaches only the workspaces its LOCKED lane names, for reads as well as writes. An unlocked lane, or a lane that
// names no workspace, is bound to nothing (fail closed). A bot minted through the directory service route (/kritt/credential flow) starts there.
// Also pins the request shape of POST /api/lane/proposals (the "yes 1 needs at least one value" error).
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./bot-fixture.ts";
import { botScopeRefusal } from "../src/lane-guard.ts";

const SERVICE = "svc-" + "y".repeat(40);
process.env.KRITT_SERVICE_TOKEN = SERVICE;
process.env.KRITT_SERVICE_OWNER = "owner@example.com";
const t = await setup();
const { call, store } = t;
test.after(async () => { delete process.env.KRITT_SERVICE_TOKEN; delete process.env.KRITT_SERVICE_OWNER; await t.close(); });
const owner = await t.signUp("owner@example.com");
t.addDeal("summit", "Summit deal");
t.addDeal("harbor", "Harbor deal");

const minted = async (id: string) => (await call(SERVICE, "/api/service/bots", "POST", { external_id: id, name: `Seat ${id}` })).json as { bot_id: string; token: string };
const lock = async (botId: string, lane: Record<string, unknown>) => assert.equal((await call(owner, `/api/bots/${botId}/lane`, "PUT", { lane: { purpose: "Scope test", allowed_actions: ["create_deal"], ...lane } })).status, 200);
const rules = (botId: string) => store.mandate.checks(botId, 200).filter((c) => c.decision === "refused").map((c) => c.reasons[0].rule);

test("a directory-minted bot (unlocked) reads no workspace, sees no CRM adapter and no floor, and cannot open the mixed routes or /mcp", async () => {
  const b = await minted("tl-unlocked");
  for (const ws of ["summit", "harbor"]) assert.equal((await call(b.token, `/api/crm/${ws}/deals`)).status, 403, ws);
  assert.equal((await call(b.token, "/api/crm/summit/deals/triage")).status, 403);
  for (const p of ["/api/boards", "/api/boards/summary", "/api/cases", "/api/deal-cases", "/api/changes", "/mcp"]) assert.equal((await call(b.token, p)).status, 403, p);
  const auth = await call(b.token, "/api/auth/me");
  assert.deepEqual([auth.status, auth.json.adapters.crm], [200, []]);
  const me = await call(b.token, "/api/me");
  assert.deepEqual([me.status, Object.keys(me.json.floors)], [200, []]);
  assert.ok(rules(b.bot_id).includes("workspace"), "the refusal is logged with its rule");
  assert.equal((await call(owner, "/api/crm/summit/deals")).status, 200, "the person is untouched");
});

test("a locked lane that names no workspace is bound to nothing (empty is not 'every workspace')", async () => {
  const b = await minted("empty-lane");
  await lock(b.bot_id, { workspaces: [] });
  for (const ws of ["summit", "harbor"]) assert.equal((await call(b.token, `/api/crm/${ws}/deals`)).status, 403, ws);
  assert.deepEqual((await call(b.token, "/api/auth/me")).json.adapters.crm, []);
  assert.equal((await call(b.token, "/api/crm/harbor/deals", "POST", { name: "x", stage: "NEW", company_name: "Northwind" })).status, 403);
  assert.equal((await call(b.token, "/api/mandate/check", "POST", { action: "create_deal", facts: {} })).status, 403, "bound to no workspace that is switched on");
});

test("a lane locked to harbor reads harbor only; summit, the mixed routes and /mcp are refused", async () => {
  const b = await minted("harbor-only");
  await lock(b.bot_id, { workspaces: ["harbor"] });
  assert.equal((await call(b.token, "/api/crm/harbor/deals")).status, 200);
  for (const p of ["/api/crm/summit/deals", "/api/deal-cases/summit/abc", "/api/sell-profile/summit", "/api/boards", "/api/cases", "/mcp"]) assert.equal((await call(b.token, p)).status, 403, p);
  assert.equal((await call(b.token, "/api/crm/summit/deals", "POST", { name: "x", stage: "NEW", company_name: "Northwind" })).status, 403);
  assert.deepEqual((await call(b.token, "/api/auth/me")).json.adapters.crm, ["harbor"]);
  assert.deepEqual(Object.keys((await call(b.token, "/api/me")).json.floors), ["harbor"]);
  assert.ok(!JSON.stringify((await call(b.token, "/api/crm/harbor/deals")).json).includes("Summit deal"));
});

test("a lane locked to both (Career Ops) reads both and may use the mixed routes", async () => {
  const b = await minted("both");
  await lock(b.bot_id, { workspaces: ["harbor", "summit"] });
  for (const p of ["/api/crm/harbor/deals", "/api/crm/summit/deals", "/api/boards", "/api/cases"]) assert.equal((await call(b.token, p)).status, 200, p);
  assert.deepEqual((await call(b.token, "/api/auth/me")).json.adapters.crm, ["harbor", "summit"]);
});

test("a pending proposal grants nothing; only the locked lane moves the binding, at once", async () => {
  const b = await minted("moves");
  await lock(b.bot_id, { workspaces: ["harbor"] });
  const prop = await call(b.token, "/api/lane/proposals", "POST", { lane: { workspaces: ["harbor", "summit"] }, reason: "Need both for tenders" });
  assert.equal(prop.status, 201, JSON.stringify(prop.json));
  assert.equal((await call(b.token, "/api/crm/summit/deals")).status, 403, "pending is not locked");
  await lock(b.bot_id, { workspaces: ["summit"] });
  assert.equal((await call(b.token, "/api/crm/summit/deals")).status, 200);
  assert.equal((await call(b.token, "/api/crm/harbor/deals")).status, 403);
});

test("POST /api/lane/proposals: yes entries need kind and a values list; the singular 'value' is the 'yes 1 needs at least one value' error", async () => {
  const b = await minted("shape");
  const wrong = await call(b.token, "/api/lane/proposals", "POST", { lane: { purpose: "Scouts tenders", yes: [{ kind: "country", value: "Sweden" }] } });
  assert.deepEqual([wrong.status, wrong.json.error], [400, "yes 1 needs at least one value."]);
  const empty = await call(b.token, "/api/lane/proposals", "POST", { lane: { purpose: "Scouts tenders", yes: [{ kind: "country", values: [] }] } });
  assert.equal(empty.json.error, "yes 1 needs at least one value.");
  const ok = await call(b.token, "/api/lane/proposals", "POST", { lane: { purpose: "Scouts tenders", workspaces: ["harbor"], yes: [{ kind: "country", values: ["Sweden"] }] } });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  assert.equal(ok.json.status, "pending");
});

test("prep cases: a lane locked to harbor lists ?ws=harbor and reads harbor cases by id; summit cases are refused", async () => {
  const b = await minted("prep-reader");
  await lock(b.bot_id, { workspaces: ["harbor"] });
  const mk = async (ws: string) => {
    const r = await call(owner, "/api/cases", "POST", { workspace: ws, title: `Prep ${ws}`, company_name: `Co ${ws}` });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return (r.json.case?.id ?? r.json.id) as string;
  };
  const a = await mk("harbor");
  const g = await mk("summit");
  const list = await call(b.token, "/api/cases?ws=harbor");
  assert.equal(list.status, 200);
  assert.ok(!JSON.stringify(list.json).includes("Prep summit"));
  assert.equal((await call(b.token, "/api/cases?ws=summit")).status, 403);
  assert.equal((await call(b.token, `/api/cases/${a}`)).status, 200);
  assert.equal((await call(b.token, `/api/cases/${g}`)).status, 403);
});

test("POST /mcp is not refused for a single-workspace bot by the scope rule (the bot tools bind themselves); other /mcp methods still are", () => {
  const enabled = ["harbor", "summit"];
  assert.equal(botScopeRefusal("POST", "/mcp", ["harbor"], enabled), null);
  assert.equal(botScopeRefusal("POST", "/mcp", ["summit"], enabled), null);
  for (const m of ["GET", "DELETE"]) assert.ok(botScopeRefusal(m, "/mcp", ["harbor"], enabled), m);
  assert.equal(botScopeRefusal("GET", "/mcp", enabled, enabled), null, "a bot bound to every workspace is untouched");
});
