// G2 for /mcp/core: the authorization server hands out a core-audience, read-only grant. Synthetic users only. No network.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import net from "node:net";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";

const dbPath = path.join(mkdtempSync(path.join(tmpdir(), "kritt-mcp-core-g2-")), "kritt.sqlite");
const freePort = await new Promise<number>((resolve) => {
  const probe = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address() as net.AddressInfo;
    probe.close(() => resolve(port));
  });
});
const base = `http://127.0.0.1:${freePort}`;
const config = loadConfig({
  ...process.env,
  KRITT_DB: dbPath,
  KRITT_SEED_DEMO: "0",
  KRITT_FORCE_MOCK: "1",
  KRITT_PASSWORD_LOGIN: "1",
  KRITT_REGISTRATION: "open",
  KRITT_PUBLIC_URL: base,
  KRITT_MCP_REDIRECT_HOSTS: "",
  KRITT_RESEARCH_LIVE: "0",
  ANTHROPIC_API_KEY: "",
  ELEVENLABS_API_KEY: "",
  AZURE_SPEECH_KEY: "",
});
const app = createApp(config);
await app.listen(freePort);
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
test.after(async () => {
  await app.close();
});

type Json = Record<string, any>;
async function call(pathname: string, init: { method?: string; headers?: Record<string, string>; body?: string; cookie?: string } = {}) {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.cookie) headers.cookie = init.cookie;
  const res = await fetch(`${base}${pathname}`, { method: init.method ?? "GET", headers, body: init.body, redirect: "manual" });
  const text = await res.text();
  let json: Json | null = null;
  try {
    json = text ? (JSON.parse(text) as Json) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}
const jsonPost = (pathname: string, body: unknown, cookie?: string) =>
  call(pathname, { method: "POST", cookie, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const formPost = (pathname: string, form: URLSearchParams, cookie?: string) =>
  call(pathname, { method: "POST", cookie, headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });

async function signedIn(email: string) {
  assert.equal((await jsonPost("/api/auth/register", { email, name: email.split("@")[0], password: "long-password-1" })).status, 201);
  const login = await jsonPost("/api/auth/login", { email, password: "long-password-1" });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  assert.equal((await jsonPost("/api/me/consent", { accept: true, version: PRIVACY_VERSION }, cookie)).status, 200);
  return cookie;
}

function pkce() {
  const verifier = randomBytes(40).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** Run authorize, consent and token. Returns every step so a test can look at the consent page and the token reply. */
async function connect(cookie: string, opts: { scope: string; resource?: string; tryWrite?: boolean; tokenResource?: string }) {
  const client = (await jsonPost("/oauth/register", { client_name: "Claude", redirect_uris: [REDIRECT] })).json!;
  const { verifier, challenge } = pkce();
  const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "st-g2", scope: opts.scope });
  if (opts.resource) q.set("resource", opts.resource);
  const first = await call(`/oauth/authorize?${q}`);
  if (first.status !== 302 || !first.headers.get("location")!.startsWith("/oauth/consent/")) return { first, client };
  const consentPath = first.headers.get("location")!;
  const page = await call(consentPath, { cookie });
  const form = new URLSearchParams({ decision: "allow" });
  if (opts.tryWrite) form.set("write", "1");
  const done = await formPost(consentPath, form, cookie);
  assert.equal(done.status, 302, done.text);
  const code = new URL(done.headers.get("location")!).searchParams.get("code")!;
  const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier });
  if (opts.tokenResource) body.set("resource", opts.tokenResource);
  const tokens = await formPost("/oauth/token", body);
  return { first, client, page, done, tokens };
}

let rpcId = 1;
async function rpc(pathname: string, token: string, method: string, params: Json = {}) {
  return call(pathname, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }) });
}
const toolNames = (res: { json: Json | null }) => (res.json!.result.tools as { name: string }[]).map((tool) => tool.name);

const alice = await signedIn("alice-g2@example.com");
const aliceUser = app.store.userByEmail("alice-g2@example.com")!;
const aliceBoard = (await jsonPost("/api/boards", { opportunity_name: "Atelier Nord G2", language: "en" }, alice)).json!.id as string;
const grantResource = (userId: string) => (app.store.database.prepare("SELECT resource, scope FROM oauth_grants WHERE user_id = ? ORDER BY created_at DESC LIMIT 1").get(userId) as { resource: string; scope: string });

test("core audience flow", async (t) => {
  await t.test("discovery names the core resource and only kritt.read", async () => {
    const meta = (await call("/.well-known/oauth-protected-resource/mcp/core")).json!;
    assert.equal(meta.resource, `${base}/mcp/core`);
    assert.deepEqual(meta.scopes_supported, ["kritt.read"]);
    assert.deepEqual(meta.authorization_servers, [base]);
    const as = (await call("/.well-known/oauth-authorization-server")).json!;
    assert.equal(as.authorization_endpoint, `${base}/oauth/authorize`);
  });

  let coreAccess = "";
  let coreRefresh = "";
  await t.test("resource=/mcp/core with a write request still mints a read-only core grant", async () => {
    const run = await connect(alice, { scope: "kritt.read kritt.write", resource: `${base}/mcp/core`, tryWrite: true, tokenResource: `${base}/mcp/core` });
    assert.equal(run.tokens!.status, 200, run.tokens!.text);
    assert.equal(run.page!.text.includes('name="write"'), false, "the consent page does not offer kritt.write for core");
    assert.equal(run.tokens!.json!.scope, "kritt.read");
    const stored = grantResource(aliceUser.id);
    assert.equal(stored.resource, `${base}/mcp/core`);
    assert.equal(stored.scope, "kritt.read");
    coreAccess = run.tokens!.json!.access_token;
    coreRefresh = run.tokens!.json!.refresh_token;
  });

  await t.test("the core token lists exactly the four read-only tools and reads a board", async () => {
    const list = await rpc("/mcp/core", coreAccess, "tools/list");
    assert.equal(list.status, 200, list.text);
    assert.deepEqual(toolNames(list), ["whoami", "list_boards", "get_board", "get_transcript"]);
    const board = await rpc("/mcp/core", coreAccess, "tools/call", { name: "get_board", arguments: { board_id: aliceBoard } });
    assert.equal(board.status, 200, board.text);
    assert.equal(Boolean(board.json!.result.isError), false);
    const write = await rpc("/mcp/core", coreAccess, "tools/call", { name: "add_note", arguments: { board_id: aliceBoard, text: "no" } });
    assert.equal(write.json!.error.code, -32602);
  });

  await t.test("the core token does not work on /mcp", async () => {
    const res = await rpc("/mcp", coreAccess, "tools/list");
    assert.equal(res.status, 401, res.text);
  });

  await t.test("refresh keeps the core audience and the read-only scope", async () => {
    const refreshed = await formPost("/oauth/token", new URLSearchParams({ grant_type: "refresh_token", refresh_token: coreRefresh, client_id: (app.store.database.prepare("SELECT client_id FROM oauth_grants WHERE user_id = ? ORDER BY created_at DESC LIMIT 1").get(aliceUser.id) as { client_id: string }).client_id }));
    assert.equal(refreshed.status, 200, refreshed.text);
    assert.equal(refreshed.json!.scope, "kritt.read");
    assert.equal((await rpc("/mcp/core", refreshed.json!.access_token, "tools/list")).status, 200);
    assert.equal((await rpc("/mcp", refreshed.json!.access_token, "tools/list")).status, 401);
  });

  await t.test("a trailing slash on the resource is accepted", async () => {
    const run = await connect(alice, { scope: "kritt.read", resource: `${base}/mcp/core/` });
    assert.equal(run.tokens!.status, 200, run.tokens!.text);
    assert.equal(grantResource(aliceUser.id).resource, `${base}/mcp/core`);
  });

  await t.test("a token request that names another resource is refused", async () => {
    const run = await connect(alice, { scope: "kritt.read", resource: `${base}/mcp/core`, tokenResource: `${base}/mcp` });
    assert.equal(run.tokens!.status, 400);
    assert.equal(run.tokens!.json!.error, "invalid_target");
  });

  await t.test("an unknown resource is refused at authorize and mints nothing", async () => {
    const before = (app.store.database.prepare("SELECT COUNT(*) AS n FROM oauth_requests").get() as { n: number }).n;
    const run = await connect(alice, { scope: "kritt.read", resource: "https://evil.example/mcp" });
    assert.equal(run.first.status, 302);
    const back = new URL(run.first.headers.get("location")!);
    assert.equal(back.searchParams.get("error"), "invalid_target");
    assert.equal((app.store.database.prepare("SELECT COUNT(*) AS n FROM oauth_requests").get() as { n: number }).n, before);
  });

  await t.test("legacy /mcp is unchanged: no resource gives the /mcp audience and write still works there", async () => {
    const run = await connect(alice, { scope: "kritt.read kritt.write", tryWrite: true });
    assert.equal(run.tokens!.status, 200, run.tokens!.text);
    assert.equal(run.page!.text.includes('name="write"'), true);
    assert.equal(grantResource(aliceUser.id).resource, `${base}/mcp`);
    assert.equal(run.tokens!.json!.scope, "kritt.read kritt.write");
    assert.equal((await rpc("/mcp", run.tokens!.json!.access_token, "tools/list")).status, 200);
    const withResource = await connect(alice, { scope: "kritt.read", resource: `${base}/mcp` });
    assert.equal(withResource.tokens!.status, 200, withResource.tokens!.text);
  });
});
test("an unready Core account receives a clear access route without a grant", async () => {
  const email = "unready-core@example.com";
  assert.equal((await jsonPost("/api/auth/register", { email, name: "Core access fixture", password: "long-password-1" })).status, 201);
  const login = await jsonPost("/api/auth/login", { email, password: "long-password-1" });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  assert.ok(cookie);

  const client = (await jsonPost("/oauth/register", { client_name: "Claude", redirect_uris: [REDIRECT] })).json!;
  for (const profile of ["core", "legacy"] as const) {
    const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: "S256", scope: "kritt.read" });
    if (profile === "core") q.set("resource", base + "/mcp/core");
    const reply = await call("/oauth/authorize?" + q);
    assert.equal(reply.status, 302);
    const consentPath = reply.headers.get("location")!;
    const screen = await call(consentPath, { cookie });
    assert.equal(screen.status, 403);
    if (profile === "core") {
      assert.match(screen.text, /for existing Kritt customers/);
      assert.match(screen.text, /Signing in does not grant workspace access/);
      assert.ok(screen.text.includes("https://kritt.example.com/support"));
      assert.doesNotMatch(screen.text, /connector is for the owner/);
    } else {
      assert.match(screen.text, /connector is for the owner/);
    }
  }
});

test("consent page works for a real browser form post (Origin header), ", async (t) => {
  /** The Origin a browser puts on a same-origin form POST, from the page's own Referrer-Policy (Fetch spec, "append a request Origin header"). */
  const browserOrigin = (policy: string | null) => (policy === "no-referrer" ? "null" : new URL(base).origin);
  const cookie = await signedIn("browser-g2@example.com");
  const client = (await jsonPost("/oauth/register", { client_name: "Claude", redirect_uris: [REDIRECT] })).json!;
  async function park() {
    const { challenge } = pkce();
    const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "st-b", scope: "kritt.read", resource: `${base}/mcp/core` });
    const first = await call(`/oauth/authorize?${q}`);
    assert.equal(first.status, 302);
    return first.headers.get("location")!;
  }
  const post = (consentPath: string, origin: string) =>
    call(consentPath, { method: "POST", cookie, headers: { "content-type": "application/x-www-form-urlencoded", origin }, body: new URLSearchParams({ decision: "allow" }).toString() });

  await t.test("the consent page lets its own form post carry the real Origin, and approval completes", async () => {
    const consentPath = await park();
    const page = await call(consentPath, { cookie });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("referrer-policy"), "same-origin");
    const done = await post(consentPath, browserOrigin(page.headers.get("referrer-policy")));
    assert.equal(done.status, 302, done.text);
    assert.ok(new URL(done.headers.get("location")!).searchParams.get("code"));
  });
  await t.test("the write guard is unchanged: Origin null and a foreign Origin are still refused", async () => {
    const consentPath = await park();
    assert.equal((await post(consentPath, "null")).status, 403);
    assert.equal((await post(consentPath, "https://evil.example")).status, 403);
    assert.equal((await post(consentPath, new URL(base).origin)).status, 302, "the parked request survives the refused posts");
  });
  await t.test("other Kritt pages keep Referrer-Policy no-referrer", async () => {
    const expired = await call("/oauth/consent/does-not-exist", { cookie });
    assert.equal(expired.status, 400);
    assert.equal(expired.headers.get("referrer-policy"), "no-referrer");
  });
});
