// The meeting pulse: type guess, phase templates scaled to a slot, phase detection from the transcript, and the calm bar.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { guessMeetingType } from "../web/meeting-type.js";
import { detectPhase } from "../web/phase-detect.js";
import { clampSlot, MEETING_TYPES, scalePhases, TEMPLATES } from "../web/phase-templates.js";
import { pulseHtml, pulseModel, pulseNote, simulatedElapsedMs } from "../web/pulse.js";

test("meeting type: no earlier meeting is a first meeting", () => {
  assert.equal(guessMeetingType({ priorMeetings: 0 }).type, "first");
  assert.equal(guessMeetingType({}).type, "first");
});

test("meeting type: earlier meetings with people not yet met, then the same people", () => {
  assert.equal(guessMeetingType({ priorMeetings: 2, newPeople: 1 }).type, "first_with_new_people");
  assert.equal(guessMeetingType({ priorMeetings: 2, newPeople: 0 }).type, "follow_up");
});

test("meeting type: proposal stage or later wins, then won deals on the account", () => {
  assert.equal(guessMeetingType({ priorMeetings: 3, stage: "PROPOSAL" }).type, "proposal");
  assert.equal(guessMeetingType({ priorMeetings: 0, stage: "proposal" }).type, "proposal");
  assert.equal(guessMeetingType({ priorMeetings: 1, stage: "MEETING", wonDeals: 2 }).type, "relationship");
  assert.equal(guessMeetingType({ priorMeetings: 0, wonDeals: 1 }).type, "relationship");
  assert.equal(guessMeetingType({ priorMeetings: 4, stage: "PROPOSAL", wonDeals: 2 }).type, "proposal");
  assert.ok(guessMeetingType({ priorMeetings: 2, newPeople: 3 }).reason.length > 0, "every guess carries a reason");
});

test("templates: every type sums to its slot (30, the workshop 75) and ends with a next step; first and follow-up match the plan", () => {
  for (const t of MEETING_TYPES) {
    const list = TEMPLATES[t];
    assert.equal(list.reduce((a, p) => a + p.minutes, 0), t === "workshop" ? 75 : 30, t);
    assert.equal(list.at(-1)?.family, "next_step", t);
  }
  assert.deepEqual(TEMPLATES.first.map((p) => p.minutes), [2, 5, 12, 6, 5]);
  assert.deepEqual(TEMPLATES.follow_up.map((p) => p.minutes), [3, 15, 7, 5]);
  assert.deepEqual(TEMPLATES.proposal.map((p) => p.minutes), [3, 12, 10, 5]);
  assert.deepEqual(TEMPLATES.relationship.map((p) => p.minutes), [5, 12, 8, 5]);
});

test("scaling: the default slot is the template, and a slot of any length adds up exactly in whole minutes", () => {
  assert.deepEqual(scalePhases("first").map((p) => p.minutes), [2, 5, 12, 6, 5]);
  for (const type of MEETING_TYPES) {
    for (const slot of [5, 6, 7, 10, 15, 20, 25, 30, 31, 37, 45, 50, 60, 75, 90, 120, 180]) {
      const out = scalePhases(type, slot);
      assert.equal(out.reduce((a, p) => a + p.minutes, 0), slot, `${type} ${slot}`);
      assert.ok(out.every((p) => Number.isInteger(p.minutes) && p.minutes >= 0), `${type} ${slot} whole minutes`);
      if (slot >= out.length) assert.ok(out.every((p) => p.minutes >= 1), `${type} ${slot} keeps every phase`);
    }
  }
});

test("scaling: 60 minutes doubles, 45 keeps the proportions, a very short slot still names a next step", () => {
  assert.deepEqual(scalePhases("first", 60).map((p) => p.minutes), [4, 10, 24, 12, 10]);
  assert.deepEqual(scalePhases("first", 45).map((p) => p.minutes), [3, 7, 18, 9, 8]);
  const short = scalePhases("first", 5);
  assert.deepEqual(short.map((p) => p.minutes), [1, 1, 1, 1, 1]);
  assert.ok(short.at(-1)!.minutes >= 1);
  const tiny = scalePhases("first", 1);
  assert.equal(tiny.reduce((a, p) => a + p.minutes, 0), 5, "a slot under five minutes is raised to five");
});

test("scaling: bad slots fall back to 30, long ones are capped, an unknown type uses the first-meeting plan", () => {
  assert.equal(clampSlot("abc"), 30);
  assert.equal(clampSlot(0), 30);
  assert.equal(clampSlot(-4), 30);
  assert.equal(clampSlot(400), 180);
  assert.equal(clampSlot(44.6), 45);
  assert.equal(scalePhases("nonsense", 30).length, TEMPLATES.first.length);
  assert.equal(scalePhases("first", undefined).reduce((a, p) => a + p.minutes, 0), 30);
  assert.equal(scalePhases("first", 1000).reduce((a, p) => a + p.minutes, 0), 180);
});

const seller = (text: string) => ({ side: "seller", text });
const client = (text: string) => ({ side: "client", text });

test("detect: introductions from intro cues", () => {
  const out = detectPhase([seller("Welcome, thanks for joining. Let me introduce myself."), client("Nice to meet you. I'm the head of operations."), seller("Quick round of introductions first?"), client("My name is Anna and I lead the platform team.")]);
  assert.equal(out.family, "intro");
});

test("detect: discovery from seller questions while the client does the talking", () => {
  const out = detectPhase([
    seller("How does onboarding work today?"),
    client("It is mostly manual. Each new hire needs eight accounts, and the team spends two days on setup, which delays everything else we plan for the first week."),
    seller("What does that cost you in a quarter?"),
    client("Hard to say exactly, but we lose roughly a week of output for every five hires, and managers keep complaining about it."),
    seller("Who feels that most?"),
    client("The team leads, mostly."),
  ]);
  assert.equal(out.family, "discovery");
  assert.equal(out.questions, 3);
});

test("detect: showing from show words and the seller explaining", () => {
  const out = detectPhase([client("Okay, go ahead."), seller("Let me show you how this works. Share my screen. As you can see, the dashboard groups every request."), client("Mm."), seller("This is how the approval step looks. You can see the owner and the date, and here you can change both.")]);
  assert.equal(out.family, "show");
});

test("detect: next step from next-step words", () => {
  const out = detectPhase([seller("So the next step is a follow-up call."), client("Fine. Who will send the calendar invite?"), seller("I'll send you an invite for next week, and we can book the demo.")]);
  assert.equal(out.family, "next_step");
});

test("detect: too little or too neutral gives nothing", () => {
  assert.equal(detectPhase([]).family, null);
  assert.equal(detectPhase([client("Hello")]).family, null);
  assert.equal(detectPhase([seller("Right."), client("Yes."), seller("Okay."), client("Sure.")]).family, null);
  assert.equal(detectPhase([{ side: "client", text: "" }, { side: "seller", text: "  " }]).family, null);
});

test("detect: only the last turns count", () => {
  const old = Array.from({ length: 6 }, () => seller("Next step: a follow-up call, I will send an invite for next week."));
  const now = [seller("How is the process today?"), client("It takes us about two weeks and three teams touch each request, so people wait a lot and complain about it."), seller("Where does it slow down most?"), client("Approvals, usually, because the approvers are travelling and nobody covers for them when they are away on trips.")];
  assert.equal(detectPhase([...old, ...now], 4).family, "discovery");
});

test("pulse model: the clock sits in the right phase and counts minutes left", () => {
  const phases = scalePhases("first", 30);
  assert.equal(pulseModel(phases, 0).index, 0);
  assert.equal(pulseModel(phases, 90_000).index, 0);
  assert.equal(pulseModel(phases, 2 * 60_000).index, 1);
  const mid = pulseModel(phases, 10 * 60_000);
  assert.equal(mid.index, 2);
  assert.equal(mid.left_min, 9);
  assert.equal(pulseModel(phases, 29 * 60_000).index, 4);
  const over = pulseModel(phases, 40 * 60_000);
  assert.equal(over.index, 4);
  assert.equal(over.over, true);
  assert.equal(over.left_min, 0);
  assert.equal(over.marker_pct, 100);
  assert.equal(pulseModel([], 5000).index, -1);
});

test("pulse bar: segments follow the plan, the planned phase is marked, the detected phase sits beside it", () => {
  const phases = scalePhases("first", 30);
  const html = pulseHtml({ phases, elapsedMs: 10 * 60_000, detected: "show" });
  assert.equal((html.match(/class="pv-seg/g) || []).length, 5);
  assert.match(html, /pv-seg now[^>]*data-phase="discovery"[^>]*aria-current="step"/);
  assert.match(html, /Sounds like showing/);
  assert.match(html, /9 min left in discovery/);
  assert.match(html, /left:33\.3%/);
});

test("pulse bar: calm tone, no alarm words and no warning styles, even when the clock has run out", () => {
  const phases = scalePhases("proposal", 30);
  for (const at of [0, 12 * 60_000, 29 * 60_000, 31 * 60_000, 90 * 60_000]) {
    const html = pulseHtml({ phases, elapsedMs: at, detected: null });
    assert.ok(!/(red|danger|warn|alert|late|behind|overrun|hurry|urgent|!)/i.test(html.replace(/pv-|aria-label|role="status"/g, "")), `no alarm at ${at}`);
  }
  const done = pulseHtml({ phases, elapsedMs: 90 * 60_000 });
  assert.ok(!/min left/.test(done), "no countdown once the plan has run out");
  assert.equal(pulseHtml({ phases: [], elapsedMs: 0 }), "");
});

test("pulse note: only while running, and gone once the plan has run out", () => {
  const phases = scalePhases("first", 30);
  const m = pulseModel(phases, 0);
  assert.equal(pulseNote(phases, m, false), "");
  assert.match(pulseNote(phases, m, true), /^2 min left in purpose$/);
  assert.equal(pulseNote(phases, pulseModel(phases, 29 * 60_000 + 30_000), true), "1 min left in next step", "half a minute left rounds up to one");
  assert.equal(pulseNote(phases, pulseModel(phases, 31 * 60_000), true), "", "nothing once the plan has run out");
});

test("practice runs on simulated time: every line moves the clock 20 seconds, so the bar moves with the conversation", () => {
  assert.equal(simulatedElapsedMs(0), 0);
  assert.equal(simulatedElapsedMs(3), 60_000);
  const phases = scalePhases("first", 30);
  assert.equal(pulseModel(phases, simulatedElapsedMs(6)).index, 1);
  assert.equal(pulseModel(phases, simulatedElapsedMs(40)).index, 2);
  assert.equal(pulseModel(phases, simulatedElapsedMs(60)).index, 3);
});

test("the bar escapes labels", () => {
  const phases = [{ id: "x", label: "<img src=x onerror=1>", family: "intro" as const, minutes: 5 }];
  const html = pulseHtml({ phases, elapsedMs: 0 });
  assert.ok(!html.includes("<img"));
});
