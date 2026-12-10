// Coach fixes from the Bayer autoplay replay (mock model, no network):
// 1. Power is asked as who decides and who funds, never as "who should join".
// 2. Reworded asks about timing are one question: one put-off, one alternative, then let go.
// 3. A cost of building the buyer reveals is contrasted with the value, not skipped.
// 4. After the buyer's goodbye and one close from the seller, the coach is silent and autoplay ends.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { callCost } from "../src/ask.ts";
import { createCoach, type CoachTurn } from "../src/coach.ts";
import { loadConfig } from "../src/config.ts";
import { analyse, createMemoryStore, newMemory, verdictOf, type Clock, type Memory } from "../src/meeting-memory.ts";
import { addressesObjection, deferrals, detectObjections, powerState, reasks } from "../src/meeting-signals.ts";
import { hintLines, validateProfile } from "../src/sell-profile.ts";
import { createApp } from "../src/server.ts";

const S = (text: string): CoachTurn => ({ who: "seller", speaker: "seller", text });
const T = (text: string): CoachTurn => ({ who: "them", speaker: "Jan", text });
const clock: Clock = { mode: "turns", slotMin: 40 };
const an = (turns: CoachTurn[], mem: Memory = newMemory(0), hints?: Parameters<typeof analyse>[1]["hints"]) => analyse(mem, { turns, now: 0, clock, hints });
const v = (say: string, type: string, a: ReturnType<typeof an>, turns: CoachTurn[], mem = newMemory(0)) => verdictOf({ say, type, topic: "next_step" }, a, mem, turns);

// ---------- 1. power ----------

test("1. the buyer says the decision is not theirs at the end: the push asks who decides and who funds, and 'who should join' does not settle Power", () => {
  const turns = [S("Where should we take this from here?"), T("Let's pick it up next week. Honestly the decision isn't mine. Thanks, talk soon.")];
  const a = an(turns);
  assert.equal(a.power.open, true);
  assert.equal(a.mode, "push");
  assert.match(a.text, /Do not ask who should join[^\n]*who decides and who funds a purchase like this and how it gets approved/);
  assert.doesNotMatch(a.text, /ask who should be part of it/);
  const join = v("Thanks. Who should join the next session?", "close", a, turns);
  assert.ok(!join.ok && /who decides, who funds/.test(join.reason), "the join question is refused");
  assert.equal(v("Thanks for your time. Who decides on a purchase like this, who funds it and how does it get approved?", "close", a, turns).ok, true);

  const joined = [...turns, S("Who should join the next session?"), T("Maybe Eva. The decision isn't mine though.")];
  assert.equal(powerState(joined, {}).answered, false, "who should join is not a Power answer");
  assert.equal(powerState(joined, {}).open, true);
  const asked = [...joined, S("Who decides on a purchase like this, and who funds it?"), T("Still, it is not my call."), S("And how does a purchase like this get approved?"), T("It is not mine to say.")];
  assert.equal(powerState(asked, {}).open, false, "two real Power asks are enough: then the coach lets it go");

  const agreed = newMemory(0);
  agreed.nextStep = { state: "agreed", who: true, when: true, why: true, action: true, text: "Kickoff with Eva on 11 Dec" };
  const mid = [S("Shall we agree a kickoff?"), T("Yes, with Eva. The decision is not mine, the board decides.")];
  assert.equal(an(mid, agreed).mode, "normal", "an agreed step does not end the meeting while Power is open");
  assert.match(an(mid, agreed).text, /POWER IS OPEN/);
});

// ---------- 2. timing ----------

test("2. reworded asks for a date are one question: one alternative after the first put-off, then never again", () => {
  const first = [S("Can we pick a day in January for the kickoff?"), T("I can't pick a date yet. Let me come back to you.")];
  const d1 = deferrals(first);
  assert.equal(d1.length, 1);
  assert.equal(d1[0].kind, "timing");
  assert.equal(d1[0].altUsed, false);
  assert.ok(reasks("What about mid-December then?", d1), "mid-December is the same ask reworded");
  assert.ok(reasks("Could you give me a day by year-end?", d1), "so is year-end");
  assert.ok(reasks("When could you reply to me by?", d1), "so is a reply-by day");
  assert.equal(reasks("Shall I put a hold in your calendar that you can release?", d1), null, "one releasable hold is the allowed alternative");
  assert.equal(reasks("What are the people on the review team like?", d1), null, "other topics are free");

  const a1 = an(first);
  assert.match(a1.text, /THE BUYER PUT OFF TIMING[^\n]*ONE alternative/);
  assert.equal(v("What about mid-December then?", "probe", a1, first).ok, false);
  assert.equal(v("Shall I put a hold in your calendar that you can release?", "confirm", a1, first).ok, true);

  const second = [...first, S("Shall I put a hold in your calendar that you can release?"), T("I'm not sure yet. I can't commit to that.")];
  const d2 = deferrals(second);
  assert.equal(d2.length, 1, "reworded asks merge into one");
  assert.equal(d2[0].altUsed, true);
  assert.ok(reasks("Shall I hold a slot anyway?", d2), "a second hold is the same question again");
  assert.ok(reasks("Would the first week of January be better?", d2));
  const a2 = an(second);
  assert.match(a2.text, /ALREADY OFFERED ONE ALTERNATIVE[^\n]*Let it go and move on/);
  const v2 = v("Could you give me a day by year-end?", "probe", a2, second);
  assert.ok(!v2.ok && v2.hard);

  const answered = [...second, S("Which quarter then?"), T("Q1 probably, February.")];
  assert.equal(deferrals(answered).filter((d) => d.kind === "timing").length, 0, "once the buyer gives timing, it is not put off");

  const pushing = an([...second, T("Thanks, talk soon.")]);
  assert.doesNotMatch(pushing.text, /for a date or a window/, "the one push for a stronger step no longer asks for a date");
});

// ---------- 3. build versus buy ----------

test("3. after the build-it-ourselves probe, a revealed cost must be contrasted with the value, using the profile's alternatives entry", () => {
  const probe = "Building is a fair option. What would it take your team to build and maintain it, in people and time, and what would they not do instead?";
  const turns = [S("What causes the repeat findings?"), T("Evidence sits in three places. We'd probably build it ourselves."), S(probe), T("The same people would not work on the next pattern.")];
  const obj = detectObjections(turns).find((o) => o.kind === "build")!;
  assert.equal(obj.raised, 1, "the answer is not a second objection");
  assert.equal(obj.stage, "answered");
  assert.equal(obj.handled, false);
  assert.match(obj.reply, /same people would not work on the next pattern/);

  const profile = validateProfile({ alternatives: [{ name: "Build it ourselves", how_we_differ: "We carry the upkeep so your engineers build something else.", when_they_win: "" }] });
  const a = an(turns, newMemory(0), hintLines(profile, []));
  assert.match(a.text, /JUST REVEALED WHAT IT COSTS \("The same people would not work on the next pattern\."\)/);
  assert.match(a.text, /contrast with the value, as opportunity cost/);
  assert.match(a.text, /ALTERNATIVES entry "Build it ourselves"/);

  const another = v("Which patterns are on that list?", "probe", a, turns);
  assert.ok(!another.ok && !another.hard && /would cost|contrast/.test(another.reason), "moving on is refused");
  const again = "That is the real cost then. If those people keep running this, the next pattern waits. Instead we carry the upkeep and they build what only you can build. Does that fit?";
  assert.equal(addressesObjection("build", again, "answered"), true);
  assert.equal(v(again, "handle", a, turns).ok, true);
  assert.equal(addressesObjection("build", "How many engineers would it take?", "answered"), false);

  const done = [...turns, S(again), T("That is fair.")];
  assert.equal(detectObjections(done).find((o) => o.kind === "build")!.stage, "contrasted");
  assert.equal(an(done).openObjections.length, 0);

  const vague = [...turns.slice(0, 3), T("I would have to think about it.")];
  assert.equal(detectObjections(vague).find((o) => o.kind === "build")!.stage, "probed", "no cost revealed: nothing to contrast");
  assert.equal(an(vague).openObjections.length, 0);
  const rehearsed = [...turns.slice(0, 3), T("Still, we would build it in house.")];
  assert.equal(detectObjections(rehearsed).find((o) => o.kind === "build")!.raised, 2, "a plain repeat of the objection counts again");
});

// ---------- 4. stop after farewell ----------

test("4. after the buyer says goodbye and the seller closes once, the meeting is closed", () => {
  const mem = newMemory(0);
  mem.issued.push({ say: "Thank you, Jan. So Eva and I meet on the 11th with your evidence. I will send the invite today.", alts: [], topic: "next_step", type: "close", closing: true });
  const bye = [S("Shall we meet again?"), T("Yes. Thanks, talk soon.")];
  assert.notEqual(an(bye, mem).mode, "closed", "the seller has not closed yet");
  const closedOnce = [...bye, S("Thank you, Jan. So Eva and I meet on the 11th with your evidence. I will send the invite today.")];
  assert.equal(an(closedOnce, mem).mode, "closed");
  assert.equal(mem.closed, true);
  const goodbye = newMemory(0);
  assert.equal(an([...bye, S("Thanks all, speak soon.")], goodbye).mode, "closed", "a goodbye of the seller's own counts too");
  const reply = [...closedOnce, T("Great, bye for now.")];
  assert.equal(an(reply, mem).mode, "closed", "and it stays closed whatever the buyer says next");
});

// ---------- 4, through the coach ----------

const config = loadConfig({ ...process.env, KRITT_DB: path.join(mkdtempSync(path.join(tmpdir(), "kritt-replay-")), "r.sqlite"), KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "" });
const app = createApp(config, { askClient: {} as never });
test.after(async () => { await app.close(); });

test("4. through the coach: a close line is issued once; after the goodbye and the seller's close, no model call is made and autoplay gets closed", async () => {
  const calls: any[] = [];
  const closeLine = "Thank you, Jan. So Eva and I meet on the 11th with your evidence, and I will send the invite today.";
  const client = {
    async create(body: any) {
      if (body.tools?.[0]?.name === "plan") return { content: [{ type: "tool_use", id: "p", name: "plan", input: { goal: "g", arc: ["a", "b", "c"], pov: "p", target_next_step: "t" } }], usage: { input_tokens: 1, output_tokens: 1 } };
      calls.push(body);
      return { content: [{ type: "tool_use", id: "s", name: "suggest", input: { say: closeLine, why: "Closes.", type: "close", topic: "next_step", alternatives: ["Thanks, I will send the notes.", "Great, I will follow up today."], segment_hint: "stay", next_step: { state: "agreed", who: true, when: true, why: true, action: true, text: "Meet on the 11th" } } }], usage: { input_tokens: 1, output_tokens: 1 } };
    },
  };
  const coach = createCoach({ store: app.store, config, spend: () => ({ mode: "ok", message: "" }), meter: (_u, _w, _r, _m, tier, usage) => callCost(tier, usage), client: client as never, view: () => { throw new Error("unused"); }, speakerOf: () => "client", scriptOf: () => null, memory: createMemoryStore() });
  const ctx = { model: null, script: null, language: "en", meetingType: "Bayer pilot", caseContext: "BC" };
  const run = (turns: CoachTurn[]) => coach.suggest({ userId: "u", ws: "-", context: ctx, view: null, segmentId: "", turns, key: "k" }) as Promise<any>;
  const bye = [S("Shall we meet again?"), T("Yes, on the 11th with Eva. Thanks, talk soon.")];
  const first = await run(bye);
  assert.equal(first.suggestion.type, "close");
  const afterClose = [...bye, S(closeLine), T("Great. Bye for now.")];
  calls.length = 0;
  const second = await run(afterClose);
  assert.equal(second.closed, true);
  assert.equal(second.suggestion, null);
  assert.equal(calls.length, 0, "no model call after the farewell and the close");
  const third = await run([...afterClose, S("Thanks again, speak soon."), T("Bye.")]);
  assert.equal(third.closed, true);
  assert.equal(calls.length, 0);
});
