// Guided demo player: timeline replay, the public demo routes, the recorder and the --check table.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";
import { scanDemos } from "../src/demos.ts";
import { Replayer, captionAt, isRtl, meetingView, momentAfter, momentBefore, stateAt, type DemoTimeline } from "../web/demo-core.js";
import { draftCaptions } from "../scripts/demo-captions.ts";
import { checkTimeline, renderCheckMd, runCheck } from "../scripts/demo-check.ts";
import { demoLangs, lineLang, splitLines } from "../scripts/demo-lang.ts";
import { loadDemoSource, recordDemo, writeDemo } from "../scripts/record-demo.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = () => mkdtempSync(path.join(tmpdir(), "kritt-demotest-"));

/** A tone as a 16-bit mono wav, standing in for audio. */
function toneWav(seconds: number, rate = 8000): Buffer {
  const n = Math.round(seconds * rate);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

// ---------- replay ----------

const synthetic: DemoTimeline = {
  id: "t",
  lang: "en",
  title: "T",
  duration_ms: 10000,
  prep: null,
  events: [
    { t_ms: 0, kind: "station", data: { n: 0 } },
    { t_ms: 1000, kind: "segment", data: { text: "a" } },
    { t_ms: 1000, kind: "station", data: { n: 1 } },
    { t_ms: 3000, kind: "segment", data: { text: "b" } },
    { t_ms: 3000, kind: "board", data: { items: ["x"] } },
    { t_ms: 3000, kind: "station", data: { n: 2 } },
    { t_ms: 7000, kind: "segment", data: { text: "c" } },
    { t_ms: 7000, kind: "station", data: { n: 3 } },
  ],
};

test("replay: forward to t and a seek to t give the same state, including after going backwards", () => {
  const forward = new Replayer(synthetic);
  for (let t = 0; t <= 10000; t += 250) {
    const f = JSON.parse(JSON.stringify(forward.advance(t)));
    assert.deepEqual(f, JSON.parse(JSON.stringify(stateAt(synthetic, t))), `at ${t}`);
  }
  // Seek back from the end: the state is rebuilt from the start, not patched.
  const r = new Replayer(synthetic);
  r.advance(9000);
  assert.deepEqual(r.advance(2000), stateAt(synthetic, 2000));
  assert.deepEqual(r.state.segments.map((s) => s.text), ["a"]);
  assert.equal(r.state.view.n, 1);
  assert.equal(r.state.board, null, "the board event at 3000 is not applied at 2000");
  assert.deepEqual(r.advance(3000).segments.map((s) => s.text), ["a", "b"]);
  assert.deepEqual(r.seek(0).segments, []);
  assert.equal(r.state.view.n, 0);
});

test("replay: events given out of order are applied by time, and equal times keep recorded order", () => {
  const shuffled: DemoTimeline = { ...synthetic, events: [...synthetic.events].reverse() };
  assert.deepEqual(stateAt(shuffled, 3000).segments.map((s) => s.text), ["a", "b"]);
  assert.equal(stateAt(shuffled, 3000).view.n, 2);
});

test("captions: shown for 6 s or until the next one, and moments step between caption times", () => {
  const caps = [
    { t_ms: 1000, title: "a", body: "", target: "#x" },
    { t_ms: 5000, title: "b", body: "", target: "#y" },
    { t_ms: 20000, title: "c", body: "", target: "#z" },
  ];
  assert.equal(captionAt(caps, 500), null);
  assert.equal(captionAt(caps, 1000)?.title, "a");
  assert.equal(captionAt(caps, 4999)?.title, "a");
  assert.equal(captionAt(caps, 5000)?.title, "b", "the next caption replaces the previous one");
  assert.equal(captionAt(caps, 11000), null, "6 s after the caption");
  assert.equal(momentAfter(caps, 0, 30000), 1000);
  assert.equal(momentAfter(caps, 5000, 30000), 20000);
  assert.equal(momentAfter(caps, 20000, 30000), 30000);
  assert.equal(momentBefore(caps, 5200), 1000, "within 1.5 s of a moment it goes to the one before");
  assert.equal(momentBefore(caps, 7000), 5000);
  assert.equal(momentBefore(caps, 800), 0);
  assert.equal(isRtl("ar"), true);
  assert.equal(isRtl("nb"), false);
});

test("meeting clock follows media time", () => {
  const v = meetingView({ topics: [], meeting: { length_min: 45 } }, { meeting_min: 9 });
  assert.equal(v.meeting.length_min, 9);
  assert.equal(Date.parse(v.meeting.started_at), 0, "elapsed = media time");
  assert.equal(meetingView(null, null), null);
});

// ---------- languages ----------

test("languages: board setting and call languages come from meta, per-line tags from the text", () => {
  assert.deepEqual(demoLangs({ board: "Auto", lang: "ar+en (Gulf Arabic-English code-switching)" }, "auto"), { board: "auto", candidates: ["ar", "en"] });
  assert.deepEqual(demoLangs({ board: "nb", lang: "nb" }, "nb"), { board: "nb", candidates: ["nb"] });
  assert.deepEqual(demoLangs({ board: "auto", lang: "en with German second client" }, "auto").candidates, ["en", "de"]);
  assert.deepEqual(demoLangs({ board: "auto", lang: "nb (switches to en mid-call)" }, "auto").candidates, ["nb", "en"]);
  assert.deepEqual(demoLangs({}, "nb"), { board: "nb", candidates: ["nb"] });
  assert.equal(lineLang("مشكورة، خلينا نبدأ بالـ objective اللي تبين توصلين له", ["ar", "en"], null), "ar");
  assert.equal(lineLang("Thirty trucks", ["ar", "en"], "ar"), "en");
  const parts = splitLines([{ speaker: "seller", text: "Thirty trucks. وكم ياخذ الـ setup؟", start_ms: 0, end_ms: 4000, stt_confidence: 0.9 }], ["ar", "en"]);
  assert.deepEqual(parts.map((p) => p.lang), ["en", "ar"]);
  assert.equal(parts[0].start_ms, 0);
  assert.equal(parts[0].end_ms, parts[1].start_ms);
  assert.equal(parts[1].end_ms, 4000);
});

// ---------- recorder ----------

async function recordFixture() {
  const dir = tmp();
  copyFileSync(path.join(ROOT, "fixtures", "verksted.txt"), path.join(dir, "script.txt"));
  writeFileSync(path.join(dir, "audio.wav"), toneWav(2));
  writeFileSync(path.join(dir, "prep.md"), "# Verksted Øst\n\nMøte om dekk og service. Vi vil vite hva som hindrer flere bookinger.\n\n## Mål\n- Mer omsetning før påske\n");
  writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ id: "verksted-test", title: "Verksted Øst", board: "nb", covers: ["b", "c"], covers_detail: { c: "plain yes" } }));
  const src = loadDemoSource(dir);
  const result = await recordDemo(src, { mock: true });
  return { dir, src, ...result };
}

test("recorder: fixtures/verksted.txt with a tone wav gives a valid timeline (mock LLM)", async () => {
  const { dir, src, timeline, captions } = await recordFixture();
  assert.equal(timeline.id, "verksted-test");
  assert.equal(timeline.llm, "mock");
  assert.equal(timeline.display_lang, "nb");
  assert.ok(timeline.duration_ms >= src.lines[src.lines.length - 1].end_ms);
  const segs = timeline.events.filter((e) => e.kind === "segment");
  assert.equal(segs.length, src.lines.length);
  assert.ok(segs.every((e) => e.data.lang === "nb" && typeof e.data.text === "string"));
  assert.deepEqual(segs.map((e) => e.t_ms), src.lines.map((l) => l.start_ms), "a segment is stamped with the start of its line");
  assert.ok(timeline.events.every((e, i, all) => i === 0 || all[i - 1].t_ms <= e.t_ms), "sorted by media time");
  const views = timeline.events.filter((e) => e.kind === "station").map((e) => e.data);
  assert.ok(views.length >= 2, "an empty view at 0 and later changes");
  assert.equal(timeline.events[0].kind, "station");
  assert.equal(timeline.events[0].t_ms, 0);
  assert.ok(views.every((v) => v.language === "nb" && v.topics.length === 6 && !("board_id" in v) && !("server_now" in v)));
  assert.ok(views[views.length - 1].topics.some((t: any) => t.have > 0), "the mock model ticks at least one check");
  assert.ok(Array.isArray((timeline.prep as any).intro) && (timeline.prep as any).order.length === 6, "the prep result is in the timeline");
  assert.ok((views[0].topics[0].points as string[]).length >= 1, "prep points are on the cards from the start");
  assert.ok(timeline.meeting_min && timeline.meeting_min >= 6);
  assert.ok(timeline.events.some((e) => e.kind === "board"));
  assert.equal(timeline.consent?.seq, 1, "the first line is the client's yes");
  // Captions: valid shape, ascending, inside the call, at least the opening card.
  assert.ok(captions.length >= 1 && captions[0].target === "#opening");
  assert.ok(captions.every((c, i) => c.title && c.body && c.target && c.t_ms < timeline.duration_ms && (i === 0 || captions[i - 1].t_ms + 4000 <= c.t_ms)));
  assert.deepEqual(draftCaptions(timeline), captions, "the draft is deterministic");
  // Written files load and the player's replay of the written timeline matches the recorded one.
  writeDemo(dir, { timeline, captions });
  const back = JSON.parse(readFileSync(path.join(dir, "timeline.json"), "utf8")) as DemoTimeline;
  const mid = Math.floor(timeline.duration_ms / 2);
  assert.deepEqual(stateAt(back, mid), stateAt(timeline, mid));
  const r = new Replayer(back);
  for (let t = 0; t <= back.duration_ms; t += 500) r.advance(t);
  assert.deepEqual(r.advance(mid), stateAt(back, mid), "seeking back to the middle matches a forward run to the middle");
});

test("check: asserts what a timeline can show and marks the rest 'needs live run'", async () => {
  const { src, timeline } = await recordFixture();
  const rows = checkTimeline(src, timeline);
  const by = (check: string) => rows.find((r) => r.check.startsWith(check))!;
  assert.equal(by("Timeline holds every script line").result, "PASS");
  assert.equal(by("Board display language stays fixed").result, "PASS");
  assert.equal(by("One language on every line").result, "PASS");
  assert.equal(by("Consent outcome").result, "PASS");
  assert.equal(by("5-minutes-left banner").result, "PASS");
  // A broken timeline fails the rows it breaks.
  const broken: DemoTimeline = { ...timeline, events: timeline.events.map((e) => (e.kind === "station" && e.t_ms > 20000 ? { ...e, data: { ...e.data, language: "en" } } : e)) };
  assert.equal(checkTimeline(src, broken).find((r) => r.check.startsWith("Board display language"))!.result, "FAIL");
  // Model-dependent rows never pass by luck on a mock recording and never fail either.
  const asks = { ...src, meta: { ...src.meta, covers: ["f", "g", "h"] } };
  const mocked = checkTimeline(asks, { ...timeline, crm: null });
  assert.equal(mocked.find((r) => r.check.startsWith("get_crm_update"))!.result, "needs live run");
  assert.equal(mocked.find((r) => r.check.startsWith("Prep facts"))!.result, "needs live run");
  assert.ok(["PASS", "needs live run"].includes(mocked.find((r) => r.check.startsWith("plan.concerns"))!.result));
  const real = checkTimeline({ ...asks, meta: { ...asks.meta, covers: ["g"] } }, { ...timeline, llm: "claude" });
  assert.ok(["PASS", "FAIL"].includes(real.find((r) => r.check.startsWith("plan.concerns"))!.result), "a real-LLM miss is a FAIL");
  const md = renderCheckMd([{ id: src.id, title: src.title, covers: ["b"], llm: "mock", notes: ["n"], rows }]);
  assert.match(md, /^# Demo coverage check/);
  assert.match(md, /\| Tag \| Check \| Expected \| Observed \| Result \|/);
});

test("check: runCheck replays a demo folder end to end", async () => {
  const { src } = await recordFixture();
  const [res] = await runCheck([src], { mock: true });
  assert.equal(res.llm, "mock");
  assert.ok(res.rows.length >= 4);
  assert.ok(res.rows.every((r) => ["PASS", "FAIL", "needs live run"].includes(r.result)));
  assert.equal(res.rows.filter((r) => r.result === "FAIL").length, 0);
});

// ---------- routes ----------

function demoFolder(root: string, id: string, files: Record<string, string | Buffer>) {
  const dir = path.join(root, id);
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), body);
}

test("demo routes: allow-list from folders, no traversal, private files stay private, cache headers, Range", async () => {
  const root = tmp();
  const timeline = JSON.stringify({ id: "good", title: "Good demo", industry: "x", lang_label: "English", duration_ms: 5000, events: [] });
  demoFolder(root, "good", { "audio.mp3": Buffer.from("0123456789"), "timeline.json": timeline, "captions.json": "[]", "meta.json": "{\"secret\":1}", "prep.md": "private" });
  demoFolder(root, "no-timeline", { "audio.mp3": "x" });
  demoFolder(root, "no-audio", { "timeline.json": timeline });
  demoFolder(root, "Bad_Id", { "audio.mp3": "x", "timeline.json": timeline });
  writeFileSync(path.join(root, "secret.txt"), "outside");
  assert.deepEqual([...scanDemos(root).keys()], ["good", "no-audio"]);
  assert.equal(scanDemos(root).get("good")?.audio, true);
  assert.equal(scanDemos(root).get("no-audio")?.audio, false);

  const app = createApp(loadConfig({ ...process.env, KRITT_DB: path.join(tmp(), "k.sqlite"), KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "" }), { demosDir: root });
  // A demo route must never reach the database: make every user lookup throw.
  const boom = () => { throw new Error("database touched"); };
  (app.store as any).userBySession = boom;
  (app.store as any).userByToken = boom;
  const port = await app.listen(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const get = (p: string, headers: Record<string, string> = {}) => fetch(base + p, { headers: { cookie: "kritt_session=abc", authorization: "Bearer zzz", ...headers } });
    const page = await get("/demo");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Guided demo/);
    assert.equal((await get("/demo/good")).status, 200);
    assert.equal((await get("/demo/good/")).status, 200);
    const list = (await (await get("/api/demo")).json()) as any;
    assert.deepEqual(list.demos.map((d: any) => d.id), ["good", "no-audio"]);
    assert.equal(list.demos.find((d: any) => d.id === "good").audio, true);
    assert.equal(list.demos.find((d: any) => d.id === "no-audio").audio, false);
    assert.equal((await get("/demo/no-audio")).status, 200);
    assert.equal((await get("/demo/no-audio/timeline.json")).status, 200);
    assert.equal((await get("/demo/no-audio/audio.mp3")).status, 404);
    assert.ok(!JSON.stringify(list).includes(root.replace(/\\/g, "\\\\")) && !("dir" in list.demos[0]), "no paths in the list");

    const tl = await get("/demo/good/timeline.json");
    assert.equal(tl.status, 200);
    assert.match(tl.headers.get("cache-control") || "", /max-age=\d+/);
    assert.equal(tl.headers.get("x-content-type-options"), "nosniff");
    assert.equal(tl.headers.get("set-cookie"), null);
    assert.equal(((await tl.json()) as any).id, "good");
    const audio = await get("/demo/good/audio.mp3");
    assert.equal(audio.headers.get("content-type"), "audio/mpeg");
    assert.equal(audio.headers.get("accept-ranges"), "bytes");
    assert.match(audio.headers.get("cache-control") || "", /max-age=\d+/);
    assert.equal((await audio.text()), "0123456789");
    const part = await get("/demo/good/audio.mp3", { range: "bytes=2-5" });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 2-5/10");
    assert.equal(await part.text(), "2345");
    assert.equal(await (await get("/demo/good/audio.mp3", { range: "bytes=-3" })).text(), "789");
    assert.equal((await get("/demo/good/audio.mp3", { range: "bytes=50-60" })).status, 416);

    // Unknown ids, folders that failed the scan, other files and traversal all answer 404.
    for (const p of [
      "/demo/unknown", "/demo/no-timeline", "/demo/Bad_Id", "/demo/good/meta.json", "/demo/good/prep.md", "/demo/good/nope",
      "/demo/good/timeline.json/extra", "/demo/..%2fsecret.txt", "/demo/%2e%2e%2fsecret.txt", "/demo/good/..%2f..%2fsecret.txt",
      "/demo/good%2f..%2f..%2fsecret.txt", "/demo/..%5csecret.txt", "/demo/good/..%5c..%5csecret.txt", "/demo/good%00", "/demo/%2e%2e%2f%2e%2e%2fpackage.json",
    ]) {
      const r = await get(p);
      assert.equal(r.status, 404, `${p} -> ${r.status}`);
      const text = await r.text();
      assert.ok(!text.includes("outside") && !text.includes("\"name\": \"kritt\""), `${p} leaked a file`);
    }
    // Dot segments that the URL parser folds away leave /demo altogether: they never reach a demo folder.
    (app.store as any).userBySession = () => null;
    for (const p of ["/demo/..", "/demo/../secret.txt", "/demo/good/../../secret.txt", "/demo/%2e%2e/%2e%2e/package.json"]) {
      const r = await get(p);
      const text = await r.text();
      assert.ok(!text.includes("outside") && !text.includes("\"name\": \"kritt\""), `${p} leaked a file`);
    }
    // Read-only.
    assert.equal((await fetch(`${base}/demo/good/timeline.json`, { method: "POST", body: "{}" })).status, 405);
    assert.equal((await fetch(`${base}/api/demo`, { method: "DELETE" })).status, 405);
  } finally {
    await app.close();
  }
});

test("demo routes: the player assets are served", async () => {
  const app = createApp(loadConfig({ ...process.env, KRITT_DB: path.join(tmp(), "k.sqlite"), KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "" }), { demosDir: path.join(tmp(), "none") });
  const port = await app.listen(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    for (const p of ["/demo.js", "/demo.css", "/demo-core.js", "/station-view.js", "/timer-math.js", "/prep.js"]) assert.equal((await fetch(base + p)).status, 200, p);
    assert.deepEqual(((await (await fetch(`${base}/api/demo`)).json()) as any).demos, []);
    assert.equal((await fetch(`${base}/demo/anything`)).status, 404);
  } finally {
    await app.close();
  }
});

test("web: the shared drawing module has no network calls and the live screen keeps the station paths", () => {
  const view = readFileSync(path.join(ROOT, "web", "station-view.js"), "utf8");
  assert.ok(!/fetch\(|EventSource|WebSocket|XMLHttpRequest/.test(view), "station-view.js does no network calls");
  const live = readFileSync(path.join(ROOT, "web", "live-station.js"), "utf8");
  assert.match(live, /from "\/station-view\.js"/);
  assert.match(readFileSync(path.join(ROOT, "web", "live.js"), "utf8"), /new EventSource/);
  const demo = readFileSync(path.join(ROOT, "web", "demo.js"), "utf8");
  assert.match(demo, /from "\/live-view.js"/);
  assert.match(demo, /from "\/present-view.js"/);
  assert.match(demo, /from "\/pulse.js"/);
  assert.ok(!/EventSource|WebSocket|\/api\/(?!demo)/.test(demo), "the player calls only /api/demo and /demo/<id> files");
});
