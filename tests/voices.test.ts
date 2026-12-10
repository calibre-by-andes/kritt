// Voices in one meeting: the call audio is diarized, the seller names a voice and its side, and only a client-side voice can confirm.
// Also the whole-case view of the Present window. Voice ids are anonymous and valid inside one meeting only. Text is never logged.
import assert from "node:assert/strict";
import test from "node:test";
import { emptyBusinessCase, normalizeBusinessCase, quoteVerified } from "../src/business-case-model.ts";
import { meetingEvidence } from "../src/business-case.ts";
import { assertPresentSafe, blankView, itemsOf, projectCase, PRESENT_PHASES, withoutHidden } from "../src/case-present.ts";
import { transcriptLines } from "../src/meeting-findings.ts";
import { applyStation, emptyStation, Station, stationView, talkFrom, voiceList } from "../src/station.ts";
import type { Segment } from "../src/types.ts";
import { cleanVoiceName, voiceLabel } from "../src/voices.ts";
import { presentHtml } from "../web/present-view.js";
import { liveLine, withVoice } from "../web/live-voices.js";
import { sideOf } from "../web/coach-core.js";
import { setup } from "./bot-fixture.ts";
import { allText, seeded } from "./present-fixture.ts";

const seg = (id: string, seq: number, text: string, channel: string, speaker: string, ms = 3000): Segment => ({
  id, session_id: "s", seq, speaker, channel, start_ms: seq * 4000, end_ms: seq * 4000 + ms, text, lang: "en", stt_confidence: 0.9,
});

// ---------- one app for the evidence, route and whole-case tests (set up before any test runs) ----------

const CLIENT_QUOTE = "We must grow revenue by nine percent this year";
const COLLEAGUE_QUOTE = "Our platform delivers the integration in six weeks";
const world = await setup();
test.after(() => world.close());
const { store, call, signUp } = world;
const seller = await signUp("seller@example.com");
const other = await signUp("other@example.com");
const sellerId = store.userByEmail("seller@example.com")!.id;

const co = world.company;
const D1 = world.addDeal("summit", "Northwind AI Strategy", "MEETING");
const dc = store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: D1, company_id: co.id, title: "Northwind AI Strategy" })!.row;
store.dealCases.save(dc.id, seeded(), "user");
const made = await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "real", meeting_type: "workshop" });
const liveId: string = made.json.meeting.id;
const liveBoard: string = made.json.meeting.board_id;
{
  const session = store.createSession(sellerId, liveBoard, "video");
  store.setConsent(sellerId, session.id, { checkbox: true });
  let t = 0;
  const lines: [string, "mic" | "tab", string][] = [
    ["seller", "mic", "Welcome to the call"],
    ["spk_0", "tab", "Thanks, glad to be here"],
    ["spk_1", "tab", "I am from the seller team"],
  ];
  store.addSegments(sellerId, session.id, lines.map(([speaker, channel, text]) => ({ speaker, channel, start_ms: (t += 3000), end_ms: t + 2500, text })));
}

// ---------- station side resolution ----------

test("tab lines with a voice id are no longer forced to the client: the model's labels are that voice's vote", () => {
  const fresh = [
    seg("m", 1, "Hello from the seller", "mic", "seller"),
    seg("a", 2, "We want to cut waste", "tab", "spk_0"),
    seg("b", 3, "Our platform does that in six weeks", "tab", "spk_1"),
    seg("c", 4, "And we integrate with your ERP", "tab", "spk_1"),
    seg("d", 5, "No voice id on this one", "tab", "client-1"),
  ];
  const out = {
    lines: [
      { id: "m", speaker: "client", topic: "other" },
      { id: "a", speaker: "client", topic: "problems" },
      { id: "b", speaker: "seller", topic: "visionmatch" },
      { id: "c", speaker: "seller", topic: "visionmatch" },
      { id: "d", speaker: "seller", topic: "other" },
    ],
  };
  const s = applyStation(emptyStation("b", "en"), fresh, out);
  assert.equal(s.segs.m.speaker, "seller", "the mic is always the seller, whatever the model says");
  assert.equal(s.segs.a.spk, "spk_0");
  assert.equal(s.segs.d.speaker, "client", "call audio with no voice id stays the client");
  // spk_1 was voted seller twice: its 6 s count for the seller, with the mic's 3 s.
  assert.equal(s.talk.seller_ms, 9000);
  assert.equal(s.talk.client_ms, 6000);
  assert.deepEqual(voiceList(s).map((v) => [v.spk, v.label, v.side, v.side_set]), [["spk_0", "Speaker 1", "client", false], ["spk_1", "Speaker 2", "seller", false]]);
});

test("a voice with no label, or a tied vote, is the client on the call audio", () => {
  const s = applyStation(emptyStation("b", "en"), [seg("a", 1, "one", "tab", "spk_3"), seg("b", 2, "two", "tab", "spk_4"), seg("c", 3, "three", "tab", "spk_4")], {
    lines: [{ id: "b", speaker: "seller", topic: "other" }, { id: "c", speaker: "client", topic: "other" }],
  });
  assert.deepEqual(voiceList(s).map((v) => [v.spk, v.side]), [["spk_3", "client"], ["spk_4", "client"]]);
});

test("the seller's naming beats the model's vote, which beats the default; naming also moves talk share", () => {
  const fresh = [seg("a", 1, "x", "tab", "spk_0"), seg("b", 2, "y", "tab", "spk_1"), seg("m", 3, "z", "mic", "seller")];
  const out = { lines: [{ id: "a", speaker: "client", topic: "other" }, { id: "b", speaker: "seller", topic: "other" }] };
  const voted = applyStation(emptyStation("b", "en"), fresh, out);
  assert.deepEqual(voiceList(voted).map((v) => v.side), ["client", "seller"]);
  const named = { spk_0: { name: "Anders", side: "seller" as const }, spk_1: { name: "Maria", side: "client" as const } };
  const s = applyStation(emptyStation("b", "en"), fresh, out, named);
  assert.deepEqual(voiceList(s, named).map((v) => [v.spk, v.name, v.side, v.side_set]), [["spk_0", "Anders", "seller", true], ["spk_1", "Maria", "client", true]]);
  assert.equal(s.talk.seller_ms, 6000, "spk_0 named as our side plus the mic");
  assert.equal(s.talk.client_ms, 3000);
  assert.equal(talkFrom(voted.segs, { spk_0: { name: "", side: "seller" } }).seller_ms, 9000, "spk_0 moved to our side joins spk_1's vote and the mic");
  // A name with no side leaves the vote alone.
  assert.equal(talkFrom(voted.segs, { spk_1: { name: "Maria", side: "" } }).seller_ms, 6000);
  assert.equal(stationView(s, null, named).voices.length, 2);
});

test("Station.relabel recomputes talk share from the seller's naming at once", () => {
  let named: Record<string, { name: string; side: "seller" | "client" | "" }> = {};
  let saved = emptyStation("b", "en");
  const station = new Station({
    model: { name: "fake", run: async () => ({}) },
    load: () => saved,
    save: (_b, state) => {
      saved = state;
    },
    segments: () => [],
    language: () => "en",
    publish: () => {},
    voices: () => named,
    debounceMs: 10,
    maxWaitMs: 10,
  });
  saved = applyStation(saved, [seg("a", 1, "x", "tab", "spk_0"), seg("b", 2, "y", "tab", "spk_1")], {});
  assert.equal(station.view("b").talk.seller_pct, 0);
  named = { spk_1: { name: "Anders", side: "seller" } };
  const view = station.relabel("b");
  assert.equal(view.talk.seller_pct, 50);
  assert.equal(view.voices.find((v) => v.spk === "spk_1")?.side, "seller");
  station.dispose();
});

test("the live page follows the same rules: mic seller, a named voice its side, an unknown voice the client", () => {
  const voices = [{ spk: "spk_1", side: "seller", name: "Anders", label: "Speaker 2", side_set: true }];
  assert.equal(sideOf({ channel: "mic", speaker: "seller" }, voices), "seller");
  assert.equal(sideOf({ channel: "tab", speaker: "spk_1" }, voices), "seller");
  assert.equal(sideOf({ channel: "tab", speaker: "spk_0" }, voices), "client");
  assert.equal(sideOf({ channel: "tab", speaker: "client-1" }, voices), "client");
  const line = withVoice(liveLine({ id: "x", channel: "tab", speaker: "spk_1", text: "hi" }, voices), voices);
  assert.deepEqual([line.side, line.speaker], ["seller", "Anders"]);
  const unnamed = withVoice(liveLine({ id: "y", channel: "tab", speaker: "spk_0", text: "hi" }, voices), voices);
  assert.deepEqual([unnamed.side, unnamed.speaker, unnamed.voice?.guess], ["client", "Speaker 1", true]);
  assert.equal(voiceLabel("spk_0"), "Speaker 1");
  assert.equal(cleanVoiceName("  Anna <b>Marie</b>  "), "Anna bMarieb");
});

// ---------- an Our-side voice never confirms ----------

function meeting() {
  const board = store.createBoard(sellerId, { opportunity_name: "Northwind call", language: "en" });
  const session = store.createSession(sellerId, board.id, "video");
  store.setConsent(sellerId, session.id, { checkbox: true });
  let t = 0;
  const lines: [string, "mic" | "tab", string][] = [
    ["seller", "mic", "Thanks for joining the call today"],
    ["spk_0", "tab", CLIENT_QUOTE],
    ["spk_1", "tab", COLLEAGUE_QUOTE],
  ];
  store.addSegments(sellerId, session.id, lines.map(([speaker, channel, text]) => ({ speaker, channel, start_ms: (t += 3000), end_ms: t + 2500, text })));
  return board.id;
}
const confirmed = (boardId: string, quote: string) => {
  const me = meetingEvidence(store, sellerId, boardId);
  const bc = normalizeBusinessCase(
    { corporate_objective: { text: "Grow revenue", status: "confirmed", flavour: "revenue", sources: [{ meeting_board_id: boardId, quote }] } },
    { evidence: new Map([[boardId, me.evidence]]) },
  );
  return bc.corporate_objective.status === "confirmed";
};

test("two unnamed voices on the call both default to the client side, so both can confirm", () => {
  const b = meeting();
  const me = meetingEvidence(store, sellerId, b);
  assert.equal(me.split, true);
  assert.ok(quoteVerified(CLIENT_QUOTE, me.evidence.texts));
  assert.ok(quoteVerified(COLLEAGUE_QUOTE, me.evidence.texts), "default is the client until the seller or the model says otherwise");
});

test("a voice the seller names as Our side never confirms; one named Client does, under the seller's first name", () => {
  const b = meeting();
  store.voices.set(b, { spk: "spk_1", name: "Anders", side: "seller" });
  store.voices.set(b, { spk: "spk_0", name: "Maria", side: "client" });
  const me = meetingEvidence(store, sellerId, b);
  assert.equal(me.split, true);
  assert.ok(!quoteVerified(COLLEAGUE_QUOTE, me.evidence.texts), "the colleague's words are not client evidence");
  assert.ok(quoteVerified(CLIENT_QUOTE, me.evidence.texts));
  assert.equal(confirmed(b, COLLEAGUE_QUOTE), false);
  assert.equal(confirmed(b, CLIENT_QUOTE), true);
  assert.deepEqual(me.evidence.speakers?.map((x) => x.name), ["Maria"], "the confirming speaker's name is the seller-given first name");
  const lines = transcriptLines(store, sellerId, b);
  assert.deepEqual(lines.map((l) => [l.side, l.name]), [["seller", "seller"], ["client", "Maria"], ["seller", "Anders"]]);
  // Naming changes who can confirm, so the transcript hash (the findings cache key) changes with it.
  const before = lines.map((l) => `${l.side}|${l.name}`).join();
  store.voices.set(b, { spk: "spk_1", side: "client" });
  assert.notEqual(transcriptLines(store, sellerId, b).map((l) => `${l.side}|${l.name}`).join(), before);
});

test("an unnamed voice the model voted to our side is not client evidence either", () => {
  const b = meeting();
  const segs = store.bundle(sellerId, b).segments;
  const state = applyStation(emptyStation(b, "en"), segs, { lines: segs.map((s) => ({ id: s.id, speaker: s.speaker === "spk_0" ? "client" : "seller", topic: "other" })) });
  store.saveStation(b, state);
  const me = meetingEvidence(store, sellerId, b);
  assert.ok(!quoteVerified(COLLEAGUE_QUOTE, me.evidence.texts));
  assert.equal(confirmed(b, COLLEAGUE_QUOTE), false);
  // The seller can still correct the guess: naming spk_1 as client puts it back.
  store.voices.set(b, { spk: "spk_1", side: "client" });
  assert.ok(quoteVerified(COLLEAGUE_QUOTE, meetingEvidence(store, sellerId, b).evidence.texts));
});

test("with every voice on our side nothing on the call can confirm", () => {
  const b = meeting();
  store.voices.set(b, { spk: "spk_0", side: "seller" });
  store.voices.set(b, { spk: "spk_1", side: "seller" });
  const me = meetingEvidence(store, sellerId, b);
  assert.equal(me.split, false, "no client voice: no line can be told apart");
  assert.equal(me.evidence.confirmable, false);
  assert.equal(confirmed(b, CLIENT_QUOTE), false);
});

// ---------- the naming route ----------

test("unnamed voices read Speaker 1 and Speaker 2 with the client guess", async () => {
  const r = await call(seller, `/api/live/${liveId}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.transcript.map((l: any) => [l.speaker, l.side, l.spk ?? null]), [["You", "seller", null], ["Speaker 1", "client", "spk_0"], ["Speaker 2", "client", "spk_1"]]);
});

test("only the meeting's owner names a voice: another seller, a visitor and a bot token are refused", async () => {
  const body = { spk: "spk_1", name: "Anders", side: "seller" };
  assert.equal((await call(other, `/api/live/${liveId}/voices`, "POST", body)).status, 404);
  assert.equal((await call("", `/api/live/${liveId}/voices`, "POST", body)).status, 401);
  const bot = await world.makeBot(seller, "intruder");
  assert.equal((await call(bot.token, `/api/live/${liveId}/voices`, "POST", body)).status, 403);
  assert.deepEqual(store.voices.get(liveBoard), {}, "nothing was stored by a refused call");
});

test("the owner names a voice; the transcript, the voice list and the station view follow, and bad input is a 400", async () => {
  const ok = await call(seller, `/api/live/${liveId}/voices`, "POST", { spk: "spk_1", name: "  Anders<x> ", side: "seller" });
  assert.equal(ok.status, 200);
  const voice = ok.json.voices.find((v: any) => v.spk === "spk_1");
  assert.deepEqual([voice.name, voice.side, voice.side_set], ["Andersx", "seller", true], "markup characters are stripped from the name");
  const state = await call(seller, `/api/live/${liveId}`);
  assert.deepEqual(state.json.transcript.map((l: any) => [l.speaker, l.side]), [["You", "seller"], ["Speaker 1", "client"], ["Andersx", "seller"]]);
  const station = await call(seller, `/api/boards/${liveBoard}/station`);
  assert.equal(station.json.voices.find((v: any) => v.spk === "spk_1").side, "seller");
  for (const bad of [{ spk: "spk_x", side: "client" }, { spk: "client-1", side: "client" }, { spk: "spk_1", side: "boss" }, { spk: "spk_1", name: 5 }, {}]) {
    assert.equal((await call(seller, `/api/live/${liveId}/voices`, "POST", bad)).status, 400, JSON.stringify(bad));
  }
  const cleared = await call(seller, `/api/live/${liveId}/voices`, "POST", { spk: "spk_1", name: "", side: "" });
  assert.equal(cleared.json.voices.find((v: any) => v.spk === "spk_1")?.side_set ?? false, false);
  assert.deepEqual(store.voices.get(liveBoard), {}, "a voice with neither name nor side is removed");
});

test("voice names leave with the owner's data export", async () => {
  await call(seller, `/api/live/${liveId}/voices`, "POST", { spk: "spk_0", name: "Maria", side: "client" });
  const exported = store.exportUser(sellerId) as unknown as { meeting_voices: { board_id: string; spk: string; name: string }[] };
  assert.deepEqual(exported.meeting_voices.filter((v) => v.board_id === liveBoard).map((v) => [v.spk, v.name]), [["spk_0", "Maria"]]);
  await call(seller, `/api/live/${liveId}/voices`, "POST", { spk: "spk_0", name: "", side: "" });
});

// ---------- whole case ----------

test("the whole-case view carries all five sections in phase order, each empty one with a gap marker", () => {
  const v = projectCase(emptyBusinessCase(), { language: "en", phase: "all" });
  assert.equal(v.whole, true);
  assert.equal(v.phase, null);
  assert.deepEqual(v.sections.map((s) => s.id), [...PRESENT_PHASES]);
  assert.ok(v.sections.every((s) => s.gap && s.groups.length === 0));
  assert.equal(v.labels.gap, "Not heard yet");
  assert.equal(projectCase(null, { language: "nb", phase: "all" }).sections.length, 5, "no case yet is still five gaps");
  assert.equal(projectCase(null, { language: "nb", phase: "all" }).labels.gap, "Ikke hørt ennå");
  const html = presentHtml(v);
  assert.equal((html.match(/data-gap="1"/g) ?? []).length, 5);
  assert.ok(html.includes("Not heard yet") && html.includes("pr-whole"));
  // One phase and a snapshot are as they were: no gap markers, "Nothing to show yet".
  assert.equal(projectCase(emptyBusinessCase(), { phase: "value" }).whole, false);
  assert.ok(!presentHtml(projectCase(emptyBusinessCase(), { mode: "snapshot" })).includes("data-gap"));
});

test("whole case, filled: hiding the last item of a section turns it into a gap, and the leak test still passes", () => {
  const bc = seeded();
  const v = projectCase(bc, { language: "en", phase: "all" });
  assert.ok(v.sections.every((s) => !s.gap), "the seeded case has something in every phase");
  const objective = itemsOf(bc, "en", new Set()).find((i) => i.phase === "objective")!;
  const hidden = projectCase(bc, { language: "en", phase: "all", hidden: new Set([objective.id]) });
  assert.equal(hidden.sections[0].gap, true);
  assert.ok(!allText(hidden).includes("Grow revenue"));
  for (const language of ["en", "nb"]) {
    const view = projectCase(bc, { language, phase: "all" });
    const text = allText(view) + presentHtml(view);
    assert.ok(!text.includes("LEAK_"), `a marker leaked in the whole-case view (${language})`);
    assertPresentSafe(view);
    assertPresentSafe(projectCase(emptyBusinessCase(), { language, phase: "all" }));
  }
  const frozen = withoutHidden(v, new Set([objective.id]));
  assert.equal(frozen.whole, true);
  assert.equal(frozen.sections[0].gap, true, "a paused whole-case screen keeps Hide working");
  assert.equal(blankView("en").whole, false);
});

test("whole case through the routes: persisted like the phase, Hide, Pause and Blank still apply, a bad pick is ignored", async () => {
  const c = (body: unknown) => call(seller, `/api/live/${liveId}/present/controls`, "POST", body);
  const panel = await c({ phase: "all" });
  assert.equal(panel.json.phase, "all");
  assert.equal((store.prepare("SELECT phase FROM present_controls WHERE meeting_id = ?").get(liveId) as { phase: string }).phase, "all");
  const view = (await call(seller, `/api/live/${liveId}/present`)).json.view;
  assert.equal(view.whole, true);
  assert.deepEqual(view.sections.map((s: any) => s.id), [...PRESENT_PHASES]);
  assert.ok(!JSON.stringify(view).includes("LEAK_"));
  await c({ phase: "everything" });
  assert.equal((await call(seller, `/api/live/${liveId}/present`)).json.view.whole, true, "a bad pick changes nothing");
  const objective = panel.json.items.find((i: any) => i.phase === "objective");
  await c({ hide: objective.id });
  const hiddenView = (await call(seller, `/api/live/${liveId}/present`)).json.view;
  assert.equal(hiddenView.sections[0].gap, true);
  assert.ok(!JSON.stringify(hiddenView).includes("Grow revenue"));
  await c({ show: objective.id });
  await c({ paused: true });
  await c({ phase: "plan" });
  const frozen = (await call(seller, `/api/live/${liveId}/present`)).json.view;
  assert.equal(frozen.paused, true);
  assert.equal(frozen.whole, true, "a paused screen stays on the whole case");
  assert.equal((await call(seller, `/api/live/${liveId}/present/panel`)).json.paused_on, "all");
  await c({ blank: true });
  const blank = (await call(seller, `/api/live/${liveId}/present`)).json.view;
  assert.equal(blank.blank, true);
  assert.equal(blank.sections.length, 0);
  await c({ blank: false });
  await c({ paused: false });
  await c({ phase: "clock" });
  assert.equal((await call(seller, `/api/live/${liveId}/present`)).json.view.whole, false);
});
