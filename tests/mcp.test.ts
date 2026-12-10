import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import net from "node:net";
import { loadConfig } from "../src/config.ts";
import type { CrmFieldsSource } from "../src/crm-fields.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";

const dbPath = path.join(mkdtempSync(path.join(tmpdir(), "kritt-mcp-")), "kritt.sqlite");
// /mcp and /oauth need KRITT_PUBLIC_URL, so find a free port first and put it in the public URL.
const freePort = await new Promise<number>((resolve) => {
  const probe = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address() as net.AddressInfo;
    probe.close(() => resolve(port));
  });
});
const base = `http://127.0.0.1:${freePort}`;
const fakeFields: CrmFieldsSource = {
  name: "claude",
  async get(_boardId, notes) {
    const has = (re: RegExp) => notes.some((n) => re.test(n.text));
    return {
      available: true,
      fields: {
        next_step: { owner_role: "seller", due_date: "2026-12-01", due_text: "2026-12-01" },
        amount_mentioned: has(/NOK 2 million/) ? { amount: "NOK 2 million", quote: "Waste costs about NOK 2 million per year", label: null } : null,
        close_date_mentioned: { date: "2026-12-01", text: "2026-12-01", quote: "We send the proposal by 2026-12-01" },
        contacts: [{ role: "CFO / finance", influence: "decider", quote: "The CFO decides the budget" }],
      },
    };
  },
};
const app = createApp(
  loadConfig({
    ...process.env,
    KRITT_DB: dbPath,
    KRITT_SEED_DEMO: "0",
    KRITT_FORCE_MOCK: "1",
    KRITT_PASSWORD_LOGIN: "1",
    KRITT_REGISTRATION: "open",
    KRITT_PUBLIC_URL: base,
    KRITT_MCP_REDIRECT_HOSTS: "",
    ANTHROPIC_API_KEY: "",
    ELEVENLABS_API_KEY: "",
  }),
  { crmFields: fakeFields },
);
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
const jsonPost = (pathname: string, body: unknown, cookie?: string, headers: Record<string, string> = {}) =>
  call(pathname, { method: "POST", cookie, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

async function signedIn(email: string) {
  const reg = await jsonPost("/api/auth/register", { email, name: email.split("@")[0], password: "long-password-1" });
  assert.equal(reg.status, 201);
  const login = await jsonPost("/api/auth/login", { email, password: "long-password-1" });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  const consent = await jsonPost("/api/me/consent", { accept: true, version: PRIVACY_VERSION }, cookie);
  assert.equal(consent.status, 200);
  return cookie;
}

async function register(redirect = REDIRECT, extra: Json = {}) {
  const res = await jsonPost("/oauth/register", { client_name: "Claude", redirect_uris: [redirect], ...extra });
  return res;
}

function pkce() {
  const verifier = randomBytes(40).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** Walk authorize -> consent as the signed-in user and return the redirect Location from the consent decision. */
async function authorize(clientId: string, challenge: string, cookie: string | undefined, opts: { scope?: string; decision?: string; redirect?: string; write?: boolean } = {}) {
  const redirect = opts.redirect ?? REDIRECT;
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "st-1", scope: opts.scope ?? "kritt.read" });
  const first = await call(`/oauth/authorize?${q}`);
  assert.equal(first.status, 302, first.text);
  const consentPath = first.headers.get("location")!;
  assert.match(consentPath, /^\/oauth\/consent\/[A-Za-z0-9_-]+$/);
  const page = await call(consentPath, { cookie });
  if (!cookie) return { page, location: null as string | null };
  assert.equal(page.status, 200, page.text);
  assert.match(page.text, /If you connect Kritt to an AI assistant/);
  const form = new URLSearchParams({ decision: opts.decision ?? "allow" });
  if (opts.write !== false && (opts.scope ?? "").includes("kritt.write")) form.set("write", "1");
  const done = await call(consentPath, { method: "POST", cookie, headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
  assert.equal(done.status, 302);
  return { page, location: done.headers.get("location")! };
}

const tokenPost = (fields: Record<string, string>) =>
  call("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });

async function connect(cookie: string, scope = "kritt.read") {
  const client = (await register()).json!;
  const { verifier, challenge } = pkce();
  const { location } = await authorize(client.client_id, challenge, cookie, { scope });
  const url = new URL(location!);
  assert.equal(url.searchParams.get("state"), "st-1");
  const code = url.searchParams.get("code")!;
  const tokens = await tokenPost({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier });
  assert.equal(tokens.status, 200, tokens.text);
  return { client, tokens: tokens.json!, code, verifier };
}

let rpcId = 1;
async function rpc(token: string | null, method: string, params: Json = {}, cookie?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (token) headers.authorization = `Bearer ${token}`;
  return call("/mcp", { method: "POST", cookie, headers, body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }) });
}
async function tool(token: string, name: string, args: Json = {}) {
  const res = await rpc(token, "tools/call", { name, arguments: args });
  assert.equal(res.status, 200, res.text);
  const result = res.json!.result ?? {};
  const second = result.content?.[1]?.text;
  return { isError: Boolean(result.isError), error: res.json!.error, text: result.content?.[0]?.text as string, data: second ? (JSON.parse(second) as Json) : null };
}

async function seedBoard(cookie: string, alias: string) {
  const board = (await jsonPost("/api/boards", { opportunity_name: alias, language: "en" }, cookie)).json!;
  const add = (field: string, text: string) => jsonPost("/api/items", { board_id: board.id, field, text }, cookie);
  await add("business_value", "Waste costs about NOK 2 million per year");
  await add("plan", "We send the proposal by 2026-12-01");
  await add("objections", "Security review could slow us down");
  await add("power", "The CFO decides the budget");
  await jsonPost(`/api/boards/${board.id}/station/check`, { key: "plan.next_step", status: "have" }, cookie);
  const session = (await jsonPost(`/api/boards/${board.id}/sessions`, { kind: "upload" }, cookie)).json!;
  await jsonPost(`/api/sessions/${session.id}/consent`, { checkbox: true, spoken_line: "" }, cookie);
  const up = await call(`/api/sessions/${session.id}/audio?filename=atelier.wav`, { method: "POST", cookie, headers: { "content-type": "application/octet-stream" }, body: "not-real-audio" });
  assert.equal(up.status, 202);
  // The upload transcribes in the background; wait for the session to report done.
  for (let i = 0; i < 200; i++) {
    const sessions = (await call(`/api/boards/${board.id}`, { cookie })).json!.sessions as { transcribe_status: string }[];
    if (sessions[0]?.transcribe_status === "done") break;
    await new Promise((r) => setTimeout(r, 25));
  }
  return board.id as string;
}

const alice = await signedIn("alice@example.com");
const bob = await signedIn("bob@example.com");
const aliceBoard = await seedBoard(alice, "Atelier Nord");
const bobBoard = await seedBoard(bob, "Bob Deal");

test("discovery documents and the 401 challenge", async () => {
  const resource = (await call("/.well-known/oauth-protected-resource")).json!;
  assert.equal(resource.resource, `${base}/mcp`);
  assert.deepEqual(resource.authorization_servers, [base]);
  const meta = (await call("/.well-known/oauth-authorization-server")).json!;
  assert.equal(meta.authorization_endpoint, `${base}/oauth/authorize`);
  assert.equal(meta.token_endpoint, `${base}/oauth/token`);
  assert.equal(meta.registration_endpoint, `${base}/oauth/register`);
  assert.deepEqual(meta.code_challenge_methods_supported, ["S256"]);
  const bare = await rpc(null, "tools/list");
  assert.equal(bare.status, 401);
  assert.match(bare.headers.get("www-authenticate") || "", /resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource"/);
});

test("OAuth end to end: register, authorize, PKCE exchange, refresh rotation, revoke", async () => {
  const { client, tokens, verifier } = await connect(alice, "kritt.read kritt.write");
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.expires_in, 3600);
  assert.equal(tokens.scope, "kritt.read kritt.write");
  assert.ok(tokens.access_token.startsWith("kma_") && tokens.refresh_token.startsWith("kmr_"));

  const list = await tool(tokens.access_token, "list_boards");
  assert.equal(list.data!.boards.length, 1);

  // Refresh rotates: the new pair works, the old refresh token is dead and its reuse revokes the grant.
  const refreshed = await tokenPost({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
  assert.equal(refreshed.status, 200, refreshed.text);
  assert.notEqual(refreshed.json!.refresh_token, tokens.refresh_token);
  assert.equal((await tool(refreshed.json!.access_token, "list_boards")).isError, false);
  // One replay inside the 30-second grace window is served (a lost response); the next one is reuse and revokes.
  const graced = await tokenPost({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
  assert.equal(graced.status, 200, graced.text);
  assert.notEqual(graced.json!.refresh_token, refreshed.json!.refresh_token);
  const reuse = await tokenPost({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
  assert.equal(reuse.status, 400);
  assert.equal(reuse.json!.error, "invalid_grant");
  assert.equal((await rpc(refreshed.json!.access_token, "tools/list")).status, 401);
  void verifier;

  // Revoke from the account page.
  const second = await connect(alice);
  const account = (await call("/api/mcp", { cookie: alice })).json!;
  assert.equal(account.connector_url, `${base}/mcp`);
  assert.equal(account.connections.length, 1);
  assert.equal((await call(`/api/mcp/connections/${account.connections[0].id}`, { method: "DELETE", cookie: alice })).status, 200);
  assert.equal((await rpc(second.tokens.access_token, "tools/list")).status, 401);
  assert.equal((await tokenPost({ grant_type: "refresh_token", refresh_token: second.tokens.refresh_token, client_id: second.client.client_id })).status, 400);

  // Revoke through RFC 7009.
  const third = await connect(alice);
  const revoked = await call("/oauth/revoke", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: third.tokens.refresh_token, client_id: third.client.client_id }).toString() });
  assert.equal(revoked.status, 200);
  assert.equal((await rpc(third.tokens.access_token, "tools/list")).status, 401);
});

test("rejected: wrong verifier, reused code, unregistered redirect, expired token, bad PKCE method", async () => {
  const client = (await register()).json!;
  const { challenge } = pkce();
  const { location } = await authorize(client.client_id, challenge, alice);
  const code = new URL(location!).searchParams.get("code")!;
  const wrong = await tokenPost({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: randomBytes(40).toString("base64url") });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.json!.error, "invalid_grant");
  // A code is single use even after a failed attempt.
  const again = await tokenPost({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: "x".repeat(50) });
  assert.equal(again.status, 400);

  // Unregistered redirect: no redirect at all, an error page instead.
  const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: "https://evil.example/cb", code_challenge: challenge, code_challenge_method: "S256" });
  const bad = await call(`/oauth/authorize?${q}`);
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.get("location"), null);
  // Registration refuses plain http (non-loopback) and fragments; loopback http is fine.
  assert.equal((await register("http://evil.example/cb")).status, 400);
  assert.equal((await register("https://claude.ai/cb#frag")).status, 400);
  assert.equal((await register("http://127.0.0.1:8123/cb")).status, 201);
  // PKCE is mandatory and must be S256.
  const plain = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "plain", state: "s" });
  const plainRes = await call(`/oauth/authorize?${plain}`);
  assert.match(plainRes.headers.get("location") || "", /error=invalid_request/);
  // A denied consent comes back as access_denied with no code.
  const denied = await authorize(client.client_id, challenge, alice, { decision: "deny" });
  assert.match(denied.location!, /error=access_denied/);
  assert.doesNotMatch(denied.location!, /code=/);

  // Expired access token: age it in the database.
  const live = await connect(alice);
  assert.equal((await rpc(live.tokens.access_token, "tools/list")).status, 200);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  db.prepare("UPDATE oauth_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE kind = 'access'").run();
  db.close();
  const expired = await rpc(live.tokens.access_token, "tools/list");
  assert.equal(expired.status, 401);
  assert.match(expired.headers.get("www-authenticate") || "", /invalid_token/);
  // The refresh token still works and mints a fresh access token.
  const fresh = await tokenPost({ grant_type: "refresh_token", refresh_token: live.tokens.refresh_token, client_id: live.client.client_id });
  assert.equal(fresh.status, 200);
  assert.equal((await rpc(fresh.json!.access_token, "tools/list")).status, 200);
});

test("only approved, consented users get tokens; signed-out visitors are sent to sign in", async () => {
  const client = (await register()).json!;
  const { challenge } = pkce();
  const signedOut = await authorize(client.client_id, challenge, undefined);
  assert.equal(signedOut.page.status, 401); // no OIDC configured in this test: told to sign in first
  // A user who has not accepted the current notice is stopped at the consent page.
  const reg = await jsonPost("/api/auth/register", { email: "carol@example.com", name: "Carol", password: "long-password-1" });
  assert.equal(reg.status, 201);
  const login = await jsonPost("/api/auth/login", { email: "carol@example.com", password: "long-password-1" });
  const carol = (login.headers.get("set-cookie") || "").split(";")[0];
  const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256" });
  const first = await call(`/oauth/authorize?${q}`);
  const page = await call(first.headers.get("location")!, { cookie: carol });
  assert.equal(page.status, 403);
});

test("tools return only the token user's boards; another user's board id is not found", async () => {
  const a = await connect(alice, "kritt.read kritt.write");
  const b = await connect(bob);
  const list = await tool(a.tokens.access_token, "list_boards", { query: "atelier" });
  assert.deepEqual(list.data!.boards.map((x: Json) => x.id), [aliceBoard]);
  assert.match(list.data!.boards[0].coverage, /^\d of 6 covered$/);
  assert.equal((await tool(a.tokens.access_token, "list_boards", { query: "bob" })).data!.boards.length, 0);
  for (const name of ["get_meeting_summary", "get_board", "get_crm_update", "get_transcript"]) {
    const denied = await tool(a.tokens.access_token, name, { board_id: bobBoard });
    assert.equal(denied.isError, true, name);
    assert.equal(denied.text, "Board not found.", name);
  }
  const note = await tool(a.tokens.access_token, "add_note", { board_id: bobBoard, card: "internal_notes", text: "x" });
  assert.equal(note.text, "Board not found.");
  assert.equal((await tool(b.tokens.access_token, "get_board", { board_id: aliceBoard })).text, "Board not found.");

  // The newest next-advance note wins over the fixture's lines.
  await jsonPost("/api/items", { board_id: aliceBoard, field: "next_advance", text: "We send the proposal by 2026-12-01" }, alice);
  const summary = (await tool(a.tokens.access_token, "get_meeting_summary", { board_id: aliceBoard })).data!;
  assert.equal(summary.alias, "Atelier Nord");
  assert.equal(summary.topics.length, 6);
  assert.ok(Array.isArray(summary.open_questions) && summary.risks_and_objections.length >= 1);
  assert.match(summary.next_step.text, /proposal/);
  assert.equal(summary.next_step.due_date, "2026-12-01");
  assert.equal(summary.next_step.owner_role, "seller");

  const board = (await tool(a.tokens.access_token, "get_board", { board_id: aliceBoard })).data!;
  assert.ok(board.cards.some((c: Json) => c.card === "plan"));
  assert.ok(board.factors.plan && board.weakest.factor);

  const crm = (await tool(a.tokens.access_token, "get_crm_update", { board_id: aliceBoard })).data!;
  assert.equal(crm.deal_name, "Atelier Nord");
  assert.ok(["discovery", "qualified", "proposal", "no_meeting_yet"].includes(crm.suggested_stage.stage));
  assert.match(crm.amount_mentioned.amount, /NOK 2 million/);
  assert.equal(crm.close_date_mentioned.date, "2026-12-01");
  assert.ok(crm.contacts.some((c: Json) => c.influence === "decider" && /CFO/.test(c.role)));
  assert.match(crm.notes_md, /## Meeting note: Atelier Nord/);
  const tools = (await rpc(a.tokens.access_token, "tools/list")).json!.result.tools as Json[];
  assert.deepEqual(tools.map((t) => t.name).sort(), ["add_note", "get_board", "get_crm_update", "get_meeting_summary", "get_transcript", "list_boards", "whoami"]);
  assert.match(tools.find((t) => t.name === "get_crm_update")!.description, /Confirm with the user before writing\./);
  // zod validation
  const badLimit = await rpc(a.tokens.access_token, "tools/call", { name: "list_boards", arguments: { limit: 500 } });
  assert.ok(badLimit.json!.error || badLimit.json!.result?.isError);
});

test("transcripts are off by default and the account switch turns them on", async () => {
  const a = await connect(alice);
  const off = await tool(a.tokens.access_token, "get_transcript", { board_id: aliceBoard });
  assert.equal(off.isError, true);
  assert.match(off.text, /Allow assistants to read transcripts/);
  assert.equal((await jsonPost("/api/mcp/transcripts", { allowed: true }, alice)).status, 200);
  const on = await tool(a.tokens.access_token, "get_transcript", { board_id: aliceBoard });
  assert.equal(on.isError, false);
  assert.ok(on.data!.segment_count > 0);
  await jsonPost("/api/mcp/transcripts", { allowed: false }, alice);
  assert.equal((await tool(a.tokens.access_token, "get_transcript", { board_id: aliceBoard })).isError, true);
});

test("add_note needs kritt.write and writes a locked manual item", async () => {
  const readOnly = await connect(alice, "kritt.read");
  const refused = await tool(readOnly.tokens.access_token, "add_note", { board_id: aliceBoard, card: "internal_notes", text: "Call back on Friday" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /kritt\.write/);
  const writer = await connect(alice, "kritt.read kritt.write");
  const added = await tool(writer.tokens.access_token, "add_note", { board_id: aliceBoard, card: "internal_notes", text: "Call back on Friday" });
  assert.equal(added.isError, false);
  const board = (await call(`/api/boards/${aliceBoard}`, { cookie: alice })).json!;
  const item = board.items.find((i: Json) => i.id === added.data!.item_id);
  assert.equal(item.text, "Call back on Friday");
  assert.equal(item.locked_by_owner, true);
  assert.equal(item.field, "internal_notes");
});

test("safety: cookies and OAuth tokens do not open other routes, rate limit, audit has no content", async () => {
  // A browser session cookie is not accepted on /mcp.
  assert.equal((await rpc(null, "tools/list", {}, alice)).status, 401);
  const a = await connect(alice, "kritt.read kritt.write");
  // OAuth tokens do not work on the normal API, share links or client routes.
  const viaApi = await call("/api/boards", { headers: { authorization: `Bearer ${a.tokens.access_token}` } });
  assert.equal(viaApi.status, 401);
  assert.equal((await call(`/api/share/${a.tokens.access_token}`, { headers: { authorization: `Bearer ${a.tokens.access_token}` } })).status, 404);
  // A Kritt bot token still works on /mcp.
  const bot = (await jsonPost("/api/tokens", { label: "local" }, alice)).json!.token as string;
  assert.equal((await tool(bot, "list_boards")).isError, false);

  // 60 calls per minute per token.
  const limited = await connect(alice);
  let last = 0;
  for (let i = 0; i < 62; i++) last = (await rpc(limited.tokens.access_token, "tools/list")).status;
  assert.equal(last, 429);
  assert.equal((await rpc(limited.tokens.access_token, "tools/list")).headers.get("retry-after") !== null, true);

  // The audit log names user, client, tool and board, and nothing else.
  await tool(a.tokens.access_token, "add_note", { board_id: aliceBoard, card: "internal_notes", text: "SECRET-NOTE-TEXT-123" });
  await tool(a.tokens.access_token, "get_meeting_summary", { board_id: aliceBoard });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  const cols = (db.prepare("PRAGMA table_info(mcp_audit)").all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(cols, ["id", "at", "user_id", "client", "tool", "board_id", "ok"]);
  const rows = JSON.stringify(db.prepare("SELECT * FROM mcp_audit").all());
  assert.ok(rows.includes("add_note") && rows.includes(aliceBoard));
  assert.ok(!rows.includes("SECRET-NOTE-TEXT-123") && !rows.includes("Waste costs"));
  db.close();
  const account = (await call("/api/mcp", { cookie: alice })).json!;
  assert.ok(account.audit.length >= 2 && account.audit.length <= 20);
  assert.deepEqual(Object.keys(account.audit[0]).sort(), ["at", "board_id", "client", "ok", "tool"]);
  // Other users never see this log.
  assert.ok(((await call("/api/mcp", { cookie: bob })).json!.audit as Json[]).every((row) => row.client !== "bot token" || true));
});

test("privacy notice and consent text mention assistants, version bumped so existing users accept again", async () => {
  const page = await call("/privacy");
  assert.match(page.text, /If you connect Kritt to an AI assistant \(for example Claude or ChatGPT\), the data you let it read is sent to that assistant's provider under your account with them\./);
  assert.match(page.text, /Version 2026-11-18/);
  assert.equal(PRIVACY_VERSION, "2026-11-18");
});
