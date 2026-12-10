// The name resolver: pure, so these tests need no server. Fictional names only.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { dedupeCandidates, normalise, resolvePerson, tokenSimilarity, type PersonCandidate } from "../src/person-resolver.ts";

const p = (name: string, org: string | null, source = "twenty", twenty_id: string | null = null, role: string | null = null): PersonCandidate => ({ name, org, role, twenty_id, source });
const POOL: PersonCandidate[] = [
  p("Sigbjørn Vollan", "Fjordvik Kraft", "twenty", "11111111-1111-4111-8111-111111111111", "Head of operations"),
  p("Sigrid Havnes", "Brekka Havn"),
  p("Sigurd Brekka", "Nordlys Bygg"),
  p("Eline Moen", "Brekka Havn"),
  p("Anders Moen", "Fjordvik Kraft", "twenty", "22222222-2222-4222-8222-222222222222"),
  p("Anders Moen", "Nordlys Bygg", "twenty", "33333333-3333-4333-8333-333333333333"),
  p("Åse Nygård", "Fjordvik Kraft"),
  p("Christian Aasen", "Brekka Havn"),
  p("Ola Berg", "Nordlys Bygg"),
  p("Ole Berg", "Brekka Havn"),
  p("Ingrid Fjeldstad", "Fjordvik Kraft"),
];

test("normalise: case, diacritics and punctuation do not matter", () => {
  assert.equal(normalise("Sigbjørn"), "sigbjorn");
  assert.equal(normalise("  ÅSE   Nygård "), "ase nygard");
  assert.equal(normalise("Vollan, Sigbjørn-Erik"), "vollan sigbjorn erik");
  assert.equal(normalise("Æsir Straße"), "aesir strasse");
});

test("diacritics: 'Sigbjorn' finds 'Sigbjørn' with full confidence, and it is not ambiguous", () => {
  const r = resolvePerson("Sigbjorn", POOL);
  assert.equal(r.ranked[0].candidate.name, "Sigbjørn Vollan");
  assert.equal(r.ranked[0].score, 1);
  assert.equal(r.ambiguous, false);
  assert.equal(r.confidence, 1);
  assert.deepEqual(r.ranked.map((x) => x.candidate.name), ["Sigbjørn Vollan"], "Sigrid and Sigurd are different first names");
  assert.equal(resolvePerson("SIGBJØRN VOLLAN", POOL).ranked[0].score, 1);
  assert.equal(resolvePerson("ase nygard", POOL).ranked[0].candidate.name, "Åse Nygård");
});

test("misspelled and misheard names still resolve to the right person", () => {
  for (const typed of ["Sigbjron Vollan", "Sigbjoern Volan", "Sigbjorn Wollan", "Vollan Sigbjorn", "sigbjorn vollan", "S Vollan"]) {
    const r = resolvePerson(typed, POOL);
    assert.equal(r.ranked[0]?.candidate.name, "Sigbjørn Vollan", typed);
    assert.equal(r.ambiguous, false, `${typed} is clear`);
  }
  assert.equal(resolvePerson("Kristian Asen", POOL).ranked[0].candidate.name, "Christian Aasen", "said alike, spelled differently");
});

test("first-name-only: one person is a match, two people with that name are ambiguous and both come back with their organisation", () => {
  const eline = resolvePerson("Eline", POOL);
  assert.deepEqual([eline.ranked[0].candidate.name, eline.ambiguous], ["Eline Moen", false]);
  const anders = resolvePerson("Anders", POOL);
  assert.equal(anders.ambiguous, true, "never picks one silently");
  assert.deepEqual(anders.ranked.map((x) => x.candidate.org).sort(), ["Fjordvik Kraft", "Nordlys Bygg"]);
  assert.deepEqual(anders.ranked.map((x) => x.candidate.twenty_id).sort(), ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"]);
  // Giving the surname does not separate two people who share the whole name.
  assert.equal(resolvePerson("Anders Moen", POOL).ambiguous, true);
});

test("ambiguous: a fragment, or a surname with the wrong first name, returns several candidates and is marked", () => {
  const frag = resolvePerson("Sig", POOL);
  assert.equal(frag.ambiguous, true);
  assert.deepEqual(frag.ranked.map((x) => x.candidate.name).sort(), ["Sigbjørn Vollan", "Sigrid Havnes", "Sigurd Brekka"]);
  const wrong = resolvePerson("Sigurd Vollan", POOL);
  assert.equal(wrong.ambiguous, true, "half a name is not enough to be sure");
  assert.ok(wrong.ranked.length >= 2 && wrong.confidence < 0.85);
  // Whatever the result, a clear answer has no close runner-up.
  for (const typed of ["Sigbjorn", "Sig", "Anders", "Ola", "Berg", "Moen", "Sigurd Vollan", "Eline"]) {
    const r = resolvePerson(typed, POOL);
    if (!r.ranked.length) continue;
    if (!r.ambiguous) assert.ok(r.confidence >= 0.85 && (r.ranked[1] === undefined || r.confidence - r.ranked[1].score >= 0.12), typed);
  }
});

test("nothing close is no match; one-letter differences in short names are different people", () => {
  assert.deepEqual(resolvePerson("Zebulon Quark", POOL), { query: "Zebulon Quark", ranked: [], ambiguous: false, confidence: 0 });
  assert.deepEqual(resolvePerson("   ", POOL).ranked, []);
  assert.deepEqual(resolvePerson("Ola Berg", POOL).ranked.map((x) => x.candidate.name), ["Ola Berg"], "Ole Berg is not Ola Berg");
  assert.ok(tokenSimilarity("ola", "ole") === 0);
  assert.ok(tokenSimilarity("sigbjorn", "sigbjorn") === 1 && tokenSimilarity("sigbjorn", "sigbjron") > 0.7);
});

test("ranking is stable, best first, limited, and prefers the CRM when two sources tie", () => {
  const r = resolvePerson("Sigbjorn Vollan", [p("Sigbjorn Vollan", null, "directory"), ...POOL, p("Sigbjorn Vollan", null, "event")]);
  assert.deepEqual(r.ranked.map((x) => x.candidate.source), ["twenty", "event", "directory"]);
  const many = Array.from({ length: 30 }, (_, i) => p(`Marit Dalen${String.fromCharCode(97 + (i % 26))}`, `Org ${i}`));
  assert.equal(resolvePerson("Marit", many, { limit: 5 }).ranked.length, 5);
  assert.equal(resolvePerson("Marit", many).ambiguous, true);
});

test("dedupe: the same Twenty id is one person; a name with no id joins its only holder; same name with two ids stays two people", () => {
  const out = dedupeCandidates([
    p("Sigbjørn Vollan", "Fjordvik Kraft", "twenty", "11111111-1111-4111-8111-111111111111"),
    p("Sigbjorn Vollan", null, "event"),
    p("Sigbjørn Vollan", null, "stakeholder", null, "Programme lead"),
    p("Anders Moen", "Fjordvik Kraft", "twenty", "22222222-2222-4222-8222-222222222222"),
    p("Anders Moen", "Nordlys Bygg", "twenty", "33333333-3333-4333-8333-333333333333"),
    p("Anders Moen", null, "event"),
    p("Lone Ravn", null, "event"),
    p("Lone  Ravn", null, "directory", null, "Adviser"),
  ]);
  const sig = out.filter((c) => c.name === "Sigbjørn Vollan");
  assert.equal(sig.length, 1);
  assert.deepEqual([sig[0].source, sig[0].sources!.sort(), sig[0].role, sig[0].org], ["twenty", ["event", "stakeholder", "twenty"], "Programme lead", "Fjordvik Kraft"]);
  assert.equal(out.filter((c) => c.name === "Anders Moen").length, 2, "two people, and the unattributable typed name is dropped");
  const lone = out.filter((c) => normalise(c.name) === "lone ravn");
  assert.deepEqual([lone.length, lone[0].role, lone[0].source], [1, "Adviser", "event"]);
});
