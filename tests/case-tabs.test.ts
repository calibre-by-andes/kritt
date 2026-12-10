// The Case page's pure helpers: which tab a hash opens, the one merged people list, the meeting records and the board record parts.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { attendeesOf, crmNotes, groupOf, hashFor, liveShares, mergePeople, meetingRecords, nameKey, notesOf, tabFromHash, TAB_GROUPS, TABS, researchNeedsAttention } from "../web/case-tabs.js";

test("Signals flags an approval or an unseen completed research run", () => {
  assert.equal(TABS.find(([key])=>key==="signals")?.[1],"Signals");
  assert.equal(researchNeedsAttention({id:"request",state:"awaiting_approval"},"request"),true);
  assert.equal(researchNeedsAttention({id:"result",state:"done"}),true);
  assert.equal(researchNeedsAttention({id:"result",state:"done"},"result"),false);
  for(const state of ["queued","running","failed","capped","cancelled","declined"])assert.equal(researchNeedsAttention({id:"run",state}),false);
  assert.equal(researchNeedsAttention(null),false);
});

test("tabFromHash: four tabs, hash decides, anything else is the Business case", () => {
  assert.deepEqual(TABS.map(([k]) => k), ["business", "meetings", "people", "prep", "workstreams", "history","signals"]);
  assert.equal(tabFromHash("#signals"),"signals");
  assert.equal(groupOf("signals"),"prepare");
  for (const t of ["business", "meetings", "people", "prep"]) assert.equal(tabFromHash(`#${t}`), t);
  assert.equal(tabFromHash(""), "business");
  assert.equal(tabFromHash("#lv-power"), "business", "a level anchor sits in the Business case");
  assert.equal(tabFromHash("#bogus"), "business");
  assert.equal(tabFromHash("#PREP"), "business");
  assert.equal(hashFor("prep"), "#prep");
  assert.equal(hashFor("nope"), "#business");
});

test("nameKey: case, accents and punctuation do not split a person", () => {
  assert.equal(nameKey("  Anna  Berg "), nameKey("anna berg"));
  assert.equal(nameKey("Zoë O'Neil"), nameKey("zoe o neil"));
  assert.equal(nameKey(""), "");
});

test("mergePeople: one list, matched by name, each entry says where it was seen", () => {
  const people = mergePeople({
    bcPeople: [{ name: "Anna Berg", title: "CEO", roles: ["Decision maker"], cares_about: "Cloud exit", status: "confirmed", layers: ["power"] }],
    prepPeople: [
      { name: "anna berg", role: "Chief executive", powers: ["decision_maker", "sponsor"], cares_about: ["Cloud exit", "Cost"], objections: ["Timing"] },
      { name: "Ola Nord", role: "CTO", powers: ["influencer"], cares_about: ["Uptime"], objections: [] },
    ],
    crmPeople: [
      { name: "Anna Berg", job_title: "CEO", url: "https://t/p/1", point_of_contact: true, meetings: 2, notes: [{ topic: "Power", note: "Signs off" }] },
      { name: "Kari Sør", job_title: "CFO", url: "https://t/p/2", point_of_contact: false, meetings: 0, notes: [] },
    ],
  });
  assert.deepEqual(people.map((p) => p.name), ["Anna Berg", "Ola Nord", "Kari Sør"]);
  const [anna, ola, kari] = people;
  assert.deepEqual(anna.sources, ["Business case", "Prep", "Twenty"]);
  assert.equal(anna.title, "CEO", "the first source with a title wins");
  assert.deepEqual(anna.roles, ["Decision maker", "Sponsor"], "roles merge without repeats");
  assert.deepEqual(anna.cares, ["Cloud exit", "Cost"]);
  assert.deepEqual(anna.objections, ["Timing"]);
  assert.equal(anna.status, "confirmed");
  assert.equal(anna.point_of_contact, true);
  assert.equal(anna.meetings, 2);
  assert.equal(anna.url, "https://t/p/1");
  assert.deepEqual(ola.sources, ["Prep"]);
  assert.deepEqual(ola.roles, ["Influencer"]);
  assert.deepEqual(kari.sources, ["Twenty"]);
});

test("mergePeople: empty and nameless input is safe", () => {
  assert.deepEqual(mergePeople(), []);
  assert.deepEqual(mergePeople({ bcPeople: [{ name: "" }, { name: "  " }] }), []);
});

test("meetingRecords: numbered oldest first, joined to Twenty's timeline by board id; notes stay apart", () => {
  const meetings = [{ board_id: "b1", name: "Kickoff", date: "2026-10-01", held: true, added: [] }, { board_id: "b2", name: "Review", date: "2026-11-01", held: false, added: [] }];
  const crm = { timeline: [
    { kind: "kritt", board_id: "b2", length_min: 0, planned_min: 30, topics_covered: [{ title: "Value" }] },
    { kind: "note", id: "n1", title: "Call" },
  ] };
  const recs = meetingRecords(meetings, crm);
  assert.deepEqual(recs.map((r) => [r.no, r.board_id, r.planned_min, r.topics]), [[1, "b1", 0, []], [2, "b2", 30, ["Value"]]]);
  assert.equal(crmNotes(crm).length, 1);
  assert.equal(meetingRecords(meetings, null).length, 2, "Twenty did not answer");
  assert.deepEqual(crmNotes(null), []);
});

test("attendeesOf: seller labels with side, else distinct speakers", () => {
  assert.deepEqual(attendeesOf({ sessions: [{ speakers: [{ id: "a", label: "Anna", side: "client" }, { id: "b", label: "You", side: "" }] }] }), ["Anna (client)", "You"]);
  assert.deepEqual(attendeesOf({ sessions: [{ speakers: [] }], segments: [{ speaker: "client-1" }, { speaker: "seller" }, { speaker: "client-1" }] }), ["client-1", "seller"]);
  assert.deepEqual(attendeesOf(null), []);
});

test("liveShares: revoked and expired links are left out, the rest are full URLs", () => {
  const now = Date.parse("2026-11-17T00:00:00Z");
  const out = liveShares([
    { id: "1", mode: "live", revoked: false, expires_at: null, path: "/c/aaa" },
    { id: "2", mode: "live", revoked: true, expires_at: null, path: "/c/bbb" },
    { id: "3", mode: "snapshot", revoked: false, expires_at: "2026-11-01T00:00:00Z", path: "/c/ccc" },
    { id: "4", mode: "snapshot", revoked: false, expires_at: "2026-12-01T00:00:00Z", path: "/c/ddd" },
  ], "https://k.example", now);
  assert.deepEqual(out.map((s) => s.url), ["https://k.example/c/aaa", "https://k.example/c/ddd"]);
});

test("notesOf: active items by field title, internal notes first", () => {
  const out = notesOf({
    field_meta: [{ field: "objective", title: "Objective" }, { field: "internal_notes", title: "Internal notes" }],
    items: [
      { field: "objective", text: "Exit the cloud", status: "active" },
      { field: "internal_notes", text: "Call back Friday", status: "active" },
      { field: "objective", text: "Old", status: "retracted" },
      { field: "problems", text: "", status: "active" },
    ],
  });
  assert.deepEqual(out.map((g) => [g.title, g.items]), [["Internal notes", ["Call back Friday"]], ["Objective", ["Exit the cloud"]]]);
});

test("tab groups: Prepare, Meet, Deliver, Close hold every tab exactly once", () => {
  assert.deepEqual(TAB_GROUPS.map(([g]) => g), ["prepare", "meet", "deliver", "close"]);
  const grouped = TAB_GROUPS.flatMap(([, , tabs]) => tabs);
  assert.deepEqual([...grouped].sort(), TABS.map(([k]) => k).sort());
  assert.equal(new Set(grouped).size, grouped.length);
  assert.equal(groupOf("prep"), "prepare");
  assert.equal(groupOf("workstreams"), "deliver");
  assert.equal(groupOf("business"), "close");
  assert.equal(groupOf("nonsense"), "close");
});
