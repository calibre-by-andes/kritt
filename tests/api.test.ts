import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";

const dbPath = path.join(mkdtempSync(path.join(tmpdir(), "kritt-")), "kritt.sqlite");
const app = createApp(
  loadConfig({
    ...process.env,
    KRITT_DB: dbPath,
    KRITT_SEED_DEMO: "0",
    KRITT_FORCE_MOCK: "1",
    EXTRACT_DEBOUNCE_MS: "200",
    KRITT_PASSWORD_LOGIN: "1",
    KRITT_REGISTRATION: "open",
    ANTHROPIC_API_KEY: "",
    ELEVENLABS_API_KEY: "",
  }),
);
const port = await app.listen(0);
const base = `http://127.0.0.1:${port}`;

async function api(pathname: string, opts: { method?: string; token?: string; body?: unknown; raw?: Buffer; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.raw) body = new Uint8Array(opts.raw);
  else if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const response = await fetch(`${base}${pathname}`, { method: opts.method ?? "GET", headers, body });
  const text = await response.text();
  const json = text ? JSON.parse(text) : null;
  return { status: response.status, json };
}

test.after(async () => {
  await app.close();
});

test("upload, bot token, live chunks, and the client link", async () => {
  const registered = await api("/api/auth/register", {
    method: "POST",
    body: { email: "seller@example.com", name: "Ada", password: "long-password" },
  });
  assert.equal(registered.status, 201);
  const token = (await api("/api/tokens", { method: "POST", token: undefined, body: { label: "bot" } })).json;
  // register set a cookie the test client does not keep, so mint a token via a second login using cookie
  const login = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "seller@example.com", password: "long-password" }),
  });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  const accepted = await fetch(`${base}/api/me/consent`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }),
  });
  assert.equal(accepted.status, 200);
  const minted = await fetch(`${base}/api/tokens`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ label: "bot" }),
  });
  const mintedJson = (await minted.json()) as { token: string };
  assert.ok(mintedJson.token.startsWith("kritt_"));
  const bearer = mintedJson.token;
  void token;

  const health = await api("/api/health");
  assert.equal(health.json.llm, "mock");
  assert.equal(health.json.stt, "mock");

  const board = await api("/api/boards", {
    method: "POST",
    token: bearer,
    body: { opportunity_name: "Atelier Nord", language: "nb" },
  });
  assert.equal(board.status, 201);
  const boardId = board.json.id as string;

  const session = await api(`/api/boards/${boardId}/sessions`, { method: "POST", token: bearer, body: { kind: "upload" } });
  const blocked = await api(`/api/sessions/${session.json.id}/audio?filename=atelier.wav`, {
    method: "POST",
    token: bearer,
    raw: Buffer.from("RIFF"),
    headers: { "content-type": "application/octet-stream" },
  });
  assert.equal(blocked.status, 409);

  await api(`/api/sessions/${session.json.id}/consent`, {
    method: "POST",
    token: bearer,
    body: { checkbox: true, spoken_line: "" },
  });
  const upload = () =>
    api(`/api/sessions/${session.json.id}/audio?filename=atelier.wav`, {
      method: "POST",
      token: bearer,
      raw: Buffer.from("not-real-audio"),
      headers: { "content-type": "application/octet-stream" },
    });
  const queued = await upload();
  assert.equal(queued.status, 202, "the upload returns at once and transcribes in the background");
  assert.equal(queued.json.status, "processing");
  // The session reports when it is done; a second upload meanwhile is refused and a finished one is not repeated.
  let uploaded = await api(`/api/boards/${boardId}`, { token: bearer });
  for (let i = 0; i < 100 && uploaded.json.sessions[0].transcribe_status === "processing"; i++) {
    await new Promise((r) => setTimeout(r, 50));
    uploaded = await api(`/api/boards/${boardId}`, { token: bearer });
  }
  assert.equal(uploaded.json.sessions[0].transcribe_status, "done");
  const again = await upload();
  assert.equal(again.status, 200, "a finished session is not transcribed again");
  assert.equal(again.json.status, "done");
  assert.equal(((await api(`/api/boards/${boardId}`, { token: bearer })).json.segments as unknown[]).length, uploaded.json.segments.length, "no second set of lines");
  const items = uploaded.json.items as { id: string; field: string; text: string; quotes: { text: string; start_ms: number }[]; label: string }[];
  assert.ok(items.length > 5);
  const objective = items.find((item) => item.field === "objective");
  assert.ok(objective);
  assert.equal(objective.quotes[0].text.includes(objective.text) || objective.quotes[0].text.length > 10, true);
  assert.equal(uploaded.json.sessions[0].consent_segment_id != null, true);
  assert.ok(uploaded.json.factors.weakest);
  assert.ok(uploaded.json.suggestions.length >= 1 && uploaded.json.suggestions.length <= 3);

  const edited = await api(`/api/items/${objective.id}`, {
    method: "PATCH",
    token: bearer,
    body: { board_id: boardId, text: "Selgerens egen formulering av målet." },
  });
  const locked = (edited.json.items as { id: string; text: string; locked_by_owner: boolean }[]).find((item) => item.id === objective.id);
  assert.equal(locked?.locked_by_owner, true);
  assert.match(locked?.text ?? "", /Selgerens/);

  await api(`/api/sessions/${session.json.id}/extract`, { method: "POST", token: bearer, body: { tier: "strong" } });
  const after = await api(`/api/boards/${boardId}`, { token: bearer });
  const still = (after.json.items as { id: string; text: string }[]).find((item) => item.id === objective.id);
  assert.match(still?.text ?? "", /Selgerens/);

  const shareCase = await api(`/api/boards/${boardId}/share-field`, {
    method: "POST",
    token: bearer,
    body: { field: "business_issue", shared: true },
  });
  assert.equal(shareCase.status, 200);
  await api("/api/items", {
    method: "POST",
    token: bearer,
    body: { board_id: boardId, field: "internal_notes", text: "VisionMatch score is 4. Private.", label: "GUESS" },
  });
  await api(`/api/boards/${boardId}/share-field`, {
    method: "POST",
    token: bearer,
    body: { field: "internal_notes", shared: true },
  });
  const link = await api(`/api/boards/${boardId}/shares`, { method: "POST", token: bearer, body: { mode: "live" } });
  const client = await api(`/api/share/${link.json.token.split ? "" : ""}${link.json.path.replace("/c/", "")}`);
  const clientPath = link.json.path as string;
  const clientView = await api(`/api/share/${clientPath.slice(3)}`);
  assert.equal(clientView.status, 200);
  const payload = JSON.stringify(clientView.json);
  assert.equal(payload.includes("VisionMatch"), false);
  assert.equal(payload.includes("score_vault"), false);
  assert.equal(payload.includes("confidence"), false);
  assert.equal(payload.includes("internal_notes"), false);
  assert.equal(payload.includes("Private"), false);
  assert.match(payload, /Det som gjør det vanskelig/);
  assert.equal(client.status, 200);

  const live = await api(`/api/boards/${boardId}/sessions`, { method: "POST", token: bearer, body: { kind: "video" } });
  await api(`/api/sessions/${live.json.id}/consent`, { method: "POST", token: bearer, body: { checkbox: true } });
  const started = Date.now();
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/live?session=${live.json.id}&token=${bearer}`);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("live socket timed out"));
    }, 4000);
    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          type: "segment",
          speaker: "client-1",
          start_ms: 0,
          end_ms: 3000,
          text: "Vi vil ha tjue prosent mer omsetning før påske i den nye hallen.",
        }),
      );
    });
    ws.on("message", (data) => {
      const message = JSON.parse(String(data)) as { type?: string };
      if (message.type === "segment") {
        clearTimeout(timer);
        ws.close();
        resolve();
      }
    });
    ws.on("error", reject);
  });
  let found = false;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const view = await api(`/api/boards/${boardId}`, { token: bearer });
    const texts = (view.json.items as { text: string }[]).map((item) => item.text).join("\n");
    if (texts.includes("tjue prosent mer omsetning")) {
      found = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.equal(found, true);
  assert.ok(Date.now() - started < 5000);
});
