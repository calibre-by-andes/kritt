// /mcp/core: the pinned read-only profile. Synthetic users and boards only. No network.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import net from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import * as speechSdk from "microsoft-cognitiveservices-speech-sdk";
import { loadConfig } from "../src/config.ts";
import { createCrmFields } from "../src/crm-fields.ts";
import { CORE_READONLY_TOOLS } from "../src/mcp-profile.ts";
import { scopeOf } from "../src/space-policy.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";

const dbPath = path.join(mkdtempSync(path.join(tmpdir(), "kritt-mcp-core-")), "kritt.sqlite");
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
// The shared CRM extractor is configured, so a core tool that called it would send notes to Anthropic.
// The app itself stays in mock mode. Core must not reach this source.
const app = createApp(config, {
  crmFields: createCrmFields({ ...config, anthropicKey: "test-anthropic-key-core-must-not-send" }),
});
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

async function signedIn(email: string) {
  const reg = await jsonPost("/api/auth/register", { email, name: email.split("@")[0], password: "long-password-1" });
  assert.equal(reg.status, 201, reg.text);
  const login = await jsonPost("/api/auth/login", { email, password: "long-password-1" });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  assert.equal((await jsonPost("/api/me/consent", { accept: true, version: PRIVACY_VERSION }, cookie)).status, 200);
  return cookie;
}

function pkce() {
  const verifier = randomBytes(40).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function connect(cookie: string, scope = "kritt.read") {
  const client = (await jsonPost("/oauth/register", { client_name: "Claude", redirect_uris: [REDIRECT] })).json!;
  const { verifier, challenge } = pkce();
  const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "st-1", scope });
  const first = await call(`/oauth/authorize?${q}`);
  assert.equal(first.status, 302, first.text);
  const consentPath = first.headers.get("location")!;
  const form = new URLSearchParams({ decision: "allow" });
  if (scope.includes("kritt.write")) form.set("write", "1");
  const done = await call(consentPath, { method: "POST", cookie, headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
  assert.equal(done.status, 302, done.text);
  const code = new URL(done.headers.get("location")!).searchParams.get("code")!;
  const tokens = await call("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier }).toString() });
  assert.equal(tokens.status, 200, tokens.text);
  return tokens.json!.access_token as string;
}

let rpcId = 1;
async function rpc(pathname: string, token: string | null, method: string, params: Json = {}, cookie?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (token) headers.authorization = `Bearer ${token}`;
  return call(pathname, { method: "POST", cookie, headers, body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }) });
}

function rowCounts(): Record<string, number> {
  const db = app.store.database;
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((row) => row.name);
  const out: Record<string, number> = {};
  for (const name of names) {
    if (!/^[A-Za-z0-9_]+$/.test(name)) continue;
    out[name] = Number((db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n);
  }
  return out;
}

/** Every tool name /mcp can register that core must not serve, including the two that call the shared extractor. */
const EXCLUDED = [
  "get_meeting_summary",
  "get_crm_update",
  "add_note",
  "check_opportunity",
  "lookup_person",
  "case_page",
  "customer_signals",
  "request_deal_research",
  "rerun_ingestion",
  "add_case_note",
  "propose_workstream",
  "report_activity",
] as const;

const alice = await signedIn("alice-core@example.com");
const bob = await signedIn("bob-core@example.com");
const viewerCookie = await signedIn("viewer-core@example.com");
const aliceBoard = (await jsonPost("/api/boards", { opportunity_name: "Atelier Nord Core", language: "en" }, alice)).json!.id as string;
const bobBoard = (await jsonPost("/api/boards", { opportunity_name: "Summit Fjord Deal", language: "en" }, bob)).json!.id as string;
assert.equal((await jsonPost("/api/items", { board_id: aliceBoard, field: "plan", text: "Alice plan line" }, alice)).status, 201);
assert.equal((await jsonPost("/api/items", { board_id: bobBoard, field: "plan", text: "Bob secret plan" }, bob)).status, 201);
const summit = app.store.spaces.list().find((space) => space.workspace === "summit" && space.is_default);
assert.ok(summit, "default summit space");
app.store.database.prepare("UPDATE boards SET crm_workspace = 'summit', space_id = ? WHERE id = ?").run(summit!.id, bobBoard);

const readToken = await connect(alice, "kritt.read");
const writeToken = await connect(alice, "kritt.read kritt.write");
const bobToken = await connect(bob, "kritt.read");
const viewerToken = await connect(viewerCookie, "kritt.read");
const aliceUser = app.store.userByEmail("alice-core@example.com")!;
const viewerUser = app.store.userByEmail("viewer-core@example.com")!;
const room = app.store.spaces.create({ workspace: "harbor", name: "North room", brand: "harbor", created_by: aliceUser.id });
app.store.spaces.addMember(room.id, viewerUser.id, "viewer", aliceUser.id);
assert.equal(app.store.spaces.roleOf(viewerUser.id, room.id), "viewer");
assert.equal(app.store.spaces.scoped(viewerUser.id), true);

test("mcp core profile", async (t) => {
await t.test("core routes are classified mcp, and the allowlist is the pinned four read tools", () => {
  for (const method of ["POST", "GET", "DELETE"]) assert.equal(scopeOf(method, "/mcp/core"), "mcp", method);
  assert.equal(scopeOf("GET", "/.well-known/oauth-protected-resource/mcp/core"), "open");
  assert.deepEqual([...CORE_READONLY_TOOLS], ["whoami", "list_boards", "get_board", "get_transcript"]);
});

await t.test("core tools/list equals the allowlist exactly and every tool is readOnlyHint", async () => {
  const listed = await rpc("/mcp/core", readToken, "tools/list");
  assert.equal(listed.status, 200, listed.text);
  const tools = listed.json!.result.tools as Json[];
  assert.deepEqual(tools.map((tool) => tool.name), [...CORE_READONLY_TOOLS]);
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    assert.equal(tool.annotations.destructiveHint, false, tool.name);
    assert.equal(tool.annotations.openWorldHint, false, tool.name);
  }
  const full = await rpc("/mcp", readToken, "tools/list");
  const fullTools = full.json!.result.tools as Json[];
  for (const tool of tools) {
    const same = fullTools.find((row) => row.name === tool.name);
    assert.ok(same, tool.name);
    if (tool.name === "whoami") {
      assert.ok(String(same.description).includes("Call it at the start of every run"), "legacy whoami keeps the start-of-run instruction");
      assert.ok(String(same.description).includes("/api/skill"), "legacy whoami keeps the skill url");
      assert.equal(tool.description, "Who is calling: the user, or the bot with its owner. For a bot: the workspaces it may use, its locked lane (or 'unlocked'), a summary of the floor mandate and its lane, the Kritt skill version and today's rota items (planned against done).");
      assert.equal(String(tool.description).includes("Call it at the start"), false);
      assert.equal(String(tool.description).includes("/api/skill"), false);
      assert.equal(String(tool.description).includes("every run"), false);
    } else {
      assert.equal(tool.description, same.description, tool.name);
    }
    assert.deepEqual(tool.annotations, same.annotations, tool.name);
  }
  const withWrite = await rpc("/mcp/core", writeToken, "tools/list");
  assert.deepEqual((withWrite.json!.result.tools as Json[]).map((tool) => tool.name), [...CORE_READONLY_TOOLS]);
});

await t.test("core manifest has annotations.title, factual whoami text, and the legacy /mcp tool list is unchanged", async () => {
  const listed = await rpc("/mcp/core", readToken, "tools/list");
  const tools = listed.json!.result.tools as Json[];
  assert.deepEqual(tools.map((tool) => tool.name), [...CORE_READONLY_TOOLS]);
  const expectedTitles: Record<string, string> = {
    whoami: "Who am I",
    list_boards: "List boards",
    get_board: "Board cards",
    get_transcript: "Transcript",
  };
  for (const tool of tools) {
    assert.equal(tool.title, expectedTitles[tool.name], tool.name);
    assert.equal(tool.annotations.title, expectedTitles[tool.name], tool.name);
    assert.equal(tool.annotations.readOnlyHint, true, tool.name);
  }
  const whoami = tools.find((tool) => tool.name === "whoami")!;
  assert.equal(String(whoami.description).includes("Call it at the start"), false);
  assert.equal(String(whoami.description).includes("every run"), false);
  assert.equal(String(whoami.description).includes("/api/skill"), false);
  assert.equal(String(whoami.description).includes("fetch "), false);
  const full = await rpc("/mcp", readToken, "tools/list");
  const fullTools = full.json!.result.tools as Json[];
  assert.deepEqual(fullTools.map((tool) => tool.name).sort(), ["add_note", "get_board", "get_crm_update", "get_meeting_summary", "get_transcript", "list_boards", "whoami"]);
  const legacyWhoami = fullTools.find((tool) => tool.name === "whoami")!;
  assert.equal(
    legacyWhoami.description,
    "Who is calling: the user, or the bot with its owner. For a bot: the workspaces it may use, its locked lane (or 'unlocked'), a summary of the floor mandate and its lane, the Kritt skill version and today's rota items (planned against done). Call it at the start of every run, and fetch /api/skill when skill.version differs from your copy.",
  );
});

await t.test("each excluded tool called directly on /mcp/core is an MCP error and writes nothing", async () => {
  const args: Record<string, Json> = {
    get_meeting_summary: { board_id: aliceBoard },
    get_crm_update: { board_id: aliceBoard },
    add_note: { board_id: aliceBoard, card: "internal_notes", text: "CORE-MUST-NOT-WRITE" },
    check_opportunity: { description: "A tender for a city hall", workspace: "harbor" },
    lookup_person: { query: "Ada", workspace: "harbor", format: "page" },
    case_page: { deal_id: "11111111-1111-4111-8111-111111111111", workspace: "harbor" },
    customer_signals: { deal_id: "11111111-1111-4111-8111-111111111111", workspace: "summit" },
    request_deal_research: { deal_id: "11111111-1111-4111-8111-111111111111", workspace: "harbor", reason: "CORE-MUST-NOT-WRITE" },
    rerun_ingestion: { deal_id: "11111111-1111-4111-8111-111111111111", workspace: "harbor" },
    add_case_note: { deal_id: "11111111-1111-4111-8111-111111111111", text: "CORE-MUST-NOT-WRITE", workspace: "harbor" },
    propose_workstream: { deal_id: "11111111-1111-4111-8111-111111111111", title: "CORE-MUST-NOT-WRITE", workspace: "harbor" },
    report_activity: { type: "email_sent", note: "CORE-MUST-NOT-WRITE", workspace: "harbor" },
  };
  const before = rowCounts();
  for (const name of EXCLUDED) {
    const res = await rpc("/mcp/core", writeToken, "tools/call", { name, arguments: args[name] });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json!.error.code, -32602, name);
    assert.match(res.json!.error.message, new RegExp(name), name);
    assert.equal(res.json!.result, undefined, name);
    assert.equal(res.text.includes("CORE-MUST-NOT-WRITE"), false, name);
    assert.equal(res.text.includes("Bob secret plan"), false, name);
  }
  assert.deepEqual(rowCounts(), before, "a rejected tools/call wrote a row");
  const leaked = app.store.database.prepare("SELECT text FROM items WHERE text = 'CORE-MUST-NOT-WRITE'").get();
  assert.equal(leaked, undefined);
});

await t.test("core reads fail for a board in another workspace and for a viewer", async () => {
  const list = await rpc("/mcp/core", readToken, "tools/list");
  assert.equal(list.status, 200);
  const boards = await rpc("/mcp/core", readToken, "tools/call", { name: "list_boards", arguments: {} });
  assert.equal(boards.status, 200, boards.text);
  assert.equal(Boolean(boards.json!.result.isError), false);
  const rows = JSON.parse(boards.json!.result.content[1].text).boards as { id: string; alias: string }[];
  assert.deepEqual(rows.map((row) => row.id), [aliceBoard]);
  assert.equal(JSON.stringify(rows).includes("Summit Fjord Deal"), false);
  for (const name of ["get_board", "get_transcript"]) {
    const denied = await rpc("/mcp/core", readToken, "tools/call", { name, arguments: { board_id: bobBoard } });
    assert.equal(denied.status, 200, denied.text);
    assert.equal(denied.json!.result.isError, true, name);
    assert.equal(denied.json!.result.content[0].text, "Board not found.", name);
    assert.equal(denied.text.includes("Summit Fjord Deal"), false, name);
    assert.equal(denied.text.includes("Bob secret plan"), false, name);
  }
  const viewer = await rpc("/mcp/core", viewerToken, "tools/call", { name: "get_board", arguments: { board_id: aliceBoard } });
  assert.equal(viewer.status, 403, viewer.text);
  assert.equal(viewer.json!.error, "access_denied");
  assert.match(viewer.json!.error_description, /owner/);
  assert.equal(viewer.text.includes("Atelier Nord Core"), false);
  assert.equal(viewer.text.includes("Alice plan line"), false);
  const viewerList = await rpc("/mcp/core", viewerToken, "tools/list");
  assert.equal(viewerList.status, 403);
  // Bob, who is not a member of Alice's boards, cannot read hers either.
  const reverse = await rpc("/mcp/core", bobToken, "tools/call", { name: "get_board", arguments: { board_id: aliceBoard } });
  assert.equal(reverse.json!.result.isError, true);
  assert.equal(reverse.json!.result.content[0].text, "Board not found.");
  assert.equal(reverse.text.includes("Atelier Nord Core"), false);
});

await t.test("existing /mcp tool list and add_note behaviour are unchanged", async () => {
  const listed = await rpc("/mcp", writeToken, "tools/list");
  assert.equal(listed.status, 200, listed.text);
  const names = (listed.json!.result.tools as Json[]).map((tool) => tool.name).sort();
  assert.deepEqual(names, ["add_note", "get_board", "get_crm_update", "get_meeting_summary", "get_transcript", "list_boards", "whoami"]);
  const added = await rpc("/mcp", writeToken, "tools/call", { name: "add_note", arguments: { board_id: aliceBoard, card: "internal_notes", text: "Friday callback from full mcp" } });
  assert.equal(added.status, 200, added.text);
  assert.equal(Boolean(added.json!.result.isError), false);
  const data = JSON.parse(added.json!.result.content[1].text) as { item_id: string };
  const board = (await call(`/api/boards/${aliceBoard}`, { cookie: alice })).json!;
  const item = (board.items as Json[]).find((row) => row.id === data.item_id);
  assert.ok(item, "the note written through /mcp is on the board");
  assert.equal(item.text, "Friday callback from full mcp");
  assert.equal(item.locked_by_owner, true);
  // The same note text was not created by the core rejection above.
  assert.equal((board.items as Json[]).some((row) => row.text === "CORE-MUST-NOT-WRITE"), false);
  const bare = await rpc("/mcp", null, "tools/list");
  assert.equal(bare.status, 401);
  const challenge = bare.headers.get("www-authenticate") || "";
  assert.match(challenge, /resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource"/);
  assert.equal(challenge.includes("/mcp/core"), false);
});

await t.test("core advertises only kritt.read and refuses a token that lacks it", async () => {
  const meta = (await call("/.well-known/oauth-protected-resource/mcp/core")).json!;
  assert.equal(meta.resource, `${base}/mcp/core`);
  assert.deepEqual(meta.scopes_supported, ["kritt.read"]);
  assert.deepEqual(meta.authorization_servers, [base]);
  const root = (await call("/.well-known/oauth-protected-resource")).json!;
  assert.equal(root.resource, `${base}/mcp`);
  assert.deepEqual(root.scopes_supported, ["kritt.read", "kritt.write"]);
  const sibling = (await call("/.well-known/oauth-protected-resource/mcp")).json!;
  assert.equal(sibling.resource, `${base}/mcp`);
  assert.deepEqual(sibling.scopes_supported, ["kritt.read", "kritt.write"]);

  const bare = await rpc("/mcp/core", null, "tools/list");
  assert.equal(bare.status, 401);
  const challenge = bare.headers.get("www-authenticate") || "";
  assert.match(challenge, /resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource\/mcp\/core"/);
  assert.match(challenge, /scope="kritt\.read"/);
  assert.equal(challenge.includes("kritt.write"), false);
  assert.equal((await rpc("/mcp/core", null, "tools/list", {}, alice)).status, 401, "a session cookie is not a core credential");

  const own = await rpc("/mcp/core", readToken, "tools/call", { name: "list_boards", arguments: {} });
  assert.equal(Boolean(own.json!.result.isError), false);
  assert.equal(JSON.parse(own.json!.result.content[1].text).boards.length, 1);

  const noReadCookie = await signedIn("noread-core@example.com");
  const noRead = await connect(noReadCookie, "kritt.read kritt.write");
  const user = app.store.userByEmail("noread-core@example.com")!;
  app.store.database.prepare("UPDATE oauth_grants SET scope = 'kritt.write' WHERE user_id = ?").run(user.id);
  const refused = await rpc("/mcp/core", noRead, "tools/list");
  assert.equal(refused.status, 403, refused.text);
  assert.equal(refused.json!.error, "insufficient_scope");
  const refusedChallenge = refused.headers.get("www-authenticate") || "";
  assert.match(refusedChallenge, /scope="kritt\.read"/);
  assert.equal(refusedChallenge.includes("kritt.write"), false);
  assert.equal(refused.text.includes("Atelier Nord Core"), false);
  // /mcp still honours parseScopes, which includes kritt.read for any known grant scope.
  assert.equal((await rpc("/mcp", noRead, "tools/list")).status, 200);

  const audienceCookie = await signedIn("audience-core@example.com");
  const coreAudience = await connect(audienceCookie, "kritt.read");
  const audienceUser = app.store.userByEmail("audience-core@example.com")!;
  app.store.database.prepare("UPDATE oauth_grants SET resource = ? WHERE user_id = ?").run(`${base}/mcp/core`, audienceUser.id);
  assert.equal((await rpc("/mcp/core", coreAudience, "tools/list")).status, 200, "a token minted for the core audience is accepted");
  assert.equal((await rpc("/mcp", coreAudience, "tools/list")).status, 401, "/mcp still requires its own audience");
  app.store.database.prepare("UPDATE oauth_grants SET resource = ? WHERE user_id = ?").run("https://evil.example/mcp", audienceUser.id);
  const foreign = await rpc("/mcp/core", coreAudience, "tools/list");
  assert.equal(foreign.status, 401, foreign.text);
  assert.equal(foreign.json!.error, "invalid_token");
});

await t.test("no /mcp/core tool call reaches a model provider or any outside network", async (t) => {
  assert.equal((await jsonPost("/api/mcp/transcripts", { allowed: true }, alice)).status, 200);
  const hits: string[] = [];
  const note = (kind: string, target: string): never => {
    hits.push(`${kind} ${target}`);
    throw new Error(`core tool reached ${kind} ${target}`);
  };
  const loopback = (target: string) => {
    const raw = /^[a-z][a-z0-9+.-]*:/i.test(target) ? target : `http://${target}`;
    try {
      const host = new URL(raw).hostname.replace(/^\[|\]$/g, "");
      return host === "127.0.0.1" || host === "localhost" || host === "::1";
    } catch {
      return false;
    }
  };
  const requestTarget = (args: unknown[]) => {
    const first = args[0];
    if (typeof first === "string") return first;
    if (first instanceof URL) return first.href;
    if (first && typeof first === "object") {
      const options = first as { href?: string; protocol?: string; hostname?: string; host?: string; path?: string };
      if (typeof options.href === "string") return options.href;
      const host = options.hostname || options.host || "";
      return `${options.protocol || "http:"}//${host}${options.path || "/"}`;
    }
    return "unknown";
  };
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : String(input);
    if (loopback(url)) return realFetch(input, init);
    note("fetch", url);
  }) as typeof fetch);
  const guardRequest = (kind: string, real: typeof http.request) =>
    function (this: unknown, ...args: Parameters<typeof http.request>) {
      const target = requestTarget(args);
      if (loopback(target)) return real.apply(this, args);
      note(kind, target);
    };
  t.mock.method(http, "request", guardRequest("http.request", http.request) as typeof http.request);
  t.mock.method(https, "request", guardRequest("https.request", https.request) as typeof https.request);
  t.mock.method(Anthropic.prototype, "request", function (this: Anthropic, options: Parameters<Anthropic["request"]>[0]) {
    const ready = options instanceof Promise ? null : options;
    note("anthropic-sdk", ready ? `${ready.method} ${ready.path}` : "request");
  } as Anthropic["request"]);
  const speechFactories = ["fromSubscription", "fromEndpoint", "fromHost", "fromAuthorizationToken"] as const;
  for (const name of speechFactories) {
    t.mock.method(speechSdk.SpeechConfig, name, (() => note("azure-speech-sdk", `SpeechConfig.${name}`)) as (typeof speechSdk.SpeechConfig)[typeof name]);
  }
  // The probes prove the SDK stubs are the methods a client would call, then the tool calls start from an empty log.
  assert.throws(() => {
    new Anthropic({ apiKey: "test-anthropic-key-core-must-not-send" }).request({ method: "post", path: "/v1/messages" });
  });
  assert.throws(() => speechSdk.SpeechConfig.fromSubscription("test-azure-key-core-must-not-send", "swedencentral"));
  assert.equal(hits.some((hit) => hit.startsWith("anthropic-sdk ")), true);
  assert.equal(hits.some((hit) => hit.startsWith("azure-speech-sdk ")), true);
  hits.length = 0;

  const coreCalls: { name: string; arguments: Json }[] = [
    { name: "whoami", arguments: {} },
    { name: "list_boards", arguments: {} },
    { name: "get_board", arguments: { board_id: aliceBoard } },
    { name: "get_transcript", arguments: { board_id: aliceBoard } },
  ];
  for (const call of coreCalls) {
    const res = await rpc("/mcp/core", readToken, "tools/call", call);
    assert.equal(res.status, 200, call.name);
    assert.equal(res.json!.error, undefined, `${call.name} ${res.text}`);
    assert.equal(Boolean(res.json!.result.isError), false, call.name);
  }
  for (const name of EXCLUDED) {
    const res = await rpc("/mcp/core", readToken, "tools/call", { name, arguments: name === "add_note" ? { board_id: aliceBoard, card: "internal_notes", text: "CORE-MUST-NOT-WRITE" } : { board_id: aliceBoard } });
    assert.equal(res.json!.error.code, -32602, name);
  }
  assert.equal(hits.length, 0, hits.join("\n") || "a /mcp/core tool call reached a provider or another host");

  // The same extractor is still wired on legacy /mcp, so this call must trip the fetch stub. That shows the stub would have seen a core call.
  hits.length = 0;
  const legacy = await rpc("/mcp", readToken, "tools/call", { name: "get_crm_update", arguments: { board_id: aliceBoard } });
  assert.equal(legacy.status, 200, legacy.text);
  assert.equal(hits.some((hit) => hit.startsWith("fetch ") && hit.includes("https://api.anthropic.com/")), true, hits.join("\n"));
});
});
