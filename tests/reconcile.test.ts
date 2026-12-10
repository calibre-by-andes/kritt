// The pure gap finder and the "is it due" rule. Synthetic data only; the clock is a number.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import test from "node:test";
import type { CaseEvent } from "../src/case-events-store.ts";
import type { PersonCandidate } from "../src/person-resolver.ts";
import { digestOf, GAPS_PER_GROUP, reconcile, type BotRef, type ReconcileInput } from "../src/reconcile.ts";
import { shouldPost } from "../src/reconcile-store.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-22T10:00:00Z");
const ago = (d: number) => new Date(NOW - d * DAY).toISOString();
const ahead = (d: number) => new Date(NOW + d * DAY).toISOString();
const A: BotRef = { id: "bot_a", external_id: "claude-summit", name: "Claude · Summit" };
const B: BotRef = { id: "bot_b", external_id: "claude-harbor", name: "Claude · Harbor" };
const UUID1 = "11111111-1111-4111-8111-111111111111";
const UUID2 = "22222222-2222-4222-8222-222222222222";

let n = 0;
function ev(e: Partial<CaseEvent> & { ts: string }): CaseEvent {
  n++;
  return { event_id: `evt_t${String(n).padStart(6, "0")}`, key: `k${n}`, schema: 1, workspace: "summit", deal_id: null, case_id: null, kind: "email", actor: { bot_id: A.id, owner_id: "u" }, people: [], summary: "A step", source: `gmail:t${n}`, provenance: "live", expires_at: null, caution_owner: null, supersedes: null, ...e };
}
function input(over: Partial<ReconcileInput> = {}): ReconcileInput {
  return { workspace: "summit", nowMs: NOW, options: { staleDays: 14, lapsedCautionDays: 30 }, events: [], deals: [], cases: [], people: { ids: new Set([UUID1]), truncated: false }, pool: [], dealOwners: new Map(), caseOwners: new Map(), bots: [A, B], ...over };
}
const all = (r: ReturnType<typeof reconcile>) => r.groups.flatMap((g) => g.gaps);
const pool = (...names: string[]): PersonCandidate[] => names.map((name, i) => ({ name, org: null, role: null, twenty_id: `00000000-0000-4000-8000-00000000000${i}`, source: "twenty" }));

test("stale: an open deal or case with no step in the window is found; a fresh one, a closed deal and a retracted-only one behave", () => {
  const events = [
    ev({ deal_id: "d-fresh", ts: ago(3) }),
    ev({ deal_id: "d-old", ts: ago(21) }),
    ev({ case_id: "c-old", ts: ago(15) }),
    ev({ case_id: "c-edge", ts: ago(13) }),
  ];
  const gone = ev({ deal_id: "d-retracted", ts: ago(2) });
  const retraction = ev({ deal_id: "d-retracted", kind: "retraction", supersedes: gone.event_id, ts: ago(1) });
  const r = reconcile(input({
    events: [...events, gone, retraction],
    deals: [{ id: "d-fresh", stage: "NEW" }, { id: "d-old", stage: "MEETING" }, { id: "d-never", stage: "NEW" }, { id: "d-won", stage: "WON" }, { id: "d-lost", stage: "LOST" }, { id: "d-retracted", stage: "NEW" }],
    cases: [{ id: "c-old" }, { id: "c-edge" }, { id: "c-never" }],
  }));
  const stale = all(r).filter((g) => g.type === "stale").map((g) => `${g.record.kind}:${g.record.id}:${g.never ? "never" : g.days}`).sort();
  assert.deepEqual(stale, ["case:c-never:never", "case:c-old:15", "deal:d-never:never", "deal:d-old:21", "deal:d-retracted:never"]);
  assert.equal(r.deals_check, "ok");
});

test("stale: a deal list that Twenty could not give skips the deal check and says so; prep cases are still checked", () => {
  const r = reconcile(input({ deals: null, cases: [{ id: "c-never" }] }));
  assert.equal(r.deals_check, "skipped");
  assert.deepEqual(all(r).map((g) => `${g.record.kind}:${g.record.id}`), ["case:c-never"]);
});

test("unmatched_person: a lost Twenty id, an unknown name and an ambiguous name are found; a known id and an exact name are not; one gap per event", () => {
  const p = pool("Test Person One", "Test Person Two", "Anders Testmoen", "Anders Testmoen");
  const events = [
    ev({ deal_id: "d1", ts: ago(1), people: [{ twenty_id: UUID1, name_as_typed: "Anyone" }] }),
    ev({ deal_id: "d1", ts: ago(1), people: [{ twenty_id: UUID2, name_as_typed: "Gone Person" }, { twenty_id: null, name_as_typed: "Also Missing Person" }] }),
    ev({ deal_id: "d1", ts: ago(1), people: [{ twenty_id: null, name_as_typed: "Test Person One" }] }),
    ev({ deal_id: "d1", ts: ago(1), people: [{ twenty_id: null, name_as_typed: "Zzyzx Nobody" }] }),
    ev({ deal_id: "d1", ts: ago(1), people: [{ twenty_id: null, name_as_typed: "Anders Testmoen" }] }),
  ];
  const r = reconcile(input({ events, pool: p, deals: [{ id: "d1", stage: "NEW" }] }));
  const found = all(r).filter((g) => g.type === "unmatched_person").map((g) => g.event_id).sort();
  assert.deepEqual(found, [events[1].event_id, events[3].event_id, events[4].event_id].sort());
  assert.equal(r.people_check, "ok");
});

test("unmatched_person: a retracted event is not checked", () => {
  const bad = ev({ deal_id: "d1", ts: ago(1), people: [{ twenty_id: UUID2, name_as_typed: "Gone Person" }] });
  const r = reconcile(input({ events: [bad, ev({ deal_id: "d1", kind: "retraction", supersedes: bad.event_id, ts: ago(0) })], deals: [] }));
  assert.equal(all(r).length, 0);
});

test("people_check is skipped when Twenty people are unavailable or truncated: no unmatched_person gaps at all", () => {
  const events = [ev({ deal_id: "d1", ts: ago(1), people: [{ twenty_id: UUID2, name_as_typed: "Gone Person" }] }), ev({ deal_id: "d1", ts: ago(1), people: [{ twenty_id: null, name_as_typed: "Zzyzx Nobody" }] })];
  for (const people of [null, { ids: new Set<string>(), truncated: true }]) {
    const r = reconcile(input({ events, people, deals: [{ id: "d1", stage: "NEW" }] }));
    assert.equal(r.people_check, "skipped");
    assert.equal(all(r).filter((g) => g.type === "unmatched_person").length, 0);
  }
});

test("lapsed_caution: found inside the window; not found when open, superseded, retracted or lapsed longer ago than the window", () => {
  const c = (d: number, extra: Partial<CaseEvent> = {}) => ev({ deal_id: "d1", kind: "caution", ts: ago(60), expires_at: d >= 0 ? ago(d) : ahead(-d), caution_owner: "Owner", ...extra });
  const lapsed = c(5);
  const open = c(-10);
  const old = c(45);
  const replaced = c(8);
  const renewal = c(-20, { supersedes: replaced.event_id });
  const withdrawn = c(3);
  const retraction = ev({ deal_id: "d1", kind: "retraction", supersedes: withdrawn.event_id, ts: ago(1) });
  const r = reconcile(input({ events: [lapsed, open, old, replaced, renewal, withdrawn, retraction], deals: [{ id: "d1", stage: "NEW" }] }));
  const found = all(r).filter((g) => g.type === "lapsed_caution");
  assert.deepEqual(found.map((g) => [g.event_id, g.days]), [[lapsed.event_id, 5]]);
});

test("a retracted renewal replaces nothing, so the old caution is lapsed again", () => {
  const old = ev({ deal_id: "d1", kind: "caution", ts: ago(60), expires_at: ago(4), caution_owner: "Owner" });
  const renewal = ev({ deal_id: "d1", kind: "caution", ts: ago(5), expires_at: ahead(30), caution_owner: "Owner", supersedes: old.event_id });
  const retraction = ev({ deal_id: "d1", kind: "retraction", supersedes: renewal.event_id, ts: ago(1) });
  const r = reconcile(input({ events: [old, renewal, retraction], deals: [{ id: "d1", stage: "NEW" }] }));
  assert.deepEqual(all(r).filter((g) => g.type === "lapsed_caution").map((g) => g.event_id), [old.event_id]);
});

test("attribution: the owning bot, else the latest writer, else nobody; a bot that is not bound is never named", () => {
  const events = [
    ev({ deal_id: "d-owned", ts: ago(30), actor: { bot_id: B.id, owner_id: "u" } }),
    ev({ deal_id: "d-written", ts: ago(40), actor: { bot_id: A.id, owner_id: "u" } }),
    ev({ deal_id: "d-written", ts: ago(20), actor: { bot_id: B.id, owner_id: "u" } }),
    ev({ deal_id: "d-gone", ts: ago(20), actor: { bot_id: "bot_retired", owner_id: "u" } }),
    ev({ case_id: "c-owned", ts: ago(30), actor: { bot_id: B.id, owner_id: "u" } }),
  ];
  const r = reconcile(input({
    events,
    deals: ["d-owned", "d-written", "d-gone", "d-none"].map((id) => ({ id, stage: "NEW" })),
    cases: [{ id: "c-owned" }],
    dealOwners: new Map([["d-owned", A.id], ["d-gone", "bot_retired"]]),
    caseOwners: new Map([["c-owned", A.id]]),
  }));
  const who = Object.fromEntries(all(r).map((g) => [g.record.id, g.bot_id]));
  assert.deepEqual(who, { "d-owned": A.id, "d-written": B.id, "d-gone": null, "d-none": null, "c-owned": A.id });
  assert.deepEqual(r.groups.map((g) => g.bot?.id ?? null), [B.id, A.id, null], "groups are sorted by bot label, unowned last");
  assert.deepEqual(r.groups[2].bot, null);
  assert.deepEqual(r.groups[1].counts, { stale: 2, unmatched_person: 0, lapsed_caution: 0, pin_due: 0 });
});

test("the digest ignores day counts and order, and changes when a gap appears; gaps per group are capped with a count of the rest", () => {
  const deals = Array.from({ length: GAPS_PER_GROUP + 7 }, (_, i) => ({ id: `d${String(i).padStart(3, "0")}`, stage: "NEW" }));
  const first = reconcile(input({ deals }));
  assert.equal(first.groups.length, 1);
  assert.equal(first.groups[0].gaps.length, GAPS_PER_GROUP);
  assert.equal(first.groups[0].more, 7);
  assert.equal(first.groups[0].counts.stale, GAPS_PER_GROUP + 7);
  const later = reconcile(input({ deals: [...deals].reverse(), nowMs: NOW + 3 * DAY }));
  assert.equal(later.groups[0].digest, first.groups[0].digest);
  const oneMore = reconcile(input({ deals: [...deals, { id: "d-extra", stage: "NEW" }] }));
  assert.notEqual(oneMore.groups[0].digest, first.groups[0].digest);
  assert.match(first.groups[0].digest, /^[0-9a-f]{64}$/);
  const g = first.groups[0].gaps;
  assert.equal(digestOf(g), digestOf([...g].reverse()));
});

test("a day count that grows does not change the digest of a stale gap", () => {
  const e = ev({ deal_id: "d1", ts: ago(20) });
  const a = reconcile(input({ events: [e], deals: [{ id: "d1", stage: "NEW" }] }));
  const b = reconcile(input({ events: [e], deals: [{ id: "d1", stage: "NEW" }], nowMs: NOW + 5 * DAY }));
  assert.notEqual(a.groups[0].gaps[0].days, b.groups[0].gaps[0].days);
  assert.equal(a.groups[0].digest, b.groups[0].digest);
});

test("no gaps, no groups", () => {
  const r = reconcile(input({ events: [ev({ deal_id: "d1", ts: ago(1) })], deals: [{ id: "d1", stage: "NEW" }] }));
  assert.deepEqual(r.groups, []);
});

test("shouldPost: first time, changed digest and an old post are due; the same digest inside the window and a group with no gaps are not", () => {
  const last = { digest: "a".repeat(64), posted_at: ago(2) };
  assert.equal(shouldPost(3, "a".repeat(64), null, NOW, 7), true);
  assert.equal(shouldPost(3, "b".repeat(64), last, NOW, 7), true);
  assert.equal(shouldPost(3, "a".repeat(64), last, NOW, 7), false);
  assert.equal(shouldPost(3, "a".repeat(64), { ...last, posted_at: ago(8) }, NOW, 7), true);
  assert.equal(shouldPost(0, "a".repeat(64), null, NOW, 7), false);
  assert.equal(shouldPost(0, "c".repeat(64), last, NOW, 7), false, "a group that dropped to zero posts nothing");
});

test("pin_due: an unpinned digest source past the due days is a gap; young, pinned, other sources, retractions, withdrawn and erased rows are not; backfill is due at once", () => {
  const needs = (s: string) => /(^|[\\/])digests?[\\/]/i.test(s);
  const young = ev({ deal_id: "d-pin", ts: ago(59), source: "digests/young.md" });
  const old = ev({ deal_id: "d-pin", ts: ago(61), source: "digests/old.md" });
  const pinned = ev({ deal_id: "d-pin", ts: ago(90), source: "digests/pinned.md" });
  const other = ev({ deal_id: "d-pin", ts: ago(90), source: "gmail:other000" });
  const history = ev({ case_id: "c-pin", ts: ago(2), source: "C:\\directory\\Digests\\history.md", provenance: "backfill" });
  const gone = ev({ deal_id: "d-pin", ts: ago(80), source: "digests/withdrawn.md" });
  const retraction = ev({ deal_id: "d-pin", kind: "retraction", supersedes: gone.event_id, ts: ago(70), source: "digests/retraction.md" });
  const erased = ev({ deal_id: "d-pin", ts: ago(100), source: "erased:evt_gone0000", summary: "[erased on request]" });
  const events = [young, old, pinned, other, history, gone, retraction, erased];
  const r = reconcile(input({ events, pins: { dueDays: 60, needs, pinned: new Set([pinned.event_id]) } }));
  const found = all(r).filter((g) => g.type === "pin_due");
  assert.deepEqual(found.map((g) => g.event_id).sort(), [old.event_id, history.event_id].sort());
  assert.deepEqual(found.find((g) => g.event_id === old.event_id)!.record, { kind: "deal", id: "d-pin" });
  assert.equal(found.find((g) => g.event_id === old.event_id)!.days, 61);
  assert.equal(found.find((g) => g.event_id === history.event_id)!.days, undefined, "a backfilled step has no age to show");
  assert.deepEqual(found.find((g) => g.event_id === history.event_id)!.record, { kind: "case", id: "c-pin" });
  assert.equal(r.groups.reduce((n, g) => n + g.counts.pin_due, 0), 2);
  assert.ok(!JSON.stringify(r).includes("digests"), "a gap never carries the source");
  const none = reconcile(input({ events }));
  assert.equal(all(none).filter((g) => g.type === "pin_due").length, 0, "without pin settings there is no pin check");
  const before = digestOf(all(r));
  const after = digestOf(all(reconcile(input({ events, pins: { dueDays: 60, needs, pinned: new Set([pinned.event_id, old.event_id]) } }))));
  assert.notEqual(before, after, "pinning one changes the digest");
});

test("unmatched_person: an erased step never makes a gap, even when another person on it is unknown", () => {
  const erased = ev({ deal_id: "d1", ts: ago(1), source: "erased:evt_gone0000", summary: "[erased on request]", people: [{ twenty_id: UUID2, name_as_typed: "Gone Person" }] });
  const live = ev({ deal_id: "d1", ts: ago(1), people: [{ twenty_id: UUID2, name_as_typed: "Gone Person" }] });
  const r = reconcile(input({ events: [erased, live], deals: [{ id: "d1", stage: "NEW" }] }));
  assert.deepEqual(all(r).filter((g) => g.type === "unmatched_person").map((g) => g.event_id), [live.event_id]);
});
