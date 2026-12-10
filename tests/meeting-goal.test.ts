// The goal of a meeting and the delivery meeting: the goal is stored (with a safe migration for an old database), the guess turns to delivery
// when the account has open workstreams, the coach takes the goal as its target and, in a delivery meeting, walks the workstreams instead of
// running discovery, and the summary says whether the goal was met, with the line that met it (a model call, and a plain rule when it is off).
// Synthetic data only.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { callCost } from "../src/ask.ts";
import { buildCoachSystem, createCoach, isDelivery, workstreamsText, type CoachContext, type CoachTurn } from "../src/coach.ts";
import { loadConfig } from "../src/config.ts";
import { LIVE_SCHEMA, migrateLive } from "../src/live-store.ts";
import { assessGoal, goalByRule, normalizeGoalJudgement, type GoalEvidence } from "../src/meeting-goal.ts";
import { cleanGoal, GOAL_MAX } from "../src/goal-text.ts";
import { analyse, applyReport, createMemoryStore, deliveryState, newMemory, verdictOf, type Memory } from "../src/meeting-memory.ts";
import type { PrepAi } from "../src/prep-ai.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { coachWorkstreams, type Workstream } from "../src/workstream-model.ts";
import { guessMeetingType } from "../web/meeting-type.js";
import { goalResultHtml, pulseControlsHtml, summaryHtml } from "../web/live-view.js";
import { MEETING_TYPES, TEMPLATES, scalePhases } from "../web/phase-templates.js";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const summit = await startStub("summit-key", "summit");
const harbor = await startStub("harbor-key", "harbor");
const env = (db: string) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
});
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-goal-")), name);

type Reply = { content: unknown[]; usage?: Record<string, number> };
const mock = {
  queue: [] as Reply[],
  calls: [] as any[],
  judged: [] as any[],
  judge: { result: "met", line: 1 } as Record<string, unknown> | "fail",
  async create(body: Record<string, unknown>) {
    const tool = (body.tools as any[] | undefined)?.[0]?.name;
    if (tool === "plan") return { content: [{ type: "tool_use", id: "tu_plan", name: "plan", input: { goal: "Agree the calendar.", arc: ["Walk the workstreams", "Owners", "Dates"], pov: "A hypothesis.", target_next_step: "Something the model made up." } }], usage: { input_tokens: 100, output_tokens: 50 } };
    if (tool === "judge") {
      mock.judged.push(structuredClone(body));
      if (mock.judge === "fail") throw new Error("model down");
      return { content: [{ type: "tool_use", id: "tu_judge", name: "judge", input: mock.judge }], usage: { input_tokens: 100, output_tokens: 10 } };
    }
    mock.calls.push(structuredClone(body));
    const r = mock.queue.shift();
    if (!r) throw new Error("no scripted reply");
    return r;
  },
};
const use = (name: string, input: unknown): Reply => ({ content: [{ type: "tool_use", id: `tu_${randomUUID().slice(0, 8)}`, name, input }], usage: { input_tokens: 100, output_tokens: 20 } });
const feed = (...r: Reply[]) => { mock.queue.length = 0; mock.calls.length = 0; mock.queue.push(...r); };
const sug = (say: string, o: Record<string, unknown> = {}) => use("suggest", { say, why: "Serves the goal", type: "probe", topic: "other", alternatives: ["Another way in, please.", "A softer way in, please."], segment_hint: "stay", ...o });

const config = loadConfig(env(tmp("c.sqlite")));
const app = createApp(config, { askClient: mock as never });
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await summit.close(); await harbor.close(); });
const store = app.store;

async function signUp(email: string) {
  if (/owner/i.test(email) && !store.userByEmail(email)) store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, p: string, method = "GET", body?: unknown) {
  const r = await fetch(base + p, { method, headers: { cookie, ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, json: parsed };
}

// ---------- the world for the route tests ----------

const seller = await signUp("seller@example.com");
const other = await signUp("other@example.com");
const sellerId = store.userByEmail("seller@example.com")!.id;
const co = randomUUID();
summit.data.companies.push({ id: co, name: "Fjord Test AS", domainName: { primaryLinkUrl: "fjord.example" } });
const deal = (name: string, stage: string) => {
  const id = randomUUID();
  summit.data.opportunities.push({ id, name, stage, amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
  store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: id, company_id: co, title: name });
  return id;
};


// ---------- the goal text and the migration ----------

test("a goal is one clean line of at most 240 characters; nothing else is a goal", () => {
  assert.equal(cleanGoal("  Written yes   to host\nthe event \u0007 "), "Written yes to host the event");
  assert.equal(cleanGoal("x".repeat(500))!.length, GOAL_MAX);
  for (const v of ["", "   ", null, undefined, 7, {}]) assert.equal(cleanGoal(v), null);
});

test("the migration adds goal to an old live_meetings table, checks the columns first, and never rewrites a row", () => {
  const db = new DatabaseSync(":memory:");
  // The table as it was before the pulse: no meeting_type, no slot_min, no goal.
  db.exec("CREATE TABLE live_meetings (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, workspace TEXT NOT NULL, opportunity_id TEXT NOT NULL, deal_case_id TEXT NOT NULL, mode TEXT NOT NULL, board_id TEXT NOT NULL, rehearsal_id TEXT, prep_case_id TEXT, status TEXT NOT NULL DEFAULT 'running', summary TEXT, created_at TEXT NOT NULL, ended_at TEXT)");
  db.prepare("INSERT INTO live_meetings (id, owner_id, workspace, opportunity_id, deal_case_id, mode, board_id, created_at) VALUES ('lv_old', 'u1', 'harbor', 'd1', 'dc1', 'real', 'b1', '2026-01-01T00:00:00Z')").run();
  const cols = () => (db.prepare("PRAGMA table_info(live_meetings)").all() as { name: string }[]).map((c) => c.name);
  migrateLive(db);
  assert.ok(["meeting_type", "slot_min", "goal"].every((c) => cols().includes(c)));
  const row = db.prepare("SELECT * FROM live_meetings WHERE id = 'lv_old'").get() as Record<string, unknown>;
  assert.equal(row.goal, null, "the old row keeps no goal");
  assert.equal(row.summary, null);
  assert.equal(row.created_at, "2026-01-01T00:00:00Z");
  const before = cols().length;
  migrateLive(db);
  assert.equal(cols().length, before, "a second run adds nothing and does not throw");
  db.exec(LIVE_SCHEMA);
  assert.equal(cols().length, before, "the base schema on top of the migrated table changes nothing");
});

// ---------- the guess ----------

test("guessMeetingType: agreed or scheduled work makes a delivery meeting, after the first-meeting rule and before the follow-up rules; a proposal-stage deal and won deals keep their old answers", () => {
  assert.equal(guessMeetingType({ priorMeetings: 2, stage: "MEETING", openWorkstreams: 1 }).type, "delivery");
  assert.match(guessMeetingType({ priorMeetings: 1, openWorkstreams: 3 }).reason, /3 agreed or scheduled workstreams/);
  assert.match(guessMeetingType({ priorMeetings: 1, openWorkstreams: 1 }).reason, /1 agreed or scheduled workstream on/);
  assert.equal(guessMeetingType({ openWorkstreams: 3 }).type, "first", "no earlier meeting: the first-meeting rule comes first");
  assert.equal(guessMeetingType({ priorMeetings: 2, newPeople: 1, openWorkstreams: 1 }).type, "delivery", "delivery comes before the follow-up with new people");
  for (const stage of ["PROPOSAL", "NEGOTIATION", "CUSTOMER", "WON"]) assert.equal(guessMeetingType({ stage, priorMeetings: 2, openWorkstreams: 4 }).type, "proposal", stage);
  assert.equal(guessMeetingType({ wonDeals: 1, priorMeetings: 2, openWorkstreams: 1 }).type, "relationship", "won deals keep their rule");
  // No agreed work, or none given: the old order.
  assert.equal(guessMeetingType({ openWorkstreams: 0, wonDeals: 1 }).type, "relationship");
  assert.equal(guessMeetingType({}).type, "first");
  assert.equal(guessMeetingType({ priorMeetings: 2 }).type, "follow_up");
  assert.equal(guessMeetingType({ priorMeetings: 2, newPeople: 1 }).type, "first_with_new_people");
  assert.equal(guessMeetingType({ priorMeetings: 2, openWorkstreams: -2 }).type, "follow_up");
});

test("the store counts only agreed and scheduled work for the guess (an idea or a proposal is not work to deliver), and nothing outside the caller's space", () => {
  const D = deal("Fjord agreed count", "MEETING");
  const mk = (status: string) => store.workstreams.create(sellerId, "summit", D, { kind: "event", title: `W ${status}`, owner_us: "", owner_them: "", status: status as never, next_step: "", due: null, proof_ref: "" });
  for (const st of ["idea", "proposed", "done", "dropped"]) mk(st);
  assert.deepEqual([store.workstreams.openCount(sellerId, "summit", D), store.workstreams.agreedCount(sellerId, "summit", D)], [2, 0]);
  mk("agreed");
  mk("scheduled");
  assert.deepEqual([store.workstreams.openCount(sellerId, "summit", D), store.workstreams.agreedCount(sellerId, "summit", D)], [4, 2]);
});

test("delivery is a meeting type with its own phases that fill the slot", () => {
  assert.ok(MEETING_TYPES.includes("delivery" as never));
  assert.equal(TEMPLATES.delivery.reduce((n, p) => n + p.minutes, 0), 30);
  assert.deepEqual(scalePhases("delivery", 60).map((p) => p.minutes).reduce((a, b) => a + b, 0), 60);
});

// ---------- the goal result ----------

const ev = (side: GoalEvidence["side"], text: string): GoalEvidence => ({ side, text });
const GOAL = "Written yes to host the peer event and a dated calendar for the first quarter";

test("the plain rule: a client line that holds most of the goal's words meets it, part of them is partly met, none is not met; our seller never meets it", () => {
  const met = goalByRule(GOAL, [ev("seller", "Can you give us a written yes to host the peer event and a dated calendar for the first quarter"), ev("client", "Yes, we will host the peer event, and I will send a written yes with a dated calendar for the first quarter.")]);
  assert.equal(met.result, "met");
  assert.match(met.line, /^Yes, we will host/);
  const partly = goalByRule(GOAL, [ev("client", "We can host the peer event, but nothing is dated yet.")]);
  assert.equal(partly.result, "partly");
  const none = goalByRule(GOAL, [ev("client", "The weather in Bergen is lovely."), ev("seller", "Written yes to host the peer event and a dated calendar for the first quarter")]);
  assert.deepEqual([none.result, none.line], ["not_met", ""], "a seller line alone never meets a goal");
  assert.equal(goalByRule(GOAL, []).result, "not_met");
  assert.equal(goalByRule(GOAL, [ev("item", "Host the peer event: written yes, dated calendar for the first quarter confirmed")]).result, "met", "a confirmed item counts");
  assert.equal(goalByRule(GOAL, [ev("next_step", "Send the written yes and a dated calendar for the first quarter by Friday")]).result, "met", "the agreed next step counts");
});

test("a model's judgement must cite a line of ours that is not the seller's, else the rule decides", () => {
  const lines = [ev("seller", "Will you host the peer event?"), ev("client", "Yes, we host the peer event and send a dated calendar for the first quarter in writing.")];
  const evidence = lines;
  assert.deepEqual(normalizeGoalJudgement({ result: "met", line: 2 }, GOAL, lines, evidence), { text: GOAL, result: "met", line: lines[1].text, by: "model" });
  assert.equal(normalizeGoalJudgement({ result: "met", line: 1 }, GOAL, lines, evidence)?.line, lines[1].text, "a cited seller line is replaced by the rule's line");
  assert.equal(normalizeGoalJudgement({ result: "met", line: 0 }, GOAL, [ev("client", "Nice weather")], [ev("client", "Nice weather")]), null, "a met claim with nothing behind it is dropped");
  assert.equal(normalizeGoalJudgement({ result: "not_met", line: 9 }, GOAL, lines, evidence)?.line, "");
  assert.equal(normalizeGoalJudgement({ result: "great", line: 1 }, GOAL, lines, evidence), null);
  assert.equal(normalizeGoalJudgement(null, GOAL, lines, evidence), null);
});

const ai = (client: unknown, mode = "ok") => ({ store: store as never, config, spend: () => ({ mode, message: "no" }) as never, meter: (_u: string, _w: string, _r: string, _m: string, tier: "haiku" | "sonnet", usage: any) => callCost(tier, usage), client: client as never }) as PrepAi;
const evidenceIn = { userId: "u", ws: "summit", goal: GOAL, lines: [ev("seller", "Will you host the peer event?"), ev("client", "Yes, we host the peer event and send a written yes with a dated calendar for the first quarter.")], confirmed: [] as string[], nextStep: "" };

test("assessGoal: the model's answer wins; with the model off, the budget spent or an error, the rule answers and says so", async () => {
  mock.judge = { result: "partly", line: 2 };
  mock.judged.length = 0;
  const viaModel = await assessGoal(ai(mock), evidenceIn);
  assert.deepEqual([viaModel.result, viaModel.by, viaModel.line], ["partly", "model", evidenceIn.lines[1].text]);
  assert.equal(mock.judged.length, 1);
  assert.match(JSON.stringify(mock.judged[0].messages), /\[2\] CLIENT: Yes, we host/, "numbered lines, with who said them");
  assert.match(JSON.stringify(mock.judged[0].messages), /<goal>Written yes/);
  const off = await assessGoal(ai(null), evidenceIn);
  assert.deepEqual([off.result, off.by], ["met", "rule"], "no model: the rule");
  mock.judged.length = 0;
  assert.equal((await assessGoal(ai(mock, "refused"), evidenceIn)).by, "rule");
  assert.equal(mock.judged.length, 0, "a spent budget makes no call");
  mock.judge = "fail";
  assert.equal((await assessGoal(ai(mock), evidenceIn)).by, "rule", "a model that fails still gives a result");
});

test("the summary shows the goal, its result and the line; the words come from the caller; no goal, no block", () => {
  const met = { text: GOAL, result: "met", line: "Yes, we will host.", by: "model" };
  const html = summaryHtml({ practice: false, confirmed: [], changed: [], next_step: "", open: [], note: "", goal: met });
  assert.match(html, /Goal met/);
  assert.match(html, /The line that met it:<\/span> Yes, we will host\./);
  assert.match(goalResultHtml({ ...met, result: "partly" }), /Goal partly met[\s\S]*The closest line/);
  assert.match(goalResultHtml({ ...met, result: "not_met", line: "" }), /Goal not met/);
  assert.doesNotMatch(goalResultHtml({ ...met, result: "not_met", line: "" }), /The line that met/);
  assert.match(goalResultHtml({ ...met, by: "rule" }), /plain word match/);
  assert.match(goalResultHtml(met, { goalMet: "Målet nådd" }), /Målet nådd/);
  assert.equal(goalResultHtml(undefined), "");
  assert.doesNotMatch(summaryHtml({ practice: false, confirmed: [], changed: [], next_step: "", open: [], note: "" }), /goalres/);
  assert.match(goalResultHtml({ ...met, text: "<b>x</b>" }), /&lt;b&gt;x&lt;\/b&gt;/, "the goal is escaped");
  assert.match(pulseControlsHtml({ type: "delivery", slot: 30, goal: 'a "goal"', goalLabel: "Goal" }), /value="a &quot;goal&quot;"/);
});

// ---------- the coach ----------

const W = (id: string, title: string, o: Partial<Workstream> = {}): Workstream => ({ id, workspace: "summit", space_id: null, opportunity_id: "d1", kind: "event", title, owner_us: "", owner_them: "", status: "agreed", next_step: "", due: null, proof_ref: "", created_by: "u", created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", ...o });
const TODAY = "2026-12-02";
const rows = [
  W("w_far", "Kickoff in spring", { due: "2027-03-01" }),
  W("w_soon", "Supplier day, Bergen", { due: "2026-12-20", owner_them: "Maria Test" }),
  W("w_soonest", "Introduction to the CFO", { due: "2026-12-05", kind: "introduction" }),
  W("w_nodate", "Advisory session", { kind: "advisory" }),
  W("w_done", "Old workshop", { status: "done", due: "2026-12-04" }),
  W("w_drop", "Dropped thing", { status: "dropped", due: "2026-12-04" }),
];

test("the coach is told the open workstreams due within 30 days, soonest first; a delivery meeting gets every open one with those first", () => {
  assert.deepEqual(coachWorkstreams(rows, TODAY).map((w) => w.id), ["w_soonest", "w_soon"], "done, dropped, far and undated work stay out of an ordinary meeting");
  assert.deepEqual(coachWorkstreams(rows, TODAY, true).map((w) => w.id), ["w_soonest", "w_soon", "w_far", "w_nodate"]);
  assert.equal(coachWorkstreams(Array.from({ length: 30 }, (_, i) => W(`w${i}`, `T${i}`, { due: "2026-12-10" })), TODAY, true).length, 12, "at most 12");
  const view = coachWorkstreams(rows, TODAY)[0] as Record<string, unknown>;
  assert.deepEqual(Object.keys(view).sort(), ["due", "id", "kind", "next_step", "owner_them", "owner_us", "status", "title"], "nothing but what the coach needs: no space, creator or workspace");
  const text = workstreamsText(coachWorkstreams(rows, TODAY), false);
  assert.match(text, /^OPEN WORKSTREAMS DUE WITHIN 30 DAYS/);
  assert.match(text, /\[id w_soon\] Supplier day, Bergen \(event, agreed\), due 2026-12-20; ours: no owner; theirs: Maria Test/);
});

const dctx = (over: Partial<CoachContext> = {}): CoachContext => ({ model: null, script: null, language: "en", meetingType: "Fjord Test AS", caseContext: "Next step [unknown]: none", goal: GOAL, meetingKind: "delivery", workstreams: coachWorkstreams(rows, TODAY, true), ...over });

test("the system prompt carries the goal, the workstreams and, in a delivery meeting only, the delivery rules", () => {
  const delivery = buildCoachSystem(dctx());
  assert.match(delivery, /GOAL OF THIS MEETING[^\n]*: Written yes to host the peer event/);
  assert.match(delivery, /This is a DELIVERY meeting/);
  assert.match(delivery, /OPEN WORKSTREAMS \(the work you do for this account; due within 30 days first\)/);
  assert.match(delivery, /MEETING TYPE: delivery/);
  const ordinary = buildCoachSystem(dctx({ meetingKind: "first", workstreams: coachWorkstreams(rows, TODAY, false) }));
  assert.doesNotMatch(ordinary, /DELIVERY meeting/);
  assert.match(ordinary, /OPEN WORKSTREAMS DUE WITHIN 30 DAYS/);
  assert.match(ordinary, /GOAL OF THIS MEETING/);
  const none = buildCoachSystem(dctx({ goal: undefined, meetingKind: "first", workstreams: [] }));
  assert.doesNotMatch(none, /GOAL OF THIS MEETING|OPEN WORKSTREAMS/);
});

const work = [{ id: "w_soonest", title: "Introduction to the CFO", due: "2026-12-05" }, { id: "w_soon", title: "Supplier day, Bergen", due: "2026-12-20" }];
const T0 = 1_000_000;
const clock = { mode: "real", startedAt: T0, slotMin: 30 } as const;
const turns: CoachTurn[] = [{ who: "seller", speaker: "seller", text: "Thanks for making time today." }, { who: "them", speaker: "Maria Test", text: "Of course. Where do we stand?" }];
const read = (mem: Memory, o: Record<string, unknown> = {}) => analyse(mem, { turns, now: T0 + 60_000, clock, goal: GOAL, delivery: { goal: GOAL, work }, ...o } as never);

test("a delivery meeting skips the discovery arc: phase delivery, the workstream to take now, no discovery focus, the goal as the target", () => {
  const a = read(newMemory(T0));
  assert.equal(a.delivery, true);
  assert.equal(a.phase, "delivery");
  assert.deepEqual(a.focus, []);
  assert.deepEqual(a.walk.map((w) => w.id), ["w_soonest", "w_soon"]);
  assert.match(a.text, /PHASE: delivery\./);
  assert.match(a.text, /GOAL OF THIS MEETING[^\n]*Met: no\./);
  assert.match(a.text, /WORKSTREAMS TO WALK \(2 of 2 still need an owner and a date; due soonest first\):\n- \[w_soonest\] Introduction to the CFO \(due 2026-12-05\)\n- \[w_soon\]/);
  assert.match(a.text, /DELIVERY MEETING\. Skip discovery[^\n]*"Introduction to the CFO" \[w_soonest\] now[^\n]*move to "Supplier day, Bergen"/);
  assert.doesNotMatch(a.text, /FOCUS NOW|TACKLE|Fill Power|POWER IS OPEN|Offer our point of view/);
  assert.match(a.text, /Target: Written yes to host/, "the goal is the next-step target");
  // An ordinary meeting: the goal is still the target, the arc is the old one.
  const o = analyse(newMemory(T0), { turns, now: T0 + 60_000, clock, goal: GOAL });
  assert.equal(o.delivery, false);
  assert.notEqual(o.phase, "delivery");
  assert.match(o.text, /GOAL OF THIS MEETING/);
  assert.doesNotMatch(o.text, /WORKSTREAMS TO WALK/);
});

test("the model's report settles workstreams (an owner and a date), monotonic; the meeting closes once the goal is met, with no push for a stronger step", () => {
  const mem = newMemory(T0);
  applyReport(mem, { workstreams: [{ id: "w_soonest", owner: true, date: false }, { id: "", owner: true }, { id: "w_soon", owner: true, date: true }] });
  assert.deepEqual(deliveryState(mem, { goal: GOAL, work }).walk.map((w) => w.id), ["w_soonest"], "w_soon has an owner and a date");
  applyReport(mem, { workstreams: [{ id: "w_soonest", date: true }] });
  assert.deepEqual(deliveryState(mem, { goal: GOAL, work }).walk, [], "owner kept from before, date added");
  applyReport(mem, { workstreams: [{ id: "w_soonest", owner: false, date: false }] });
  assert.deepEqual(deliveryState(mem, { goal: GOAL, work }).walk, [], "a later report never un-settles");
  assert.equal(deliveryState(mem, { goal: GOAL, work }).goalMet, false, "with a goal written, only the model's report meets it");
  assert.equal(deliveryState(mem, { goal: "", work }).goalMet, true, "with no goal written, every workstream settled is done");
  assert.equal(deliveryState(newMemory(T0), { goal: "", work: [] }).goalMet, false, "nothing to walk is not a met goal");
  const a1 = read(mem);
  assert.equal(a1.mode, "normal");
  applyReport(mem, { goal_met: true });
  const a2 = read(mem);
  assert.deepEqual([a2.mode, a2.phase, a2.goalMet], ["close", "plan", true], "goal met: close, not push");
  assert.match(a2.text, /CLOSE NOW\. Type close\. The goal of the meeting is met\./);
  applyReport(mem, { goal_met: false });
  assert.equal(read(mem).goalMet, true, "goal_met is monotonic");
  // A buyer saying goodbye closes a delivery meeting too, and the line says what is still open.
  const bye = analyse(newMemory(T0), { turns: [...turns, { who: "them", speaker: "Maria Test", text: "Thanks, goodbye, I have to go." }], now: T0 + 60_000, clock, goal: GOAL, delivery: { goal: GOAL, work } });
  assert.equal(bye.mode, "close");
  assert.match(bye.text, /Time is up or the buyer is leaving/);
  // The ordinary meeting is unchanged: a weak agreed step pushes once.
  const weak = newMemory(T0);
  applyReport(weak, { next_step: { state: "agreed", who: false, when: false, why: false, action: false, text: "Wait and see" } });
  assert.equal(analyse(weak, { turns, now: T0 + 60_000, clock }).mode, "push");
});

test("the guard: a delivery meeting refuses an open or probe line on a discovery topic; it allows the workstream walk, a handle and a close", () => {
  const mem = newMemory(T0);
  const a = read(mem);
  const v = (type: string, topic: string) => verdictOf({ say: "Something fresh to say about this.", type, topic: topic as never }, a, mem, turns);
  for (const topic of ["objective", "issue", "cause", "impact", "attempts"]) for (const type of ["open", "probe"]) {
    const r = v(type, topic);
    assert.equal(r.ok, false, `${type} on ${topic}`);
    assert.equal((r as { hard: boolean }).hard, true);
    assert.match((r as { reason: string }).reason, /delivery meeting/);
  }
  assert.equal(v("probe", "other").ok, true, "a workstream question is on no discovery topic");
  assert.equal(v("probe", "next_step").ok, true);
  assert.equal(v("confirm", "cause").ok, true, "saying back what was agreed is not discovery");
  assert.equal(v("handle", "objective").ok, true);
  // The same line in an ordinary meeting is fine.
  const ordinary = analyse(newMemory(T0), { turns, now: T0 + 60_000, clock });
  assert.equal(verdictOf({ say: "What caused the delay?", type: "probe", topic: "cause" }, ordinary, newMemory(T0), turns).ok, true);
});

test("the coach end to end: the goal replaces the plan's target; a discovery line is sent back once, then dropped; a workstream line goes through; the report settles work", async () => {
  const coach = createCoach({ store: store as never, config, spend: () => ({ mode: "ok", message: "" }), meter: (_u, _w, _r, _m, tier, usage) => callCost(tier, usage), client: mock as never, now: () => T0 + 60_000, view: () => { throw new Error("unused"); }, speakerOf: () => "client", scriptOf: () => null, memory: createMemoryStore() });
  const ask = (key: string, context: CoachContext) => coach.suggest({ userId: "u1", ws: "-", context, view: null, segmentId: "", turns, key, clock }) as Promise<any>;
  feed(sug("What is the main issue behind this for you?", { topic: "issue" }), sug("What is the root cause of the delay?", { topic: "cause" }));
  const refused = await ask("k1", dctx());
  assert.equal(refused.suggestion, null, "both tries are discovery lines");
  assert.match(refused.note, /Move on to: Introduction to the CFO/);
  assert.equal(refused.phase, "delivery");
  const retry = JSON.stringify(mock.calls[1].messages);
  assert.match(retry, /this is a delivery meeting: skip discovery/);
  assert.match(JSON.stringify(mock.calls[0].system), /This is a DELIVERY meeting/);
  assert.match(JSON.stringify(mock.calls[0].system), /Target next step: Written yes to host the peer event/, "the plan's own target is replaced by the goal");
  assert.doesNotMatch(JSON.stringify(mock.calls[0].system), /Something the model made up/);
  feed(sug("Good. Who on your side owns the Introduction to the CFO, and by which day can we set it?", { topic: "next_step", type: "probe" }));
  const ok = await ask("k2", dctx());
  assert.match(ok.suggestion.say, /Introduction to the CFO/);
  // The model reports the work settled and the goal met: the meeting moves to its close.
  feed(use("suggest", { say: "Thank you both.", why: "close", type: "close", topic: "next_step", alternatives: ["Thanks.", "Good, thanks."], segment_hint: "stay", workstreams: [{ id: "w_soonest", owner: true, date: true }, { id: "w_soon", owner: true, date: true }], goal_met: true }));
  const closing = await ask("k3", dctx());
  assert.equal(closing.suggestion.type, "close");
  feed(sug("Anything else?", { topic: "next_step", type: "close" }));
  const after = await ask("k3", dctx());
  assert.equal(after.phase, "plan", "once the goal is met only a close is asked for");
});

function say(boardId: string, lines: { speaker: string; text: string }[]) {
  const session = store.createSession(sellerId, boardId, "video");
  store.setConsent(sellerId, session.id, { checkbox: true });
  let t = 0;
  store.addSegments(sellerId, session.id, lines.map((l) => ({ speaker: l.speaker, start_ms: (t += 3000), end_ms: t + 2500, text: l.text, channel: l.speaker === "seller" ? "mic" : "tab" })));
}

test("Start meeting stores the goal and the type; the pulse route edits the goal; another seller sees a missing meeting", async () => {
  const D = deal("Fjord delivery", "MEETING");
  const made = await call(seller, `/api/deal-cases/summit/${D}/live`, "POST", { mode: "real", meeting_type: "delivery", slot_min: 30, goal: `  ${GOAL}  ` });
  assert.equal(made.status, 201);
  assert.equal(made.json.meeting.goal, GOAL);
  assert.equal(made.json.meeting.type, "delivery");
  assert.equal((await call(seller, `/api/live/${made.json.meeting.id}`)).json.meeting.goal, GOAL, "stored");
  const row = store.database.prepare("SELECT goal, meeting_type FROM live_meetings WHERE id = ?").get(made.json.meeting.id) as { goal: string; meeting_type: string };
  assert.deepEqual([row.goal, row.meeting_type], [GOAL, "delivery"]);
  const edited = await call(seller, `/api/live/${made.json.meeting.id}/pulse`, "POST", { goal: "A dated calendar" });
  assert.equal(edited.json.meeting.goal, "A dated calendar");
  assert.equal((await call(seller, `/api/live/${made.json.meeting.id}/pulse`, "POST", { goal: "" })).json.meeting.goal, null, "an empty goal clears it");
  assert.equal((await call(other, `/api/live/${made.json.meeting.id}/pulse`, "POST", { goal: "mine" })).status, 404);
  const none = await call(seller, `/api/deal-cases/summit/${deal("Fjord no goal", "MEETING")}/live`, "POST", { mode: "real" });
  assert.equal(none.json.meeting.goal, null, "no goal is fine");
  assert.equal((await call(seller, `/api/deal-cases/summit/${deal("Fjord long goal", "MEETING")}/live`, "POST", { mode: "real", goal: "g".repeat(900) })).json.meeting.goal.length, GOAL_MAX);
});

test("the coach route reads the goal, the type and the account's open workstreams", async () => {
  const D = deal("Fjord coached", "MEETING");
  for (const w of [{ kind: "event", title: "Supplier day, Bergen", due: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10) }, { kind: "kickoff", title: "Far kickoff", due: new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10) }]) store.workstreams.create(sellerId, "summit", D, { kind: w.kind as never, title: w.title, owner_us: "", owner_them: "", status: "agreed", next_step: "", due: w.due, proof_ref: "" });
  const prior = store.createBoard(sellerId, { opportunity_name: "Earlier meeting" });
  store.setCrmLink(prior.id, { workspace: "summit", company_id: co, opportunity_id: D });
  say(prior.id, [{ speaker: "seller", text: "Hello there." }, { speaker: "Maria", text: "Hello." }]);
  const opt = await call(seller, `/api/deal-cases/summit/${D}/live/options`);
  assert.equal(opt.json.pulse.type, "delivery", "agreed work after an earlier meeting turns the guess");
  assert.deepEqual([opt.json.pulse.open_workstreams, opt.json.pulse.agreed_workstreams], [2, 2]);
  const made = (await call(seller, `/api/deal-cases/summit/${D}/live`, "POST", { mode: "real", meeting_type: "first", goal: GOAL })).json;
  feed(sug("Which day works for the Supplier day kickoff?", { topic: "next_step" }));
  const out = await call(seller, `/api/live/${made.meeting.id}/coach`, "POST", {});
  assert.equal(out.status, 200);
  const sys = JSON.stringify(mock.calls[0].system);
  assert.match(sys, /GOAL OF THIS MEETING[^"]*Written yes to host/);
  assert.match(sys, /OPEN WORKSTREAMS DUE WITHIN 30 DAYS/);
  assert.match(sys, /Supplier day, Bergen/);
  assert.doesNotMatch(sys, /Far kickoff/, "work due in 200 days is not in an ordinary meeting");
  assert.doesNotMatch(sys, /DELIVERY meeting/, "a first meeting keeps the old arc");
});

test("ending a meeting with a goal records the result and the line: the model's answer, or the rule when the model is off", async () => {
  const D = deal("Fjord ended", "MEETING");
  const made = (await call(seller, `/api/deal-cases/summit/${D}/live`, "POST", { mode: "real", meeting_type: "delivery", goal: GOAL })).json;
  say(made.meeting.board_id, [
    { speaker: "seller", text: "Can we get a written yes to host the peer event and a dated calendar for the first quarter?" },
    { speaker: "Maria Test", text: "Yes, we will host the peer event, and I will send a written yes with a dated calendar for the first quarter." },
  ]);
  mock.judge = { result: "met", line: 2 };
  feed(use("findings", { findings: [] }));
  const ended = await call(seller, `/api/live/${made.meeting.id}/end`, "POST", {});
  assert.equal(ended.status, 200);
  const goal = ended.json.summary.goal;
  assert.deepEqual([goal.text, goal.result, goal.by], [GOAL, "met", "model"]);
  assert.match(goal.line, /^Yes, we will host the peer event/);
  assert.deepEqual((await call(seller, `/api/live/${made.meeting.id}`)).json.summary.goal, goal, "kept on the meeting");

  // A meeting with no goal gets no goal block and no judge call.
  const plain = (await call(seller, `/api/deal-cases/summit/${deal("Fjord plain", "MEETING")}/live`, "POST", { mode: "real" })).json;
  mock.judged.length = 0;
  feed(use("findings", { findings: [] }));
  const plainEnd = await call(seller, `/api/live/${plain.meeting.id}/end`, "POST", {});
  assert.equal(plainEnd.json.summary.goal, undefined);
  assert.equal(mock.judged.length, 0);

  // The model fails at the end: the rule still gives a result.
  const D2 = deal("Fjord ended 2", "MEETING");
  const m2 = (await call(seller, `/api/deal-cases/summit/${D2}/live`, "POST", { mode: "real", goal: GOAL })).json;
  say(m2.meeting.board_id, [{ speaker: "seller", text: "Hello there." }, { speaker: "Maria Test", text: "We can host the peer event but nothing is dated yet." }]);
  mock.judge = "fail";
  feed(use("findings", { findings: [] }));
  const e2 = await call(seller, `/api/live/${m2.meeting.id}/end`, "POST", {});
  assert.deepEqual([e2.json.summary.goal.result, e2.json.summary.goal.by], ["partly", "rule"]);
  mock.judge = { result: "met", line: 1 };
});

// ---------- review fixes ----------

test("a delivery meeting with no goal and nothing to walk (or workstreams that could not be read) runs the ordinary arc: no delivery phase, no delivery rules, no delivery close", () => {
  const nothing = analyse(newMemory(T0), { turns, now: T0 + 60_000, clock, delivery: { goal: "", work: [] } });
  assert.equal(nothing.delivery, false);
  assert.notEqual(nothing.phase, "delivery");
  assert.doesNotMatch(nothing.text, /DELIVERY MEETING|WORKSTREAMS TO WALK/);
  const bye = analyse(newMemory(T0), { turns: [...turns, { who: "them", speaker: "Maria Test", text: "Thanks, goodbye, I have to go." }], now: T0 + 60_000, clock, delivery: { goal: "", work: [] } });
  assert.doesNotMatch(bye.text, /The goal of the meeting is met|Time is up or the buyer is leaving/, "the ordinary close, not the delivery one");
  assert.equal(bye.goalMet, false);
  // The coach's own gate: a delivery meeting needs a goal or a workstream.
  assert.equal(isDelivery({ meetingKind: "delivery", goal: undefined, workstreams: [] }), false);
  assert.equal(isDelivery({ meetingKind: "delivery" }), false);
  assert.equal(isDelivery({ meetingKind: "delivery", goal: GOAL, workstreams: [] }), true, "a goal alone is enough");
  assert.equal(isDelivery({ meetingKind: "delivery", workstreams: coachWorkstreams(rows, TODAY, true) }), true, "a workstream alone is enough");
  assert.equal(isDelivery({ meetingKind: "first", goal: GOAL, workstreams: coachWorkstreams(rows, TODAY, true) }), false);
  const bare = buildCoachSystem(dctx({ goal: undefined, workstreams: [] }));
  assert.doesNotMatch(bare, /DELIVERY meeting|MEETING TYPE: delivery|OPEN WORKSTREAMS/);
  assert.match(buildCoachSystem(dctx({ workstreams: [] })), /This is a DELIVERY meeting/);
});

test("a workstream that already holds their owner and a due day is settled at the start and is not walked again; one missing either is still walked", () => {
  const stored = [
    { id: "w_done", title: "Supplier day, Bergen", due: "2026-12-20", owner_them: "Maria Test" },
    { id: "w_nodate", title: "Kickoff", due: null, owner_them: "Ola Test" },
    { id: "w_noowner", title: "Introduction", due: "2026-12-22", owner_them: "" },
  ];
  const mem = newMemory(T0);
  const st = deliveryState(mem, { goal: GOAL, work: stored });
  assert.deepEqual(st.walk.map((w) => w.id), ["w_nodate", "w_noowner"]);
  assert.deepEqual(mem.workstreams.w_done, { owner: true, date: true }, "the memory is seeded from the stored rows");
  const a = analyse(newMemory(T0), { turns, now: T0 + 60_000, clock, goal: GOAL, delivery: { goal: GOAL, work: stored } });
  assert.deepEqual(a.walk.map((w) => w.id), ["w_nodate", "w_noowner"]);
  assert.doesNotMatch(a.text, /\[w_done\]/);
  assert.equal(deliveryState(newMemory(T0), { goal: "", work: [stored[0]] }).goalMet, true, "everything already settled and no goal written: done");
});

test("the goal rule and the judge accept only the client's line, a note, a confirmed item or the agreed next step; a line of unknown side never counts and is never called a NOTE", async () => {
  const unknownOnly = [ev("unknown", "Yes, we will host the peer event and send a written yes with a dated calendar for the first quarter.")];
  assert.equal(goalByRule(GOAL, unknownOnly).result, "not_met");
  assert.equal(goalByRule(GOAL, [ev("note", unknownOnly[0].text)]).result, "met", "a note typed in the meeting counts");
  assert.equal(normalizeGoalJudgement({ result: "met", line: 1 }, GOAL, unknownOnly, unknownOnly), null, "the judge cannot cite an unknown line");
  assert.equal(normalizeGoalJudgement({ result: "met", line: 1 }, GOAL, [ev("note", unknownOnly[0].text)], [ev("note", unknownOnly[0].text)])?.by, "model");
  mock.judge = { result: "met", line: 1 };
  mock.judged.length = 0;
  const out = await assessGoal(ai(mock), { ...evidenceIn, lines: [...unknownOnly, ev("note", "A note says they agreed.")] });
  const sent = JSON.stringify(mock.judged[0].messages);
  assert.match(sent, /\[1\] SPEAKER: Yes, we will host/);
  assert.match(sent, /\[2\] NOTE: A note says/);
  assert.doesNotMatch(sent, /NOTE: Yes, we will host/);
  assert.equal(out.by === "rule" || out.line !== unknownOnly[0].text, true, "the unknown line is never the line that met the goal");
});
