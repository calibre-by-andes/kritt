// Retracting a wrongly logged case event. The log stays append-only: a retraction is itself a logged, attributable event that names the
// event it withdraws. Readers (last contact, steps, the person page, open cautions, the deals and cases a person is on) leave the
// withdrawn event out and show only a count. London style: the report route and the store run for real, Twenty is a stand-in.
// Fictional names only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PersonFull } from "../src/crm-twenty.ts";
import { createPersonLookup, type PersonSources } from "../src/person-lookup.ts";
import { renderPersonPage } from "../src/person-page.ts";
import { setup } from "./bot-fixture.ts";

const t = await setup({ mcp: true });
const { call, store, base } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const other = await t.signUp("other@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const LANE = { purpose: "Keeps the case log", why: "Every step of a case is written down", allowed_actions: ["report_activity"], routines: [{ id: "mail", kind: "first_touch", label: "First-touch emails", target: 5, days: ALL_DAYS }] };
const lock = async (bot: { id: string }, workspaces: string[], cookie = owner) => assert.equal((await call(cookie, `/api/bots/${bot.id}/lane`, "PUT", { lane: { ...LANE, workspaces } })).status, 200);
const harborBot = await t.makeBot(owner, "Harbor Scribe");
const summitBot = await t.makeBot(owner, "Summit Scribe");
const theirBot = await t.makeBot(other, "Their Scribe");
await lock(harborBot, ["harbor"]);
await lock(summitBot, ["summit"]);
await lock(theirBot, ["harbor"], other);

const DAY = 86_400_000;
const daysAgo = (d: number) => new Date(Date.now() - d * DAY + 60_000).toISOString();
const inThirtyDays = () => new Date(Date.now() + 30 * DAY).toISOString();
let n = 0;
const src = () => `gmail:rt${String(++n).padStart(10, "0")}`;
const count = (sql: string) => Number((store.prepare(sql).get() as { n: number }).n);
const nEvents = () => count("SELECT COUNT(*) AS n FROM case_events");
const nActivity = () => count("SELECT COUNT(*) AS n FROM bot_activity");
const nChanges = () => t.changes("op = 'report_activity'").length;
const rota = async () => (await call(owner, "/api/rota")).json.bots;

type Json = Record<string, any>;
const harborDeal = t.addDeal("harbor", "Havnvik pilot");
const secondDeal = t.addDeal("harbor", "Havnvik expansion");
const theirDeal = t.addDeal("harbor", "Skjerstad pilot");
const summitDeal = t.addDeal("summit", "Brekka renewal");
const caseId = (await call(owner, "/api/cases", "POST", { workspace: "harbor", opportunity_id: harborDeal, company_name: "Havnvik", title: "Prep for Havnvik" })).json.case.id as string;

// POST /api/activity takes no case_id (only the MCP tool does), so a report on a prep case goes through the tool and is shaped like an HTTP answer.
async function viaTool(token: string, body: Json) {
  const { kind, ...rest } = body;
  const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "report_activity", arguments: { type: kind, ...rest } } }) });
  const out = JSON.parse(await res.text());
  const failed = Boolean(out.result?.isError) || Boolean(out.error);
  const text: string = out.result?.content?.[0]?.text ?? out.error?.message ?? "";
  const json: Json = failed ? { error: text } : JSON.parse(out.result.content[1].text);
  return { status: failed ? 400 : 201, json, text: failed ? text : JSON.stringify(json) };
}
const post = (token: string, body: Json) => {
  const full: Json = { kind: "reply", workspace: "harbor", refs: ["gmail:18c1f2a3b4"], ...body };
  return full.case_id ? viaTool(token, full) : call(token, "/api/activity", "POST", full);
};
/** Logs one event as the Harbor bot and returns it. */
async function log(event: Json, where: Json = { deal_id: harborDeal }, extra: Json = {}) {
  const r = await post(harborBot.token, { ...where, ...extra, event: { kind: "email", summary: "Sent the follow-up", source: src(), ...event } });
  assert.equal(r.status, 201, r.text);
  return r.json.event as Json;
}
const retraction = (target: string, extra: Json = {}) => ({ kind: "retraction", supersedes: target, summary: "A draft that was never sent", source: "file:notes/never-sent.md", ...extra });
const retract = (target: string, extra: Json = {}, where: Json = { deal_id: harborDeal }, bot = harborBot, body: Json = {}) => post(bot.token, { ...where, ...body, event: retraction(target, extra) });

const sourcesFor = (people: PersonFull[]): PersonSources => ({
  async people() { return { people, truncated: false }; },
  async directory() { return { deals: new Map(), companies: new Map() }; },
});
const twentyPerson = (name: string): { who: { twenty_id: string; name_as_typed: string }; full: PersonFull } => {
  const id = randomUUID();
  return { who: { twenty_id: id, name_as_typed: name }, full: { id, name, jobTitle: "Port director", email: null, companyId: null } };
};
const lookup = async (p: ReturnType<typeof twentyPerson>, query: string) => {
  const r = await createPersonLookup({ store, sources: sourcesFor([p.full]) }).lookup(ownerId, "harbor", query);
  assert.equal(r.status, "match");
  return r;
};

test("a retraction hides the event from last contact, steps, the person page and the deals a person is on, and leaves a count", async () => {
  const p = twentyPerson("Gunnhild Rekdal");
  await log({ kind: "email", people: [p.who], summary: "Intro mail to the harbour office" }, { deal_id: harborDeal }, { occurred_at: daysAgo(10) });
  const wrong = await log({ kind: "call", people: [p.who], summary: "Called about the expansion budget" }, { deal_id: secondDeal });
  const before = (await lookup(p, "Gunnhild")).candidates[0];
  assert.equal(before.last_contact!.event_id, wrong.event_id);
  assert.deepEqual(before.deals.map((d) => d.deal_id).sort(), [harborDeal, secondDeal].sort());
  assert.equal(before.retracted, 0);

  const r = await retract(wrong.event_id, {}, { deal_id: secondDeal });
  assert.equal(r.status, 201, r.text);

  const after = (await lookup(p, "Gunnhild")).candidates[0];
  assert.equal(after.last_contact!.summary, "Intro mail to the harbour office");
  assert.deepEqual(after.recent.map((e) => e.summary), ["Intro mail to the harbour office"]);
  assert.deepEqual(after.deals.map((d) => d.deal_id), [harborDeal], "the deal where the withdrawn event was the only one is gone");
  assert.equal(after.retracted, 1);
  const page = renderPersonPage(after, "harbor");
  assert.match(page, /retracted: 1/);
  assert.doesNotMatch(page, /expansion budget|never sent/);
  assert.doesNotMatch(page, new RegExp(secondDeal));
  assert.equal(store.caseEvents.get(ownerId, "harbor", wrong.event_id)!.summary, "Called about the expansion budget", "the row stays");
});

test("a retraction hides a case-only event, and the case drops out of the person's cases", async () => {
  const p = twentyPerson("Eirik Lunde");
  const wrong = await log({ kind: "deck", people: [p.who], summary: "Sent deck v3 to the board" }, { case_id: caseId, deal_id: undefined });
  assert.deepEqual((await lookup(p, "Eirik")).candidates[0].cases.map((c) => c.case_id), [caseId]);
  assert.equal((await retract(wrong.event_id, {}, { case_id: caseId })).status, 201);
  const after = (await lookup(p, "Eirik")).candidates[0];
  assert.deepEqual([after.cases, after.last_contact, after.recent, after.retracted], [[], null, [], 1]);
});

test("a retracted caution is no longer open, and retracting a correction reopens the caution it replaced", async () => {
  const p = twentyPerson("Solveig Aune");
  const caution = (extra: Json = {}) => ({ kind: "caution", people: [p.who], source: src(), caution_owner: "Domain lead", expires_at: inThirtyDays(), ...extra });
  const hold = await log(caution({ summary: "Commercial hold until the board has met" }));
  assert.equal((await lookup(p, "Solveig")).candidates[0].open_cautions.length, 1);
  assert.equal((await retract(hold.event_id)).status, 201);
  const gone = (await lookup(p, "Solveig")).candidates[0];
  assert.deepEqual([gone.open_cautions.length, gone.retracted], [0, 1]);

  const first = await log(caution({ summary: "Pricing is frozen for this account" }));
  const fix = await log(caution({ summary: "Pricing freeze lifted for the pilot", supersedes: first.event_id }));
  assert.deepEqual((await lookup(p, "Solveig")).candidates[0].open_cautions.map((c) => c.event_id), [fix.event_id]);
  assert.equal((await retract(fix.event_id, { source: "file:notes/wrong-lift.md" })).status, 201);
  assert.deepEqual((await lookup(p, "Solveig")).candidates[0].open_cautions.map((c) => c.event_id), [first.event_id], "a withdrawn correction replaces nothing");
});

test("a wrong or foreign target is refused with a plain 400 and nothing is written", async () => {
  const mine = await log({ summary: "Mail to the programme lead" });
  const onCase = await log({ summary: "Case note mail" }, { case_id: caseId, deal_id: undefined });
  const theirs = await post(theirBot.token, { deal_id: theirDeal, event: { kind: "email", summary: "Their mail", source: src() } });
  assert.equal(theirs.status, 201, theirs.text);
  const summit = await post(summitBot.token, { workspace: "summit", deal_id: summitDeal, event: { kind: "email", summary: "Summit mail", source: src() } });
  assert.equal(summit.status, 201, summit.text);
  const dealMail = await log({ summary: "Another mail" });
  const dealMail2 = await log({ summary: "Deal mail" });
  const done = await retract(mine.event_id);
  assert.equal(done.status, 201);
  const retractionId = done.json.event.event_id as string;

  const [e0, a0, c0] = [nEvents(), nActivity(), nChanges()];
  const refuse = async (label: string, r: { status: number; json: Json; text: string }, pattern: RegExp) => {
    assert.equal(r.status, 400, `${label}: ${r.text}`);
    assert.match(r.json.error ?? r.text, pattern, label);
  };
  await refuse("another owner", await retract(theirs.json.event.event_id), /names no event in this workspace/);
  await refuse("another workspace", await post(summitBot.token, { workspace: "summit", deal_id: summitDeal, event: retraction(mine.event_id) }), /names no event in this workspace/);
  await refuse("the other way round", await retract(summit.json.event.event_id), /names no event in this workspace/);
  await refuse("unknown id", await retract("evt_doesnotexist01"), /names no event in this workspace/);
  await refuse("wrong deal", await retract(dealMail.event_id, {}, { deal_id: secondDeal }), /another deal or case/);
  await refuse("deal named for a case event", await retract(onCase.event_id, {}, { deal_id: harborDeal }), /another deal or case/);
  await refuse("case named for a deal event", await retract(dealMail2.event_id, {}, { case_id: caseId }), /another deal or case/);
  await refuse("a retraction of a retraction", await retract(retractionId, { source: "file:notes/oops.md" }), /cannot be retracted/);
  await refuse("no reason", await post(harborBot.token, { deal_id: harborDeal, event: { kind: "retraction", supersedes: onCase.event_id, source: "file:notes/x.md" } }), /summary/);
  await refuse("blank reason", await retract(onCase.event_id, { summary: "   " }, { case_id: caseId }), /summary/);
  await refuse("reason over 200 characters", await retract(onCase.event_id, { summary: "x".repeat(201) }, { case_id: caseId }), /200/);
  await refuse("no target", await post(harborBot.token, { deal_id: harborDeal, event: { kind: "retraction", summary: "Wrong", source: "file:notes/x.md" } }), /supersedes/);
  await refuse("malformed target", await retract("not-an-event-id"), /supersedes/);
  await refuse("no source", await post(harborBot.token, { deal_id: harborDeal, event: { kind: "retraction", supersedes: onCase.event_id, summary: "Wrong" } }), /source/);
  await refuse("free words as source", await retract(onCase.event_id, { source: "my own recollection" }, { case_id: caseId }), /reference/);
  await refuse("people on a retraction", await retract(onCase.event_id, { people: [{ twenty_id: null, name_as_typed: "Gunnhild Rekdal" }] }, { case_id: caseId }), /no people/);
  await refuse("caution fields on a retraction", await retract(onCase.event_id, { expires_at: inThirtyDays(), caution_owner: "Lead" }, { case_id: caseId }), /caution event only/);
  await refuse("provenance backfill on a retraction", await retract(onCase.event_id, { provenance: "backfill" }, { case_id: caseId }), /live/);
  assert.deepEqual([nEvents(), nActivity(), nChanges()], [e0, a0, c0], "nothing was written by any refusal");
  assert.equal(store.caseEvents.retractionOf(ownerId, "harbor", onCase.event_id), null);
});

test("a bot that is not bound to the workspace is refused before any event is looked at", async () => {
  const mine = await log({ summary: "Mail for the lane check" });
  const r = await post(summitBot.token, { workspace: "harbor", deal_id: harborDeal, event: retraction(mine.event_id) });
  assert.equal(r.status, 403, r.text);
  assert.equal(store.caseEvents.retractionOf(ownerId, "harbor", mine.event_id), null);
});

test("retracting twice creates nothing new and returns the first retraction; a replay does too", async () => {
  const wrong = await log({ summary: "A draft we never sent" });
  const first = await retract(wrong.event_id);
  assert.equal(first.status, 201);
  assert.equal(first.json.event.kind, "retraction");
  assert.equal(first.json.event.supersedes, wrong.event_id);
  assert.equal(first.json.event.duplicate, false);
  const [e0, a0, c0] = [nEvents(), nActivity(), nChanges()];

  const replay = await retract(wrong.event_id);
  const second = await retract(wrong.event_id, { summary: "Withdrawing it again", source: "file:notes/second-look.md" });
  for (const r of [replay, second]) {
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.json.id, r.json.counted_as, r.json.event.duplicate, r.json.event.event_id], [null, "duplicate", true, first.json.event.event_id]);
  }
  assert.deepEqual([nEvents(), nActivity(), nChanges()], [e0, a0, c0]);
});

test("a retraction writes no activity row and never moves the rota; it still leaves an attributed event and a change-log line", async () => {
  const live = await post(harborBot.token, { count: 3, deal_id: harborDeal, event: { kind: "email", summary: "A mail that was not sent", source: src() } });
  assert.equal(live.status, 201);
  const before = await rota();
  const [a0, e0, c0] = [nActivity(), nEvents(), nChanges()];
  const r = await retract(live.json.event.event_id, {}, { deal_id: harborDeal }, harborBot, { count: 9 });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual([r.json.id, r.json.counted_as], [null, "retraction"]);
  assert.deepEqual([nActivity(), nEvents(), nChanges()], [a0, e0 + 1, c0 + 1]);
  assert.deepEqual(await rota(), before);
  const row = store.caseEvents.get(ownerId, "harbor", r.json.event.event_id)!;
  assert.deepEqual([row.actor.bot_id, row.provenance, row.people, row.expires_at, row.caution_owner], [harborBot.id, "live", [], null, null]);
  const line = t.changes("op = 'report_activity'").at(-1);
  assert.deepEqual([JSON.parse(line.after_json).activity_id, JSON.parse(line.after_json).event_kind], [null, "retraction"]);
});

test("a backfill event older than 35 days can be retracted, and the retraction needs no occurred_at", async () => {
  const p = twentyPerson("Margit Dahle");
  const old = await post(harborBot.token, { deal_id: harborDeal, occurred_at: daysAgo(400), event: { kind: "email", people: [p.who], summary: "Recovered intro mail", source: src(), provenance: "backfill" } });
  assert.equal(old.status, 201, old.text);
  assert.equal((await lookup(p, "Margit")).candidates[0].recent.length, 1);
  const r = await retract(old.json.event.event_id);
  assert.equal(r.status, 201, r.text);
  assert.ok(Math.abs(Date.parse(r.json.event.ts) - Date.now()) < 60_000, "the retraction is dated now");
  const after = (await lookup(p, "Margit")).candidates[0];
  assert.deepEqual([after.recent, after.last_contact, after.deals, after.retracted], [[], null, [], 1]);
});

test("the MCP tool report_activity takes a retraction and answers with the retraction event", async () => {
  const wrong = await log({ summary: "A step that never happened" });
  const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${harborBot.token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "report_activity", arguments: { type: "other", deal_id: harborDeal, event: retraction(wrong.event_id) } } }) });
  const body = JSON.parse(await res.text());
  assert.equal(body.result?.isError ?? false, false, JSON.stringify(body));
  const out = JSON.parse(body.result.content[1].text);
  assert.deepEqual([out.counted_as, out.event.kind, out.event.supersedes], ["retraction", "retraction", wrong.event_id]);
});
