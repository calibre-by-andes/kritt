import assert from "node:assert/strict";
import { test } from "node:test";
import { STATION } from "../src/i18n-station.ts";
import { LANG_CODES } from "../src/i18n.ts";
import { ANDESSELLING } from "../src/methodology/andesselling.ts";
import { createPackRegistry, loadMethodologyFile, resolveMethodology } from "../src/methodology/registry.ts";
import { validateMethodology, validatePack } from "../src/methodology/validate.ts";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const EXAMPLE = "config/methodologies/three-questions.json";

test("the default is AndesSelling: 6 topics, 18 checks, 4 scored factors", () => {
  assert.equal(resolveMethodology({}).id, "andesselling");
  assert.deepEqual(ANDESSELLING.topics.map((t) => t.id), ["objective", "problems", "fit", "value", "power", "plan"]);
  assert.equal(ANDESSELLING.topics.reduce((n, t) => n + t.checks.length, 0), 18);
  assert.deepEqual(ANDESSELLING.factors.map((f) => f.key).sort(), ["fit", "plan", "power", "value"]);
  const byRank = [...ANDESSELLING.factors].sort((a, b) => a.tieRank - b.tieRank).map((f) => f.key);
  assert.deepEqual(byRank, ["power", "plan", "value", "fit"]);
});

test("the default takes its labels and openers from the station strings, and carries a question per declared language", () => {
  for (const l of LANG_CODES) {
    assert.equal(ANDESSELLING.topics[0].checks[0].label[l], STATION[l].checks[0]);
    assert.equal(ANDESSELLING.topics[5].opener[l], STATION[l].openers[5]);
  }
  assert.equal(ANDESSELLING.topics[2].checks[2].label.en, STATION.en.checks[8]);
  for (const t of ANDESSELLING.topics) for (const c of t.checks) for (const l of ANDESSELLING.languages) assert.ok(c.question[l], `${t.id}.${c.id} ${l}`);
});

test("the default passes its own validator with no warning", () => {
  const { pack, warnings } = validatePack(clone(ANDESSELLING));
  assert.equal(pack.id, "andesselling");
  assert.deepEqual(warnings, []);
});

test("the example alternative loads from its file and by id", () => {
  const m = resolveMethodology({ KRITT_METHODOLOGY: "three-questions" });
  assert.equal(m.id, "three-questions");
  assert.equal(m.topics.length, 3);
  assert.deepEqual(m.factors.map((f) => f.key), ["need", "owner", "next"]);
  assert.equal(loadMethodologyFile(EXAMPLE).licence, "CC0-1.0");
});

test("KRITT_METHODOLOGY_FILE wins over KRITT_METHODOLOGY, and an unknown id stops start-up", () => {
  assert.equal(resolveMethodology({ KRITT_METHODOLOGY: "andesselling", KRITT_METHODOLOGY_FILE: EXAMPLE }).id, "three-questions");
  assert.throws(() => resolveMethodology({ KRITT_METHODOLOGY: "nope" }), /Unknown method pack "nope"/);
  assert.throws(() => resolveMethodology({ KRITT_METHODOLOGY_FILE: "config/methodologies/missing.json" }), /cannot be read as JSON/);
  assert.deepEqual(createPackRegistry({}).list().map((e) => e.pack.id), ["andesselling", "three-questions"]);
});

test("the validator names the first problem", () => {
  const bad = (edit: (m: Record<string, any>) => void) => {
    const m = clone(ANDESSELLING) as Record<string, any>;
    edit(m);
    return () => validateMethodology(m);
  };
  assert.throws(bad((m) => (m.schema = 1)), /schema: must be 2/);
  assert.throws(bad((m) => (m.id = "Bad Id")), /id: must be/);
  assert.throws(bad((m) => (m.intents = "intents@2")), /must be "intents@1"/);
  assert.throws(bad((m) => (m.topics = [])), /topics: must be a list of 1 to 8/);
  assert.throws(bad((m) => (m.topics[1].id = "objective")), /used twice/);
  assert.throws(bad((m) => (m.topics[0].id = "other")), /not "other"/);
  assert.throws(bad((m) => (m.topics[0].checks[1].id = m.topics[0].checks[0].id)), /used twice in this topic/);
  assert.throws(bad((m) => (m.topics[0].title = { nb: "x" })), /title\.en/);
  assert.throws(bad((m) => (m.topics[0].title.xx = "x")), /not a language Kritt supports/);
  assert.throws(bad((m) => (m.factors[0].topic = "ghost")), /must name a topic/);
  assert.throws(bad((m) => (m.factors[1].tieRank = m.factors[0].tieRank)), /tieRank/);
  assert.throws(bad((m) => (m.topics[0].opener.en = "x".repeat(300))), /at most 200/);
  assert.throws(bad((m) => (m.name = "line\nbreak")), /control characters/);
  assert.throws(() => validateMethodology("text"), /must be an object/);
});

test("an unknown intent, a missing translation and a bad scoring rule are errors", () => {
  const bad = (edit: (m: Record<string, any>) => void) => {
    const m = clone(ANDESSELLING) as Record<string, any>;
    edit(m);
    return () => validatePack(m);
  };
  assert.throws(bad((m) => (m.topics[0].checks[0].intents = ["pain"])), /"pain" is not an intent of intents@1/);
  assert.throws(bad((m) => (m.topics[0].checks[0].intents = [])), /intents: must be a list/);
  assert.throws(bad((m) => (m.topics[0].checks[0].evidence = ["SEEN"])), /must be one of GUESS/);
  assert.throws(bad((m) => delete m.topics[2].checks[1].question.de), /question\.de: is missing/);
  assert.throws(bad((m) => delete m.factors[0].label.nl), /label\.nl: is missing/);
  assert.throws(bad((m) => (m.factors[0].scoring = { rule: "median" })), /must be "all", "any", "count" or "weighted"/);
  assert.throws(bad((m) => (m.factors[0].scoring = { rule: "count", n: 9 })), /scoring\.n/);
  assert.throws(bad((m) => (m.factors[0].scoring = { rule: "weighted", weights: { ghost: 1 }, thresholds: [1, 2, 3] })), /not a check of the topic/);
  assert.throws(bad((m) => (m.factors[0].scoring = { rule: "weighted", weights: {}, thresholds: [3, 2, 1] })), /three rising numbers/);
  assert.throws(bad((m) => (m.stages[0].requires = ["plan.ghost"])), /is not a check of this pack/);
  assert.throws(bad((m) => (m.say_next = ["power.decider", "power.decider"])), /names a check twice/);
});

test("the validator warns when a core intent is left uncovered, and does not stop the pack", () => {
  const m = clone(ANDESSELLING) as Record<string, any>;
  for (const t of m.topics) for (const c of t.checks) c.intents = c.intents.filter((i: string) => i !== "plan");
  for (const t of m.topics) for (const c of t.checks) if (!c.intents.length) c.intents = ["situation"];
  const { warnings } = validatePack(m);
  assert.deepEqual(warnings.map((w) => [w.code, w.intent]), [["uncovered_intent", "plan"]]);
  m.factors = [];
  assert.ok(validatePack(m).warnings.some((w) => w.code === "no_factors"));
});
