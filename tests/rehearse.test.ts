// Prep Studio rehearsal (text) and karaoke script with a scripted model (no network): the persona is built only from the case model,
// panel turns are attributed, the practice board stays out of the CRM, deal board, boards list and summary, spend is metered and capped
// under its own kind, the scorecard and script have a fixed shape, scripts are editable and versioned, and the karaoke cursor follows the board.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { callCost } from "../src/ask.ts";
import { loadConfig } from "../src/config.ts";
import { buildPersona } from "../src/rehearse.ts";
import { buildScriptPrompt, normalizeScript, scriptMarkdown, topicsByGap } from "../src/script.ts";
import { normalizeModel } from "../src/case-model.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { firstOpen, haveSet, segmentClock, segmentDone, step, stepOnFill } from "../web/karaoke-core.js";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const env = (db: string, extra: Record<string, string> = {}) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key, ...extra,
});
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-reh-")), name);

type Reply = { content: unknown[]; usage?: Record<string, number> };
const mock = {
  queue: [] as Reply[],
  calls: [] as any[],
  async create(body: Record<string, unknown>) {
    mock.calls.push(structuredClone(body));
    const r = mock.queue.shift();
    if (!r) throw new Error("no scripted reply");
    return r;
  },
};
const U = (input = 3000, output = 120, extra: Record<string, number> = {}) => ({ input_tokens: input, output_tokens: output, ...extra });
const use = (name: string, input: unknown, usage = U()): Reply => ({ content: [{ type: "tool_use", id: `tu_${randomUUID().slice(0, 8)}`, name, input }], usage });
const feed = (...r: Reply[]) => { mock.queue.length = 0; mock.calls.length = 0; mock.queue.push(...r); };

const app = createApp(loadConfig(env(tmp("t.sqlite"))), { askClient: mock as never });
const base = `http://127.0.0.1:${await app.listen(0)}`;
const noKey = createApp(loadConfig(env(tmp("n.sqlite"))));
const baseNoKey = `http://127.0.0.1:${await noKey.listen(0)}`;
test.after(async () => { await app.close(); await noKey.close(); await harbor.close(); await summit.close(); });

async function signUp(email: string, b = base) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${b}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${b}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${b}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return { cookie, id: ((await (await fetch(`${b}/api/auth/me`, { headers: { cookie } })).json()) as any).user.id as string };
}
async function call(cookie: string, p: string, method = "GET", body?: unknown, b = base) {
  const r = await fetch(b + p, { method, headers: { cookie, ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, json: parsed, headers: r.headers };
}

const owner = await signUp("owner@example.com");
const seller = await signUp("seller@example.com");
const other = await signUp("other@example.com");

// ---- fixtures: a case model with two stakeholders; the files carry a marker the persona must never see ----
const FILE_MARKER = "FILE-ONLY-SECRET-9931";
const model = {
  summary: "Orchard wants a calmer way to run its quality reviews.",
  goal: "Agree a pilot with the quality team.",
  slot_min: 40,
  our_attendees: [{ name: "Anna Seller", role: "Account lead" }],
  their_attendees: [{ name: "Simon Larch", role: "Head of Quality" }, { name: "Dora Vance", role: "Procurement lead" }],
  stakeholders: [
    { id: "s1", name: "Simon Larch", role: "Head of Quality", powers: ["decision_maker"], cares_about: ["audit readiness"], visionmatch: "One place for review evidence", value_business: ["fewer audit findings"], value_personal: ["a calm inspection week"], objections: ["We already have a validated system", "Who maintains this after the pilot?"], how_they_talk: "Dry, precise, short sentences", relationships: ["Distrusts IT"], vp: { business_issue: "Audit findings keep recurring", problems: ["Evidence scattered across tools"], visionmatch: "A single evidence trail", value: "Fewer repeat findings", power: "Signs off quality tooling", plan: "Pilot in Q1" } },
    { id: "s2", name: "Dora Vance", role: "Procurement lead", powers: ["blocker"], cares_about: ["contract risk"], visionmatch: "", value_business: [], value_personal: [], objections: ["Our standard terms apply"], how_they_talk: "Formal", relationships: [], vp: { business_issue: "", problems: [], visionmatch: "", value: "", power: "", plan: "" } },
    { id: "s3", name: "Pia Hidden", role: "Not in the room", powers: ["user"], cares_about: ["PRIVATE-PIA-CONCERN"], visionmatch: "", value_business: [], value_personal: [], objections: ["PIA-OBJECTION-TEXT"], how_they_talk: "", relationships: [], vp: { business_issue: "", problems: [], visionmatch: "", value: "", power: "", plan: "" } },
  ],
  checklist: [
    { key: "objective.goal", status: "have", note: "Calmer quality reviews before the 2027 audit", source: "x" },
    { key: "problems.cause", status: "ask", question: "What causes the repeat findings?" },
    { key: "power.decider", status: "missing", question: "Who signs the pilot?" },
  ],
  hard_lines: [{ text: "Orchard Pharma GmbH, never OPX" }, { text: "Never quote a price" }],
  verify_flags: [{ text: "Audit date may be 2027 or 2028", conflict: "files disagree" }],
  assets: [{ kind: "demo", name: "Review workflow demo", note: "upload, point, line" }],
};

async function makeCase(cookie: string, extra: Record<string, unknown> = {}, withModel = true) {
  const c = (await call(cookie, "/api/cases", "POST", { company_name: "Orchard Test", ...extra })).json;
  if (withModel) await call(cookie, `/api/cases/${c.case.id}/model`, "PUT", { base_version: 0, model });
  return c.case.id as string;
}
const reply = (turns: { speaker: string; text: string }[], raised: string[] = [], usage = U()) => use("reply", { turns, objections_raised: raised }, usage);
const boardRow = (id: string) => app.store.database.prepare("SELECT * FROM boards WHERE id = ?").get(id) as any;
const usageRows = (userId: string) => app.store.database.prepare("SELECT kind, model, cost_usd, cache_read_tokens FROM ask_usage WHERE user_id = ? ORDER BY created_at").all(userId) as { kind: string; model: string; cost_usd: number; cache_read_tokens: number }[];

test("persona prompt holds only case facts: the selected stakeholders, unsettled gaps as unknowns, hard lines; no file text, no other people's profiles", async () => {
  const caseId = await makeCase(seller.cookie);
  await call(seller.cookie, `/api/cases/${caseId}/notes`, "POST", { title: "Notes", text: `${FILE_MARKER} the raw file says things the model never kept` });
  const r = (await call(seller.cookie, `/api/cases/${caseId}/rehearsals`, "POST", { stakeholder_ids: ["s1"], difficulty: "realistic" })).json;
  feed(reply([{ speaker: "Simon Larch", text: "Go ahead." }]));
  const out = await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "Thanks for the time. What is on your mind this quarter?" });
  assert.equal(out.status, 200);
  const system = mock.calls[0].system[0].text as string;
  for (const fact of ["Simon Larch", "Head of Quality", "audit readiness", "Dry, precise, short sentences", "We already have a validated system", "s1.o1", "Calmer quality reviews before the 2027 audit", "Orchard Pharma GmbH, never OPX", "Audit date may be 2027 or 2028", "Review workflow demo"]) assert.ok(system.includes(fact), `persona holds: ${fact}`);
  assert.ok(!system.includes(FILE_MARKER), "uploaded file text never reaches the persona");
  assert.ok(!system.includes("PRIVATE-PIA-CONCERN") && !system.includes("PIA-OBJECTION-TEXT"), "a stakeholder who is not played shows no profile");
  assert.match(system, /Pia Hidden, Not in the room/, "only name and role of the others");
  assert.match(system, /Not settled on your side[^\n]*Cause/i, "open gaps are things the persona does not know yet");
  assert.match(system, /do not know or would have to check/);
  assert.match(system, /Never invent private facts about a real person/);
  assert.match(system, /realistic|busy, polite buyer/);
  assert.ok(!system.includes("Anna Seller") || /seller's side/.test(system));
  // the unit builder agrees
  const m = normalizeModel(model, { trust: true });
  const direct = buildPersona({ model: m, stakeholderIds: ["s2"], difficulty: "tough", language: "en", segment: { title: "Procurement terms", topic: "power", stakeholder: "Dora Vance" } });
  assert.match(direct, /sceptical/);
  assert.match(direct, /Procurement terms/);
  assert.ok(!direct.includes("audit readiness") && !direct.includes("s1.o1"));
});

test("model call: low effort, cached system and last message, Sonnet, tool choice auto; metered as rehearsal with cost per turn", async () => {
  const caseId = await makeCase(seller.cookie);
  const r = (await call(seller.cookie, `/api/cases/${caseId}/rehearsals`, "POST", { stakeholder_ids: ["s1"] })).json;
  feed(reply([{ speaker: "Simon Larch", text: "Fine." }], [], U(3000, 100, { cache_read_input_tokens: 2000, cache_creation_input_tokens: 500 })));
  const before = usageRows(seller.id).length;
  const out = await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "Tell me about audits." });
  const body = mock.calls[0];
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.deepEqual(body.output_config, { effort: "low" });
  assert.deepEqual(body.tool_choice, { type: "auto" });
  assert.deepEqual(body.system[0].cache_control, { type: "ephemeral" });
  assert.deepEqual(body.messages.at(-1).content[0].cache_control, { type: "ephemeral" });
  assert.equal(body.tools[0].name, "reply");
  const rows = usageRows(seller.id);
  assert.equal(rows.length, before + 1);
  assert.equal(rows.at(-1)!.kind, "rehearsal");
  const expected = callCost("sonnet", U(3000, 100, { cache_read_input_tokens: 2000, cache_creation_input_tokens: 500 }));
  assert.equal(out.json.usage.cost_usd, expected);
  assert.equal(rows.at(-1)!.cost_usd, expected);
  // the Account spend view counts rehearsal separately from Ask
  const spend = (await call(seller.cookie, "/api/ask/usage")).json;
  assert.ok(spend.by_kind.rehearsal.month_usd >= expected);
  assert.equal(spend.by_kind.ask.month_usd, 0);
});

test("panel: the persona names who speaks, turns carry that name onto the board, unknown names fall back, one stakeholder is always named right", async () => {
  const caseId = await makeCase(seller.cookie);
  const r = (await call(seller.cookie, `/api/cases/${caseId}/rehearsals`, "POST", { stakeholder_ids: ["s1", "s2"], difficulty: "tough" })).json;
  assert.deepEqual(r.rehearsal.stakeholders, ["Simon Larch", "Dora Vance"]);
  feed(reply([{ speaker: "dora vance", text: "What are your standard terms?" }, { speaker: "Simon Larch", text: "And I need it validated." }], ["s2.o1", "s1.o1", "s3.o1", "bogus"]));
  const out = await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "Let me walk you through the pilot." });
  assert.deepEqual(out.json.turns.map((t: any) => [t.role, t.speaker]), [["seller", "seller"], ["prospect", "Dora Vance"], ["prospect", "Simon Larch"]]);
  assert.deepEqual(out.json.turns[1].objections, ["s2.o1", "s1.o1"], "only objections of played stakeholders, by id");
  assert.match(mock.calls[0].system[0].text, /name who speaks/);
  assert.deepEqual(mock.calls[0].tools[0].input_schema.properties.turns.items.properties.speaker.enum, ["Simon Larch", "Dora Vance"]);
  const sid = (app.store.database.prepare("SELECT session_id FROM rehearsals WHERE id = ?").get(r.rehearsal.id) as any).session_id as string;
  const segs = app.store.segmentsAfter(sid, 0);
  assert.deepEqual(segs.map((s) => s.speaker), ["seller", "Dora Vance", "Simon Larch"]);
  assert.ok(segs.every((s, i) => i === 0 || s.start_ms >= segs[i - 1].end_ms), "lines are laid out in time");
  // an unknown speaker name goes to the first stakeholder; history keeps the names for a panel
  feed(reply([{ speaker: "Somebody Else", text: "Noted." }]));
  const again = await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "Thank you both." });
  assert.equal(again.json.turns[1].speaker, "Simon Larch");
  assert.match(String(mock.calls[0].messages.at(-2).content), /Dora Vance: What are your standard terms\?/);
  // a single stakeholder is always named right, and plain text instead of the tool still answers
  const solo = (await call(seller.cookie, `/api/cases/${caseId}/rehearsals`, "POST", { stakeholder_ids: ["s2"] })).json;
  feed({ content: [{ type: "text", text: "Send me the terms." }], usage: U() });
  const plain = await call(seller.cookie, `/api/rehearsals/${solo.rehearsal.id}/turn`, "POST", { text: "Hello" });
  assert.equal(plain.json.turns[1].speaker, "Dora Vance");
  assert.equal(plain.json.turns[1].text, "Send me the terms.");
});

test("practice board: marked, filled live, and out of the boards list, boards summary, deal board, CRM send and CRM link", async () => {
  const caseId = await makeCase(seller.cookie);
  const r = (await call(seller.cookie, `/api/cases/${caseId}/rehearsals`, "POST", { stakeholder_ids: ["s1"] })).json;
  const boardId = r.rehearsal.board_id as string;
  feed(reply([{ speaker: "Simon Larch", text: "Our goal is a calm audit week next year." }]));
  await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "What do you want from this quarter?" });
  const board = boardRow(boardId);
  assert.equal(board.rehearsal_case_id, caseId);
  assert.match(board.opportunity_name, /^Rehearsal ·/);
  assert.equal(board.crm_opportunity_id, null);
  feed(use("scorecard", { questions_covered: [], objections: [], hard_line_slips: [], do_differently: [], summary: "" }));
  assert.ok(!(await call(seller.cookie, "/api/boards")).json.boards.some((b: any) => b.id === boardId), "not in the boards list");
  const summary = (await call(seller.cookie, "/api/boards/summary")).json;
  assert.ok(!JSON.stringify(summary).includes(boardId), "not in the boards summary");
  assert.ok(!app.store.listBoards(seller.id).some((b) => b.id === boardId));
  assert.ok(app.store.listBoards(seller.id, true).some((b) => b.id === boardId), "export and delete still see it");
  assert.throws(() => app.store.setCrmLink(boardId, { workspace: "summit", company_id: randomUUID(), opportunity_id: randomUUID() }), (e: any) => e.status === 409);
  assert.equal(app.store.dealBoards(seller.id, "summit").filter((b) => b.id === boardId).length, 0);
  const send = await call(seller.cookie, `/api/boards/${boardId}/crm/send`, "POST", { people: [] });
  assert.equal(send.status, 409);
  assert.match(JSON.stringify(send.json), /practice only/);
  // the station fills as in a real meeting: ending waits for the station, and the seller can read its view
  const ended = await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/end`, "POST");
  assert.equal(ended.status, 200);
  const view = (await call(seller.cookie, `/api/boards/${boardId}/station`)).json;
  assert.ok(view.passes >= 1, "the station read the practice lines");
  assert.ok(view.talk.seller_ms > 0 && view.talk.client_ms > 0);
  // the owner of another account cannot reach it
  assert.equal((await call(other.cookie, `/api/rehearsals/${r.rehearsal.id}`)).status, 404);
  assert.equal((await call(other.cookie, `/api/boards/${boardId}/station`)).status, 404);
});

test("scorecard: fixed shape, objections raised vs handled, slips must quote the seller, exactly three things to do differently, stored and replayable", async () => {
  const caseId = await makeCase(seller.cookie);
  const r = (await call(seller.cookie, `/api/cases/${caseId}/rehearsals`, "POST", { stakeholder_ids: ["s1"] })).json;
  feed(reply([{ speaker: "Simon Larch", text: "We already have a validated system." }], ["s1.o1"]));
  await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "What causes the repeat findings? And who signs the pilot?" });
  feed(reply([{ speaker: "Simon Larch", text: "Hm. And who maintains it?" }], ["s1.o2"]));
  await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "Our OPX pilot costs 40 000 dollars." });
  feed(use("scorecard", {
    questions_covered: ["problems.cause", "not.a.key"],
    objections: [{ id: "s1.o1", handled: true, note: "Acknowledged and reframed" }, { id: "s1.o2", handled: false, note: "Dodged" }],
    hard_line_slips: [{ line: "Never quote a price", quote: "costs 40 000 dollars" }, { line: "Orchard Pharma GmbH, never OPX", quote: "words the seller never said" }],
    do_differently: ["One", "Two"],
    summary: "Good discovery, weak close.",
  }, U(4000, 400)));
  const ended = await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/end`, "POST");
  assert.equal(ended.status, 200);
  const card = ended.json.scorecard;
  assert.deepEqual(Object.keys(card).sort(), ["autoplay", "autoplay_only", "autoplay_turns", "checks_filled", "checks_missed", "checks_total", "do_differently", "duration_s", "hard_line_slips", "model_scored", "objections", "objections_handled", "objections_raised", "questions", "summary", "talk", "topics", "turns"]);
  assert.equal(card.model_scored, true);
  assert.equal(card.turns, 2);
  assert.equal(card.topics.length, 6);
  assert.equal(card.questions.asked, 2);
  assert.equal(card.questions.recommended, 17 + 0, "every open gap is a recommended question (18 checks, 1 known)");
  assert.deepEqual(card.questions.covered.map((c: any) => c.key), ["problems.cause"]);
  assert.ok(card.questions.missed.length === 16 && card.questions.missed.every((m: any) => m.question));
  assert.deepEqual(card.objections.map((o: any) => [o.id, o.handled]), [["s1.o1", true], ["s1.o2", false]]);
  assert.equal(card.objections_raised, 2);
  assert.equal(card.objections_handled, 1);
  assert.deepEqual(card.hard_line_slips, [{ line: "Never quote a price", quote: "costs 40 000 dollars" }], "a slip whose quote is not in the transcript is dropped");
  assert.equal(card.do_differently.length, 3);
  assert.equal(card.do_differently.slice(0, 2).join("|"), "One|Two");
  assert.ok(card.talk.seller_pct > 0 && card.talk.seller_pct < 100);
  assert.equal(card.checks_total, 18);
  // one scorecard call, then the rehearsal is closed and replayable
  assert.equal(mock.calls.length, 1);
  assert.deepEqual(mock.calls[0].system[0].cache_control, { type: "ephemeral" });
  assert.equal((await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "more" })).status, 409);
  const replay = (await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}`)).json;
  assert.equal(replay.turns.length, 4);
  assert.deepEqual(replay.scorecard, card);
  const list = (await call(seller.cookie, `/api/cases/${caseId}/rehearsals`)).json.rehearsals;
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "ended");
  assert.equal(list[0].score.objections_handled, 1);
  assert.ok(list[0].cost_usd > 0);
});

test("caps apply: at the cap the small model plays and scores, past 110% the model is not called, and a refused budget still lets you end with counts only", async () => {
  const caseId = await makeCase(seller.cookie);
  const r = (await call(seller.cookie, `/api/cases/${caseId}/rehearsals`, "POST", { stakeholder_ids: ["s1"] })).json;
  const month = (await call(seller.cookie, "/api/ask/usage")).json;
  // the owner sets a daily cap just under what is already spent: 100% reached, so the small model answers
  await call(owner.cookie, "/api/ask/settings", "POST", { daily_cap_usd: Math.max(0.01, Math.round(month.day_usd * 100) / 100 || 0.01), monthly_cap_usd: 1000 });
  const now = (await call(seller.cookie, "/api/ask/usage")).json;
  if (now.mode === "ok" || now.mode === "warn") await call(owner.cookie, "/api/ask/settings", "POST", { daily_cap_usd: 0.01 });
  assert.ok(["haiku_only", "refused"].includes((await call(seller.cookie, "/api/ask/usage")).json.mode));
  await call(owner.cookie, "/api/ask/settings", "POST", { daily_cap_usd: Math.round(((await call(seller.cookie, "/api/ask/usage")).json.day_usd / 1.05) * 1e4) / 1e4 || 0.01 });
  const mode = (await call(seller.cookie, "/api/ask/usage")).json.mode;
  if (mode === "haiku_only") {
    feed(reply([{ speaker: "Simon Larch", text: "Short answer." }]));
    const small = await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "Hello there" });
    assert.equal(small.status, 200);
    assert.equal(mock.calls[0].model, "claude-haiku-5-5");
    assert.equal(usageRows(seller.id).at(-1)!.model, "claude-haiku-5-5");
  }
  await call(owner.cookie, "/api/ask/settings", "POST", { daily_cap_usd: 0.01 });
  assert.equal((await call(seller.cookie, "/api/ask/usage")).json.mode, "refused");
  feed();
  const refused = await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "Anyone there?" });
  assert.equal(refused.status, 429);
  assert.equal(mock.calls.length, 0, "no model call past the cap");
  const ended = await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/end`, "POST");
  assert.equal(ended.status, 200);
  assert.equal(ended.json.scorecard.model_scored, mode === "haiku_only" ? false : false);
  assert.equal(ended.json.scorecard.do_differently.length, 3);
  assert.equal(mock.calls.length, 0);
  const script = await call(seller.cookie, `/api/cases/${caseId}/script/generate`, "POST", { slot_min: 30 });
  assert.equal(script.status, 429, "script generation shares the cap");
  await call(owner.cookie, "/api/ask/settings", "POST", { daily_cap_usd: 1000, monthly_cap_usd: 1000 });
});

test("guards: owner only, a case needs its model, 1 to 3 stakeholders from the case, valid difficulty and language, text limits, turn cap, no key", async () => {
  const caseId = await makeCase(seller.cookie);
  const bare = await makeCase(seller.cookie, {}, false);
  assert.equal((await call(other.cookie, `/api/cases/${caseId}/rehearsals`, "POST", { stakeholder_ids: ["s1"] })).status, 404);
  assert.equal((await call(other.cookie, `/api/cases/${caseId}/rehearsals`)).status, 404);
  assert.equal((await call("", `/api/cases/${caseId}/rehearsals`)).status, 401);
  assert.equal((await call(seller.cookie, `/api/cases/${bare}/rehearsals`, "POST", { stakeholder_ids: ["s1"] })).status, 409, "no case model yet");
  for (const bad of [{}, { stakeholder_ids: [] }, { stakeholder_ids: ["s1", "s2", "s3", "s4"] }, { stakeholder_ids: ["nope"] }, { stakeholder_ids: ["s1"], difficulty: "brutal" }, { stakeholder_ids: ["s1"], language: "klingon" }, { stakeholder_ids: ["s1"], start_segment: "g9" }]) {
    assert.equal((await call(seller.cookie, `/api/cases/${caseId}/rehearsals`, "POST", bad)).status, 400, JSON.stringify(bad));
  }
  const r = (await call(seller.cookie, `/api/cases/${caseId}/rehearsals`, "POST", { stakeholder_ids: ["s1", "s2", "s3"], language: "nb" })).json;
  assert.equal(r.rehearsal.language, "nb");
  assert.equal((await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "   " })).status, 400);
  assert.equal((await call(other.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "hi" })).status, 404);
  assert.equal((await call(other.cookie, `/api/rehearsals/${r.rehearsal.id}/end`, "POST")).status, 404);
  feed(reply([{ speaker: "Simon Larch", text: "ok" }]));
  await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "x".repeat(5000) });
  assert.equal(mock.calls[0].messages.at(-1).content[0].text.length, 1500, "long input is clipped");
  assert.match(mock.calls[0].system[0].text, /Speak in Norwegian/);
  // model failure leaves nothing half written
  feed();
  const failed = await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "this will fail" });
  assert.equal(failed.status, 502);
  assert.equal((await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}`)).json.turns.length, 2, "the failed turn was not stored");
  // delete takes the practice board with it
  const boardId = r.rehearsal.board_id;
  assert.equal((await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}`, "DELETE")).status, 200);
  assert.equal(boardRow(boardId), undefined);
  assert.equal((await call(seller.cookie, `/api/rehearsals/${r.rehearsal.id}`)).status, 404);
  // no Anthropic key: rehearsal and script say so
  const s2 = await signUp("seller@example.com", baseNoKey);
  const c2 = (await call(s2.cookie, "/api/cases", "POST", { company_name: "NoKey Co" }, baseNoKey)).json.case.id;
  await call(s2.cookie, `/api/cases/${c2}/model`, "PUT", { base_version: 0, model }, baseNoKey);
  assert.equal((await call(s2.cookie, `/api/cases/${c2}/rehearsals`, "POST", { stakeholder_ids: ["s1"] }, baseNoKey)).status, 503);
  assert.equal((await call(s2.cookie, `/api/cases/${c2}/script/generate`, "POST", {}, baseNoKey)).status, 503);
});

test("deleting a case, or the account, removes its rehearsals, scripts and practice boards", async () => {
  const s = await signUp("cleanup@example.com");
  const caseId = await makeCase(s.cookie);
  const r = (await call(s.cookie, `/api/cases/${caseId}/rehearsals`, "POST", { stakeholder_ids: ["s1"] })).json;
  feed(reply([{ speaker: "Simon Larch", text: "ok" }]));
  await call(s.cookie, `/api/rehearsals/${r.rehearsal.id}/turn`, "POST", { text: "hello" });
  feed(use("script", { segments: [{ kind: "opening", title: "Open", minutes: 5, lines: ["Hello."] }] }));
  await call(s.cookie, `/api/cases/${caseId}/script/generate`, "POST", {});
  const counts = app.store.countForUser(s.id);
  assert.equal(counts.rehearsals, 1);
  assert.ok(counts.rehearsal_turns >= 2 && counts.case_scripts === 1);
  const exp = app.store.exportUser(s.id) as any;
  assert.equal(exp.rehearsal.rehearsals.length, 1);
  assert.equal(exp.rehearsal.scripts.length, 1);
  assert.equal((await call(s.cookie, `/api/cases/${caseId}`, "DELETE")).status, 200);
  assert.equal(boardRow(r.rehearsal.board_id), undefined, "the practice board went with the case");
  const after = app.store.countForUser(s.id);
  assert.deepEqual([after.rehearsals, after.rehearsal_turns, after.case_scripts], [0, 0, 0]);
  const c2 = await makeCase(s.cookie);
  await call(s.cookie, `/api/cases/${c2}/rehearsals`, "POST", { stakeholder_ids: ["s1"] });
  app.store.deleteUserData(s.id);
  const gone = app.store.database.prepare("SELECT COUNT(*) AS n FROM boards WHERE owner_id = ?").get(s.id) as { n: number };
  assert.equal(gone.n, 0);
});

// ---------------- karaoke script ----------------

const SCRIPT = {
  segments: [
    { kind: "opening", title: "Open and agenda check", minutes: 4, lines: ["Thanks for making time — let me check the agenda.", "We have forty minutes - is that right?"], questions: [{ primary: "What would make this hour worth it?", follow_up: "Anything we should drop?" }], checks: ["objective.goal", "objective.nope"], stakeholder: "s1", topic: "objective" },
    { kind: "discovery", title: "Problems behind the findings", minutes: 10, topic: "problems", stakeholder: "s1", lines: ["Walk me through the last audit."], questions: [{ primary: "What causes the repeat findings?", follow_up: "Who feels it most?" }], checks: ["problems.cause", "problems.impact"], cue_cards: [{ if_they_say: "It is the tools", then_you: "Ask which tools" }] },
    { kind: "demo", title: "Review workflow demo", minutes: 12, topic: "visionmatch", stakeholder: "zzz", lines: ["Here is the review."], questions: [], checks: ["visionmatch.fix_view"], steps: [{ action: "Open the review board", line: "This is one review.", point: "Evidence lives in one place", reaction: "Simon nods at the trail" }, { action: "", line: "dropped step" }] },
    { kind: "objection", title: "Validated system", minutes: 5, stakeholder: "s1", lines: ["We keep your system."], questions: [], checks: [], cue_cards: [{ if_they_say: "We already have a validated system", then_you: "Position as a layer on top" }] },
    { kind: "close", title: "Next step and plan", minutes: 5, topic: "plan", lines: ["Can we agree a pilot start?"], questions: [{ primary: "Who signs the pilot?" }], checks: ["plan.next_step", "power.decider"] },
  ],
};

test("script generation: one cached Sonnet call, the case model is the only input, shape is normalised (kinds, checks, stakeholders, no dashes, minutes add up)", async () => {
  const caseId = await makeCase(seller.cookie);
  feed(use("script", SCRIPT, U(6000, 1800)));
  const out = await call(seller.cookie, `/api/cases/${caseId}/script/generate`, "POST", { slot_min: 40 });
  assert.equal(out.status, 200);
  assert.equal(mock.calls.length, 1);
  const body = mock.calls[0];
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.deepEqual(body.system[0].cache_control, { type: "ephemeral" });
  assert.equal(body.tools[0].name, "script");
  assert.deepEqual(body.tool_choice, { type: "auto" });
  const prompt = body.messages[0].content as string;
  assert.match(prompt, /Slot: 40 minutes/);
  assert.ok(prompt.includes("Orchard Pharma GmbH, never OPX") && prompt.includes("Review workflow demo"));
  assert.ok(prompt.indexOf("problems") < prompt.indexOf("objective"), "topics with the most open checks come first");
  const s = out.json.script.script;
  assert.equal(out.json.script.version, 1);
  assert.equal(out.json.cost_usd, callCost("sonnet", U(6000, 1800)));
  assert.equal(s.segments.length, 5);
  assert.equal(s.segments.reduce((a: number, g: any) => a + g.minutes, 0), 40, "minutes add up to the slot");
  assert.deepEqual(s.segments.map((g: any) => g.kind), ["opening", "discovery", "demo", "objection", "close"]);
  const all = JSON.stringify(s);
  assert.ok(!/[–—]/.test(all) && !/ - /.test(all), "no dashes in speakable text");
  assert.deepEqual(s.segments[0].checks, ["objective.goal"], "unknown checks are dropped");
  assert.equal(s.segments[2].stakeholder, "", "unknown stakeholder is dropped");
  assert.equal(s.segments[2].steps.length, 1, "a step without an action is dropped");
  assert.deepEqual(Object.keys(s.segments[2].steps[0]), ["action", "line", "point", "reaction"]);
  assert.deepEqual(s.segments[1].questions, [{ primary: "What causes the repeat findings?", follow_up: "Who feels it most?" }]);
  assert.equal(s.segments[1].cue_cards[0].if_they_say, "It is the tools");
  assert.ok(new Set(s.segments.map((g: any) => g.id)).size === 5);
  assert.equal(usageRows(seller.id).at(-1)!.kind, "script");
  // the same case model, slot and language is answered from the store: no second call, no cost
  feed();
  const again = await call(seller.cookie, `/api/cases/${caseId}/script/generate`, "POST", { slot_min: 40 });
  assert.equal(again.status, 200);
  assert.equal(again.json.cached, true);
  assert.equal(again.json.cost_usd, 0);
  assert.equal(mock.calls.length, 0);
  assert.equal(again.json.script.version, 1);
  // a different slot or an explicit regenerate calls the model and adds a version
  feed(use("script", SCRIPT));
  const slot = await call(seller.cookie, `/api/cases/${caseId}/script/generate`, "POST", { slot_min: 25 });
  assert.equal(slot.json.script.version, 2);
  assert.equal(slot.json.script.script.segments.reduce((a: number, g: any) => a + g.minutes, 0), 25);
  assert.equal(slot.json.versions.length, 2);
  assert.equal((await call(seller.cookie, `/api/cases/${caseId}/script/generate`, "POST", { slot_min: 3 })).status, 400);
  assert.equal((await call(other.cookie, `/api/cases/${caseId}/script/generate`, "POST", {})).status, 404);
  assert.equal((await call(seller.cookie, `/api/cases/${await makeCase(seller.cookie, {}, false)}/script/generate`, "POST", {})).status, 409);
});

test("script edit round trip: versions append, a stale base is refused, edits are normalised, the case model change marks it stale, markdown export prints it", async () => {
  const caseId = await makeCase(seller.cookie);
  feed(use("script", SCRIPT));
  const gen = (await call(seller.cookie, `/api/cases/${caseId}/script/generate`, "POST", { slot_min: 40 })).json;
  const edited = structuredClone(gen.script.script);
  edited.segments[1].lines[0] = "Tell me about the last audit — start anywhere.";
  edited.segments[1].questions.push({ primary: "What did the inspector say?", follow_up: "" });
  edited.segments.splice(3, 1);
  const saved = await call(seller.cookie, `/api/cases/${caseId}/script`, "PUT", { base_version: 1, script: edited });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.script.version, 2);
  assert.equal(saved.json.script.created_by, "seller");
  assert.equal(saved.json.script.script.segments.length, 4);
  assert.equal(saved.json.script.script.segments[1].lines[0], "Tell me about the last audit, start anywhere.");
  assert.equal(saved.json.script.script.segments[1].questions.length, 2);
  assert.equal(saved.json.script.script.segments.reduce((a: number, g: any) => a + g.minutes, 0), 40);
  assert.equal((await call(seller.cookie, `/api/cases/${caseId}/script`, "PUT", { base_version: 1, script: edited })).status, 409, "a newer version exists");
  assert.equal((await call(seller.cookie, `/api/cases/${caseId}/script`, "PUT", { script: edited })).status, 400);
  assert.equal((await call(seller.cookie, `/api/cases/${caseId}/script`, "PUT", { base_version: 2, script: { segments: [] } })).status, 400);
  assert.equal((await call(other.cookie, `/api/cases/${caseId}/script`, "PUT", { base_version: 2, script: edited })).status, 404);
  const v1 = (await call(seller.cookie, `/api/cases/${caseId}/script/1`)).json;
  assert.equal(v1.script.segments.length, 5, "the old version is kept");
  assert.equal((await call(seller.cookie, `/api/cases/${caseId}/script/9`)).status, 404);
  assert.equal((await call(seller.cookie, `/api/cases/${caseId}/script`)).json.stale, false);
  await call(seller.cookie, `/api/cases/${caseId}/model`, "PUT", { base_version: 1, model: { ...model, goal: "A changed goal" } });
  assert.equal((await call(seller.cookie, `/api/cases/${caseId}/script`)).json.stale, true, "the case model moved on");
  const md = await call(seller.cookie, `/api/cases/${caseId}/script.md`);
  assert.equal(md.status, 200);
  assert.match(md.headers.get("content-type") || "", /text\/markdown/);
  assert.match(md.headers.get("content-disposition") || "", /attachment; filename="[^"]+-script-v2\.md"/);
  const text = md.json as string;
  assert.match(text, /^# Orchard Test/);
  assert.match(text, /## 2\. Problems behind the findings \(10 min, from minute \d+\)/);
  assert.match(text, /\*\*Say\*\*\n- Tell me about the last audit, start anywhere\./);
  assert.match(text, /\*\*Steps\*\*\n1\. On screen: Open the review board\n   - Say: This is one review\.\n   - Land: Evidence lives in one place\n   - Expect: Simon nods at the trail/);
  assert.match(text, /\*\*Ask\*\*\n- What causes the repeat findings\?\n  - Follow up: Who feels it most\?/);
  assert.match(text, /\*\*Cue cards\*\*\n- If they say: It is the tools\n  - Then: Ask which tools/);
  assert.match(text, /\*\*Hard lines\*\*\n- Orchard Pharma GmbH, never OPX/);
  assert.equal((await call(other.cookie, `/api/cases/${caseId}/script.md`)).status, 404);
  const oldMd = (await call(seller.cookie, `/api/cases/${caseId}/script.md?version=1`)).json as string;
  assert.match(oldMd, /Walk me through the last audit/);
  assert.match(oldMd, /Validated system/);
});

test("normalizeScript and the prompt: pure checks", () => {
  const n = normalizeScript({ segments: [{ title: "A - B", minutes: 0, kind: "weird", topic: "bad", lines: ["One – two", "", "x".repeat(900)] }, { title: "" }] }, { slot_min: 20, language: "en", stakeholderIds: ["s1"] });
  assert.equal(n.segments.length, 1);
  assert.equal(n.segments[0].title, "A, B");
  assert.equal(n.segments[0].kind, "discovery");
  assert.equal(n.segments[0].topic, "");
  assert.equal(n.segments[0].minutes, 20, "the only segment takes the whole slot");
  assert.deepEqual(n.segments[0].lines.map((l) => l.length <= 220), [true, true]);
  assert.equal(n.segments[0].lines[0], "One, two");
  const m = normalizeModel(model, { trust: true });
  const order = topicsByGap(m);
  assert.equal(order[0].id, "problems", "ties break in station order, most gaps first");
  assert.equal(order.at(-1)!.id, "objective", "the topic with a known check comes last");
  assert.match(buildScriptPrompt({ language: "nb", slot_min: 30, title: "T", company: "C", model: m }), /Norwegian/);
  const md = scriptMarkdown({ title: "T", company: "", version: 3, script: n, model: m });
  assert.match(md, /version 3\. 20 minutes\./);
});

// ---------------- karaoke live mode ----------------

const seg = (id: string, checks: string[], minutes = 5) => ({ id, title: id, minutes, checks, lines: ["a", "b"], questions: [{ primary: "q", follow_up: "" }] });
const viewWith = (...keys: string[]) => ({ topics: [{ id: "problems", checks: ["cause", "impact", "tried"].map((id) => ({ id, status: keys.includes(`problems.${id}`) ? "have" : "ask" })) }, { id: "power", checks: [{ id: "decider", status: keys.includes("power.decider") ? "have" : "missing" }] }] });

test("karaoke cursor advances when the current segment's checks turn green, and only then; keys step back and forth", () => {
  const segs = [seg("open", []), seg("probs", ["problems.cause", "problems.impact"]), seg("who", ["power.decider"]), seg("close", ["plan.next_step"])];
  const none = haveSet(viewWith());
  assert.equal(haveSet(viewWith("problems.cause", "power.decider")).size, 2);
  assert.equal(firstOpen(segs, none), 0, "a segment without checks is only stepped by hand");
  assert.equal(segmentDone(segs[1], haveSet(viewWith("problems.cause"))), false, "all mapped checks must be green");
  assert.equal(segmentDone(segs[1], haveSet(viewWith("problems.cause", "problems.impact"))), true);
  assert.equal(segmentDone(segs[0], none), false);
  // on the checkless opening nothing moves by itself
  assert.equal(stepOnFill(segs, 0, none, haveSet(viewWith("problems.cause", "problems.impact"))), 0);
  // on the problems segment: one check is not enough, both advance
  assert.equal(stepOnFill(segs, 1, none, haveSet(viewWith("problems.cause"))), 1);
  assert.equal(stepOnFill(segs, 1, haveSet(viewWith("problems.cause")), haveSet(viewWith("problems.cause", "problems.impact"))), 2);
  // it skips the next segment when that one is already green (an off-script answer filled it earlier)
  assert.equal(stepOnFill(segs, 1, none, haveSet(viewWith("problems.cause", "problems.impact", "power.decider"))), 3);
  // stepping back to a green segment is not undone by the next view
  const green = haveSet(viewWith("problems.cause", "problems.impact"));
  assert.equal(stepOnFill(segs, 1, green, green), 1);
  assert.equal(step(segs, 1, 1), 2);
  assert.equal(step(segs, 0, -1), 0);
  assert.equal(step(segs, 3, 1), 3);
  assert.equal(firstOpen(segs, green), 0);
  // the last segment never runs off the end
  assert.equal(stepOnFill(segs, 3, none, haveSet({ topics: [{ id: "plan", checks: [{ id: "next_step", status: "have" }] }] })), 3);
  // timer: used against plan
  assert.deepEqual(segmentClock(1000, 61_000, 1), { used: 60, planned: 60, over: false });
  assert.equal(segmentClock(0, 61_000, 1).over, true);
});

test("karaoke feed: a board on the case's deal gets that case's newest script; other boards, rehearsal boards and other sellers get none", async () => {
  const co = randomUUID();
  const deal = randomUUID();
  summit.data.companies.push({ id: co, name: "Orchard Co" });
  summit.data.opportunities.push({ id: deal, name: "Orchard pilot", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
  const c = (await call(seller.cookie, "/api/cases", "POST", { workspace: "summit", opportunity_id: deal })).json.case.id;
  await call(seller.cookie, `/api/cases/${c}/model`, "PUT", { base_version: 0, model });
  feed(use("script", SCRIPT));
  await call(seller.cookie, `/api/cases/${c}/script/generate`, "POST", { slot_min: 40 });
  const linked = (await call(seller.cookie, "/api/boards", "POST", { opportunity_name: "Orchard live", language: "en" })).json;
  const plain = (await call(seller.cookie, "/api/boards", "POST", { opportunity_name: "Unlinked", language: "en" })).json;
  app.store.setCrmLink(linked.id, { workspace: "summit", company_id: co, opportunity_id: deal });
  const feedOut = (await call(seller.cookie, `/api/boards/${linked.id}/karaoke`)).json;
  assert.equal(feedOut.case_id, c);
  assert.equal(feedOut.script.segments.length, 5);
  assert.equal(feedOut.version, 1);
  assert.deepEqual((await call(seller.cookie, `/api/boards/${plain.id}/karaoke`)).json.script, null);
  assert.equal((await call(other.cookie, `/api/boards/${linked.id}/karaoke`)).status, 404);
  const reh = (await call(seller.cookie, `/api/cases/${c}/rehearsals`, "POST", { stakeholder_ids: ["s1"], start_segment: feedOut.script.segments[1].id })).json;
  assert.equal(reh.rehearsal.start_segment, feedOut.script.segments[1].id);
  assert.deepEqual((await call(seller.cookie, `/api/boards/${reh.rehearsal.board_id}/karaoke`)).json.script, null, "a practice board is not the live meeting");
  feed(reply([{ speaker: "Simon Larch", text: "Go on." }]));
  await call(seller.cookie, `/api/rehearsals/${reh.rehearsal.id}/turn`, "POST", { text: "Walk me through it." });
  assert.match(mock.calls[0].system[0].text, /starts at this stage of the meeting: Problems behind the findings \(problems\), aimed at Simon Larch/);
  assert.ok(!mock.calls[0].system[0].text.includes("Walk me through the last audit"), "the seller's script lines never reach the persona");
});
