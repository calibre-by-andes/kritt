// Workshop mode, the projection: projectCase is an allowlist, nothing private leaks, method terms and prices stay off the
// screen, the seller's Hide / Pause / Blank hold, and the workshop template scales to the slot.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { LIVE_SCHEMA } from "../src/live-store.ts";
import { emptyBusinessCase, type BusinessCase } from "../src/business-case-model.ts";
import { assertPresentSafe, hasPrice, itemsOf, PRESENT_PHASES, presentWords, projectCase, withoutHidden } from "../src/case-present.ts";
import { clockPhase, PresentStore } from "../src/present-state.ts";
import { containsMethodTerm } from "../src/domain.ts";
import { MEETING_TYPES, scalePhases, TEMPLATES, defaultSlotFor } from "../web/phase-templates.js";
import { presentHtml } from "../web/present-view.js";
import { allText, M, seeded } from "./present-fixture.ts";

// ---------- the allowlist ----------

test("projectCase shows the objective, priorities, rows, metrics and plan with solid confirmed items and dashed drafts", () => {
  const v = projectCase(seeded(), { language: "en", mode: "snapshot" });
  assert.equal(v.sections.map((s) => s.id).join(), PRESENT_PHASES.join());
  const byPhase = Object.fromEntries(v.sections.map((s) => [s.id, s.groups.flatMap((g) => g.items)]));
  assert.deepEqual(byPhase.objective.map((i) => [i.text, i.state]), [["Grow revenue by 9%", "confirmed"]]);
  assert.deepEqual(byPhase.objective[0].facts, [{ label: "Measure", value: "Revenue growth, 3% to 9%, by 2027" }]);
  assert.deepEqual(byPhase.priorities.map((i) => [i.text, i.state]), [["ERP migration", "confirmed"], ["Customer onboarding", "draft"]]);
  assert.deepEqual(byPhase.challenges.map((i) => [i.text, i.state]), [["Programme is behind schedule", "confirmed"], ["Migration to S/4", "draft"]]);
  const initiative = byPhase.challenges[1];
  assert.deepEqual(initiative.facts.map((f) => f.label), ["Milestone", "Owner"]);
  assert.equal(initiative.facts[0].value, "Present state to leadership, 2026-05-28");
  assert.deepEqual(byPhase.value.map((i) => i.text), ["Onboarding time"], "the contradicted metric is gone");
  assert.equal(byPhase.value[0].facts[0].value, "12 weeks → 6 weeks");
  assert.deepEqual(byPhase.plan.map((i) => [i.text, i.state]), [["Workshop on integration", "confirmed"], ["Pilot in January", "draft"]]);
  assert.equal(v.labels.draft, "Draft – is this right?");
});

test("projectCase leaves unknown items out and a missing case gives an empty view", () => {
  const bc = emptyBusinessCase();
  const v = projectCase(bc, { mode: "snapshot" });
  assert.ok(v.sections.every((s) => s.groups.length === 0));
  assert.equal(projectCase(null).sections.length, 0);
});

test("the live view holds one phase only, with its place in the order", () => {
  const v = projectCase(seeded(), { language: "en", phase: "value" });
  assert.deepEqual(v.sections.map((s) => s.id), ["value"]);
  assert.deepEqual(v.phase, { id: "value", index: 3, total: 5 });
  assert.equal(projectCase(seeded(), { phase: "value", mode: "snapshot" }).phase, null, "a snapshot holds every phase");
});

test("leak test: no marker from any never-shown field appears, in any phase, language or rendering", () => {
  for (const language of ["en", "nb"]) {
    const bc = seeded();
    const all = projectCase(bc, { language, mode: "snapshot" });
    const text = allText(all) + presentHtml(all) + allText(itemsOf(bc, language, new Set()));
    assert.ok(!text.includes("LEAK_"), `a marker leaked (${language}): ${text.match(/LEAK_\w+/)?.[0]}`);
    for (const phase of PRESENT_PHASES) assert.ok(!allText(projectCase(bc, { language, phase })).includes("LEAK_"), `${phase} ${language}`);
    assertPresentSafe(all);
  }
});

test("leak test: the projection reads only named fields, so a field added to the case later stays private", () => {
  const bc = seeded() as unknown as Record<string, unknown>;
  bc.secret_plan = M("newtopfield");
  (bc.corporate_objective as Record<string, unknown>).internal_note = M("newleaffield");
  (bc.rows as Record<string, unknown>[])[0].new_row_field = M("newrowfield");
  (bc.mission_critical_priorities as Record<string, unknown>[])[0].coach_hint = M("newmcpfield");
  const text = allText(projectCase(bc as unknown as BusinessCase, { mode: "snapshot" }));
  assert.ok(!text.includes("LEAK_"));
  assert.ok(!text.includes("speaker"), "no speaker key in the output");
});

test("assertPresentSafe rejects a forbidden key, a method term and a price", () => {
  assert.throws(() => assertPresentSafe({ speaker: "Anna" }));
  assert.throws(() => assertPresentSafe({ a: [{ quote: "x" }] }));
  assert.throws(() => assertPresentSafe({ text: "Our VisionMatch score" }));
  assert.throws(() => assertPresentSafe({ text: "Costs NOK 5 000 000" }));
  assertPresentSafe({ text: "Grow revenue by 9%" });
});

// ---------- method terms and prices ----------

test("every label the room can read is free of method terms, in both languages", () => {
  for (const lang of ["en", "nb"]) {
    const w = presentWords(lang);
    const strings = [...Object.values(w.headings), ...Object.values(w.facts), ...Object.values(w.labels), w.together];
    for (const s of strings) assert.ok(!containsMethodTerm(s) && !hasPrice(s), `${lang}: ${s}`);
  }
  assert.equal(projectCase(seeded(), { language: "nb" }).labels.draft, "Utkast – stemmer dette?");
  assert.equal(projectCase(seeded(), { language: "sv" }).labels.draft, "Draft – is this right?", "other languages fall back to English");
});

test("items and facts with a method term are dropped", () => {
  const bc = seeded();
  bc.corporate_objective.text = "Improve the VisionMatch score";
  bc.mission_critical_priorities[0].name = "Win the power struggle";
  bc.rows[0].initiative.owner = "Qualified unit";
  const v = projectCase(bc, { mode: "snapshot" });
  const texts = v.sections.flatMap((s) => s.groups.flatMap((g) => g.items.flatMap((i) => [i.text, ...i.facts.map((f) => f.value)])));
  assert.ok(!texts.some((t) => containsMethodTerm(t)));
  assert.ok(!texts.includes("Improve the VisionMatch score"));
  assert.ok(!texts.includes("Win the power struggle"));
  assert.ok(!texts.includes("Qualified unit"), "a blocked owner drops the fact, the initiative stays");
  assert.ok(texts.includes("Migration to S/4"));
});

test("prices and amounts with a currency never show; plain numbers and percentages do", () => {
  for (const t of ["NOK 5 000 000", "5 million NOK", "$1.2m", "€40 000", "kr 500", "1 500 kroner", "USD 3m", "12 000 USD"]) assert.ok(hasPrice(t), t);
  for (const t of ["9%", "12 weeks", "Q3 2027", "6 weeks", "1 500 users", "S/4 HANA"]) assert.ok(!hasPrice(t), t);
  const bc = seeded();
  bc.mission_critical_priorities[0].name = "Save NOK 20 million";
  bc.rows[0].value.metrics[0].baseline = "$4m";
  bc.rows[0].challenge.kpi.target = "kr 1 000";
  bc.plan.next_step.text = "Agree a price of EUR 40 000";
  const v = projectCase(bc, { mode: "snapshot" });
  const out = allText(v);
  assert.ok(!/NOK 20|\$4m|kr 1 000|EUR 40/.test(out));
  const value = v.sections.find((s) => s.id === "value")!;
  assert.equal(value.groups.length, 0, "a metric with a currency baseline drops whole");
  const challenge = v.sections.find((s) => s.id === "challenges")!.groups[0].items[0];
  assert.equal(challenge.facts.length, 0, "a KPI with a currency target drops its fact");
  assert.ok(!v.sections.find((s) => s.id === "plan")!.groups.some((g) => g.id === "next"));
});

// ---------- hide, pause, blank ----------

const meeting = { meeting_type: "workshop", slot_min: 75, created_at: new Date(Date.now() - 20 * 60000).toISOString() };

test("hide removes one item from the window and the snapshot; show brings it back", () => {
  const bc = seeded();
  const s = new PresentStore();
  s.setCase("m1", bc);
  const id = bc.mission_critical_priorities[0].id;
  s.apply("m1", { phase: "priorities" }, "en", meeting, null);
  const names = () => s.view("m1", "en", meeting, null).sections[0].groups.flatMap((g) => g.items.map((i) => i.text));
  assert.deepEqual(names(), ["ERP migration", "Customer onboarding"]);
  s.apply("m1", { hide: id }, "en", meeting, null);
  assert.deepEqual(names(), ["Customer onboarding"]);
  assert.ok(itemsOf(bc, "en", s.peek("m1")!.hidden).find((i) => i.id === id)!.hidden, "the seller's list still shows it, marked hidden");
  const snap = projectCase(bc, { mode: "snapshot", hidden: s.peek("m1")!.hidden });
  assert.ok(!allText(snap).includes("ERP migration"));
  s.apply("m1", { show: id }, "en", meeting, null);
  assert.deepEqual(names(), ["ERP migration", "Customer onboarding"]);
});

test("pause freezes the screen against new case refreshes, Hide still applies, resume catches up", () => {
  const bc = seeded();
  const s = new PresentStore();
  s.setCase("m2", bc);
  s.apply("m2", { phase: "objective", paused: true }, "en", meeting, null);
  const first = s.view("m2", "en", meeting, null);
  assert.equal(first.paused, true);
  const changed = seeded();
  changed.corporate_objective.text = "A different objective";
  s.setCase("m2", changed);
  assert.equal(s.view("m2", "en", meeting, null).sections[0].groups[0].items[0].text, "Grow revenue by 9%", "frozen");
  s.apply("m2", { phase: "plan" }, "en", meeting, null);
  assert.equal(s.view("m2", "en", meeting, null).sections[0].id, "objective", "a paused screen does not change phase");
  s.apply("m2", { hide: bc.corporate_objective.id }, "en", meeting, null);
  assert.equal(s.view("m2", "en", meeting, null).sections[0].groups.length, 0, "hide reaches the frozen screen");
  s.apply("m2", { paused: false }, "en", meeting, null);
  const live = s.view("m2", "en", meeting, null);
  assert.equal(live.paused, false);
  assert.equal(live.sections[0].id, "plan");
});

test("blank sends nothing: no section, no item text, and the page draws an empty dark screen", () => {
  const s = new PresentStore();
  s.setCase("m3", seeded());
  s.apply("m3", { blank: true }, "en", meeting, null);
  const v = s.view("m3", "en", meeting, null);
  assert.equal(v.blank, true);
  assert.equal(v.sections.length, 0);
  assert.ok(!allText(v).includes("Grow revenue"));
  assert.ok(!presentHtml(v).includes("Grow") && !/<h2/.test(presentHtml(v)));
  s.apply("m3", { paused: true }, "en", meeting, null);
  assert.equal(s.view("m3", "en", meeting, null).blank, true, "blank wins over pause");
  s.apply("m3", { blank: false }, "en", meeting, null);
  assert.equal(s.view("m3", "en", meeting, null).blank, false);
});

test("controls ignore bad input and are kept per meeting", () => {
  const s = new PresentStore();
  s.apply("a", { hide: "<script>", phase: "power", paused: "yes", blank: 1 }, "en", meeting, null);
  const a = s.peek("a")!;
  assert.equal(a.hidden.size, 0);
  assert.equal(a.phase, null);
  assert.equal(a.paused, false);
  assert.equal(a.blank, false);
  s.apply("a", { hide: "bi_ok" }, "en", meeting, null);
  assert.equal(s.state("b").hidden.size, 0, "another meeting is untouched");
});

test("a window with no pick follows the clock through the five workshop phases", () => {
  const start = Date.parse("2026-11-18T10:00:00Z");
  const m = (min: number) => clockPhase({ meeting_type: "workshop", slot_min: 75, created_at: new Date(start).toISOString() }, start + min * 60000);
  assert.deepEqual([0, 9, 10, 21, 22, 46, 47, 61, 62, 74, 200].map(m), ["objective", "objective", "priorities", "priorities", "challenges", "challenges", "value", "value", "plan", "plan", "plan"]);
  assert.equal(clockPhase({ meeting_type: "first", slot_min: 30, created_at: new Date(start).toISOString() }, start + 25 * 60000), "objective", "another type sits on the first phase");
});

// ---------- the workshop template ----------

test("workshop template: 75 minutes as the spec table, scaled to any slot, ids match the Present phases", () => {
  assert.ok(MEETING_TYPES.includes("workshop" as never));
  assert.deepEqual(TEMPLATES.workshop.map((p) => [p.id, p.minutes]), [["objective", 10], ["priorities", 12], ["challenges", 25], ["value", 15], ["plan", 13]]);
  assert.deepEqual(TEMPLATES.workshop.map((p) => p.id), [...PRESENT_PHASES]);
  assert.equal(TEMPLATES.workshop.at(-1)?.family, "next_step");
  assert.equal(defaultSlotFor("workshop"), 75);
  assert.equal(defaultSlotFor("first"), 30);
  assert.deepEqual(scalePhases("workshop", 75).map((p) => p.minutes), [10, 12, 25, 15, 13]);
  assert.deepEqual(scalePhases("workshop", 150).map((p) => p.minutes), [20, 24, 50, 30, 26]);
  for (const slot of [5, 30, 45, 60, 90, 120, 180]) {
    const out = scalePhases("workshop", slot);
    assert.equal(out.reduce((a, p) => a + p.minutes, 0), slot, `slot ${slot}`);
    assert.ok(out.every((p) => p.minutes >= 1), `slot ${slot} keeps every phase`);
  }
});

// ---------- review fixes ----------

test("prices: Norwegian and English magnitudes, trailing ',-', and a currency a few words after the number", () => {
  for (const t of ["5 millioner kroner", "2 milliarder kroner", "500 tusen kroner", "4 990,-", "12 millions of dollars", "3 billion dollars", "40 thousand euro", "5 million NOK", "$1.2m", "kr 500", "1 500 kroner", "USD 3m", "12 mill. kr", "2 mrd kr"]) {
    assert.ok(hasPrice(t), t);
  }
  for (const t of ["9%", "12 weeks", "Q3 2027", "6 weeks", "1 500 users", "S/4 HANA", "3 million users", "5 thousand employees", "12 months to launch"]) assert.ok(!hasPrice(t), t);
});

test("a price past the 300 character cut still blocks the item: the whole string is filtered before it is truncated", () => {
  const bc = seeded();
  bc.corporate_objective.text = `${"Grow the business steadily. ".repeat(12)}It will cost 5 millioner kroner.`;
  assert.ok(bc.corporate_objective.text.indexOf("millioner") > 300);
  const v = projectCase(bc, { mode: "snapshot" });
  assert.equal(v.sections[0].groups.length, 0);
  bc.corporate_objective.text = `${"Grow the business steadily. ".repeat(12)}Aim for 9%.`;
  assert.equal(projectCase(bc, { mode: "snapshot" }).sections[0].groups[0].items[0].text.length, 300, "a clean long text is cut after the check");
});

test("hiding a priority blanks its name as a heading, on a live view, a frozen view and a snapshot; an emptied group goes", () => {
  const bc = seeded();
  const mcp = bc.mission_critical_priorities[0];
  const live = projectCase(bc, { phase: "challenges" });
  assert.equal(live.sections[0].groups[0].title, "ERP migration");
  assert.equal(live.sections[0].groups[0].title_ref, mcp.id);
  const frozen = withoutHidden(live, new Set([mcp.id]));
  assert.equal(frozen.sections[0].groups[0].title, "", "heading blanked, rows stay");
  assert.equal(frozen.sections[0].groups[0].items.length, 2);
  assert.ok(!allText(projectCase(bc, { mode: "snapshot", hidden: [mcp.id] })).includes("ERP migration"));
  const rowItems = bc.rows[0];
  const valueFrozen = withoutHidden(projectCase(bc, { phase: "value" }), new Set([rowItems.initiative.id]));
  assert.equal(valueFrozen.sections[0].groups[0].title, "", "an initiative heading over Value follows its item");
  assert.ok(!allText(projectCase(bc, { mode: "snapshot", hidden: [rowItems.initiative.id] })).includes("Migration to S/4"));
  const gone = withoutHidden(projectCase(bc, { phase: "value" }), new Set(["met1"]));
  assert.equal(gone.sections[0].groups.length, 0, "a group with no items left is dropped");
});

test("controls survive a restart: hide, pause, blank and phase come back from SQLite, and a reconnecting window shows no more", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(LIVE_SCHEMA);
  const bc = seeded();
  const first = new PresentStore(db);
  first.setCase("mm", bc);
  first.apply("mm", { phase: "priorities", hide: bc.mission_critical_priorities[0].id }, "en", meeting, null);
  first.apply("mm", { paused: true }, "en", meeting, null);
  first.apply("mm", { hide: bc.mission_critical_priorities[1].id }, "en", meeting, null);
  const second = new PresentStore(db); // a new process
  second.setCase("mm", bc);
  const c = second.state("mm");
  assert.equal(c.paused, true);
  assert.equal(c.phase, "priorities");
  assert.equal(c.hidden.size, 2);
  const v = second.view("mm", "en", meeting, null);
  assert.equal(v.paused, true);
  assert.equal(v.sections[0].groups.length, 0, "both priorities stay hidden on the frozen screen");
  first.apply("mm", { blank: true, paused: false }, "en", meeting, null);
  assert.equal(new PresentStore(db).view("mm", "en", meeting, null).blank, true);
  // A row that cannot be read shows nothing rather than everything.
  db.prepare("UPDATE present_controls SET hidden_json = 'not json' WHERE meeting_id = 'mm'").run();
  assert.equal(new PresentStore(db).view("mm", "en", meeting, bc).blank, true);
  // The cache is only a cache: more meetings than its size lose nothing.
  const many = new PresentStore(db);
  for (let i = 0; i < 260; i++) many.apply(`k${i}`, { hide: `bi_${i}` }, "en", meeting, null);
  assert.ok(many.state("k0").hidden.has("bi_0"), "an evicted meeting reloads from the database");
});

test("while paused, the panel says which phase the screen is on and that a new phase applies on Resume", () => {
  const s = new PresentStore();
  s.setCase("pp", seeded());
  s.apply("pp", { phase: "objective", paused: true }, "en", meeting, null);
  let p = s.panel("pp", "en", meeting, null);
  assert.equal(p.paused_on, "objective");
  assert.equal(p.phase_pending, null);
  s.apply("pp", { phase: "value" }, "en", meeting, null);
  p = s.panel("pp", "en", meeting, null);
  assert.equal(p.paused_on, "objective");
  assert.equal(p.phase_pending, "value");
  assert.equal(s.view("pp", "en", meeting, null).phase?.id, "objective", "the screen stays frozen");
  s.apply("pp", { paused: false }, "en", meeting, null);
  p = s.panel("pp", "en", meeting, null);
  assert.equal(p.paused_on, null);
  assert.equal(p.phase_pending, null);
});

test("the brand comes from the meeting on every view, and the page draws the wordmark and a brand footer", () => {
  const s = new PresentStore();
  s.setCase("b1", seeded());
  const g = { ...meeting, brand: "summit" as const };
  assert.equal(projectCase(seeded(), {}).brand, "neutral", "no brand given reads as neutral");
  assert.equal(projectCase(seeded(), { brand: "summit" }).brand, "summit");
  const live = s.view("b1", "en", g, null);
  assert.equal(live.brand, "summit");
  assertPresentSafe(live);
  const html = presentHtml(live);
  assert.match(html, /<span class="pr-wordmark">Summit<\/span>/);
  assert.match(html, /<footer class="pr-foot"><span class="pr-brandname">Summit<\/span>/);
  s.apply("b1", { paused: true }, "en", g, null);
  assert.equal(s.view("b1", "en", { ...g, brand: "harbor" }, null).brand, "harbor", "a frozen view takes the meeting's brand, not a stored one");
  s.apply("b1", { blank: true }, "en", g, null);
  const blank = presentHtml(s.view("b1", "en", g, null));
  assert.equal(blank.replace(/<[^>]+>/g, ""), "Summit", "blank shows the wordmark and nothing else");
  assert.ok(!/<h[12]/.test(blank));
});
