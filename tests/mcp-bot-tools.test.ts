// The MCP tools a bot uses: whoami, check_opportunity and report_activity. They reuse the check, the activity report and the rota that the
// REST API uses, so these tests cover the MCP surface: bot-token auth, lane and workspace enforcement (fail closed), the harbor/summit wall,
// input validation and what lands on the rota and the record's log.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { osloDay } from "../src/mandate.ts";
import { setup } from "./bot-fixture.ts";

const t = await setup({ mcp: true });
const { call, store, base } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const other = await t.signUp("other@example.com");
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const LANE = { purpose: "Finds public tenders", why: "Tenders are the fastest route to a pilot", allowed_actions: ["create_deal", "add_postit", "upload_prep", "report_activity"], routines: [{ id: "mail", kind: "first_touch", label: "First-touch emails", target: 5, days: ALL_DAYS }, { id: "scan", kind: "tender_scan", label: "Portal scan", target: 1, days: ALL_DAYS }] };

const harborBot = await t.makeBot(owner, "Harbor Scout");
const summitBot = await t.makeBot(owner, "Summit Scout");
const bothBot = await t.makeBot(owner, "Both Scout");
const freshBot = await t.makeBot(owner, "Fresh");
const noReportBot = await t.makeBot(owner, "No Report");
const theirBot = await t.makeBot(other, "Their Bot");
const person = (await call(owner, "/api/tokens", "POST", { label: "mine" })).json.token as string;
const setLane = async (bot: { id: string }, lane: Record<string, unknown>, cookie = owner) => assert.equal((await call(cookie, `/api/bots/${bot.id}/lane`, "PUT", { lane })).status, 200);
await setLane(harborBot, { ...LANE, workspaces: ["harbor"] });
await setLane(summitBot, { ...LANE, workspaces: ["summit"] });
await setLane(bothBot, { ...LANE, workspaces: ["harbor", "summit"] });
await setLane(noReportBot, { ...LANE, workspaces: ["harbor"], allowed_actions: ["add_postit"], routines: [] });
await setLane(theirBot, { ...LANE, workspaces: ["harbor"] }, other);
// The floor: Sweden is out everywhere, and Acme Corp is a named stop in harbor.
const floorOf = (extra: Record<string, unknown>) => ({ floor: { intent: [{ line: "Pilots in AI governance", example: "" }], no: [{ kind: "country", value: "Sweden", reason: "Not our market" }], walk_away: [], needs_owner: ["price", "commitment", "lift_decline", "norway", "won_lost", "tender_submission"], do_not_contact: [], ...extra } });
assert.equal((await call(owner, "/api/mandate/harbor", "PUT", floorOf({ do_not_contact: [{ name: "Acme Corp", until: null, reason: "Asked us to wait" }] }))).status, 200);
assert.equal((await call(owner, "/api/mandate/summit", "PUT", floorOf({}))).status, 200);

type Json = Record<string, any>;
let id = 1;
async function rpc(token: string | null, method: string, params: Json = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${base}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }) });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Json) : null };
}
async function tool(token: string, name: string, args: Json = {}) {
  const res = await rpc(token, "tools/call", { name, arguments: args });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const result = res.json!.result ?? {};
  const body = result.content?.[1]?.text;
  return { isError: Boolean(result.isError), rpcError: res.json!.error, text: result.content?.[0]?.text as string, data: body ? (JSON.parse(body) as Json) : null };
}
// The deal list is cached for about a minute, so the deal the lookup should find exists before the first check.
const oslo = t.addDeal("harbor", "Oslo kommune – Tender: AI pilot");
const checks = (botId: string) => store.mandate.checks(botId, 200);
const today = () => osloDay(Date.now());

test("a bot token reaches /mcp and sees only its tool allowlist; a person token gets whoami alone of them; no token is refused", async () => {
  assert.equal((await rpc(null, "tools/list")).status, 401);
  const botTools = ((await rpc(harborBot.token, "tools/list")).json!.result.tools as Json[]).map((x) => x.name).sort();
  assert.deepEqual(botTools, ["add_case_note", "case_page", "check_opportunity", "customer_signals", "lookup_person", "propose_workstream", "report_activity", "request_deal_research", "rerun_ingestion", "whoami"], "a bot is offered no board, transcript or CRM note tool: add_case_note adds to the case and propose_workstream only proposes, both through the lane");
  const personTools = ((await rpc(person, "tools/list")).json!.result.tools as Json[]).map((x) => x.name);
  assert.ok(personTools.includes("whoami") && personTools.includes("list_boards"));
  assert.ok(!personTools.includes("check_opportunity") && !personTools.includes("report_activity") && !personTools.includes("lookup_person") && !personTools.includes("case_page") && !personTools.includes("customer_signals"));
  // A seller's tool is not callable by a bot even by name.
  const direct = await rpc(harborBot.token, "tools/call", { name: "list_boards", arguments: {} });
  assert.ok(direct.json!.error || direct.json!.result?.isError, "list_boards is not a bot tool");
  // A retired bot's token stops working.
  const gone = await t.makeBot(owner, "Short lived");
  assert.equal((await rpc(gone.token, "tools/list")).status, 200);
  assert.equal((await call(owner, `/api/bots/${gone.id}`, "DELETE")).status, 200);
  assert.equal((await rpc(gone.token, "tools/list")).status, 401);
});

test("whoami: a bot sees its owner, its workspaces, its locked lane, the mandate it works under, the skill version and today's rota", async () => {
  const me = (await tool(harborBot.token, "whoami")).data!;
  assert.deepEqual([me.kind, me.bot.name, me.owner.name, me.workspaces], ["bot", "Harbor Scout", "owner@example.com", ["harbor"]]);
  assert.deepEqual([me.lane.status, me.lane.version, me.lane.purpose], ["locked", 1, "Finds public tenders"]);
  assert.deepEqual(Object.keys(me.mandate.floors), ["harbor"], "the summit floor is not shown to an harbor bot");
  assert.ok(me.mandate.floors.harbor.no.includes("country Sweden"));
  assert.ok(me.mandate.floors.harbor.do_not_contact.includes("Acme Corp"));
  assert.match(me.mandate.prompt, /Harbor Scout/);
  assert.doesNotMatch(JSON.stringify(me), /summit/i, "nothing of the other workspace leaks into whoami");
  const rest = (await call(harborBot.token, "/api/me")).json;
  assert.equal(me.skill.version, rest.skill.version, "the skill version is the one /api/me reports");
  assert.deepEqual(me.rota.routines.map((r: Json) => [r.id, r.today.planned]), [["mail", 5], ["scan", 1]], "today's rota items");
  assert.equal(me.rota.today, today());
  const both = (await tool(bothBot.token, "whoami")).data!;
  assert.deepEqual(both.workspaces.sort(), ["harbor", "summit"]);
});

test("whoami: an unlocked bot is told it is unlocked and is bound to nothing; a person gets their identity", async () => {
  const me = (await tool(freshBot.token, "whoami")).data!;
  assert.deepEqual([me.lane, me.workspaces, me.mandate, me.rota], ["unlocked", [], null, null]);
  assert.match(me.lane_note, /not locked yet/);
  const p = (await tool(person, "whoami")).data!;
  assert.deepEqual([p.kind, p.user.email, p.lane, p.bot], ["user", "owner@example.com", null, null]);
});

test("check_opportunity: go, no-go with the rule it cites, and needs-owner; the check is logged without the description", async () => {
  const before = checks(harborBot.id).length;
  const go = await tool(harborBot.token, "check_opportunity", { description: "Municipal AI governance pilot, RFP out next week", organisation: "Oslo kommune", value: 900000, deadline: "2099-01-31" });
  assert.equal(go.isError, false, go.text);
  assert.deepEqual([go.data!.verdict, go.data!.decision, go.data!.workspaces], ["go", "go", ["harbor"]]);
  assert.ok(go.data!.warnings.some((w: string) => /Deadline 2099-01-31/.test(w)));
  assert.ok(go.data!.warnings.some((w: string) => /reads as a tender/.test(w)), "the description says RFP");

  const no = await tool(harborBot.token, "check_opportunity", { description: "A Stockholm opportunity", country: "Sweden", organisation: "Stockholm AB" });
  assert.equal(no.data!.verdict, "no-go");
  assert.deepEqual(no.data!.reasons.map((r: Json) => [r.source, r.rule]), [["floor", "no"]]);
  assert.match(no.data!.reasons[0].text, /country Sweden is ruled out/);
  assert.equal(no.data!.reasons[0].reason, "Not our market", "the mandate line it cites");

  const needs = await tool(harborBot.token, "check_opportunity", { description: "Norwegian buyer, wants a fixed fee quote", organisation: "Statkraft", country: "Norway" });
  assert.equal(needs.data!.verdict, "needs-owner");
  assert.ok(needs.data!.reasons.some((r: Json) => r.rule === "needs_owner" && /Norway/.test(r.text)));

  const log = checks(harborBot.id);
  assert.equal(log.length - before, 3, "every check is in the check log");
  assert.doesNotMatch(JSON.stringify(log), /Stockholm opportunity|fixed fee quote|Municipal AI/, "the description is never stored");
});

test("check_opportunity: a named stop is caught even when only the description names it, and an existing deal in the workspace is returned", async () => {
  const stop = await tool(harborBot.token, "check_opportunity", { description: "Acme Corp asked for a demo of our governance product" });
  assert.equal(stop.data!.verdict, "no-go");
  assert.equal(stop.data!.reasons[0].rule, "do_not_contact");
  const seen = await tool(harborBot.token, "check_opportunity", { description: "Oslo kommune published a new AI tender", organisation: "Oslo kommune" });
  const harbor = seen.data!.existing.find((e: Json) => e.workspace === "harbor");
  assert.equal(harbor.lookup, "ok");
  assert.deepEqual(harbor.deals.map((d: Json) => d.id), [oslo]);
  const none = await tool(harborBot.token, "check_opportunity", { description: "Brand new buyer", organisation: "Nobody AS" });
  assert.deepEqual(none.data!.existing[0].deals, []);
});

test("check_opportunity: lane and wall. Unlocked, wrong workspace, a summit deal for an harbor bot, and a person token are all refused", async () => {
  const unlocked = await tool(freshBot.token, "check_opportunity", { description: "Anything" });
  assert.equal(unlocked.isError, true);
  assert.match(unlocked.text, /Lane not locked yet/);
  assert.ok(checks(freshBot.id).some((c) => c.decision === "refused" && c.reasons[0].rule === "lane_not_locked"), "the refusal is logged with its reason");

  const wrongWs = await tool(harborBot.token, "check_opportunity", { description: "A summit thing", workspace: "summit" });
  assert.deepEqual([wrongWs.isError, /not bound to the summit workspace/.test(wrongWs.text)], [true, true]);
  const summitDeal = t.addDeal("summit", "Northwind – renewal");
  const foreign = await tool(harborBot.token, "check_opportunity", { description: "Northwind renewal", organisation: "Northwind", deal_id: summitDeal });
  assert.equal(foreign.isError, true, "an harbor bot cannot attach a summit deal to its check");
  // Northwind exists only in summit. An harbor bot looking for it finds nothing and never sees the other workspace.
  const noLeak = await tool(harborBot.token, "check_opportunity", { description: "Northwind AI governance", organisation: "Northwind" });
  assert.deepEqual(noLeak.data!.existing.map((e: Json) => [e.workspace, e.deals.length, e.organisations.length]), [["harbor", 0, 0]]);
  assert.doesNotMatch(JSON.stringify(noLeak.data), /Northwind – renewal|summit/i);
  // A summit bot sees it in summit only.
  const gart = await tool(summitBot.token, "check_opportunity", { description: "Northwind AI governance", organisation: "Northwind" });
  assert.deepEqual(gart.data!.existing.map((e: Json) => [e.workspace, e.deals.map((d: Json) => d.id)]), [["summit", [summitDeal]]]);
  // A bot bound to both runs the check against both and keeps the answers apart.
  const both = await tool(bothBot.token, "check_opportunity", { description: "Northwind AI governance", organisation: "Northwind" });
  assert.deepEqual(both.data!.existing.map((e: Json) => e.workspace).sort(), ["harbor", "summit"]);
  assert.equal(both.data!.existing.find((e: Json) => e.workspace === "harbor").deals.length, 0);

  const personal = await tool(person, "check_opportunity", { description: "x" }).catch((e) => e);
  assert.ok(personal instanceof Error || personal.isError || personal.rpcError, "a person has no such tool");
});

test("check_opportunity: bad input is rejected at the boundary", async () => {
  for (const args of [{}, { description: "" }, { description: "x".repeat(601) }, { description: "ok", workspace: "elsewhere" }, { description: "ok", deadline: "next week" }, { description: "ok", value: -5 }, { description: "ok", deal_id: "not-an-id" }]) {
    const res = await rpc(harborBot.token, "tools/call", { name: "check_opportunity", arguments: args });
    assert.ok(res.json!.error || res.json!.result?.isError, `rejected: ${JSON.stringify(args).slice(0, 60)}`);
  }
});

test("report_activity: it lands on the rota (planned against done), and a reference makes it count while none leaves it unverified", async () => {
  const before = (await tool(harborBot.token, "whoami")).data!.rota.routines[0].today;
  const first = await tool(harborBot.token, "report_activity", { type: "email_sent", count: 3, refs: ["gmail:18c1f2a3b4", "https://mail.google.com/mail/u/0/#inbox/18c1"], routine_id: "mail" });
  assert.equal(first.isError, false, first.text);
  assert.deepEqual([first.data!.counted_as, first.data!.kind, first.data!.refs_accepted], ["reported", "first_touch", 2]);
  assert.deepEqual([first.data!.rota[0].id, first.data!.rota[0].today.planned, first.data!.rota[0].today.done], ["mail", 5, before.done + 3], "planned against done updated");
  const loose = await tool(harborBot.token, "report_activity", { type: "email_sent", count: 2, refs: ["sent a nice note"], routine_id: "mail" });
  assert.deepEqual([loose.data!.counted_as, loose.data!.rota[0].today.done, loose.data!.rota[0].today.unverified], ["unverified", before.done + 3, 2], "unverified work does not count toward the target");
  const rota = (await call(harborBot.token, "/api/rota?ws=harbor")).json;
  assert.equal(rota.bots.find((b: Json) => b.bot.id === harborBot.id).routines.find((r: Json) => r.id === "mail").week.done, before.done + 3, "the REST rota agrees");
  // Types map to what Kritt counts.
  assert.equal((await tool(harborBot.token, "report_activity", { type: "tender_logged", refs: ["doffin:2026-123456"] })).data!.kind, "tender_scan");
  assert.equal((await tool(harborBot.token, "report_activity", { type: "call", routine_id: "mail" })).data!.kind, "first_touch", "a routine decides first touch or follow-up");
  assert.equal((await tool(harborBot.token, "report_activity", { type: "call" })).data!.kind, "follow_up");
});

test("report_activity: occurred_at back-dates within 35 days and never into the future", async () => {
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  const ok = await tool(harborBot.token, "report_activity", { type: "research", occurred_at: yesterday, refs: ["https://example.com/a"] });
  assert.equal(ok.isError, false, ok.text);
  const row = store.activity.between([harborBot.id], new Date(Date.now() - 2 * 86_400_000).toISOString(), new Date().toISOString()).find((a) => a.kind === "research")!;
  assert.equal(row.at, yesterday);
  for (const occurred_at of [new Date(Date.now() + 86_400_000).toISOString(), new Date(Date.now() - 40 * 86_400_000).toISOString(), "yesterday"]) {
    assert.equal((await tool(harborBot.token, "report_activity", { type: "research", occurred_at })).isError, true, occurred_at);
  }
});

test("report_activity on a deal and a case: the record's log gets a line with the note; the wall keeps a bot to its workspaces", async () => {
  const dealId = t.addDeal("harbor", "Harbor deal for reports");
  const r = await tool(harborBot.token, "report_activity", { type: "email_sent", deal_id: dealId, note: "Sent the intro to the procurement lead", refs: ["gmail:18c1f2a3b4"] });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.data!.on.deal_id, dealId, "a single-workspace bot needs no workspace for its deal");
  const line = t.changes("record_id = ? AND op = 'report_activity'", dealId);
  assert.equal(line.length, 1);
  assert.deepEqual([line[0].record_type, line[0].workspace, line[0].source, line[0].bot_id], ["deal", "harbor", "bot", harborBot.id]);
  assert.match(line[0].after_json, /Sent the intro/);
  // It cannot be undone: it is a log line, not a change to the deal.
  assert.equal((await call(owner, `/api/changes/${line[0].id}/undo`, "POST", {})).status, 409);

  const made = await call(owner, "/api/cases", "POST", { workspace: "harbor", opportunity_id: dealId, company_name: "Harbor Co", title: "Prep" });
  const caseId = made.json.case.id as string;
  const c = await tool(harborBot.token, "report_activity", { type: "research", case_id: caseId, note: "Read the tender documents", refs: ["file:tender.pdf"] });
  assert.equal(c.isError, false, c.text);
  assert.equal(t.changes("record_id = ? AND op = 'report_activity'", caseId).length, 1);

  // The wall: the same calls from a summit bot, and a summit deal from an harbor bot, are refused and write nothing.
  const countBefore = (botId: string) => Number((store.prepare("SELECT COUNT(*) AS n FROM bot_activity WHERE bot_id = ?").get(botId) as { n: number }).n);
  const aBefore = countBefore(harborBot.id);
  const gBefore = countBefore(summitBot.id);
  const logBefore = t.changes("op = 'report_activity'").length;
  const summitDeal = t.addDeal("summit", "Summit deal");
  const asSummit = await tool(summitBot.token, "report_activity", { type: "email_sent", deal_id: dealId, workspace: "harbor" });
  assert.deepEqual([asSummit.isError, /not bound to the harbor workspace/.test(asSummit.text)], [true, true]);
  assert.equal((await tool(summitBot.token, "report_activity", { type: "research", case_id: caseId })).isError, true, "an harbor case is outside a summit bot's lane");
  assert.equal((await tool(harborBot.token, "report_activity", { type: "email_sent", deal_id: summitDeal, workspace: "summit" })).isError, true);
  assert.equal((await tool(harborBot.token, "report_activity", { type: "email_sent", deal_id: summitDeal })).isError, true, "a summit deal id read as an harbor deal is not found");
  assert.equal((await tool(harborBot.token, "report_activity", { type: "email_sent", deal_id: randomUUID() })).isError, true, "an unknown deal");
  assert.equal((await tool(harborBot.token, "report_activity", { type: "research", case_id: randomUUID() })).isError, true, "an unknown case");
  const theirCase = (await call(other, "/api/cases", "POST", { workspace: "harbor", company_name: "Theirs", title: "Theirs" })).json.case.id as string;
  assert.equal((await tool(harborBot.token, "report_activity", { type: "research", case_id: theirCase })).isError, true, "another owner's case");
  assert.equal((await tool(harborBot.token, "report_activity", { type: "research", case_id: caseId, workspace: "summit" })).isError, true, "case and workspace must match");
  assert.deepEqual([countBefore(harborBot.id) - aBefore, countBefore(summitBot.id) - gBefore, t.changes("op = 'report_activity'").length - logBefore], [0, 0, 0], "every refusal wrote nothing");
});

test("report_activity: the lane gates it. Unlocked, report_activity missing from the lane, a person token and bad input", async () => {
  const unlocked = await tool(freshBot.token, "report_activity", { type: "research" });
  assert.deepEqual([unlocked.isError, /Lane not locked yet/.test(unlocked.text)], [true, true]);
  assert.ok(checks(freshBot.id).some((c) => c.action === "report_activity" && c.decision === "refused"));
  const missing = await tool(noReportBot.token, "report_activity", { type: "research" });
  assert.deepEqual([missing.isError, /report_activity is not in this bot's lane/.test(missing.text)], [true, true]);
  const bothNoWs = await tool(bothBot.token, "report_activity", { type: "email_sent", deal_id: t.addDeal("summit", "Needs a workspace") });
  assert.equal(bothNoWs.isError, true, "a bot bound to two workspaces must name the deal's workspace");
  const viaPerson = await rpc(person, "tools/call", { name: "report_activity", arguments: { type: "research" } });
  assert.ok(viaPerson.json!.error || viaPerson.json!.result?.isError, "a person's token has no report_activity");
  for (const args of [{}, { type: "email_sent", count: 0 }, { type: "email_sent", count: 10_001 }, { type: "shopping" }, { type: "call", refs: new Array(21).fill("gmail:18c1f2a3b4") }, { type: "call", note: "x".repeat(201) }, { type: "call", deal_id: "nope" }, { type: "call", routine_id: "nope" }]) {
    const res = await rpc(harborBot.token, "tools/call", { name: "report_activity", arguments: args });
    const bad = res.json!.error || res.json!.result?.isError;
    assert.ok(bad, `rejected: ${JSON.stringify(args).slice(0, 70)}`);
  }
  // A routine of another kind is not silently counted.
  assert.equal((await tool(harborBot.token, "report_activity", { type: "research", routine_id: "mail" })).isError, true);
});

test("a bot reaches /mcp only with a bearer token on POST; the audit names the bot", async () => {
  const get = await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${harborBot.token}` } });
  // 405 from the MCP endpoint, or 403 where the lane scope guard refuses a non-POST /mcp call for a single-workspace bot first.
  assert.ok([403, 405].includes(get.status), String(get.status));
  const noBearer = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", cookie: owner }, body: "{}" });
  assert.equal(noBearer.status, 401, "a browser cookie never reaches /mcp");
  // Another owner's bot cannot be reached with this owner's data: it sees its own whoami only.
  const theirs = (await tool(theirBot.token, "whoami")).data!;
  assert.equal(theirs.owner.name, "other@example.com");
  assert.equal(theirs.rota.routines.length, 2);
  const audit = store.prepare("SELECT client, tool FROM mcp_audit ORDER BY rowid DESC LIMIT 5").all() as { client: string; tool: string }[];
  assert.ok(audit.every((a) => /^bot token \(/.test(a.client)), "the audit names the bot");
});

test("the bot skill the server serves describes the three tools", async () => {
  const skill = (await call(harborBot.token, "/api/skill")).text as string;
  for (const name of ["whoami", "check_opportunity", "report_activity", "/mcp"]) assert.ok(skill.includes(name), `the skill mentions ${name}`);
});
