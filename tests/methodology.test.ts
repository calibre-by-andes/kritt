import assert from "node:assert/strict";
import { test } from "node:test";
import { STATION } from "../src/i18n-station.ts";
import { LANG_CODES } from "../src/i18n.ts";
import { FOUR_FACTOR } from "../src/methodology/four-factor.ts";
import { loadMethodologyFile, resolveMethodology } from "../src/methodology/registry.ts";
import { validateMethodology } from "../src/methodology/validate.ts";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

test("the default is the four-factor check: 6 topics, 18 checks, 4 scored factors", () => {
  assert.equal(resolveMethodology({}).id, "four-factor");
  assert.deepEqual(FOUR_FACTOR.topics.map((t) => t.id), ["objective", "problems", "visionmatch", "value", "power", "plan"]);
  assert.equal(FOUR_FACTOR.topics.reduce((n, t) => n + t.checks.length, 0), 18);
  assert.deepEqual(FOUR_FACTOR.factors.map((f) => f.key).sort(), ["plan", "power", "value", "visionmatch"]);
  const byRank = [...FOUR_FACTOR.factors].sort((a, b) => a.tieRank - b.tieRank).map((f) => f.key);
  assert.deepEqual(byRank, ["power", "plan", "value", "visionmatch"]);
});

test("the default carries every question in every language, taken from the station strings", () => {
  for (const l of LANG_CODES) {
    assert.equal(FOUR_FACTOR.topics[0].checks[0].label[l], STATION[l].checks[0]);
    assert.equal(FOUR_FACTOR.topics[5].opener[l], STATION[l].openers[5]);
  }
  assert.equal(FOUR_FACTOR.topics[2].checks[2].label.en, STATION.en.checks[8]);
});

test("the default passes its own validator", () => {
  assert.deepEqual(validateMethodology(clone(FOUR_FACTOR)).id, "four-factor");
});

test("the example alternative loads from its file and by id", () => {
  const m = resolveMethodology({ KRITT_METHODOLOGY: "three-questions" });
  assert.equal(m.id, "three-questions");
  assert.equal(m.topics.length, 3);
  assert.deepEqual(m.factors.map((f) => f.key), ["need", "owner", "next"]);
  assert.equal(loadMethodologyFile("config/methodologies/three-questions.example.json").license, "CC0-1.0");
});

test("KRITT_METHODOLOGY_FILE wins over KRITT_METHODOLOGY, and an unknown id stops start-up", () => {
  assert.equal(resolveMethodology({ KRITT_METHODOLOGY: "four-factor", KRITT_METHODOLOGY_FILE: "config/methodologies/three-questions.example.json" }).id, "three-questions");
  assert.throws(() => resolveMethodology({ KRITT_METHODOLOGY: "nope" }), /Unknown methodology "nope"/);
  assert.throws(() => resolveMethodology({ KRITT_METHODOLOGY_FILE: "config/methodologies/missing.json" }), /cannot be read as JSON/);
});

test("the validator names the first problem", () => {
  const base = clone(FOUR_FACTOR);
  const bad = (edit: (m: Record<string, any>) => void) => {
    const m = clone(base) as Record<string, any>;
    edit(m);
    return () => validateMethodology(m);
  };
  assert.throws(bad((m) => (m.schema = 2)), /schema: must be 1/);
  assert.throws(bad((m) => (m.id = "Bad Id")), /id: must be/);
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
