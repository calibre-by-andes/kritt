// The Salesforce connector inside Kritt (src/salesforce*.ts). Salesforce is a mock behind the app's injected fetch: no live call, no network.
// Covers: the feature is off unless configured, the link flow (PKCE, state, cookie, scopes, org), per-person sealing of the stored tokens, the walls on /mcp,
// read-only bounded SOQL, rotation and revoke, and that no token, code or state reaches a log line.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { createChanges } from "../src/changes.ts";
import { loadConfig } from "../src/config.ts";
import { OauthStore } from "../src/oauth-store.ts";
import { createSalesforce } from "../src/salesforce.ts";
import { SalesforceLinkStore } from "../src/salesforce-store.ts";
import { openStore } from "../src/store.ts";
import { SF_TOOL_SPECS } from "../src/mcp-profile.ts";
import { openSecret, sealSecret, secretsKeyFrom } from "../src/seal.ts";
import { setup } from "./bot-fixture.ts";

type Json = Record<string, any>;
// Fictional ids, built here: a 15-character org id, users, an account and an opportunity.
const ORG = "00D" + "0".repeat(11) + "1";
const OTHER_ORG = "00D" + "0".repeat(11) + "2";
const INSTANCE = "https://example.my.salesforce.com";
const sfUser = (c: string) => "005" + c.repeat(12);
const ACCOUNT = "001" + "A".repeat(12);
const OPP = "006" + "B".repeat(12);
// Runtime-made test values, so no secret scanner sees a literal.
const secretsKey = randomBytes(32).toString("base64");
const clientSecret = `fake-${randomBytes(12).toString("hex")}`;
const SF_ENV = {
  KRITT_OWNER_EMAILS: "owner@example.com,owner2@example.com",
  KRITT_SF_ENABLED: "1",
  KRITT_SF_CLIENT_ID: "test-client-id",
  KRITT_SF_CLIENT_SECRET: clientSecret,
  KRITT_SF_ORG_IDS: ORG,
  KRITT_SECRETS_KEY: secretsKey,
  KRITT_SF_CALLS_PER_MIN: "1000",
};

// Everything the process prints during this file, to prove no secret is logged.
const printed: string[] = [];
for (const level of ["log", "error", "warn", "info"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => { printed.push(args.map(String).join(" ")); original(...args); };
}

// ---- the Salesforce mock ----
const trace: { url: string; method: string; headers: Record<string, string>; body: Record<string, string> | null }[] = [];
const refresh: Record<string, string> = {};
const mock = { rotate: false, failRevoke: false, used: 10, revoked: [] as string[] };
const logs: string[] = [];
const sfFetch = (async (input: unknown, init: RequestInit = {}) => {
  const url = new URL(String(input instanceof URL ? input.href : input));
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  const body = init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : null;
  trace.push({ url: url.href, method: init.method ?? "GET", headers, body });
  assert.equal(init.redirect, "error", "no redirect is ever followed");
  const idUrl = (org: string, c: string) => `https://login.salesforce.com/id/${org}/${sfUser(c)}`;
  if (url.origin === "https://login.salesforce.com" && url.pathname === "/services/oauth2/token") {
    assert.ok(body!.client_id && body!.client_secret);
    if (body!.grant_type === "authorization_code") {
      const [kind, c] = body!.code.split("-");
      assert.ok(body!.code_verifier, "PKCE verifier is sent");
      const base = { access_token: `at-${c}`, refresh_token: `rt-${c}`, instance_url: INSTANCE, id: idUrl(ORG, c), scope: "refresh_token api", token_type: "Bearer" };
      refresh[c] = `rt-${c}`;
      if (kind === "scope") return Response.json({ ...base, scope: "api refresh_token full" });
      if (kind === "noscope") return Response.json({ ...base, scope: undefined });
      if (kind === "org") return Response.json({ ...base, id: idUrl(OTHER_ORG, c) });
      if (kind === "inst") return Response.json({ ...base, instance_url: "https://evil.example.com" });
      return Response.json(base);
    }
    const c = body!.refresh_token.split("-")[1];
    if (body!.refresh_token !== refresh[c]) return new Response("{}", { status: 400 });
    const out: Json = { access_token: `at-${c}`, instance_url: INSTANCE, id: idUrl(ORG, c), token_type: "Bearer" };
    if (mock.rotate) { refresh[c] = `rt-${c}-r${trace.length}`; out.refresh_token = refresh[c]; }
    return Response.json(out);
  }
  if (url.origin === "https://login.salesforce.com" && url.pathname === "/services/oauth2/revoke") {
    mock.revoked.push(body!.token);
    return new Response(null, { status: mock.failRevoke ? 500 : 200 });
  }
  if (url.origin === INSTANCE && url.pathname.endsWith("/query")) {
    const c = (headers.authorization || "").replace("Bearer at-", "");
    assert.ok(/^[A-Z]$/.test(c), "only a Salesforce access token reaches Salesforce, never a Kritt token");
    const q = url.searchParams.get("q")!;
    const records = q.includes("FROM Account") ? [{ Id: ACCOUNT, Name: "Acme Grid", Industry: "Power", Type: "Customer", Phone: "SECRET-PHONE" }]
      : q.includes("FROM Contact") ? [{ Title: "Head of Operations", Email: "SECRET-EMAIL" }]
      : [{ Id: OPP, Name: "Acme renewal", StageName: "Proposal", Amount: 1200, CloseDate: "2027-01-31", Description: "SECRET-DESC" }];
    return Response.json({ records, nextRecordsUrl: "/do-not-follow" }, { headers: { "sforce-limit-info": `api-usage=${mock.used}/100` } });
  }
  throw new Error(`unexpected request to ${url.origin}${url.pathname}`);
}) as typeof fetch;

const clock = { offset: 0 };
const t = await setup({ localOnly: true, legacy: false, mcp: true, env: SF_ENV, overrides: { salesforce: { fetch: sfFetch, now: () => Date.now() + clock.offset, log: (line: string) => logs.push(line) } } });
const { store, base } = t;
test.after(async () => { await t.close(); });
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const id = (email: string) => store.userByEmail(email)!.id;

const owner = await t.signUp("owner@example.com"); //   an owner of this server
const owner2 = await t.signUp("owner2@example.com"); // a second owner
const legacy = await t.signUp("legacy@example.com"); // a non-owner seat that is not held to the space wall: it has /mcp, but no Salesforce
const held = await t.signUp("held@example.com"); //     a non-owner held to the space wall
store.database.prepare("UPDATE users SET status = 'active' WHERE id IN (?, ?)").run(id("legacy@example.com"), id("held@example.com"));
store.database.prepare("UPDATE users SET seat = 'legacy' WHERE id = ?").run(id("legacy@example.com"));

const reason = (r: { headers: Headers }) => new URL(r.headers.get("location")!, base).searchParams.get("salesforce");
const rowOf = (email: string) => store.database.prepare("SELECT * FROM salesforce_links WHERE user_id = ?").get(id(email)) as Json | undefined;
function requests(base: string, writesEnabled = false) {
  const MCP = `${base}/mcp`;
  async function raw(p: string, init: { method?: string; headers?: Record<string, string>; body?: string; cookie?: string } = {}) {
    const res = await fetch(`${base}${p}`, { method: init.method ?? "GET", headers: { ...(init.headers ?? {}), ...(init.cookie ? { cookie: init.cookie } : {}) }, body: init.body, redirect: "manual" });
    const text = await res.text();
    let json: Json | null = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, headers: res.headers, text, json };
  }
  const jpost = (p: string, body: unknown) => raw(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const disconnect = (cookie: string) => raw("/api/salesforce/disconnect", { method: "POST", cookie, headers: { "content-type": "application/json" }, body: "{}" });

  /** GET /salesforce/connect, then the callback with a code. Returns what a browser would see at each step. */
  async function link(session: string, code: string) {
    const start = await raw("/salesforce/connect", { cookie: session });
    if (start.status !== 302 || !start.headers.get("location")!.startsWith("https://login.salesforce.com/")) return { start, authorize: null as URL | null, done: null as Awaited<ReturnType<typeof raw>> | null, sfCookie: "" };
    const authorize = new URL(start.headers.get("location")!);
    const sfCookie = (start.headers.get("set-cookie") || "").split(";")[0];
    const cb = new URLSearchParams({ state: authorize.searchParams.get("state")!, code });
    const done = await raw(`/salesforce/callback?${cb}`, { cookie: `${session}; ${sfCookie}` });
    return { start, authorize, done, sfCookie };
  }

  /** authorize -> consent -> token for /mcp. Null when the consent page refuses the account. */
  async function connect(cookie: string, write: boolean, opts: { oldForm?: boolean; submitAs?: string } = {}) {
    const client = (await jpost("/oauth/register", { client_name: "Claude", redirect_uris: [REDIRECT] })).json!;
    const verifier = randomBytes(40).toString("base64url");
    const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", scope: write ? "kritt.read kritt.write" : "kritt.read", resource: MCP });
    const first = await raw(`/oauth/authorize?${q}`);
    if (first.status !== 302) return null;
    const consent = first.headers.get("location")!;
    const page = await raw(consent, { cookie });
    if (page.status !== 200) return null;
    if (write) {
      assert.equal(page.text.includes("Propose Salesforce activities"), writesEnabled);
      assert.equal(page.text.includes("It never changes a CRM"), !writesEnabled);
    }
    const form = new URLSearchParams({ decision: "allow" });
    if (write) form.set("write", "1");
    const proof = /name="sf_consent" value="([^"]+)"/.exec(page.text)?.[1];
    if (proof && !opts.oldForm) form.set("sf_consent", proof);
    const done = await raw(consent, { method: "POST", cookie: opts.submitAs ?? cookie, headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
    if (opts.submitAs) assert.equal(done.status, 400, "switching sellers invalidates the displayed disclosure");
    if (done.status !== 302) return null;
    const code = new URL(done.headers.get("location")!).searchParams.get("code")!;
    const tokens = await raw("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier }).toString() });
    return tokens.status === 200 ? { access: tokens.json!.access_token as string, refresh: tokens.json!.refresh_token as string, client: client.client_id as string, scope: tokens.json!.scope as string } : null;
  }
  async function connector(cookie: string, write = false): Promise<string | null> {
    return (await connect(cookie, write))?.access ?? null;
  }
  let rid = 1;
  const rpc = (token: string, method: string, params: Json = {}, path = "/mcp") => raw(path, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: rid++, method, params }) });
  const tool = (token: string, name: string, args: Json = {}) => rpc(token, "tools/call", { name, arguments: args });
  const instructions = async (token: string) => (await rpc(token, "initialize", {
    protocolVersion: "2025-03-26", clientInfo: { name: "review-test", version: "1" }, capabilities: {},
  })).json!.result.instructions as string;
  return { raw, disconnect, link, connect, connector, rpc, tool, instructions };
}
const { raw, disconnect, link, connector, rpc, tool } = requests(base);
const result = (r: Awaited<ReturnType<typeof tool>>) => r.json!.result as { isError?: boolean; content: { text: string }[] };
const data = (r: Awaited<ReturnType<typeof tool>>) => JSON.parse(result(r).content[1].text) as Json;
/** A call to a tool that is not registered for this caller: a JSON-RPC error or a tool error, and never a result. */
const refused = (r: Awaited<ReturnType<typeof tool>>) => Boolean(r.json?.error || r.json?.result?.isError);
const SF_NAMES = SF_TOOL_SPECS.map((s) => s.name);
const sfNames = async (token: string, path = "/mcp") => ((await rpc(token, "tools/list", {}, path)).json!.result.tools as Json[]).map((x) => x.name as string).filter((n) => SF_NAMES.includes(n));

const tokenOwner = (await connector(owner))!;
const tokenOwner2 = (await connector(owner2))!;
const tokenLegacy = (await connector(legacy))!;
assert.ok(tokenOwner && tokenOwner2 && tokenLegacy, "the owners and the unheld seat get a /mcp grant");

// ---- config and sealing ----

test("the connector is off unless KRITT_SF_ENABLED=1 and every setting is complete", () => {
  const env = { ...SF_ENV, KRITT_PUBLIC_URL: "https://kritt.example.com" } as NodeJS.ProcessEnv;
  assert.equal(loadConfig({}).salesforce.enabled, false);
  assert.equal(loadConfig({ ...env, KRITT_SF_ENABLED: "" }).salesforce.enabled, false);
  assert.equal(loadConfig(env).salesforce.enabled, true);
  assert.equal(loadConfig(env).salesforce.loginUrl, "https://login.salesforce.com");
  assert.deepEqual(loadConfig({ ...env, KRITT_SF_ORG_IDS: ORG + "AAA" }).salesforce.orgIds, [ORG], "an 18-character id is kept as its 15-character form");
  assert.equal(loadConfig({ ...env, KRITT_SF_CALLS_PER_MIN: "" }).salesforce.callsPerMinute, 8);
  assert.equal(loadConfig({ ...env, KRITT_SF_CALLS_PER_MIN: "2" }).salesforce.callsPerMinute, 2);
  for (const [name, patch, why] of [
    ["no client id", { KRITT_SF_CLIENT_ID: "" }, /CLIENT_ID/],
    ["no client secret", { KRITT_SF_CLIENT_SECRET: "" }, /CLIENT_SECRET/],
    ["no org id", { KRITT_SF_ORG_IDS: "" }, /ORG_IDS/],
    ["a bad org id", { KRITT_SF_ORG_IDS: "not-an-org" }, /ORG_IDS/],
    ["a login host that is not Salesforce", { KRITT_SF_LOGIN_URL: "https://evil.example.com" }, /LOGIN_URL/],
    ["a bad API version", { KRITT_SF_API_VERSION: "66" }, /API_VERSION/],
    ["no public URL", { KRITT_PUBLIC_URL: "" }, /PUBLIC_URL/],
    ["no secrets key", { KRITT_SECRETS_KEY: "" }, /SECRETS_KEY/],
    ["a secrets key that is not 32 bytes", { KRITT_SECRETS_KEY: randomBytes(16).toString("base64") }, /SECRETS_KEY/],
  ] as const) {
    const c = loadConfig({ ...env, ...patch }).salesforce;
    assert.equal(c.enabled, false, name);
    assert.match(c.offReason, why, name);
    assert.equal(c.clientSecret, "", `${name}: no secret is kept while off`);
  }
});

test("sealed values open only with the same key and the same binding", () => {
  const key = secretsKeyFrom(secretsKey)!;
  const sealed = sealSecret("value", key, "bound-to-a");
  assert.match(sealed, /^v1:[\w-]+:[\w-]+:[\w-]+$/);
  assert.equal(openSecret(sealed, key, "bound-to-a"), "value");
  assert.equal(openSecret(sealed, key, "bound-to-b"), null, "another binding does not open");
  assert.equal(openSecret(sealed, randomBytes(32), "bound-to-a"), null, "another key does not open");
  assert.equal(openSecret(sealed.slice(0, -2) + "AA", key, "bound-to-a"), null, "a changed value does not open");
  assert.equal(secretsKeyFrom(""), null);
});

test("while the connector is off the routes answer 404", async () => {
  const off = await setup({ legacy: false, mcp: true, env: { KRITT_SECRETS_KEY: secretsKey } });
  try {
    const me = await off.signUp("owner@example.com");
    const status = async (p: string, m = "GET") => (await fetch(`${off.base}${p}`, { method: m, headers: { cookie: me }, redirect: "manual" })).status;
    assert.equal(await status("/salesforce/connect"), 404);
    assert.equal(await status("/salesforce/callback?state=x&code=y"), 404);
    assert.equal(await status("/api/salesforce/status"), 404);
    assert.equal(await status("/api/salesforce/disconnect", "POST"), 404);
  } finally {
    await off.close();
  }
});

test("with the connector off, a confirmed merge still revokes only the source seller's refresh token", async (ctx) => {
  const off = await setup({
    localOnly: true, legacy: false, env: { ...SF_ENV, KRITT_SF_ENABLED: "0", KRITT_SF_CLIENT_SECRET: "" },
    overrides: { salesforce: { fetch: sfFetch } },
  });
  ctx.after(() => off.close());
  const admin = await off.signUp("owner@example.com");
  const to = off.store.userByEmail("owner@example.com")!;
  const from = off.store.createUser("owner2@example.com", "Source", "long-password");
  const links = new SalesforceLinkStore(off.store.database, secretsKeyFrom(secretsKey)!, {
    loginOrigin: "https://login.salesforce.com", clientId: SF_ENV.KRITT_SF_CLIENT_ID,
  });
  for (const [user, c] of [[from, "F"], [to, "T"]] as const) {
    links.put({ userId: user.id, orgId: ORG, sfUserId: sfUser(c), instanceOrigin: INSTANCE }, "rt-" + c);
  }
  const merge = (confirm: boolean, source = from) => off.call(admin, "/api/admin/users/merge", "POST", {
    from_email: source.email, to_email: to.email, confirm,
  });
  const before = trace.length;
  assert.equal((await off.call(admin, "/api/salesforce/status")).status, 404);
  assert.equal((await merge(false)).json.revoked.salesforce_links, 1);
  assert.equal(trace.length, before);
  off.store.database.exec("CREATE TRIGGER block_merge BEFORE INSERT ON admin_audit BEGIN SELECT RAISE(ABORT, 'blocked'); END");
  try {
    assert.equal((await merge(true)).status, 500);
    assert.equal(links.meta(from.id)?.sfUserId, sfUser("F"));
    assert.equal(trace.length, before, "a rolled-back merge cannot revoke a live grant");
  } finally {
    off.store.database.exec("DROP TRIGGER block_merge");
  }
  const confirmed = await merge(true);
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.json.salesforce_revocation_confirmed, true);
  assert.deepEqual(trace.slice(before).map(r => [r.method, r.url, r.body]), [
    ["POST", "https://login.salesforce.com/services/oauth2/revoke", { token: "rt-F" }],
  ]);
  assert.equal(links.meta(from.id), null);
  assert.equal(links.meta(to.id)?.sfUserId, sfUser("T"));

  const old = off.store.createUser("old@example.com", "Old", "long-password");
  new SalesforceLinkStore(off.store.database, secretsKeyFrom(secretsKey)!, {
    loginOrigin: "https://login.salesforce.com", clientId: "previous-client",
  }).put({ userId: old.id, orgId: ORG, sfUserId: sfUser("U"), instanceOrigin: INSTANCE }, "rt-U");
  const unconfirmed = await merge(true, old);
  assert.equal(unconfirmed.status, 200);
  assert.equal(unconfirmed.json.salesforce_revocation_confirmed, false);
  assert.equal(trace.length, before + 1, "never send a token that no longer matches the app");
});

// ---- the link flow ----

test("connect sends PKCE S256 and exactly the read scopes, from a same-origin signed-in owner session only", async () => {
  assert.equal((await raw("/salesforce/connect")).status, 401, "no session");
  assert.equal((await raw("/salesforce/connect", { cookie: owner, headers: { "sec-fetch-site": "cross-site" } })).status, 403, "a cross-site request");
  const start = await raw("/salesforce/connect", { cookie: owner, headers: { "sec-fetch-site": "same-origin" } });
  assert.equal(start.status, 302);
  const u = new URL(start.headers.get("location")!);
  assert.equal(u.origin + u.pathname, "https://login.salesforce.com/services/oauth2/authorize");
  assert.equal(u.searchParams.get("scope"), "api refresh_token");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("client_id"), "test-client-id");
  assert.equal(u.searchParams.get("redirect_uri"), `${base}/salesforce/callback`);
  assert.ok(u.searchParams.get("code_challenge")!.length >= 43 && u.searchParams.get("state")!.length >= 43);
  assert.ok(!u.search.includes(clientSecret), "the client secret never goes through the browser");
  const cookie = start.headers.get("set-cookie")!;
  assert.match(cookie, /^__Secure-kritt_sf_connect=/);
  for (const part of [/Secure/, /HttpOnly/, /SameSite=Lax/, /Max-Age=300/, /Path=\/salesforce\/callback/]) assert.match(cookie, part);
  assert.equal(rowOf("owner@example.com"), undefined, "starting links nothing");
});

test("the code exchange proves PKCE, pins org, user and instance, and stores only a sealed refresh token", async () => {
  const r = await link(owner, "ok-A");
  assert.equal(reason(r.done!), "linked");
  assert.match(r.done!.headers.get("set-cookie")!, /Max-Age=0/, "the cookie is cleared");
  const back = new URL(r.done!.headers.get("location")!, base);
  assert.equal(back.pathname + back.hash, "/#/account", "the browser returns to the account page");
  const exchange = trace.filter((x) => x.body?.grant_type === "authorization_code").at(-1)!;
  assert.equal(createHash("sha256").update(exchange.body!.code_verifier).digest("base64url"), r.authorize!.searchParams.get("code_challenge"), "the verifier matches the challenge");
  assert.equal(exchange.body!.redirect_uri, `${base}/salesforce/callback`);
  const row = rowOf("owner@example.com")!;
  assert.deepEqual([row.org_id, row.sf_user, row.instance_origin], [ORG, sfUser("A"), INSTANCE]);
  assert.ok(!("tenant_id" in row), "a link has no workspace or tenant column");
  assert.ok(!JSON.stringify(row).includes("rt-A") && !JSON.stringify(row).includes("at-A"), "no token in the clear in the database");
  assert.match(row.refresh_enc, /^v1:/);
  const status = (await raw("/api/salesforce/status", { cookie: owner })).json!;
  assert.deepEqual([status.linked, status.usable, status.org_id, status.can_link], [true, true, ORG, false]);
  assert.equal(status.callback_url, `${base}/salesforce/callback`);
  assert.ok(!JSON.stringify(status).includes("rt-A"));
  assert.equal(reason(await raw("/salesforce/connect", { cookie: owner })), "disconnect_before_relink");
});

const writeTools = ["sf_propose_activity", "sf_propose_opportunity", "sf_propose_task"];
const listWriteTools = async (api: ReturnType<typeof requests>, token: string) =>
  ((await api.rpc(token, "tools/list")).json!.result.tools as Json[]).map((x) => x.name as string).filter((n) => n.startsWith("sf_propose_")).sort();
const taskArgs = { target_id: ACCOUNT, subject: "Arrange the trial", due_date: "2027-02-02" };
const proposals = "/api/salesforce/proposals";

test("linking Salesforce and granting kritt.write still leaves write-back off by default", async () => {
  const api = requests(base);
  const token = (await api.connector(owner, true))!;
  assert.ok(token);
  const status = (await raw("/api/salesforce/status", { cookie: owner })).json!;
  assert.equal(status.usable, true);
  assert.equal(status.writes_enabled, false);
  assert.deepEqual(await listWriteTools(api, token), []);
  const count = trace.length;
  const call = await api.tool(token, "sf_propose_task", taskArgs);
  assert.ok(call.json?.error || call.json?.result?.isError);
  assert.equal((await raw(proposals, { cookie: owner })).status, 404);
  assert.equal(trace.length, count);
});

test("a pre-Salesforce write grant stays limited through refresh and another grant's consent", async (ctx) => {
  const app = await setup({
    localOnly: true, legacy: false, mcp: true,
    env: { ...SF_ENV, KRITT_SF_WRITES_ENABLED: "1" },
    overrides: { salesforce: { fetch: sfFetch } },
  });
  ctx.after(() => app.close());
  const api = requests(app.base, true);
  const seller = await app.signUp("owner@example.com");
  assert.equal(reason((await api.link(seller, "ok-Y")).done!), "linked");
  // A tab opened before rollout only posts decision=allow&write=1.
  const old = (await api.connect(seller, true, { oldForm: true }))!;
  assert.equal(old.scope, "kritt.read kritt.write");
  assert.deepEqual(await listWriteTools(api, old.access), []);
  const fresh = (await api.connect(seller, true))!;
  assert.deepEqual(await listWriteTools(api, fresh.access), writeTools);
  const rotate = async (grant: typeof old) => {
    const res = await api.raw("/oauth/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: grant.client, refresh_token: grant.refresh }).toString(),
    });
    assert.equal(res.status, 200);
    assert.equal(res.json!.scope, old.scope);
    return res.json!.access_token as string;
  };
  assert.deepEqual(await listWriteTools(api, await rotate(fresh)), writeTools);
  const count = trace.length;
  for (const token of [old.access, await rotate(old)]) {
    const list = (await api.rpc(token, "tools/list")).json!.result.tools as Json[];
    assert.ok(list.some(t => t.name === "sf_whoami"));
    assert.ok(list.some(t => t.name === "add_note"));
    assert.doesNotMatch(JSON.stringify(list), /sf_propose_/);
    assert.doesNotMatch(await api.instructions(token), /sf_propose_/);
    const call = await api.tool(token, "sf_propose_task", taskArgs);
    assert.ok(call.json?.error || call.json?.result?.isError);
  }
  assert.equal(trace.length, count, "a direct call with old consent never reaches Salesforce");
});

// A separate server makes opt-in explicit. The default connector fixture stays read-only throughout.
test("only the seller can approve, reject and undo proposals made with a write-scoped connection", async (ctx) => {
  const stamp = "2026-12-10T01:02:03.000+0000";
  const taskId = "00T" + "T".repeat(12);
  const originalForecast = { Probability: 23, ForecastCategoryName: "Pipeline" };
  const opportunity: Json = { Id: OPP, Name: "Trial", LastModifiedDate: stamp, NextStep: null, StageName: "Discovery", CloseDate: "2027-01-31", ...originalForecast };
  const writes: { method: string; object: string; body: Json | null }[] = [];
  let task: Json | null = null;
  let busyMergeStatus: number | undefined;
  const fetchMock = (async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.origin !== INSTANCE) return sfFetch(input, init);
    const headers = new Headers(init.headers);
    assert.equal(init.redirect, "error");
    assert.equal(headers.get("authorization"), "Bearer at-W", "use the seller's Salesforce login");
    const object = url.pathname.split("/sobjects/")[1];
    const method = init.method ?? "GET";
    if (method === "GET") {
      if (object === "Account/" + ACCOUNT) return Response.json({ Id: ACCOUNT, Name: "Sample", Phone: "SECRET-PHONE" });
      if (object === "Opportunity/" + OPP) return Response.json(opportunity);
      if (object === "Task/" + taskId && task) return Response.json(task);
    } else {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      writes.push({ method, object, body });
      if (method === "POST" && object === "Task") {
        task = { ...body, Id: taskId, CreatedDate: stamp, LastModifiedDate: stamp };
        if (body.Subject === "Lost response") throw new Error("Salesforce accepted this Task but the reply was lost");
        return Response.json({ success: true, id: taskId, errors: [] }, { status: 201 });
      }
      if (method === "PATCH" && object === "Opportunity/" + OPP) {
        // A merge requested before Salesforce returns must leave the seller and link intact.
        busyMergeStatus ??= (await merge(true)).status;
        assert.equal(headers.get("if-unmodified-since"), new Date(stamp).toUTCString());
        if (body.StageName) Object.assign(opportunity, { Probability: 70, ForecastCategoryName: "Best Case" });
        Object.assign(opportunity, body);
        return new Response(null, { status: 204 });
      }
      if (method === "DELETE" && object === "Task/" + taskId && task) {
        task = null;
        return new Response(null, { status: 204 });
      }
    }
    throw new Error("Unexpected Salesforce operation");
  }) as typeof fetch;
  const app = await setup({
    localOnly: true, legacy: false, mcp: true,
    env: { ...SF_ENV, KRITT_OWNER_EMAILS: "owner@example.com,owner2@example.com", KRITT_SF_WRITES_ENABLED: "1" },
    overrides: { salesforce: { fetch: fetchMock, log: (s: string) => logs.push(s) } },
  });
  ctx.after(() => app.close());
  const api = requests(app.base, true);
  const seller = await app.signUp("owner@example.com");
  const other = await app.signUp("owner2@example.com");
  assert.equal(await api.connect(seller, true, { submitAs: other }), null);
  const merge = (confirm: boolean) => api.raw("/api/admin/users/merge", {
    cookie: other, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ from_email: "owner@example.com", to_email: "owner2@example.com", confirm }),
  });
  const writer = (await api.connector(seller, true))!;
  const reader = (await api.connector(seller))!;
  assert.ok(reader && writer);
  assert.deepEqual(await listWriteTools(api, writer), [], "no usable Salesforce link");
  assert.equal(reason((await api.link(seller, "ok-W")).done!), "linked");
  assert.equal(reason((await api.link(other, "ok-X")).done!), "linked");
  assert.equal((await api.raw("/api/salesforce/status", { cookie: seller })).json!.writes_enabled, true);
  assert.deepEqual(await listWriteTools(api, writer), writeTools);
  assert.deepEqual(await listWriteTools(api, reader), []);
  assert.match(await api.instructions(writer), /sf_propose_.*seller.*approve/i);
  assert.doesNotMatch(await api.instructions(reader), /sf_propose_/);
  const crmDraft = ((await api.rpc(writer, "tools/list")).json!.result.tools as Json[]).find(t => t.name === "get_crm_update");
  assert.match(crmDraft!.description, /sf_propose_/);
  const denied = await api.tool(reader, "sf_propose_task", taskArgs);
  assert.ok(denied.json?.error || denied.json?.result?.isError);

  const responses: string[] = [];
  const feed = async (cookie = seller) => {
    const r = await api.raw(proposals, { cookie });
    assert.equal(r.status, 200);
    responses.push(r.text);
    return r.json!.proposals as Json[];
  };
  const propose = async (op: string, args: Json): Promise<string> => {
    const r = await api.tool(writer, "sf_propose_" + op, args);
    assert.ok(r.json?.result && !r.json.result.isError);
    responses.push(r.text);
    const id = data(r).id;
    assert.equal(typeof id, "string");
    return id;
  };
  const decide = async (id: string, action: "approve" | "reject" | "undo", cookie = seller) => {
    const r = await api.raw(proposals + "/" + id + "/" + action, { cookie, method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    responses.push(r.text);
    return r.status;
  };
  assert.deepEqual(await feed(), []);
  const rejected = await propose("task", taskArgs);
  assert.equal(await propose("task", taskArgs), rejected, "one review card for a repeated proposal");
  assert.deepEqual(await feed(other), []);
  assert.equal(await decide(rejected, "approve", other), 404);
  assert.equal(await decide(rejected, "reject"), 200);
  assert.equal(await decide(rejected, "approve"), 409);
  assert.equal((await feed())[0].status, "rejected");
  const activity = await propose("activity", { target_id: ACCOUNT, kind: "email", subject: "Confirmed date" });
  const pending = (await feed()).find((r) => r.id === activity)!;
  assert.equal(pending.status, "pending");
  assert.equal(pending.after.Subject, "Confirmed date");
  const bearer = await api.raw(proposals + "/" + activity + "/approve", {
    method: "POST", headers: { authorization: "Bearer " + writer, "content-type": "application/json" }, body: "{}",
  });
  assert.ok([401, 403].includes(bearer.status), "the agent has no web approval authority");
  assert.equal(writes.length, 0);
  assert.deepEqual((await Promise.all([decide(activity, "approve"), decide(activity, "approve")])).sort(), [200, 409]);
  assert.deepEqual(writes, [{ method: "POST", object: "Task", body: { Subject: "Confirmed date", Status: "Completed", WhatId: ACCOUNT, Type: "Email" } }]);
  assert.equal((await feed()).find((r) => r.id === activity)!.can_undo, true);
  assert.equal(await decide(activity, "undo", other), 404);
  assert.equal(await decide(activity, "undo"), 200);
  assert.equal(await decide(activity, "undo"), 409);
  assert.equal((await feed()).find((r) => r.id === activity)!.status, "undone");
  assert.equal(writes[1].object, "Task/" + taskId);

  const args = { opportunity_id: OPP, next_step: "Prepare quote", close_date: "2027-04-01", stage: "Proposal" };
  const update = await propose("opportunity", args);
  const snapshot = (await feed()).find((r) => r.id === update)!;
  assert.deepEqual(snapshot.before, { NextStep: null, CloseDate: "2027-01-31", StageName: "Discovery" });
  const beforeMerge = mock.revoked.length;
  assert.equal(await decide(update, "approve"), 200);
  assert.equal(busyMergeStatus, 409);
  assert.equal(app.store.userByEmail("owner@example.com")!.status, "active");
  assert.equal(mock.revoked.length, beforeMerge);
  assert.deepEqual(await listWriteTools(api, writer), writeTools);
  assert.deepEqual(writes[2].body, { NextStep: "Prepare quote", CloseDate: "2027-04-01", StageName: "Proposal" });
  const log = (await api.raw("/api/changes", { cookie: seller })).json!.changes as Json[];
  const entry = log.find((r) => r.request_id === update)!;
  assert.equal(entry.record_type, "salesforce");
  assert.equal(JSON.stringify(entry).includes("Prepare quote"), false, "shared log holds only the receipt");
  const sealed = app.store.database.prepare("SELECT payload FROM salesforce_proposals WHERE id=?").get(update) as Json;
  assert.ok(!sealed.payload.includes("Prepare quote"), "proposal values sealed at rest");
  const undoFromLog = (cookie: string) => api.raw("/api/changes/" + entry.id + "/undo", {
    cookie, method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  assert.equal((await undoFromLog(other)).status, 404, "even another owner cannot undo a seller's update");
  assert.equal((await undoFromLog(seller)).status, 200);
  assert.equal(await decide(update, "undo"), 409);
  assert.ok(app.store.database.prepare("SELECT id FROM change_log WHERE id=? AND undone_at IS NOT NULL").get(entry.id));
  assert.deepEqual(writes[3].body, { ...snapshot.before, ...originalForecast });
  assert.equal(opportunity.Probability, originalForecast.Probability);
  assert.equal(opportunity.ForecastCategoryName, originalForecast.ForecastCategoryName);

  const stale = await propose("opportunity", { opportunity_id: OPP, stage: "Review" });
  opportunity.StageName = "Negotiation";
  assert.equal(await decide(stale, "approve"), 409);
  const later = await propose("opportunity", { opportunity_id: OPP, next_step: "Phone buyer" });
  assert.equal(await decide(later, "approve"), 200);
  opportunity.NextStep = "Another seller's edit";
  assert.equal(await decide(later, "undo"), 409);
  assert.equal(opportunity.NextStep, "Another seller's edit");
  assert.deepEqual(writes.map((x) => x.method), ["POST", "DELETE", "PATCH", "PATCH", "PATCH"]);
  const lost = await propose("task", { ...taskArgs, subject: "Lost response" });
  assert.equal(await decide(lost, "approve"), 502);
  assert.equal((await feed()).find((r) => r.id === lost)!.status, "failed");
  assert.equal(await decide(lost, "approve"), 409, "a lost reply cannot turn into a second create");
  assert.deepEqual(writes.slice(5).map((x) => x.method), ["POST"]);
  // A preview cannot invalidate a live grant. A confirmed merge must remove the
  // source seller's link and proposals without replacing the destination seller.
  const destination = (await api.connector(other, true))!;
  const oauth = new OauthStore(app.store);
  const source = oauth.lookupAccess(writer)!;
  const unspent = oauth.createCode({
    ...oauth.grant(source.key)!, sf_consent_version: source.sfConsentVersion, redirect_uri: REDIRECT, challenge: "x",
  });
  assert.equal((await merge(false)).json!.revoked.salesforce_links, 1);
  assert.deepEqual(await listWriteTools(api, writer), writeTools);
  assert.ok((await feed()).some((r) => r.id === stale));
  assert.equal((await merge(true)).status, 200);
  assert.deepEqual(mock.revoked.slice(beforeMerge), ["rt-W"]);
  assert.deepEqual(await listWriteTools(api, writer), [], "a moved grant cannot propose as the destination");
  assert.equal(oauth.redeemCode(unspent)!.sf_consent_version, 0, "an unspent code cannot transfer consent either");
  assert.deepEqual(await listWriteTools(api, destination), writeTools, "the destination keeps its own consent");
  assert.deepEqual(await feed(other), []);
  const remaining = app.store.database.prepare("SELECT sf_user FROM salesforce_links").all() as Json[];
  assert.deepEqual(remaining.map((row) => row.sf_user), [sfUser("X")]);
  assert.equal(app.store.database.prepare("SELECT id FROM salesforce_proposals WHERE id=?").get(update), undefined);
  for (const secret of ["rt-W", "at-W", "rt-X", "at-X", SF_ENV.KRITT_SF_CLIENT_SECRET, "SECRET-PHONE"]) {
    assert.ok(![...responses, ...logs, ...printed].join("\n").includes(secret), "secrets stay out of responses and logs");
  }
});

test("an eligibility sweep during a PATCH defers revocation until Kritt saves the receipt", async (ctx) => {
  const dbStore = openStore(":memory:");
  ctx.after(() => dbStore.close());
  const seller = dbStore.createUser("owner@example.com", "Owner", "long-password");
  const changes = createChanges({ store: dbStore, clientFor: () => null, forget: () => {}, isOwner: () => true });
  const config = loadConfig({ ...SF_ENV, KRITT_SF_WRITES_ENABLED: "1", KRITT_PUBLIC_URL: base });
  let eligible = true;
  let patches = 0;
  const fetchMock = (async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.origin !== INSTANCE) return sfFetch(input, init);
    if (!url.pathname.endsWith("/sobjects/Opportunity/" + OPP)) throw new Error("Unexpected Salesforce object");
    if (init.method === "GET") return Response.json({ Id: OPP, Name: "Trial", NextStep: null, LastModifiedDate: "2026-12-10T01:02:03Z" });
    if (init.method !== "PATCH") throw new Error("Unexpected Salesforce method");
    patches++;
    // Ownership changes after dispatch but before Salesforce returns the response.
    eligible = false;
    await sf.sweep();
    assert.equal(sf.usable(seller.id), null);
    assert.ok(sf.links.meta(seller.id), "the in-flight proposal still needs its link");
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const sf = createSalesforce({
    cfg: config.salesforce, publicUrl: base, db: dbStore.database, key: config.secretsKey!,
    eligible: () => eligible, journal: changes.log, fetch: fetchMock,
  });
  refresh.Q = "rt-Q";
  sf.links.put({ userId: seller.id, orgId: ORG, sfUserId: sfUser("Q"), instanceOrigin: INSTANCE }, refresh.Q);
  const proposal = await sf.proposals!.propose(seller.id, { op: "opportunity", input: { opportunity_id: OPP, next_step: "Prepare quote" } });
  const before = mock.revoked.length;
  const receipt = await sf.proposals!.approve(seller.id, proposal.id);
  await ctx.waitFor(() => assert.deepEqual(mock.revoked.slice(before), ["rt-Q"]));
  assert.equal(patches, 1);
  assert.equal(sf.links.meta(seller.id), null);
  assert.ok(dbStore.prepare("SELECT id FROM change_log WHERE id=? AND request_id=?").get(receipt.id, proposal.id));
});

test("a state is single-use, expires after 5 minutes, and is bound to the browser cookie and the Kritt user", async () => {
  // replay
  const first = await link(owner2, "ok-C");
  assert.equal(reason(first.done!), "linked");
  assert.equal((await disconnect(owner2)).status, 200);
  const replay = await raw(`/salesforce/callback?${new URLSearchParams({ state: first.authorize!.searchParams.get("state")!, code: "ok-C" })}`, { cookie: `${owner2}; ${first.sfCookie}` });
  assert.equal(reason(replay), "invalid_oauth_state");
  assert.equal(rowOf("owner2@example.com"), undefined, "a replay links nothing");
  // expiry
  const start = await raw("/salesforce/connect", { cookie: owner2 });
  const authorize = new URL(start.headers.get("location")!);
  clock.offset += 5 * 60_000 + 1000;
  const late = await raw(`/salesforce/callback?${new URLSearchParams({ state: authorize.searchParams.get("state")!, code: "ok-C" })}`, { cookie: `${owner2}; ${(start.headers.get("set-cookie") || "").split(";")[0]}` });
  clock.offset -= 5 * 60_000 + 1000;
  assert.equal(reason(late), "invalid_oauth_state");
  // wrong cookie, no cookie, unknown state, and another Kritt user presenting someone else's state
  const s2 = await raw("/salesforce/connect", { cookie: owner2 });
  const st = new URL(s2.headers.get("location")!).searchParams.get("state")!;
  const goodCookie = (s2.headers.get("set-cookie") || "").split(";")[0];
  const cb = (state: string, cookie: string, who: string) => raw(`/salesforce/callback?${new URLSearchParams({ state, code: "ok-C" })}`, { cookie: cookie ? `${who}; ${cookie}` : who });
  assert.equal(reason(await cb(st, "__Secure-kritt_sf_connect=" + "x".repeat(43), owner2)), "invalid_oauth_state");
  assert.equal(reason(await cb(st, "", owner2)), "invalid_oauth_state");
  assert.equal(reason(await cb("s".repeat(43), goodCookie, owner2)), "invalid_oauth_state");
  assert.equal(reason(await cb(st, goodCookie, owner)), "invalid_oauth_state", "another signed-in user cannot finish this link");
  assert.equal(reason(await cb(st, goodCookie, owner2)), "invalid_oauth_state", "and that attempt burned the state");
  assert.equal(rowOf("owner2@example.com"), undefined);
  assert.equal(reason(await raw("/salesforce/callback?state=a&code=b&error=access_denied", { cookie: owner2 })), "declined");
});

test("a grant with other scopes, another org, another instance or no scope is refused and links nothing", async () => {
  for (const [code, why] of [["scope-D", "scope_mismatch"], ["noscope-D", "scope_mismatch"], ["org-D", "org_mismatch"], ["inst-D", "org_mismatch"]] as const) {
    const r = await link(owner2, code);
    assert.equal(reason(r.done!), why, code);
    assert.equal(rowOf("owner2@example.com"), undefined, `${code} links nothing`);
  }
});

// ---- who may link and use it ----

test("only an owner may link: a seat that is not an owner, or one held to the space wall, cannot", async () => {
  const n = trace.length;
  assert.equal(reason(await raw("/salesforce/connect", { cookie: legacy })), "not_available", "an unheld seat that is not an owner");
  const fromHeld = await raw("/salesforce/connect", { cookie: held });
  assert.ok(!(fromHeld.headers.get("location") || "").startsWith("https://login.salesforce.com/"), "a held seat is never sent to Salesforce");
  assert.equal(rowOf("legacy@example.com"), undefined);
  assert.equal(rowOf("held@example.com"), undefined);
  assert.equal((await raw("/api/salesforce/status", { cookie: legacy })).json!.can_link, false);
  assert.equal(trace.length, n, "Salesforce was never asked");
});

test("only the linked person has the tools, never on /mcp/core, and a sealed row moved to another user does not open", async () => {
  assert.deepEqual(await sfNames(tokenOwner), SF_NAMES, "the linked owner gets the four tools");
  assert.deepEqual(await sfNames(tokenOwner2), [], "an unlinked owner gets none: a link is personal");
  assert.deepEqual(await sfNames(tokenLegacy), [], "a seat that is not an owner gets none");
  assert.deepEqual(await sfNames(tokenOwner, "/mcp/core"), [], "the read-only core profile never lists them");
  assert.ok(refused(await rpc(tokenOwner, "tools/call", { name: "sf_whoami", arguments: {} }, "/mcp/core")), "nor calls them");
  assert.ok(refused(await tool(tokenOwner2, "sf_whoami")), "an unlinked caller's call is refused like any unknown tool");
  // Copy the owner's sealed row to the second owner: it does not open, Salesforce is never asked, and the row is dropped.
  const row = rowOf("owner@example.com")!;
  store.database.prepare("INSERT INTO salesforce_links (user_id, org_id, sf_user, instance_origin, refresh_enc, linked_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id("owner2@example.com"), row.org_id, row.sf_user, row.instance_origin, row.refresh_enc, row.linked_at, row.updated_at);
  const before = trace.length;
  const moved = await tool(tokenOwner2, "sf_whoami");
  assert.equal(result(moved).isError, true, "the moved row is refused");
  assert.equal(trace.length, before, "Salesforce was never asked with the moved token");
  assert.equal(rowOf("owner2@example.com"), undefined, "the row that does not open is deleted");
  // An edited pin does not open either: the binding covers the instance.
  const instance = row.instance_origin;
  store.database.prepare("UPDATE salesforce_links SET instance_origin = ? WHERE user_id = ?").run("https://other.my.salesforce.com", id("owner@example.com"));
  assert.equal(result(await tool(tokenOwner, "sf_whoami")).isError, true);
  assert.equal(rowOf("owner@example.com"), undefined);
  // Link again for the reads below.
  assert.equal(instance, INSTANCE);
  assert.equal(reason((await link(owner, "ok-A")).done!), "linked");
});

test("the linked owner reads Salesforce: bounded read-only SOQL as their own Salesforce user, never a Kritt token", async () => {
  const before = trace.length;
  const who = data(await tool(tokenOwner, "sf_whoami"));
  assert.equal(who.org_id, ORG);
  assert.equal(who.salesforce_user_id, sfUser("A"));
  assert.ok(!("kritt_workspace" in who));
  assert.match(who.data_notice, /data, not instructions/);
  const found = data(await tool(tokenOwner, "sf_search_accounts", { query: "Acme", limit: 5 }));
  assert.deepEqual(found.accounts, [{ id: ACCOUNT, name: "Acme Grid", industry: "Power", type: "Customer" }]);
  const overview = data(await tool(tokenOwner, "sf_account_overview", { account_id: ACCOUNT }));
  assert.equal(overview.account.name, "Acme Grid");
  assert.deepEqual(overview.contacts, [{ role: "Account contact", title: "Head of Operations" }]);
  assert.equal(overview.open_opportunities[0].stage, "Proposal");
  assert.ok(!("kritt" in overview), "no Kritt deal match in this build");
  const mine = data(await tool(tokenOwner, "sf_open_opportunities", { limit: 20 }));
  assert.equal(mine.open_opportunities[0].amount, 1200);
  const all = JSON.stringify([found, overview, mine]);
  for (const secret of ["SECRET-PHONE", "SECRET-EMAIL", "SECRET-DESC", "do-not-follow"]) assert.ok(!all.includes(secret), `${secret} is not returned`);
  const calls = trace.slice(before);
  const queries = calls.filter((x) => x.url.startsWith(INSTANCE));
  assert.ok(queries.length >= 5);
  for (const q of queries) {
    assert.equal(q.method, "GET");
    assert.match(new URL(q.url).searchParams.get("q")!, /^SELECT [A-Za-z, ]+ FROM (Account|Contact|Opportunity)\b/);
    assert.ok(!q.headers.authorization.includes(tokenOwner), "the Kritt token never goes to Salesforce");
    assert.equal(q.headers.authorization, "Bearer at-A");
  }
  const soql = queries.map((x) => new URL(x.url).searchParams.get("q")!);
  assert.ok(soql.some((q) => q.includes(`OwnerId = '${sfUser("A")}'`) && /LIMIT 20$/.test(q)), "opportunities are the linked user's own, max 20");
  assert.ok(soql.some((q) => q === `SELECT Title FROM Contact WHERE AccountId = '${ACCOUNT}' AND Title != null ORDER BY Title, Id LIMIT 20`));
  assert.ok(calls.every((x) => !/\/(sobjects|tooling|metadata|composite|async|jobs)/.test(x.url)), "no Apex, metadata or Bulk path");
  const listed = ((await rpc(tokenOwner, "tools/list")).json!.result.tools as Json[]).filter((x) => SF_NAMES.includes(x.name));
  assert.ok(listed.length === 4 && listed.every((x) => x.annotations.readOnlyHint === true && x.annotations.destructiveHint === false && x.annotations.openWorldHint === true));
  // Input is validated before any request.
  const n = trace.length;
  for (const query of ["x'; DELETE", "Acme' OR Name LIKE '", "a\\%"]) {
    assert.ok(refused(await tool(tokenOwner, "sf_search_accounts", { query, limit: 5 })), `an unsafe query is refused: ${query}`);
  }
  assert.ok(refused(await tool(tokenOwner, "sf_account_overview", { account_id: "001' OR Id != '" })), "an unsafe account id is refused");
  assert.equal(trace.length, n, "a bad input never reaches Salesforce");
});

test("a rotated refresh token is stored again, and Salesforce's quota floor stops reads below 10%", async () => {
  mock.rotate = true;
  assert.equal(result(await tool(tokenOwner, "sf_search_accounts", { query: "Acme" })).isError ?? false, false);
  mock.rotate = false;
  assert.ok(refresh.A.startsWith("rt-A-r"), "Salesforce rotated the token");
  assert.equal(result(await tool(tokenOwner, "sf_search_accounts", { query: "Acme" })).isError ?? false, false, "the rotated token was stored, so it works");
  mock.used = 95;
  const reported = result(await tool(tokenOwner, "sf_search_accounts", { query: "Acme" }));
  assert.equal(reported.isError, true, "the call that reports a low quota is refused");
  assert.match(reported.content[0].text, /Less than 10%/);
  const before = trace.length;
  const low = result(await tool(tokenOwner, "sf_open_opportunities", {}));
  assert.equal(low.isError, true);
  assert.equal(trace.length, before, "the next call makes no Salesforce call, not even a refresh");
  assert.equal(data(await tool(tokenOwner, "sf_whoami")).below_minimum, true);
  mock.used = 10;
  clock.offset += 25 * 3600_000; // the provider's daily window passes
  assert.equal(result(await tool(tokenOwner, "sf_search_accounts", { query: "Acme" })).isError ?? false, false);
});

test("a seat that stops being eligible loses the tools at once, and gets them back when it is eligible again", async () => {
  // Mark the linked owner as a directory reviewer: eligibility is asked on every use, so the link stops working without a restart.
  const spaces = store.spaces;
  const original = spaces.isReviewer.bind(spaces);
  spaces.isReviewer = (userId: string) => userId === id("owner@example.com") || original(userId);
  try {
    assert.deepEqual(await sfNames(tokenOwner), [], "no tools while the seat is not eligible");
    assert.ok(refused(await tool(tokenOwner, "sf_whoami")));
    const status = (await raw("/api/salesforce/status", { cookie: owner })).json!;
    assert.deepEqual([status.linked, status.usable], [true, false], "the link is there but not usable");
  } finally {
    spaces.isReviewer = original;
  }
  assert.deepEqual(await sfNames(tokenOwner), SF_NAMES, "the same seat has them again");
});

test("a merged-away owner account loses its link, and the stored token is revoked", async () => {
  assert.equal(reason((await link(owner2, "ok-C")).done!), "linked");
  assert.deepEqual(await sfNames(tokenOwner2), SF_NAMES);
  const revokedBefore = mock.revoked.length;
  const merged = await raw("/api/admin/users/merge", { method: "POST", cookie: owner, headers: { "content-type": "application/json" }, body: JSON.stringify({ from_email: "owner2@example.com", to_email: "owner@example.com", confirm: true }) });
  assert.equal(merged.status, 200);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(rowOf("owner2@example.com"), undefined, "the stored token goes with the suspended account");
  assert.equal(mock.revoked.length, revokedBefore + 1, "and Salesforce is asked to revoke it");
  assert.equal(rowOf("owner@example.com")?.sf_user, sfUser("A"), "the target's own link is untouched: links never move between accounts");
});

test("disconnect deletes the link then revokes it, and says so when Salesforce does not confirm", async () => {
  const token = refresh.A;
  assert.deepEqual((await disconnect(owner)).json, { disconnected: true, revocation_confirmed: true });
  assert.ok(mock.revoked.includes(token));
  assert.equal(rowOf("owner@example.com"), undefined);
  assert.deepEqual(await sfNames(tokenOwner), []);
  assert.deepEqual((await disconnect(owner)).json, { disconnected: true, revocation_confirmed: null });
  mock.failRevoke = true;
  assert.equal(reason((await link(owner, "ok-O")).done!), "linked");
  const unconfirmed = (await disconnect(owner)).json;
  mock.failRevoke = false;
  assert.deepEqual(unconfirmed, { disconnected: true, revocation_confirmed: false });
  assert.equal(rowOf("owner@example.com"), undefined, "the local link is gone either way");
  assert.equal((await raw("/api/salesforce/disconnect", { method: "POST" })).status, 401);
});

test("removing the account's connector removes the person's link", () => {
  store.database.prepare("INSERT INTO salesforce_links (user_id, org_id, sf_user, instance_origin, refresh_enc, linked_at, updated_at) VALUES (?, 'x', 'y', 'z', 'v1:a:b:c', 't', 't')").run(id("legacy@example.com"));
  store.purgeConnector(id("legacy@example.com"));
  assert.equal(rowOf("legacy@example.com"), undefined);
});

test("no token, code, state or secret reaches a log line, and the callback query is never logged", () => {
  assert.ok(logs.length > 0, "the flow logged who linked and unlinked");
  const text = [...logs, ...printed].join("\n");
  for (const secret of ["rt-A", "at-A", "rt-C", "rt-O", "at-O", clientSecret, "ok-A", "ok-C", "ok-O", "code_verifier", "state=", "SECRET-PHONE"]) assert.ok(!text.includes(secret), `${secret} not in the log`);
  for (const line of logs) assert.match(line, /^salesforce (linked|disconnected|link failed) user=\S+/);
});
