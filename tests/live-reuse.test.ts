// A seller with two meetings on one client: Start meeting asks whether to resume the open one or start a new one, a meeting can be
// ended, an ended meeting stays on the case as a read-only record, and the case lists every meeting with its status.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { meetingStatus, openChoice, openedText } from "../web/case-start-model.js";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const summit = await startStub("summit-key", "summit");
const harbor = await startStub("harbor-key", "harbor");
const db = path.join(mkdtempSync(path.join(tmpdir(), "kritt-reuse-")), "t.sqlite");
const env = {
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
};
const app = createApp(loadConfig(env));
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await summit.close(); await harbor.close(); });
const store = app.store;

async function signUp(email: string) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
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
const D1 = randomUUID();
summit.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
summit.data.opportunities.push({ id: D1, name: "Northwind AI Strategy", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
const dc = store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: D1, company_id: co, title: "Northwind AI Strategy" })!.row;
const opts = () => call(seller, `/api/deal-cases/summit/${D1}/live/options`);
const start = (body: Record<string, unknown> = { mode: "real" }) => call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", body);

let first: string;
let second: string;
test("no open meeting: starting creates one, and it is listed as open", async () => {
  assert.equal((await opts()).json.running, null);
  assert.deepEqual((await opts()).json.meetings, []);
  const made = await start();
  assert.equal(made.status, 201);
  first = made.json.meeting.id;
  const o = (await opts()).json;
  assert.equal(o.running.id, first);
  assert.ok(o.running.created_at);
  assert.equal(o.meetings.length, 1);
  assert.equal(o.meetings[0].status, "running");
});

test("an open meeting: a plain start resumes it, new:true ends it and starts a second one", async () => {
  assert.equal((await start()).json.meeting.id, first, "resume is the default");
  const again = await start({ mode: "real", new: true });
  assert.equal(again.status, 201);
  second = again.json.meeting.id;
  assert.notEqual(second, first);
  assert.equal(store.live.get(sellerId, first).status, "ended", "the old meeting ended");
  assert.equal(store.live.open(sellerId, dc.id).length, 1, "one meeting is open");
  const o = (await opts()).json;
  assert.equal(o.running.id, second);
  assert.deepEqual(o.meetings.map((m: any) => m.status).sort(), ["ended", "running"]);
});

test("an ended meeting is read-only: it opens, and ending twice is harmless", async () => {
  const view = await call(seller, `/api/live/${first}`);
  assert.equal(view.status, 200);
  assert.equal(view.json.meeting.status, "ended");
  assert.equal((await call(seller, `/api/live/${first}/end`, "POST", {})).json.meeting.status, "ended");
});

test("end alone: the seller ends the open meeting, then starting makes a new one", async () => {
  const done = await call(seller, `/api/live/${second}/end`, "POST", {});
  assert.equal(done.status, 200);
  assert.equal((await opts()).json.running, null);
  const third = await start();
  assert.equal(third.status, 201);
  assert.notEqual(third.json.meeting.id, second);
});

test("new:true on an open meeting ends it", async () => {
  const before = (await opts()).json.running.id;
  assert.equal((await start({ mode: "real", new: true })).status, 201);
  assert.equal(store.live.get(sellerId, before).status, "ended");
});

test("the case page lists its meetings with status, and a stale open meeting stays open", async () => {
  const view = await call(seller, `/api/deal-cases/summit/${D1}`);
  const live = view.json.meetings.map((m: any) => m.live).filter(Boolean);
  assert.equal(live.length, 4);
  assert.equal(live.filter((l: any) => l.status === "running").length, 1);
  assert.ok(live.every((l: any) => l.url.includes("/live?mode=real&m=")));
  const open = store.live.open(sellerId, dc.id)[0];
  store.database.prepare("UPDATE live_meetings SET created_at = ? WHERE id = ?").run("2026-11-17T09:00:00.000Z", open.id);
  const o = (await opts()).json;
  assert.equal(o.running.id, open.id, "a meeting left open from a day ago is still the open one");
  assert.equal(store.live.get(sellerId, open.id).status, "running");
});

test("another seller sees none of it and cannot end it", async () => {
  assert.equal((await call(other, `/api/deal-cases/summit/${D1}/live/options`)).json.running, null);
  assert.equal((await call(other, `/api/live/${first}/end`, "POST", {})).status, 404);
});

test("start dialog wording: resume or new, with a stale note", () => {
  const now = Date.parse("2026-11-19T12:00:00");
  const today = openChoice({ created_at: "2026-11-19T09:05:00", mode: "real" }, now)!;
  assert.match(today.resume, /^Resume the open meeting from today \d\d:\d\d$/);
  assert.equal(today.stale, false);
  const old = openChoice({ created_at: "2026-11-17T09:05:00", mode: "real" }, now)!;
  assert.equal(old.stale, true);
  assert.match(old.text, /2026-11-17 09:05.*earlier day/);
  assert.equal(openChoice(null), null);
  assert.equal(openedText("nonsense").text, "");
  assert.deepEqual(meetingStatus({ status: "ended", started_at: "2026-11-17T09:00:00" }, now), { label: "Ended", open: false, stale: false, action: "Open" });
  assert.equal(meetingStatus({ status: "running", started_at: "2026-11-17T09:00:00" }, now)!.label, "Open since 2026-11-17 09:00");
  assert.equal(meetingStatus(null), null);
});

test("two tabs answer 'start a new meeting' for the same open meeting: one new meeting, the old one ends once", async () => {
  const seen = (await opts()).json.running.id;
  const ends: string[] = [];
  const finish = store.live.finish.bind(store.live);
  store.live.finish = (id: string, summary: unknown) => { ends.push(id); finish(id, summary); };
  try {
    const [a, b] = await Promise.all([start({ mode: "real", new: true, replace: seen }), start({ mode: "real", new: true, replace: seen })]);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(a.json.meeting.id, b.json.meeting.id, "both tabs land on the same new meeting");
    assert.deepEqual(ends, [seen], "the old meeting ended exactly once");
    // A late third tab still holding the old view resumes the new meeting instead of ending it.
    const late = await start({ mode: "real", new: true, replace: seen });
    assert.equal(late.json.meeting.id, a.json.meeting.id);
    assert.equal(store.live.open(sellerId, dc.id).length, 1);
  } finally {
    store.live.finish = finish;
  }
});

test("a meeting ended from another tab stops taking audio on the live socket", async () => {
  const open = (await opts()).json.running;
  const board = (await call(seller, `/api/live/${open.id}`)).json.meeting.board_id;
  const session = (await call(seller, `/api/boards/${board}/sessions`, "POST", { kind: "video" })).json;
  await call(seller, `/api/sessions/${session.id}/consent`, "POST", { checkbox: true });
  await call(seller, `/api/live/${open.id}/end`, "POST", {});
  const { WebSocket } = await import("ws");
  const ws = new WebSocket(`${base.replace("http", "ws")}/api/live?session=${session.id}`, { headers: { cookie: seller } });
  const code = await new Promise<number>((resolve) => { const t = setTimeout(() => { ws.terminate(); resolve(-1); }, 5000); ws.on("close", (c) => { clearTimeout(t); resolve(c); }); });
  assert.equal(code, 4409);
});
