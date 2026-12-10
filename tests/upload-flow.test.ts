// An uploaded meeting (transcript or recording) must fill the board and the business case: extraction in bounded batches with one retry and a
// visible failure, the deal link in place before the post-meeting step, one automatic business-case build for the owner and none for anyone else,
// and the 30 MB limit and file kinds the Add a meeting dialog uses.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { loadConfig } from "../src/config.ts";
import { batchSegments } from "../src/extract-batches.ts";
import type { Llm, ExtractRequest } from "../src/llm.ts";
import { mockRaw, type CaseCaller } from "../src/business-case.ts";
import { transcriptHash, transcriptLines } from "../src/meeting-findings.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import type { Segment } from "../src/types.ts";
import { classifyFile, fileProblem, sizeText, UPLOAD_MAX_BYTES } from "../web/upload-kinds.js";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-upflow-")), name);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MB = 1024 * 1024;

// ---------- pure: file kinds, sizes, batches ----------

test("file kinds: audio by type or by any phone extension, transcripts by extension, the rest is refused with a message", () => {
  for (const name of ["a.m4a", "a.MP3", "a.wav", "a.mp4", "a.webm", "a.ogg", "a.oga", "a.aac", "a.caf", "a.mov", "a.m4v", "a.3gp", "a.3gpp", "a.amr", "a.opus", "a.flac", "a.wma", "a.aiff", "a.aif", "a.mka", "a.mkv"]) {
    assert.equal(classifyFile({ name, type: "" }), "audio", `${name} with an empty MIME type`);
  }
  assert.equal(classifyFile({ name: "voice memo", type: "audio/x-m4a" }), "audio");
  assert.equal(classifyFile({ name: "clip", type: "video/quicktime" }), "audio");
  for (const name of ["t.txt", "t.md", "t.vtt", "t.srt", "t.docx"]) assert.equal(classifyFile({ name, type: "" }), "transcript", name);
  assert.equal(classifyFile({ name: "t.txt", type: "text/plain" }), "transcript");
  assert.equal(classifyFile({ name: "notes.pdf", type: "application/pdf" }), "other");
  assert.equal(classifyFile({ name: "photo.png", type: "image/png" }), "other");
  assert.equal(classifyFile({ name: "noextension", type: "" }), "other");
  assert.match(fileProblem({ name: "notes.pdf", type: "application/pdf", size: 10 }), /not supported.*m4a.*\.docx/);
});

test("size check: 30 MB limit, the size shown in MB above 1 MB", () => {
  assert.equal(UPLOAD_MAX_BYTES, 30 * MB);
  assert.equal(fileProblem({ name: "a.m4a", type: "", size: 30 * MB }), "", "exactly 30 MB is allowed");
  assert.equal(fileProblem({ name: "a.m4a", type: "", size: 41.34 * MB }), "This file is 41.3 MB. The limit is 30 MB.");
  assert.equal(sizeText(512 * 1024), "512 KB");
  assert.equal(sizeText(3 * MB), "3.0 MB");
});

test("batches: bounded by lines and by characters, in order, none lost", () => {
  const seg = (n: number, len = 20) => ({ id: `s${n}`, seq: n, text: "x".repeat(len) }) as Segment;
  const all = Array.from({ length: 25 }, (_, i) => seg(i + 1));
  const byLines = batchSegments(all, { maxSegments: 10, maxChars: 100000 });
  assert.deepEqual(byLines.map((b) => b.length), [10, 10, 5]);
  assert.deepEqual(byLines.flat().map((s) => s.seq), all.map((s) => s.seq));
  assert.deepEqual(batchSegments(all, { maxSegments: 100, maxChars: 100 }).map((b) => b.length), [5, 5, 5, 5, 5]);
  assert.deepEqual(batchSegments([seg(1, 500), seg(2, 5)], { maxSegments: 10, maxChars: 100 }).map((b) => b.length), [1, 1], "one long line is its own batch");
  assert.deepEqual(batchSegments([], { maxSegments: 10, maxChars: 100 }), []);
});

// ---------- the server ----------

const summit = await startStub("summit-key", "summit");
const harbor = await startStub("harbor-key", "harbor");
const calls: { tier: string; fresh: number; earlier: string[]; freshIds: string[]; items: number }[] = [];
let failOn = (_n: number) => false;
const llm: Llm = {
  name: "mock",
  async extract(input: ExtractRequest) {
    calls.push({ tier: input.tier, fresh: input.fresh.length, earlier: input.earlier.map((e) => e.id), freshIds: input.fresh.map((f) => f.id), items: input.items.length });
    if (failOn(calls.length)) return { adapter: "mock" as const, ops: [], error: "The model did not answer in time" };
    // One note per client line, so the board visibly fills batch by batch.
    const ops = input.fresh.filter((f) => f.speaker !== "seller").map((f) => ({ op: "add_item" as const, field: "problems" as const, text: f.text, label: "MENTIONED" as const, confidence: 0.8, quote: f.text, quote_ids: [f.id], speaker: f.speaker }));
    return { adapter: "mock" as const, ops };
  },
};
let builds = 0;
let buildGate: Promise<void> | null = null;
let buildFails = false;
const caller: CaseCaller = async (input) => {
  builds++;
  if (buildGate) await buildGate;
  if (buildFails) throw new Error("model down");
  return { raw: mockRaw(input), by: "mock" };
};
const app = createApp(
  loadConfig({
    ...process.env, KRITT_DB: tmp("u.sqlite"), KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
    KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com", EXTRACT_BATCH_SEGMENTS: "10",
    KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
  }),
  { llm, businessCaseCaller: caller },
);
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await summit.close(); await harbor.close(); });

async function signUp(email: string) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, p: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
  const raw = body instanceof Uint8Array;
  const r = await fetch(base + p, { method, headers: { cookie, ...(body && !raw ? json : {}), ...headers }, body: body ? (raw ? (body as unknown as BodyInit) : JSON.stringify(body)) : undefined });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}
async function waitJob(cookie: string, jobId: string) {
  for (let i = 0; i < 200; i++) {
    const j = (await call(cookie, `/api/intake/jobs/${jobId}`)).json;
    if (j.status !== "running") return j;
    await sleep(50);
  }
  throw new Error("the intake job did not finish");
}
async function until<T>(what: string, read: () => T | null | undefined | false): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const v = read();
    if (v) return v;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const co = randomUUID();
summit.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
const deal = (name: string) => {
  const id = randomUUID();
  summit.data.opportunities.push({ id, name, stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
  return id;
};
const owner = await signUp("owner@example.com");
const seller = await signUp("seller@example.com");
const ownerId = app.store.userByEmail("owner@example.com")!.id;
const sellerId = app.store.userByEmail("seller@example.com")!.id;

/** A labelled transcript of `n` alternating lines. Each client line has words of its own, so none reads as a repeat of another. */
const transcript = (n: number, tag = "a") =>
  Array.from({ length: n }, (_, i) => (i % 2 === 0 ? `Sam Seller: What is your goal for ${tag}${i}?` : `Anna Berg: Crane${tag}${i} berth${tag}${i} quay${tag}${i} pilot${tag}${i} tug${tag}${i} delays hurt.`)).join("\n");
const startIntake = (cookie: string, d: string, text: string) =>
  call(cookie, "/api/intake/boards", "POST", { workspace: "summit", text, company: { id: co }, deal: { id: d }, speakers: { "Sam Seller": { role: "seller" }, "Anna Berg": { role: "client", name: "Anna Berg", title: "CFO" } } });
const caseOf = (d: string) => app.store.dealCases.byDeal("summit", d);

test("a long transcript is read in several batches and fills the board", async () => {
  calls.length = 0;
  failOn = () => false;
  const d = deal("Batching");
  const made = await startIntake(seller, d, transcript(40));
  assert.equal(made.status, 202, JSON.stringify(made.json));
  const job = await waitJob(seller, made.json.job_id);
  assert.equal(job.status, "done", job.error);
  assert.equal(calls.length, 4, "40 lines in batches of 10");
  assert.ok(calls.every((c) => c.fresh <= 10 && c.tier === "strong"));
  assert.equal(calls[0].earlier.length, 0, "the first batch has nothing before it");
  assert.ok(calls[1].earlier.length > 0 && calls[1].earlier.every((id) => !calls[1].freshIds.includes(id)), "later batches carry the lines just before them");
  assert.ok(calls[3].items >= calls[0].items, "later batches see the items so far");
  const board = (await call(seller, `/api/boards/${job.board_id}`)).json;
  assert.equal(board.segments.length, 40);
  assert.equal(board.items.length, 20, "one note for each of the 20 client lines");
  assert.equal(board.sessions[0].extracted_through_seq, 40, "read to the end");
});

test("a failed batch is retried once; two failures show as an error and the meeting is kept, not reported as done", async () => {
  const d = deal("Retry");
  calls.length = 0;
  failOn = (n) => n === 2; // the second call fails once, the retry works
  const ok = await waitJob(seller, (await startIntake(seller, d, transcript(30, "b"))).json.job_id);
  assert.equal(ok.status, "done", ok.error);
  assert.equal(calls.length, 4, "three batches plus one retry");

  calls.length = 0;
  failOn = (n) => n === 2 || n === 3; // batch two fails, and so does its one retry
  const made = await startIntake(seller, d, transcript(30, "c"));
  const bad = await waitJob(seller, made.json.job_id);
  assert.equal(bad.status, "error");
  assert.match(bad.error, /could not read it into the board/);
  assert.equal(calls.length, 3, "batch one, batch two, its retry, then it stops");
  assert.ok(bad.board_id, "the saved meeting can still be opened");
  const board = (await call(seller, `/api/boards/${bad.board_id}`)).json;
  assert.equal(board.segments.length, 30, "the transcript is saved");
  assert.equal(board.sessions[0].extracted_through_seq, 10, "only the first batch was read");
  const runs = app.store.database.prepare("SELECT error FROM runs WHERE board_id = ?").all(bad.board_id) as { error: string | null }[];
  assert.ok(runs.some((r) => r.error), "the failed run is recorded");
  failOn = () => false;
});

test("the deal link is set before the post-meeting step: findings are read for a meeting on a deal", async () => {
  const d = deal("Link order");
  const job = await waitJob(seller, (await startIntake(seller, d, transcript(6, "d"))).json.job_id);
  assert.equal(job.status, "done", job.error);
  const lines = transcriptLines(app.store, sellerId, job.board_id);
  await until("the findings of the meeting", () => app.store.dealCases.findings(job.board_id, transcriptHash(lines)));
});

test("an upload by the owner builds the business case once, in the background; anyone else gets no automatic build", async () => {
  builds = 0;
  const d = deal("Owner build");
  const job = await waitJob(owner, (await startIntake(owner, d, transcript(8, "e"))).json.job_id);
  assert.equal(job.status, "done", job.error);
  const row = await until("the deal case", () => caseOf(d));
  const saved = await until("the business case", () => app.store.dealCases.latest(row.id));
  assert.equal(saved.created_by, "meeting");
  await sleep(150);
  assert.equal(builds, 1, "exactly one build");
  const view = (await call(owner, `/api/deal-cases/summit/${d}`)).json;
  assert.ok(view.business_case, "the Case page has the business case");
  assert.equal(view.building, null);
  assert.equal(view.build_error, null);

  builds = 0;
  const d2 = deal("Seller upload");
  const job2 = await waitJob(seller, (await startIntake(seller, d2, transcript(8, "f"))).json.job_id);
  assert.equal(job2.status, "done", job2.error);
  await sleep(300);
  assert.equal(builds, 0, "the seller may not rebuild, so nothing is built");
  assert.equal(caseOf(d2), null);
});

test("a recording on a deal builds the business case too", async () => {
  builds = 0;
  const d = deal("Recording");
  const board = (await call(owner, `/api/crm/summit/deals/${d}/boards`, "POST", { name: "Call" })).json;
  const session = (await call(owner, `/api/boards/${board.board_id}/sessions`, "POST", { kind: "upload" })).json;
  await call(owner, `/api/sessions/${session.id}/consent`, "POST", { checkbox: true, declined: false, audio_retention: "none" });
  const up = await call(owner, `/api/sessions/${session.id}/audio?filename=atelier.wav`, "POST", new Uint8Array([1, 2, 3, 4]), { "content-type": "application/octet-stream" });
  assert.equal(up.status, 202);
  const row = await until("the deal case", () => caseOf(d));
  await until("the business case", () => app.store.dealCases.latest(row.id));
  await sleep(150);
  assert.equal(builds, 1);
});

test("uploads during a build fold into exactly one follow-up build, started after the first ends", async () => {
  builds = 0;
  const d = deal("Busy");
  let release!: () => void;
  buildGate = new Promise<void>((r) => (release = r));
  await waitJob(owner, (await startIntake(owner, d, transcript(6, "g"))).json.job_id);
  await until("the first build to start", () => builds === 1);
  for (const tag of ["h", "j"]) assert.equal((await waitJob(owner, (await startIntake(owner, d, transcript(6, tag))).json.job_id)).status, "done");
  await sleep(200);
  assert.equal(builds, 1, "nothing starts while the first build runs");
  const mid = (await call(owner, `/api/deal-cases/summit/${d}`)).json;
  assert.ok(mid.building, "the page says it is building");
  release();
  await until("the follow-up build", () => builds === 2);
  await sleep(300);
  assert.equal(builds, 2, "two uploads during one build make one follow-up, so two builds in total");
  buildGate = null;
  await until("the case", () => app.store.dealCases.latest(caseOf(d)!.id));
});

test("the HTTP server takes its request timeout from config; headers timeout stays at the default", () => {
  assert.equal(app.server.requestTimeout, 900000);
  assert.equal(app.server.headersTimeout, 60000);
});

test("a failed automatic build shows on the Case page with the reason", async () => {
  builds = 0;
  buildFails = true;
  const d = deal("Build fails");
  await waitJob(owner, (await startIntake(owner, d, transcript(6, "i"))).json.job_id);
  let view: any = null;
  for (let i = 0; i < 100; i++) {
    view = (await call(owner, `/api/deal-cases/summit/${d}`)).json;
    if (view.build_error) break;
    await sleep(50);
  }
  buildFails = false;
  assert.ok(view.build_error, "the failed build is visible");
  assert.equal(view.business_case, null);
  assert.equal(view.building, null);
  assert.equal(view.can_rebuild, true, "the owner can press Rebuild");
  assert.equal(builds, 1);
});

// ---------- limits ----------

test("both upload routes allow 30 MB, and a bigger file gets a readable 413", async () => {
  const docxName = { "x-filename": "big.docx", "content-type": "application/octet-stream" };
  const nine = await call(owner, "/api/intake/parse", "POST", new Uint8Array(9 * MB), docxName);
  assert.equal(nine.status, 422, "9 MB is past the old 8 MB cap and reaches the .docx reader");
  const parsed = await call(owner, "/api/intake/parse", "POST", new Uint8Array(UPLOAD_MAX_BYTES + 1), docxName);
  assert.equal(parsed.status, 413);
  assert.match(parsed.json.error, /limit is 30 MB/);

  const board = app.store.createBoard(ownerId, { opportunity_name: "Big", language: "en" });
  const session = app.store.createSession(ownerId, board.id, "upload");
  app.store.setConsent(ownerId, session.id, { checkbox: true });
  const audio = await call(owner, `/api/sessions/${session.id}/audio?filename=big.m4a`, "POST", new Uint8Array(UPLOAD_MAX_BYTES + 1), { "content-type": "application/octet-stream" });
  assert.equal(audio.status, 413);
  assert.match(audio.json.error, /limit is 30 MB/);
});
