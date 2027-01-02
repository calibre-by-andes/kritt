// OIDC identity sign-in (mock issuer), access requests and owner approval, privacy consent gate,
// tenant isolation on every API and WebSocket path, export, hard delete, and the speech-to-text consent gate.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { inflateRawSync } from "node:zlib";
import WebSocket from "ws";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";

// ---- mock OIDC identity issuer --------------------------------------------------------------------------------
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "k1", use: "sig", alg: "RS256" };
const CLIENT_SECRET = randomBytes(32).toString("base64url");
type Grant = { challenge: string; nonce: string; claims: Record<string, unknown> };
const grants = new Map<string, Grant>();
let tokenCalls = 0;
let issuer = "";

function jwt(claims: Record<string, unknown>, kid = "k1") {
  const head = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const sig = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url");
  return `${head}.${body}.${sig}`;
}

const idp = http.createServer((req, res) => {
  const url = new URL(req.url || "/", issuer);
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/.well-known/openid-configuration") {
    return json(200, { issuer, authorization_endpoint: `${issuer}auth`, token_endpoint: `${issuer}token`, jwks_uri: `${issuer}jwks` });
  }
  if (url.pathname === "/jwks") return json(200, { keys: [jwk] });
  if (url.pathname === "/token" && req.method === "POST") {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      tokenCalls += 1;
      const form = new URLSearchParams(raw);
      const grant = grants.get(form.get("code") || "");
      if (!grant || form.get("client_id") !== "kritt" || form.get("client_secret") !== CLIENT_SECRET) return json(400, { error: "invalid_client" });
      const challenge = createHash("sha256").update(form.get("code_verifier") || "").digest("base64url");
      if (challenge !== grant.challenge) return json(400, { error: "invalid_grant" });
      grants.delete(form.get("code") || "");
      const now = Math.floor(Date.now() / 1000);
      json(200, { id_token: jwt({ iss: issuer, aud: "kritt", azp: "kritt", iat: now, exp: now + 300, nonce: grant.nonce, ...grant.claims }) });
    });
    return;
  }
  json(404, {});
});
await new Promise<void>((resolve) => idp.listen(0, "127.0.0.1", resolve));
issuer = `http://127.0.0.1:${(idp.address() as { port: number }).port}/`;

// ---- Kritt under test --------------------------------------------------------------------------------------------
const dir = mkdtempSync(path.join(tmpdir(), "kritt-access-"));
const audioDir = path.join(dir, "audio");
const app = createApp(
  loadConfig({
    ...process.env,
    KRITT_DB: path.join(dir, "kritt.sqlite"),
    KRITT_AUDIO_DIR: audioDir,
    KRITT_SEED_DEMO: "0",
    KRITT_FORCE_MOCK: "1",
    EXTRACT_DEBOUNCE_MS: "100",
    KRITT_PASSWORD_LOGIN: "",
    KRITT_REGISTRATION: "closed",
    KRITT_OWNER_EMAIL: "",
    KRITT_OWNER_PASSWORD: "",
    KRITT_OWNER_EMAILS: "owner@example.com, second-owner@example.com",
    KRITT_PUBLIC_URL: "https://kritt.example.test",
    KRITT_REDIRECT_HOSTS: "old.example.test",
    KRITT_OIDC_ISSUER: issuer,
    KRITT_OIDC_CLIENT_ID: "kritt",
    KRITT_OIDC_CLIENT_SECRET: CLIENT_SECRET,
  }),
);
const port = await app.listen(0);
const base = `http://127.0.0.1:${port}`;

test.after(async () => {
  await app.close();
  idp.close();
});

type Res = { status: number; json: any; headers: Headers };
async function call(pathname: string, opts: { method?: string; cookie?: string; token?: string; body?: unknown; raw?: Buffer; host?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.host) headers.host = opts.host;
  let body: BodyInit | undefined;
  if (opts.raw) {
    body = new Uint8Array(opts.raw);
    headers["content-type"] = "application/octet-stream";
  } else if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${base}${pathname}`, { method: opts.method ?? "GET", headers, body, redirect: "manual" });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

function cookieFrom(headers: Headers, name: string) {
  for (const line of headers.getSetCookie()) {
    const [pair] = line.split(";");
    if (pair.startsWith(`${name}=`) && pair.length > name.length + 1) return pair;
  }
  return "";
}

/** Full browser-style sign-in: /auth/login -> (identity) -> /auth/callback. Returns the session cookie and landing. */
async function signIn(email: string, sub: string, claims: Record<string, unknown> = {}, next = "/") {
  const start = await call(`/auth/login?next=${encodeURIComponent(next)}`);
  assert.equal(start.status, 302);
  const auth = new URL(start.headers.get("location") || "");
  assert.equal(auth.origin + "/", issuer);
  assert.equal(auth.searchParams.get("client_id"), "kritt");
  assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
  assert.equal(auth.searchParams.get("redirect_uri"), "https://kritt.example.test/auth/callback");
  assert.match(auth.searchParams.get("scope") || "", /openid/);
  const flow = cookieFrom(start.headers, "kritt_oidc");
  assert.ok(flow);
  assert.match(start.headers.getSetCookie().join("\n"), /kritt_oidc=[^;]+; HttpOnly; SameSite=Lax; Path=\/auth/);
  const code = randomBytes(12).toString("hex");
  grants.set(code, {
    challenge: auth.searchParams.get("code_challenge") || "",
    nonce: auth.searchParams.get("nonce") || "",
    claims: { sub, email, email_verified: true, name: email.split("@")[0], ...claims },
  });
  const back = await call(`/auth/callback?code=${code}&state=${auth.searchParams.get("state")}`, { cookie: flow });
  assert.equal(back.status, 302);
  return { cookie: cookieFrom(back.headers, "kritt_session"), location: back.headers.get("location") || "" };
}

async function accept(cookie: string) {
  const res = await call("/api/me/consent", { method: "POST", cookie, body: { accept: true, version: PRIVACY_VERSION } });
  assert.equal(res.status, 200);
}

function unzip(buf: Buffer) {
  const files = new Map<string, Buffer>();
  let offset = 0;
  while (buf.readUInt32LE(offset) === 0x04034b50) {
    const method = buf.readUInt16LE(offset + 8);
    const size = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extra = buf.readUInt16LE(offset + 28);
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    const data = buf.subarray(offset + 30 + nameLen + extra, offset + 30 + nameLen + extra + size);
    files.set(name, method === 8 ? inflateRawSync(data) : data);
    offset += 30 + nameLen + extra + size;
  }
  return files;
}

function wsResult(url: string, cookie: string, send?: (ws: WebSocket) => void, waitMs = 600) {
  return new Promise<{ code: number | null; messages: any[] }>((resolve) => {
    const ws = new WebSocket(url, { headers: { cookie, origin: base } });
    const messages: any[] = [];
    let code: number | null = null;
    ws.on("open", () => send?.(ws));
    ws.on("message", (data) => messages.push(JSON.parse(String(data))));
    ws.on("close", (closeCode) => {
      code = closeCode;
      resolve({ code, messages });
    });
    ws.on("error", () => undefined);
    setTimeout(() => {
      if (ws.readyState === WebSocket.OPEN) ws.close();
      setTimeout(() => resolve({ code, messages }), 50);
    }, waitMs);
  });
}

// Shared across the ordered tests below.
let owner = "";
let alice = "";
let bob = "";
let aliceId = "";
let bobId = "";

test("health and the old hostname redirect", async () => {
  const health = await call("/api/health");
  assert.equal(health.json.oidc_identity, true);
  assert.equal(health.json.password_login, false);
  assert.equal(health.json.registration, "closed");
  const old = await new Promise<http.IncomingMessage>((resolve) =>
    http.get({ host: "127.0.0.1", port, path: "/request?x=1", headers: { host: "old.example.test" } }, (res) => {
      res.resume();
      resolve(res);
    }),
  );
  assert.equal(old.statusCode, 308);
  assert.equal(old.headers.location, "https://kritt.example.test/request?x=1");
  const privacy = await call("/privacy");
  assert.equal(privacy.status, 200);
  assert.match(String(privacy.json), /Anthropic API/);
  assert.match(String(privacy.json), /ElevenLabs Scribe/);
  assert.match(String(privacy.json), /hello@example.com/);
});

test("password sign-in is off by default (break-glass only)", async () => {
  assert.equal((await call("/api/auth/login", { method: "POST", body: { email: "owner@example.com", password: "whatever-long" } })).status, 403);
  assert.equal((await call("/api/auth/register", { method: "POST", body: { email: "x@example.com", password: "whatever-long" } })).status, 403);
});

test("sign-in rejects a bad state, a wrong nonce and an unverified email", async () => {
  const start = await call("/auth/login");
  const flow = cookieFrom(start.headers, "kritt_oidc");
  const bad = await call("/auth/callback?code=x&state=wrong", { cookie: flow });
  assert.equal(bad.headers.get("location"), "/?signin=failed");
  assert.equal(cookieFrom(bad.headers, "kritt_session"), "");

  const auth = new URL(start.headers.get("location") || "");
  const code = "nonce-test";
  grants.set(code, { challenge: auth.searchParams.get("code_challenge") || "", nonce: "not-the-nonce", claims: { sub: "s-x", email: "x@example.com", email_verified: true } });
  const wrongNonce = await call(`/auth/callback?code=${code}&state=${auth.searchParams.get("state")}`, { cookie: flow });
  assert.equal(wrongNonce.headers.get("location"), "/?signin=failed");

  const unverified = await signIn("u@example.com", "s-u", { email_verified: false }).catch(() => null);
  assert.equal(unverified?.cookie ?? "", "");
  const cancelled = await call("/auth/callback?error=access_denied", { cookie: flow });
  assert.equal(cancelled.headers.get("location"), "/?signin=cancelled");
});

test("access request reaches the owner, nothing is automatic, owner approves", async () => {
  const o = await signIn("owner@example.com", "sub-owner");
  owner = o.cookie;
  assert.equal(o.location, "/");
  let me = (await call("/api/auth/me", { cookie: owner })).json;
  assert.equal(me.user.status, "active");
  assert.equal(me.user.owner, true);
  assert.equal(me.user.consent_required, true);

  const a = await signIn("alice@example.com", "sub-alice", {}, "/");
  alice = a.cookie;
  assert.equal(a.location, "/request");
  me = (await call("/api/auth/me", { cookie: alice })).json;
  assert.equal(me.user.status, "new");
  aliceId = me.user.id;
  assert.equal((await call("/api/boards", { cookie: alice })).status, 403);
  const asked = await call("/api/access/request", { method: "POST", cookie: alice, body: { note: "Testing Kritt" } });
  assert.equal(asked.json.user.status, "pending");
  assert.equal((await call("/api/boards", { cookie: alice })).status, 403);

  const b = await signIn("bob@example.com", "sub-bob");
  bob = b.cookie;
  bobId = (await call("/api/auth/me", { cookie: bob })).json.user.id;
  await call("/api/access/request", { method: "POST", cookie: bob, body: {} });

  // Non-owners cannot see or use the admin page.
  assert.equal((await call("/api/admin/access", { cookie: alice })).status, 403);
  assert.equal((await call(`/api/admin/access/${aliceId}`, { method: "POST", cookie: alice, body: { decision: "approve" } })).status, 403);
  assert.equal((await call("/api/admin/access")).status, 401);

  me = (await call("/api/auth/me", { cookie: owner })).json;
  assert.equal(me.pending_count, 2);
  const list = await call("/api/admin/access", { cookie: owner });
  assert.equal(list.status, 200);
  assert.equal(list.json.pending_count, 2);
  const row = list.json.users.find((u: any) => u.email === "alice@example.com");
  assert.equal(row.status, "pending");
  assert.equal(row.request_note, "Testing Kritt");

  // Owners cannot be revoked from the dashboard.
  const ownerRow = list.json.users.find((u: any) => u.email === "owner@example.com");
  assert.equal((await call(`/api/admin/access/${ownerRow.id}`, { method: "POST", cookie: owner, body: { decision: "revoke" } })).status, 409);

  for (const id of [aliceId, bobId]) {
    const decided = await call(`/api/admin/access/${id}`, { method: "POST", cookie: owner, body: { decision: "approve" } });
    assert.equal(decided.json.user.status, "active");
  }
  assert.equal((await call("/api/admin/access", { cookie: owner })).json.pending_count, 0);
});

test("privacy consent gates every data route and the live socket", async () => {
  assert.equal((await call("/api/boards", { cookie: alice })).status, 403);
  const blocked = await wsResult(`ws://127.0.0.1:${port}/api/live?session=x`, alice);
  assert.equal(blocked.code, 4403);
  assert.equal((await call("/api/me/consent", { method: "POST", cookie: alice, body: { accept: true, version: "old" } })).status, 400);
  await accept(alice);
  await accept(bob);
  await accept(owner);
  assert.equal((await call("/api/boards", { cookie: alice })).status, 200);
});

test("tenant isolation: bob cannot reach any of alice's data on any path", async () => {
  const board = await call("/api/boards", { method: "POST", cookie: alice, body: { opportunity_name: "Alias Alpha", language: "en" } });
  const boardId = board.json.id;
  const session = await call(`/api/boards/${boardId}/sessions`, { method: "POST", cookie: alice, body: { kind: "video" } });
  const sessionId = session.json.id;
  await call(`/api/sessions/${sessionId}/consent`, { method: "POST", cookie: alice, body: { checkbox: true, audio_retention: "7d" } });
  await call(`/api/sessions/${sessionId}/segments`, {
    method: "POST",
    cookie: alice,
    body: { segments: [{ speaker: "client-1", start_ms: 0, end_ms: 1000, text: "Yes, that's fine." }, { speaker: "client-1", start_ms: 1000, end_ms: 4000, text: "We want thirty percent more bookings before May." }] },
  });
  await call(`/api/sessions/${sessionId}/extract`, { method: "POST", cookie: alice, body: { tier: "strong" } });
  const added = await call("/api/items", { method: "POST", cookie: alice, body: { board_id: boardId, field: "objective", text: "Alice secret objective" } });
  assert.equal(added.status, 201);
  const bundle = (await call(`/api/boards/${boardId}`, { cookie: alice })).json;
  const itemId = bundle.items[0].id;
  const suggestionId = bundle.suggestions[0]?.id || "sug_none";
  const proposalId = bundle.proposals[0]?.id || "prp_none";
  const share = await call(`/api/boards/${boardId}/shares`, { method: "POST", cookie: alice, body: { mode: "live" } });
  const aliceToken = (await call("/api/tokens", { method: "POST", cookie: alice, body: { label: "alice-bot" } })).json;
  assert.equal(bundle.sessions[0].consent_segment_id != null, true, "short spoken yes is linked as consent");

  const bobToken = (await call("/api/tokens", { method: "POST", cookie: bob, body: { label: "bob-bot" } })).json.token;
  const probes: [string, string, unknown?][] = [
    ["GET", `/api/boards/${boardId}`],
    ["GET", `/api/boards/${boardId}/at/1`],
    ["PATCH", `/api/boards/${boardId}`, { opportunity_name: "Hijack" }],
    ["GET", `/api/boards/${boardId}/preview`],
    ["GET", `/api/boards/${boardId}/events`],
    ["POST", `/api/boards/${boardId}/sessions`, { kind: "upload" }],
    ["POST", `/api/boards/${boardId}/shares`, { mode: "live" }],
    ["POST", `/api/boards/${boardId}/sharing`, { paused: true }],
    ["POST", `/api/boards/${boardId}/share-field`, { field: "objective", shared: true }],
    ["POST", `/api/shares/${share.json.id}/revoke`, {}],
    ["POST", `/api/sessions/${sessionId}/consent`, { checkbox: true }],
    ["POST", `/api/sessions/${sessionId}/segments`, { segments: [{ speaker: "client-1", start_ms: 0, end_ms: 1, text: "injected" }] }],
    ["POST", `/api/sessions/${sessionId}/extract`, { tier: "fast" }],
    ["POST", `/api/sessions/${sessionId}/end`, {}],
    ["POST", "/api/items", { board_id: boardId, field: "objective", text: "injected" }],
    ["PATCH", `/api/items/${itemId}`, { board_id: boardId, text: "injected" }],
    ["POST", `/api/proposals/${proposalId}/accept`, {}],
    ["POST", `/api/proposals/${proposalId}/reject`, {}],
    ["POST", `/api/suggestions/${suggestionId}`, { status: "dismissed" }],
    ["DELETE", `/api/tokens/${aliceToken.id}`],
    ["DELETE", `/api/boards/${boardId}`],
  ];
  for (const auth of [{ cookie: bob }, { token: bobToken }]) {
    for (const [method, pathname, body] of probes) {
      const res = await call(pathname, { method, body, ...auth });
      if (pathname.startsWith("/api/tokens/")) {
        assert.equal(res.status, "token" in auth ? 403 : 200, "only a browser session manages tokens; there it is scoped to the caller and is a no-op");
        continue;
      }
      assert.equal(res.status, 404, `${method} ${pathname} should be 404 for another user, got ${res.status}`);
    }
    const audio = await call(`/api/sessions/${sessionId}/audio?filename=x.wav`, { method: "POST", raw: Buffer.from("RIFFxxxx"), ...auth });
    assert.equal(audio.status, 404);
  }
  const bobBoards = (await call("/api/boards", { cookie: bob })).json.boards;
  assert.equal(bobBoards.length, 0);
  const ws = await wsResult(`ws://127.0.0.1:${port}/api/live?session=${sessionId}`, bob);
  assert.equal(ws.code, 4404);
  const wsToken = await wsResult(`ws://127.0.0.1:${port}/api/live?session=${sessionId}&token=${bobToken}`, "");
  assert.equal(wsToken.code, 4404);
  // alice's token still works, the board is untouched, nothing was injected
  const still = await call(`/api/boards/${boardId}`, { token: aliceToken.token });
  assert.equal(still.status, 200);
  assert.equal(still.json.board.opportunity_name, "Alias Alpha");
  assert.equal(JSON.stringify(still.json).includes("injected"), false);
  assert.equal(still.json.board.sharing_paused, false);
  const bobExport = unzip(Buffer.from(await (await fetch(`${base}/api/me/export`, { headers: { cookie: bob } })).arrayBuffer()));
  const bobJson = bobExport.get("export.json")!.toString("utf8");
  assert.equal(bobJson.includes("Alias Alpha"), false);
  assert.equal(bobJson.includes("Alice secret"), false);
});

test("speech-to-text consent gate: no audio is stored or sent before the client's yes", async () => {
  const board = await call("/api/boards", { method: "POST", cookie: bob, body: { opportunity_name: "Alias Bravo", language: "en" } });
  const session = await call(`/api/boards/${board.json.id}/sessions`, { method: "POST", cookie: bob, body: { kind: "upload" } });
  const before = existsSync(audioDir) ? readdirSync(audioDir).length : 0;
  const up = await call(`/api/sessions/${session.json.id}/audio?filename=studio.wav&keep=7d`, { method: "POST", cookie: bob, raw: Buffer.from("RIFFfake") });
  assert.equal(up.status, 409);
  assert.equal(existsSync(audioDir) ? readdirSync(audioDir).length : 0, before, "no file written");
  const live = await wsResult(
    `ws://127.0.0.1:${port}/api/live?session=${session.json.id}`,
    bob,
    (ws) => {
      ws.send(JSON.stringify({ type: "arm_fixture", id: "studio" }));
      ws.send(Buffer.concat([Buffer.from([0]), Buffer.alloc(3200)]));
      ws.send(JSON.stringify({ type: "audio", channel: "mic", audio_base_64: Buffer.alloc(3200).toString("base64") }));
    },
    900,
  );
  assert.ok(live.messages.some((m) => m.type === "error" && /Consent is not recorded/.test(m.message)));
  assert.equal(live.messages.some((m) => m.type === "partial" || m.type === "segment"), false);
  const declined = await call(`/api/sessions/${session.json.id}/consent`, { method: "POST", cookie: bob, body: { checkbox: true, declined: true } });
  assert.equal(declined.json.consent_checkbox, false);
  assert.equal((await call(`/api/sessions/${session.json.id}/audio?filename=studio.wav`, { method: "POST", cookie: bob, raw: Buffer.from("RIFFfake") })).status, 409);
});

test("export: zip with everything the user owns, plus kept audio", async () => {
  const boards = (await call("/api/boards", { cookie: alice })).json.boards;
  const board = boards[0];
  const session = await call(`/api/boards/${board.id}/sessions`, { method: "POST", cookie: alice, body: { kind: "upload" } });
  await call(`/api/sessions/${session.json.id}/consent`, { method: "POST", cookie: alice, body: { checkbox: true, audio_retention: "7d" } });
  const up = await call(`/api/sessions/${session.json.id}/audio?filename=studio.wav`, { method: "POST", cookie: alice, raw: Buffer.from("RIFF-alice-audio") });
  assert.equal(up.status, 202);
  assert.ok(readdirSync(audioDir).some((name) => name.startsWith(session.json.id)));

  const res = await fetch(`${base}/api/me/export`, { headers: { cookie: alice } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/zip");
  assert.match(res.headers.get("content-disposition") || "", /attachment; filename="kritt-export-/);
  const files = unzip(Buffer.from(await res.arrayBuffer()));
  assert.ok(files.has("README.txt"));
  const data = JSON.parse(files.get("export.json")!.toString("utf8"));
  assert.equal(data.format, "kritt-export-v1");
  assert.equal(data.user.email, "alice@example.com");
  assert.equal(data.boards.length, 1);
  assert.ok(data.boards[0].segments.length >= 2);
  assert.ok(data.boards[0].items.some((item: any) => item.text === "Alice secret objective"));
  assert.ok(data.boards[0].sessions.some((s: any) => s.consent_checkbox));
  assert.equal(JSON.stringify(data).includes('"token"'), false, "share-link tokens are not exported");
  const audioName = [...files.keys()].find((name) => name.startsWith(`audio/${session.json.id}`));
  assert.ok(audioName);
  assert.equal(files.get(audioName!)!.toString(), "RIFF-alice-audio");
  assert.equal((await call("/api/me/export")).status, 401);
});

test("delete: confirmation required, then a hard delete of rows and files; others untouched", async () => {
  const sessionsBefore = app.store.sessionIdsForUser(aliceId);
  const boardIds = (await call("/api/boards", { cookie: alice })).json.boards.map((b: any) => b.id);
  assert.ok(sessionsBefore.length >= 2);
  assert.equal((await call("/api/me", { method: "DELETE", cookie: alice, body: { confirm: "nope" } })).status, 400);
  assert.equal((await call("/api/boards", { cookie: alice })).status, 200, "nothing deleted without confirmation");
  const bobBefore = app.store.countForUser(bobId);

  const del = await call("/api/me", { method: "DELETE", cookie: alice, body: { confirm: "ALICE@example.com" } });
  assert.equal(del.status, 200);
  assert.equal(del.json.deleted, true);
  assert.ok(del.json.audio_files_removed >= 1);
  assert.ok(Object.values(app.store.countForUser(aliceId)).every((n) => n === 0));
  assert.equal(app.store.orphanCount(boardIds), 0);
  assert.equal(app.store.segmentCount(sessionsBefore), 0);
  assert.equal(readdirSync(audioDir).filter((name) => sessionsBefore.some((id) => name.startsWith(id))).length, 0);
  assert.equal((await call("/api/auth/me", { cookie: alice })).json.user, null, "session is gone");
  assert.deepEqual(app.store.countForUser(bobId), bobBefore);

  // Signing in again starts from scratch: a new account with no access.
  const again = await signIn("alice@example.com", "sub-alice");
  assert.equal(again.location, "/request");
  assert.equal((await call("/api/auth/me", { cookie: again.cookie })).json.user.status, "new");
});

test("board delete removes one board and its sessions", async () => {
  const board = await call("/api/boards", { method: "POST", cookie: bob, body: { opportunity_name: "Alias Charlie", language: "en" } });
  const session = await call(`/api/boards/${board.json.id}/sessions`, { method: "POST", cookie: bob, body: { kind: "upload" } });
  const del = await call(`/api/boards/${board.json.id}`, { method: "DELETE", cookie: bob });
  assert.equal(del.status, 200);
  assert.equal(app.store.orphanCount([board.json.id]), 0);
  assert.equal(app.store.session(session.json.id), null);
});

test("revoke signs the user out and removes their tokens; decline keeps them out", async () => {
  const token = (await call("/api/tokens", { method: "POST", cookie: bob, body: { label: "b2" } })).json.token;
  const revoked = await call(`/api/admin/access/${bobId}`, { method: "POST", cookie: owner, body: { decision: "revoke" } });
  assert.equal(revoked.json.user.status, "revoked");
  assert.equal((await call("/api/auth/me", { cookie: bob })).json.user, null);
  assert.equal((await call("/api/boards", { token })).status, 401);
  const back = await signIn("bob@example.com", "sub-bob");
  assert.equal(back.location, "/request");
  assert.equal((await call("/api/boards", { cookie: back.cookie })).status, 403);
  await call("/api/access/request", { method: "POST", cookie: back.cookie, body: { note: "again" } });
  const declined = await call(`/api/admin/access/${bobId}`, { method: "POST", cookie: owner, body: { decision: "decline" } });
  assert.equal(declined.json.user.status, "declined");
  assert.equal((await call("/api/boards", { cookie: back.cookie })).status, 401, "declined sessions are ended");
});

test("second configured owner is active on first sign-in and can use the admin page", async () => {
  const second = await signIn("second-owner@example.com", "sub-owner-2");
  assert.equal(second.location, "/");
  assert.equal((await call("/api/admin/access", { cookie: second.cookie })).status, 200);
});
