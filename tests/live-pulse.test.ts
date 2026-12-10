// The meeting pulse on the live screen, end to end: the type guess and slot at Start meeting, a one-click change, practice autoplay
// through the live route, and the introduction harvest (the case pane gets it, the coach is told and never re-asks it).
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { evidenceSource, normalizeBusinessCase } from "../src/business-case-model.ts";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { harvestHtml } from "../web/live-view.js";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-live-")), name);
const summit = await startStub("summit-key", "summit");
const harbor = await startStub("harbor-key", "harbor");
const env = (db: string) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
});

type Reply = { content: unknown[]; usage?: Record<string, number>; stop_reason?: string };
const mock = {
  queue: [] as Reply[],
  calls: [] as any[],
  /** The coach writes a meeting plan (Sonnet) on its first call: those calls are kept apart so the tests count only the turns. */
  plans: [] as any[],
  async create(body: Record<string, unknown>) {
    if ((body.tools as any[] | undefined)?.[0]?.name === "plan") {
      mock.plans.push(structuredClone(body));
      return { content: [{ type: "tool_use", id: "tu_plan", name: "plan", input: { goal: "Learn the problem and agree a next step.", arc: ["discovery", "VisionMatch", "power", "plan"], pov: "A hypothesis to confirm.", target_next_step: "Named people, a date, a reason." } }], usage: { input_tokens: 4000, output_tokens: 300 }, stop_reason: "tool_use" };
    }
    mock.calls.push(structuredClone(body));
    const r = mock.queue.shift();
    if (!r) throw new Error("no scripted reply");
    return r;
  },
};
const U = { input_tokens: 2000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const use = (name: string, input: unknown): Reply => ({ content: [{ type: "tool_use", id: `tu_${randomUUID().slice(0, 8)}`, name, input }], usage: U, stop_reason: "tool_use" });
const feed = (...r: Reply[]) => { mock.queue.length = 0; mock.calls.length = 0; mock.plans.length = 0; mock.queue.push(...r); };
const suggestion = (say = "What would a good result look like for you this year?") => use("suggest", { say, why: "It opens the objective.", type: "question", alternatives: ["Who else is involved?", "When does this need to be done?"], segment_hint: "stay" });
const reply = (speaker: string, text: string) => use("reply", { turns: [{ speaker, text }], objections_raised: [] });

const app = createApp(loadConfig(env(tmp("t.sqlite"))), { askClient: mock as never });
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await summit.close(); await harbor.close(); });
const store = app.store;

async function signUp(email: string) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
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

const seller = await signUp("seller@example.com");
const other = await signUp("other@example.com");
const sellerId = store.userByEmail("seller@example.com")!.id;

const co = randomUUID();
const D1 = randomUUID();
summit.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
summit.data.opportunities.push({ id: D1, name: "Northwind AI Strategy", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });

// The deal's saved business case: hypotheses from prep, one person. Nothing is confirmed yet.
const PREP = (): any => ({ prep_case_id: "p1", quote: "" });
const bc = normalizeBusinessCase(
  {
    corporate_objective: { text: "Grow revenue by 9%", status: "hypothesis", flavour: "revenue", sources: [PREP()] },
    mission_critical_priorities: [{ id: "m1", name: "ERP Migration", owner_lob: "IT", status: "hypothesis", sources: [PREP()] }],
    rows: [{ mcp_id: "m1", challenge: { text: "Programme behind schedule", status: "hypothesis", sources: [PREP()] }, client_initiative: { name: "Migration to S/4 HANA", status: "hypothesis", sources: [PREP()] } }],
    people: [{ name: "Anna Berg", title: "CEO", roles: ["decision maker"], status: "hypothesis", sources: [PREP()] }],
    scores: { fit: 1, value: 1, power: 1, plan: 1 },
    tackle_next: [],
  },
  { evidence: new Map([["p1", evidenceSource("prep", "Prep", "2026-10-01", ["Goal: sell more seats"])]]) },
);
const dc = store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: D1, company_id: co, title: "Northwind AI Strategy" })!.row;
store.dealCases.save(dc.id, bc, "user");
const versions = () => store.dealCases.versions(dc.id).length;

function say(boardId: string, lines: { speaker: string; text: string }[]) {
  const session = store.createSession(sellerId, boardId, "video");
  store.setConsent(sellerId, session.id, { checkbox: true });
  let t = 0;
  store.addSegments(sellerId, session.id, lines.map((l) => ({ speaker: l.speaker, start_ms: (t += 3000), end_ms: t + 2500, text: l.text, channel: l.speaker === "seller" ? "mic" : "tab" })));
  return session.id;
}

// ---------- Start meeting: the type guess and the slot ----------

let real: any;
let sim: any;

test("options guess the meeting type from the case: no earlier meeting is a first meeting, 30 minutes", async () => {
  const opt = await call(seller, `/api/deal-cases/summit/${D1}/live/options`);
  assert.equal(opt.status, 200);
  assert.equal(opt.json.pulse.type, "first");
  assert.equal(opt.json.pulse.prior_meetings, 0);
  assert.equal(opt.json.pulse.slot_min, 30);
  assert.equal(opt.json.pulse.calendar_min, null);
  assert.equal(opt.json.pulse.stage, "MEETING");
  assert.ok(opt.json.pulse.reason.length > 0);
  assert.ok(Array.isArray(opt.json.script_segments));
});

test("a deal at proposal stage is guessed as a proposal meeting, and an account with a won deal as a relationship", async () => {
  const D2 = randomUUID();
  summit.data.opportunities.push({ id: D2, name: "Northwind Proposal", stage: "PROPOSAL", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
  store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: D2, company_id: co, title: "Northwind Proposal" });
  assert.equal((await call(seller, `/api/deal-cases/summit/${D2}/live/options`)).json.pulse.type, "proposal");
  const D3 = randomUUID();
  const co2 = randomUUID();
  summit.data.companies.push({ id: co2, name: "Stonehaven", domainName: { primaryLinkUrl: "stonehaven.com" } });
  summit.data.opportunities.push({ id: randomUUID(), name: "Stonehaven Won", stage: "CUSTOMER", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co2, pointOfContactId: null, ownerId: null });
  summit.data.opportunities.push({ id: D3, name: "Stonehaven Next", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co2, pointOfContactId: null, ownerId: null });
  store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: D3, company_id: co2, title: "Stonehaven Next" });
  const rel = (await call(seller, `/api/deal-cases/summit/${D3}/live/options`)).json.pulse;
  assert.equal(rel.type, "relationship");
  assert.equal(rel.won_deals, 1);
});

test("Start meeting keeps the type and slot the seller picked", async () => {
  const made = await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "real", meeting_type: "follow_up", slot_min: 45 });
  assert.equal(made.status, 201);
  real = made.json;
  assert.equal(real.meeting.type, "follow_up");
  assert.equal(real.meeting.slot_min, 45);
  assert.deepEqual(real.harvest, []);
  assert.equal((await call(seller, `/api/live/${real.meeting.id}`)).json.meeting.type, "follow_up", "it is stored");
});

test("the pulse bar's one-click change: a new type or slot is saved, a bad one is refused", async () => {
  const out = await call(seller, `/api/live/${real.meeting.id}/pulse`, "POST", { meeting_type: "proposal", slot_min: 60 });
  assert.equal(out.status, 200);
  assert.equal(out.json.meeting.type, "proposal");
  assert.equal(out.json.meeting.slot_min, 60);
  const slotOnly = await call(seller, `/api/live/${real.meeting.id}/pulse`, "POST", { slot_min: 9999 });
  assert.equal(slotOnly.json.meeting.slot_min, 180, "a slot is capped");
  assert.equal(slotOnly.json.meeting.type, "proposal", "the type stays");
  assert.equal((await call(seller, `/api/live/${real.meeting.id}/pulse`, "POST", { meeting_type: "party" })).status, 400);
  assert.equal((await call(other, `/api/live/${real.meeting.id}/pulse`, "POST", { slot_min: 20 })).status, 404, "another seller sees a missing meeting");
  await call(seller, `/api/live/${real.meeting.id}/pulse`, "POST", { meeting_type: "first", slot_min: 30 });
});

test("a real meeting has no autoplay", async () => {
  assert.equal((await call(seller, `/api/live/${real.meeting.id}/autoplay`, "POST", {})).status, 409);
});

// ---------- the introduction harvest ----------

const BOARD_INTRO = [
  { speaker: "seller", text: "Thanks for joining. Could we start with quick introductions?" },
  { speaker: "Anna Berg", text: "Of course. I'm the head of platform operations, and I'm responsible for the onboarding stack across the group." },
  { speaker: "Anna Berg", text: "Our top priority this year is cutting onboarding time. We need to decide by end of Q3, and I sponsor this programme." },
];

test("the case pane carries the harvest: the speaker's own words, a confirmed person, and nothing saved to the case", async () => {
  say(real.meeting.board_id, BOARD_INTRO);
  const before = versions();
  feed(use("findings", { findings: [] }));
  const out = await call(seller, `/api/live/${real.meeting.id}/case`, "POST", {});
  assert.equal(out.status, 200);
  const kinds = out.json.harvest.filter((h: any) => h.speaker === "Anna Berg").map((h: any) => h.kind).sort();
  assert.deepEqual(kinds, ["mandate", "priority", "role", "sponsor", "timing"]);
  const anna = out.json.case.people.find((p: any) => p.name === "Anna Berg");
  assert.equal(anna.status, "confirmed", "her status turns confirmed in her own words");
  assert.equal(out.json.marks[anna.id], "confirmed");
  assert.ok(anna.sources.some((s: any) => s.meeting_board_id === real.meeting.board_id && s.speaker.name === "Anna Berg" && /head of platform operations/.test(s.quote)));
  assert.equal(versions(), before, "in memory only, like every live change");
  const st = (await call(seller, `/api/live/${real.meeting.id}`)).json;
  assert.ok(st.harvest.length >= 5);
  const html = harvestHtml(st.harvest);
  assert.match(html, /Confirmed in their words/);
  assert.match(html, /Anna Berg/);
  assert.match(html, /head of platform operations/);
  assert.equal(harvestHtml([]), "");
});

test("the coach is told what was said and never re-asks it: a question that asks for it again is not sent", async () => {
  mock.calls.length = 0;
  feed(suggestion("What is your role in the group?"), suggestion("What is your role in the group?"));
  const refused = await call(seller, `/api/live/${real.meeting.id}/coach`, "POST", {});
  assert.equal(refused.status, 200);
  assert.equal(refused.json.suggestion, null, "both tries re-ask the role, so nothing is sent");
  const turn = JSON.stringify(mock.calls[0].messages);
  assert.match(turn, /CONFIRMED IN THEIR WORDS/);
  assert.match(turn, /Anna Berg: /);
  assert.match(turn, /head of platform operations/);
});

test("practice: autoplay runs through the live route with the rehearsal engine, marked, and the pulse works in practice too", async () => {
  await call(seller, `/api/live/${real.meeting.id}/end`, "POST", {});
  const made = await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "sim", stakeholder_ids: ["s1"], difficulty: "friendly", meeting_type: "first", slot_min: 20 });
  assert.equal(made.status, 201);
  sim = made.json;
  assert.equal(sim.meeting.slot_min, 20);
  feed(suggestion("What would a good year look like for you?"), reply("Anna Berg", "Revenue growth, mostly. Nine percent."));
  const auto = await call(seller, `/api/live/${sim.meeting.id}/autoplay`, "POST", {});
  assert.equal(auto.status, 200);
  assert.ok(auto.json.turns.some((t: any) => t.role === "seller" && t.autoplay === true), "the seller line is marked as Kritt's");
  assert.ok(auto.json.turns.some((t: any) => t.role === "prospect"));
  assert.equal((await call(seller, `/api/live/${sim.meeting.id}/pulse`, "POST", { slot_min: 30 })).json.meeting.slot_min, 30);
  feed(use("score", { summary: "Fine.", top_strengths: [], do_differently: [], objections: [], checks: [] }));
  const done = await call(seller, `/api/live/${sim.meeting.id}/end`, "POST", {});
  assert.equal(done.status, 200);
  assert.equal(done.json.meeting.status, "ended");
  assert.equal((await call(seller, `/api/live/${sim.meeting.id}/autoplay`, "POST", {})).status, 409, "an ended practice takes no more turns");
  assert.equal((await call(seller, `/api/live/${sim.meeting.id}/pulse`, "POST", { slot_min: 20 })).status, 409, "an ended meeting keeps its plan");
});

test("practice plays the prep case picked on the Prep tab, and ignores a case id that is not the seller's", async () => {
  const prepId = store.cases.create(sellerId, { workspace: "summit", company_id: co, opportunity_id: D1, title: "Northwind prep", company_name: "Northwind", language: "auto" }).id;
  store.cases.saveModel(prepId, { summary: "Northwind", goal: "Learn", stakeholders: [{ id: "p1", name: "Per Olsen", role: "CFO", powers: ["decision_maker"], cares_about: ["margin"], value_personal: [], value_business: [], objections: [], vp: { business_issue: "", problems: [], value: "", power: "", plan: "" } }], their_attendees: [{ name: "Per Olsen", role: "CFO" }] } as never, "test");
  const made = await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "sim", case_id: prepId, stakeholder_ids: ["p1"], difficulty: "realistic", language: "en" });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  assert.deepEqual(made.json.sim.stakeholders, ["Per Olsen"], "the picked prep case plays");
  await call(seller, `/api/live/${made.json.meeting.id}/end`, "POST", {});
  const bad = await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "sim", case_id: "not-mine", stakeholder_ids: ["p1"] });
  assert.notEqual(bad.status, 500, "an unknown case id is ignored, never trusted");
  if (bad.status === 201) await call(seller, `/api/live/${bad.json.meeting.id}/end`, "POST", {});
});

test("after a meeting with the same people the guess is a follow-up; people on the case who never spoke make it a follow-up with new people", async () => {
  const again = (await call(seller, `/api/deal-cases/summit/${D1}/live/options`)).json.pulse;
  assert.ok(again.prior_meetings >= 1, "the ended meeting counts");
  assert.equal(again.new_people, 0, "Anna Berg spoke in it");
  assert.equal(again.type, "follow_up");
  const saved = store.dealCases.latest(dc.id)!.json as any;
  const next = structuredClone(saved);
  next.people.push({ ...next.people[0], id: "per-new", name: "Ola Nordmann", sources: [] });
  store.dealCases.save(dc.id, next, "user");
  const fresh = (await call(seller, `/api/deal-cases/summit/${D1}/live/options`)).json.pulse;
  assert.equal(fresh.new_people, 1);
  assert.equal(fresh.type, "first_with_new_people");
  store.dealCases.save(dc.id, saved, "user");
});
