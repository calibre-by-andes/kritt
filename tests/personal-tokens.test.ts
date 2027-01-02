// a token made without a bot (POST /api/tokens, bot_id NULL) is the person on every route, with no lane or workspace.
// KRITT_PERSONAL_TOKENS=refuse retires such tokens on the API, /mcp and the live socket, and stops new ones being made.
// Default ("allow") keeps today's behaviour, so the code can ship first and the switch is a separate, reversible env change.
// a typo or unknown switch value is treated as refuse (fail closed). Refusals are logged with id, label and route, never the token value.
// The live socket close reason is generic (the same as an unknown token).
import assert from "node:assert/strict";
import test from "node:test";
import WebSocket from "ws";
import { setup } from "./bot-fixture.ts";
import { loadConfig } from "../src/config.ts";
import { parsePersonalTokens, PERSONAL_TOKEN_SOCKET_REFUSAL, requestRoute } from "../src/personal-tokens.ts";

const SERVICE = "svc-" + "z".repeat(40);
const svcEnv = { KRITT_SERVICE_TOKEN: SERVICE, KRITT_SERVICE_OWNER: "owner@example.com" };

const liveClose = (base: string, token: string) => new Promise<{ code: number; reason: string }>((resolve, reject) => {
  const ws = new WebSocket(`${base.replace("http", "ws")}/api/live?session=none&token=${encodeURIComponent(token)}`);
  const timer = setTimeout(() => { ws.terminate(); reject(new Error("live socket did not close")); }, 4000);
  ws.on("close", (code, reasonBuf) => { clearTimeout(timer); resolve({ code, reason: String(reasonBuf || "") }); });
  ws.on("error", () => {});
});

const captureWarns = async <T>(fn: () => Promise<T> | T): Promise<{ result: T; warns: string[] }> => {
  const warns: string[] = [];
  const orig = console.warn;
  console.warn = (...args: unknown[]) => { warns.push(args.map(String).join(" ")); };
  try {
    return { result: await fn(), warns };
  } finally {
    console.warn = orig;
  }
};

test("parsePersonalTokens: unset and allow stay allow; refuse and any typo fail closed as refuse", () => {
  assert.equal(parsePersonalTokens(undefined), "allow");
  assert.equal(parsePersonalTokens(""), "allow");
  assert.equal(parsePersonalTokens("   "), "allow");
  assert.equal(parsePersonalTokens("allow"), "allow");
  assert.equal(parsePersonalTokens("ALLOW"), "allow");
  assert.equal(parsePersonalTokens(" allow "), "allow");
  assert.equal(parsePersonalTokens("refuse"), "refuse");
  assert.equal(parsePersonalTokens("REFUSE"), "refuse");
  assert.equal(parsePersonalTokens(" refuse "), "refuse");
  assert.equal(parsePersonalTokens("refusse"), "refuse", "a typo must not fall back to allow");
  assert.equal(parsePersonalTokens("deny"), "refuse");
  assert.equal(parsePersonalTokens("1"), "refuse");
  assert.equal(parsePersonalTokens("true"), "refuse");
  assert.equal(loadConfig({ KRITT_PERSONAL_TOKENS: "refusse" }).personalTokens, "refuse");
  assert.equal(loadConfig({}).personalTokens, "allow");
  assert.equal(loadConfig({ KRITT_PERSONAL_TOKENS: "allow" }).personalTokens, "allow");
});

test("requestRoute drops the query string so a token in the URL is never part of the log route", () => {
  assert.equal(requestRoute({ method: "get", url: "/api/live?session=none&token=kritt_secret" }), "GET /api/live");
  assert.equal(requestRoute({ method: "POST", url: "/mcp" }), "POST /mcp");
});

test("default (allow): a personal token still works as the person, on both workspaces (today's behaviour, pinned)", async () => {
  const t = await setup({ env: svcEnv });
  try {
    const owner = await t.signUp("owner@example.com");
    t.addDeal("summit", "Summit deal");
    const made = await t.call(owner, "/api/tokens", "POST", { label: "fleet" });
    assert.equal(made.status, 201);
    const tok = made.json.token as string;
    assert.equal((await t.call(tok, "/api/crm/summit/deals")).status, 200);
    assert.equal((await t.call(tok, "/api/crm/harbor/deals")).status, 200);
    assert.equal((await t.call(tok, "/api/auth/me")).json.user?.email, "owner@example.com");
  } finally { await t.close(); }
});

test("refuse: an existing personal token is refused on the API, /mcp and the live socket; bots, the person and listing/deleting still work", async () => {
  const t = await setup({ env: { ...svcEnv, KRITT_PERSONAL_TOKENS: "refuse" }, mcp: true });
  try {
    const owner2 = await t.signUp("owner@example.com");
    t.addDeal("summit", "Summit deal");
    t.addDeal("harbor", "Harbor deal");
    // A personal token minted directly in this database (as if left over from before the switch).
    const me = (await t.call(owner2, "/api/auth/me")).json.user;
    const left = t.store.createToken(me.id, "fleet-leftover");
    const { warns } = await captureWarns(async () => {
      for (const p of ["/api/crm/summit/deals", "/api/crm/harbor/deals", "/api/boards", "/api/me/export", "/api/tokens"]) {
        const r = await t.call(left.token, p);
        assert.equal(r.status, 401, `${p} -> ${r.status}`);
      }
      assert.equal((await t.call(left.token, "/api/crm/harbor/deals", "POST", { name: "x", stage: "NEW", company_name: "Northwind" })).status, 401, "no write either");
      const au = await t.call(left.token, "/api/auth/me");
      assert.ok(!au.json?.user, "auth/me shows no person for a retired personal token");
      const mcp = await t.call(left.token, "/mcp", "POST", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, { headers: { accept: "application/json, text/event-stream" } });
      assert.equal(mcp.status, 401, "/mcp refuses a personal token");
      const closed = await liveClose(t.base, left.token);
      assert.equal(closed.code, 4401, "live socket closes 4401");
      assert.equal(closed.reason, PERSONAL_TOKEN_SOCKET_REFUSAL, "close reason is generic");
      assert.doesNotMatch(closed.reason, /personal|retired|token/i);
    });
    const joined = warns.join("\n");
    assert.ok(warns.some((w) => w.includes(left.id) && w.includes("fleet-leftover") && w.includes("/api/crm/summit/deals")), "API refusal is logged with id, label and route");
    assert.ok(warns.some((w) => w.includes(left.id) && w.includes("/mcp")), "/mcp refusal is logged");
    assert.ok(warns.some((w) => w.includes(left.id) && w.includes("/api/live")), "live-socket refusal is logged");
    assert.equal(joined.includes(left.token), false, "the token value must never appear in the log");
    assert.doesNotMatch(joined, /Authorization|Bearer /i);
    // No new personal tokens.
    assert.equal((await t.call(owner2, "/api/tokens", "POST", { label: "again" })).status, 403);
    // The person (browser session) is untouched, and can still list and delete the leftover token.
    assert.equal((await t.call(owner2, "/api/crm/summit/deals")).status, 200);
    const listed = await t.call(owner2, "/api/tokens");
    assert.equal(listed.status, 200);
    assert.ok(listed.json.tokens.some((x: { id: string }) => x.id === left.id));
    assert.equal((await t.call(owner2, `/api/tokens/${left.id}`, "DELETE")).status, 200);
    // A bot token bound by a locked harbor-only lane keeps working, inside its lane only.
    const b = (await t.call(SERVICE, "/api/service/bots", "POST", { external_id: "seat-a", name: "Seat A" })).json as { bot_id: string; token: string };
    assert.equal((await t.call(owner2, `/api/bots/${b.bot_id}/lane`, "PUT", { lane: { purpose: "test", allowed_actions: ["create_deal"], workspaces: ["harbor"] } })).status, 200);
    assert.equal((await t.call(b.token, "/api/crm/harbor/deals")).status, 200);
    assert.equal((await t.call(b.token, "/api/crm/summit/deals")).status, 403);
  } finally { await t.close(); }
});

test("unknown KRITT_PERSONAL_TOKENS value fails closed: a leftover personal token is refused, not allowed", async () => {
  const t = await setup({ env: { ...svcEnv, KRITT_PERSONAL_TOKENS: "refusse" }, mcp: true });
  try {
    const owner = await t.signUp("owner@example.com");
    const me = (await t.call(owner, "/api/auth/me")).json.user;
    const left = t.store.createToken(me.id, "typo-fleet");
    const { result } = await captureWarns(async () => {
      assert.equal((await t.call(left.token, "/api/crm/harbor/deals")).status, 401);
      assert.equal((await t.call(owner, "/api/tokens", "POST", { label: "again" })).status, 403);
      const closed = await liveClose(t.base, left.token);
      assert.equal(closed.code, 4401);
      assert.equal(closed.reason, PERSONAL_TOKEN_SOCKET_REFUSAL);
      const unknown = await liveClose(t.base, "kritt_this_token_is_not_real_00000000");
      assert.equal(unknown.code, 4401);
      assert.equal(unknown.reason, PERSONAL_TOKEN_SOCKET_REFUSAL, "an unknown token gets the same generic close reason");
      return { closed, unknown };
    });
    void result;
  } finally { await t.close(); }
});

test("account export, account deletion, consent and token management take a browser session, never a token of any kind", async () => {
  const t = await setup({ env: svcEnv });
  try {
    const email = "owner@example.com";
    const owner = await t.signUp(email);
    const lane = (workspaces: string[]) => ({ lane: { purpose: "Account wall test", allowed_actions: ["create_deal"], workspaces } });
    const open = await t.makeBot(owner, "No lane yet");
    const harbor = await t.makeBot(owner, "Harbor only");
    assert.equal((await t.call(owner, `/api/bots/${harbor.id}/lane`, "PUT", lane(["harbor"]))).status, 200);
    const both = await t.makeBot(owner, "Both workspaces");
    assert.equal((await t.call(owner, `/api/bots/${both.id}/lane`, "PUT", lane(["harbor", "summit"]))).status, 200);
    const service = (await t.call(SERVICE, "/api/service/bots", "POST", { external_id: "seat-x", name: "Seat X" })).json as { token: string };
    const personal = (await t.call(owner, "/api/tokens", "POST", { label: "personal" })).json as { id: string; token: string };
    const tokens: [string, string, number][] = [
      ["bot without a lane", open.token, 403],
      ["bot with a harbor lane", harbor.token, 403],
      ["bot with both workspaces", both.token, 403],
      ["service-issued bot", service.token, 403],
      ["personal token", personal.token, 403],
      ["the service token itself", SERVICE, 401],
    ];
    for (const [name, token, status] of tokens) {
      assert.ok(token, name);
      if (status === 403) assert.ok((await t.call(token, "/api/auth/me")).json.user, `${name} is a live token, so the refusal below is the route's own`);
      for (const [method, p, body] of [
        ["GET", "/api/me/export"],
        ["DELETE", "/api/me", { confirm: email }],
        ["POST", "/api/me/consent", { accept: true, version: "old" }],
        ["GET", "/api/tokens"],
        ["POST", "/api/tokens", { label: "more" }],
        ["DELETE", `/api/tokens/${personal.id}`],
      ] as [string, string, unknown?][]) {
        const r = await t.call(token, p, method, body);
        assert.equal(r.status, status, `${name}: ${method} ${p} -> ${r.status}`);
        assert.ok(!r.text.startsWith("PK") && !r.text.includes(email), `${name}: ${method} ${p} returns no account data`);
      }
    }
    // A cookie next to a token does not help the token: the token is the caller.
    const mixed = await fetch(`${t.base}/api/me/export`, { headers: { cookie: owner, authorization: `Bearer ${personal.token}` } });
    assert.equal(mixed.status, 403);
    await mixed.arrayBuffer();
    // Nothing was deleted, and the person in the browser still has all of it.
    assert.ok(t.store.userByEmail(email));
    assert.equal((await t.call(owner, "/api/tokens")).json.tokens.length, 1);
    const own = await fetch(`${t.base}/api/me/export`, { headers: { cookie: owner } });
    assert.equal(own.status, 200);
    assert.equal(Buffer.from(await own.arrayBuffer()).subarray(0, 2).toString(), "PK");
  } finally { await t.close(); }
});
