// Bot identity: a bot token acts as one named bot inside its owner's data. Writes are logged under the bot, the deals and cases it
// creates carry it as owner, and a bot can never make bots, mint tokens, move ownership or delete the account.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openStore } from "../src/store.ts";
import { setup } from "./bot-fixture.ts";

const t = await setup();
const { call, store } = t;
test.after(() => t.close());

const owner = await t.signUp("owner@example.com");
const other = await t.signUp("other@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;
const grok = await t.makeBot(owner, "Grok Outreach");
const tenders = await t.makeBot(owner, "Grok Tenders");
// The lane is enforced on the server, so a bot that works needs a lane that allows it.
await call(owner, `/api/bots/${grok.id}/lane`, "PUT", { lane: { workspaces: ["harbor", "summit"], purpose: "Outreach", allowed_actions: ["create_deal", "add_postit", "upload_prep", "move_stage", "report_activity"], max_stage: "PROPOSAL" } });

test("only a person with a browser session makes bots and tokens; a bot token cannot", async () => {
  assert.equal((await call(grok.token, "/api/bots", "POST", { name: "Sneaky" })).status, 403);
  assert.equal((await call(grok.token, `/api/bots/${grok.id}/tokens`, "POST", {})).status, 403);
  assert.equal((await call(grok.token, "/api/tokens", "POST", { label: "x" })).status, 403);
  assert.equal((await call(grok.token, `/api/bots/${tenders.id}/tokens/${tenders.token_id}`, "DELETE")).status, 403);
  assert.equal((await call(grok.token, "/api/me", "DELETE", { confirm: "owner@example.com" })).status, 403);
  assert.equal((await call("", "/api/bots", "POST", { name: "Anon" })).status, 401);
  assert.equal((await call(owner, "/api/bots", "POST", { name: "x" })).status, 400, "a name of at least two characters");
  assert.equal((await call(owner, "/api/bots", "POST", { name: "grok outreach" })).status, 409, "no two bots with one name");
  const list = (await call(owner, "/api/bots")).json.bots;
  assert.deepEqual(list.map((b: any) => b.name), ["Grok Outreach", "Grok Tenders"]);
  assert.ok(!JSON.stringify(list).includes("kritt_"), "a token is shown once, never listed");
  assert.deepEqual((await call(owner, "/api/tokens")).json.tokens, [], "the personal token list holds no bot tokens");
});

test("writes with a bot token are logged under the bot, including post-its and prep cases", async () => {
  const deal = await call(grok.token, "/api/crm/summit/deals", "POST", { name: "Telvik pilot", stage: "NEW", company_name: "Northwind" });
  assert.equal(deal.status, 201);
  const id = deal.json.id as string;
  const made = t.changes("record_id = ?", id)[0];
  assert.deepEqual([made.source, made.bot_id, made.user_id, made.op], ["bot", grok.id, ownerId, "create_deal"]);

  const moved = await call(grok.token, `/api/crm/summit/deals/${id}`, "PATCH", { stage: "MEETING", confirm: true });
  assert.equal(moved.status, 200);
  const pi = await call(grok.token, `/api/crm/summit/deals/${id}/postits`, "POST", { text: "Send the pack", due: "2027-01-05" });
  assert.equal(pi.status, 201);
  assert.equal(pi.json.postit.bot_id, grok.id);
  await call(grok.token, `/api/crm/summit/deals/${id}/postits/${pi.json.postit.id}`, "PUT", { text: "Send the pack today", due: null });
  await call(grok.token, `/api/crm/summit/deals/${id}/postits/${pi.json.postit.id}`, "DELETE");
  const ops = t.changes("bot_id = ?", grok.id).map((c) => c.op);
  for (const op of ["create_deal", "set_stage", "add_postit", "edit_postit", "discard_postit"]) assert.ok(ops.includes(op), op);
  assert.ok(t.changes("bot_id = ?", grok.id).every((c) => c.source === "bot"));

  const made2 = await call(grok.token, "/api/cases", "POST", { company_name: "Northwind", title: "Prep" });
  assert.equal(made2.status, 201);
  const up = await call(grok.token, `/api/cases/${made2.json.case.id}/notes`, "POST", { text: "Notes from the tender scan", title: "Scan" });
  assert.equal(up.status, 201);
  const caseOps = t.changes("record_type = 'case' AND bot_id = ?", grok.id).map((c) => c.op);
  assert.deepEqual(caseOps, ["create_case", "add_note"]);
  assert.ok(!JSON.stringify(t.changes("op = 'add_note'")).includes("tender scan"), "note text is never logged");
  assert.equal(made2.json.case.owner_bot.id, grok.id);

  const human = await call(owner, "/api/crm/summit/deals", "POST", { name: "Own deal", stage: "NEW", company_name: "Northwind" });
  const mine = t.changes("record_id = ?", human.json.id)[0];
  assert.deepEqual([mine.source, mine.bot_id], ["ui", null], "a person's own write stays a UI write");
});

test("bot-created deals and cases carry the bot as owner; the board shows the chip and filters by it", async () => {
  const board = (await call(owner, "/api/crm/summit/deals")).json;
  const tel = board.deals.find((d: any) => d.name === "Telvik pilot");
  assert.deepEqual([tel.owner_bot.id, tel.owner_bot.name], [grok.id, "Grok Outreach"]);
  assert.equal(board.deals.find((d: any) => d.name === "Own deal").owner_bot, null);
  assert.deepEqual(board.bots.map((b: any) => b.name), ["Grok Outreach", "Grok Tenders"]);

  const only = (await call(owner, `/api/crm/summit/deals?owner=${grok.id}`)).json.deals.map((d: any) => d.name);
  assert.deepEqual(only, ["Telvik pilot"]);
  const mine = (await call(owner, "/api/crm/summit/deals?owner=me")).json.deals.map((d: any) => d.name);
  assert.ok(mine.includes("Own deal") && !mine.includes("Telvik pilot"));
  assert.deepEqual((await call(owner, `/api/crm/summit/deals?owner=${tenders.id}`)).json.deals, []);

  const cases = (await call(owner, "/api/cases")).json.cases;
  assert.equal(cases.find((c: any) => c.title === "Prep").owner_bot.name, "Grok Outreach");
});

test("the person reassigns an owner; a bot cannot, and nobody reaches another person's bot", async () => {
  const board = (await call(owner, "/api/crm/summit/deals")).json;
  const id = board.deals.find((d: any) => d.name === "Telvik pilot").id;
  assert.equal((await call(grok.token, `/api/crm/summit/deals/${id}/owner`, "PUT", { bot_id: tenders.id })).status, 403);
  const moved = await call(owner, `/api/crm/summit/deals/${id}/owner`, "PUT", { bot_id: tenders.id });
  assert.equal(moved.json.owner_bot.name, "Grok Tenders");
  assert.equal((await call(owner, `/api/crm/summit/deals?owner=${tenders.id}`)).json.deals.length, 1);
  assert.equal((await call(other, `/api/crm/summit/deals/${id}/owner`, "PUT", { bot_id: grok.id })).status, 404, "another person's bot is a 404");
  await call(owner, `/api/crm/summit/deals/${id}/owner`, "PUT", { bot_id: null });
  assert.equal((await call(owner, "/api/crm/summit/deals?owner=me")).json.deals.some((d: any) => d.id === id), true);
  await call(owner, `/api/crm/summit/deals/${id}/owner`, "PUT", { bot_id: grok.id });
});

test("cross-user isolation: bots, tokens and owner filters stay with their person", async () => {
  assert.deepEqual((await call(other, "/api/bots")).json.bots, []);
  assert.equal((await call(other, `/api/bots/${grok.id}/tokens`, "POST", {})).status, 404);
  assert.equal((await call(other, `/api/bots/${grok.id}`, "DELETE")).status, 404);
  assert.equal((await call(other, `/api/crm/summit/deals?owner=${grok.id}`)).status, 404, "a stranger's bot id is no filter");
  const theirs = (await call(other, "/api/crm/summit/deals")).json.deals.find((d: any) => d.name === "Telvik pilot");
  assert.deepEqual([theirs.owner_bot.id, theirs.owner_bot.mine], [null, false], "another seller sees that a bot owns it, not which one");
  const otherCase = await call(other, "/api/cases", "POST", { company_name: "Other Co" });
  assert.equal(otherCase.json.case.owner_bot, null);
  assert.equal((await call(other, `/api/cases/${otherCase.json.case.id}/owner`, "PUT", { bot_id: grok.id })).status, 404);
});

test("a retired bot token stops working at once", async () => {
  const extra = await t.makeBot(owner, "Temp bot");
  assert.equal((await call(extra.token, "/api/auth/me")).json.user.email, "owner@example.com");
  assert.equal((await call(owner, `/api/bots/${extra.id}`, "DELETE")).status, 200);
  assert.equal((await call(extra.token, "/api/crm/summit/deals")).status, 401);
  assert.equal((await call(owner, `/api/bots/${extra.id}/tokens/${extra.token_id}`, "DELETE")).status, 404);
});

test("an older change log (source ask or ui only) is rebuilt to hold bot writes and keeps every row", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "kritt-old-")), "old.sqlite");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE change_log (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, workspace TEXT NOT NULL, record_type TEXT NOT NULL, record_id TEXT NOT NULL, op TEXT NOT NULL, before_json TEXT NOT NULL, after_json TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('ask', 'ui')), request_id TEXT, created_at TEXT NOT NULL, undone_at TEXT);
    INSERT INTO change_log VALUES ('c1', 'u1', 'harbor', 'deal', 'd1', 'set_stage', '{}', '{}', 'ui', NULL, '2026-11-01T10:00:00Z', NULL);`);
  old.close();
  const s = openStore(file);
  const rows = s.prepare("SELECT id, source, bot_id FROM change_log").all() as any[];
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ id: "c1", source: "ui", bot_id: null }]);
  s.prepare("INSERT INTO change_log (id, user_id, workspace, record_type, record_id, op, before_json, after_json, source, created_at, bot_id) VALUES ('c2', 'u1', 'harbor', 'deal', 'd1', 'x', '{}', '{}', 'bot', '2026-11-02T10:00:00Z', 'bot_1')").run();
  assert.equal((s.prepare("SELECT COUNT(*) AS n FROM change_log").get() as any).n, 2);
  s.close();
});
