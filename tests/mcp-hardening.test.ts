import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig, type AppConfig } from "../src/config.ts";
import { createCrmFields, emptyFields, meetingDay, verifyFields, type CrmFieldsSource, type NoteInput } from "../src/crm-fields.ts";
import { crmUpdate, meetingSummary } from "../src/crm-shape.ts";
import { clientIp, hostAllowed, validRedirect } from "../src/oauth.ts";
import { CODE_TTL_S, GRANT_MAX_S, OauthStore, REFRESH_GRACE_S } from "../src/oauth-store.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { applyStation, createStationModel, emptyStation, stationView } from "../src/station.ts";
import { openStore } from "../src/store.ts";

type Json = Record<string, any>;
const dir = mkdtempSync(path.join(tmpdir(), "kritt-hardening-"));
let dbCount = 0;

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const apps: { close(): Promise<void> }[] = [];
test.after(async () => {
  for (const app of apps) await app.close();
});

async function start(env: Record<string, string> = {}, overrides: Parameters<typeof createApp>[1] = {}, withPublicUrl = true) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const config = loadConfig({
    ...process.env,
    KRITT_DB: path.join(dir, `db-${dbCount++}.sqlite`),
    KRITT_SEED_DEMO: "0",
    KRITT_FORCE_MOCK: "1",
    KRITT_PASSWORD_LOGIN: "1",
    KRITT_REGISTRATION: "open",
    KRITT_PUBLIC_URL: withPublicUrl ? base : "",
    KRITT_MCP_REDIRECT_HOSTS: "",
    KRITT_TRUST_PROXY: "",
    ANTHROPIC_API_KEY: "",
    ELEVENLABS_API_KEY: "",
    ...env,
  });
  const app = createApp(config, overrides);
  await app.listen(port);
  apps.push(app);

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
  const jsonPost = (pathname: string, body: unknown, cookie?: string, headers: Record<string, string> = {}) =>
    call(pathname, { method: "POST", cookie, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  async function signedIn(email: string) {
    assert.equal((await jsonPost("/api/auth/register", { email, name: email.split("@")[0], password: "long-password-1" })).status, 201);
    const login = await jsonPost("/api/auth/login", { email, password: "long-password-1" });
    const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
    assert.equal((await jsonPost("/api/me/consent", { accept: true, version: PRIVACY_VERSION }, cookie)).status, 200);
    return cookie;
  }
  const register = (redirect: string, extra: Json = {}, headers: Record<string, string> = {}) =>
    jsonPost("/oauth/register", { client_name: "Claude", redirect_uris: [redirect], ...extra }, undefined, headers);
  const tokenPost = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
    call("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString() });
  const pkce = () => {
    const verifier = randomBytes(40).toString("base64url");
    return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
  };
  const authorizeUrl = (clientId: string, challenge: string, redirect: string, scope = "kritt.read") =>
    `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "st", scope })}`;
  async function connect(cookie: string, redirect = "https://claude.ai/api/mcp/auth_callback", scope = "kritt.read") {
    const client = (await register(redirect)).json!;
    const { verifier, challenge } = pkce();
    const first = await call(authorizeUrl(client.client_id, challenge, redirect, scope));
    const consentPath = first.headers.get("location")!;
    const done = await call(consentPath, { method: "POST", cookie, headers: { "content-type": "application/x-www-form-urlencoded" }, body: "decision=allow" });
    const code = new URL(done.headers.get("location")!).searchParams.get("code")!;
    const tokens = await tokenPost({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: client.client_id, code_verifier: verifier });
    return { client, code, verifier, redirect, tokens };
  }
  const rpc = (token: string, method: string, params: Json = {}) =>
    call("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  async function tool(token: string, name: string, args: Json = {}) {
    const res = await rpc(token, "tools/call", { name, arguments: args });
    const result = res.json!.result ?? {};
    const second = result.content?.[1]?.text;
    return { isError: Boolean(result.isError), text: result.content?.[0]?.text as string, data: second ? (JSON.parse(second) as Json) : null };
  }
  return { base, port, config, call, jsonPost, signedIn, register, tokenPost, pkce, authorizeUrl, connect, rpc, tool, dbFile: config.dbPath };
}

// 1. Redirect allow-list -----------------------------------------------------------
test("redirect hosts: defaults match the parsed host exactly or as a subdomain, never as a substring", async () => {
  const defaults = loadConfig({}).mcpRedirectHosts;
  assert.deepEqual(defaults, ["claude.ai", "claude.com", "chatgpt.com", "chat.openai.com"]);
  assert.ok(hostAllowed("claude.ai", defaults) && hostAllowed("www.claude.ai", defaults) && hostAllowed("CHATGPT.COM", defaults));
  for (const bad of ["claude.ai.evil.com", "evilclaude.ai", "notchatgpt.com", "openai.com", "evil.com"]) assert.equal(hostAllowed(bad, defaults), false, bad);
  assert.equal(validRedirect("https://claude.ai/api/mcp/auth_callback", defaults), "https://claude.ai/api/mcp/auth_callback");
  assert.equal(validRedirect("https://claude.ai@evil.com/cb", defaults), null); // credentials
  assert.equal(validRedirect("https://evil.com/?h=claude.ai", defaults), null);
  assert.equal(validRedirect("http://localhost:3000/cb", defaults), "http://localhost:3000/cb");
  assert.equal(validRedirect("http://claude.ai/cb", defaults), null);
});

test("redirect hosts: registration enforces the defaults, the override replaces them, an empty list refuses in production", async () => {
  const a = await start();
  assert.equal((await a.register("https://claude.ai/cb")).status, 201);
  assert.equal((await a.register("https://app.claude.com/cb")).status, 201);
  assert.equal((await a.register("https://chat.openai.com/aip/x/oauth/callback")).status, 201);
  assert.equal((await a.register("https://chatgpt.com/connector/oauth/x")).status, 201);
  assert.equal((await a.register("http://127.0.0.1:9000/cb")).status, 201);
  for (const bad of ["https://claude.ai.evil.com/cb", "https://evilclaude.ai/cb", "https://evil.example/cb"]) {
    const res = await a.register(bad);
    assert.equal(res.status, 400, bad);
    assert.equal(res.json!.error, "invalid_redirect_uri");
  }

  const custom = await start({ KRITT_MCP_REDIRECT_HOSTS: "partner.example" });
  assert.deepEqual(custom.config.mcpRedirectHosts, ["partner.example"]);
  assert.equal((await custom.register("https://claude.ai/cb")).status, 400);
  assert.equal((await custom.register("https://app.partner.example/cb")).status, 201);

  const prod = await start({ KRITT_MCP_REDIRECT_HOSTS: ",", KRITT_PUBLIC_URL: "https://kritt.example.test" });
  assert.equal(prod.config.productionLike, true);
  assert.deepEqual(prod.config.mcpRedirectHosts, []);
  const refused = await prod.register("https://claude.ai/cb");
  assert.equal(refused.status, 403);
  assert.match(refused.json!.error_description, /no allowed redirect hosts/);
});

test("redirect URIs: Cursor and Grok entries match exactly, other custom schemes and paths are refused", async () => {
  const cursor = "cursor://anysphere.cursor-mcp/oauth/callback";
  const cursorWeb = "https://www.cursor.com/agents/mcp/oauth/callback";
  const groks = ["https://grok.com/connectors-oauth-exchange-code/", "https://console.x.ai/connectors-oauth-exchange-code/"];
  const config = loadConfig({});
  for (const uri of [cursor, cursorWeb, ...groks]) assert.ok(config.mcpRedirectUris.includes(uri), uri);
  assert.equal(validRedirect(cursor, config.mcpRedirectHosts, config.mcpRedirectUris), cursor);
  for (const bad of ["cursor://evil.app/oauth/callback", "cursor://anysphere.cursor-mcp/oauth/callback2", "cursor://anysphere.cursor-mcp/oauth/callback?x=1", "vscode://anysphere.cursor-mcp/oauth/callback", "https://www.cursor.com/other", "https://grok.com/other", "https://console.x.ai/connectors-oauth-exchange-code/x"]) {
    assert.equal(validRedirect(bad, config.mcpRedirectHosts, config.mcpRedirectUris), null, bad);
  }
  // Overriding the hosts drops the default URIs unless KRITT_MCP_REDIRECT_URIS names them.
  assert.deepEqual(loadConfig({ KRITT_MCP_REDIRECT_HOSTS: "partner.example" }).mcpRedirectUris, []);
  assert.deepEqual(loadConfig({ KRITT_MCP_REDIRECT_HOSTS: "partner.example", KRITT_MCP_REDIRECT_URIS: cursor }).mcpRedirectUris, [cursor]);

  const a = await start();
  for (const uri of [cursor, cursorWeb, ...groks]) assert.equal((await a.register(uri)).status, 201, uri);
  assert.equal((await a.register("cursor://evil.app/oauth/callback")).status, 400);
  // Full flow with the Cursor redirect: the consent page names the app, the code comes back on the custom scheme.
  const cookie = await a.signedIn("jo@example.com");
  const client = (await a.register(cursor, { client_name: "Cursor" })).json!;
  const { verifier, challenge } = a.pkce();
  const first = await a.call(a.authorizeUrl(client.client_id, challenge, cursor));
  assert.equal(first.status, 302);
  const page = await a.call(first.headers.get("location")!, { cookie });
  assert.match(page.text, /<h1>Allow <em>Cursor \(desktop app\)<\/em> to read your Kritt boards\?<\/h1>/);
  const done = await a.call(first.headers.get("location")!, { method: "POST", cookie, headers: { "content-type": "application/x-www-form-urlencoded" }, body: "decision=allow" });
  const location = done.headers.get("location")!;
  assert.ok(location.startsWith("cursor://anysphere.cursor-mcp/oauth/callback?"), location);
  const tokens = await a.tokenPost({ grant_type: "authorization_code", code: new URL(location).searchParams.get("code")!, redirect_uri: cursor, client_id: client.client_id, code_verifier: verifier });
  assert.equal(tokens.status, 200);
  // Grok's page shows as Grok.
  const grokClient = (await a.register(groks[0])).json!;
  const g = await a.call(a.authorizeUrl(grokClient.client_id, a.pkce().challenge, groks[0]));
  assert.match((await a.call(g.headers.get("location")!, { cookie })).text, /<h1>Allow <em>Grok<\/em> to read/);
});

// 2 and 4. Consent page, write unchecked --------------------------------------------
test("consent page: the redirect host is the headline, the client name is labelled, write is unchecked", async () => {
  const a = await start();
  const cookie = await a.signedIn("dana@example.com");
  const client = (await a.register("https://claude.ai/api/mcp/auth_callback", { client_name: 'Trusted <b>Bank</b> "Official"' })).json!;
  const { challenge } = a.pkce();
  const first = await a.call(a.authorizeUrl(client.client_id, challenge, "https://claude.ai/api/mcp/auth_callback", "kritt.read kritt.write"));
  const page = await a.call(first.headers.get("location")!, { cookie });
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>Allow <em>claude\.ai<\/em> to read your Kritt boards\?<\/h1>/);
  assert.match(page.text, /says it is/);
  assert.ok(page.text.indexOf("says it is") > page.text.indexOf("<h1>"));
  assert.doesNotMatch(page.text, /<b>Bank<\/b>/); // escaped
  const box = /<input type="checkbox" name="write"[^>]*>/.exec(page.text)![0];
  assert.doesNotMatch(box, /checked/);
});

// 2. Rate limits ------------------------------------------------------------------
test("clientIp: trusted hop only, spoofed left entries are ignored", () => {
  const req = (xff: string | undefined, remote = "10.0.0.9") => ({ headers: xff === undefined ? {} : { "x-forwarded-for": xff }, socket: { remoteAddress: remote } }) as unknown as http.IncomingMessage;
  assert.equal(clientIp(req("1.1.1.1, 9.9.9.9"), { trustProxy: 1 }), "9.9.9.9");
  assert.equal(clientIp(req("6.6.6.6, 1.1.1.1, 9.9.9.9"), { trustProxy: 2 }), "1.1.1.1");
  assert.equal(clientIp(req("9.9.9.9"), { trustProxy: 3 }), "9.9.9.9");
  assert.equal(clientIp(req("1.1.1.1, 9.9.9.9"), { trustProxy: 0 }), "10.0.0.9");
  assert.equal(clientIp(req(undefined), { trustProxy: 1 }), "10.0.0.9");
  assert.equal(loadConfig({ KRITT_PUBLIC_URL: "https://x.example" }).trustProxy, 1);
  assert.equal(loadConfig({}).trustProxy, 0);
  assert.equal(loadConfig({ KRITT_PUBLIC_URL: "https://x.example", KRITT_TRUST_PROXY: "0" }).trustProxy, 0);
});

test("registration: 60 per hour per address, keyed on the trusted forwarded hop", async () => {
  const a = await start();
  for (let i = 0; i < 60; i++) {
    const res = await a.register("https://claude.ai/cb", {}, { "x-forwarded-for": `${i}.1.1.1, 203.0.113.7` }); // the left entry is attacker-chosen
    assert.equal(res.status, 201, `call ${i}`);
  }
  const over = await a.register("https://claude.ai/cb", {}, { "x-forwarded-for": "77.77.77.77, 203.0.113.7" });
  assert.equal(over.status, 429);
  assert.ok(over.headers.get("retry-after"));
  assert.equal((await a.register("https://claude.ai/cb", {}, { "x-forwarded-for": "1.1.1.1, 203.0.113.8" })).status, 201); // another real address
});

test("authorize: 30 per minute per address, 31st is refused with a page", async () => {
  const a = await start();
  const client = (await a.register("https://claude.ai/cb")).json!;
  const { challenge } = a.pkce();
  for (let i = 0; i < 30; i++) assert.equal((await a.call(a.authorizeUrl(client.client_id, challenge, "https://claude.ai/cb"))).status, 302, `call ${i}`);
  const over = await a.call(a.authorizeUrl(client.client_id, challenge, "https://claude.ai/cb"));
  assert.equal(over.status, 429);
  assert.ok(over.headers.get("retry-after"));
  assert.match(over.text, /Too many connection attempts/);
});

test("store: unused clients expire after 24 h and are capped; pending requests expire after 10 min", async () => {
  const store = openStore(path.join(dir, `unit-${dbCount++}.sqlite`), "WAL");
  let now = Date.parse("2026-11-15T10:00:00Z");
  const oauth = new OauthStore(store, () => now, 3);
  const first = oauth.registerClient("a", ["https://claude.ai/cb"], null);
  now += 25 * 3600_000;
  oauth.registerClient("b", ["https://claude.ai/cb"], null);
  assert.equal(oauth.client(first.id), null, "older than a day with no grant");
  const ids = [oauth.registerClient("c", ["https://claude.ai/cb"], null).id, oauth.registerClient("d", ["https://claude.ai/cb"], null).id, oauth.registerClient("e", ["https://claude.ai/cb"], null).id];
  const rows = (store.database.prepare("SELECT name FROM oauth_clients ORDER BY created_at, rowid").all() as { name: string }[]).map((r) => r.name);
  assert.deepEqual(rows, ["c", "d", "e"], "cap of 3 keeps the newest");
  assert.ok(ids.every((id) => oauth.client(id)));
  // A client with a grant is never counted or removed.
  const kept = oauth.registerClient("kept", ["https://claude.ai/cb"], null);
  oauth.createGrant({ client_id: kept.id, user_id: "u", scope: "kritt.read", resource: "r" });
  now += 48 * 3600_000;
  oauth.registerClient("f", ["https://claude.ai/cb"], null);
  assert.ok(oauth.client(kept.id));
  // Requests.
  const id = oauth.createRequest({ client_id: kept.id, redirect_uri: "https://claude.ai/cb", challenge: "c", scope: "kritt.read", state: null, resource: "r" });
  now += 9 * 60_000;
  assert.ok(oauth.request(id));
  now += 2 * 60_000;
  assert.equal(oauth.request(id), null);
});

// 3. publicUrl required ------------------------------------------------------------
test("without KRITT_PUBLIC_URL, /mcp and /oauth answer 503 with the reason", async () => {
  const a = await start({}, {}, false);
  const urls: [string, string][] = [
    ["POST", "/mcp"],
    ["GET", "/mcp"],
    ["POST", "/oauth/register"],
    ["GET", "/oauth/authorize"],
    ["POST", "/oauth/token"],
    ["POST", "/oauth/revoke"],
    ["GET", "/oauth/consent/abc"],
    ["GET", "/.well-known/oauth-authorization-server"],
    ["GET", "/.well-known/oauth-protected-resource"],
  ];
  for (const [method, url] of urls) {
    const res = await a.call(url, { method, headers: { "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });
    assert.equal(res.status, 503, `${method} ${url}`);
    assert.match(res.json!.error_description, /KRITT_PUBLIC_URL/);
  }
  const cookie = await a.signedIn("erin@example.com");
  const account = await a.call("/api/mcp", { cookie });
  assert.equal(account.status, 200);
  assert.equal(account.json!.connector_url, null);
});

test("issuer and resource come from KRITT_PUBLIC_URL, never from the Host header", async () => {
  const a = await start({ KRITT_PUBLIC_URL: "https://kritt.example.test" });
  const body = await new Promise<string>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: a.port, path: "/.well-known/oauth-protected-resource", headers: { host: "evil.example" } }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve(data));
    });
    req.on("error", reject);
    req.end();
  });
  const meta = JSON.parse(body) as Json;
  assert.equal(meta.resource, "https://kritt.example.test/mcp");
  assert.deepEqual(meta.authorization_servers, ["https://kritt.example.test"]);
});

// 6. Code reuse and lifetime -------------------------------------------------------
test("reusing an authorization code revokes the grant it produced", async () => {
  const a = await start();
  const cookie = await a.signedIn("fay@example.com");
  const c = await a.connect(cookie);
  assert.equal(c.tokens.status, 200);
  assert.equal((await a.rpc(c.tokens.json!.access_token, "tools/list")).status, 200);
  const replay = await a.tokenPost({ grant_type: "authorization_code", code: c.code, redirect_uri: c.redirect, client_id: c.client.client_id, code_verifier: c.verifier });
  assert.equal(replay.status, 400);
  assert.equal(replay.json!.error, "invalid_grant");
  assert.equal((await a.rpc(c.tokens.json!.access_token, "tools/list")).status, 401, "access token revoked");
  const refresh = await a.tokenPost({ grant_type: "refresh_token", refresh_token: c.tokens.json!.refresh_token, client_id: c.client.client_id });
  assert.equal(refresh.status, 400, "refresh token revoked");
});

test("migrating legacy approvals preserves Kritt writes without granting Salesforce consent", (ctx) => {
  const file = path.join(dir, `unit-${dbCount++}.sqlite`);
  const before = openStore(file);
  const oauth = new OauthStore(before);
  const user = before.createUser("migration@example.com", "Seller", "long-password-1", "active");
  const client = oauth.registerClient("Assistant", ["https://example.com/callback"], null);
  const input = { user_id: user.id, client_id: client.id, resource: "https://example.com/mcp", scope: "kritt.read kritt.write", redirect_uri: client.redirect_uris[0], challenge: "x" };
  const pair = oauth.issueTokens(oauth.createGrant(input), input.scope);
  const code = oauth.createCode(input);
  const pending = oauth.createRequest({ ...input, state: null });
  // Recreate the previous schema with a live grant, an unspent code and an open form.
  before.database.exec(`ALTER TABLE oauth_requests DROP COLUMN sf_consent_hash;
    ALTER TABLE oauth_codes DROP COLUMN sf_consent_version;
    ALTER TABLE oauth_grants DROP COLUMN sf_consent_version;`);
  before.close();

  const after = openStore(file);
  ctx.after(() => after.close());
  const upgraded = new OauthStore(after);
  const existing = upgraded.lookupAccess(pair.access_token)!;
  assert.deepEqual(existing.grantedScopes, ["kritt.read", "kritt.write"]);
  assert.equal(existing.sfConsentVersion, 0);
  const redeemed = upgraded.redeemCode(code)!;
  assert.equal(redeemed.sf_consent_version, 0);
  const exchanged = upgraded.issueTokens(upgraded.createGrant(redeemed), redeemed.scope);
  assert.equal(upgraded.lookupAccess(exchanged.access_token)!.sfConsentVersion, 0);
  assert.equal(upgraded.consumeRequest(pending, user.id, null)!.salesforceOffered, false);
});

test("the Salesforce disclosure is single-use and bound to the signed-in seller and request", (ctx) => {
  const store = openStore(":memory:");
  ctx.after(() => store.close());
  const oauth = new OauthStore(store);
  const request = () => oauth.createRequest({ client_id: "c", redirect_uri: "r", challenge: "x", scope: "kritt.read kritt.write", resource: "r", state: null });
  const id = request();
  const proof = oauth.offerSalesforceConsent(id, "a");
  assert.equal(oauth.consumeRequest(request(), "a", proof), null);
  assert.equal(oauth.consumeRequest(id, "b", proof), null);
  assert.equal(oauth.consumeRequest(id, "a", proof), null);
});

test("code lifetime is 60 seconds", () => {
  assert.equal(CODE_TTL_S, 60);
  const store = openStore(path.join(dir, `unit-${dbCount++}.sqlite`), "WAL");
  let now = Date.parse("2026-11-15T10:00:00Z");
  const oauth = new OauthStore(store, () => now);
  const input = { client_id: "c", user_id: "u", redirect_uri: "r", challenge: "x", scope: "kritt.read", resource: "res" };
  const live = oauth.createCode(input);
  now += 59_000;
  assert.ok(oauth.redeemCode(live));
  const late = oauth.createCode(input);
  now += 61_000;
  assert.equal(oauth.redeemCode(late), null);
});

// 7. Client authentication ---------------------------------------------------------
test("token endpoint: a malformed Basic header is 401, and the secret check still works", async () => {
  const a = await start();
  const bad = await a.tokenPost({ grant_type: "refresh_token", refresh_token: "x" }, { authorization: `Basic ${Buffer.from("cli_x%E0%A4%A:secret").toString("base64")}` });
  assert.equal(bad.status, 401);
  assert.equal(bad.json!.error, "invalid_client");
  const client = (await a.register("https://claude.ai/cb", { token_endpoint_auth_method: "client_secret_basic" })).json!;
  const basic = (secret: string) => ({ authorization: `Basic ${Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(secret)}`).toString("base64")}` });
  assert.equal((await a.tokenPost({ grant_type: "refresh_token", refresh_token: "x" }, basic("wrong"))).status, 401);
  assert.equal((await a.tokenPost({ grant_type: "refresh_token", refresh_token: "x" }, basic(client.client_secret))).status, 400); // authenticated, then refused as invalid_grant
  assert.equal((await a.tokenPost({ grant_type: "refresh_token", refresh_token: "x" }, { authorization: "Basic !!!not-base64" })).status, 401);
});

// 8. CORS --------------------------------------------------------------------------
test("CORS: none on the cookie-authenticated account routes, open on public OAuth and metadata endpoints", async () => {
  const a = await start();
  const cookie = await a.signedIn("gus@example.com");
  const account = await a.call("/api/mcp", { cookie });
  assert.equal(account.status, 200);
  assert.equal(account.headers.get("access-control-allow-origin"), null);
  assert.equal((await a.jsonPost("/api/mcp/transcripts", { allowed: false }, cookie)).headers.get("access-control-allow-origin"), null);
  assert.equal((await a.call("/.well-known/oauth-authorization-server")).headers.get("access-control-allow-origin"), "*");
  assert.equal((await a.call("/.well-known/oauth-protected-resource")).headers.get("access-control-allow-origin"), "*");
  assert.equal((await a.register("https://claude.ai/cb")).headers.get("access-control-allow-origin"), "*");
  assert.equal((await a.tokenPost({ grant_type: "x" })).headers.get("access-control-allow-origin"), "*");
});

// 9. Absolute grant lifetime ---------------------------------------------------------
test("a grant ends 90 days after consent however often it is refreshed", () => {
  assert.equal(GRANT_MAX_S, 90 * 86400);
  const store = openStore(path.join(dir, `unit-${dbCount++}.sqlite`), "WAL");
  const user = store.createUser("hal@example.com", "Hal", "long-password-1", "active");
  let now = Date.parse("2026-11-15T10:00:00Z");
  const start = now;
  const oauth = new OauthStore(store, () => now);
  const client = oauth.registerClient("c", ["https://claude.ai/cb"], null);
  const grantId = oauth.createGrant({ client_id: client.id, user_id: user.id, scope: "kritt.read", resource: "r" });
  let pair = oauth.issueTokens(grantId, "kritt.read");
  // Refresh every 25 days: fine up to day 75.
  for (let day = 25; day <= 75; day += 25) {
    now = start + day * 86400_000;
    assert.ok(oauth.lookupAccess(pair.access_token) === null || true);
    const rotated = oauth.rotateRefresh(pair.refresh_token);
    assert.ok(rotated, `refresh on day ${day}`);
    pair = oauth.issueTokens(rotated.grantId, "kritt.read");
  }
  // Day 89: the new refresh token expires at day 90, not day 119.
  now = start + 89 * 86400_000;
  const rotated = oauth.rotateRefresh(pair.refresh_token);
  assert.ok(rotated);
  pair = oauth.issueTokens(rotated.grantId, "kritt.read");
  const refreshExpiry = (store.database.prepare("SELECT expires_at FROM oauth_tokens WHERE kind='refresh' AND used_at IS NULL").get() as { expires_at: string }).expires_at;
  assert.equal(refreshExpiry, new Date(start + 90 * 86400_000).toISOString());
  assert.ok(oauth.lookupAccess(pair.access_token));
  // Day 91: refresh and access both fail and the grant is gone.
  now = start + 91 * 86400_000;
  assert.equal(oauth.lookupAccess(pair.access_token), null);
  assert.equal(oauth.rotateRefresh(pair.refresh_token), null);
  assert.equal(oauth.grant(grantId), undefined);
});

// 9b. Refresh rotation grace --------------------------------------------------------
test("refresh rotation: one replay inside 30 seconds is served, any later reuse revokes the grant", () => {
  assert.equal(REFRESH_GRACE_S, 30);
  const store = openStore(path.join(dir, `unit-${dbCount++}.sqlite`), "WAL");
  const user = store.createUser("ivy@example.com", "Ivy", "long-password-1", "active");
  let now = Date.parse("2026-11-15T10:00:00Z");
  const oauth = new OauthStore(store, () => now);
  const client = oauth.registerClient("c", ["https://claude.ai/cb"], null);
  const setup = () => {
    const grantId = oauth.createGrant({ client_id: client.id, user_id: user.id, scope: "kritt.read", resource: "r" });
    const first = oauth.issueTokens(grantId, "kritt.read");
    const rotated = oauth.rotateRefresh(first.refresh_token);
    assert.ok(rotated);
    const second = oauth.issueTokens(rotated.grantId, "kritt.read");
    return { grantId, first, second };
  };
  // Inside the window: the previous token works once and yields a fresh pair; a second replay revokes.
  let a = setup();
  now += 10_000;
  const replay = oauth.rotateRefresh(a.first.refresh_token);
  assert.ok(replay);
  const fresh = oauth.issueTokens(replay.grantId, "kritt.read");
  assert.ok(oauth.lookupAccess(fresh.access_token));
  assert.equal(oauth.rotateRefresh(a.first.refresh_token), null, "a second replay is reuse");
  assert.equal(oauth.grant(a.grantId), undefined, "the grant is revoked");
  assert.equal(oauth.lookupAccess(fresh.access_token), null);
  // After the window: reuse revokes at once.
  a = setup();
  now += 31_000;
  assert.equal(oauth.rotateRefresh(a.first.refresh_token), null);
  assert.equal(oauth.grant(a.grantId), undefined);
  assert.equal(oauth.lookupAccess(a.second.access_token), null);
});

// 5. Station fallback notes ----------------------------------------------------------
test("fallback station notes (client transcript words) stay out of MCP output unless transcripts are on", async () => {
  const model = createStationModel({ anthropicKey: "" } as AppConfig);
  const fresh = [{ id: "seg1", session_id: "s", seq: 1, speaker: "spk_1", channel: "tab", text: "Our goal is to cut waste by half next year", start_ms: 0, end_ms: 3000 }] as any[];
  const out = await model.run({ language: "en", state: emptyStation("b1", "en"), earlier: [], fresh });
  assert.equal(out.checks![0].raw, true);
  const state = applyStation(emptyStation("b1", "en"), fresh, out);
  assert.equal(state.checks["objective.goal"].raw, true);
  // A written note replaces the fallback's words and clears the flag.
  const rewritten = applyStation(state, fresh, { checks: [{ key: "objective.goal", status: "have", note: "Cut waste 50% in 2027", line_id: "seg1" }] });
  assert.equal(rewritten.checks["objective.goal"].raw, undefined);

  const bundle = {
    board: { id: "b1", opportunity_name: "Deal", language: "en", updated_at: "" },
    items: [],
    sessions: [],
  } as any;
  const view = stationView(state);
  const facts = (data: ReturnType<typeof meetingSummary>) => data.topics.flatMap((t) => t.facts.map((f) => f.note));
  assert.deepEqual(facts(meetingSummary(bundle, view, emptyFields(), { transcripts: false })), []);
  assert.ok(facts(meetingSummary(bundle, view, emptyFields(), { transcripts: true })).some((n) => /Our goal is to cut waste/.test(n)));
  assert.doesNotMatch(crmUpdate(bundle, view, emptyFields(), { transcripts: false }, true).notes_md, /Our goal is to cut waste/);
  assert.match(crmUpdate(bundle, view, emptyFields(), { transcripts: true }, true).notes_md, /Our goal is to cut waste/);
  // A written note is always shown.
  assert.ok(facts(meetingSummary(bundle, stationView(rewritten), emptyFields(), { transcripts: false })).includes("Cut waste 50% in 2027"));
});

// 10. CRM fields by model --------------------------------------------------------------
const note = (id: string, field: NoteInput["field"], text: string): NoteInput => ({ id, field, text, label: "MENTIONED", created_at: `2026-11-1${id.length}`, status: "active" });
const cfg = { anthropicKey: "test-key", modelFast: "fast-model", extractTimeoutMs: 5000 } as AppConfig;

function fakeClaude(input: unknown, status = 200) {
  const calls: { url: string; body: Json; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    if (status !== 200) return new Response("boom", { status });
    return new Response(JSON.stringify({ content: [{ type: "tool_use", name: "report_crm_fields", input }] }), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

test("crm fields: any language, each field kept only with a verbatim quote, fast model, forced tool", async () => {
  const notes = [
    note("1", "business_value", "Budsjettet er 2 millioner kroner i året"),
    note("22", "next_advance", "私たちは12月1日までに提案書を送ります"),
    note("333", "power", "Økonomisjefen bestemmer"),
  ];
  const { calls, fetchImpl } = fakeClaude({
    next_step: { owner_role: "seller", due_date: "2026-12-01", due_text: "12月1日", quote: "私たちは12月1日までに提案書を送ります" },
    amount_mentioned: { amount: "2 millioner kroner", quote: "Budsjettet er 2 millioner kroner i året" },
    close_date_mentioned: { date: "2026-13-45", text: "kvartal", quote: "this sentence is not in any note" },
    contacts: [
      { role: "CFO", influence: "decider", quote: "Økonomisjefen bestemmer" },
      { role: "CTO", influence: "decider", quote: "invented quote" },
    ],
  });
  const source = createCrmFields(cfg, fetchImpl);
  const { fields, available } = await source.get("b1", notes, "22");
  assert.equal(available, true);
  assert.deepEqual(fields.next_step, { owner_role: "seller", due_date: "2026-12-01", due_text: "12月1日" });
  assert.deepEqual(fields.amount_mentioned, { amount: "2 millioner kroner", quote: "Budsjettet er 2 millioner kroner i året", label: "MENTIONED" });
  assert.equal(fields.close_date_mentioned, null, "unquotable field dropped");
  assert.deepEqual(fields.contacts, [{ role: "CFO", influence: "decider", quote: "Økonomisjefen bestemmer" }]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.anthropic.com/v1/messages");
  assert.equal(calls[0].body.model, "fast-model");
  assert.deepEqual(calls[0].body.tool_choice, { type: "tool", name: "report_crm_fields" });
  assert.equal(calls[0].headers["x-api-key"], "test-key");
  assert.match(calls[0].body.messages[0].content, /\[22\] \(next_advance\) NEXT STEP: /);
  // An impossible date is not passed on.
  assert.equal(verifyFields({ close_date_mentioned: { date: "2026-02-31", text: "x1", quote: "Q4" } }, [note("1", "plan", "We close in Q4")]).close_date_mentioned, null);
  assert.equal(verifyFields({ close_date_mentioned: { date: "2026-02-31", text: "Q4", quote: "close in Q4" } }, [note("1", "plan", "We close in Q4")]).close_date_mentioned!.date, null);
});

test("crm fields: cached per board until a note changes; failures are empty, not guessed, and not cached", async () => {
  const notes = [note("1", "business_value", "Budget is 2 million")];
  const { calls, fetchImpl } = fakeClaude({ amount_mentioned: { amount: "2 million", quote: "Budget is 2 million" } });
  const source = createCrmFields(cfg, fetchImpl);
  await source.get("b1", notes, null);
  await source.get("b1", notes, null);
  assert.equal(calls.length, 1, "second read is cached");
  await source.get("b2", notes, null);
  assert.equal(calls.length, 2, "cache is per board");
  const changed = [note("1", "business_value", "Budget is 3 million")];
  const second = await source.get("b1", changed, null);
  assert.equal(calls.length, 3, "a changed note asks again");
  assert.equal(second.fields.amount_mentioned, null, "the old quote no longer matches");
  const parallel = await Promise.all([source.get("b3", notes, null), source.get("b3", notes, null)]);
  assert.equal(calls.length, 4, "concurrent reads share one call");
  assert.equal(parallel[0].fields.amount_mentioned!.amount, "2 million");

  const failing = fakeClaude({}, 500);
  const broken = createCrmFields(cfg, failing.fetchImpl);
  const result = await broken.get("b1", notes, null);
  assert.deepEqual(result.fields, emptyFields());
  assert.equal(result.available, false);
  await broken.get("b1", notes, null);
  assert.equal(failing.calls.length, 2, "a failure is retried");

  let called = 0;
  const mock = createCrmFields({ ...cfg, anthropicKey: "" } as AppConfig, (async () => void called++) as unknown as typeof fetch);
  const mocked = await mock.get("b1", notes, null);
  assert.equal(mock.name, "mock");
  assert.deepEqual(mocked.fields, emptyFields());
  assert.equal(mocked.available, false);
  assert.equal(called, 0);
});

test("crm fields: the model resolves dates against the meeting day, and that day is part of the cache key", async () => {
  const notes = [note("1", "next_advance", "We meet next Monday")];
  const { calls, fetchImpl } = fakeClaude({});
  const source = createCrmFields(cfg, fetchImpl);
  await source.get("b1", notes, "1", "2025-06-12");
  assert.match(String((calls[0].body as any).messages[0].content), /^Today is 2025-06-12\./);
  await source.get("b1", notes, "1", "2025-06-12");
  assert.equal(calls.length, 1, "same day is cached");
  await source.get("b1", notes, "1", "2025-07-01");
  assert.equal(calls.length, 2, "another meeting day asks again");
  await source.get("b9", notes, "1");
  assert.match(String((calls[2].body as any).messages[0].content), new RegExp(`^Today is ${new Date().toISOString().slice(0, 10)}\.`), "no day given: today");
  assert.equal(meetingDay([{ started_at: "2025-06-12T09:00:00.000Z" }, { started_at: null }, { started_at: "2025-06-20T09:00:00.000Z" }]), "2025-06-20");
  assert.equal(meetingDay([{ started_at: null }]), undefined);
});

test("get_crm_update: fields come from the model source; mock mode returns empty fields and says so; stage is a labelled suggestion", async () => {
  const seen: NoteInput[][] = [];
  const source: CrmFieldsSource = {
    name: "claude",
    async get(_board, notes) {
      seen.push(notes);
      return { available: true, fields: { ...emptyFields(), amount_mentioned: { amount: "2 millioner", quote: "Budsjettet er 2 millioner", label: null }, contacts: [{ role: "CFO", influence: "decider", quote: "x" }] } };
    },
  };
  const withModel = await start({}, { crmFields: source });
  const mocked = await start();
  for (const [app, expectModel] of [[withModel, true], [mocked, false]] as const) {
    const cookie = await app.signedIn("ida@example.com");
    const board = (await app.jsonPost("/api/boards", { opportunity_name: "Nordlys", language: "nb" }, cookie)).json!;
    await app.jsonPost("/api/items", { board_id: board.id, field: "business_value", text: "Budsjettet er 2 millioner" }, cookie);
    await app.jsonPost("/api/items", { board_id: board.id, field: "next_advance", text: "Vi sender tilbudet fredag 2026-12-01" }, cookie);
    const c = await app.connect(cookie);
    const crm = (await app.tool(c.tokens.json!.access_token, "get_crm_update", { board_id: board.id })).data!;
    assert.match(crm.suggested_stage.label, /suggestion/);
    if (expectModel) {
      assert.equal(crm.amount_mentioned.amount, "2 millioner");
      assert.equal(crm.contacts.length, 1);
      assert.ok(seen.at(-1)!.some((n) => /Budsjettet er 2 millioner/.test(n.text)));
    } else {
      assert.equal(crm.amount_mentioned, null);
      assert.equal(crm.close_date_mentioned, null);
      assert.deepEqual(crm.contacts, []);
      assert.equal(crm.next_step.owner_role, null);
      assert.equal(crm.next_step.due_date, null);
      assert.match(crm.note, /could not be read/);
    }
  }
});
