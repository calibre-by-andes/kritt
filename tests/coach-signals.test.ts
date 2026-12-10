// Coach mastery round 2 (mock model, no network): a deflected question is settled for now, a build-in-house objection stays open until it is
// handled, a buyer who says the decision is not theirs gets the Power question, the suggestion type is always set, one scorecard source
// agrees with itself, and autoplay runs to 24 turns.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { callCost } from "../src/ask.ts";
import { createCoach, type CoachTurn } from "../src/coach.ts";
import { normalizeModel } from "../src/case-model.ts";
import { loadConfig } from "../src/config.ts";
import { analyse, createMemoryStore, newMemory, verdictOf, type Clock } from "../src/meeting-memory.ts";
import { addressesObjection, deferrals, detectObjections, powerState } from "../src/meeting-signals.ts";
import { MAX_AUTOPLAY } from "../src/rehearse.ts";
import { settledChecks } from "../src/scorecard-checks.ts";
import { normalizeScript } from "../src/script.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-signals-")), name);
const config = loadConfig({
  ...process.env, KRITT_DB: tmp("c.sqlite"), KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
});

type Reply = { content: unknown[]; usage?: Record<string, number> };
const mock = {
  queue: [] as Reply[],
  calls: [] as any[],
  async create(body: Record<string, unknown>) {
    if ((body.tools as any[] | undefined)?.[0]?.name === "plan") return { content: [{ type: "tool_use", id: "tu_plan", name: "plan", input: { goal: "Agree a pilot.", arc: ["Discovery", "VisionMatch", "Power", "Plan"], pov: "A hypothesis to confirm.", target_next_step: "A dated pilot." } }], usage: { input_tokens: 4000, output_tokens: 300 } };
    mock.calls.push(structuredClone(body));
    const r = mock.queue.shift();
    if (!r) throw new Error("no scripted reply");
    return r;
  },
};
const use = (name: string, input: unknown): Reply => ({ content: [{ type: "tool_use", id: `tu_${randomUUID().slice(0, 8)}`, name, input }], usage: { input_tokens: 2500, output_tokens: 200 } });
const feed = (...r: Reply[]) => { mock.queue.length = 0; mock.calls.length = 0; mock.queue.push(...r); };
const sug = (say: string, o: Record<string, unknown> = {}) => use("suggest", { say, why: "Serves the next gap", type: "probe", topic: "cause", alternatives: ["Another way in, please.", "A softer way in, please."], segment_hint: "stay", ...o });
const reply = (text: string) => use("reply", { turns: [{ speaker: "Jan Berg", text }], objections_raised: [] });

const app = createApp(config, { askClient: mock as never });
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await harbor.close(); await summit.close(); });
async function call(cookie: string, p: string, method = "GET", body?: unknown) {
  const r = await fetch(base + p, { method, headers: { cookie, ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  try { return { status: r.status, json: JSON.parse(text) as any }; } catch { return { status: r.status, json: text as any }; }
}
await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email: "s@example.com", name: "s", password: "long-password" }) });
const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email: "s@example.com", password: "long-password" }) });
const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
const userId = ((await (await fetch(`${base}/api/auth/me`, { headers: { cookie } })).json()) as any).user.id as string;

const empty = { business_issue: "", problems: [], visionmatch: "", value: "", power: "", plan: "" };
const model = {
  summary: "Bayer wants a calmer way to prepare its audits.", goal: "Agree a pilot.", slot_min: 40,
  our_attendees: [{ name: "Anna Seller", role: "Account lead" }], their_attendees: [{ name: "Jan Berg", role: "Head of Quality" }],
  stakeholders: [
    { id: "s1", name: "Jan Berg", role: "Head of Quality", powers: ["influencer"], cares_about: ["audit readiness"], visionmatch: "One place for evidence", value_business: [], value_personal: [], objections: ["We would build it ourselves"], how_they_talk: "Dry", relationships: [], vp: { ...empty } },
    { id: "s2", name: "Eva Moll", role: "CIO", powers: ["decision_maker"], cares_about: [], visionmatch: "", value_business: [], value_personal: [], objections: [], how_they_talk: "", relationships: [], vp: { ...empty } },
  ],
  checklist: [{ key: "objective.goal", status: "have", note: "Calmer audits", source: "x" }],
  hard_lines: [], verify_flags: [], assets: [],
};
const caseModel = normalizeModel(model, { trust: true });
const SCRIPT = { segments: [{ id: "g1", kind: "opening", title: "Open", minutes: 4, topic: "objective", stakeholder: "s1", lines: [], questions: [{ primary: "What would make this hour worth it?", follow_up: "" }], checks: ["objective.goal"] }] };
const script = normalizeScript(SCRIPT, { slot_min: 40, language: "en", stakeholderIds: ["s1"] });
const ctx = { model: caseModel, script, language: "en", meetingType: "Bayer pilot" };
const S = (text: string): CoachTurn => ({ who: "seller", speaker: "seller", text });
const T = (text: string): CoachTurn => ({ who: "them", speaker: "Jan", text });
const clock: Clock = { mode: "turns", slotMin: 40 };
const an = (turns: CoachTurn[], mem = newMemory(0)) => analyse(mem, { turns, now: 0, clock });
const mkCoach = (memory = createMemoryStore()) => createCoach({ store: app.store, config, spend: () => ({ mode: "ok", message: "" }), meter: (_u, _w, _r, _m, tier, usage) => callCost(tier, usage), client: mock as never, view: () => { throw new Error("unused"); }, speakerOf: () => "client", scriptOf: () => null, memory });
const coach = mkCoach();
const ask = (key: string, turns: CoachTurn[]) => coach.suggest({ userId, ws: "-", context: ctx, view: null, segmentId: "g1", turns, key }) as Promise<any>;

async function newRehearsal(company: string) {
  const c = (await call(cookie, "/api/cases", "POST", { company_name: company })).json;
  await call(cookie, `/api/cases/${c.case.id}/model`, "PUT", { base_version: 0, model });
  feed(use("script", SCRIPT));
  await call(cookie, `/api/cases/${c.case.id}/script/generate`, "POST", { slot_min: 40 });
  return (await call(cookie, `/api/cases/${c.case.id}/rehearsals`, "POST", { stakeholder_ids: ["s1"] })).json.rehearsal.id as string;
}

test("1. a deflected question is settled for now: it is not asked again, a way around it is allowed, a reopened one is free", async () => {
  const asked = [S("Would the 11th or the 18th work for the kickoff?"), T("I can't pick a date yet. Let me come back to you.")];
  assert.equal(deferrals(asked).length, 1);
  assert.match(deferrals(asked)[0].reason, /can't pick a date/);
  const a = an(asked);
  assert.match(a.text, /DEFERRED BY THE BUYER[^\n]*11th or the 18th/);
  const again = verdictOf({ say: "Thanks. So is it the 11th or the 18th?", type: "close", topic: "next_step" }, a, newMemory(0), asked);
  assert.ok(!again.ok && again.hard && /already put off/.test(again.reason));
  assert.equal(verdictOf({ say: "No problem. Shall I hold both the 11th and the 18th until you know?", type: "close", topic: "next_step" }, a, newMemory(0), asked).ok, true, "offering to hold both is a way around it");
  const reopened = [...asked, S("Understood. I will hold both."), T("Actually the 18th is fine.")];
  assert.equal(deferrals(reopened).length, 0, "the buyer reopened it");
  feed(sug("Which date is it then, the 11th or the 18th?", { type: "confirm", topic: "next_step" }), sug("Shall I hold both dates for you until you know?", { type: "confirm", topic: "next_step" }));
  const out = await ask("defer", asked);
  assert.equal(mock.calls.length, 2);
  assert.match(out.suggestion.say, /hold both/);
  assert.match(mock.calls[1].messages[0].content, /RETRY: your last line was rejected because the buyer already put off/);
  assert.equal(deferrals([S("Who decides on this?"), T("That is not my call.")]).length, 0, "a power question answered with not my call is a redirect");
});

test("2. 'we'd build it ourselves' stays open until handled; raised twice it forces a handle line with a probe", async () => {
  const t1 = [S("What causes the repeat findings?"), T("Evidence sits in three places. We'd probably build it ourselves though.")];
  assert.deepEqual(detectObjections(t1).map((o) => [o.kind, o.raised, o.handled]), [["build", 1, false]]);
  const t2 = [...t1, S("Which audit was hardest on the team?"), T("The last one. Like I said, we'd build it ourselves.")];
  const open = an(t2);
  assert.deepEqual(open.openObjections.map((o) => [o.kind, o.raised]), [["build", 2]]);
  assert.match(open.text, /OBJECTIONS: "We would build it ourselves" \(raised 2x, OPEN\)/);
  assert.match(open.text, /OBJECTION OPEN: [^\n]*raised 2x, so it was ignored once already[^\n]*ask ONE probe question about what building it would take: the people, the time, the upkeep, and what else that team would not do/);
  const wrong = verdictOf({ say: "What would a good entry hold?", type: "probe", topic: "fix_vision" }, open, newMemory(0), t2);
  assert.ok(!wrong.ok && !wrong.hard && /objection "We would build it ourselves" is still open/.test(wrong.reason));
  const handle = "Building it is a fair option. What would it take your team to build and maintain it, in people and time, and what would they not do instead?";
  assert.equal(addressesObjection("build", handle), true);
  assert.equal(verdictOf({ say: handle, type: "handle", topic: "other" }, open, newMemory(0), t2).ok, true);
  assert.equal(verdictOf({ say: "Fair enough.", type: "handle", topic: "other" }, open, newMemory(0), t2).ok, false, "a handle line must really take it on");
  const handled = [...t2, S(handle), T("Two engineers for a year, probably.")];
  // The buyer's answer reveals a cost, so the objection stays open until a line contrasts it with the value (see tests/coach-sell-profile.test.ts).
  assert.equal(an(handled).openObjections[0].stage, "answered");
  assert.equal(an([...handled, S("Two engineers for a year is a year of other work that would not get done instead."), T("True.")]).openObjections.length, 0);
  const noCost = [...t2, S(handle), T("I would have to think about it.")];
  assert.equal(an(noCost).openObjections.length, 0, "a probed objection with no cost revealed is not chased");
  assert.equal(detectObjections([...handled, S("Two engineers for a year is real money."), T("Still, we'd build it in house.")]).find((o) => o.kind === "build")!.handled, false, "raised again, it is open again");
  feed(sug("What would a good entry hold?", { type: "probe", topic: "fix_vision" }), sug(handle, { type: "handle", topic: "other" }));
  const out = await ask("build", t2);
  assert.equal(out.suggestion.type, "handle");
  assert.match(mock.calls[1].messages[0].content, /RETRY: your last line was rejected because the buyer's objection/);
  assert.match(mock.calls[0].system[0].text, /raised twice is never ignored/);
});

test("3. the buyer says the decision is not theirs: Power gets asked directly, before any next step", async () => {
  const t = [S("What would a good outcome look like?"), T("Honestly the decision isn't mine. It's not my call.")];
  assert.equal(powerState(t, {}).open, true);
  const a = an(t);
  assert.equal(a.phase, "power");
  assert.ok(a.focus.includes("decider"));
  assert.match(a.text, /POWER IS OPEN AND THE BUYER SAYS THE DECISION IS NOT THEIRS/);
  assert.match(a.text, /who decides and who holds the budget, and how a purchase like this gets approved/);
  const close = verdictOf({ say: "Could we hold 12 January to scope a pilot?", type: "close", topic: "next_step" }, a, newMemory(0), t);
  assert.ok(!close.ok && !close.hard && /decision is not theirs/.test(close.reason));
  assert.equal(verdictOf({ say: "Understood. Who decides on something like this, who funds it, and how does it usually get approved?", type: "probe", topic: "decider" }, a, newMemory(0), t).ok, true);
  const answered = [...t, S("Understood. Who decides on something like this and how does it get approved?"), T("Eva Moll decides. Finance funds it and it goes through procurement.")];
  assert.equal(powerState(answered, {}).open, false);
  assert.equal(verdictOf({ say: "Could we hold 12 January to scope a pilot?", type: "close", topic: "next_step" }, an(answered), newMemory(0), answered).ok, true);
  assert.equal(powerState(t, { decider: true, funding: true }).open, false, "already settled by the case");
  feed(sug("Could we hold 12 January to scope a pilot?", { type: "close", topic: "next_step" }), sug("I hear that. Who decides on this and who funds it, and how does something like it get approved?", { type: "probe", topic: "decider" }));
  const out = await ask("power", t);
  assert.equal(out.suggestion.topic, "decider");
  assert.equal(out.phase, "power");
});

test("4. the suggestion type is always set: model value, fallback open, and a type even when there is no line", async () => {
  feed(use("suggest", { say: "What would make this hour worth it?", why: "x", topic: "issue", alternatives: [], segment_hint: "stay" }));
  const noType = await ask("type-missing", []);
  assert.equal(noType.suggestion.type, "open");
  assert.equal(noType.type, "open");
  assert.equal(noType.topic, "issue");
  feed({ content: [{ type: "text", text: "Tell me what the audits cost you today." }], usage: { input_tokens: 100, output_tokens: 20 } });
  const plain = await ask("type-plain", []);
  assert.equal(plain.suggestion.type, "open");
  assert.equal(plain.type, "open");
  const closed = createMemoryStore();
  Object.assign(closed.get("closed", 0), { nextStep: { state: "agreed", who: true, when: true, why: true, action: true, text: "x" }, closeAfter: "seller:Great, see you then." });
  const end = (await mkCoach(closed).suggest({ userId, ws: "-", context: ctx, view: null, segmentId: "g1", turns: [S("Great, see you then."), T("Thanks."), S("Bye.")], key: "closed" })) as any;
  assert.equal(end.suggestion, null);
  assert.equal(end.type, "close", "no line, but the move that was called for");
  const id = await newRehearsal("Bayer Type");
  feed(use("suggest", { say: "What would make this hour worth it?", why: "x", topic: "issue", alternatives: [], segment_hint: "stay" }), reply("A calmer audit."));
  const step = await call(cookie, `/api/rehearsals/${id}/autoplay`, "POST", {});
  assert.equal(step.status, 200, JSON.stringify(step.json));
  assert.equal(step.json.coach.type, "open");
  assert.equal(step.json.coach.suggestion.type, "open");
  assert.equal(step.json.coach.topic, "issue");
});

test("5. scorecard: filled and missed come from one set, and a transcript that covers the next step and other stakeholders scores them as filled", async () => {
  const view = { topics: [{ id: "power", checks: [{ id: "others", status: "missing" }, { id: "process", status: "missing" }] }, { id: "plan", checks: [{ id: "next_step", status: "missing" }] }] };
  const turns = [
    { role: "seller", speaker: "seller", text: "Who else is involved on your side?" },
    { role: "prospect", speaker: "Jan Berg", text: "Eva Moll signs and legal reviews anything like this." },
    { role: "seller", speaker: "seller", text: "Could we hold 12 January at 10am to scope a pilot?" },
    { role: "prospect", speaker: "Jan Berg", text: "12 January works for me." },
  ];
  const filled = settledChecks({ view, model: caseModel, turns, playedNames: ["Jan Berg"] });
  assert.ok(filled.has("power.others"), "another stakeholder named");
  assert.ok(filled.has("plan.next_step"), "a dated next step the buyer accepted");
  assert.ok(!filled.has("power.decider") && !filled.has("value.metric"));
  const id = await newRehearsal("Bayer Score");
  const steps = [
    [sug("Who else is involved on your side?", { type: "open", topic: "buying_process" }), "Eva Moll signs and legal reviews it."],
    [sug("Could we hold 12 January at 10am to scope a pilot?", { type: "close", topic: "next_step", learned: [{ topic: "buying_process", gist: "Eva signs, legal reviews", outcome: "confirmed" }], next_step: { state: "agreed", who: true, when: true, why: true, action: true, text: "12 January 10am" } }), "12 January works for me."],
  ] as const;
  for (const [coachReply, buyer] of steps) {
    feed(coachReply, reply(buyer));
    assert.equal((await call(cookie, `/api/rehearsals/${id}/autoplay`, "POST", {})).status, 200);
  }
  const card = (await call(cookie, `/api/rehearsals/${id}/end`, "POST")).json.scorecard;
  const missed = new Set<string>(card.questions.missed.map((m: any) => m.key));
  const covered = new Set<string>(card.questions.covered.map((m: any) => m.key));
  assert.ok(card.checks_filled >= 3, `next step, who else and process are filled (got ${card.checks_filled})`);
  assert.equal(card.checks_filled + card.checks_missed, card.checks_total);
  assert.equal(card.topics.reduce((a: number, t: any) => a + t.have, 0), card.checks_filled, "the bars and the count agree");
  for (const k of ["plan.next_step", "power.others", "power.process"]) assert.ok(covered.has(k) && !missed.has(k), `${k} is filled, not missed`);
  assert.equal(card.questions.missed.length + card.questions.covered.length, card.questions.recommended);
  assert.ok(missed.size <= card.checks_missed, "a missed question is always an unfilled check");
});

test("6. autoplay may run to 24 turns", () => {
  assert.equal(MAX_AUTOPLAY, 24);
});
