// The stored pages table: scoped by owner and workspace, replaced in place, counted, exported and deleted with the account; the log mark that
// decides currency; and the one-row-per-day claim behind the nightly run. Synthetic data only.
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./bot-fixture.ts";
import { addEvent } from "./pages-fixture.ts";

const t = await setup();
const { store } = t;
test.after(() => t.close());
await t.signUp("owner@example.com");
await t.signUp("other@example.com");
const A = store.userByEmail("owner@example.com")!.id;
const B = store.userByEmail("other@example.com")!.id;
const page = (ref: string, text = "# Test Person One", mark = "1:1") => ({ kind: "person" as const, ref, markdown: text, data_json: "{}", log_mark: mark, built_at: "2026-11-21T03:00:00.000Z" });

test("a page is read only with its owner and its workspace", () => {
  store.pages.put(A, "summit", page("name:test person one"));
  assert.equal(store.pages.get(A, "summit", "person", "name:test person one")?.markdown, "# Test Person One");
  assert.equal(store.pages.get(A, "harbor", "person", "name:test person one"), null, "not in the other workspace");
  assert.equal(store.pages.get(B, "summit", "person", "name:test person one"), null, "not for another owner");
  assert.equal(store.pages.get(A, "summit", "case", "name:test person one"), null, "not as another kind");
  assert.deepEqual(store.pages.list(A, "harbor", "person"), []);
  assert.deepEqual(store.pages.list(B, "summit", "person"), []);
});

test("put replaces the page, deleteOne and deleteWorkspace remove only what they name", () => {
  store.pages.put(A, "summit", page("p1", "one"));
  store.pages.put(A, "summit", page("p1", "two", "2:2"));
  assert.deepEqual([store.pages.get(A, "summit", "person", "p1")?.markdown, store.pages.get(A, "summit", "person", "p1")?.log_mark], ["two", "2:2"]);
  store.pages.put(A, "summit", { ...page("deal:d1"), kind: "case" });
  store.pages.put(A, "harbor", page("p1", "harbor copy"));
  store.pages.put(B, "summit", page("p1", "other owner copy"));
  assert.deepEqual(store.pages.list(A, "summit", "case").map((r) => r.ref), ["deal:d1"]);
  store.pages.deleteOne(A, "summit", "person", "p1");
  assert.equal(store.pages.get(A, "summit", "person", "p1"), null);
  assert.equal(store.pages.get(A, "harbor", "person", "p1")?.markdown, "harbor copy");
  store.pages.deleteWorkspace(A, "summit");
  assert.deepEqual([store.pages.list(A, "summit", "person"), store.pages.list(A, "summit", "case")], [[], []]);
  assert.equal(store.pages.get(A, "harbor", "person", "p1")?.markdown, "harbor copy", "the other workspace is untouched");
  assert.equal(store.pages.get(B, "summit", "person", "p1")?.markdown, "other owner copy", "so is the other owner");
});

test("stats count per kind with the oldest and newest build time, for one owner and workspace", () => {
  store.pages.deleteFor(A);
  store.pages.put(A, "summit", { ...page("a"), built_at: "2026-11-20T03:00:00.000Z" });
  store.pages.put(A, "summit", { ...page("b"), built_at: "2026-11-21T03:00:00.000Z" });
  store.pages.put(A, "summit", { ...page("deal:x"), kind: "case", built_at: "2026-11-19T03:00:00.000Z" });
  assert.deepEqual(store.pages.stats(A, "summit"), { persons: 2, cases: 1, oldest: "2026-11-19T03:00:00.000Z", newest: "2026-11-21T03:00:00.000Z" });
  assert.deepEqual(store.pages.stats(A, "harbor"), { persons: 0, cases: 0, oldest: null, newest: null });
});

test("export, count and account deletion cover stored pages", () => {
  store.pages.deleteFor(B);
  store.pages.put(B, "harbor", page("mine"));
  assert.equal((store.exportUser(B) as { derived_pages: unknown[] }).derived_pages.length, 1);
  assert.equal(store.countForUser(B).derived_pages, 1);
  store.deleteUserData(B);
  assert.equal(store.countForUser(B).derived_pages, 0);
});

test("the log mark is count:max-rowid of this owner's events in this workspace, and any new event moves it", () => {
  const before = store.caseEvents.mark(A, "summit");
  assert.match(before, /^\d+:\d+$/);
  addEvent(store, A, "summit", { kind: "email", ts: "2026-11-01T09:00:00.000Z" });
  const after = store.caseEvents.mark(A, "summit");
  assert.notEqual(after, before);
  assert.equal(store.caseEvents.mark(A, "harbor"), "0:0", "another workspace has its own mark");
  assert.equal(store.caseEvents.mark("nobody", "summit"), "0:0", "and another owner's events do not count");
  assert.equal(store.caseEvents.mark(A, "summit"), after, "the mark is stable until the next event");
});

test("the nightly day is claimed once: the first insert wins and the run row keeps its summary", () => {
  assert.equal(store.pages.claimRun("2026-11-21", "2026-11-21T03:00:00.000Z"), true);
  assert.equal(store.pages.claimRun("2026-11-21", "2026-11-21T03:00:01.000Z"), false);
  store.pages.finishRun("2026-11-21", "2026-11-21T03:00:05.000Z", { persons: 3 });
  assert.deepEqual(store.pages.lastRun(), { day: "2026-11-21", started_at: "2026-11-21T03:00:00.000Z", finished_at: "2026-11-21T03:00:05.000Z", summary: { persons: 3 } });
  assert.equal(store.pages.claimRun("2026-11-22", "2026-11-22T03:00:00.000Z"), true);
  assert.equal(store.pages.lastRun()!.day, "2026-11-22");
});
