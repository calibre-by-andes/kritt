// Records a guided demo. It plays a demo call through the real Kritt pipeline once, line by line at its timestamps, and
// writes what the screen showed, so the public player can replay it with no AI or speech calls.
//
//   npx tsx scripts/record-demo.ts                  record every matrix demo (meta.covers_detail) that has audio and a script
//   npx tsx scripts/record-demo.ts <id> [<id>...]   record some
//   npx tsx scripts/record-demo.ts --check          replay every demo, assert the expected outcome, write demos/CHECK.md
//   npx tsx scripts/record-demo.ts --check --existing   assert on the recorded timeline.json files without replaying
//
// The language of each line comes from the script and meta.json, never from audio. The LLM is the one the environment
// provides (ANTHROPIC_API_KEY), or the built-in mock when there is none or KRITT_FORCE_MOCK=1. Run it by hand, never in production.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { notesForFields, createCrmFields } from "../src/crm-fields.ts";
import { parseFixture, type FixtureLine } from "../src/fixtures.ts";
import { LANGUAGES, type Lang } from "../src/i18n.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { speakerSide } from "../src/domain.ts";
import type { PrepPlan } from "../src/prep.ts";
import { plannedMinutes, type TopicId } from "../src/station.ts";
import { FIELD_META } from "../src/types.ts";
import type { DemoCaption, DemoEvent, DemoTimeline } from "../web/demo-core.js";
import { draftCaptions } from "./demo-captions.ts";
import { demoLangs, splitLines, type DemoLangs } from "./demo-lang.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEMOS_DIR = path.join(ROOT, "demos");

export type DemoSource = {
  id: string;
  dir: string;
  meta: Record<string, any>;
  lines: FixtureLine[];
  prepText: string;
  hasAudio: boolean;
  langs: DemoLangs;
  title: string;
};

/** The script is script.timed.txt (seconds per line) or script.txt in the same format. */
export function loadDemoSource(dir: string): DemoSource {
  const scriptFile = ["script.timed.txt", "script.txt"].map((n) => path.join(dir, n)).find((f) => existsSync(f));
  if (!scriptFile) throw new Error(`${dir}: no script.timed.txt or script.txt`);
  const fixture = parseFixture(readFileSync(scriptFile, "utf8"));
  if (!fixture.lines.length) throw new Error(`${scriptFile}: no timed lines. Expected "[start-end] speaker: text"`);
  const metaFile = path.join(dir, "meta.json");
  const meta = existsSync(metaFile) ? (JSON.parse(readFileSync(metaFile, "utf8")) as Record<string, any>) : {};
  const prepFile = path.join(dir, "prep.md");
  const id = String(meta.id || fixture.id || path.basename(dir));
  return {
    id,
    dir,
    meta,
    lines: fixture.lines,
    prepText: existsSync(prepFile) ? readFileSync(prepFile, "utf8") : "",
    hasAudio: ["audio.mp3", "audio.wav"].some((n) => existsSync(path.join(dir, n))),
    langs: demoLangs(meta, fixture.lang),
    title: String(meta.title || fixture.title || id),
  };
}

/** Every demo folder that has audio and a timed script. */
export function listDemoSources(root = DEMOS_DIR): DemoSource[] {
  const out: DemoSource[] = [];
  for (const name of readdirSync(root).sort()) {
    const dir = path.join(root, name);
    if (!existsSync(path.join(dir, "audio.mp3")) && !existsSync(path.join(dir, "audio.wav"))) continue;
    if (!existsSync(path.join(dir, "script.timed.txt")) && !existsSync(path.join(dir, "script.txt"))) continue;
    try {
      out.push(loadDemoSource(dir));
    } catch (error) {
      console.error(`skip ${name}: ${error instanceof Error ? error.message : error}`);
    }
  }
  return out;
}

export type RecordOptions = {
  /** Force the built-in mock LLM. Default: mock when ANTHROPIC_API_KEY is unset. */
  mock?: boolean;
  /** Log progress to stderr. */
  verbose?: boolean;
};

type Json = Record<string, any>;

/** A station view as the player needs it: no ids, no wall-clock times, no latency numbers. */
function normalizeView(view: Json, meetingMin: number, plan: PrepPlan | null): Json {
  const { board_id: _b, server_now: _s, updated_at: _u, last_pass: _l, passes: _p, prep: _prep, ...rest } = view;
  // The API allows meetings of 15 minutes or more, but a demo call is shorter. Topic windows follow the demo's own length.
  const minutes = plannedMinutes(meetingMin, plan);
  const topics = (rest.topics as Json[]).map((t) => ({ ...t, minutes: minutes[t.id as TopicId] ?? t.minutes }));
  return { ...rest, topics, meeting: { length_min: meetingMin, started_at: null, paused_ms: 0, paused_at: null } };
}

function compactBoard(bundle: Json): Json {
  const items = (bundle.items as Json[])
    .filter((i) => i.status === "active")
    .map((i) => ({ field: i.field, label: i.label, text: String(i.text).slice(0, 240) }));
  const f = bundle.factors as Json;
  return { items, factors: { visionmatch: f.visionmatch.score_vault, value: f.value.score_vault, power: f.power.score_vault, plan: f.plan.score_vault }, qualified: Boolean(f.qualified) };
}

/** Record one demo. Returns the timeline and the captions draft. Writes nothing. */
export async function recordDemo(src: DemoSource, options: RecordOptions = {}): Promise<{ timeline: DemoTimeline; captions: DemoCaption[] }> {
  const log = (m: string) => options.verbose && console.error(`[${src.id}] ${m}`);
  const tmp = mkdtempSync(path.join(tmpdir(), "kritt-demo-"));
  const useMock = options.mock ?? !process.env.ANTHROPIC_API_KEY;
  const config = loadConfig({
    ...process.env,
    KRITT_DB: path.join(tmp, "kritt.sqlite"),
    KRITT_SEED_DEMO: "0",
    KRITT_PASSWORD_LOGIN: "1",
    KRITT_REGISTRATION: "open",
    KRITT_STATION_DEBOUNCE_MS: "1",
    KRITT_STATION_MAX_WAIT_MS: "20",
    EXTRACT_DEBOUNCE_MS: "1",
    KRITT_TIMING: "0",
    ...(useMock ? { KRITT_FORCE_MOCK: "1", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "" } : { ELEVENLABS_API_KEY: "" }),
  });
  const app = createApp(config, { demosDir: path.join(tmp, "none") });
  const port = await app.listen(0);
  const base = `http://127.0.0.1:${port}`;
  let cookie = "";
  const call = async (method: string, pathname: string, body?: unknown, raw?: { bytes: Buffer; headers: Record<string, string> }): Promise<Json> => {
    const res = await fetch(base + pathname, {
      method,
      headers: { cookie, ...(body ? { "content-type": "application/json" } : {}), ...(raw?.headers ?? {}) },
      body: raw ? new Uint8Array(raw.bytes) : body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as Json;
    if (!res.ok) throw new Error(`${method} ${pathname}: ${res.status} ${data.error ?? ""}`);
    return data;
  };

  try {
    const email = "recorder@kritt.local";
    const json = { "content-type": "application/json" };
    await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: "Recorder", password: "long-password" }) });
    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
    cookie = (login.headers.get("set-cookie") || "").split(";")[0];
    await call("POST", "/api/me/consent", { accept: true, version: PRIVACY_VERSION });

    // Languages: one per line, from the script. The first line sets the display language of an Auto board.
    const parts = splitLines(src.lines, src.langs.candidates);
    const display: Lang = src.langs.board === "auto" ? parts[0].lang : (src.langs.board as Lang);

    const last = src.lines[src.lines.length - 1].end_ms;
    const metaSeconds = Number(src.meta.audio?.duration_s ?? src.meta.duration_s ?? 0);
    const duration_ms = Math.max(last + 1500, Math.round(metaSeconds * 1000));
    const meetingMin = Math.max(6, Math.ceil(duration_ms / 60000) + 2);

    const board = await call("POST", "/api/boards", { opportunity_name: src.title.slice(0, 80), language: src.langs.board });
    const boardId = board.id as string;
    if (src.langs.board === "auto") await call("PATCH", `/api/boards/${boardId}`, { detected_language: display });
    await call("POST", `/api/boards/${boardId}/station/meeting`, { length_min: 15 });
    if (src.prepText.trim()) {
      await call("POST", `/api/boards/${boardId}/prep`, undefined, { bytes: Buffer.from(src.prepText, "utf8"), headers: { "x-filename": "prep.md", "content-type": "text/markdown" } });
    }
    const prepInfo = src.prepText.trim() ? await call("GET", `/api/boards/${boardId}/prep`) : null;
    const prepPlan = (prepInfo?.plan as PrepPlan | undefined) ?? null;
    const session = await call("POST", `/api/boards/${boardId}/sessions`, { kind: "video" });
    await call("POST", `/api/sessions/${session.id}/consent`, { checkbox: true });

    const events: DemoEvent[] = [];
    let lastView = "";
    let lastBoard = "";
    const capture = async (t_ms: number) => {
      const view = normalizeView(await call("GET", `/api/boards/${boardId}/station`), meetingMin, prepPlan);
      const key = JSON.stringify(view);
      if (key !== lastView) {
        lastView = key;
        events.push({ t_ms, kind: "station", data: view });
      }
      const snap = compactBoard(await call("GET", `/api/boards/${boardId}`));
      const bkey = JSON.stringify(snap);
      if (bkey !== lastBoard) {
        lastBoard = bkey;
        events.push({ t_ms, kind: "board", data: snap });
      }
    };
    await capture(0);

    for (let i = 0; i < parts.length; i++) {
      const line = parts[i];
      const before = (await call("GET", `/api/boards/${boardId}/station`)).passes as number;
      const posted = await call("POST", `/api/sessions/${session.id}/segments`, {
        segments: [{ speaker: line.speaker, channel: "mixed", start_ms: line.start_ms, end_ms: line.end_ms, text: line.text, lang: line.lang, stt_confidence: line.stt_confidence }],
      });
      const seq = (posted.segments as Json[])[0].seq as number;
      events.push({ t_ms: line.start_ms, kind: "segment", data: { seq, line: line.line, speaker: line.speaker, side: speakerSide(line.speaker), text: line.text, lang: line.lang, start_ms: line.start_ms, end_ms: line.end_ms } });
      // Wait for the station pass and the board pass this line caused.
      const stationDone = (async () => {
        const until = Date.now() + 60_000;
        while (Date.now() < until) {
          if (((await call("GET", `/api/boards/${boardId}/station`)).passes as number) > before) return;
          await new Promise((r) => setTimeout(r, 15));
        }
      })();
      await Promise.all([call("POST", `/api/sessions/${session.id}/extract`, { tier: "fast" }), stationDone]);
      await capture(line.end_ms);
      if (i % 10 === 9) log(`${i + 1}/${parts.length} segments`);
    }

    const final = await call("GET", `/api/boards/${boardId}`);
    const consentSession = (final.sessions as Json[])[0];
    const consentSeg = (final.segments as Json[]).find((s) => s.id === consentSession.consent_segment_id);
    const crmSource = createCrmFields(config);
    let crm: Json | null = null;
    if (crmSource.name === "claude") {
      const items = final.items as Json[];
      const got = await crmSource.get(boardId, notesForFields(items.filter((x) => x.status === "active") as Parameters<typeof notesForFields>[0]), items.find((x) => x.field === "next_advance")?.id ?? null);
      if (got.available) crm = got.fields as Json;
    }

    const plan = prepPlan as Json | null;
    const names = [...new Set(parts.map((p) => p.lang))].map((l) => LANGUAGES[l].english);
    const timeline: DemoTimeline = {
      id: src.id,
      lang: src.langs.board,
      lang_label: names.join(" + "),
      display_lang: display,
      title: src.title,
      industry: String(src.meta.industry ?? ""),
      duration_ms,
      meeting_min: meetingMin,
      llm: useMock ? "mock" : "claude",
      speakers: [...new Set(src.lines.map((l) => l.speaker))],
      field_titles: Object.fromEntries(FIELD_META.map((m) => [m.field, m.title])),
      consent: { seq: consentSeg?.seq ?? null, quote: consentSeg?.text ?? null },
      crm,
      prep: plan ? { intro: plan.intro, order: (plan.sequence as Json[]).map((s) => s.topic), points: plan.points } : null,
      events: events.sort((a, b) => a.t_ms - b.t_ms),
    };
    return { timeline, captions: draftCaptions(timeline) };
  } finally {
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Write timeline.json and captions.json into `outDir`. Existing captions are kept unless `overwriteCaptions`, because a person edits them. */
export function writeDemo(outDir: string, result: { timeline: DemoTimeline; captions: DemoCaption[] }, overwriteCaptions = false) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "timeline.json"), JSON.stringify(result.timeline));
  const captionsFile = path.join(outDir, "captions.json");
  if (overwriteCaptions || !existsSync(captionsFile)) writeFileSync(captionsFile, JSON.stringify(result.captions, null, 2) + "\n");
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const ids = args.filter((a) => !a.startsWith("--"));
  const all = listDemoSources();
  // By default only the coverage-matrix demos (those with covers and covers_detail). Older pre-matrix folders are recorded by naming their id.
  const chosen = ids.length ? all.filter((s) => ids.includes(s.id)) : all.filter((s) => Array.isArray(s.meta.covers) && s.meta.covers.length && s.meta.covers_detail);
  for (const id of ids) if (!chosen.some((s) => s.id === id)) throw new Error(`Unknown demo ${id}. Found: ${all.map((s) => s.id).join(", ")}`);
  const mock = flags.has("--mock") ? true : undefined;
  if (flags.has("--check")) {
    const { runCheck, renderCheckMd } = await import("./demo-check.ts");
    const results = await runCheck(chosen, { mock, existing: flags.has("--existing"), verbose: true });
    writeFileSync(path.join(DEMOS_DIR, "CHECK.md"), renderCheckMd(results));
    const failed = results.flatMap((r) => r.rows).filter((row) => row.result === "FAIL").length;
    console.error(`wrote demos/CHECK.md (${failed} failing)`);
    process.exitCode = failed ? 1 : 0;
    return;
  }
  for (const src of chosen) {
    if (src.meta.surface === "live") throw new Error(`${src.id} is a live-screen demo. Rebuild it with: npx tsx scripts/build-live-demos.ts`);
    console.error(`recording ${src.id} (${src.lines.length} lines, board ${src.langs.board}, ${src.langs.candidates.join("+")})`);
    const result = await recordDemo(src, { mock, verbose: true });
    writeDemo(src.dir, result, flags.has("--captions"));
    console.error(`  ${result.timeline.events.length} events, ${result.captions.length} captions, llm ${result.timeline.llm}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
