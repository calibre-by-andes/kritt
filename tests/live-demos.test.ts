// The four live-screen demos: precomputed timelines, the real Present projection, no prices, no old replicas.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { allItems } from "../src/business-case-model.ts";
import { assertPresentSafe, hasPrice } from "../src/case-present.ts";
import { containsMethodTerm } from "../src/domain.ts";
import { scanDemos } from "../src/demos.ts";
import { checkTimeline } from "../scripts/demo-check.ts";
import { loadDemoSource } from "../scripts/record-demo.ts";
import { buildLiveDemos, LIVE_DEMO_IDS } from "../scripts/live-demo-scenes.ts";
import { Replayer, stateAt, type DemoTimeline } from "../web/demo-core.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEMOS = path.join(ROOT, "demos");
const OLD = ["ar-blue-oasis-fleet", "ar-en-danabay-coldchain", "de-hagenbrueck-qualitaet", "en-clean-castlebrook-pharmacy", "en-de-ashgrove-instruments", "en-pellmore-lifts", "en-quillon-hotels", "nb-brattvoll-lager", "nb-clean-elvdal-hjemmetjeneste", "nb-kvamsoy-eiendom", "nb-switch-bolgen-sjomat"];

const built = buildLiveDemos();
const byId = (id: string) => built.find((d) => d.id === id)!;

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => strings(x, out));
  return out;
}

test("four live demos, and the old replicas are gone", () => {
  assert.deepEqual(built.map((d) => d.id), [...LIVE_DEMO_IDS]);
  for (const id of OLD) assert.equal(existsSync(path.join(DEMOS, id)), false, id);
  const folders = readdirSync(DEMOS).filter((name) => existsSync(path.join(DEMOS, name, "timeline.json")));
  assert.deepEqual(folders.sort(), [...LIVE_DEMO_IDS].sort());
});

test("committed files match the builder, and the shipped demos are silent", () => {
  for (const demo of built) {
    const dir = path.join(DEMOS, demo.id);
    assert.equal(existsSync(path.join(dir, "audio.mp3")), false, demo.id);
    assert.equal(readFileSync(path.join(dir, "script.txt"), "utf8"), demo.script);
    assert.equal(readFileSync(path.join(dir, "prep.md"), "utf8"), demo.prep);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "timeline.json"), "utf8")), demo.timeline);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "captions.json"), "utf8")), demo.captions);
    assert.equal((demo.timeline as { audio?: boolean }).audio, false);
    const meta = JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8")) as { audio: string; tts: { model: string }; voices: Record<string, { eleven_voice_id?: string; azure_voice?: string }> };
    assert.equal(meta.audio, "silent");
    assert.equal(meta.tts.model, "eleven_multilingual_v2");
    for (const voice of Object.values(meta.voices)) {
      assert.match(voice.eleven_voice_id || "", /^[A-Za-z0-9]{16,}$/);
      assert.equal(voice.azure_voice, undefined);
    }
  }
  const listed = scanDemos(DEMOS);
  assert.deepEqual([...listed.keys()].sort(), [...LIVE_DEMO_IDS].sort());
  for (const entry of listed.values()) assert.equal(entry.audio, false);
});

test("replay is stable, captions explain the screen, and nothing carries a price", () => {
  for (const demo of built) {
    const tl = demo.timeline;
    assert.ok(tl.duration_ms > 60_000, demo.id);
    const replay = new Replayer(tl);
    for (let t = 0; t <= tl.duration_ms; t += 5000) assert.deepEqual(replay.advance(t), stateAt(tl, t), `${demo.id} at ${t}`);
    const mid = Math.floor(tl.duration_ms / 2);
    assert.deepEqual(replay.advance(mid), stateAt(tl, mid), `${demo.id} seek back`);
    assert.ok(stateAt(tl, tl.duration_ms).segments.length > stateAt(tl, 0).segments.length, demo.id);
    assert.ok(demo.captions.length >= 4, demo.id);
    assert.ok(demo.captions.every((c, i) => c.title && c.body && c.target.startsWith("#") && c.t_ms < tl.duration_ms && (i === 0 || c.t_ms >= demo.captions[i - 1].t_ms + 4000)));
    for (const text of strings({ timeline: tl, captions: demo.captions, prep: demo.prep, script: demo.script, meta: demo.meta })) {
      assert.equal(hasPrice(text), false, `${demo.id}: ${text.slice(0, 80)}`);
    }
    const present = tl.events.filter((e) => e.kind === "present").map((e) => e.data);
    assert.ok(present.length >= 1, demo.id);
    for (const view of present) {
      assertPresentSafe(view);
      for (const text of strings(view)) assert.equal(containsMethodTerm(text), false, text);
    }
  }
});

test("a confirmed line is a client's own words, and a prep draft is in the prep notes", () => {
  const linesOf = (id: string, side?: string) =>
    byId(id).timeline.events.filter((e) => e.kind === "segment" && (!side || e.data.side === side)).map((e) => e.data.text as string);
  for (const demo of built) {
    // The Present follow-on continues the workshop, so a line confirmed there still counts.
    const earlier = demo.id === "present-whole-case" ? "harbor-workshop" : "";
    const saidBlob = [...linesOf(demo.id), ...(earlier ? linesOf(earlier) : [])].join("\n");
    const clientBlob = [...linesOf(demo.id, "client"), ...(earlier ? linesOf(earlier, "client") : [])].join("\n");
    const prep = demo.prep + (earlier ? byId(earlier).prep : "");
    for (const event of demo.timeline.events) {
      if (event.kind !== "case") continue;
      for (const { item } of allItems(event.data.bc)) {
        for (const source of item.sources) {
          if (source.prep_case_id) assert.ok(prep.includes(source.quote), `${demo.id} prep missing ${source.quote}`);
          if (!source.meeting_board_id) continue;
          assert.ok(saidBlob.includes(source.quote), `${demo.id} never says: ${source.quote}`);
          if (item.status === "confirmed") assert.ok(clientBlob.includes(source.quote), `${demo.id} confirms without the client: ${source.quote}`);
        }
      }
    }
  }
});

test("workshop: 75 minutes compressed, Say next, Present and Whole case", () => {
  const demo = byId("harbor-workshop");
  const tl = demo.timeline as DemoTimeline & { meeting?: { type: string; slot_min: number; compressed: boolean } };
  assert.equal(tl.meeting?.type, "workshop");
  assert.equal(tl.meeting?.slot_min, 75);
  assert.equal(tl.meeting?.compressed, true);
  assert.ok(tl.duration_ms >= 330_000 && tl.duration_ms <= 390_000);
  assert.ok(tl.events.some((e) => e.kind === "coach" && e.data.say));
  const present = tl.events.filter((e) => e.kind === "present").map((e) => e.data);
  assert.ok(present.some((v) => v.phase?.id === "objective"));
  assert.ok(present.some((v) => v.whole === true));
  const early = stateAt(tl, 0);
  assert.equal(early.case.bc.corporate_objective.status, "hypothesis");
  const late = stateAt(tl, tl.duration_ms);
  assert.equal(late.case.bc.corporate_objective.status, "confirmed");
  assert.equal(late.present.whole, true);
  assert.ok(late.case.bc.scores.fit > early.case.bc.scores.fit);
});

test("discovery: four named voices, two on each side, and the four scores", () => {
  const demo = byId("en-discovery-calderwell");
  const tl = demo.timeline;
  const speakers = new Map<string, string>();
  for (const event of tl.events) {
    if (event.kind === "segment") speakers.set(event.data.voice.spk, event.data.side);
  }
  assert.equal(speakers.size, 4);
  assert.equal([...speakers.values()].filter((s) => s === "seller").length, 2);
  assert.equal([...speakers.values()].filter((s) => s === "client").length, 2);
  const late = stateAt(tl, tl.duration_ms);
  const scores = late.case.bc.scores;
  assert.equal(scores.weakest, "power");
  assert.ok(scores.fit >= 2 && scores.value >= 2 && scores.plan >= 2);
  assert.equal(late.case.bc.corporate_objective.status, "confirmed");
  assert.ok(late.case.bc.rows.some((r: { initiative: { status: string } }) => r.initiative.status === "hypothesis"));
  const html = readFileSync(path.join(ROOT, "web", "demo.js"), "utf8");
  assert.match(html, /lineHtml/);
});

test("Norwegian kickoff is Norwegian, with English beside the captions", () => {
  const demo = byId("nb-kickoff-fjellbro");
  assert.equal(demo.timeline.display_lang, "nb");
  assert.ok(demo.timeline.events.filter((e) => e.kind === "segment").every((e) => e.data.lang === "nb"));
  assert.ok(demo.captions.every((c) => c.en?.title && c.en.body));
  const coach = demo.timeline.events.find((e) => e.kind === "coach");
  assert.match(coach?.data.say || "", /[æøåÆØÅ]/);
  const present = demo.timeline.events.find((e) => e.kind === "present");
  assert.equal(present?.data.labels.draft, "Utkast – stemmer dette?");
});

test("Present follow-on walks Whole case, a gap, Hide, Pause and Blank", () => {
  const demo = byId("present-whole-case");
  const tl = demo.timeline;
  assert.ok(tl.duration_ms < 200_000);
  const views = tl.events.filter((e) => e.kind === "present").map((e) => e.data);
  assert.ok(views.some((v) => v.whole && v.sections.some((s: { gap: boolean }) => s.gap)));
  assert.ok(views.some((v) => v.whole && v.sections.every((s: { gap: boolean }) => !s.gap)));
  assert.ok(views.some((v) => v.paused === true));
  assert.ok(views.some((v) => v.blank === true));
  const hidden = views.filter((v) => v.whole && !v.blank);
  assert.ok(hidden.some((v) => !strings(v).some((t) => t.includes("One fault log"))));
});

test("the old coverage check accepts a live-screen timeline", () => {
  for (const id of LIVE_DEMO_IDS) {
    const src = loadDemoSource(path.join(DEMOS, id));
    const rows = checkTimeline(src, JSON.parse(readFileSync(path.join(DEMOS, id, "timeline.json"), "utf8")) as DemoTimeline);
    const failed = rows.filter((r) => r.result === "FAIL");
    assert.deepEqual(failed, [], id);
  }
});
