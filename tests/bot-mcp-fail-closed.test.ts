// on the bot tools of POST /mcp (lookup_person, case_page, report_activity, check_opportunity, whoami). A bot whose lane is missing,
// unlocked, names no workspace or cannot be read is refused by every tool, and nothing is read or written for it.
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./bot-fixture.ts";

const t = await setup({ mcp: true });
const { call, store, base } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const LANE = { purpose: "Fail closed", allowed_actions: ["create_deal", "report_activity"] };
const lock = async (bot: { id: string }, lane: Record<string, unknown>) => assert.equal((await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { ...LANE, ...lane } })).status, 200);

const unlocked = await t.makeBot(owner, "Unlocked");
const empty = await t.makeBot(owner, "Empty lane");
const corrupt = await t.makeBot(owner, "Corrupt lane");
const harbor = await t.makeBot(owner, "Harbor only");
await lock(empty, { workspaces: [] });
await lock(corrupt, { workspaces: ["harbor", "summit"] });
await lock(harbor, { workspaces: ["harbor"] });
// The newest lane row of this bot cannot be parsed.
store.prepare("INSERT INTO bot_lanes (bot_id, version, json, note, created_at, created_by) VALUES (?, 99, ?, '', ?, 'test')").run(corrupt.id, "{not json", new Date().toISOString());

const dealHarbor = t.addDeal("harbor", "Harbor deal");
const dealSummit = t.addDeal("summit", "Summit deal");
const caseOf = async (ws: string) => {
  const r = await call(owner, "/api/cases", "POST", { workspace: ws, title: `Prep ${ws}`, company_name: `Co ${ws}` });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return (r.json.case?.id ?? r.json.id) as string;
};
const caseHarbor = await caseOf("harbor");
const caseSummit = await caseOf("summit");

type Json = Record<string, any>;
let id = 1;
async function tool(token: string, name: string, args: Json = {}) {
  const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } }) });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Json) : {};
  const result = json.result ?? {};
  const refused = res.status >= 400 || Boolean(json.error) || Boolean(result.isError);
  return { refused, status: res.status, text: String(result.content?.[0]?.text ?? JSON.stringify(json)) };
}
const eventCount = () => (store.prepare("SELECT COUNT(*) AS n FROM case_events").get() as { n: number }).n;
const activityCount = (botId: string) => (store.prepare("SELECT COUNT(*) AS n FROM bot_activity WHERE bot_id = ?").get(botId) as { n: number }).n;

const CALLS: [string, Json][] = [
  ["lookup_person", { query: "Anna" }],
  ["lookup_person", { query: "Anna", workspace: "harbor", format: "page" }],
  ["case_page", { deal_id: dealHarbor, workspace: "harbor" }],
  ["case_page", { case_id: caseHarbor }],
  ["report_activity", { type: "research" }],
  ["report_activity", { type: "research", workspace: "harbor" }],
  ["report_activity", { type: "research", workspace: "harbor", deal_id: dealHarbor, event: { kind: "email", summary: "Sent a first touch", source: "gmail:abc123" } }],
  ["check_opportunity", { description: "A lead", workspace: "harbor" }],
];

for (const [label, bot] of [["unlocked", unlocked], ["a locked lane that names no workspace", empty], ["a lane that cannot be read", corrupt]] as const) {
  test(`${label}: every bot tool is refused and nothing is read or written`, async () => {
    const events = eventCount();
    for (const [name, args] of CALLS) {
      const r = await tool(bot.token, name, args);
      assert.equal(r.refused, true, `${name} ${JSON.stringify(args)} must be refused: ${r.text}`);
    }
    assert.equal(eventCount(), events, "no case event written");
    if (bot !== corrupt) assert.equal(activityCount(bot.id), 0, "no activity row written");
  });
}

test("a bot bound to harbor only: summit deals, summit cases and a named summit workspace are refused by every tool; its own workspace works", async () => {
  for (const [name, args] of [
    ["lookup_person", { query: "Anna", workspace: "summit" }],
    ["case_page", { deal_id: dealSummit, workspace: "summit" }],
    ["case_page", { case_id: caseSummit }],
    ["case_page", { case_id: caseSummit, workspace: "harbor" }],
    ["report_activity", { type: "research", workspace: "summit" }],
    ["report_activity", { type: "research", case_id: caseSummit }],
    ["check_opportunity", { description: "x", workspace: "summit" }],
  ] as [string, Json][]) {
    const r = await tool(harbor.token, name, args);
    assert.equal(r.refused, true, `${name} ${JSON.stringify(args)}: ${r.text}`);
  }
  assert.equal((await tool(harbor.token, "case_page", { case_id: caseHarbor })).refused, false);
  assert.equal((await tool(harbor.token, "report_activity", { type: "research" })).refused, false, "a bound bot may report without naming a workspace");
});

test("the HTTP guard refuses the same bots on the routes that carry no workspace; a corrupt lane is never read as allowed", async () => {
  for (const bot of [unlocked, empty, corrupt]) {
    for (const p of ["/api/boards", "/api/cases", "/api/crm/harbor/deals", "/mcp"]) assert.ok((await call(bot.token, p)).status >= 400, p);
    assert.ok((await call(bot.token, "/api/activity", "POST", { type: "research", workspace: "harbor" })).status >= 400);
  }
});
