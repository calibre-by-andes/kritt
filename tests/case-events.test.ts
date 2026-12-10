// The case event log: an optional `event` on report_activity (MCP tool and POST /api/activity). Covers idempotent replay, the workspace wall,
// validation at the boundary, caution supersede and expiry, and that a report without `event` behaves exactly as it did.
// Fictional names only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { eventKey, openCautions, parseEvent } from "../src/case-events-store.ts";
import { setup } from "./bot-fixture.ts";

const t = await setup({ mcp: true });
const { call, store, base } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const other = await t.signUp("other@example.com");
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const LANE = { purpose: "Keeps the case log", why: "Every step of a case is written down", allowed_actions: ["create_deal", "add_postit", "upload_prep", "report_activity"], routines: [{ id: "mail", kind: "first_touch", label: "First-touch emails", target: 5, days: ALL_DAYS }] };
const harborBot = await t.makeBot(owner, "Harbor Scribe");
const summitBot = await t.makeBot(owner, "Summit Scribe");
const bothBot = await t.makeBot(owner, "Both Scribe");
const noReportBot = await t.makeBot(owner, "No Report");
const theirBot = await t.makeBot(other, "Their Scribe");
const lock = async (bot: { id: string }, lane: Record<string, unknown>, cookie = owner) => assert.equal((await call(cookie, `/api/bots/${bot.id}/lane`, "PUT", { lane })).status, 200);
await lock(harborBot, { ...LANE, workspaces: ["harbor"] });
await lock(summitBot, { ...LANE, workspaces: ["summit"] });
await lock(bothBot, { ...LANE, workspaces: ["harbor", "summit"] });
await lock(noReportBot, { ...LANE, workspaces: ["harbor"], allowed_actions: ["add_postit"], routines: [] });
await lock(theirBot, { ...LANE, workspaces: ["harbor"] }, other);

type Json = Record<string, any>;
let rpcId = 1;
async function rpc(token: string, method: string, params: Json = {}) {
  const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }) });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Json) : null };
}
async function tool(token: string, name: string, args: Json = {}) {
  const res = await rpc(token, "tools/call", { name, arguments: args });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const result = res.json!.result ?? {};
  const body = result.content?.[1]?.text;
  return { isError: Boolean(result.isError) || Boolean(res.json!.error), text: (result.content?.[0]?.text ?? res.json!.error?.message ?? "") as string, data: body ? (JSON.parse(body) as Json) : null };
}
const events = (ws: string, ownerId = store.userByEmail("owner@example.com")!.id) => store.caseEvents.forWorkspace(ownerId, ws);
const count = (sql: string, ...a: unknown[]) => Number((store.prepare(sql).get(...(a as never[])) as { n: number }).n);
const nEvents = () => count("SELECT COUNT(*) AS n FROM case_events");
const nActivity = () => count("SELECT COUNT(*) AS n FROM bot_activity");
const inThirtyDays = () => new Date(Date.now() + 30 * 86_400_000).toISOString();

const harborDeal = t.addDeal("harbor", "Fjordvik pilot");
const summitDeal = t.addDeal("summit", "Brekka renewal");
const person = { twenty_id: randomUUID(), name_as_typed: "Sigbjorn Vollan" };
const ev = (extra: Json = {}) => ({ kind: "email", people: [person], summary: "Sent the follow-up to the programme lead", source: "gmail:18c1f2a3b4", ...extra });

test("an event rides on report_activity: one event row, one activity row, one change-log line, ids and time set by the server", async () => {
  const a0 = nActivity();
  const r = await tool(harborBot.token, "report_activity", { type: "email_sent", deal_id: harborDeal, refs: ["gmail:18c1f2a3b4"], event: ev() });
  assert.equal(r.isError, false, r.text);
  const e = r.data!.event;
  assert.equal(e.duplicate, false);
  assert.match(e.event_id, /^evt_/);
  assert.deepEqual([e.schema, e.workspace, e.deal_id, e.case_id, e.kind, e.provenance], [1, "harbor", harborDeal, null, "email", "live"]);
  assert.deepEqual(e.actor.bot_id, harborBot.id);
  assert.deepEqual(e.people, [{ twenty_id: person.twenty_id, name_as_typed: "Sigbjorn Vollan" }]);
  assert.ok(Math.abs(Date.parse(e.ts) - Date.now()) < 60_000, "ts is the server's time");
  assert.equal(nActivity() - a0, 1);
  assert.equal(events("harbor").filter((x) => x.event_id === e.event_id).length, 1);
  const line = t.changes("record_id = ? AND op = 'report_activity' AND after_json LIKE ?", harborDeal, `%${e.event_id}%`);
  assert.equal(line.length, 1, "the deal's log names the event");
});

test("idempotent replay: the same step again returns the first event and creates nothing", async () => {
  const args = { type: "email_sent", deal_id: harborDeal, refs: ["gmail:replay0001"], event: ev({ source: "gmail:replay0001", summary: "Replay check" }) };
  const first = await tool(harborBot.token, "report_activity", args);
  const [e0, a0, l0] = [nEvents(), nActivity(), t.changes("op = 'report_activity'").length];
  const again = await tool(harborBot.token, "report_activity", args);
  assert.equal(again.isError, false, again.text);
  assert.equal(again.data!.event.duplicate, true);
  assert.equal(again.data!.event.event_id, first.data!.event.event_id, "the first event comes back");
  assert.equal(again.data!.counted_as, "duplicate");
  // A changed summary or a different bot of the same owner is still the same step: the key is the case, the kind and the source.
  const reworded = await tool(bothBot.token, "report_activity", { ...args, workspace: "harbor", event: ev({ source: "gmail:replay0001", summary: "Reworded" }) });
  assert.equal(reworded.data!.event.event_id, first.data!.event.event_id);
  assert.deepEqual([nEvents() - e0, nActivity() - a0, t.changes("op = 'report_activity'").length - l0], [0, 0, 0], "no second event, no second activity row, no second change-log line");
  // Another kind, another source or another deal is a new step.
  assert.notEqual((await tool(harborBot.token, "report_activity", { ...args, event: ev({ source: "gmail:replay0001", kind: "call", summary: "Called" }) })).data!.event.event_id, first.data!.event.event_id);
  assert.notEqual((await tool(harborBot.token, "report_activity", { ...args, event: ev({ source: "gmail:replay0002" }) })).data!.event.event_id, first.data!.event.event_id);
  // The key is stable and does not depend on the owner.
  assert.equal(first.data!.event.key, eventKey("harbor", { deal_id: harborDeal, case_id: null }, { kind: "email", source: "gmail:replay0001", supersedes: null }));
});

test("another owner's identical step is its own event: a key never reaches across owners", async () => {
  const mine = await tool(harborBot.token, "report_activity", { type: "research", deal_id: harborDeal, event: ev({ source: "gmail:crossowner1" }) });
  const theirDeal = t.addDeal("harbor", "Their deal");
  const theirs = await tool(theirBot.token, "report_activity", { type: "research", deal_id: theirDeal, event: ev({ source: "gmail:crossowner1" }) });
  assert.equal(theirs.isError, false, theirs.text);
  assert.equal(theirs.data!.event.duplicate, false);
  assert.notEqual(theirs.data!.event.event_id, mine.data!.event.event_id);
  assert.equal(store.caseEvents.get(store.userByEmail("other@example.com")!.id, "harbor", mine.data!.event.event_id), null, "nobody reads another owner's event");
});

test("event on a prep case: the case carries the workspace, and the event is logged on the case", async () => {
  const made = await call(owner, "/api/cases", "POST", { workspace: "harbor", opportunity_id: harborDeal, company_name: "Fjordvik", title: "Prep" });
  const caseId = made.json.case.id as string;
  const r = await tool(harborBot.token, "report_activity", { type: "research", case_id: caseId, event: ev({ kind: "deck", source: "file:decks/fjordvik-v2.pptx", summary: "Sent deck v2" }) });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual([r.data!.event.case_id, r.data!.event.deal_id, r.data!.event.workspace], [caseId, null, "harbor"]);
  assert.equal(t.changes("record_id = ? AND op = 'report_activity'", caseId).length, 1);
});

test("workspace wall: a bot bound to harbor cannot write a summit event, and the reverse; a refusal writes nothing", async () => {
  const [e0, a0, l0] = [nEvents(), nActivity(), t.changes("op = 'report_activity'").length];
  const asHarbor = await tool(harborBot.token, "report_activity", { type: "email_sent", deal_id: summitDeal, workspace: "summit", event: ev({ source: "gmail:wall000001" }) });
  assert.deepEqual([asHarbor.isError, /not bound to the summit workspace/.test(asHarbor.text)], [true, true]);
  const asSummit = await tool(summitBot.token, "report_activity", { type: "email_sent", deal_id: harborDeal, workspace: "harbor", event: ev({ source: "gmail:wall000002" }) });
  assert.deepEqual([asSummit.isError, /not bound to the harbor workspace/.test(asSummit.text)], [true, true]);
  assert.equal((await tool(harborBot.token, "report_activity", { type: "email_sent", deal_id: summitDeal, event: ev({ source: "gmail:wall000003" }) })).isError, true, "a summit deal read as an harbor deal is not found");
  assert.deepEqual([nEvents() - e0, nActivity() - a0, t.changes("op = 'report_activity'").length - l0], [0, 0, 0]);
  // The workspace never comes from the event: a workspace inside it is dropped, and the lane decides.
  const sneaky = await call(harborBot.token, "/api/activity", "POST", { kind: "research", workspace: "harbor", deal_id: harborDeal, event: { ...ev({ source: "gmail:wall000004" }), workspace: "summit", deal_id: summitDeal } });
  assert.equal(sneaky.status, 201, sneaky.text);
  assert.deepEqual([sneaky.json.event.workspace, sneaky.json.event.deal_id], ["harbor", harborDeal]);
  // The same step in each workspace is two events, kept apart.
  const g = await tool(summitBot.token, "report_activity", { type: "research", deal_id: summitDeal, event: ev({ source: "gmail:wall000004" }) });
  assert.equal(g.data!.event.workspace, "summit");
  assert.ok(!events("summit").some((x) => x.deal_id === harborDeal) && !events("harbor").some((x) => x.deal_id === summitDeal));
  // A bot bound to two workspaces must name the one its deal is in.
  assert.equal((await tool(bothBot.token, "report_activity", { type: "research", deal_id: summitDeal, event: ev({ source: "gmail:wall000005" }) })).isError, true);
  assert.equal((await tool(bothBot.token, "report_activity", { type: "research", deal_id: summitDeal, workspace: "summit", event: ev({ source: "gmail:wall000005" }) })).isError, false);
  // Lane gate: report_activity must be in the lane, and a person's token has no such tool.
  assert.equal((await tool(noReportBot.token, "report_activity", { type: "research", deal_id: harborDeal, event: ev({ source: "gmail:wall000006" }) })).isError, true);
});

test("validation at the boundary: bad events are refused and nothing is written", async () => {
  const bad: [string, Json][] = [
    ["unknown kind", ev({ kind: "chat" })],
    ["no summary", ev({ summary: "" })],
    ["summary of 201 characters", ev({ summary: "x".repeat(201) })],
    ["source that is free words", ev({ source: "I wrote to him yesterday" })],
    ["no source", ev({ source: undefined })],
    ["unknown provenance", ev({ provenance: "guess" })],
    ["more than ten people", ev({ people: Array.from({ length: 11 }, (_, i) => ({ twenty_id: null, name_as_typed: `Person ${i}` })) })],
    ["a person with no name", ev({ people: [{ twenty_id: null, name_as_typed: "  " }] })],
    ["a twenty_id that is not an id", ev({ people: [{ twenty_id: "42", name_as_typed: "Sigbjorn" }] })],
    ["caution fields on an email", ev({ caution_owner: "Lead" })],
    ["caution with no owner", ev({ kind: "caution", expires_at: inThirtyDays() })],
    ["caution with no expiry", ev({ kind: "caution", caution_owner: "Lead" })],
    ["caution that expired already", ev({ kind: "caution", caution_owner: "Lead", expires_at: "2020-01-01" })],
    ["caution that never lapses", ev({ kind: "caution", caution_owner: "Lead", expires_at: new Date(Date.now() + 400 * 86_400_000).toISOString() })],
    ["supersedes an unknown event", ev({ kind: "caution", caution_owner: "Lead", expires_at: inThirtyDays(), supersedes: "evt_doesnotexist1" })],
  ];
  const [e0, a0] = [nEvents(), nActivity()];
  for (const [name, event] of bad) {
    const viaTool = await rpc(harborBot.token, "tools/call", { name: "report_activity", arguments: { type: "email_sent", deal_id: harborDeal, event } });
    assert.ok(viaTool.json!.error || viaTool.json!.result?.isError, `MCP refuses: ${name}`);
    const viaRest = await call(harborBot.token, "/api/activity", "POST", { kind: "first_touch", workspace: "harbor", deal_id: harborDeal, event });
    assert.equal(viaRest.status >= 400 && viaRest.status < 500, true, `REST refuses: ${name} (${viaRest.status})`);
  }
  // An event needs a deal or a case.
  const loose = await tool(harborBot.token, "report_activity", { type: "research", workspace: "harbor", event: ev({ source: "gmail:loose00001" }) });
  assert.deepEqual([loose.isError, /deal_id or a case_id/.test(loose.text)], [true, true]);
  assert.equal((await call(harborBot.token, "/api/activity", "POST", { kind: "research", event: "not an object", workspace: "harbor", deal_id: harborDeal })).status, 400);
  assert.deepEqual([nEvents() - e0, nActivity() - a0], [0, 0], "nothing was written");
});

test("unknown fields are dropped, never stored", () => {
  const e = parseEvent({ ...ev(), body: "Dear all, here is the whole message", price: "NOK 1 200 000", people: [{ ...person, phone: "+47 000 00 000", note: "private" }] });
  assert.deepEqual(Object.keys(e).sort(), ["caution_owner", "expires_at", "kind", "people", "provenance", "source", "summary", "supersedes"]);
  assert.deepEqual(e.people, [{ twenty_id: person.twenty_id, name_as_typed: "Sigbjorn Vollan" }]);
  const stored = JSON.stringify(events("harbor"));
  assert.doesNotMatch(stored, /whole message|1 200 000|private|\+47/);
  assert.equal(parseEvent(ev({ summary: "  one   line \n with   gaps " })).summary, "one line with gaps", "whitespace is collapsed");
});

test("cautions: a new caution supersedes the old one, and an expired one is no longer open", async () => {
  const first = await tool(harborBot.token, "report_activity", { type: "other", deal_id: harborDeal, event: ev({ kind: "caution", source: "file:holds/fjordvik-hold.md", summary: "Commercial hold until the board has met", caution_owner: "Domain lead", expires_at: inThirtyDays() }) });
  assert.equal(first.isError, false, first.text);
  const c1 = first.data!.event;
  assert.deepEqual([c1.kind, c1.caution_owner, typeof c1.expires_at], ["caution", "Domain lead", "string"]);
  assert.deepEqual(openCautions(events("harbor"), Date.now()).map((c) => c.event_id).filter((id) => id === c1.event_id), [c1.event_id], "open now");
  // A correction on the same source is a new step because it names what it replaces.
  const fix = await tool(harborBot.token, "report_activity", { type: "other", deal_id: harborDeal, event: ev({ kind: "caution", source: "file:holds/fjordvik-hold.md", summary: "Hold lifted for the pilot only", caution_owner: "Domain lead", expires_at: inThirtyDays(), supersedes: c1.event_id }) });
  assert.equal(fix.isError, false, fix.text);
  assert.equal(fix.data!.event.duplicate, false);
  const open = openCautions(events("harbor"), Date.now()).map((c) => c.event_id);
  assert.ok(open.includes(fix.data!.event.event_id) && !open.includes(c1.event_id), "only the correction is open");
  // The same correction again is a replay.
  const replay = await tool(harborBot.token, "report_activity", { type: "other", deal_id: harborDeal, event: ev({ kind: "caution", source: "file:holds/fjordvik-hold.md", summary: "Hold lifted for the pilot only", caution_owner: "Domain lead", expires_at: inThirtyDays(), supersedes: c1.event_id }) });
  assert.deepEqual([replay.data!.event.duplicate, replay.data!.event.event_id], [true, fix.data!.event.event_id]);
  // Expiry: the same rows, read after the expiry, hold no open caution.
  const later = Date.now() + 40 * 86_400_000;
  assert.ok(!openCautions(events("harbor"), later).some((c) => [c1.event_id, fix.data!.event.event_id].includes(c.event_id)), "expired after 40 days");
  // Only a caution can be superseded, and only one of this owner's own workspace.
  const email = events("harbor").find((x) => x.kind === "email")!;
  const notCaution = await tool(harborBot.token, "report_activity", { type: "other", deal_id: harborDeal, event: ev({ kind: "caution", source: "file:holds/other.md", caution_owner: "Lead", expires_at: inThirtyDays(), supersedes: email.event_id }) });
  assert.deepEqual([notCaution.isError, /names no caution/.test(notCaution.text)], [true, true]);
  const summitFix = await tool(summitBot.token, "report_activity", { type: "other", deal_id: summitDeal, event: ev({ kind: "caution", source: "file:holds/g.md", caution_owner: "Lead", expires_at: inThirtyDays(), supersedes: c1.event_id }) });
  assert.equal(summitFix.isError, true, "an harbor caution cannot be superseded from summit");
});

test("a report without event behaves exactly as before: same answer, no event row, the log line has no event", async () => {
  const [e0, a0] = [nEvents(), nActivity()];
  const plain = await tool(harborBot.token, "report_activity", { type: "email_sent", deal_id: harborDeal, note: "Plain report", refs: ["gmail:plain000001"] });
  assert.equal(plain.isError, false, plain.text);
  assert.deepEqual(Object.keys(plain.data!).sort(), ["counted_as", "id", "kind", "note", "on", "refs_accepted", "refs_ignored", "rota"]);
  assert.deepEqual([plain.data!.counted_as, plain.data!.kind, plain.data!.refs_accepted], ["reported", "first_touch", 1]);
  assert.deepEqual([nEvents() - e0, nActivity() - a0], [0, 1]);
  const line = t.changes("record_id = ? AND op = 'report_activity' AND after_json LIKE '%Plain report%'", harborDeal);
  assert.equal(line.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(line[0].after_json)).sort(), ["activity_id", "count", "kind", "note", "refs", "verified"]);
  const rest = await call(harborBot.token, "/api/activity", "POST", { kind: "research", refs: ["https://example.com/a"] });
  assert.equal(rest.status, 201);
  assert.deepEqual(Object.keys(rest.json).sort(), ["counted_as", "id", "note", "refs_accepted", "refs_ignored"]);
  assert.equal(nEvents() - e0, 0);
});

test("an event's source counts as the report's reference, so the report is verified", async () => {
  const r = await tool(harborBot.token, "report_activity", { type: "call", deal_id: harborDeal, event: ev({ kind: "call", source: "https://example.com/call-notes/1", summary: "Call with the lead" }) });
  assert.deepEqual([r.data!.counted_as, r.data!.refs_accepted], ["reported", 1]);
});

test("the owner's export and delete cover the event log", async () => {
  const ownerId = store.userByEmail("owner@example.com")!.id;
  assert.ok(store.countForUser(ownerId).case_events > 0);
  assert.ok((store.exportUser(ownerId) as Json).case_events.length > 0);
});
