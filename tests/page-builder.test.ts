// The nightly page builder, London style: Twenty is a counting stand-in (PersonSources), Kritt's store is real. Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPages } from "../src/page-builder.ts";
import { createPersonLookup } from "../src/person-lookup.ts";
import { caseTimeline, renderCasePage, renderPersonPage } from "../src/person-page.ts";
import { setup } from "./bot-fixture.ts";
import { addEvent, person, spy } from "./pages-fixture.ts";

const t = await setup();
const { store } = t;
test.after(() => t.close());
await t.signUp("owner@example.com");
await t.signUp("other@example.com");
const A = store.userByEmail("owner@example.com")!.id;
const B = store.userByEmail("other@example.com")!.id;
const NOW = Date.parse("2026-11-21T10:00:00Z");
const ACME = "c0000000-0000-4000-8000-000000000001";

const one = person("Test Person One", "Head of operations", ACME);
const two = person("Test Person Two", "Buyer");
const three = person("Test Person Three", "CFO");
const fillers = Array.from({ length: 50 }, (_, i) => person(`Filler Person ${String(i).padStart(2, "0")}`));
const D1 = randomUUID();
const D2 = randomUUID();
const dir = { summit: { deals: { [D1]: { name: "Acme Test renewal", pointOfContactId: one.id }, [D2]: { name: "Acme Test expansion", pointOfContactId: null } }, companies: { [ACME]: "Acme Test AS" } } };
const prep = store.cases.create(A, { workspace: "summit", company_id: null, opportunity_id: null, title: "Prep for Acme Test", company_name: "Acme Test AS", language: "en" });
store.cases.saveModel(prep.id, { stakeholders: [{ name: "Test Stakeholder Ten", role: "Sponsor" }] }, "user");
addEvent(store, A, "summit", { kind: "email", deal_id: D1, people: [{ twenty_id: one.id, name_as_typed: "Test Person One" }], summary: "Sent the intro", source: "gmail:a1b2c3d4e5f6", ts: "2026-11-10T09:00:00.000Z" });
addEvent(store, A, "summit", { kind: "call", deal_id: D1, people: [{ twenty_id: null, name_as_typed: "Test Person Two" }], summary: "Call about timing", source: "https://example.com/notes/1", ts: "2026-11-12T09:00:00.000Z" });
const evNine = addEvent(store, A, "summit", { kind: "meeting", case_id: prep.id, people: [{ twenty_id: null, name_as_typed: "Typed Only Nine" }], summary: "SECRET-WRONG-STEP", source: "file:notes/nine.md", ts: "2026-11-13T09:00:00.000Z" });
addEvent(store, A, "summit", { kind: "decision", deal_id: D2, summary: "Parked until January", source: "file:notes/d2.md", ts: "2026-11-14T09:00:00.000Z" });
// The other owner has an event in the same workspace; their pages are theirs.
addEvent(store, B, "summit", { kind: "email", deal_id: randomUUID(), people: [{ twenty_id: null, name_as_typed: "Other Owner Person" }], summary: "Other owner's step", source: "gmail:ffffffffffff", ts: "2026-11-11T09:00:00.000Z" });

const twentyPeople = [one, two, three, ...fillers];
const sources = spy({ summit: twentyPeople, harbor: [] }, dir);
let clock = NOW;
const pages = createPages({ store, sources, workspaces: () => ["summit", "harbor"], now: () => clock, log: () => {} });
const refs = (kind: "person" | "case", owner = A, ws = "summit") => store.pages.list(owner, ws, kind).map((r) => r.ref).sort();

test("rebuild stores one page per person who has events or is a stakeholder, and one per deal or case with events, fetching Twenty once", async () => {
  const s = await pages.rebuild(A, "summit");
  assert.deepEqual([s.workspace, s.persons, s.cases, s.removed, s.twenty], ["summit", 4, 3, 0, "ok"]);
  assert.equal(typeof s.ms, "number");
  assert.deepEqual(refs("person"), [one.id, two.id, "name:test stakeholder ten", "name:typed only nine"].sort(), "Test Person Three and the fillers have no events: no page");
  assert.deepEqual(refs("case"), [`case:${prep.id}`, `deal:${D1}`, `deal:${D2}`].sort());
  assert.deepEqual([sources.calls.people, sources.calls.directory], [1, 1], "people and the directory were each read once, not once per person");
  assert.deepEqual(Object.keys(s).sort(), ["cases", "ms", "persons", "removed", "twenty", "workspace"], "the summary is counts and times only");
});

test("a second rebuild with nothing changed gives the same pages", async () => {
  const before = new Map(store.pages.list(A, "summit", "person").map((r) => [r.ref, store.pages.get(A, "summit", "person", r.ref)!.markdown]));
  const casesBefore = new Map(store.pages.list(A, "summit", "case").map((r) => [r.ref, store.pages.get(A, "summit", "case", r.ref)!.markdown]));
  clock += 60_000;
  const s = await pages.rebuild(A, "summit");
  assert.deepEqual([s.persons, s.cases, s.removed], [4, 3, 0]);
  for (const [ref, md] of before) assert.equal(store.pages.get(A, "summit", "person", ref)!.markdown, md, ref);
  for (const [ref, md] of casesBefore) assert.equal(store.pages.get(A, "summit", "case", ref)!.markdown, md, ref);
  assert.equal(store.pages.get(A, "summit", "person", one.id)!.built_at, new Date(clock).toISOString());
});

test("a stored person page is exactly what the on-demand render gives for the same person, and a stored case page the same for its case", async () => {
  const lookup = createPersonLookup({ store, sources, now: () => clock });
  for (const [typed, ref] of [["Test Person One", one.id], ["Test Person Two", two.id], ["Typed Only Nine", "name:typed only nine"], ["Test Stakeholder Ten", "name:test stakeholder ten"]] as const) {
    const r = await lookup.lookup(A, "summit", typed);
    assert.equal(r.status, "match", typed);
    assert.equal(store.pages.get(A, "summit", "person", ref)!.markdown, renderPersonPage(r.candidates[0], "summit"), typed);
  }
  const all = store.caseEvents.forWorkspace(A, "summit");
  const mine = (e: { deal_id: string | null }) => e.deal_id === D1;
  assert.equal(store.pages.get(A, "summit", "case", `deal:${D1}`)!.markdown, renderCasePage(caseTimeline(all.filter(mine), { deal_id: D1 }, clock), "summit", "Acme Test renewal"));
  assert.match(store.pages.get(A, "summit", "case", `deal:${D1}`)!.markdown, /^# Acme Test renewal/);
  assert.match(store.pages.get(A, "summit", "case", `case:${prep.id}`)!.markdown, /^# Prep for Acme Test/);
});

test("a retracted step never appears in a stored person or case page, and a person who drops out loses the page", async () => {
  addEvent(store, A, "summit", { kind: "retraction", case_id: prep.id, summary: "Never happened", source: "file:notes/retract.md", supersedes: evNine.event_id, ts: "2026-11-15T09:00:00.000Z" });
  const s = await pages.rebuild(A, "summit");
  assert.ok(s.removed >= 1, "Typed Only Nine appears in no visible event any more");
  assert.equal(store.pages.get(A, "summit", "person", "name:typed only nine"), null);
  const casePage = store.pages.get(A, "summit", "case", `case:${prep.id}`)!.markdown;
  assert.match(casePage, /retracted: 1 /);
  assert.match(casePage, /No steps are recorded for this yet\./);
  for (const kind of ["person", "case"] as const) for (const r of store.pages.list(A, "summit", kind)) {
    const p = store.pages.get(A, "summit", kind, r.ref)!;
    assert.doesNotMatch(p.markdown + p.data_json, /SECRET-WRONG-STEP|Never happened|Typed Only Nine/, `${kind} ${r.ref}`);
  }
});

test("another owner's pages are built apart: nothing of the first owner's events or people is in them", async () => {
  await pages.rebuild(B, "summit");
  assert.deepEqual(refs("person", B), ["name:other owner person"]);
  assert.equal(refs("case", B).length, 1);
  for (const r of store.pages.list(B, "summit", "case")) assert.doesNotMatch(store.pages.get(B, "summit", "case", r.ref)!.markdown, /Sent the intro|Call about timing/);
  assert.equal(store.pages.get(A, "summit", "person", "name:other owner person"), null);
});

test("when Twenty does not answer the rebuild still runs from Kritt's own data, says so, and deletes no person page", async () => {
  const had = refs("person");
  sources.down = true;
  clock += 60_000;
  const s = await pages.rebuild(A, "summit");
  sources.down = false;
  assert.equal(s.twenty, "unavailable");
  assert.equal(s.removed, 0);
  assert.ok(s.persons >= 1 && s.cases === 3);
  for (const ref of had) assert.ok(store.pages.get(A, "summit", "person", ref), `${ref} is kept`);
  assert.equal((JSON.parse(store.pages.get(A, "summit", "case", `deal:${D1}`)!.data_json) as { twenty: string }).twenty, "unavailable", "the pages are stamped");
  assert.equal((await pages.rebuild(A, "summit")).twenty, "ok", "and the next good run clears it");
});

test("rebuildAll covers every active owner who has events in every enabled workspace, and nobody else", async () => {
  addEvent(store, A, "harbor", { kind: "email", deal_id: randomUUID(), people: [{ twenty_id: null, name_as_typed: "Harbor Only Person" }], summary: "Harbor step", source: "gmail:aaaaaaaaaaaa", ts: "2026-11-16T09:00:00.000Z" });
  addEvent(store, A, "elsewhere", { kind: "email", deal_id: randomUUID(), summary: "Not an enabled workspace", source: "gmail:bbbbbbbbbbbb", ts: "2026-11-16T09:00:00.000Z" });
  store.pages.deleteFor(A);
  store.pages.deleteFor(B);
  const r = await pages.rebuildAll();
  assert.deepEqual(r.workspaces.map((w) => w.workspace).sort(), ["harbor", "summit", "summit"], "A in summit and harbor, B in summit");
  assert.equal(r.errors, 0);
  assert.deepEqual(refs("person", A, "harbor"), ["name:harbor only person"]);
  assert.deepEqual(refs("person", A, "summit").includes("name:harbor only person"), false, "the wall: an harbor person has no summit page");
  assert.equal(store.pages.list(A, "elsewhere", "case").length, 0);
});

test("nightly tick: once per Oslo day, after the hour, never before it, never twice (also when called at once)", async () => {
  store.pages.deleteFor(A);
  const early = Date.parse("2026-11-22T01:30:00Z"); // 02:30 in Oslo
  const late = Date.parse("2026-11-22T02:30:00Z"); // 03:30 in Oslo
  clock = early;
  assert.equal(await pages.tick(), "skipped", "before the hour");
  assert.equal(store.pages.lastRun()?.day === "2026-11-22", false);
  clock = late;
  const both = await Promise.all([pages.tick(), pages.tick()]);
  assert.deepEqual([...both].sort(), ["ran", "skipped"], "two calls at once run it once");
  assert.equal(await pages.tick(), "skipped", "and not again that day");
  const run = store.pages.lastRun()!;
  assert.equal(run.day, "2026-11-22");
  assert.ok(run.finished_at);
  assert.ok((run.summary as { persons: number }).persons >= 1);
  assert.ok(store.pages.list(A, "summit", "person").length >= 1, "the run built pages");
  clock = Date.parse("2026-11-22T22:30:00Z"); // 23:30 the same Oslo day
  assert.equal(await pages.tick(), "skipped", "late the same Oslo day is still the same day");
  clock = Date.parse("2026-11-22T23:30:00Z"); // 00:30 the next Oslo day, before the hour
  assert.equal(await pages.tick(), "skipped");
  clock = Date.parse("2026-11-23T02:30:00Z");
  assert.equal(await pages.tick(), "ran", "the next day it runs again");
  const off = createPages({ store, sources, workspaces: () => ["summit"], now: () => Date.parse("2026-11-24T12:00:00Z"), rebuildHour: -1, log: () => {} });
  assert.equal(await off.tick(), "skipped", "hour -1 switches it off");
  assert.equal(store.pages.lastRun()!.day, "2026-11-23");
});

test("a failing workspace is logged by name only and does not stop the others", async () => {
  const logs: string[] = [];
  const boom = { ...sources, async people(u: string, ws: string) { if (ws === "harbor") throw new TypeError("secret content Test Person One"); return sources.people(u, ws as never); } } as typeof sources;
  const p = createPages({ store, sources: boom, workspaces: () => ["summit", "harbor"], now: () => clock, log: (m) => logs.push(m) });
  const r = await p.rebuildAll();
  assert.equal(r.errors, 1);
  assert.ok(r.workspaces.some((w) => w.workspace === "summit"));
  assert.deepEqual(logs, ["page rebuild failed: TypeError"], "the error name, never its content");
});

test("an erasure that commits while a rebuild awaits Twenty discards the build: nothing of the erased person is stored", async () => {
  await t.signUp("racer@example.com");
  const C = store.userByEmail("racer@example.com")!.id;
  const P = randomUUID();
  const ts = "2026-11-20T09:00:00.000Z";
  const deal = randomUUID();
  addEvent(store, C, "harbor", { kind: "email", deal_id: deal, ts, summary: "Racing step about Test Person Erased", source: "gmail:race0000001", people: [{ twenty_id: P, name_as_typed: "Test Person Erased" }] });
  addEvent(store, C, "harbor", { kind: "email", deal_id: deal, ts, summary: "Neutral step", source: "gmail:race0000002", people: [{ twenty_id: null, name_as_typed: "Alex Example" }] });
  const inner = spy({ harbor: [person("Test Person Erased", "CFO", null, P), person("Alex Example")] });
  let fire = true;
  const racing = {
    directory: (...a: Parameters<typeof inner.directory>) => inner.directory(...a),
    async people(u: string, ws: Parameters<typeof inner.people>[1]) {
      const r = await inner.people(u, ws);
      if (fire && u === C) {
        fire = false;
        // The erasure commits after the events were read and before the pages are saved.
        assert.equal(store.erasure.erase(C, "harbor", { twenty_id: P, name: null, unlinked: new Set() }, { at: new Date().toISOString(), request_ref: "T-RACE", stakeholders_remaining: 0 })?.counts.events, 1);
        inner.set([person("Alex Example")]);
      }
      return r;
    },
  };
  const racer = createPages({ store, sources: racing, workspaces: () => ["harbor"], now: () => Date.parse("2026-11-30T12:00:00Z"), log: () => {} });
  const stored = () => JSON.stringify(store.prepare("SELECT * FROM derived_pages WHERE owner_id = ?").all(C)).toLowerCase();
  const first = await racer.rebuild(C, "harbor");
  assert.equal(first.discarded, true, "the build read events from before the erasure");
  assert.deepEqual([first.persons, first.cases, first.removed], [0, 0, 0]);
  assert.deepEqual([store.pages.list(C, "harbor", "person").length, store.pages.list(C, "harbor", "case").length], [0, 0], "nothing was saved, nothing deleted");
  for (const tok of ["test person erased", "racing step", P]) assert.ok(!stored().includes(tok.toLowerCase()), `no stored page holds "${tok.slice(0, 12)}"`);
  // The next build starts after the erasure and lands.
  const second = await racer.rebuild(C, "harbor");
  assert.equal(second.discarded, undefined);
  assert.ok(second.persons >= 1 && second.cases === 1);
  for (const tok of ["test person erased", P]) assert.ok(!stored().includes(tok.toLowerCase()), `after a clean rebuild still no "${tok.slice(0, 12)}"`);
  assert.match(stored(), /erased on request/);
});

test("the nightly summary counts the workspaces whose build was discarded", async () => {
  const C = store.userByEmail("racer@example.com")!.id;
  const P = randomUUID();
  addEvent(store, C, "harbor", { kind: "email", deal_id: randomUUID(), ts: "2026-11-21T09:00:00.000Z", summary: "Another racing step", source: "gmail:race0000003", people: [{ twenty_id: P, name_as_typed: "Test Person Late" }] });
  let fire = true;
  const racing = {
    directory: async () => null,
    async people(u: string) {
      if (fire && u === C) {
        fire = false;
        store.erasure.erase(C, "harbor", { twenty_id: P, name: null, unlinked: new Set() }, { at: new Date().toISOString(), request_ref: "T-RACE2", stakeholders_remaining: 0 });
      }
      return { people: [], truncated: false };
    },
  };
  const night = createPages({ store, sources: racing as never, workspaces: () => ["harbor"], now: () => Date.parse("2026-12-05T12:00:00Z"), log: () => {} });
  assert.equal(await night.tick(), "ran");
  const summary = store.pages.lastRun()!.summary as { discarded: number; errors: number };
  assert.equal(summary.discarded, 1);
  assert.equal(summary.errors, 0);
});
