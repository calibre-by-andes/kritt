// Introduction harvest: what people say about themselves in the first minutes lands in the business case as confirmed in their own
// words, with the speaker, and the coach never asks for it again.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { emptyBusinessCase } from "../src/business-case-model.ts";
import { harvestContext, harvestIntros, INTRO_WINDOW, withHarvest } from "../src/intro-harvest.ts";
import type { Overlay } from "../src/live-overlay.ts";
import { asksHarvested, analyse, buildLedger, newMemory, verdictOf } from "../src/meeting-memory.ts";

const seller = (text: string) => ({ side: "seller", speaker: "You", text });
const client = (speaker: string, text: string) => ({ side: "client", speaker, text });

const INTRO = [
  seller("Thanks for joining. Could we start with a quick round of introductions?"),
  client("Anna Berg", "Of course. I'm the head of platform operations, and I'm responsible for the onboarding stack across the group."),
  client("Anna Berg", "Our top priority this year is cutting onboarding time. We need to decide by end of Q3, and I sponsor this programme."),
  client("Client", "My name is Ola Hansen. I lead the security architecture team. I own the budget for tooling."),
];

test("harvest: role, mandate, priority, timing and sponsor come out per speaker, in their own words", () => {
  const out = harvestIntros(INTRO);
  const anna = out.filter((h) => h.speaker === "Anna Berg");
  assert.deepEqual(anna.map((h) => h.kind).sort(), ["mandate", "priority", "role", "sponsor", "timing"]);
  assert.match(anna.find((h) => h.kind === "role")!.value, /head of platform operations/i);
  assert.match(anna.find((h) => h.kind === "mandate")!.value, /onboarding stack/i);
  assert.match(anna.find((h) => h.kind === "priority")!.value, /cutting onboarding time/i);
  assert.match(anna.find((h) => h.kind === "timing")!.value, /end of Q3/i);
  const ola = out.filter((h) => h.speaker === "Ola Hansen");
  assert.ok(ola.some((h) => h.kind === "role" && /security architecture/i.test(h.value)), "a generic label takes the name the person gave");
  assert.ok(ola.some((h) => h.kind === "sponsor"), "owning the budget counts as sponsoring");
});

test("harvest: every quote is a word-for-word sentence of the speaker's own line", () => {
  const lines = INTRO.map((l) => l.text);
  for (const h of harvestIntros(INTRO)) assert.ok(lines.some((l) => l.includes(h.quote)), h.quote);
});

test("harvest: the seller's lines never count, and only the introductions window is read", () => {
  assert.deepEqual(harvestIntros([seller("I'm the head of sales and our top priority is growth.")]), []);
  const late = [...Array.from({ length: INTRO_WINDOW }, () => client("Client", "Okay.")), client("Anna Berg", "I'm the head of finance.")];
  assert.deepEqual(harvestIntros(late), [], "a line after the introductions is not an introduction");
  assert.equal(harvestIntros(late, { window: INTRO_WINDOW + 1 }).length, 1);
});

test("harvest: one item per speaker and kind, and plain talk gives nothing", () => {
  const twice = harvestIntros([client("Anna Berg", "I'm the head of operations."), client("Anna Berg", "I'm the head of operations, as I said.")]);
  assert.equal(twice.filter((h) => h.kind === "role").length, 1);
  assert.deepEqual(harvestIntros([client("Anna Berg", "It is mostly manual today and the team complains about it.")]), []);
  assert.deepEqual(harvestIntros([]), []);
});

test("harvest: Norwegian introductions work too", () => {
  const out = harvestIntros([client("Kari Nilsen", "Hei, jeg er leder for drift. Jeg er ansvarlig for plattformen vår.")]);
  assert.ok(out.some((h) => h.kind === "role"));
  assert.ok(out.some((h) => h.kind === "mandate"));
});

test("harvest context for the coach lists what each person said and says not to ask again", () => {
  const text = harvestContext(harvestIntros(INTRO));
  assert.match(text, /CONFIRMED IN THEIR WORDS/);
  assert.match(text, /never ask for it again/);
  assert.match(text, /Anna Berg: /);
  assert.equal(harvestContext([]), "");
});

const overlay = (): Overlay => ({ case: emptyBusinessCase(), marks: {}, by: "test", cached: false });

test("withHarvest: each speaker becomes a confirmed person with their quote and speaker, marked as confirmed in this meeting", () => {
  const items = harvestIntros(INTRO);
  const out = withHarvest(overlay(), items, "board-1", "2026-11-17");
  const anna = out.case.people.find((p) => p.name === "Anna Berg")!;
  assert.equal(anna.status, "confirmed");
  assert.match(anna.title, /head of platform operations/i);
  assert.ok(anna.roles.includes("sponsor"));
  assert.match(anna.cares_about, /Priority: cutting onboarding time/);
  assert.ok(anna.sources.every((s) => s.quote && s.speaker?.name === "Anna Berg" && s.meeting_board_id === "board-1"));
  assert.equal(out.marks[anna.id], "confirmed");
  assert.equal(out.harvest.length, items.length);
});

test("withHarvest: a person already in the case gains the quotes, keeps what was there, and an unnamed speaker is not made a person", () => {
  const o = overlay();
  o.case.people.push({ id: "per1", status: "hypothesis", sources: [], last_confirmed_at: null, name: "Anna Berg", title: "Operations lead", roles: ["influencer"], cares_about: "speed", layers: [] });
  const out = withHarvest(o, harvestIntros([client("Anna Berg", "I'm the head of platform operations. I sponsor this."), client("Client", "I'm responsible for the vendor list.")]), "b", "2026-11-17");
  assert.equal(out.case.people.filter((p) => p.name === "Anna Berg").length, 1);
  const anna = out.case.people.find((p) => p.name === "Anna Berg")!;
  assert.equal(anna.title, "Operations lead", "an existing title is kept");
  assert.equal(anna.cares_about, "speed");
  assert.equal(anna.status, "confirmed");
  assert.ok(anna.roles.includes("sponsor") && anna.roles.includes("influencer"));
  assert.ok(!out.case.people.some((p) => p.name === "Client"));
  assert.equal(withHarvest(overlay(), [], "b", "d").harvest.length, 0);
});

test("the coach never re-asks what a person already said: the verdict refuses the question, a statement is fine", () => {
  const harvested = harvestIntros(INTRO);
  assert.equal(asksHarvested("What is your role in the group?", harvested), "role");
  assert.equal(asksHarvested("What are you responsible for today?", harvested), "mandate");
  assert.equal(asksHarvested("What is your top priority this year?", harvested), "priority");
  assert.equal(asksHarvested("By when do you need this?", harvested), "timing");
  assert.equal(asksHarvested("Who is the sponsor for this?", harvested), "sponsor");
  assert.equal(asksHarvested("As head of platform operations you said onboarding time is the priority, so how long does it take today?", harvested), null);
  assert.equal(asksHarvested("What is your role in the group?", []), null, "nothing harvested, nothing to refuse");
  assert.equal(asksHarvested("What is your role in the group", harvested), null, "only questions count");
  const mem = newMemory(0);
  const turns = INTRO.map((l) => ({ who: l.side === "seller" ? ("seller" as const) : ("them" as const), speaker: l.speaker, text: l.text }));
  const an = analyse(mem, { turns, now: 1000, clock: { mode: "turns", slotMin: 30 } });
  const ask = { say: "What is your role in the group?", type: "open", topic: "other" as const };
  const refused = verdictOf(ask, an, mem, turns, {}, harvested);
  assert.equal(refused.ok, false);
  assert.ok(!refused.ok && refused.hard && /introductions/.test(refused.reason));
  assert.ok(buildLedger(mem, turns, {}), "the ledger still builds");
  assert.notEqual(verdictOf(ask, an, mem, turns, {}, []).ok === false && /introductions/.test((verdictOf(ask, an, mem, turns, {}, []) as { reason: string }).reason), true, "without a harvest the line is not refused for this reason");
});
