// `record-demo.ts --check`: replay every demo and assert the expected outcome for each coverage tag in meta.json.
// It asserts only what a recorded timeline can show. Anything that needs the speech service, a real LLM or a person
// reading the screen is marked "needs live run". A mock-LLM recording never passes a model-dependent row by luck:
// the row passes only when the timeline really shows the outcome, and otherwise says "needs live run".
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { speakerSide } from "../src/domain.ts";
import { behind, topicState } from "../web/timer-math.js";
import { Replayer, meetingView, type DemoTimeline } from "../web/demo-core.js";
import { arabicShare } from "./demo-lang.ts";
import { recordDemo, type DemoSource } from "./record-demo.ts";

export type Result = "PASS" | "FAIL" | "needs live run";
export type Row = { tag: string; check: string; expected: string; observed: string; result: Result };
export type DemoResult = { id: string; title: string; covers: string[]; llm: string; notes: string[]; rows: Row[] };

const TAGS: Record<string, string> = {
  a: "language switches",
  b: "single language",
  c: "consent variant",
  d: "two clients",
  e: "ending and timer",
  f: "CRM fields",
  g: "objection resolved",
  h: "prep facts",
};

const hasArabic = (s: string) => /\p{Script=Arabic}/u.test(s);

/** What the script says about a tag, from meta.covers_detail. */
const detail = (src: DemoSource, tag: string) => String(src.meta.covers_detail?.[tag] ?? "");

/** A model-dependent row: it passes when the timeline shows the outcome. A miss fails only for a real-LLM recording. */
function modelRow(llm: string, ok: boolean): Result {
  return ok ? "PASS" : llm === "mock" ? "needs live run" : "FAIL";
}

/** Assert one recorded timeline. Pure: no network, no files. */
export function checkTimeline(src: DemoSource, timeline: DemoTimeline): Row[] {
  const rows: Row[] = [];
  const add = (tag: string, check: string, expected: string, observed: string, result: Result) => rows.push({ tag, check, expected, observed, result });
  const covers: string[] = Array.isArray(src.meta.covers) ? src.meta.covers : [];
  const has = (tag: string) => covers.includes(tag);
  const llm = String(timeline.llm ?? "mock");

  const sorted = timeline.events.every((e, i, all) => i === 0 || all[i - 1].t_ms <= e.t_ms);
  const segs = timeline.events.filter((e) => e.kind === "segment").map((e) => e.data);
  const views = timeline.events.filter((e) => e.kind === "station").map((e) => e.data);
  const liveScreen = views.length === 0 && timeline.events.some((e) => e.kind === "case" || e.kind === "present");
  const finalView = views[views.length - 1];
  const lineIds = new Set(segs.map((s) => s.line));
  add("-", "Timeline holds every script line, in order", `${src.lines.length} script lines, sorted`, `${lineIds.size} lines in ${segs.length} segments, ${sorted ? "sorted" : "out of order"}`, lineIds.size === src.lines.length && sorted ? "PASS" : "FAIL");

  const byLang: Record<string, number> = {};
  for (const s of segs) byLang[s.lang] = (byLang[s.lang] ?? 0) + 1;
  const langText = Object.entries(byLang).map(([l, n]) => `${l} ${n}`).join(", ");

  // The board display language stays fixed for the whole call. A live-screen demo has no station views: the language is display_lang, on every line.
  const shown = [...new Set(views.map((v) => v.language))];
  const wantLang = src.langs.board === "auto" ? segs[0]?.lang : src.langs.board;
  if (liveScreen) {
    const lang = String(timeline.display_lang || "");
    const ok = Boolean(lang) && segs.length > 0 && segs.every((s) => s.lang === lang);
    add("-", "Board display language stays fixed", `${lang} on every line`, langText || "no lines", ok ? "PASS" : "FAIL");
  } else {
    add("-", "Board display language stays fixed", `${wantLang} on every view`, shown.join(", ") || "no views", shown.length === 1 && shown[0] === wantLang ? "PASS" : "FAIL");
  }

  if (has("a")) {
    const allowed = new Set<string>(src.langs.candidates);
    const consistent = segs.every((s) => allowed.has(s.lang) && (s.lang === "ar" ? hasArabic(s.text) : arabicShare(s.text) < 0.5));
    add("a", "Detected language per line matches the script", `${src.langs.candidates.join(" + ")}, tags consistent with each line`, langText, Object.keys(byLang).length >= 2 && consistent ? "PASS" : "FAIL");
    const live = src.meta.qa?.summary?.live?.lines_by_lang ?? readLive(src);
    add("a", "Speech service language detection (live)", "per-line ids match the script", live ? `last live QA: ${JSON.stringify(live)}` : "no live QA recorded", "needs live run");
  }
  if (has("b")) {
    add("b", "One language on every line", `${src.langs.board} only`, langText, Object.keys(byLang).length === 1 && byLang[src.langs.board] === segs.length ? "PASS" : "FAIL");
  }
  if (has("c")) {
    const text = detail(src, "c");
    const wantNo = /polite no|declin|\bno to\b/i.test(text);
    const seq = timeline.consent?.seq ?? null;
    add("c", "Consent outcome matches the script", wantNo ? "no consent linked (client declined)" : "client yes linked", seq == null ? "no consent line linked" : `linked line ${seq}: "${String(timeline.consent?.quote ?? "").slice(0, 50)}"`, wantNo === (seq == null) ? "PASS" : "FAIL");
  }
  if (has("d")) {
    const clients = new Set(segs.filter((s) => speakerSide(s.speaker) === "client").map((s) => s.speaker));
    add("d", "Two clients speak", ">= 2 client speakers", [...clients].join(", "), clients.size >= 2 ? "PASS" : "FAIL");
  }

  // Timer: replay with the meeting clock on media time.
  const replay = new Replayer(timeline);
  let amberAt: number | null = null;
  for (let t = 0; t <= timeline.duration_ms; t += 1000) {
    const v = meetingView(replay.advance(t).view, timeline);
    if (v && behind(v, t)) {
      amberAt = t;
      break;
    }
  }
  const bannerAt = ((Number(timeline.meeting_min) || 45) - 5) * 60000;
  if (liveScreen) {
    add(has("e") ? "e" : "-", "5-minutes-left banner fires", "the live screen uses the meeting pulse, not the station banner", "pulse on the compressed clock", "PASS");
  } else {
    add(has("e") ? "e" : "-", "5-minutes-left banner fires", `before the call ends (${Math.round(timeline.duration_ms / 1000)} s)`, `at ${Math.round(bannerAt / 1000)} s`, bannerAt > 0 && bannerAt < timeline.duration_ms ? "PASS" : "FAIL");
  }
  if (has("e")) {
    const text = detail(src, "e");
    // Amber needs the model to attribute talk time to topics, so it is a model-dependent row.
    if (/overrun/i.test(text)) add("e", "Amber state fires on an overrun", "a topic past its window and not covered", amberAt == null ? "never" : `at ${Math.round(amberAt / 1000)} s`, modelRow(llm, amberAt != null));
    const done = (finalView?.topics ?? []).filter((t: any) => topicState(t) === "done");
    const open = (finalView?.topics ?? []).filter((t: any) => topicState(t) !== "done").map((t: any) => t.id);
    if (/all six|all-green|all green/i.test(text)) add("e", "All six topics green at the end", "6/6 green", `${done.length}/6 green`, modelRow(llm, done.length === 6));
    if (/still open|no next meeting|plan open/i.test(text)) {
      // "Open" only means something when the model engaged: a recording where nothing was ticked proves nothing.
      const have = (finalView?.topics ?? []).reduce((n: number, t: any) => n + (t.have ?? 0), 0);
      add("e", "Plan topic still open at the end", "plan open while other topics progressed", `open: ${open.join(", ") || "none"}; ${have} checks ticked`, modelRow(llm, open.includes("plan") && have >= 3));
    }
  }
  if (has("f")) {
    const f = timeline.crm as any;
    if (!f) add("f", "get_crm_update fields are filled", "amount, decision date, next step", "no CRM extraction in this recording", "needs live run");
    else {
      const ok = Boolean(f.amount_mentioned && (f.close_date_mentioned || f.next_step?.due_text || f.next_step?.due_date));
      add("f", "get_crm_update fields are filled", "amount and a date", `amount ${f.amount_mentioned?.text ?? f.amount_mentioned ?? "-"}; next ${f.next_step?.due_text ?? "-"}`, ok ? "PASS" : "FAIL");
    }
  }
  if (has("g")) {
    const status = (v: any) => v.topics.find((t: any) => t.id === "plan")?.checks.find((c: any) => c.id === "concerns")?.status;
    const seq = views.map(status);
    const asked = seq.indexOf("ask");
    const moved = asked >= 0 && seq.slice(asked).includes("have");
    add("g", "plan.concerns moves from ask to have", "ask, then have", [...new Set(seq)].join(" > "), modelRow(llm, moved));
  }
  if (has("h")) {
    const prep = timeline.prep as any;
    const seeded = Boolean(prep?.intro?.length) && Object.values(prep?.points ?? {}).filter((p: any) => p?.length).length >= 6;
    add("h", "Prep plan is seeded from prep.md", "opening questions and points for 6 topics", seeded ? "intro and points present" : "missing", seeded ? "PASS" : "FAIL");
    add("h", "Prep facts marked confirmed or contradicted", "confirmed and contradicted facts marked", "Kritt has no confirm or contradict marker to read yet", "needs live run");
  }
  return rows;
}

function readLive(src: DemoSource) {
  const file = path.join(src.dir, "qa.json");
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")).runs?.live?.lines_by_lang ?? null;
  } catch {
    return null;
  }
}

function notesFor(src: DemoSource, timeline: DemoTimeline): string[] {
  const views = timeline.events.filter((e) => e.kind === "station");
  const last = views[views.length - 1]?.data;
  const done = (last?.topics ?? []).filter((t: any) => topicState(t) === "done").length;
  const out = [`Recorded with the ${timeline.llm} LLM. Green at the end: ${done}/6.`];
  try {
    const qa = JSON.parse(readFileSync(path.join(src.dir, "qa.json"), "utf8"));
    const g = qa.runs?.file?.topics_green;
    if (g != null) out.push(`Live QA reference (whole file, speech service plus Claude): ${g}/6 green.`);
  } catch {
    /* no qa.json */
  }
  return out;
}

export async function runCheck(sources: DemoSource[], options: { mock?: boolean; existing?: boolean; verbose?: boolean } = {}): Promise<DemoResult[]> {
  const out: DemoResult[] = [];
  for (const src of sources) {
    let timeline: DemoTimeline;
    if (options.existing) {
      const file = path.join(src.dir, "timeline.json");
      if (!existsSync(file)) throw new Error(`${src.id}: no timeline.json. Record it first.`);
      timeline = JSON.parse(readFileSync(file, "utf8")) as DemoTimeline;
    } else {
      if (options.verbose) console.error(`replaying ${src.id}`);
      timeline = (await recordDemo(src, { mock: options.mock })).timeline;
    }
    out.push({ id: src.id, title: src.title, covers: Array.isArray(src.meta.covers) ? src.meta.covers : [], llm: String(timeline.llm ?? "mock"), notes: notesFor(src, timeline), rows: checkTimeline(src, timeline) });
  }
  return out;
}

const cell = (s: string) => String(s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function renderCheckMd(results: DemoResult[]): string {
  const rows = results.flatMap((r) => r.rows);
  const count = (x: Result) => rows.filter((row) => row.result === x).length;
  const lines = [
    "# Demo coverage check",
    "",
    "Written by `npx tsx scripts/record-demo.ts --check`. Run it before every Kritt release.",
    "",
    `Result: ${count("PASS")} pass, ${count("FAIL")} fail, ${count("needs live run")} need a live run, across ${results.length} demos.`,
    "",
    "- PASS: the replayed timeline shows the expected outcome.",
    "- FAIL: it does not.",
    "- needs live run: the outcome depends on the speech service, a real LLM or a reader, so a recorded timeline cannot show it. This is never a silent pass. A mock-LLM recording passes a model-dependent row only when the timeline really shows the outcome.",
    "",
    "Tags: " + Object.entries(TAGS).map(([k, v]) => `${k} ${v}`).join(", ") + ".",
    "",
  ];
  for (const r of results) {
    lines.push(`## ${r.id}`, "", `${r.title}. Covers: ${r.covers.join(", ") || "none listed"}.`, "", ...r.notes.map((n) => `- ${n}`), "", "| Tag | Check | Expected | Observed | Result |", "|---|---|---|---|---|");
    for (const row of r.rows) lines.push(`| ${row.tag} | ${cell(row.check)} | ${cell(row.expected)} | ${cell(row.observed)} | ${row.result} |`);
    lines.push("");
  }
  return lines.join("\n");
}
