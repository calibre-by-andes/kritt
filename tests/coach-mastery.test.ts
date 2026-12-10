// The "Say next" coach as a meeting master (mock model, no network): the ledger stops a re-asked topic, the arc weighs gaps against time,
// a buyer who asks for our view gets a Share from the case hypothesis, a weak next step is pushed once, an agreed one closes the meeting
// and nothing more is suggested, a double send is dropped, the plan is one Sonnet call per meeting, and a scripted autoplay shows the arc.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { callCost, PRICES } from "../src/ask.ts";
import { buildCoachSystem, COACH_TYPES, createCoach, normalizeSuggestion, type CoachTurn } from "../src/coach.ts";
import { normalizeModel } from "../src/case-model.ts";
import { loadConfig } from "../src/config.ts";
import { analyse, CLOSED_NOTE, coveredByCase, createMemoryStore, isFarewell, asksForView, newMemory, similarity, type Memory } from "../src/meeting-memory.ts";
import { MAX_AUTOPLAY } from "../src/rehearse.ts";
import { normalizeScript } from "../src/script.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { isDuplicateSend, DUPLICATE_SEND_MS } from "../web/coach-core.js";
import { sayHtml } from "../web/live-view.js";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const env = (db: string) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
});
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-mastery-")), name);

type Reply = { content: unknown[]; usage?: Record<string, number> };
const mock = {
  queue: [] as Reply[],
  calls: [] as any[],
  plans: [] as any[],
  async create(body: Record<string, unknown>) {
    if ((body.tools as any[] | undefined)?.[0]?.name === "plan") {
      mock.plans.push(structuredClone(body));
      return { content: [{ type: "tool_use", id: "tu_plan", name: "plan", input: { goal: "Agree a pilot with the quality team.", arc: ["Discovery of the repeat findings", "VisionMatch: one place for review evidence", "Power: who signs", "Plan: a dated pilot"], pov: "One place for review evidence may calm the audit cycle. A hypothesis to confirm.", target_next_step: "Simon and the QA lead meet us on a named date to scope the pilot." } }], usage: { input_tokens: 4500, output_tokens: 320 } };
    }
    mock.calls.push(structuredClone(body));
    const r = mock.queue.shift();
    if (!r) throw new Error("no scripted reply");
    return r;
  },
};
const U = (input = 2500, output = 200) => ({ input_tokens: input, output_tokens: output });
const use = (name: string, input: unknown, usage = U()): Reply => ({ content: [{ type: "tool_use", id: `tu_${randomUUID().slice(0, 8)}`, name, input }], usage });
const feed = (...r: Reply[]) => { mock.queue.length = 0; mock.calls.length = 0; mock.plans.length = 0; mock.queue.push(...r); };
const sug = (say: string, o: Record<string, unknown> = {}) => use("suggest", { say, why: "Serves the next gap", type: "probe", topic: "cause", alternatives: ["Another way in, please.", "A softer way in, please."], segment_hint: "stay", ...o });
const reply = (text: string) => use("reply", { turns: [{ speaker: "Simon Larch", text }], objections_raised: [] });

const config = loadConfig(env(tmp("c.sqlite")));
const app = createApp(config, { askClient: mock as never });
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await harbor.close(); await summit.close(); });

async function signUp(email: string) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return { cookie, id: ((await (await fetch(`${base}/api/auth/me`, { headers: { cookie } })).json()) as any).user.id as string };
}
async function call(cookie: string, p: string, method = "GET", body?: unknown) {
  const r = await fetch(base + p, { method, headers: { cookie, ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, json: parsed };
}
const seller = await signUp("seller@example.com");

const empty = { business_issue: "", problems: [], visionmatch: "", value: "", power: "", plan: "" };
const model = {
  summary: "Orchard wants a calmer way to run its quality reviews.",
  goal: "Agree a pilot with the quality team.",
  slot_min: 40,
  our_attendees: [{ name: "Anna Seller", role: "Account lead" }],
  their_attendees: [{ name: "Simon Larch", role: "Head of Quality" }],
  stakeholders: [
    { id: "s1", name: "Simon Larch", role: "Head of Quality", powers: ["decision_maker"], cares_about: ["audit readiness"], visionmatch: "One place for review evidence", value_business: [], value_personal: [], objections: ["We already have a validated system"], how_they_talk: "Dry, precise", relationships: [], vp: { ...empty, business_issue: "Audit findings keep recurring" } },
  ],
  checklist: [
    { key: "objective.goal", status: "have", note: "Calmer quality reviews before the 2027 audit", source: "x" },
    { key: "problems.cause", status: "ask", question: "What causes the repeat findings?" },
    { key: "power.decider", status: "missing", question: "Who signs the pilot?" },
  ],
  hard_lines: [{ text: "Never quote a price" }],
  verify_flags: [],
  assets: [],
};
const SCRIPT = {
  segments: [
    { id: "g1", kind: "opening", title: "Open", minutes: 4, topic: "objective", stakeholder: "s1", lines: ["Thanks for making time."], questions: [{ primary: "What would make this hour worth it?", follow_up: "" }], checks: ["objective.goal"] },
    { id: "g2", kind: "discovery", title: "Problems behind the findings", minutes: 10, topic: "problems", stakeholder: "s1", lines: [], questions: [{ primary: "What causes the repeat findings?", follow_up: "" }], checks: ["problems.cause"] },
  ],
};
const caseModel = normalizeModel(model, { trust: true });
const script = normalizeScript(SCRIPT, { slot_min: 40, language: "en", stakeholderIds: ["s1"] });
const ctx = { model: caseModel, script, language: "en", meetingType: "Orchard pilot" };

const S = (text: string): CoachTurn => ({ who: "seller", speaker: "seller", text });
const T = (text: string): CoachTurn => ({ who: "them", speaker: "Simon Larch", text });
let clock = 1_000_000;
const coach = createCoach({
  store: app.store, config, spend: () => ({ mode: "ok", message: "" }), meter: (_u, _w, _r, _m, tier, usage) => callCost(tier, usage), client: mock as never, now: () => clock,
  view: () => { throw new Error("not used"); }, speakerOf: () => "client", scriptOf: () => null, memory: createMemoryStore(),
});
const ask = (key: string, turns: CoachTurn[], extra: Record<string, unknown> = {}) => coach.suggest({ userId: seller.id, ws: "-", context: ctx, view: null, segmentId: "g1", turns, key, ...extra }) as Promise<any>;
const userMsg = (i: number) => mock.calls[i].messages[0].content as string;

test("the ledger prevents a repeat topic: a confirmed topic is never asked again, and the retry names why", async () => {
  const k = "ledger-confirmed";
  feed(sug("Who signs off on a pilot like this?", { topic: "decider" }));
  await ask(k, []);
  // The buyer answered. The model, ignoring the ledger, asks the same topic in new words; the guard sends it back once.
  feed(
    sug("And who finally signs it off at the end?", { topic: "decider", learned: [{ topic: "decider", gist: "Simon signs, finance for budget", outcome: "confirmed" }] }),
    sug("Who holds the budget for it?", { topic: "budget" }),
  );
  const out = await ask(k, [S("Who signs off on a pilot like this?"), T("Simon signs, and finance for the budget side.")]);
  assert.equal(mock.calls.length, 2, "one rejected line and one retry");
  assert.equal(out.suggestion.topic, "budget");
  assert.match(userMsg(0), /Decision maker \[decider\]: confirmed/, "the ledger shows the answered topic");
  assert.match(userMsg(0), /Do not ask about these topics again:.*decider \(confirmed\)/);
  assert.match(userMsg(1), /RETRY: your last line was rejected because the topic decider is already covered/);
});

test("a deflected topic gets one new angle, then the coach moves on; 'will check' is covered at once", async () => {
  const k = "ledger-deflected";
  feed(sug("Where do the repeat findings come from?", { topic: "cause" }));
  await ask(k, []);
  const first = [S("Where do the repeat findings come from?"), T("I don't have a view on that yet.")];
  feed(sug("If you had to pick, is it more the tools or the handovers?", { topic: "cause" }));
  const angle = await ask(k, first);
  assert.equal(mock.calls.length, 1, "one deflection: a different angle is allowed");
  assert.equal(angle.suggestion.topic, "cause");
  const second = [...first, S("If you had to pick, is it more the tools or the handovers?"), T("I can't say that.")];
  feed(sug("Which audit was the hardest on the team?", { topic: "cause" }), sug("What does a repeat finding cost you before an audit?", { topic: "impact" }));
  const moved = await ask(k, second);
  assert.equal(mock.calls.length, 2, "deflected twice: the third ask is sent back");
  assert.equal(moved.suggestion.topic, "impact");
  assert.match(userMsg(1), /was deflected twice/);
  // "I would have to check" settles the topic for this meeting: no second ask at all.
  const k2 = "ledger-check";
  feed(sug("What is the budget for this?", { topic: "budget" }));
  await ask(k2, []);
  feed(sug("Could you give me a rough budget range?", { topic: "budget" }), sug("Who else needs to be comfortable with this?", { topic: "buying_process" }));
  const checked = await ask(k2, [S("What is the budget for this?"), T("I would have to check that with finance.")]);
  assert.equal(checked.suggestion.topic, "buying_process");
  assert.match(userMsg(1), /already covered \(will_check\)/);
});

test("a line the seller already used is never suggested again, even in new topic clothes", async () => {
  const k = "repeat-text";
  feed(sug("Where does the register stop today for a squad, in your view?", { topic: "issue" }));
  await ask(k, []);
  const turns = [S("Where does the register stop today for a squad, in your view?"), T("Mostly automatic for agents in the hub, not for everything.")];
  feed(sug("Where does the register stop today for a squad, in your view?", { topic: "other" }), sug("What would a good entry have to hold?", { topic: "fix_vision" }));
  const out = await ask(k, turns);
  assert.equal(out.suggestion.topic, "fix_vision");
  assert.match(userMsg(1), /repeats a line the seller already used/);
  assert.ok(similarity("Where does the register stop today for a squad?", "Where does the register stop today for a squad, in your view?") > 0.85);
});

test("a buyer who asks 'where do you see the gap' gets a Share built from the case hypothesis, never 'I have no view'", async () => {
  assert.ok(asksForView("So where do you see the gap?") && asksForView("What are you seeing elsewhere?") && !asksForView("We have an Agent Hub already."));
  const k = "share";
  feed(sug("What would make this hour worth it?", { type: "open", topic: "issue" }));
  await ask(k, []);
  const turns = [S("What would make this hour worth it?"), T("We already have an Agent Hub with an agent card per agent. So where do you see the gap?")];
  // A model that keeps asking is sent back once, and the retry shares the hypothesis.
  feed(
    sug("Of the uses outside the hub, which would you most want covered?", { type: "probe", topic: "impact" }),
    sug("Here is how I read it so far: review evidence sits in too many places, and one place for it would calm the audit cycle. Does that match what you see?", { type: "share", topic: "visionmatch" }),
  );
  const out = await ask(k, turns);
  assert.equal(mock.calls.length, 2);
  assert.equal(out.suggestion.type, "share");
  assert.match(out.suggestion.say, /one place for it/);
  assert.match(userMsg(0), /THE BUYER JUST ASKED FOR OUR VIEW/);
  assert.match(userMsg(0), /Never say you have no view/);
  const system = mock.calls[0].system[0].text as string;
  assert.match(system, /VISIONMATCH HYPOTHESIS[\s\S]*One place for review evidence/, "the hypothesis is in the cached case block");
  assert.match(userMsg(1), /RETRY: .*must be a share/);
  // A model that shares at once costs one call.
  const k2 = "share-direct";
  feed(sug("What would make this hour worth it?", { type: "open", topic: "issue" }));
  await ask(k2, []);
  feed(sug("From what I see, one place for review evidence would help. Is that how it looks to you?", { type: "share", topic: "visionmatch" }));
  const direct = await ask(k2, turns);
  assert.equal(mock.calls.length, 1);
  assert.equal(direct.suggestion.type, "share");
});

test("suggestion types are limited to open, probe, confirm, share, handle and close; old names map; one question per line", async () => {
  assert.deepEqual([...COACH_TYPES], ["open", "probe", "confirm", "share", "handle", "close"]);
  for (const t of COACH_TYPES) assert.equal(normalizeSuggestion({ say: "x", type: t }, null)!.type, t);
  assert.deepEqual(["question", "bridge", "answer-objection", "demo-step", "close", "weird", undefined].map((t) => normalizeSuggestion({ say: "x", type: t }, null)!.type), ["open", "probe", "handle", "share", "close", "open", "open"]);
  assert.equal(normalizeSuggestion({ say: "Fair point. Who signs? And by when? And who else?" }, null)!.say, "Fair point. Who signs?", "no stacked questions: the line ends at its first question");
  feed(sug("Hello there.", { type: "bogus", topic: "nonsense" }));
  const out = await ask("types", []);
  assert.ok((COACH_TYPES as readonly string[]).includes(out.suggestion.type));
  assert.equal(out.suggestion.topic, "other");
  const schema = mock.calls[0].tools[0].input_schema.properties;
  assert.deepEqual(schema.type.enum, [...COACH_TYPES], "the tool itself only offers the allowed set");
});

test("close discipline: a weak next step is pushed once, an agreed one closes, then nothing more is suggested", async () => {
  const k = "close";
  feed(sug("Thanks for making time. Where would you like to start?", { type: "open", topic: "issue" }));
  await ask(k, []);
  // The buyer accepts a next step with no names and a wait: the coach reports it, then pushes back once, politely.
  const t1 = [S("Thanks for making time. Where would you like to start?"), T("Possibly, send me a note. My calendar is packed until mid December.")];
  feed(sug("Thank you, that helps. Who should join, and could we hold a slot before mid December?", { type: "close", topic: "next_step", next_step: { state: "agreed", who: false, when: false, why: true, action: true, text: "A note, then a session" } }));
  const push = await ask(k, t1);
  assert.equal(push.suggestion.type, "close");
  assert.equal(push.phase, "plan");
  assert.equal(coach.memory.peek(k)!.pushes, 1);
  // Still vague, and the buyer says goodbye: no second push. Close it.
  const t2 = [...t1, S(push.suggestion.say), T("I can't name anyone yet. Thanks, speak after mid December.")];
  feed(sug("Understood. I will send the note today and nudge you in mid December. Thank you, Simon.", { type: "close", topic: "next_step" }));
  const close = await ask(k, t2);
  assert.match(userMsg(0), /CLOSE NOW/);
  assert.ok(!/push back once/.test(userMsg(0)), "the one push was used");
  assert.equal(close.suggestion.type, "close");
  // The seller says it and the buyer answers: the meeting is closed. No model call, no suggestion.
  const t3 = [...t2, S(close.suggestion.say), T("Thanks, bye.")];
  feed();
  const done = await ask(k, t3);
  assert.equal(done.closed, true);
  assert.equal(done.suggestion, null);
  assert.equal(done.note, CLOSED_NOTE);
  assert.equal(done.phase, "closed");
  assert.equal(mock.calls.length, 0);
  assert.equal((await ask(k, t3)).closed, true);
});

test("an agreed, strong next step switches a model that wanted to keep asking to Close in the same call", async () => {
  const k = "strong";
  feed(sug("Where would you like to start?", { type: "open", topic: "issue" }));
  await ask(k, []);
  const turns = [S("Where would you like to start?"), T("A walkthrough on 12 January with Eva from QA and me works.")];
  const agreed = { state: "agreed", who: true, when: true, why: true, action: true, text: "Walkthrough on 12 January with Simon and Eva" };
  feed(sug("Good, and what is the main cost of the repeat findings?", { type: "probe", topic: "impact", next_step: agreed }), sug("Great. I will send the invite for 12 January with you and Eva. Thank you, Simon.", { type: "close", topic: "next_step" }));
  const out = await ask(k, turns);
  assert.equal(out.suggestion.type, "close");
  assert.equal(mock.calls.length, 2);
  assert.match(userMsg(1), /CLOSE NOW/);
  assert.equal(coach.memory.peek(k)!.pushes, 0, "a strong step needs no push");
});

test("the arc weighs gaps against the time left: power and the next step come before more discovery", () => {
  const mem: Memory = newMemory();
  mem.reported = { objective: { gist: "calmer reviews", outcome: "confirmed" }, issue: { gist: "recurring findings", outcome: "confirmed" }, cause: { gist: "tools", outcome: "confirmed" }, impact: { gist: "two weeks", outcome: "confirmed" } };
  const sellerTurns = (n: number) => Array.from({ length: n * 2 }, (_, i) => (i % 2 ? T(`Answer ${i}`) : S(`Question number ${i} about something`)));
  const early = analyse(mem, { turns: sellerTurns(5), now: 0, clock: { mode: "turns", slotMin: 40 } });
  assert.equal(early.phase, "visionmatch", "discovery is done and there is time: our point of view next");
  const weakValue = analyse(mem, { turns: sellerTurns(5), now: 0, clock: { mode: "turns", slotMin: 40 }, weakest: "value" });
  assert.equal(weakValue.phase, "value", "the weakest area of the case goes first");
  const late = analyse(mem, { turns: sellerTurns(14), now: 0, clock: { mode: "turns", slotMin: 40 } });
  assert.equal(late.phase, "power", "30% of the time left: power before value");
  assert.equal(late.focus[0], "decider");
  assert.match(late.text, /Time is short\. Fill Power and the next step/);
  const end = analyse(mem, { turns: sellerTurns(19), now: 0, clock: { mode: "turns", slotMin: 40 } });
  assert.equal(end.phase, "plan", "almost no time: the next step");
  assert.equal(end.focus[0], "next_step");
  const real = analyse(newMemory(), { turns: sellerTurns(2), now: 35 * 60_000, clock: { mode: "real", startedAt: 0, slotMin: 40 } });
  assert.ok(real.timeLeft > 0.12 && real.timeLeft < 0.13, "a real meeting runs on the clock");
  // What the case already settles counts as covered, and hypotheses never do.
  const covered = coveredByCase({ checklist: caseModel.checklist });
  assert.deepEqual(Object.keys(covered), ["objective"]);
  assert.ok(isFarewell("Thanks Andrés, speak after mid December.") && isFarewell("We are at time, so thanks again.") && !isFarewell("Thanks, that is a fair point."));
});

test("the meeting plan is one Sonnet call at the start, then a second cached block on every turn", async () => {
  const k = "plan";
  feed(sug("Thanks for making time. Where would you like to start?", { type: "open", topic: "issue" }));
  await ask(k, []);
  assert.equal(mock.plans.length, 1);
  assert.equal(mock.plans[0].model, config.modelStrong);
  assert.match(mock.plans[0].system[0].text, /You plan one B2B sales meeting/);
  assert.match(mock.plans[0].system[0].text, /Orchard wants a calmer way/);
  assert.equal(mock.calls[0].model, config.modelFast, "the turns stay on Haiku");
  assert.equal(mock.calls[0].system.length, 2);
  assert.match(mock.calls[0].system[1].text, /MEETING PLAN[\s\S]*Target next step: Simon and the QA lead meet us on a named date/);
  assert.deepEqual(mock.calls[0].system[0].cache_control, { type: "ephemeral" });
  assert.deepEqual(mock.calls[0].system[1].cache_control, { type: "ephemeral" });
  assert.equal(mock.calls[0].system[0].text, buildCoachSystem(ctx));
  feed(sug("What causes the repeat findings?", { topic: "cause" }));
  await ask(k, [S("Thanks for making time. Where would you like to start?"), T("Calmer reviews.")]);
  assert.equal(mock.plans.length, 0, "written once per meeting");
  assert.equal(mock.calls[0].system.length, 2, "and reused");
  // Another meeting writes its own plan; a call with no memory key writes none.
  feed(sug("Hello."));
  await ask("plan-other", []);
  assert.equal(mock.plans.length, 1);
  feed(sug("Hello again."));
  await coach.suggest({ userId: seller.id, ws: "-", context: ctx, view: null, segmentId: "g1", turns: [] });
  assert.equal(mock.plans.length, 0);
  assert.equal(mock.calls[0].system.length, 1);
});

test("the double-send guard drops the same line inside ten seconds, and the buttons lock while a turn is in flight", () => {
  const at = 5_000_000;
  assert.equal(isDuplicateSend({ text: "Who signs the pilot?", lastText: "Who signs the pilot?", lastAt: at, now: at + 3000 }), true);
  assert.equal(isDuplicateSend({ text: "  who signs   the pilot? ", lastText: "Who signs the pilot?", lastAt: at, now: at + DUPLICATE_SEND_MS - 1 }), true, "spacing and case do not matter");
  assert.equal(isDuplicateSend({ text: "Who signs the pilot?", lastText: "Who signs the pilot?", lastAt: at, now: at + DUPLICATE_SEND_MS }), false, "after ten seconds it may be said again");
  assert.equal(isDuplicateSend({ text: "A different line.", lastText: "Who signs the pilot?", lastAt: at, now: at + 1000 }), false);
  assert.equal(isDuplicateSend({ text: "First line.", lastText: "", lastAt: 0, now: at }), false);
  const s = { say: "Who signs?", why: "Power", type: "probe", alternatives: ["Who decides?", "Who funds it?"], segment_hint: "stay" };
  const open = sayHtml(s, { sendable: true });
  const locked = sayHtml(s, { sendable: true, locked: true });
  assert.ok(!/disabled/.test(open));
  assert.ok(/id="say-send" disabled/.test(locked) && (locked.match(/cl-alt" data-i="\d" dir="auto" disabled/g) ?? []).length === 2, "Say this and both alternatives are disabled");
  const web = (f: string) => readFileSync(new URL(`../web/${f}`, import.meta.url), "utf8");
  assert.match(web("live-practice.js"), /isDuplicateSend\(/);
  assert.match(web("live-practice.js"), /turn.busy = true/);
  assert.match(web("rehearse.js"), /isDuplicateSend\(/, "the rehearsal page shares the guard");
});

// ---------- a scripted autoplay, end to end through the rehearsal route ----------

const owner = seller;
async function makeCase() {
  const c = (await call(owner.cookie, "/api/cases", "POST", { company_name: "Orchard Test" })).json;
  await call(owner.cookie, `/api/cases/${c.case.id}/model`, "PUT", { base_version: 0, model });
  feed(use("script", SCRIPT, U(6000, 1800)));
  await call(owner.cookie, `/api/cases/${c.case.id}/script/generate`, "POST", { slot_min: 40 });
  return c.case.id as string;
}

test("scripted autoplay shows the arc: confirm, discover, share on request, value, power, one push, close, stop", async () => {
  const caseId = await makeCase();
  const id = (await call(owner.cookie, `/api/cases/${caseId}/rehearsals`, "POST", { stakeholder_ids: ["s1"] })).json.rehearsal.id as string;
  const steps: { coach: Reply[]; buyer: string }[] = [
    { coach: [sug("Thanks for making the time, Simon. You told us calmer quality reviews before the 2027 audit are the goal. Is that still the priority?", { type: "confirm", topic: "objective" })], buyer: "Yes, and the audit date is what drives us." },
    { coach: [sug("Good. Where do the repeat findings come from, in your experience?", { type: "open", topic: "cause", learned: [{ topic: "objective", gist: "calmer reviews before the 2027 audit", outcome: "confirmed" }] })], buyer: "I don't have a clear view on the cause yet. Evidence sits in three places." },
    { coach: [sug("Three places is a lot. What does a repeat finding cost you in time before an audit?", { type: "probe", topic: "impact", learned: [{ topic: "cause", gist: "evidence in three places, no clear view yet", outcome: "deflected" }] })], buyer: "Roughly two weeks of rework each cycle." },
    { coach: [sug("Two weeks of rework per cycle. Did I get that right?", { type: "confirm", topic: "impact", learned: [{ topic: "impact", gist: "two weeks of rework each cycle", outcome: "confirmed" }] })], buyer: "Yes. So where do you see the gap?" },
    { coach: [sug("When did the last audit finish?", { type: "probe", topic: "other" }), sug("Here is how I read it so far: the evidence sits in three places, and one place for it would cut the rework. Does that match what you live with?", { type: "share", topic: "visionmatch" })], buyer: "That is close. One place would help, as long as it is not another gate." },
    { coach: [sug("Understood, no extra gate. If the rework halved, what would that be worth to you in a year?", { type: "probe", topic: "value_figure", learned: [{ topic: "visionmatch", gist: "one place helps if it is not another gate", outcome: "confirmed" }] })], buyer: "About one FTE, so around 100k a year." },
    { coach: [sug("About 100k a year, that is clear. Who would sign off on a pilot like this?", { type: "probe", topic: "decider", learned: [{ topic: "value_figure", gist: "about one FTE, 100k a year", outcome: "confirmed" }] })], buyer: "I sign it, with finance for the budget." },
    { coach: [sug("Thank you. Could we hold 45 minutes on 12 January to scope a pilot?", { type: "probe", topic: "next_step", learned: [{ topic: "decider", gist: "Simon signs, finance for budget", outcome: "confirmed" }], next_step: { state: "proposed", who: false, when: true, why: true, action: false, text: "45 minutes on 12 January to scope a pilot" } })], buyer: "Possibly. Send me a note and I will check." },
    { coach: [sug("Thank you. Who from your side should join, and can we pencil in 12 January?", { type: "close", topic: "next_step", next_step: { state: "agreed", who: false, when: false, why: true, action: true, text: "A note, then a scoping session" } })], buyer: "Eva from QA and me. 12 January works." },
    { coach: [sug("Wonderful. I will send the invite for 12 January with you and Eva today. Thank you, Simon.", { type: "close", topic: "next_step", next_step: { state: "agreed", who: true, when: true, why: true, action: true, text: "Scoping session 12 January with Simon and Eva" } })], buyer: "Thanks, speak on the 12th." },
  ];
  const arc: { n: number; phase: string; type: string; topic: string; calls: number; say: string }[] = [];
  let coachTokens = { prefix: 0, turn: 0 };
  for (const [n, step] of steps.entries()) {
    feed(...step.coach, reply(step.buyer));
    const out = await call(owner.cookie, `/api/rehearsals/${id}/autoplay`, "POST", {});
    assert.equal(out.status, 200, JSON.stringify(out.json));
    assert.equal(out.json.closed, undefined, `step ${n + 1} is not closed yet`);
    arc.push({ n: n + 1, phase: out.json.coach.phase, type: out.json.coach.suggestion.type, topic: out.json.coach.suggestion.topic, calls: step.coach.length, say: out.json.coach.suggestion.say });
    const turnsOfHaiku = mock.calls.filter((c) => c.tools?.[0]?.name === "suggest");
    assert.equal(turnsOfHaiku.length, step.coach.length, n === 4 ? "the share step needed one retry" : "one coach call per step");
    const haiku = turnsOfHaiku[0];
    if (haiku) coachTokens = { prefix: Math.round(haiku.system.map((s: any) => s.text).join("").length / 4), turn: Math.round((haiku.messages[0].content as string).length / 4) };
  }
  assert.deepEqual(arc.map((a) => a.type), ["confirm", "open", "probe", "confirm", "share", "probe", "probe", "probe", "close", "close"]);
  // The phase is where the meeting stands after each line: it moves on when a group is covered, not when the script says so.
  assert.deepEqual(arc.map((a) => a.phase), ["opening", "discovery", "discovery", "visionmatch", "visionmatch", "value", "power", "power", "plan", "plan"]);
  assert.equal(new Set(arc.map((a) => a.say)).size, arc.length, "no line is used twice");
  // The meeting is over: autoplay is told to stop, and it costs no model call.
  feed();
  const stop = await call(owner.cookie, `/api/rehearsals/${id}/autoplay`, "POST", {});
  assert.equal(stop.status, 200);
  assert.equal(stop.json.closed, true);
  assert.equal(stop.json.note, CLOSED_NOTE);
  assert.equal(stop.json.turns, undefined);
  assert.equal(mock.calls.length + mock.plans.length, 0);
  const detail = (await call(owner.cookie, `/api/rehearsals/${id}`)).json;
  assert.equal(detail.rehearsal.autoplay_turns, steps.length);
  assert.ok(detail.rehearsal.autoplay_turns <= MAX_AUTOPLAY);
  // What the arc and the cost look like, for the PR.
  console.log("\nScripted autoplay arc (mock model):");
  for (const a of arc) console.log(`  ${String(a.n).padStart(2)}. [${a.phase.padEnd(11)}] ${a.type.padEnd(7)} ${a.topic.padEnd(13)} ${a.say.slice(0, 92)}`);
  const turn = callCost("haiku", { input_tokens: coachTokens.turn + 400, cache_read_input_tokens: coachTokens.prefix, output_tokens: 380 });
  const plan = callCost("sonnet", { input_tokens: coachTokens.prefix, output_tokens: 380 });
  console.log(`  prompt sizes (about): cached prefix ${coachTokens.prefix} tokens, per-turn ${coachTokens.turn} tokens`);
  console.log(`  estimate per 25-turn meeting: plan $${plan.toFixed(4)} + 25 turns $${(turn * 25).toFixed(4)} (+10% retries) = $${((plan + turn * 25) * 1.1).toFixed(4)}  [haiku in ${PRICES.haiku.in}/out ${PRICES.haiku.out}, sonnet in ${PRICES.sonnet.in}/out ${PRICES.sonnet.out} per M tokens]`);
});
