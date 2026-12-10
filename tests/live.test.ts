// One case per deal, step 2: a meeting run from inside the Case, real or simulated, on one live screen. A scripted model, no network.
// Covers: the live route serves both modes, the coach is seeded from the case's tackle-next items, items turn confirmed only on a
// verified client quote, the real path links the meeting to the deal and sends to Twenty, a simulated meeting stays out of the CRM,
// the business case and deal coverage, spend stays on the existing kinds, and a case only reads its own workspace.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evidenceSource, normalizeBusinessCase } from "../src/business-case-model.ts";
import { buildCoachSystem } from "../src/coach.ts";
import { loadConfig } from "../src/config.ts";
import { coachContext } from "../src/live-overlay.ts";
import { modelFromBusinessCase } from "../src/live-persona.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { caseTreeHtml, summaryHtml, tackleHtml } from "../web/live-view.js";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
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
/** A scripted Haiku findings reply. Line 2 is the client's line in the boards below. */
const finding = (kind: string, text: string, quote: string) => use("findings", { findings: [{ kind, line: 2, quote, text, suggested: "confirmed" }] });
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
const usage = (userId: string) => store.database.prepare("SELECT kind, workspace, model FROM ask_usage WHERE user_id = ? ORDER BY created_at").all(userId) as { kind: string; workspace: string; model: string }[];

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

/** What the client says in the meeting: a verbatim stretch is the quote. */
const CEO_LINE = "We must grow revenue by nine percent this year and hold the profit margin at six percent";
function say(boardId: string, lines: { speaker: string; text: string }[]) {
  const session = store.createSession(sellerId, boardId, "video");
  store.setConsent(sellerId, session.id, { checkbox: true });
  let t = 0;
  store.addSegments(sellerId, session.id, lines.map((l) => ({ speaker: l.speaker, start_ms: (t += 3000), end_ms: t + 2500, text: l.text, channel: l.speaker === "seller" ? "mic" : "tab" })));
  return session.id;
}

// ---------- the screen ----------

test("the live screen route serves both modes; the case page, station and rehearsal pages still work", async () => {
  for (const mode of ["real", "sim"]) {
    const r = await fetch(`${base}/case/summit/${D1}/live?mode=${mode}`);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /live\.js/);
  }
  assert.match(await (await fetch(`${base}/case/summit/${D1}`)).text(), /case\.js/, "the case page is not the live page");
  assert.equal((await fetch(`${base}/station`)).status, 200);
  assert.equal((await fetch(`${base}/rehearse/abc`)).status, 200);
  const html = readFileSync(path.join(web, "live.html"), "utf8");
  assert.match(html, /name="viewport"/);
  assert.match(html, /live\.css/);
  assert.doesNotMatch(html, /client\.js/, "never a client page");
  assert.match(readFileSync(path.join(web, "live.css"), "utf8"), /max-width: 899px/, "panes stack on a phone");
  assert.match(readFileSync(path.join(web, "case-start.js"), "utf8"), /Practice/);
  assert.match(readFileSync(path.join(web, "case.js"), "utf8"), /startHtml\(\)/, "Start meeting sits on the case page");
  assert.doesNotMatch(readFileSync(path.join(web, "live.js"), "utf8") + readFileSync(path.join(web, "live-view.js"), "utf8"), /—/, "no em dashes in the screen");
});

test("sign-in is needed, and the mode is checked", async () => {
  assert.equal((await fetch(`${base}/api/deal-cases/summit/${D1}/live/options`)).status, 401);
  assert.equal((await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "weird" })).status, 400);
});

// ---------- real ----------

let real: any;
test("real: Start meeting makes a board linked to the deal, and the case lists it as a meeting", async () => {
  const opt = await call(seller, `/api/deal-cases/summit/${D1}/live/options`);
  assert.equal(opt.status, 200);
  assert.equal(opt.json.real.ready, true);
  assert.equal(opt.json.running, null);
  const made = await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "real" });
  assert.equal(made.status, 201);
  real = made.json;
  assert.equal(real.meeting.mode, "real");
  assert.match(real.meeting.url, new RegExp(`/case/summit/${D1}/live\\?mode=real&m=`));
  const board = store.boardFor(sellerId, real.meeting.board_id);
  assert.equal(board.crm_workspace, "summit");
  assert.equal(board.crm_opportunity_id, D1);
  assert.equal(board.crm_company_id, co);
  assert.equal(board.rehearsal_case_id, null);
  const row = store.database.prepare("SELECT deal_case_id FROM boards WHERE id = ?").get(board.id) as { deal_case_id: string };
  assert.equal(row.deal_case_id, dc.id, "the board belongs to the deal's case");
  const view = await call(seller, `/api/deal-cases/summit/${D1}`);
  assert.ok(view.json.meetings.some((m: any) => m.board_id === board.id), "the meeting shows on the Case page");
  // One meeting at a time: starting again resumes it, the other mode is refused.
  assert.equal((await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "real" })).json.meeting.id, real.meeting.id);
  assert.equal((await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "sim" })).status, 409);
  assert.equal((await call(seller, `/api/deal-cases/summit/${D1}/live/options`)).json.running.id, real.meeting.id);
  assert.equal(real.can_send, false);
  assert.equal(real.tackle_next.length >= 3, true, "the saved case's tackle-next list comes with the meeting");
});

test("say next is seeded with the case: tackle-next items and what is known, in the cached system prefix", async () => {
  say(real.meeting.board_id, [{ speaker: "seller", text: "Thanks for the time. What matters most to you this year?" }, { speaker: "client-1", text: `Well. ${CEO_LINE}` }]);
  feed(suggestion());
  const out = await call(seller, `/api/live/${real.meeting.id}/coach`, "POST", {});
  assert.equal(out.status, 200);
  assert.equal(out.json.off, false);
  assert.equal(out.json.suggestion.say, "What would a good result look like for you this year?");
  const system = mock.calls[0].system[0].text as string;
  assert.match(system, /BUSINESS CASE/);
  assert.match(system, /TACKLE NEXT MEETING/);
  for (const t of bc.tackle_next) {
    assert.ok(system.includes(t.question), `tackle-next question is in the prefix: ${t.question}`);
    assert.ok(system.includes(t.text), `tackle-next text is in the prefix: ${t.text}`);
  }
  assert.ok(system.includes("Grow revenue by 9%") && system.includes("[hypothesis]"), "what the case holds comes with how sure it is");
  assert.deepEqual(mock.calls[0].system[0].cache_control, { type: "ephemeral" });
  assert.match(mock.calls[0].messages[0].content, /Well\. We must grow revenue/, "the live turns still go in the per-call message");
  assert.equal(mock.calls[0].model, loadConfig(env(tmp("m.sqlite"))).modelFast, "the coach stays on the cheap model");
  assert.equal(usage(sellerId).at(-1)!.kind, "coach");
  assert.equal(usage(sellerId).at(-1)!.workspace, "summit");
  // The server holds the 8 second gap in a real meeting.
  const again = await call(seller, `/api/live/${real.meeting.id}/coach`, "POST", {});
  assert.equal(again.json.throttled, true);
  assert.equal(mock.calls.length, 1);
});

test("the coach prefix is plain text from the case and the unit builder agrees", () => {
  const text = coachContext(bc);
  assert.match(text, /Corporate objective \[hypothesis\]: Grow revenue by 9%/);
  assert.match(text, /TACKLE NEXT MEETING/);
  const system = buildCoachSystem({ model: null, script: null, language: "en", meetingType: "x", caseContext: text });
  assert.match(system, /prefer the first TACKLE NEXT MEETING question/);
  assert.doesNotMatch(buildCoachSystem({ model: null, script: null, language: "en", meetingType: "x" }), /TACKLE NEXT/, "a coach without a case is unchanged");
  assert.equal(coachContext(null), "");
});

test("the case pane: an item turns confirmed on a verified client quote, and nothing is saved to the case", async () => {
  const before = versions();
  feed(finding("objective", "Grow revenue by nine percent and hold the margin at six", "grow revenue by nine percent this year"));
  const out = await call(seller, `/api/live/${real.meeting.id}/case`, "POST", {});
  assert.equal(out.status, 200);
  assert.equal(out.json.case.corporate_objective.status, "confirmed");
  assert.equal(out.json.marks[out.json.case.corporate_objective.id], "confirmed");
  assert.equal(out.json.case.corporate_objective.sources.at(-1).meeting_board_id, real.meeting.board_id);
  assert.equal(versions(), before, "the live view is in memory only");
  assert.equal(usage(sellerId).at(-1)!.kind, "case", "metered as a case read");
  assert.equal(usage(sellerId).at(-1)!.workspace, "summit");
  // Inside the window the server answers from its cache: no second model call.
  mock.calls.length = 0;
  assert.equal((await call(seller, `/api/live/${real.meeting.id}/case`, "POST", {})).json.case.corporate_objective.status, "confirmed");
  assert.equal(mock.calls.length, 0);
  // The view helper draws the mark and the open items.
  const html = caseTreeHtml(out.json.case, out.json.marks, out.json.level_titles);
  assert.match(html, /Confirmed in this meeting/);
  assert.match(html, /ERP Migration/);
  assert.match(tackleHtml(out.json.tackle_next), /<ol class="tk">/);
});

test("a quote that is not word for word from a client line never confirms", async () => {
  const b = store.createBoard(sellerId, { opportunity_name: "Invented", language: "en" });
  say(b.id, [{ speaker: "seller", text: "What matters to you?" }, { speaker: "client-1", text: "We are thinking about the cloud and a few other things" }]);
  const live = store.live.create({ owner_id: sellerId, workspace: "summit", opportunity_id: D1, deal_case_id: dc.id, mode: "real", board_id: b.id });
  feed(finding("objective", "Triple everything", "they promised to triple everything by Christmas"));
  const out = await call(seller, `/api/live/${live.id}/case`, "POST", {});
  assert.equal(out.json.case.corporate_objective.status, "hypothesis");
  assert.deepEqual(out.json.marks, {});
  store.live.finish(live.id, {});
});

test("end: the real meeting is summarised, kept as a Meeting of the case, and sent to Twenty on one click", async () => {
  assert.equal((await call(seller, `/api/live/${real.meeting.id}/send`, "POST", {})).status, 409, "not before the meeting ends");
  mock.calls.length = 0;
  const ended = await call(seller, `/api/live/${real.meeting.id}/end`, "POST", {});
  assert.equal(ended.status, 200);
  assert.equal(ended.json.meeting.status, "ended");
  const sum = ended.json.summary;
  assert.equal(sum.practice, false);
  assert.ok(sum.confirmed.some((c: any) => /revenue/i.test(c.text) && /grow revenue by nine percent/i.test(c.quote)), "what was confirmed, with the client's words");
  assert.ok(Array.isArray(sum.open) && sum.open.length >= 1, "what is still open");
  assert.match(summaryHtml(sum), /Confirmed \(1\)/);
  assert.equal(ended.json.can_send, true);
  // The tree listener (hear and place) and the workstream listener (workstreams) may try; the findings of the meeting were cached, so nothing else is called.
  assert.equal(mock.calls.filter((c) => !["hear", "place", "workstreams"].includes(c.tools?.[0]?.name)).length, 0, "the findings were cached: ending costs no model call");
  const sessions = store.bundle(sellerId, real.meeting.board_id).sessions;
  assert.ok(sessions.every((s) => s.status === "ended"));
  // Still a meeting of the case, linked to the deal, and the business case itself is unchanged until the next build.
  const view = await call(seller, `/api/deal-cases/summit/${D1}`);
  assert.ok(view.json.meetings.some((m: any) => m.board_id === real.meeting.board_id));
  assert.equal(store.boardFor(sellerId, real.meeting.board_id).crm_opportunity_id, D1);
  const notes = summit.data.notes.length;
  const sent = await call(seller, `/api/live/${real.meeting.id}/send`, "POST", {});
  assert.equal(sent.status, 200);
  assert.ok(sent.json.note_id);
  assert.equal(summit.data.notes.length, notes + 1, "one note in the deal's own workspace");
  assert.equal(harbor.data.notes.length, 0, "never the other workspace");
  assert.equal(store.crmNotes(real.meeting.board_id).length, 1);
  assert.equal((await call(seller, `/api/live/${real.meeting.id}`)).json.sent.length, 1);
  // The same click again updates the one note.
  assert.equal((await call(seller, `/api/live/${real.meeting.id}/send`, "POST", {})).status, 200);
  assert.equal(summit.data.notes.length, notes + 1);
  assert.equal((await call(seller, `/api/live/${real.meeting.id}/end`, "POST", {})).json.meeting.status, "ended", "ending twice is harmless");
});

// ---------- simulate ----------

let sim: any;
test("simulate without a prep case plays from the business case's people, and says plainly what is missing when there are none", async () => {
  const opt = (await call(seller, `/api/deal-cases/summit/${D1}/live/options`)).json;
  assert.equal(opt.running, null);
  assert.equal(opt.sim.ready, true);
  assert.equal(opt.sim.source, "business_case");
  assert.deepEqual(opt.sim.stakeholders.map((s: any) => s.name), ["Anna Berg"]);
  const m = modelFromBusinessCase(bc, "Northwind AI Strategy");
  assert.match(m.summary, /Corporate objective: Grow revenue by 9%/);
  assert.ok(m.verify_flags.some((f) => /Grow revenue by 9%/.test(f.text)), "a hypothesis is something the persona must not state as fact");
  assert.deepEqual(m.stakeholders[0].powers, ["decision_maker"]);
  // Nothing to play: a deal with no people and no prep case.
  const D2 = randomUUID();
  summit.data.opportunities.push({ id: D2, name: "Empty deal", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
  assert.equal((await call(seller, `/api/deal-cases/summit/${D2}/live/options`)).json.sim.ready, false);
  store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: D2, company_id: co, title: "Empty deal" });
  const none = (await call(seller, `/api/deal-cases/summit/${D2}/live/options`)).json.sim;
  assert.equal(none.ready, false);
  assert.match(none.missing, /no prep case with stakeholders|names no people/);
  const refused = await call(seller, `/api/deal-cases/summit/${D2}/live`, "POST", { mode: "sim", stakeholder_ids: ["s1"] });
  assert.equal(refused.status, 409);
  assert.match(refused.json.error, /Nothing to play yet/);
});

test("simulate: the prospect answers in the transcript, on a practice board that is out of the CRM, the deal and the case", async () => {
  const before = versions();
  const made = await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "sim", stakeholder_ids: ["s1"], difficulty: "friendly" });
  assert.equal(made.status, 201);
  sim = made.json;
  assert.equal(sim.meeting.mode, "sim");
  assert.deepEqual(sim.sim.stakeholders, ["Anna Berg"]);
  assert.match(sim.practice_note, /Practice/);
  const boardId = sim.meeting.board_id;
  const board = store.boardFor(sellerId, boardId);
  assert.ok(board.rehearsal_case_id, "a practice board");
  assert.equal(board.crm_opportunity_id, null);
  assert.equal(store.database.prepare("SELECT deal_case_id FROM boards WHERE id = ?").get(boardId)!.deal_case_id, null);
  // The hidden persona case belongs to no deal and is not in the prep list.
  const list = (await call(seller, "/api/cases")).json.cases as { title: string }[];
  assert.ok(!list.some((c) => c.title.startsWith("Practice persona")));
  assert.equal(store.cases.list(sellerId, { workspace: "summit", opportunity_id: D1 }).length, 0, "no prep case was added to the deal");
  // A turn.
  feed(reply("Anna Berg", "Revenue is the thing. We have to grow nine percent this year."));
  const turn = await call(seller, `/api/live/${sim.meeting.id}/turn`, "POST", { text: "What matters most to you this year?" });
  assert.equal(turn.status, 200);
  assert.equal(turn.json.turns.length, 2);
  assert.match(mock.calls[0].system[0].text as string, /Anna Berg/);
  assert.equal(usage(sellerId).at(-1)!.kind, "rehearsal");
  assert.equal(usage(sellerId).at(-1)!.workspace, "summit");
  const st = (await call(seller, `/api/live/${sim.meeting.id}`)).json;
  assert.deepEqual(st.transcript.map((t: any) => [t.side, t.speaker]), [["seller", "You"], ["client", "Anna Berg"]]);
  // The coach works in practice too, seeded from the same case.
  feed(suggestion("Tell me more about the nine percent."));
  const coach = await call(seller, `/api/live/${sim.meeting.id}/coach`, "POST", {});
  assert.equal(coach.json.suggestion.say, "Tell me more about the nine percent.");
  assert.match(mock.calls[0].system[0].text as string, /TACKLE NEXT MEETING/);
  // The case pane moves in practice as well, in memory only.
  feed(finding("objective", "Grow revenue nine percent", "grow nine percent this year"));
  const pane = await call(seller, `/api/live/${sim.meeting.id}/case`, "POST", {});
  assert.equal(pane.status, 200);
  assert.equal(pane.json.case.corporate_objective.status, "confirmed");
  assert.equal(versions(), before, "practice never changes the saved business case");
  // The real meeting's board is not the practice board, and the practice board is in no deal list.
  assert.ok(!store.dealBoards(sellerId, "summit", D1).some((b) => b.id === boardId), "not in deal coverage");
  const view = await call(seller, `/api/deal-cases/summit/${D1}`);
  assert.ok(!view.json.meetings.some((m: any) => m.board_id === boardId), "not a Meeting of the case");
  assert.ok(!store.dealCases.boardIds(dc.id).includes(boardId));
  // A real meeting takes audio, not typed turns; a practice one takes typed turns, not audio.
  assert.equal((await call(seller, `/api/live/${real.meeting.id}/turn`, "POST", { text: "hi" })).status, 409);
});

test("simulate: never sent to Twenty, by the live route or the board route; ending shows the scorecard", async () => {
  const notes = [summit.data.notes.length, harbor.data.notes.length];
  assert.equal((await call(seller, `/api/live/${sim.meeting.id}/send`, "POST", {})).status, 409);
  const direct = await call(seller, `/api/boards/${sim.meeting.board_id}/crm/send`, "POST", {});
  assert.equal(direct.status, 409);
  assert.match(direct.json.error, /practice only/);
  feed(use("scorecard", { questions_covered: [], objections: [], hard_line_slips: [], do_differently: ["Ask who signs.", "Ask about timing.", "Close on a next step."], summary: "A calm start." }));
  const ended = await call(seller, `/api/live/${sim.meeting.id}/end`, "POST", {});
  assert.equal(ended.status, 200);
  assert.equal(ended.json.meeting.status, "ended");
  assert.equal(ended.json.summary.practice, true);
  assert.equal(ended.json.can_send, false);
  assert.ok(ended.json.scorecard, "the existing scorecard");
  assert.equal(ended.json.scorecard.summary, "A calm start.");
  assert.deepEqual([summit.data.notes.length, harbor.data.notes.length], notes, "nothing reached any CRM");
  assert.equal((await call(seller, `/api/live/${sim.meeting.id}/send`, "POST", {})).status, 409);
  assert.match(summaryHtml(ended.json.summary), /Practice only/);
  assert.equal(store.crmNotes(sim.meeting.board_id).length, 0);
  assert.equal(versions(), 1, "the business case still has its one saved version");
  assert.ok(usage(sellerId).every((u) => ["coach", "rehearsal", "case"].includes(u.kind)), "spend stays on the existing kinds");
});

test("practice makes no goal call: a goal written for a practice meeting is stored but never judged, and no model is asked", async () => {
  const made = await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "sim", stakeholder_ids: ["s1"], difficulty: "friendly", goal: "Written yes to host the supplier day" });
  assert.equal(made.status, 201);
  assert.equal(made.json.meeting.goal, "Written yes to host the supplier day");
  mock.calls.length = 0;
  feed(use("scorecard", { questions_covered: [], objections: [], hard_line_slips: [], do_differently: ["Ask who signs.", "Ask about timing.", "Close on a next step."], summary: "A calm start." }));
  const ended = await call(seller, `/api/live/${made.json.meeting.id}/end`, "POST", {});
  assert.equal(ended.status, 200, JSON.stringify(ended.json));
  assert.equal(ended.json.summary.practice, true);
  assert.equal(ended.json.summary.goal, undefined, "no goal result for practice");
  assert.equal(mock.calls.some((c) => c.tools?.[0]?.name === "judge"), false, "the judge was never asked");
});

test("simulate from a prep case on the deal uses that case's stakeholders", async () => {
  const c = store.cases.create(sellerId, { workspace: "summit", company_id: co, opportunity_id: D1, title: "Prep for Northwind", company_name: "Northwind", language: "en" });
  store.cases.saveModel(c.id, { summary: "Northwind wants a calmer review.", stakeholders: [{ id: "p9", name: "Bo Prep", role: "Head of Quality", powers: ["decision_maker"], objections: ["We have a system"] }] }, "user");
  const opt = (await call(seller, `/api/deal-cases/summit/${D1}/live/options`)).json.sim;
  assert.equal(opt.source, "prep");
  assert.deepEqual(opt.stakeholders.map((s: any) => s.id), ["p9"]);
  assert.equal((await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "sim", stakeholder_ids: ["s1"] })).status, 400, "ids come from the prep case");
  const made = await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "sim", stakeholder_ids: ["p9"], difficulty: "tough" });
  assert.equal(made.status, 201);
  assert.deepEqual(made.json.sim.stakeholders, ["Bo Prep"]);
  assert.equal(store.live.get(sellerId, made.json.meeting.id).prep_case_id, c.id, "the prep case also feeds the coach");
  store.live.finish(made.json.meeting.id, {});
});

// ---------- the wall and ownership ----------

test("workspace wall: a deal is read only in its own workspace, and another seller sees nothing", async () => {
  const wrong = await call(seller, `/api/deal-cases/harbor/${D1}/live`, "POST", { mode: "real" });
  assert.equal(wrong.status, 404, "a Summit deal does not exist in Harbor");
  assert.equal(store.dealCases.byDeal("harbor", D1), null);
  assert.equal((await call(seller, `/api/deal-cases/nowhere/${D1}/live/options`)).status, 400);
  assert.equal((await call(seller, `/api/deal-cases/summit/not-an-id/live/options`)).status, 400);
  assert.ok(usage(sellerId).every((u) => u.workspace === "summit"), "every spend row is on the deal's workspace");
  for (const p of ["", "/case", "/coach", "/end", "/send"]) {
    const r = await call(other, `/api/live/${real.meeting.id}${p}`, p ? "POST" : "GET", p ? {} : undefined);
    assert.equal(r.status, 404, `another seller gets 404 on ${p || "state"}`);
  }
  assert.equal((await call(other, `/api/deal-cases/summit/${D1}/live/options`)).json.running, null);
  assert.equal((await call(other, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "real" })).status, 409, "the deal's case belongs to another seller");
});

test("deleting the account removes the meetings with everything else", () => {
  assert.ok(store.countForUser(sellerId).live_meetings >= 3);
  store.deleteUserData(sellerId);
  assert.equal(store.countForUser(sellerId).live_meetings, 0);
});
