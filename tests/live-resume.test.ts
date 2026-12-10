// The live socket survives a drop: the same session resumes for its owner inside the grace window, the meeting is not finalized
// until the window ends, a clean stop is never finalized, another user cannot attach, and gaps are stored once and shown in order.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { loadConfig } from "../src/config.ts";
import { buildFrame, RESUME_GRACE_MS } from "../src/live-resume.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const summit = await startStub("summit-key", "summit");
const harbor = await startStub("harbor-key", "harbor");
const db = path.join(mkdtempSync(path.join(tmpdir(), "kritt-resume-")), "t.sqlite");
const env = {
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
};
let clock = 1_000_000;
const app = createApp(loadConfig(env), { resume: { now: () => clock } });
const base = `http://127.0.0.1:${await app.listen(0)}`;
const wsBase = base.replace("http", "ws");
test.after(async () => { await app.close(); await summit.close(); await harbor.close(); });
const store = app.store;

async function signUp(email: string) {
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, p: string, method = "GET", body?: unknown) {
  const r = await fetch(base + p, { method, headers: { cookie, ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, json: parsed };
}

const seller = await signUp("seller@example.com");
const other = await signUp("other@example.com");
const sellerId = store.userByEmail("seller@example.com")!.id;
const co = randomUUID();
const deal = randomUUID();
summit.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
summit.data.opportunities.push({ id: deal, name: "Northwind AI Strategy", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: deal, company_id: co, title: "Northwind AI Strategy" });

/** A real live meeting with a consented session, as the live screen opens one. */
async function newMeeting() {
  const made = await call(seller, `/api/deal-cases/summit/${deal}/live`, "POST", { mode: "real", new: true });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const id = made.json.meeting.id as string;
  const board = made.json.meeting.board_id as string;
  const session = (await call(seller, `/api/boards/${board}/sessions`, "POST", { kind: "video" })).json;
  await call(seller, `/api/sessions/${session.id}/consent`, "POST", { checkbox: true });
  return { id, board, session: session.id as string };
}
const status = async (id: string) => (await call(seller, `/api/live/${id}`)).json.meeting.status as string;

type Conn = { ws: WebSocket; messages: any[]; code: Promise<number> };
function open(sessionId: string, cookie = seller): Promise<Conn> {
  const ws = new WebSocket(`${wsBase}/api/live?session=${sessionId}`, { headers: { cookie } });
  const messages: any[] = [];
  ws.on("message", (d, bin) => { if (!bin) { try { messages.push(JSON.parse(String(d))); } catch { /* not json */ } } });
  const code = new Promise<number>((resolve) => ws.on("close", (c) => resolve(c)));
  return new Promise((resolve, reject) => {
    ws.on("open", () => resolve({ ws, messages, code }));
    ws.on("error", reject);
    ws.on("unexpected-response", () => resolve({ ws, messages, code }));
  });
}
const until = async (fn: () => boolean, ms = 12000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const silence = Buffer.alloc(2730); // 85 ms of 16 kHz PCM
const frames = (conn: Conn, channel: "mic" | "tab", from: number, to: number) => {
  for (let seq = from; seq <= to; seq += 1) conn.ws.send(buildFrame(channel, seq, (seq - 1) * 85, silence));
};
/** A dropped network: no close frame, no stop. */
const drop = async (conn: Conn) => { conn.ws.terminate(); await conn.code; await new Promise((r) => setTimeout(r, 50)); };

test("a drop is not an ending: the same session resumes, and the server tells the browser what it already holds", async () => {
  const m = await newMeeting();
  const a = await open(m.session);
  await until(() => a.messages.some((x) => x.type === "resumed"));
  assert.equal(a.messages.find((x) => x.type === "resumed").resumed, false);
  frames(a, "mic", 1, 16);
  await until(() => a.messages.filter((x) => x.type === "ack").length >= 2).catch((e) => { console.log("MSGS", JSON.stringify(a.messages)); throw e; });
  assert.deepEqual(a.messages.filter((x) => x.type === "ack").map((x) => x.seq), [8, 16], "acknowledged every eight chunks");
  await drop(a);

  clock += RESUME_GRACE_MS - 60_000; // five minutes: the browser is still trying
  await app.resumeTick();
  assert.equal(await status(m.id), "running", "not finalized while a resume is still possible");

  const b = await open(m.session);
  await until(() => b.messages.some((x) => x.type === "resumed"));
  const resumed = b.messages.find((x) => x.type === "resumed");
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.acked.mic, 16);
  // The browser resends 9..16 (unacknowledged in its view) and goes on with 17..: repeats are ignored, new ones are taken.
  frames(b, "mic", 9, 24);
  await until(() => b.messages.some((x) => x.type === "ack" && x.seq === 24));
  assert.equal(await status(m.id), "running");
  b.ws.close();
  await b.code;
});

test("only after the grace window does the meeting end, with the end-of-meeting passes", async () => {
  const m = await newMeeting();
  const a = await open(m.session);
  await until(() => a.messages.some((x) => x.type === "resumed"));
  frames(a, "mic", 1, 3);
  await drop(a);

  clock += RESUME_GRACE_MS - 1;
  await app.resumeTick();
  assert.equal(await status(m.id), "running", "one millisecond inside the window");

  clock += 1;
  await app.resumeTick();
  assert.equal(await status(m.id), "ended", "the window is over: the meeting is finalized as if the seller pressed End");
  assert.ok((await call(seller, `/api/live/${m.id}`)).json.summary, "the summary pass ran");

  const late = await open(m.session);
  assert.equal(await late.code, 4409, "a phone that comes back too late is told the meeting ended");
});

test("a second drop inside the window starts a new window, so a flaky network does not end the meeting", async () => {
  const m = await newMeeting();
  const a = await open(m.session);
  await until(() => a.messages.some((x) => x.type === "resumed"));
  await drop(a);
  clock += RESUME_GRACE_MS - 1000;
  const b = await open(m.session);
  await until(() => b.messages.some((x) => x.type === "resumed"));
  await drop(b);
  clock += RESUME_GRACE_MS - 1000;
  await app.resumeTick();
  assert.equal(await status(m.id), "running");
});

test("a clean stop is never finalized, however long the phone stays away", async () => {
  const m = await newMeeting();
  const a = await open(m.session);
  await until(() => a.messages.some((x) => x.type === "resumed"));
  frames(a, "mic", 1, 4);
  a.ws.send(JSON.stringify({ type: "stop" }));
  await until(() => a.messages.some((x) => x.type === "status" && x.listening === false));
  a.ws.close();
  await a.code;
  await new Promise((r) => setTimeout(r, 50));
  clock += 24 * 3600_000;
  await app.resumeTick();
  assert.equal(await status(m.id), "running", "the seller stopped the audio on purpose; ending the meeting is still theirs to do");
});

test("only the owner can resume a session; another user is turned away and cannot hold the grace window open", async () => {
  const m = await newMeeting();
  const a = await open(m.session);
  await until(() => a.messages.some((x) => x.type === "resumed"));
  await drop(a);
  const thief = await open(m.session, other);
  assert.equal(await thief.code, 4404);
  assert.equal(thief.messages.some((x) => x.type === "resumed"), false);
  // The refused attempt changed nothing: the window still ends on time.
  clock += RESUME_GRACE_MS;
  await app.resumeTick();
  assert.equal(await status(m.id), "ended");
});

test("a pressed End cancels the wait: an ended meeting is not ended twice", async () => {
  const m = await newMeeting();
  const a = await open(m.session);
  await until(() => a.messages.some((x) => x.type === "resumed"));
  await drop(a);
  await call(seller, `/api/live/${m.id}/end`, "POST", {});
  const before = (await call(seller, `/api/live/${m.id}`)).json.meeting.ended_at;
  clock += RESUME_GRACE_MS;
  await app.resumeTick();
  assert.equal((await call(seller, `/api/live/${m.id}`)).json.meeting.ended_at, before);
});

test("gaps are stored once, acknowledged, placed before the first line after them, and leave with the board", async () => {
  const m = await newMeeting();
  const a = await open(m.session);
  await until(() => a.messages.some((x) => x.type === "resumed"));
  a.ws.send(JSON.stringify({ type: "gap", start_ms: 60_000, end_ms: 150_000, reason: "hidden" }));
  a.ws.send(JSON.stringify({ type: "gap", start_ms: 60_000, end_ms: 150_000, reason: "hidden" }));
  a.ws.send(JSON.stringify({ type: "gap", start_ms: 5, end_ms: 5, reason: "hidden" }));
  a.ws.send(JSON.stringify({ type: "gap", start_ms: 1, end_ms: 9_999_999_999, reason: "hidden" }));
  await until(() => a.messages.filter((x) => x.type === "gap_ack").length >= 2);
  assert.equal(store.gaps.forBoard(m.board).length, 1, "the same range is one row; bad ranges are refused");
  // Two lines of speech around the gap, written the way the live socket writes them.
  store.addSegments(sellerId, m.session, [
    { speaker: "seller", channel: "mic", start_ms: 10_000, end_ms: 12_000, text: "Before the gap." },
    { speaker: "client-1", channel: "tab", start_ms: 151_000, end_ms: 153_000, text: "After the gap." },
  ]);
  const state = (await call(seller, `/api/live/${m.id}`)).json;
  const after = state.transcript.find((t: { text: string }) => t.text === "After the gap.");
  assert.deepEqual(state.gaps.map((g: any) => [g.start_ms, g.end_ms, g.reason, g.before_id]), [[60_000, 150_000, "hidden", after.id]]);
  const exported = store.exportUser(sellerId).boards.find((b: any) => b.board.id === m.board) as any;
  assert.equal(exported.gaps.length, 1, "the export carries the gap");
  a.ws.close();
  await a.code;
  store.deleteBoard(sellerId, m.board);
  assert.equal(store.gaps.forBoard(m.board).length, 0, "deleting the board deletes its gaps");
});
