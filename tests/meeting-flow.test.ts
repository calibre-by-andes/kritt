// Meeting flow: covered topics, manual checks, meeting clock, prep upload and plan.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { extractPrepText, docxText, mockPlan, normalizePlan, seedQuestions, unseedQuestions, type PrepPlan } from "../src/prep.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { applyMeeting, applyStation, emptyStation, plannedMinutes, setManualCheck, stationView, TOPICS, type PrepInfo } from "../src/station.ts";
import type { Segment } from "../src/types.ts";
import { buildZip } from "../src/zip.ts";

const app = createApp(
  loadConfig({
    ...process.env,
    KRITT_DB: path.join(mkdtempSync(path.join(tmpdir(), "kritt-mf-")), "kritt.sqlite"),
    KRITT_SEED_DEMO: "0",
    KRITT_FORCE_MOCK: "1",
    KRITT_PASSWORD_LOGIN: "1",
    KRITT_REGISTRATION: "open",
    ANTHROPIC_API_KEY: "",
    ELEVENLABS_API_KEY: "",
  }),
);
const port = await app.listen(0);
const base = `http://127.0.0.1:${port}`;
test.after(() => app.close());

async function signUp(email: string) {
  const json = { "content-type": "application/json" };
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, pathname: string, method = "GET", body?: unknown) {
  const r = await fetch(base + pathname, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}
async function upload(cookie: string, boardId: string, bytes: Buffer, headers: Record<string, string>) {
  const r = await fetch(`${base}/api/boards/${boardId}/prep`, { method: "POST", headers: { cookie, ...headers }, body: new Uint8Array(bytes) });
  return { status: r.status, json: await r.json().catch(() => null) };
}

const seg = (id: string, seq: number, text: string): Segment => ({
  id, session_id: "s", seq, speaker: "speaker", channel: "mixed", start_ms: seq * 4000, end_ms: seq * 4000 + 3000, text, lang: "nb", stt_confidence: 0.9,
});
const prepInfo = (plan: PrepPlan): PrepInfo => ({ filename: "p.txt", created_at: "2026-11-15T10:00:00.000Z", plan });

test("view: covered and state per topic, defaults without prep", () => {
  let s = emptyStation("b", "en");
  let v = stationView(s);
  assert.deepEqual(v.order, TOPICS.map((t) => t.id));
  assert.deepEqual(v.meeting, { length_min: 45, started_at: null, paused_ms: 0, paused_at: null });
  assert.equal(v.prep, null);
  assert.deepEqual(v.intro, []);
  assert.ok(v.topics.every((t) => t.state === "open" && !t.covered && t.points.length === 0));
  s = applyStation(s, [seg("a", 1, "x")], {
    checks: [{ key: "objective.goal", status: "have" }, { key: "problems.cause", status: "ask" }, ...["goal", "timing", "issue"].map((c) => ({ key: `objective.${c}`, status: "have" })).slice(1)],
  });
  v = stationView(s);
  const by = (id: string) => v.topics.find((t) => t.id === id)!;
  assert.equal(by("objective").state, "done");
  assert.equal(by("objective").covered, true);
  assert.equal(by("problems").state, "active");
  assert.equal(by("power").state, "open");
});

test("view: order follows the prep sequence and minutes scale to the meeting length", () => {
  const plan = mockPlan("en", "# Acme roofing\nbody");
  plan.sequence = [...plan.sequence].reverse();
  const s = emptyStation("b", "nb");
  const v = stationView(s, prepInfo(plan));
  assert.deepEqual(v.order, plan.sequence.map((x) => x.topic));
  assert.deepEqual(v.topics.map((t) => t.id), v.order);
  assert.equal(v.prep?.filename, "p.txt");
  assert.ok(v.intro.length >= 2);
  assert.ok(v.topics.every((t) => t.points.length >= 2));
  const total = (len: number) => Object.values(plannedMinutes(len, plan)).reduce((a, b) => a + b, 0);
  for (const len of [30, 45, 60, 90]) assert.ok(Math.abs(total(len) - (len - 8)) <= 3, `sum for ${len}`);
  const even = plannedMinutes(45, null);
  assert.equal(Object.values(even).reduce((a, b) => a + b, 0), 37); // (45-8) split with largest remainder
  assert.ok(Object.values(even).every((m) => m === 6 || m === 7));
  for (const len of [15, 16, 20, 30, 45, 60, 90, 180]) {
    for (const p of [plan, null]) {
      const m = Object.values(plannedMinutes(len, p));
      assert.ok(m.every((x) => x >= 1));
      assert.ok(m.reduce((a, b) => a + b, 0) >= Math.max(len - 8, 6), `total for ${len}`);
    }
  }
  assert.equal(Object.values(plannedMinutes(15, plan)).reduce((a, b) => a + b, 0), 7);
});

test("manual check: sets manual, survives a model pass, unknown key is rejected", async () => {
  const s = emptyStation("b", "en");
  assert.equal(setManualCheck(s, "value.metric", "have"), true);
  assert.equal(setManualCheck(s, "nope.x", "have"), false);
  assert.equal(s.checks["value.metric"].manual, true);
  const after = applyStation(s, [seg("a", 1, "x")], { checks: [{ key: "value.metric", status: "missing" }, { key: "value.cost_of_waiting", status: "have" }] });
  assert.equal(after.checks["value.metric"].status, "have");
  assert.equal(after.checks["value.cost_of_waiting"].status, "have");

  const owner = await signUp("mf-owner@example.com");
  const board = (await call(owner, "/api/boards", "POST", { opportunity_name: "MF", language: "en" })).json;
  const ok = await call(owner, `/api/boards/${board.id}/station/check`, "POST", { key: "power.decider", status: "ask" });
  assert.equal(ok.status, 200);
  const c = ok.json.topics.find((t: { id: string }) => t.id === "power").checks.find((x: { id: string }) => x.id === "decider");
  assert.equal(c.status, "ask");
  assert.equal(c.manual, true);
  assert.equal((await call(owner, `/api/boards/${board.id}/station/check`, "POST", { key: "power.zzz", status: "have" })).status, 400);
  assert.equal((await call(owner, `/api/boards/${board.id}/station/check`, "POST", { key: "power.decider", status: "nope" })).status, 400);
  const other = await signUp("mf-other@example.com");
  assert.equal((await call(other, `/api/boards/${board.id}/station/check`, "POST", { key: "power.decider", status: "have" })).status, 404);
});

test("meeting clock: start, pause, resume, reset arithmetic and validation", async () => {
  const t0 = Date.parse("2026-11-15T10:00:00.000Z");
  let m = applyMeeting({ length_min: 45, started_at: null, paused_ms: 0, paused_at: null }, { action: "start" }, t0)!;
  assert.equal(m.started_at, "2026-11-15T10:00:00.000Z");
  m = applyMeeting(m, { action: "pause" }, t0 + 60_000)!;
  assert.equal(m.paused_at, "2026-11-15T10:01:00.000Z");
  m = applyMeeting(m, { action: "resume" }, t0 + 90_000)!;
  assert.equal(m.paused_ms, 30_000);
  assert.equal(m.paused_at, null);
  m = applyMeeting(m, { action: "pause" }, t0 + 120_000)!;
  m = applyMeeting(m, { action: "resume" }, t0 + 150_000)!;
  assert.equal(m.paused_ms, 60_000);
  m = applyMeeting(m, { length_min: 60 }, t0)!;
  assert.equal(m.length_min, 60);
  m = applyMeeting(m, { action: "reset" }, t0)!;
  assert.deepEqual([m.started_at, m.paused_ms, m.paused_at], [null, 0, null]);
  assert.equal(applyMeeting(m, { length_min: 10 }, t0), null);
  assert.equal(applyMeeting(m, { length_min: 200 }, t0), null);
  assert.equal(applyMeeting(m, { action: "bogus" }, t0), null);

  const owner = await signUp("mf-clock@example.com");
  const board = (await call(owner, "/api/boards", "POST", { opportunity_name: "Clock", language: "nb" })).json;
  const url = `/api/boards/${board.id}/station/meeting`;
  const started = (await call(owner, url, "POST", { length_min: 30, action: "start" })).json;
  assert.equal(started.meeting.length_min, 30);
  assert.ok(started.meeting.started_at);
  assert.equal((await call(owner, url, "POST", { length_min: 5 })).status, 400);
  const paused = (await call(owner, url, "POST", { action: "pause" })).json;
  assert.ok(paused.meeting.paused_at);
  // station reset clears checks but keeps the meeting length
  await call(owner, `/api/boards/${board.id}/station/check`, "POST", { key: "plan.next_step", status: "have" });
  const reset = (await call(owner, `/api/boards/${board.id}/station/reset`, "POST")).json;
  assert.equal(reset.meeting.length_min, 30);
  // clearing the checklist does not stop the timer
  assert.equal(reset.meeting.started_at, started.meeting.started_at);
  assert.equal(reset.meeting.paused_at, paused.meeting.paused_at);
  assert.equal(reset.meeting.paused_ms, paused.meeting.paused_ms);
  assert.ok(!Number.isNaN(Date.parse(reset.server_now)));
  assert.equal(reset.topics.find((t: { id: string }) => t.id === "plan").have, 0);
});

test("prep: txt, docx and pasted text work; other types 415; oversize 413; plan shape is valid", async () => {
  const owner = await signUp("mf-prep@example.com");
  const board = (await call(owner, "/api/boards", "POST", { opportunity_name: "Prep", language: "en" })).json;
  const id = board.id;

  const txt = await upload(owner, id, Buffer.from("# Birch Roofing prep\nThey book 40 jobs a month."), { "x-filename": encodeURIComponent("prep notes.md"), "content-type": "application/octet-stream" });
  assert.equal(txt.status, 200);
  assert.equal(txt.json.prep.filename, "prep notes.md");
  assert.ok(txt.json.view.intro.length >= 2);
  assert.equal(txt.json.view.topics.length, 6);
  assert.ok(txt.json.view.topics.every((t: { points: string[] }) => t.points.length >= 2 && t.points.length <= 4));
  assert.equal(txt.json.view.topics[0].questions.length >= 1, true);

  const xml = `<?xml version="1.0"?><w:document><w:body><w:p><w:r><w:t>Acme &amp; Sons prep</w:t></w:r></w:p><w:p><w:r><w:t>Second line</w:t></w:r></w:p></w:body></w:document>`;
  const docx = buildZip([{ name: "[Content_Types].xml", data: Buffer.from("<x/>") }, { name: "word/document.xml", data: Buffer.from(xml) }]);
  assert.equal(docxText(docx).trim(), "Acme & Sons prep\nSecond line");
  const d = await upload(owner, id, docx, { "x-filename": "plan.docx" });
  assert.equal(d.status, 200);
  assert.equal(d.json.prep.filename, "plan.docx");
  assert.match(d.json.view.intro[0], /Acme & Sons prep/);

  const pasted = await upload(owner, id, Buffer.from("Pasted prep text about Fjord Dental"), { "content-type": "text/plain" });
  assert.equal(pasted.status, 200);
  assert.match(pasted.json.view.intro[0], /Fjord Dental/);

  assert.equal((await upload(owner, id, Buffer.from("x"), { "x-filename": "a.exe" })).status, 415);
  assert.equal((await upload(owner, id, Buffer.from("x"), { "content-type": "application/json" })).status, 415);
  assert.equal((await upload(owner, id, Buffer.alloc(5 * 1024 * 1024 + 10, 97), { "x-filename": "big.txt" })).status, 413);

  const got = await call(owner, `/api/boards/${id}/prep`);
  assert.equal(got.status, 200);
  assert.equal(got.json.filename, "pasted-text");
  assert.deepEqual(got.json.plan.sequence.map((x: { topic: string }) => x.topic).sort(), TOPICS.map((t) => t.id).sort());

  const other = await signUp("mf-prep-other@example.com");
  assert.equal((await call(other, `/api/boards/${id}/prep`)).status, 404);

  const del = await call(owner, `/api/boards/${id}/prep`, "DELETE");
  assert.equal(del.status, 200);
  assert.equal(del.json.view.prep, null);
  assert.deepEqual(del.json.view.intro, []);
  assert.equal((await call(owner, `/api/boards/${id}/prep`)).status, 404);
});

test("prep plan helpers: normalize fills gaps; seeding skips covered topics and live questions", () => {
  const plan = normalizePlan({ intro: ["a", "b", "c", "d"], sequence: [{ topic: "power", minutes: 99 }, { topic: "power", minutes: 3 }, { topic: "bogus", minutes: 3 }], points: [{ topic: "plan", items: ["1", "2", "3", "4", "5"] }] });
  assert.equal(plan.intro.length, 3);
  assert.equal(plan.sequence.length, 6);
  assert.deepEqual(plan.sequence[0], { topic: "power", minutes: 30 });
  assert.equal(plan.points.plan.length, 4);
  const s = emptyStation("b", "en");
  const full = mockPlan("en", "x");
  s.questions.problems = ["live question"];
  for (const c of TOPICS[0].checks) s.checks[`objective.${c.id}`].status = "have";
  seedQuestions(s, full);
  assert.equal(s.questions.objective, undefined);
  assert.deepEqual(s.questions.problems, ["live question"]);
  assert.equal(s.questions.value.length, 1);
  // deleting prep removes seeded questions only
  s.questions.plan = ["live plan question"];
  s.seeded = { ...s.seeded, plan: ["old seed"] };
  unseedQuestions(s);
  assert.equal(s.questions.value, undefined);
  assert.deepEqual(s.questions.problems, ["live question"]);
  assert.deepEqual(s.questions.plan, ["live plan question"]);
});

test("prep is deleted with the board and the user, is in the export, and never reaches a client link", async () => {
  const owner = await signUp("mf-privacy@example.com");
  const board = (await call(owner, "/api/boards", "POST", { opportunity_name: "Privacy", language: "en" })).json;
  const secret = "ZEBRAQUILL-confidential-prep-text";
  assert.equal((await upload(owner, board.id, Buffer.from(`# ${secret}\nbody`), { "x-filename": "secret-prep-file.txt" })).status, 200);
  await call(owner, `/api/boards/${board.id}/station/meeting`, "POST", { length_min: 60, action: "start" });
  const share = (await call(owner, `/api/boards/${board.id}/shares`, "POST", { mode: "live" })).json;
  const client = await fetch(`${base}/api/share/${share.token}`);
  const clientText = await client.text();
  assert.equal(client.status, 200);
  for (const needle of [secret, "secret-prep-file", "ZEBRAQUILL", "length_min", "paused_ms", "intro", "talking"]) {
    assert.ok(!clientText.includes(needle), `client view leaks ${needle}`);
  }

  const exported = await fetch(`${base}/api/me/export`, { headers: { cookie: owner } });
  const exportBody = Buffer.from(await exported.arrayBuffer());
  assert.equal(exported.status, 200);
  assert.ok(exportBody.length > 0);
  const userId = app.store.userByEmail("mf-privacy@example.com")!.id;
  assert.equal(app.store.countForUser(userId).board_prep, 1);
  assert.ok(app.store.exportUser(userId).boards[0].prep?.text.includes(secret));

  const second = (await call(owner, "/api/boards", "POST", { opportunity_name: "Second", language: "en" })).json;
  await upload(owner, second.id, Buffer.from("second prep"), { "x-filename": "s.txt" });
  assert.equal((await call(owner, `/api/boards/${board.id}`, "DELETE")).status, 200);
  assert.equal(app.store.prep(board.id), null);
  assert.ok(app.store.prep(second.id));
  app.store.deleteUserData(userId);
  assert.equal(app.store.prep(second.id), null);
});

test("prep pdf: text is read in a worker; garbage is a 400", async () => {
  const stream = "BT /F1 12 Tf 72 700 Td (Hello Fjord PDF) Tj ET";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const out = await extractPrepText("a.pdf", "application/pdf", Buffer.from(pdf, "latin1"));
  assert.match(out.text, /Hello Fjord PDF/);
  await assert.rejects(extractPrepText("b.pdf", "application/pdf", Buffer.from("not a pdf")), (e: { status?: number }) => e.status === 400);
});

test("prep delete removes seeded questions only", async () => {
  const owner = await signUp("mf-unseed@example.com");
  const board = (await call(owner, "/api/boards", "POST", { opportunity_name: "Unseed", language: "en" })).json;
  const up = await upload(owner, board.id, Buffer.from("# Prep\nbody"), { "content-type": "text/plain" });
  assert.equal(up.status, 200);
  assert.ok(up.json.view.topics.find((t: { id: string }) => t.id === "value").questions[0]);
  const del = (await call(owner, `/api/boards/${board.id}/prep`, "DELETE")).json;
  const q = del.view.topics.find((t: { id: string }) => t.id === "value").questions;
  assert.ok(!/more about that/.test(q.join(" ")));
});
