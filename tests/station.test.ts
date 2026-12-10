// conversation station (seller-only live checklist), owner-only replay, and the live line push.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { applyStation, emptyStation, Station, stationView, TOPICS } from "../src/station.ts";
import type { Segment } from "../src/types.ts";

const seg = (id: string, seq: number, text: string, channel = "mixed", start = seq * 4000, end = seq * 4000 + 3000): Segment => ({
  id, session_id: "s", seq, speaker: "speaker", channel, start_ms: start, end_ms: end, text, lang: "nb", stt_confidence: 0.9,
});

test("applyStation: statuses, never drops a have, questions cleared when a topic is complete, talk share", () => {
  let s = emptyStation("b", "nb");
  const fresh = [seg("a", 1, "Hva vil dere oppnå?"), seg("b", 2, "Vi vil doble bookingene før mai.")];
  s = applyStation(s, fresh, {
    lines: [{ id: "a", speaker: "seller", topic: "objective" }, { id: "b", speaker: "client", topic: "objective" }],
    checks: [{ key: "objective.goal", status: "have", note: "doble bookingene", line_id: "b" }, { key: "objective.timing", status: "ask" }, { key: "nope.x", status: "have" }],
    questions: [{ topic: "objective", items: ["Hvorfor før mai?", "Hva skjer om dere ikke når det?", "third is dropped"] }],
  });
  assert.equal(s.checks["objective.goal"].status, "have");
  assert.equal(s.checks["objective.goal"].at_ms, 11000);
  assert.equal(s.checks["objective.timing"].status, "ask");
  assert.equal(s.questions.objective.length, 2);
  assert.equal(s.talk.seller_ms, 3000);
  assert.equal(s.talk.client_ms, 3000);
  s = applyStation(s, [seg("c", 3, "x")], { checks: [{ key: "objective.goal", status: "missing" }] });
  assert.equal(s.checks["objective.goal"].status, "have", "a have is never dropped");
  s = applyStation(s, [seg("d", 4, "y")], { checks: [{ key: "objective.timing", status: "have" }, { key: "objective.issue", status: "have" }] });
  assert.deepEqual(s.questions.objective, []);
  const view = stationView(s);
  const objective = view.topics.find((t) => t.id === "objective")!;
  assert.equal(objective.completion, 100);
  assert.equal(view.topics.length, TOPICS.length);
  assert.equal(view.talk.seller_pct, 25); // a=seller 3s; b,c,d client 9s
});

test("applyStation: channel beats the model on who spoke", () => {
  const s = applyStation(emptyStation("b", "en"), [seg("m", 1, "hi", "mic"), seg("t", 2, "hello", "tab")], {
    lines: [{ id: "m", speaker: "client", topic: "other" }, { id: "t", speaker: "seller", topic: "other" }],
  });
  assert.equal(s.segs.m.speaker, "seller");
  assert.equal(s.segs.t.speaker, "client");
});

test("Station runner: debounced, one pass in flight, catches up on lines that arrive during a pass", async () => {
  const lines: Segment[] = [];
  let calls = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const published: number[] = [];
  const station = new Station({
    model: {
      name: "fake",
      async run(input) {
        calls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 60));
        inFlight -= 1;
        return { lines: input.fresh.map((f) => ({ id: f.id, speaker: "client", topic: "problems" })), checks: [], questions: [] };
      },
    },
    load: () => null,
    save: () => {},
    segments: (_s, after) => lines.filter((l) => l.seq > after),
    language: () => "nb",
    publish: (_b, view) => published.push(view.passes),
    debounceMs: 20,
    maxWaitMs: 100,
  });
  for (let i = 1; i <= 3; i += 1) {
    lines.push(seg(`x${i}`, i, "line"));
    station.schedule("b", "s");
  }
  await new Promise((r) => setTimeout(r, 45));
  lines.push(seg("x4", 4, "late"));
  station.schedule("b", "s");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(maxInFlight, 1);
  assert.ok(calls >= 2 && calls <= 3, `calls ${calls}`);
  assert.equal(Object.keys(station.state("b").segs).length, 4, "every line labelled once");
  station.dispose();
});

const dbPath = path.join(mkdtempSync(path.join(tmpdir(), "kritt-st-")), "kritt.sqlite");
const app = createApp(
  loadConfig({
    ...process.env,
    KRITT_DB: dbPath,
    KRITT_SEED_DEMO: "0",
    KRITT_FORCE_MOCK: "1",
    EXTRACT_DEBOUNCE_MS: "50",
    KRITT_STATION_DEBOUNCE_MS: "30",
    KRITT_PASSWORD_LOGIN: "1",
    KRITT_REGISTRATION: "open",
    KRITT_OWNER_EMAILS: "owner@example.com",
  }),
);
const port = await app.listen(0);
const base = `http://127.0.0.1:${port}`;
test.after(() => app.close());

async function signUp(email: string) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, pathname: string, method = "GET", body?: unknown) {
  const r = await fetch(base + pathname, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}

test("station API: SSE station events for the seller, never on a client link; replay owner-only; delete clears it", async () => {
  const owner = await signUp("owner@example.com");
  const other = await signUp("other@example.com");
  const board = (await call(owner, "/api/boards", "POST", { opportunity_name: "Station test", language: "nb" })).json;
  assert.equal((await call(other, `/api/boards/${board.id}/station`)).status, 404, "isolation");
  const otherBoard = (await call(other, "/api/boards", "POST", { opportunity_name: "Other", language: "nb" })).json;
  assert.equal((await call(other, `/api/boards/${otherBoard.id}/sessions`, "POST", { kind: "replay" })).status, 403, "replay is owner only");
  const session = (await call(owner, `/api/boards/${board.id}/sessions`, "POST", { kind: "replay" })).json;
  assert.ok(session.id);
  await call(owner, `/api/sessions/${session.id}/consent`, "POST", { checkbox: true });
  const share = (await call(owner, `/api/boards/${board.id}/shares`, "POST", { mode: "live" })).json;

  const events: string[] = [];
  const clientEvents: string[] = [];
  const ctl = new AbortController();
  const read = async (url: string, headers: Record<string, string>, sink: string[]) => {
    const r = await fetch(url, { headers, signal: ctl.signal });
    const dec = new TextDecoder();
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) sink.push(dec.decode(chunk));
  };
  void read(`${base}/api/boards/${board.id}/events`, { cookie: owner }, events).catch(() => {});
  const token = share.token;
  assert.ok(token, "share token");
  void read(`${base}/api/share/${token}/events`, {}, clientEvents).catch(() => {});
  await new Promise((r) => setTimeout(r, 100));
  await call(owner, `/api/sessions/${session.id}/segments`, "POST", {
    segments: [{ speaker: "client-1", start_ms: 0, end_ms: 3000, text: "Målet vårt er å doble bookingene, men telefonen tar all tiden." }],
  });
  await new Promise((r) => setTimeout(r, 400));
  ctl.abort();
  const sse = events.join("");
  assert.match(sse, /event: station/);
  assert.ok(!clientEvents.join("").includes("event: station"), "station never goes to a client link");
  const view = (await call(owner, `/api/boards/${board.id}/station`)).json;
  assert.equal(view.passes >= 1, true);
  assert.equal(view.topics.find((t: { id: string }) => t.id === "objective").checks.find((c: { id: string }) => c.id === "goal").status, "have");
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(app.store.station(board.id), "saved after publish");
  const reset = (await call(owner, `/api/boards/${board.id}/station/reset`, "POST")).json;
  assert.equal(reset.passes, 0);
  assert.equal((await call(owner, `/api/boards/${board.id}`, "DELETE")).status, 200);
  assert.equal(app.store.station(board.id), null);
});

test("talk share: one recorder, voices mapped by majority of the model's labels", () => {
  const a = { ...seg("1", 1, "q"), speaker: "spk_0" };
  const b = { ...seg("2", 2, "long answer", "mixed", 8000, 20000), speaker: "spk_1" };
  const c = { ...seg("3", 3, "q2", "mixed", 21000, 23000), speaker: "spk_0" };
  const s = applyStation(emptyStation("b", "nb"), [a, b, c], {
    lines: [{ id: "1", speaker: "seller", topic: "objective" }, { id: "2", speaker: "client", topic: "objective" }, { id: "3", speaker: "client", topic: "problems" }],
  });
  // spk_0: seller 3s vs client 2s -> seller; so line 3 counts as seller too
  assert.equal(s.talk.seller_ms, 5000);
  assert.equal(s.talk.client_ms, 12000);
  assert.equal(s.talk.by_topic.problems.seller_ms, 2000);
});

test("visionmatch: the prompt tells the model when each of the three checks is have", async () => {
  const { createStationModel, VISIONMATCH_GUIDANCE } = await import("../src/station.ts");
  let system = "";
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
    system = JSON.parse(init.body).system[0].text;
    return new Response(JSON.stringify({ content: [{ type: "tool_use", name: "update_station", input: { lines: [], checks: [], questions: [] } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const model = createStationModel({ ...loadConfig({}), anthropicKey: "test-key" });
    await model.run({ language: "en", state: emptyStation("b", "en"), earlier: [], fresh: [seg("a", 1, "hi")] });
  } finally {
    globalThis.fetch = real;
  }
  assert.ok(system.includes(VISIONMATCH_GUIDANCE));
  for (const needle of ["visionmatch.fix_view", "visionmatch.match", "visionmatch.why_us", "Agreement can be implicit", "no seller line needed", "only the seller spoke", "not have"]) {
    assert.ok(system.includes(needle), needle);
  }
});

test("visionmatch: all three checks reach have through applyStation, and a manual check is never overridden", () => {
  let s = emptyStation("b", "en");
  s.checks["visionmatch.why_us"] = { status: "ask", note: "mine", seg_id: null, at_ms: null, manual: true };
  s = applyStation(s, [seg("a", 1, "I want to know before the shipment spoils.")], {
    lines: [{ id: "a", speaker: "client", topic: "visionmatch" }],
    checks: [
      { key: "visionmatch.fix_view", status: "have", note: "know before it spoils", line_id: "a" },
      { key: "visionmatch.match", status: "have", line_id: "a" },
      { key: "visionmatch.why_us", status: "have", line_id: "a" },
    ],
    questions: [],
  });
  assert.equal(s.checks["visionmatch.fix_view"].status, "have");
  assert.equal(s.checks["visionmatch.match"].status, "have");
  assert.deepEqual([s.checks["visionmatch.why_us"].status, s.checks["visionmatch.why_us"].note], ["ask", "mine"]);
});
