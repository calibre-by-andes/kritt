// GET /api/service/reconciliation and its ack: auth, the three gap types end to end, attribution, the nudge cycle with an injected clock,
// the workspace wall, and the promise that nothing in the payload is a name. Synthetic names only. Twenty people are injected so the
// test can make them unavailable or truncated; the deals come from the Twenty stub.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { EventInput } from "../src/case-events-store.ts";
import type { PersonFull } from "../src/crm-twenty.ts";
import { DERIVED_PREFIX } from "../src/live-persona.ts";
import type { PersonSources } from "../src/person-lookup.ts";
import { setup } from "./bot-fixture.ts";

const SERVICE = "svc-" + "x".repeat(40);
const DAY = 86_400_000;
const NOW = Date.parse("2026-11-22T10:00:00Z");
const ago = (d: number) => new Date(NOW - d * DAY).toISOString();
let clock = NOW;
let twentyPeople: { people: PersonFull[]; truncated: boolean } | null;
const P1 = randomUUID();
const P_LOST = randomUUID();
twentyPeople = { people: [{ id: P1, name: "Quillon Vandermeer", jobTitle: "CFO", email: null, companyId: null }], truncated: false };
const sources: PersonSources = { people: async () => twentyPeople, directory: async () => null };

const off = await setup();
process.env.KRITT_SERVICE_TOKEN = SERVICE;
process.env.KRITT_SERVICE_OWNER = "owner@example.com";
const t = await setup({ overrides: { reconcile: { sources, now: () => clock } } });
const { call, store } = t;
const noHarbor = await setup({ env: { KRITT_TWENTY_URL_HARBOR: "", KRITT_TWENTY_KEY_HARBOR: "" } });
test.after(async () => { delete process.env.KRITT_SERVICE_TOKEN; delete process.env.KRITT_SERVICE_OWNER; await t.close(); await off.close(); await noHarbor.close(); });

const owner = await t.signUp("owner@example.com");
const other = await t.signUp("other@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;
await noHarbor.signUp("owner@example.com");

const LANE = { purpose: "Keeps the log", why: "The log has to be complete", allowed_actions: ["report_activity"], routines: [] };
async function seat(external: string, name: string, workspaces: string[]) {
  const made = (await call(SERVICE, "/api/service/bots", "POST", { external_id: external, name })).json;
  assert.equal((await call(owner, `/api/bots/${made.bot_id}/lane`, "PUT", { lane: { ...LANE, workspaces } })).status, 200);
  return { id: made.bot_id as string, token: made.token as string };
}
const gBot = await seat("claude-summit", "Claude · Summit", ["summit"]);
const aBot = await seat("claude-harbor", "Claude · Harbor", ["harbor"]);
const unlocked = (await call(SERVICE, "/api/service/bots", "POST", { external_id: "no-lane", name: "No Lane Yet" })).json;
const foreign = await t.makeBot(other, "Other Owner Bot");

let n = 0;
function addEvent(ws: string, botId: string, e: Partial<EventInput> & { kind: EventInput["kind"]; deal_id?: string | null; case_id?: string | null; ts: string }) {
  const { deal_id = null, case_id = null, ts, ...rest } = e;
  const input: EventInput = { people: [], summary: "Sent the secret proposal", source: `https://example.com/secret-proposal-${++n}`, provenance: "live", expires_at: null, caution_owner: null, supersedes: null, ...rest };
  return store.caseEvents.add({ bot_id: botId, owner_id: ownerId }, ws, { deal_id, case_id }, input, ts).event;
}
const newCase = (ws: string, title: string, company: string) => store.cases.create(ownerId, { workspace: ws, company_id: null, opportunity_id: null, title, company_name: company, language: "en" });

// summit: one stale owned deal, one fresh deal with a person Twenty lost, a closed deal, a case nobody owns, a derived case
const D1 = t.addDeal("summit", "Zephyr Quartz Renewal");
const D2 = t.addDeal("summit", "Fresh Lantern Deal");
const D3 = t.addDeal("summit", "Closed Won Deal", "WON");
store.bots.setOwner("deal", `summit:${D1}`, gBot.id, ownerId);
const C1 = newCase("summit", "Boreal Lantern AS prep", "Boreal Lantern AS");
const CD = newCase("summit", `${DERIVED_PREFIX}Derived Test AS`, "Derived Test AS");
addEvent("summit", gBot.id, { kind: "email", deal_id: D2, ts: ago(1), people: [{ twenty_id: P1, name_as_typed: "Quillon Vandermeer" }] });
const lostEvent = addEvent("summit", gBot.id, { kind: "call", deal_id: D2, ts: ago(1), people: [{ twenty_id: P_LOST, name_as_typed: "Marlowe Gonewell" }] });
// harbor: a stale deal owned by the harbor bot and a lapsed caution on it
const AD = t.addDeal("harbor", "Harbor Nebula Deal");
store.bots.setOwner("deal", `harbor:${AD}`, aBot.id, ownerId);
const AC = newCase("harbor", "Harbor Case Prep", "Harbor Case AS");
const harborCaution = addEvent("harbor", aBot.id, { kind: "caution", deal_id: AD, ts: ago(60), expires_at: ago(5), caution_owner: "Ingrid Testlund" });

const get = (ws: string, who = SERVICE) => call(who, `/api/service/reconciliation?ws=${ws}`);
const group = (r: any, botId: string | null) => r.json.groups.find((g: any) => (g.bot?.id ?? null) === botId);
const ack = (ws: string, botKey: string, digest: string, who = SERVICE) => call(who, "/api/service/reconciliation/ack", "POST", { workspace: ws, bot_key: botKey, digest });
const snapshot = () => JSON.stringify([store.reconcile.exportFor(ownerId), store.caseEvents.countFor(ownerId), t.changes().length]);

test("auth: no token 401, unset service 404, bad or missing ws 400, a workspace that is off 404; session, user token and bot token are refused", async () => {
  assert.equal((await get("summit", "")).status, 401);
  assert.equal((await get("summit", "wrong-" + "x".repeat(40))).status, 401);
  assert.equal((await off.call(SERVICE, "/api/service/reconciliation?ws=summit")).status, 404);
  assert.equal((await off.call(SERVICE, "/api/service/reconciliation/ack", "POST", {})).status, 404);
  assert.equal((await call(SERVICE, "/api/service/reconciliation")).status, 400);
  assert.equal((await get("mars")).status, 400);
  assert.equal((await get("summit", owner)).status, 401, "a browser session is not the service");
  const personal = (await call(owner, "/api/tokens", "POST", { label: "mine" })).json.token as string;
  assert.equal((await get("summit", personal)).status, 401);
  assert.ok([401, 403].includes((await get("summit", gBot.token)).status), "a bot token is refused");
  assert.ok([401, 403].includes((await ack("summit", "-", "a".repeat(64), gBot.token)).status));
  assert.equal((await ack("summit", "-", "a".repeat(64), owner)).status, 401);
  await noHarbor.call(SERVICE, "/api/service/bots", "POST", { external_id: "x", name: "Xx" });
  assert.equal((await noHarbor.call(SERVICE, "/api/service/reconciliation?ws=harbor")).status, 404, "harbor is not switched on there");
  assert.equal((await noHarbor.call(SERVICE, "/api/service/reconciliation?ws=summit")).status, 200);
});

test("the three gap types arrive grouped per owner: ids, types, counts and the bot label; unowned work goes to the lane", async () => {
  const before = snapshot();
  const r = await get("summit");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.workspace, r.json.people_check, r.json.deals_check, r.json.stale_days], ["summit", "ok", "ok", 14]);
  const mine = group(r, gBot.id);
  assert.deepEqual(mine.bot, { id: gBot.id, external_id: "claude-summit", name: "Claude · Summit" });
  assert.deepEqual(mine.counts, { stale: 1, unmatched_person: 1, lapsed_caution: 0, pin_due: 0 });
  const stale = mine.gaps.find((g: any) => g.type === "stale");
  assert.deepEqual([stale.record, stale.never, stale.bot_id], [{ kind: "deal", id: D1 }, true, gBot.id]);
  const lost = mine.gaps.find((g: any) => g.type === "unmatched_person");
  assert.deepEqual([lost.record, lost.event_id], [{ kind: "deal", id: D2 }, lostEvent.event_id]);
  const unowned = group(r, null);
  assert.equal(unowned.bot, null);
  assert.deepEqual(unowned.gaps.map((g: any) => [g.type, g.record]), [["stale", { kind: "case", id: C1.id }]]);
  const text = r.text;
  assert.ok(!text.includes(D3), "a closed deal is not a gap");
  assert.ok(!text.includes(CD.id), "a derived case is not a prep case");
  assert.ok(!text.includes(unlocked.bot_id), "a bot with no locked lane is not in the workspace");
  assert.equal(snapshot(), before, "GET writes nothing");
});

test("NO NAMES: no person, company, deal, case title, summary, source or caution owner is in the response", async () => {
  addEvent("summit", gBot.id, { kind: "caution", deal_id: D2, ts: ago(40), expires_at: ago(3), caution_owner: "Ingrid Testlund" });
  const r = await get("summit");
  const keys = new Set(r.json.groups.flatMap((g: any) => g.gaps.flatMap((x: any) => Object.keys(x))));
  for (const k of keys) assert.ok(["type", "record", "event_id", "days", "never", "bot_id"].includes(k as string), `unexpected gap field ${k}`);
  assert.ok(r.json.groups.some((g: any) => g.gaps.some((x: any) => x.type === "lapsed_caution")), "the caution is a gap");
  for (const secret of ["Quillon", "Vandermeer", "Marlowe", "Gonewell", "Zephyr", "Quartz", "Lantern", "Boreal", "Ingrid", "Testlund", "Northwind", "secret-proposal", "Sent the secret", "Derived Test"]) assert.ok(!r.text.includes(secret), `the response must not contain "${secret}"`);
});

test("attribution: a record owner gets it; with no owner the bot that wrote the newest event does; a caution on D2 goes to its writer", async () => {
  const r = await get("summit");
  const lapsed = r.json.groups.flatMap((g: any) => g.gaps).find((g: any) => g.type === "lapsed_caution");
  assert.deepEqual([lapsed.record, lapsed.bot_id, lapsed.days], [{ kind: "deal", id: D2 }, gBot.id, 3]);
});

test("the nudge cycle: due, acked, quiet, a new gap is due, an unchanged group comes back after the renudge window", async () => {
  const first = await get("summit");
  const g = group(first, gBot.id);
  const u = group(first, null);
  assert.deepEqual([g.post, g.last_posted_at, u.post], [true, null, true]);
  assert.equal((await ack("summit", gBot.id, g.digest)).status, 200);
  assert.equal((await ack("summit", "-", u.digest)).status, 200);
  const quiet = await get("summit");
  assert.deepEqual([group(quiet, gBot.id).post, group(quiet, null).post, group(quiet, gBot.id).last_posted_at], [false, false, new Date(NOW).toISOString()]);
  // a new gap in the bot's group changes its digest; the other group is untouched
  addEvent("summit", gBot.id, { kind: "meeting", deal_id: D2, ts: ago(0), people: [{ twenty_id: randomUUID(), name_as_typed: "Another Gone Person" }] });
  const changed = await get("summit");
  assert.deepEqual([group(changed, gBot.id).post, group(changed, null).post], [true, false]);
  assert.notEqual(group(changed, gBot.id).digest, g.digest);
  assert.equal((await ack("summit", gBot.id, group(changed, gBot.id).digest)).status, 200);
  assert.equal(group(await get("summit"), gBot.id).post, false);
  // nothing changes, but the renudge window (7 days) passes
  clock = NOW + 6 * DAY;
  assert.equal(group(await get("summit"), gBot.id).post, false, "six days later it is still quiet");
  clock = NOW + 8 * DAY;
  const later = await get("summit");
  assert.deepEqual([group(later, gBot.id).post, group(later, null).post], [true, true]);
  assert.equal(group(later, gBot.id).digest, group(await get("summit"), gBot.id).digest);
  await ack("summit", gBot.id, group(later, gBot.id).digest);
  await ack("summit", "-", group(later, null).digest);
  const after = await get("summit");
  assert.deepEqual([group(after, gBot.id).post, group(after, null).post], [false, false]);
  clock = NOW;
});

test("ack validates the workspace, the bot key and the digest, and only the owner's bots count", async () => {
  const digest = "b".repeat(64);
  assert.equal((await ack("mars", "-", digest)).status, 400);
  assert.equal((await ack("summit", "bot_unknown", digest)).status, 400);
  assert.equal((await ack("summit", foreign.id, digest)).status, 400, "another person's bot");
  assert.equal((await ack("summit", "", digest)).status, 400);
  assert.equal((await ack("summit", "-", "short")).status, 400);
  assert.equal((await ack("summit", "-", "G".repeat(64))).status, 400);
  assert.equal((await call(SERVICE, "/api/service/reconciliation/ack", "POST", { bot_key: "-", digest })).status, 400);
  assert.equal((await ack("summit", aBot.id, digest)).status, 200, "an owner's bot is a valid key even for another workspace's group");
});

test("the workspace wall: harbor events, deals and bots never appear in summit, and the reverse", async () => {
  const g = await get("summit");
  const a = await get("harbor");
  assert.equal(a.status, 200, a.text);
  for (const id of [AD, harborCaution.event_id, AC.id, aBot.id]) assert.ok(!g.text.includes(id), `summit must not hold ${id}`);
  for (const id of [D1, D2, lostEvent.event_id, C1.id, gBot.id]) assert.ok(!a.text.includes(id), `harbor must not hold ${id}`);
  assert.deepEqual(a.json.groups.flatMap((x: any) => x.gaps.map((y: any) => y.type)).sort(), ["lapsed_caution", "stale", "stale"]);
  assert.deepEqual(group(a, aBot.id).counts, { stale: 1, unmatched_person: 0, lapsed_caution: 1, pin_due: 0 });
  assert.equal(group(a, null).gaps[0].record.id, AC.id);
});

test("people_check is skipped when Twenty people are unavailable or truncated: no unmatched_person gaps, and it says so", async () => {
  for (const down of [null, { people: [], truncated: true }]) {
    twentyPeople = down;
    const r = await get("summit");
    assert.equal(r.json.people_check, "skipped");
    assert.equal(r.json.groups.flatMap((x: any) => x.gaps).filter((y: any) => y.type === "unmatched_person").length, 0);
    assert.ok(r.json.groups.flatMap((x: any) => x.gaps).some((y: any) => y.type === "stale"), "the other checks still run");
  }
  twentyPeople = { people: [{ id: P1, name: "Quillon Vandermeer", jobTitle: "CFO", email: null, companyId: null }], truncated: false };
  assert.equal((await get("summit")).json.people_check, "ok");
});
