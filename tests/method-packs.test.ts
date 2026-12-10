// Method packs: intents, re-projection of the same evidence under two packs, stage gates, scoring, the migration, the routes and the
// shipped packs (which carry no licensed method).
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { boardShape } from "../src/crm-shape.ts";
import { migrateIntents } from "../src/method-store.ts";
import { ANDESSELLING } from "../src/methodology/andesselling.ts";
import { CORE_INTENTS, INTENTS, INTENTS_VERSION, intentsFor } from "../src/methodology/intents.ts";
import { businessCaseEvidence, intentSummary, itemEvidence, projectPack, scoreFactor, stationEvidence, type Evidence } from "../src/methodology/project.ts";
import { createPackRegistry, loadPackFile } from "../src/methodology/registry.ts";
import type { ScoringRule } from "../src/methodology/types.ts";
import { emptyStation, stationView } from "../src/station.ts";
import { stateAt, type DemoTimeline } from "../web/demo-core.js";
import { setup } from "./bot-fixture.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reg = createPackRegistry({});
const THREE = reg.get("three-questions")!;
const timeline = JSON.parse(readFileSync(path.join(ROOT, "demos", "en-discovery-calderwell", "timeline.json"), "utf8")) as DemoTimeline;

// ---------- the registry and the default tags ----------

test("intents@1 has the ten intents, and the default tags follow the card", () => {
  assert.equal(INTENTS_VERSION, "intents@1");
  assert.deepEqual([...INTENTS].sort(), ["champion", "decision_power", "decision_process", "differentiation", "impact", "plan", "problem", "risk", "situation", "solution_fit"]);
  assert.deepEqual(intentsFor("objective"), ["situation"]);
  assert.deepEqual(intentsFor("objections"), ["risk"]);
  assert.deepEqual(intentsFor("internal_notes"), []);
  assert.deepEqual(intentsFor("problems", "Wrong picks cost about 40 000 a month"), ["problem", "impact"]);
  assert.deepEqual(intentsFor("problems", "The queue is long"), ["problem"]);
  assert.deepEqual(intentsFor("power", "The COO signs, and the board approves the budget in March"), ["decision_power", "decision_process"]);
  assert.deepEqual(intentsFor("power", "Adeel is our champion"), ["decision_power", "champion"]);
  assert.deepEqual(intentsFor("unknown_card"), []);
});

// ---------- scoring ----------

test("scoring rules roll check states up to 0 to 3", () => {
  const st = (...s: ("have" | "ask" | "missing")[]) => s.map((state, i) => ({ id: `c${i}`, state }));
  assert.deepEqual([st("have", "have", "have"), st("have", "ask", "have"), st("have", "missing", "missing"), st("missing", "missing", "missing")].map((c) => scoreFactor({ rule: "all" }, c)), [3, 2, 1, 0]);
  assert.deepEqual([st("have", "missing"), st("ask", "missing"), st("missing", "missing")].map((c) => scoreFactor({ rule: "any" }, c)), [3, 2, 0]);
  assert.deepEqual([st("have", "have", "missing"), st("have", "ask", "missing"), st("ask", "missing", "missing"), st("missing", "missing", "missing")].map((c) => scoreFactor({ rule: "count", n: 2 }, c)), [3, 2, 1, 0]);
  const weighted: ScoringRule = { rule: "weighted", weights: { c0: 2, c1: 1, c2: 1 }, thresholds: [1, 2, 3] };
  assert.deepEqual([st("have", "have", "have"), st("have", "missing", "missing"), st("ask", "missing", "missing"), st("missing", "missing", "missing")].map((c) => scoreFactor(weighted, c)), [3, 2, 1, 0]);
});

// ---------- the same evidence under two packs ----------

test("the same evidence reads differently under two packs: other factors, other checks, other questions", () => {
  const bc = stateAt(timeline, timeline.duration_ms).case.bc;
  const evidence = businessCaseEvidence(bc);
  assert.ok(evidence.length > 10, "the Calderwell case holds evidence under several intents");

  const a = projectPack(ANDESSELLING, evidence, "en");
  const t = projectPack(THREE, evidence, "en");
  assert.deepEqual(a.factors.map((f) => f.key), ["fit", "value", "power", "plan"]);
  assert.deepEqual(t.factors.map((f) => f.key), ["need", "owner", "next"]);
  assert.notDeepEqual(a.factors.map((f) => f.score), t.factors.map((f) => f.score));
  assert.ok(a.topics.flatMap((x) => x.checks).length === 18 && t.topics.flatMap((x) => x.checks).length === 4);
  const aQ = new Set(a.topics.flatMap((x) => x.checks.map((c) => c.question)));
  assert.ok(t.topics.flatMap((x) => x.checks.map((c) => c.question)).every((q) => !aQ.has(q)), "no question is shared");
  assert.notDeepEqual(a.say_next.map((s) => s.question), t.say_next.map((s) => s.question));
  assert.ok(a.weakest && t.weakest && a.weakest.factor !== t.weakest.factor);
  // The evidence itself is the same: nothing was lost or entered again.
  assert.deepEqual(intentSummary(evidence), intentSummary(businessCaseEvidence(bc)));
  // Evidence that one pack leaves out is still there: a pack with no check for it simply does not show it.
  assert.ok(intentSummary(evidence).find((i) => i.intent === "impact")!.count > 0);
});

test("switching back returns the first projection exactly", () => {
  const evidence = businessCaseEvidence(stateAt(timeline, timeline.duration_ms).case.bc);
  const first = projectPack(ANDESSELLING, evidence, "en");
  projectPack(THREE, evidence, "en");
  assert.deepEqual(projectPack(ANDESSELLING, evidence, "en"), first);
});

test("a language the pack carries is used, and one it lacks falls back to English", () => {
  const e: Evidence[] = [];
  assert.equal(projectPack(THREE, e, "nb").topics[0].checks[0].question, "Hva er problemet dere vil løse?");
  assert.equal(projectPack(THREE, e, "de").topics[0].checks[0].question, "What is the problem you want solved?");
});

// ---------- evidence strength, stage gates, say next ----------

const ev = (intent: Evidence["intent"], label: Evidence["label"], ref = `item:${intent}${label}`): Evidence => ({ intent, label, ref, text: `${intent} ${label}` });

test("a check needs a satisfying label: a weaker one only asks", () => {
  const weak = projectPack(THREE, [ev("decision_power", "MENTIONED")]);
  assert.equal(weak.topics.find((t) => t.id === "owner")!.checks[0].state, "ask");
  const strong = projectPack(THREE, [ev("decision_power", "CONFIRMED")]);
  assert.equal(strong.topics.find((t) => t.id === "owner")!.checks[0].state, "have");
  assert.equal(strong.topics.find((t) => t.id === "owner")!.checks[0].note, "decision_power CONFIRMED");
});

test("a stage opens only when every required check is have, and names what blocks it", () => {
  const some = projectPack(THREE, [ev("problem", "CONFIRMED"), ev("decision_power", "CONFIRMED")]);
  assert.deepEqual(some.stages, [{ id: "ready", label: "Ready to move", open: false, blocked_by: ["next.step"] }]);
  const all = projectPack(THREE, [ev("problem", "CONFIRMED"), ev("decision_power", "CONFIRMED"), ev("plan", "EVIDENCED")]);
  assert.equal(all.stages[0].open, true);
  assert.deepEqual(all.stages[0].blocked_by, []);
});

test("say next follows the pack's order and skips what is have", () => {
  const none = projectPack(THREE, []);
  assert.deepEqual(none.say_next.map((s) => s.ref), ["owner.decider", "next.step", "need.cost"]);
  const dealt = projectPack(THREE, [ev("decision_power", "CONFIRMED")]);
  assert.deepEqual(dealt.say_next.map((s) => s.ref), ["next.step", "need.cost", "need.pain"]);
  assert.equal(dealt.weakest!.factor, "next", "ties go to the lowest rank, so the factor of rank 2 is weakest once the owner is known");
});

// ---------- the other evidence sources ----------

test("station checks are evidence under the intents of the check that wrote them", () => {
  const state = emptyStation("b", "en");
  state.checks["power.decider"] = { status: "have", note: "The COO signs", seg_id: null, at_ms: null };
  state.checks["plan.next_step"] = { status: "ask", note: "", seg_id: null, at_ms: null };
  const e = stationEvidence(state.checks, ANDESSELLING);
  assert.deepEqual(e.map((x) => [x.intent, x.label]), [["decision_power", "CONFIRMED"], ["plan", "MENTIONED"]]);
  const three = stationView(state, null, {}, THREE);
  assert.equal(three.method.id, "three-questions");
  assert.deepEqual(three.topics.map((t) => t.id), ["need", "owner", "next"]);
  assert.equal(three.topics[1].checks[0].status, "have");
  assert.equal(three.topics[2].checks[0].status, "ask");
  assert.deepEqual(three.factors.map((f) => f.key), ["need", "owner", "next"]);
  const andes = stationView(state);
  assert.equal(andes.method.id, "andesselling");
  assert.equal(andes.topics.length, 6);
  assert.deepEqual(andes.factors.map((f) => f.key), ["fit", "value", "power", "plan"]);
});

// ---------- the migration ----------

test("the intent migration adds the column and tags every old item once", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE items (id TEXT PRIMARY KEY, field TEXT NOT NULL, text TEXT NOT NULL)");
  db.prepare("INSERT INTO items VALUES ('a', 'objective', 'Same-day discharge'), ('b', 'problems', 'Delays cost 12 000 a week'), ('c', 'internal_notes', 'private')").run();
  assert.equal(migrateIntents(db), 3);
  const rows = db.prepare("SELECT id, intents_json FROM items ORDER BY id").all() as { id: string; intents_json: string }[];
  assert.deepEqual(rows.map((r) => JSON.parse(r.intents_json)), [["situation"], ["problem", "impact"], []]);
  assert.equal(migrateIntents(db), 0, "a second run changes nothing");
});

// ---------- what ships ----------

test("shipped packs are andesselling and three-questions, and name no licensed method", () => {
  assert.deepEqual(reg.list().filter((e) => e.source !== "file").map((e) => e.pack.id), ["andesselling", "three-questions"]);
  const dir = path.join(ROOT, "config", "methodologies");
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.deepEqual(files, ["three-questions.json"]);
  const banned = /\b(spin|challenger|meddic+|meddpicc?|sandler|command of the message|miller\s*heiman|solution selling|value\s*selling|vision\s*match|bant|gap selling|neat selling|conceptual selling)\b/i;
  const texts = [JSON.stringify(ANDESSELLING), readFileSync(path.join(dir, "three-questions.json"), "utf8"), readFileSync(path.join(ROOT, "src", "methodology", "andesselling.ts"), "utf8"), readFileSync(path.join(ROOT, "src", "i18n-station.ts"), "utf8")];
  for (const t of texts) assert.doesNotMatch(t, banned);
  for (const e of reg.list()) assert.deepEqual(e.warnings, [], `${e.pack.id} has no coverage warning`);
  for (const e of reg.list()) for (const i of CORE_INTENTS) assert.ok(e.pack.topics.some((t) => t.checks.some((c) => c.intents.includes(i))), `${e.pack.id} reads ${i}`);
});

test("a licensee's own pack loads next to the shipped ones, and becomes the default only when asked", () => {
  assert.equal(loadPackFile(path.join(ROOT, "config", "methodologies", "three-questions.json")).pack.id, "three-questions");
  const dir = mkdtempSync(path.join(tmpdir(), "kritt-packs-"));
  const mine = { ...JSON.parse(JSON.stringify(THREE)), id: "my-method", name: "My method", owner: "A licensee", licence: "Internal use under licence from the method's owner" };
  writeFileSync(path.join(dir, "my-method.json"), JSON.stringify(mine));
  const listed = createPackRegistry({ KRITT_PACKS_DIR: dir });
  assert.deepEqual(listed.list().map((e) => e.pack.id), ["andesselling", "three-questions", "my-method"]);
  assert.equal(listed.serverDefault.id, "andesselling");
  assert.equal(createPackRegistry({ KRITT_PACKS_DIR: dir, KRITT_METHODOLOGY: "my-method" }).serverDefault.id, "my-method");
  assert.equal(createPackRegistry({ KRITT_METHODOLOGY_FILE: path.join(dir, "my-method.json") }).serverDefault.id, "my-method");
  writeFileSync(path.join(dir, "broken.json"), JSON.stringify({ ...mine, id: "broken", topics: [{ ...mine.topics[0], checks: [{ ...mine.topics[0].checks[0], intents: ["pain"] }] }] }));
  assert.throws(() => createPackRegistry({ KRITT_PACKS_DIR: dir }), /not an intent of intents@1/);
});

// ---------- over HTTP ----------

const t = await setup();
const { call, store } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const seller = await t.signUp("seller@example.com");
const sellerId = store.userByEmail("seller@example.com")!.id;
const dealA = t.addDeal("harbor", "Calderwell");
const dealB = t.addDeal("harbor", "Second deal");

test("anyone signed in lists the packs; the list carries the intents and no secret", async () => {
  const r = await call(seller, "/api/methodologies");
  assert.equal(r.status, 200);
  assert.equal(r.json.intents_version, "intents@1");
  assert.equal(r.json.intents.length, 10);
  assert.deepEqual(r.json.packs.map((p: any) => p.id), ["andesselling", "three-questions"]);
  assert.equal(r.json.server_default, "andesselling");
  assert.equal((await call("", "/api/methodologies")).status, 401);
});

test("only the owner sets a pack, for a workspace or a deal; a bot token and a seller are refused", async () => {
  const bot = await t.makeBot(seller, "Seller bot");
  for (const [who, label] of [[seller, "seller"], [bot.token, "bot"]] as const) {
    assert.ok([401, 403].includes((await call(who, "/api/crm/harbor/methodology", "PUT", { pack: "three-questions" })).status), label);
    assert.ok([401, 403].includes((await call(who, `/api/crm/harbor/deals/${dealA}/methodology`, "PUT", { pack: "three-questions" })).status), label);
  }
  assert.equal((await call(owner, "/api/crm/harbor/methodology", "PUT", { pack: "nope" })).status, 400);
  assert.equal((await call(owner, "/api/crm/nowhere/methodology", "PUT", { pack: "three-questions" })).status, 400);
  assert.equal((await call(owner, "/api/crm/harbor/deals/not-an-id/methodology", "PUT", { pack: "three-questions" })).status, 400);
});

test("a deal overrides its workspace; a changed workspace default pins existing deals; every change is logged", async () => {
  // A deal that exists before the default changes: it has a case, so it is "existing".
  store.dealCases.ensure(sellerId, { workspace: "harbor", opportunity_id: dealA, company_id: null, title: "Calderwell" });
  const before = (await call(seller, "/api/crm/harbor/methodology")).json;
  assert.equal(before.pack.id, "andesselling");
  assert.equal(before.source, "server");

  const changed = await call(owner, "/api/crm/harbor/methodology", "PUT", { pack: "three-questions" });
  assert.equal(changed.status, 200);
  assert.equal(changed.json.pack.id, "three-questions");
  assert.ok(changed.json.pinned_deals >= 1, "the existing deal was pinned");
  assert.equal((await call(seller, `/api/crm/harbor/deals/${dealA}/methodology`)).json.pack.id, "andesselling", "existing deals keep their pack");
  assert.equal((await call(seller, `/api/crm/harbor/deals/${dealB}/methodology`)).json.pack.id, "three-questions", "a deal with no case follows the new default");

  const set = await call(owner, `/api/crm/harbor/deals/${dealB}/methodology`, "PUT", { pack: "andesselling" });
  assert.equal(set.json.pack.id, "andesselling");
  assert.equal(set.json.source, "deal");
  const cleared = await call(owner, `/api/crm/harbor/deals/${dealB}/methodology`, "PUT", { pack: null });
  assert.equal(cleared.json.pack.id, "three-questions");
  assert.equal(cleared.json.source, "workspace");

  const log = (await call(seller, `/api/crm/harbor/deals/${dealB}/methodology`)).json.history as { from_pack: string; to_pack: string; reason: string }[];
  assert.deepEqual(log.map((l) => [l.from_pack, l.to_pack]), [["andesselling", "three-questions"], ["three-questions", "andesselling"]]);
  const wlog = (await call(seller, "/api/crm/harbor/methodology")).json.history as { scope: string }[];
  assert.ok(wlog.some((l) => l.scope === "workspace"));
});

test("get_board's shape reads the board under its pack, with the raw intents", async () => {
  const board = (await call(seller, "/api/boards", "POST", { opportunity_name: "Pack board", language: "en" })).json;
  for (const [field, text] of [["objective", "Same-day discharge for every patient"], ["problems", "Late discharge costs 12 000 a month"], ["power", "The COO signs the budget"], ["next_advance", "Send the proposal by Friday"]] as const) {
    assert.equal((await call(seller, "/api/items", "POST", { board_id: board.id, field, text })).status < 300, true);
  }
  const bundle = store.bundle(sellerId, board.id);
  const a = boardShape(bundle, ANDESSELLING);
  const th = boardShape(bundle, THREE);
  assert.equal(a.method.id, "andesselling");
  assert.deepEqual(Object.keys(a.factors), ["fit", "value", "power", "plan"]);
  assert.deepEqual(Object.keys(th.factors), ["need", "owner", "next"]);
  assert.deepEqual(a.intents.map((i) => i.intent), INTENTS);
  assert.deepEqual(a.intents, th.intents, "the raw intents do not depend on the pack");
  const problems = a.cards.find((c) => c.card === "problems")!;
  assert.deepEqual(problems.items[0].intents, ["problem", "impact"]);
  assert.ok(a.intents.find((i) => i.intent === "impact")!.count >= 1);
  assert.ok(th.say_next.length > 0 && a.say_next.length > 0);
  // The board takes its deal's pack once it is linked to the deal.
  store.database.prepare("UPDATE boards SET crm_workspace = ?, crm_opportunity_id = ? WHERE id = ?").run("harbor", dealA, board.id);
  assert.equal(store.methods.forBoard(board.id).pack.id, "andesselling", "the deal was pinned before the default changed");
  store.database.prepare("UPDATE boards SET crm_opportunity_id = ? WHERE id = ?").run(dealB, board.id);
  assert.equal(store.methods.forBoard(board.id).pack.id, "three-questions", "this deal follows the workspace");
});

test("a stored item carries its intents, and an old row without them reads as its card's default", () => {
  const rows = store.database.prepare("SELECT field, intents_json FROM items WHERE intents_json IS NOT NULL").all() as { field: string; intents_json: string }[];
  assert.ok(rows.length >= 4);
  for (const r of rows) assert.ok(Array.isArray(JSON.parse(r.intents_json)), r.field);
  const items = itemEvidence([{ id: "x", field: "plan", text: "Ship it", label: "CONFIRMED", status: "active" }, { id: "y", field: "plan", text: "Old", label: "CONFIRMED", status: "retracted" }]);
  assert.deepEqual(items.map((e) => [e.intent, e.ref]), [["plan", "item:x"]]);
});

test("the live station page and the deal case page read under the pack of the deal", async () => {
  const board = (await call(seller, "/api/boards", "POST", { opportunity_name: "Station board", language: "en" })).json;
  store.database.prepare("UPDATE boards SET crm_workspace = ?, crm_opportunity_id = ? WHERE id = ?").run("harbor", dealB, board.id);
  const station = (await call(seller, `/api/boards/${board.id}/station`)).json;
  assert.equal(station.method.id, "three-questions");
  assert.deepEqual(station.topics.map((x: any) => x.id), ["need", "owner", "next"]);
  assert.deepEqual(station.factors.map((f: any) => f.key), ["need", "owner", "next"]);
  store.database.prepare("UPDATE boards SET crm_opportunity_id = ? WHERE id = ?").run(dealA, board.id);
  const again = (await call(seller, `/api/boards/${board.id}/station`)).json;
  assert.equal(again.method.id, "andesselling");
  assert.equal(again.topics.length, 6);

  const page = (await call(owner, `/api/deal-cases/harbor/${dealA}`)).json;
  assert.equal(page.method.pack.id, "andesselling");
  assert.deepEqual(page.method.factors.map((f: any) => f.key), ["fit", "value", "power", "plan"]);
  const other = (await call(owner, `/api/deal-cases/harbor/${dealB}`)).json;
  assert.equal(other.method.pack.id, "three-questions");
  assert.deepEqual(other.method.stages.map((s: any) => s.id), ["ready"]);
});
