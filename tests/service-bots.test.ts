// Directory service routes: one shared credential makes bots for directory seats. Off without the env, 401 for any other credential,
// idempotent by external_id with token reissue, and a new bot starts with no locked lane.
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./bot-fixture.ts";

const SERVICE = "svc-" + "x".repeat(40);
const off = await setup();
process.env.KRITT_SERVICE_TOKEN = SERVICE;
process.env.KRITT_SERVICE_OWNER = "owner@example.com";
const t = await setup();
const { call, store } = t;
test.after(async () => { delete process.env.KRITT_SERVICE_TOKEN; delete process.env.KRITT_SERVICE_OWNER; await t.close(); await off.close(); });

const owner = await t.signUp("owner@example.com");
const other = await t.signUp("other@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;
const make = (id: string, name = "Seat Anna", who = SERVICE) => call(who, "/api/service/bots", "POST", { external_id: id, name });

test("the routes are off (404) until KRITT_SERVICE_TOKEN is set", async () => {
  await off.signUp("owner@example.com");
  assert.equal((await off.call(SERVICE, "/api/service/bots", "POST", { external_id: "a", name: "Anna" })).status, 404);
  assert.equal((await off.call(SERVICE, "/api/service/bots")).status, 404);
  assert.equal((await off.call(SERVICE, "/api/service/bots/a/retire", "POST", {})).status, 404);
});

test("only the exact service token works; sessions, user tokens and bot tokens are refused", async () => {
  assert.equal((await make("anna", "Anna", "")).status, 401);
  assert.equal((await make("anna", "Anna", "wrong-" + "x".repeat(40))).status, 401);
  assert.equal((await call(owner, "/api/service/bots", "POST", { external_id: "anna", name: "Anna" })).status, 401, "a session is not the service");
  const personal = (await call(owner, "/api/tokens", "POST", { label: "mine" })).json.token as string;
  assert.equal((await make("anna", "Anna", personal)).status, 401, "a user token is refused");
  const bot = await t.makeBot(owner, "Existing");
  assert.ok([401, 403].includes((await make("anna", "Anna", bot.token)).status), "a bot token is refused");
  assert.ok([401, 403].includes((await call(bot.token, "/api/service/bots")).status));
  assert.equal((await call(other, "/api/service/bots")).status, 401);
  assert.equal(store.bots.list(ownerId).length, 1, "nothing was created");
});

test("create returns a token that reads /api/me and is refused on an enforced write; the bot shows its directory slug", async () => {
  const r = await make("anna", "Seat Anna");
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual([r.json.external_id, r.json.name, r.json.lane_locked, r.json.created], ["anna", "Seat Anna", false, true]);
  assert.match(r.json.token, /^kritt_/);
  const me = await call(r.json.token, "/api/me");
  assert.equal(me.status, 200);
  assert.equal(me.json.bot.id, r.json.bot_id);
  const deal = await call(r.json.token, "/api/crm/summit/deals", "POST", { name: "Nope", stage: "NEW", company_name: "Northwind" });
  assert.deepEqual([deal.status, /Lane not locked yet/.test(deal.json.error)], [403, true]);
  const shown = (await call(owner, "/api/bots")).json.bots.find((b: any) => b.id === r.json.bot_id);
  assert.equal(shown.external_id, "anna");
  const log = t.changes("source = 'service'");
  assert.deepEqual([log.length, log[0].op, log[0].record_id, log[0].user_id], [1, "service_create_bot", r.json.bot_id, ownerId]);
  assert.ok(!JSON.stringify(log).includes(r.json.token), "no token in the log");
});

test("a second call with the same external_id reissues: created false, same bot, old token dead", async () => {
  const first = await make("bert", "Seat Bert");
  const second = await make("bert", "Seat Bert");
  assert.equal(second.status, 200);
  assert.deepEqual([second.json.created, second.json.bot_id], [false, first.json.bot_id]);
  assert.notEqual(second.json.token, first.json.token);
  assert.equal((await call(first.json.token, "/api/me")).status, 401, "the lost token stops working");
  assert.equal((await call(second.json.token, "/api/me")).status, 200);
  assert.equal(store.bots.tokens(first.json.bot_id).length, 1);
  assert.equal(t.changes("op = 'service_reissue_token'").length, 1);
});

test("a token the owner made on the Mandate page survives a reissue", async () => {
  const a = await make("carl", "Seat Carl");
  const mine = (await call(owner, `/api/bots/${a.json.bot_id}/tokens`, "POST", {})).json.token as string;
  await make("carl", "Seat Carl");
  assert.equal((await call(mine, "/api/me")).status, 200);
});

test("list shows directory bots with lane state and no tokens; retire stops the bot", async () => {
  const d = await make("dina", "Seat Dina");
  await call(owner, `/api/bots/${d.json.bot_id}/lane`, "PUT", { lane: { workspaces: ["harbor", "summit"], purpose: "Outreach", allowed_actions: ["create_deal"], max_stage: "PROPOSAL" } });
  const list = await call(SERVICE, "/api/service/bots");
  assert.equal(list.status, 200);
  assert.ok(!JSON.stringify(list.json).includes("kritt_"));
  const row = list.json.bots.find((b: any) => b.external_id === "dina");
  assert.deepEqual([row.bot_id, row.lane_locked, row.lane_version, row.retired], [d.json.bot_id, true, 1, false]);
  assert.equal((await call(SERVICE, "/api/service/bots/dina/retire", "POST", {})).status, 200);
  assert.equal((await call(d.json.token, "/api/me")).status, 401);
  assert.equal((await call(SERVICE, "/api/service/bots/dina/retire", "POST", {})).status, 404, "already retired");
  assert.equal((await call(SERVICE, "/api/service/bots")).json.bots.find((b: any) => b.external_id === "dina").retired, true);
  assert.equal(t.changes("op = 'service_retire_bot'").length, 1);
  const again = await make("dina", "Seat Dina 2");
  assert.deepEqual([again.status, again.json.created], [201, true], "a retired seat can be made again");
});

test("external_id and name are validated", async () => {
  for (const bad of ["", "Anna", "-a", "a_b", "a b", "a".repeat(65), 7 as never]) assert.equal((await make(bad)).status, 400, String(bad));
  assert.equal((await make("ok-1", "x")).status, 400);
  assert.equal((await make("ok-2", "n".repeat(81))).status, 400);
  assert.equal((await make("a".repeat(64), "  Long   id  ")).json.name, "Long id", "name is trimmed");
});
