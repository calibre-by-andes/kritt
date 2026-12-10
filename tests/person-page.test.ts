// The derived person page: pure rendering of one lookup result. Fictional names only.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import test from "node:test";
import type { CaseEvent } from "../src/case-events-store.ts";
import type { LookupResult, PersonHit } from "../src/person-lookup.ts";
import { CASE_TIMELINE_MAX, caseTimeline, renderCasePage, renderLookup, renderPersonPage } from "../src/person-page.ts";

const DEAL = "d0000000-0000-4000-8000-000000000001";
const CASE = "case_Abc123";
const hit = (extra: Partial<PersonHit> = {}): PersonHit => ({
  name: "Sigbjørn Vollan", org: "Fjordvik Kraft", role: "Head of operations", twenty_id: "11111111-1111-4111-8111-111111111111", confidence: 1, sources: ["twenty", "event"],
  last_contact: { event_id: "evt_1", ts: "2026-11-18T14:00:00.000Z", kind: "call", summary: "Call about the budget cycle", source: "https://example.com/notes/42", provenance: "live", deal_id: DEAL, case_id: null },
  recent: [{ event_id: "evt_1", ts: "2026-11-18T14:00:00.000Z", kind: "call", summary: "Call about the budget cycle", source: "https://example.com/notes/42", provenance: "live", deal_id: DEAL, case_id: null }, { event_id: "evt_0", ts: "2026-10-02T09:00:00.000Z", kind: "email", summary: "Recovered intro", source: "gmail:a1b2c3d4e5f6", provenance: "backfill", deal_id: null, case_id: CASE }],
  open_cautions: [{ event_id: "evt_c", ts: "2026-11-10T09:00:00.000Z", summary: "Commercial hold until the board has met", source: "file:holds/hold.md", expires_at: "2026-12-31T00:00:00.000Z", caution_owner: "Domain lead", deal_id: DEAL, case_id: null, applies_to: "person" }],
  deals: [{ deal_id: DEAL, name: "Fjordvik renewal" }], cases: [{ case_id: CASE, title: "Prep for Fjordvik" }], retracted: 0, ...extra,
});
const result = (status: LookupResult["status"], candidates: PersonHit[]): LookupResult => ({ query: "Sigbjorn", workspace: "summit", status, ambiguous: status === "ambiguous", confidence: candidates[0]?.confidence ?? 0, candidates, sources: { twenty: "ok", stakeholders: 0, events: 2 }, note: "n" });

test("a person page has role, organisation, last contact with its source, cautions with owner and expiry, recent steps and links", () => {
  const page = renderPersonPage(hit(), "summit");
  assert.match(page, /^# Sigbjørn Vollan\n\nHead of operations, Fjordvik Kraft/);
  assert.match(page, /## Last contact\n\n- 2026-11-18 call on deal \[Fjordvik renewal\]\(\/case\/summit\/d0000000-0000-4000-8000-000000000001\): Call about the budget cycle \(source `https:\/\/example.com\/notes\/42`\)/);
  assert.match(page, /\*\*Until 2026-12-31\*\* \(owner Domain lead\): Commercial hold until the board has met \(source `file:holds\/hold.md`\)/);
  assert.match(page, /2026-10-02 email on case \[Prep for Fjordvik\]\(\/prep\/case_Abc123\): Recovered intro \(source `gmail:a1b2c3d4e5f6`\) \(recovered from older material\)/);
  assert.match(page, /## Open threads\n\n- Deal \[Fjordvik renewal\]\(\/case\/summit\/.*\)\n- Prep case \[Prep for Fjordvik\]\(\/prep\/case_Abc123\)/);
  assert.match(page, /Twenty id `11111111-1111-4111-8111-111111111111`/);
});

test("a page with nothing recorded says so, and a person with no Twenty match is marked", () => {
  const page = renderPersonPage(hit({ twenty_id: null, org: null, role: null, last_contact: null, recent: [], open_cautions: [], deals: [], cases: [], sources: ["event"] }), "summit");
  assert.match(page, /Role and organisation not recorded\./);
  assert.match(page, /Not matched to a Twenty person yet\./);
  assert.match(page, /## Last contact\n\n- None recorded\./);
  assert.match(page, /## Cautions\n\n- None open\./);
  assert.match(page, /## Open threads\n\n- None\./);
});

test("text from events cannot add markup, links or lines to the page", () => {
  const page = renderPersonPage(hit({ name: "Eve <b>Hack</b>", last_contact: { ...hit().last_contact!, summary: "[click](http://evil.example)\n# Heading `code` **bold**" } }), "summit");
  assert.doesNotMatch(page, /(^|[^\\])\]\(http:\/\/evil/, "the bracket is escaped, so it is text and not a link");
  assert.doesNotMatch(page, /<b>/);
  assert.doesNotMatch(page, /\n# Heading/);
  assert.ok(page.includes("\\[click\\]"), "the brackets are escaped");
});

test("renderLookup: a clear match is the page, an ambiguous result is the list to choose from, none is a plain no", () => {
  assert.match(renderLookup(result("match", [hit()])), /^# Sigbjørn Vollan/);
  const ambiguous = renderLookup(result("ambiguous", [hit(), hit({ name: "Sigbjørn Haug", org: "Nordlys Bygg", role: null, twenty_id: "22222222-2222-4222-8222-222222222222", last_contact: null, confidence: 0.9 })]));
  assert.match(ambiguous, /^Several people could be meant by "Sigbjorn" in the summit workspace\. Ask which one:/);
  assert.match(ambiguous, /1\. \*\*Sigbjørn Vollan\*\*, Fjordvik Kraft \(Head of operations\): match 1\.00, last contact 2026-11-18, id `11111111`/);
  assert.match(ambiguous, /2\. \*\*Sigbjørn Haug\*\*, Nordlys Bygg: match 0\.90, no contact recorded, id `22222222`/);
  assert.match(renderLookup(result("none", [])), /^No match for "Sigbjorn" in the summit workspace\./);
});

// ---- the case page ----

let seq = 0;
const ev = (e: Partial<CaseEvent> & { ts: string }): CaseEvent => ({
  event_id: `evt_${String(++seq).padStart(6, "0")}`, key: `k${seq}`, schema: 1, workspace: "summit", deal_id: DEAL, case_id: null, kind: "email", actor: { bot_id: "bot_t", owner_id: "own_t" }, people: [],
  summary: "A step", source: `gmail:s${String(seq).padStart(11, "0")}`, provenance: "live", expires_at: null, caution_owner: null, supersedes: null, ...e,
});
const NOW = Date.parse("2026-11-21T10:00:00Z");

test("caseTimeline: visible steps of one deal, newest first, with people as typed; other deals and cases are left out", () => {
  const a = ev({ ts: "2026-11-10T09:00:00.000Z", summary: "Sent the intro", people: [{ twenty_id: null, name_as_typed: "Test Person One" }] });
  const b = ev({ ts: "2026-11-18T09:00:00.000Z", kind: "call", summary: "Call about timing", people: [{ twenty_id: null, name_as_typed: "Test Person Two" }, { twenty_id: null, name_as_typed: "Test Person One" }] });
  const elsewhere = ev({ ts: "2026-11-19T09:00:00.000Z", deal_id: "d0000000-0000-4000-8000-000000000002", summary: "Another deal" });
  const prep = ev({ ts: "2026-11-19T09:00:00.000Z", deal_id: null, case_id: CASE, summary: "A prep case step" });
  const v = caseTimeline([a, b, elsewhere, prep], { deal_id: DEAL }, NOW);
  assert.deepEqual(v.events.map((e) => e.summary), ["Call about timing", "Sent the intro"]);
  assert.deepEqual([v.steps, v.retracted, v.people], [2, 0, ["Test Person Two", "Test Person One"]]);
  assert.deepEqual(caseTimeline([a, b, elsewhere, prep], { case_id: CASE }, NOW).events.map((e) => e.summary), ["A prep case step"]);
});

test("caseTimeline: a retracted step and its retraction row appear only as a count; open cautions are not expired, superseded or withdrawn", () => {
  const wrong = ev({ ts: "2026-11-11T09:00:00.000Z", summary: "SECRET-WRONG-STEP" });
  const retraction = ev({ ts: "2026-11-12T09:00:00.000Z", kind: "retraction", supersedes: wrong.event_id, summary: "Never happened" });
  const old = ev({ ts: "2026-11-01T09:00:00.000Z", kind: "caution", summary: "Old hold", expires_at: "2026-12-31T00:00:00.000Z", caution_owner: "Domain lead" });
  const renewed = ev({ ts: "2026-11-05T09:00:00.000Z", kind: "caution", summary: "Renewed hold", expires_at: "2027-01-31T00:00:00.000Z", caution_owner: "Domain lead", supersedes: old.event_id });
  const lapsed = ev({ ts: "2026-10-01T09:00:00.000Z", kind: "caution", summary: "Lapsed hold", expires_at: "2026-11-01T00:00:00.000Z", caution_owner: "Domain lead" });
  const v = caseTimeline([wrong, retraction, old, renewed, lapsed], { deal_id: DEAL }, NOW);
  assert.equal(v.retracted, 1);
  assert.deepEqual(v.open_cautions.map((c) => c.summary), ["Renewed hold"]);
  const page = renderCasePage(v, "summit", "Fjordvik renewal");
  assert.doesNotMatch(page, /SECRET-WRONG-STEP|Never happened/);
  assert.match(page, /retracted: 1 \(logged in error and withdrawn; left out below\)/);
  assert.match(page, /\*\*Until 2027-01-31\*\* \(owner Domain lead\): Renewed hold/);
});

test("caseTimeline: capped at 50, newest first, and the page says how many older steps are not shown", () => {
  const many = Array.from({ length: 60 }, (_, i) => ev({ ts: new Date(Date.parse("2026-09-01T00:00:00Z") + i * 3_600_000).toISOString(), summary: `Step ${i}` }));
  const v = caseTimeline(many, { deal_id: DEAL }, NOW);
  assert.deepEqual([v.events.length, v.steps, v.events[0].summary, v.events[CASE_TIMELINE_MAX - 1].summary], [CASE_TIMELINE_MAX, 60, "Step 59", "Step 10"]);
  assert.match(renderCasePage(v, "summit", null), /- 10 older steps are not shown\./);
});

test("renderCasePage: title from the directory or the id, date, kind, summary, source as code, people as typed, recovered steps marked", () => {
  const v = caseTimeline([ev({ ts: "2026-10-02T09:00:00.000Z", summary: "Recovered intro", provenance: "backfill", people: [{ twenty_id: null, name_as_typed: "Test Person One" }] }), ev({ ts: "2026-11-18T14:00:00.000Z", kind: "call", summary: "Call about the budget cycle", source: "https://example.com/notes/42" })], { deal_id: DEAL }, NOW);
  const named = renderCasePage(v, "summit", "Fjordvik renewal");
  assert.match(named, /^# Fjordvik renewal\n\nDeal \[Fjordvik renewal\]\(\/case\/summit\/d0000000-0000-4000-8000-000000000001\) in the summit workspace\. 2 steps recorded\./);
  assert.match(named, /- 2026-11-18 call: Call about the budget cycle \(source `https:\/\/example.com\/notes\/42`\)\n- 2026-10-02 email: Recovered intro \(source `gmail:s\d+`\) with Test Person One \(recovered from older material\)/);
  assert.match(named, /## People involved\n\n- Test Person One/);
  assert.match(renderCasePage(v, "summit", null), new RegExp(`^# ${DEAL}`), "without a name the id is the title");
  const prep = renderCasePage(caseTimeline([ev({ ts: "2026-11-01T00:00:00.000Z", deal_id: null, case_id: CASE })], { case_id: CASE }, NOW), "summit", "Prep for Fjordvik");
  assert.match(prep, /Case \[Prep for Fjordvik\]\(\/prep\/case_Abc123\) in the summit workspace/);
});

test("renderCasePage: nothing recorded says so; text from events cannot add markup, links or lines", () => {
  const empty = renderCasePage(caseTimeline([], { deal_id: DEAL }, NOW), "summit", null);
  assert.match(empty, /0 steps recorded\./);
  assert.match(empty, /## Open cautions\n\n- None open\./);
  assert.match(empty, /## Timeline\n\n- No steps are recorded for this yet\./);
  assert.match(empty, /## People involved\n\n- None named\./);
  const bad = renderCasePage(caseTimeline([ev({ ts: "2026-11-01T00:00:00.000Z", summary: "[click](http://evil.example)\n# Heading `code` **bold**", people: [{ twenty_id: null, name_as_typed: "Eve <b>Hack</b>" }] })], { deal_id: DEAL }, NOW), "summit", "A <i>title</i>");
  assert.doesNotMatch(bad, /(^|[^\\])\]\(http:\/\/evil/);
  assert.doesNotMatch(bad, /<b>|<i>/);
  assert.doesNotMatch(bad, /\n# Heading/);
});
