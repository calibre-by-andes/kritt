// The erasure rule at the helper and store level: exact matching only (never a different person), what a redacted row keeps, retraction
// rows, and the one transaction (a failure part-way leaves everything as it was). Synthetic names only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { CaseEvent } from "../src/case-events-store.ts";
import { ERASED_OWNER, ERASED_SUMMARY, erasedSource, isErased, matchEvents, namesPerson, redact, REQUEST_REF } from "../src/erasure.ts";
import { normalise } from "../src/person-resolver.ts";
import { sha256 } from "../src/ids.ts";
import { setup } from "./bot-fixture.ts";
import { addEvent } from "./pages-fixture.ts";

const t = await setup();
const { store } = t;
test.after(() => t.close());
await t.signUp("owner@example.com");
const A = store.userByEmail("owner@example.com")!.id;
const Q = randomUUID();
const OTHER_ID = randomUUID();
const match = (twenty_id: string | null, name: string | null, unlinked: string[] = []) => ({ twenty_id, name: name === null ? null : normalise(name), unlinked: new Set(unlinked) });
const ev = (over: Partial<CaseEvent> & { event_id: string }): CaseEvent => ({ key: "k", schema: 1, ts: "2026-11-01T10:00:00.000Z", workspace: "summit", deal_id: "d1", case_id: null, kind: "email", actor: { bot_id: "bot_x", owner_id: "u" }, people: [], summary: "A step", source: "gmail:abcd1234", provenance: "live", expires_at: null, caution_owner: null, supersedes: null, ...over });

test("namesPerson: a linked entry only by its id, an id-less entry only by name AND a picked event; never fuzzy", () => {
  const p = (twenty_id: string | null, name: string) => ({ twenty_id, name_as_typed: name });
  // a name alone never reaches anything: not a linked entry, and not an id-less one unless its event was picked
  assert.equal(namesPerson(p(OTHER_ID, "Marlow Quenby"), "e1", match(null, "Marlow Quenby", ["e1"])), false, "a name never matches a linked entry");
  assert.equal(namesPerson(p(null, "Marlow Quenby"), "e1", match(null, "Marlow Quenby")), false, "id-less, event not picked");
  assert.equal(namesPerson(p(null, "Marlow  QUENBY"), "e1", match(null, "Marlow Quenby", ["e1"])), true, "id-less, picked, same normalised name");
  assert.equal(namesPerson(p(null, "Marlow Quenby"), "e2", match(null, "Marlow Quenby", ["e1"])), false, "another event than the picked one");
  assert.equal(namesPerson(p(null, "Marlow Quenbi"), "e1", match(null, "Marlow Quenby", ["e1"])), false, "one letter off");
  assert.equal(namesPerson(p(null, "Marlow"), "e1", match(null, "Marlow Quenby", ["e1"])), false, "first name alone");
  assert.equal(namesPerson(p(null, "Marlow Quenby Jr"), "e1", match(null, "Marlow Quenby", ["e1"])), false, "a longer name");
  assert.equal(namesPerson(p(null, "Marlow Quenby"), "e1", match(null, null, ["e1"])), false, "picked events without a name reach nothing");
  // an id: the same id whatever the typed name; another id never, even with the same name
  assert.equal(namesPerson(p(Q, "Anything At All"), "e1", match(Q, null)), true);
  assert.equal(namesPerson(p(null, "Marlow Quenby"), "e1", match(Q, null)), false, "id only: an id-less entry is not reached");
  assert.equal(namesPerson(p(null, "Marlow Quenby"), "e1", match(Q, "Marlow Quenby", ["e1"])), true, "id plus a picked id-less event");
  assert.equal(namesPerson(p(null, "Marlow Quenby"), "e1", match(Q, "Marlow Quenby")), false, "id plus a name, event not picked");
  assert.equal(namesPerson(p(OTHER_ID, "Marlow Quenby"), "e1", match(Q, "Marlow Quenby", ["e1"])), false, "same name, another Twenty person");
});

test("matchEvents reaches the retraction rows that point at a matched event, and only those", () => {
  const mine = ev({ event_id: "evt_mine000", people: [{ twenty_id: Q, name_as_typed: "Marlow Quenby" }] });
  const theirs = ev({ event_id: "evt_other00", people: [{ twenty_id: OTHER_ID, name_as_typed: "Marlow Quenbi" }] });
  const rMine = ev({ event_id: "evt_rmine00", kind: "retraction", supersedes: "evt_mine000", summary: "wrong person" });
  const rTheirs = ev({ event_id: "evt_rother0", kind: "retraction", supersedes: "evt_other00" });
  const m = matchEvents([mine, theirs, rMine, rTheirs], match(Q, null));
  assert.deepEqual(m.events.map((e) => e.event_id), ["evt_mine000", "evt_rmine00"]);
  assert.deepEqual([...m.names], ["marlow quenby"]);
});

test("redact keeps the others on the event and changes only the four columns; a caution loses its owner; a retraction keeps its fields", () => {
  const e = ev({ event_id: "evt_mixed00", people: [{ twenty_id: Q, name_as_typed: "Marlow Quenby" }, { twenty_id: OTHER_ID, name_as_typed: "Isla Holm" }] });
  assert.deepEqual(redact(e, match(Q, null)), { people_json: JSON.stringify([{ twenty_id: OTHER_ID, name_as_typed: "Isla Holm" }]), summary: ERASED_SUMMARY, source: "erased:evt_mixed00", caution_owner: null });
  const c = ev({ event_id: "evt_caut000", kind: "caution", caution_owner: "Marlow Quenby", expires_at: "2027-01-01T00:00:00.000Z", people: [{ twenty_id: Q, name_as_typed: "Marlow Quenby" }] });
  assert.equal(redact(c, match(Q, null)).caution_owner, ERASED_OWNER);
  assert.equal(redact(ev({ event_id: "evt_retr000", kind: "retraction", supersedes: "evt_mixed00" }), match(Q, null)).people_json, "[]");
  assert.equal(isErased({ source: erasedSource("evt_x") }), true);
  assert.equal(isErased({ source: "gmail:abcd1234" }), false);
});

test("request references: a short plain ticket, nothing else", () => {
  for (const ok of ["GDPR-2026-014", "a", "T.1_2-3", "x".repeat(40)]) assert.match(ok, REQUEST_REF);
  for (const bad of ["", "-a", ".a", "a b", "x".repeat(41), "a/b", "a\nb", "ä"]) assert.doesNotMatch(bad, REQUEST_REF);
});

test("exact matching in the store: a name one letter off, a shared first name and another Twenty id are untouched; a name alone erases nothing", () => {
  const ts = "2026-11-02T10:00:00.000Z";
  const hit = addEvent(store, A, "summit", { kind: "email", ts, summary: "target step", source: "gmail:exact0001", people: [{ twenty_id: Q, name_as_typed: "Marlow Quenby" }] });
  const hitByName = addEvent(store, A, "summit", { kind: "call", ts, summary: "typed step", source: "gmail:exact0002", people: [{ twenty_id: null, name_as_typed: "marlow  quenby" }] });
  const near = [
    addEvent(store, A, "summit", { kind: "email", ts, summary: "one letter off", source: "gmail:exact0003", people: [{ twenty_id: null, name_as_typed: "Marlow Quenbi" }] }),
    addEvent(store, A, "summit", { kind: "email", ts, summary: "first name only", source: "gmail:exact0004", people: [{ twenty_id: null, name_as_typed: "Marlow Hartley" }] }),
    addEvent(store, A, "summit", { kind: "email", ts, summary: "same name another person", source: "gmail:exact0005", people: [{ twenty_id: OTHER_ID, name_as_typed: "Marlow Quenby" }] }),
    addEvent(store, A, "summit", { kind: "email", ts, summary: "other first name", source: "gmail:exact0006", people: [{ twenty_id: null, name_as_typed: "Marla Quenby" }] }),
  ];
  const row = (id: string) => JSON.stringify(store.prepare("SELECT * FROM case_events WHERE event_id = ?").get(id));
  const before = near.map((e) => row(e.event_id));
  const picked = match(Q, "Marlow Quenby", [hitByName.event_id]);
  const dry = store.erasure.preview(A, "summit", picked);
  assert.equal(dry.counts.events, 2, "the id and the picked id-less event");
  const done = store.erasure.erase(A, "summit", picked, { at: new Date().toISOString(), request_ref: "T-1", stakeholders_remaining: 0 });
  assert.equal(done?.counts.events, 2);
  assert.deepEqual(near.map((e) => row(e.event_id)), before, "nobody else was touched");
  assert.equal(store.caseEvents.get(A, "summit", hit.event_id)?.summary, ERASED_SUMMARY);
  assert.equal(store.caseEvents.get(A, "summit", hitByName.event_id)?.source, `erased:${hitByName.event_id}`);
  // a name alone, whatever events it was typed on, reaches nothing: null and no audit row
  assert.equal(store.erasure.erase(A, "summit", match(null, "Marlow Quenby"), { at: new Date().toISOString(), request_ref: "T-2", stakeholders_remaining: 0 }), null);
  assert.deepEqual(near.map((e) => row(e.event_id)), before);
  // the other Twenty person of the same name goes only by their own id
  const byOther = store.erasure.erase(A, "summit", match(OTHER_ID, null), { at: new Date().toISOString(), request_ref: "T-3", stakeholders_remaining: 0 });
  assert.equal(byOther?.counts.events, 1);
  assert.deepEqual([near[0], near[1], near[3]].map((e) => row(e.event_id)), [before[0], before[1], before[3]]);
  assert.equal(store.erasure.erase(A, "summit", match(OTHER_ID, null), { at: new Date().toISOString(), request_ref: "T-4", stakeholders_remaining: 0 }), null, "nothing left: null and no audit row");
  assert.equal(store.erasure.list(A).length, 2);
});

test("two people with the same typed name: erasing one by id leaves the other byte for byte; an event naming both keeps the other entry", () => {
  const ts = "2026-11-02T11:00:00.000Z";
  const X = randomUUID();
  const Y = randomUUID();
  const mine = addEvent(store, A, "harbor", { kind: "email", ts, summary: "X step", source: "gmail:twin00001", people: [{ twenty_id: X, name_as_typed: "Kestrel Voss" }] });
  const theirs = addEvent(store, A, "harbor", { kind: "email", ts, summary: "Y step", source: "gmail:twin00002", people: [{ twenty_id: Y, name_as_typed: "Kestrel Voss" }] });
  const both = addEvent(store, A, "harbor", { kind: "meeting", ts, summary: "both step", source: "gmail:twin00003", people: [{ twenty_id: X, name_as_typed: "Kestrel Voss" }, { twenty_id: Y, name_as_typed: "Kestrel Voss" }] });
  const row = (id: string) => JSON.stringify(store.prepare("SELECT * FROM case_events WHERE event_id = ?").get(id));
  const yBefore = row(theirs.event_id);
  const done = store.erasure.erase(A, "harbor", match(X, "Kestrel Voss"), { at: new Date().toISOString(), request_ref: "T-5", stakeholders_remaining: 0 });
  assert.equal(done?.counts.events, 2, "X's own event and the shared one");
  assert.equal(row(theirs.event_id), yBefore, "Y's event is byte for byte untouched");
  assert.deepEqual(store.caseEvents.get(A, "harbor", both.event_id)?.people, [{ twenty_id: Y, name_as_typed: "Kestrel Voss" }], "the other entry stays on the shared event");
  assert.equal(store.caseEvents.get(A, "harbor", mine.event_id)?.summary, ERASED_SUMMARY);
  const candidates = store.erasure.candidates(A, "harbor", normalise("kestrel  voss"));
  assert.deepEqual(candidates.linked, [{ twenty_id: Y, events: 2 }], "after X went, Y is the one left under that name");
});

test("candidates: each Twenty id with its event count, and the events typed with no id; retraction rows and other names are not listed", () => {
  const ts = "2026-11-02T12:00:00.000Z";
  const X = randomUUID();
  const Y = randomUUID();
  const a = addEvent(store, A, "harbor", { kind: "email", ts, summary: "c1", source: "gmail:cand00001", people: [{ twenty_id: X, name_as_typed: "Ilsa Brandt" }] });
  addEvent(store, A, "harbor", { kind: "email", ts, summary: "c2", source: "gmail:cand00002", people: [{ twenty_id: X, name_as_typed: "Ilsa  Brandt" }, { twenty_id: Y, name_as_typed: "ILSA BRANDT" }] });
  const free = addEvent(store, A, "harbor", { kind: "call", ts, summary: "c3", source: "gmail:cand00003", people: [{ twenty_id: null, name_as_typed: "ilsa brandt" }] });
  addEvent(store, A, "harbor", { kind: "email", ts, summary: "c4", source: "gmail:cand00004", people: [{ twenty_id: null, name_as_typed: "Ilsa Brandl" }] });
  addEvent(store, A, "harbor", { kind: "retraction", ts, summary: "c5", source: "gmail:cand00005", supersedes: a.event_id, deal_id: a.deal_id });
  const c = store.erasure.candidates(A, "harbor", normalise("Ilsa Brandt"));
  assert.deepEqual(c.linked.map((l) => [l.twenty_id, l.events]).sort(), [[X, 2], [Y, 1]].sort());
  assert.deepEqual(c.unlinked.map((u) => u.event_id), [free.event_id]);
  assert.deepEqual(Object.keys(c.unlinked[0]).sort(), ["case_id", "deal_id", "event_id", "kind", "ts"]);
});

const TABLES = ["case_events", "change_log", "derived_pages", "bot_activity", "event_source_pins", "pin_removals", "erasure_log"];
const snapshot = () => sha256(JSON.stringify(TABLES.map((tbl) => store.prepare(`SELECT * FROM ${tbl} ORDER BY rowid`).all())));

test("one transaction: a failure after the events were rewritten leaves every table as it was", () => {
  const person = { twenty_id: randomUUID(), name_as_typed: "Ravn Solheim" };
  const e = addEvent(store, A, "harbor", { kind: "email", ts: "2026-11-03T10:00:00.000Z", summary: "rollback step", source: "gmail:rollback01", people: [person] });
  store.prepare("INSERT INTO change_log (id, user_id, workspace, record_type, record_id, op, before_json, after_json, source, request_id, created_at, bot_id) VALUES (?, ?, 'harbor', 'deal', 'd1', 'report_activity', 'null', ?, 'bot', NULL, ?, NULL)").run(randomUUID(), A, JSON.stringify({ event_id: e.event_id, note: "rollback step" }), new Date().toISOString());
  store.pages.put(A, "harbor", { kind: "person", ref: "r", markdown: "Ravn Solheim", data_json: "{}", log_mark: "1:1", built_at: new Date().toISOString() });
  store.pins.put(A, "harbor", { event_id: e.event_id, sha256: "a".repeat(64), pinned_ref: "pins/a.md", pinned_at: new Date().toISOString() });
  const before = snapshot();
  const input = { at: new Date().toISOString(), request_ref: "T-9", stakeholders_remaining: 0 };
  // The audit insert is the last write. With its table out of the way it fails after the events, the change log, the pages and the pin were changed.
  store.prepare("ALTER TABLE erasure_log RENAME TO erasure_log_away").run();
  try {
    assert.throws(() => store.erasure.erase(A, "harbor", match(person.twenty_id, null), input), /erasure_log/);
  } finally {
    store.prepare("ALTER TABLE erasure_log_away RENAME TO erasure_log").run();
  }
  assert.equal(snapshot(), before, "nothing changed");
  assert.equal(store.caseEvents.get(A, "harbor", e.event_id)?.summary, "rollback step");
  assert.ok(store.pins.get(A, "harbor", e.event_id), "the pin is still there");
  const ok = store.erasure.erase(A, "harbor", match(person.twenty_id, null), input);
  assert.equal(ok?.counts.events, 1);
  assert.equal(store.pins.get(A, "harbor", e.event_id), null, "the pin went with the event");
  assert.deepEqual(store.pins.removals(A, "harbor").map((r) => r.pinned_ref), ["pins/a.md"], "its copy is queued for removal");
  assert.equal(ok?.counts.pins, 1);
  assert.equal(store.pages.get(A, "harbor", "person", "r"), null);
  assert.ok(!JSON.stringify(store.prepare("SELECT * FROM change_log WHERE user_id = ? AND workspace = 'harbor'").all(A)).includes("rollback step"));
});

test("the log mark moves on after an erasure, so a page built before it is never current", () => {
  const before = store.caseEvents.mark(A, "summit");
  assert.match(before, /^\d+:\d+:2$/, "two erasures ran in summit: the count is part of the mark");
  assert.match(store.caseEvents.mark(A, "harbor"), /^\d+:\d+:2$/);
  assert.equal(store.caseEvents.erasures(A, "harbor"), 2);
  assert.match(store.caseEvents.mark("usr_nobody", "summit"), /^0:0$/, "no erasure, the old format");
});

const report = (id: string, ws: string, refs: string) => store.prepare("INSERT INTO bot_activity (id, bot_id, owner_id, at, kind, count, refs_json, routine_id, workspace, deal_id) VALUES (?, 'bot_x', ?, ?, 'reply', 1, ?, NULL, ?, NULL)").run(id, A, new Date().toISOString(), refs, ws);
const refsOf = (id: string) => (store.prepare("SELECT refs_json FROM bot_activity WHERE id = ?").get(id) as { refs_json: string }).refs_json;

test("report references: odd refs_json rows are skipped, a source another event still carries stays, an empty source is never a key", () => {
  const P = randomUUID();
  const ts = "2026-11-04T10:00:00.000Z";
  const mine = addEvent(store, A, "summit", { kind: "email", ts, summary: "refs mine", source: "gmail:refs00001", people: [{ twenty_id: P, name_as_typed: "Test Person B" }] });
  const sharedMine = addEvent(store, A, "summit", { kind: "email", ts, summary: "refs shared mine", source: "gmail:refs00002", people: [{ twenty_id: P, name_as_typed: "Test Person B" }] });
  addEvent(store, A, "summit", { kind: "email", ts, summary: "refs shared stays", source: "gmail:refs00002", people: [{ twenty_id: randomUUID(), name_as_typed: "Alex Example" }] });
  // A retraction row may carry an empty source: it must never become a key that rewrites an empty reference.
  store.prepare("INSERT INTO case_events (event_id, key, schema, ts, workspace, owner_id, bot_id, deal_id, case_id, kind, people_json, summary, source, provenance, expires_at, caution_owner, supersedes) VALUES (?, 'kr', 1, ?, 'summit', ?, 'bot_x', ?, NULL, 'retraction', '[]', 'wrong', '', 'live', NULL, NULL, ?)").run("evt_refsretr0", ts, A, mine.deal_id, mine.event_id);
  report("act_refs_ok", "summit", JSON.stringify(["gmail:refs00001", "gmail:other0001"]));
  report("act_refs_shared", "summit", JSON.stringify(["gmail:refs00002"]));
  report("act_refs_empty", "summit", JSON.stringify(["", "gmail:other0002"]));
  const odd = ["not json at all", "{\"a\":1}", "null", "[1,2]", "[\"gmail:refs00001\",7]", "\"gmail:refs00001\""];
  odd.forEach((raw, i) => report(`act_refs_odd${i}`, "summit", raw));
  const dry = store.erasure.preview(A, "summit", match(P, null));
  assert.equal(dry.shared_sources, 1, "gmail:refs00002 is still carried by an event that stays");
  const done = store.erasure.erase(A, "summit", match(P, null), { at: new Date().toISOString(), request_ref: "T-REFS", stakeholders_remaining: 0 });
  assert.equal(done?.counts.events, 3, "two events and the retraction row");
  assert.equal(done?.shared_sources, 1);
  assert.deepEqual(JSON.parse(refsOf("act_refs_ok")), [`erased:${mine.event_id}`, "gmail:other0001"], "a source no other event carries is replaced");
  assert.deepEqual(JSON.parse(refsOf("act_refs_shared")), ["gmail:refs00002"], "a shared source stays in the report");
  assert.deepEqual(JSON.parse(refsOf("act_refs_empty")), ["", "gmail:other0002"], "an empty reference is not rewritten");
  odd.forEach((raw, i) => assert.equal(refsOf(`act_refs_odd${i}`), raw, `odd row ${i} is left as it is`));
  assert.equal(store.caseEvents.get(A, "summit", sharedMine.event_id)?.source, `erased:${sharedMine.event_id}`, "the erased event itself still loses its source");
  assert.equal(store.erasure.list(A)[0].request_ref, "T-REFS", "the erasure committed in spite of the odd rows");
});

test("pins: only copies that no other pin uses are queued; the audit row counts the pins", () => {
  const P = randomUUID();
  const ts = "2026-11-04T11:00:00.000Z";
  const a = addEvent(store, A, "summit", { kind: "email", ts, summary: "pin a", source: "digests/pin-a.md", people: [{ twenty_id: P, name_as_typed: "Test Person C" }] });
  const b = addEvent(store, A, "summit", { kind: "email", ts, summary: "pin b", source: "digests/pin-b.md", people: [{ twenty_id: P, name_as_typed: "Test Person C" }] });
  const c = addEvent(store, A, "summit", { kind: "email", ts, summary: "pin c", source: "digests/pin-c.md", people: [{ twenty_id: randomUUID(), name_as_typed: "Alex Example" }] });
  const at = new Date().toISOString();
  store.pins.put(A, "summit", { event_id: a.event_id, sha256: "1".repeat(64), pinned_ref: "pins/own.md", pinned_at: at });
  store.pins.put(A, "summit", { event_id: b.event_id, sha256: "2".repeat(64), pinned_ref: "pins/both.md", pinned_at: at });
  store.pins.put(A, "summit", { event_id: c.event_id, sha256: "2".repeat(64), pinned_ref: "pins/both.md", pinned_at: at });
  const dry = store.erasure.preview(A, "summit", match(P, null));
  assert.equal(dry.counts.pins, 2);
  assert.equal(store.pins.removals(A, "summit").length, 0, "a dry run queues nothing");
  const done = store.erasure.erase(A, "summit", match(P, null), { at, request_ref: "T-PINS", stakeholders_remaining: 0 });
  assert.equal(done?.counts.pins, 2);
  assert.deepEqual(store.pins.removals(A, "summit").map((r) => r.pinned_ref), ["pins/own.md"], "pins/both.md is still used by event c");
  assert.equal(store.erasure.list(A)[0].pins, 2);
  store.pins.put(A, "summit", { event_id: addEvent(store, A, "summit", { kind: "email", ts, summary: "again", source: "digests/pin-d.md" }).event_id, sha256: "1".repeat(64), pinned_ref: "pins/own.md", pinned_at: at });
  assert.equal(store.pins.removals(A, "summit").length, 0, "a new pin of the same path makes the copy wanted again");
});
