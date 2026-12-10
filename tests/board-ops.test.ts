// Board operations on the Deals board: new deal, rename, stage move and rollback, delete to Twenty's trash, and the post-it store and routes.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { parsePostit, POSTIT_LIVE_MAX } from "../src/postit-store.ts";
import { sortPostits, splitPostits } from "../web/postit-sort.js";
import { DatabaseSync } from "node:sqlite";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { openStore } from "../src/store.ts";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-board-ops-")), name);
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const env = (db: string) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
});
const app = createApp(loadConfig(env(tmp("b.sqlite"))));
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await harbor.close(); await summit.close(); });

async function signUp(email: string) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, p: string, method = "GET", body?: unknown) {
  const r = await fetch(base + p, { method, headers: { cookie, ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

const co = randomUUID(), dealA = randomUUID(), dealOther = randomUUID();
summit.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
summit.data.opportunities.push({ id: dealA, name: "Northwind renewal", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co });
harbor.data.opportunities.push({ id: dealOther, name: "Harbor deal", stage: "NEW", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: null });
const seller = await signUp("ops@example.com");
const changeOps = () => (app.store.prepare("SELECT op, record_id, source FROM change_log ORDER BY created_at, rowid").all() as { op: string; record_id: string; source: string }[]);

test("post-it text and day are validated", () => {
  assert.deepEqual(parsePostit({ text: "  Send   the pack ", due: "2026-12-01" }), { text: "Send the pack", due: "2026-12-01" });
  assert.deepEqual(parsePostit({ text: "Call" }), { text: "Call", due: null });
  assert.throws(() => parsePostit({ text: "  " }), /next step/);
  assert.throws(() => parsePostit({ text: "x".repeat(201) }), /under 200/);
  assert.throws(() => parsePostit({ text: "x", due: "2026-02-31" }), /real day/);
  assert.throws(() => parsePostit(null), /next step/);
});

test("post-it store: several live post-its, discarding one keeps the others and history, workspaces stay apart", () => {
  const store = openStore(":memory:");
  const id = randomUUID();
  const a = store.postits.add("summit", id, "u1", { text: "Send pack", due: null });
  const b = store.postits.add("summit", id, "u2", { text: "Book demo", due: "2026-12-01" });
  const c = store.postits.add("summit", id, "u1", { text: "Call legal", due: null });
  assert.deepEqual(store.postits.live("summit", id).map((p) => p.text), ["Send pack", "Book demo", "Call legal"], "position order, oldest first");
  assert.deepEqual([a.position, b.position, c.position], [1, 2, 3]);
  assert.equal(store.postits.liveIn("summit").length, 3);
  assert.equal(store.postits.liveIn("harbor").length, 0, "the other workspace sees nothing");
  assert.deepEqual(store.postits.live("harbor", id), []);
  assert.equal(store.postits.edit("summit", id, a.id, { text: "Send pack v2", due: "2026-11-30" })?.text, "Send pack v2");
  assert.equal(store.postits.edit("harbor", id, a.id, { text: "Wrong ws", due: null }), null, "another workspace cannot edit it");
  assert.equal(store.postits.discard("harbor", id, a.id, "u1"), null, "nor discard it");
  assert.equal(store.postits.discard("summit", id, a.id, "u1")?.text, "Send pack v2");
  assert.deepEqual(store.postits.live("summit", id).map((p) => p.text), ["Book demo", "Call legal"], "the others stay live");
  assert.equal(store.postits.discard("summit", id, a.id, "u1"), null, "already done");
  assert.equal(store.postits.edit("summit", id, a.id, { text: "Revive", due: null }), null, "a done post-it is not edited");
  assert.deepEqual(store.postits.reorder("summit", id, [c.id, b.id]).map((p) => p.text), ["Call legal", "Book demo"]);
  assert.deepEqual(store.postits.reorder("summit", id, [b.id]).map((p) => p.text), ["Book demo", "Call legal"], "unnamed ones follow");
  assert.throws(() => store.postits.reorder("summit", id, [a.id]), /not all live/, "a done post-it is not reordered");
  assert.throws(() => store.postits.reorder("summit", id, [b.id, b.id]), /not all live/);
  assert.deepEqual(store.postits.history("summit", id).map((p) => p.text), ["Send pack v2"]);
  assert.equal(store.postits.countFor("u1").deal_postits, 2, "the post-its u1 wrote count for u1");
  store.postits.deleteFor("u1");
  assert.equal(store.postits.history("summit", id).length, 0);
  assert.deepEqual(store.postits.live("summit", id).map((p) => p.text), ["Book demo"]);
  for (let i = 0; i < POSTIT_LIVE_MAX - 1; i++) store.postits.add("summit", id, "u3", { text: `n${i}`, due: null });
  assert.throws(() => store.postits.add("summit", id, "u3", { text: "too many", due: null }), /at most/);
});

test("post-it order on the card: dated first by day (overdue before later days), then undated by position", () => {
  const mk = (text: string, due: string | null, position: number) => ({ text, due, position, created_at: "2026-11-01T00:00:00Z" });
  const list = [mk("undated 1", null, 1), mk("later", "2099-01-01", 2), mk("overdue", "2020-01-01", 3), mk("undated 2", null, 4), mk("soon", "2099-01-01", 1)];
  assert.deepEqual(sortPostits(list).map((p) => p.text), ["overdue", "soon", "later", "undated 1", "undated 2"]);
  assert.equal(list[0].text, "undated 1", "the input is not reordered");
  const six = sortPostits([...list, mk("undated 3", null, 5)]);
  assert.deepEqual(splitPostits(six, 3, false).shown.map((p) => p.text), ["overdue", "soon", "later"]);
  assert.equal(splitPostits(six, 3, false).hidden, 3);
  assert.deepEqual(splitPostits(six, 3, true), { shown: six, hidden: 0 });
  assert.equal(splitPostits(six.slice(0, 3), 3, false).hidden, 0, "three fit without a +N more");
});

test("migration: a database from the one-post-it version keeps its rows and gains several per deal", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kritt-pi-"));
  const file = path.join(dir, "kritt.db");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE deal_postits (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, opportunity_id TEXT NOT NULL, text TEXT NOT NULL, due TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, done_at TEXT, done_by TEXT);
    CREATE UNIQUE INDEX deal_postits_live ON deal_postits(workspace, opportunity_id) WHERE done_at IS NULL;`);
  const deal = randomUUID();
  const ins = old.prepare("INSERT INTO deal_postits VALUES (?, 'summit', ?, ?, ?, 'u1', ?, ?, ?, ?)");
  ins.run("pi_old1", deal, "Older, done", null, "2026-10-01T00:00:00Z", "2026-10-02T00:00:00Z", "2026-10-02T00:00:00Z", "u1");
  ins.run("pi_old2", deal, "The live one", "2026-12-01", "2026-10-03T00:00:00Z", "2026-10-03T00:00:00Z", null, null);
  old.close();
  const store = openStore(file);
  assert.deepEqual(store.postits.live("summit", deal).map((p) => [p.id, p.text, p.due]), [["pi_old2", "The live one", "2026-12-01"]]);
  assert.deepEqual(store.postits.history("summit", deal).map((p) => p.text), ["Older, done"]);
  store.postits.add("summit", deal, "u1", { text: "A second live one", due: null });
  assert.deepEqual(store.postits.live("summit", deal).map((p) => p.text), ["The live one", "A second live one"], "the unique index is gone");
  assert.equal(openStore(file).postits.live("summit", deal).length, 2, "opening again is safe");
});

test("post-it routes: add several, edit, discard one, history, the No next step filter and the workspace wall", async () => {
  const url = `/api/crm/summit/deals/${dealA}/postits`;
  const one = (await call(seller, url, "POST", { text: "Send the benchmark pack", due: "2026-12-05" }));
  assert.equal(one.status, 201);
  assert.equal(one.json.postit.text, "Send the benchmark pack");
  const two = (await call(seller, url, "POST", { text: "Book the follow-up" })).json.postit;
  const three = (await call(seller, url, "POST", { text: "Ask Anna for the budget owner" })).json.postit;
  assert.notEqual(two.id, one.json.postit.id);
  const edited = await call(seller, `${url}/${two.id}`, "PUT", { text: "Book the follow-up with Anna", due: "2026-12-02" });
  assert.deepEqual([edited.status, edited.json.postit.id, edited.json.postit.text], [200, two.id, "Book the follow-up with Anna"]);
  const list = await call(seller, "/api/crm/summit/postits");
  assert.deepEqual(list.json.postits.map((p: any) => [p.deal_id, p.text]), [[dealA, "Send the benchmark pack"], [dealA, "Book the follow-up with Anna"], [dealA, "Ask Anna for the budget owner"]]);
  assert.deepEqual((await call(seller, "/api/crm/harbor/postits")).json.postits, [], "the other workspace has no post-it");
  assert.equal((await call(seller, `/api/crm/harbor/deals/${dealA}/postits`, "POST", { text: "Wrong workspace" })).status, 404, "a deal id from another workspace is a 404");
  assert.equal((await call(seller, `/api/crm/harbor/deals/${dealA}/postits/${two.id}`, "DELETE")).json.discarded, null, "nor can it discard one");
  assert.equal((await call(seller, url, "POST", { text: "" })).status, 400);
  assert.equal((await call(seller, `${url}/${two.id}`, "PUT", { text: "x", due: "2026-02-31" })).status, 400);
  assert.equal((await call(seller, `${url}/pi_nope`, "PUT", { text: "x" })).status, 404);
  assert.equal((await call(seller, `/api/crm/summit/deals/not-an-id/postits`, "POST", { text: "x" })).status, 400);
  assert.equal((await call("", `/api/crm/summit/postits`)).status, 401);
  const order = await call(seller, `${url}/order`, "PUT", { ids: [three.id, one.json.postit.id] });
  assert.deepEqual(order.json.live.map((p: any) => p.id), [three.id, one.json.postit.id, two.id]);
  assert.equal((await call(seller, `${url}/order`, "PUT", { ids: ["pi_nope"] })).status, 400);
  assert.equal((await call(seller, `${url}/order`, "PUT", {})).status, 400);
  const done = await call(seller, `${url}/${two.id}`, "DELETE");
  assert.equal(done.json.discarded.text, "Book the follow-up with Anna");
  const after = await call(seller, url);
  assert.deepEqual(after.json.live.map((p: any) => p.text), ["Ask Anna for the budget owner", "Send the benchmark pack"], "one discarded, the others stay");
  assert.deepEqual(after.json.history.map((p: any) => p.text), ["Book the follow-up with Anna"]);
  assert.equal((await call(seller, `${url}/${two.id}`, "DELETE")).json.discarded, null);
  // The No next step filter means zero live post-its: a deal with any live post-it is out of it, with none it is in.
  const withLive = new Set((await call(seller, "/api/crm/summit/postits")).json.postits.map((p: any) => p.deal_id));
  assert.ok(withLive.has(dealA));
  for (const p of after.json.live) await call(seller, `${url}/${p.id}`, "DELETE");
  const none = new Set((await call(seller, "/api/crm/summit/postits")).json.postits.map((p: any) => p.deal_id));
  assert.ok(!none.has(dealA), "zero live post-its again");
  assert.equal(summit.writes().length, 0, "post-its never write to Twenty");
});

test("create: finds an existing company, creates a new one, sets stage, amount and close date, and is logged", async () => {
  summit.reset();
  const existing = await call(seller, "/api/crm/summit/deals", "POST", { name: "Northwind expansion", stage: "PROPOSAL", company_name: "northwind", amount: "50000", currency: "usd", close_date: "2027-01-15" });
  assert.equal(existing.status, 201);
  assert.deepEqual([existing.json.stage, existing.json.company.id, existing.json.company_created], ["PROPOSAL", co, false]);
  const row = summit.data.opportunities.find((o) => o.id === existing.json.id)!;
  assert.deepEqual([row.stage, row.closeDate, row.amount.amountMicros, row.amount.currencyCode, row.companyId], ["PROPOSAL", "2027-01-15", 50_000_000_000, "USD", co]);
  assert.ok(summit.calls.every((c) => c.auth === "Bearer summit-key"));
  assert.equal(summit.data.companies.length, 1, "no duplicate company");

  const fresh = await call(seller, "/api/crm/summit/deals", "POST", { name: "Telvik pilot", stage: "NEW", company_name: "Telvik ASA" });
  assert.equal(fresh.status, 201);
  assert.equal(fresh.json.company_created, true);
  assert.ok(summit.data.companies.some((c) => c.name === "Telvik ASA"));
  assert.ok(changeOps().some((c) => c.op === "create_deal" && c.record_id === fresh.json.id && c.source === "ui"));

  const byId = await call(seller, "/api/crm/summit/deals", "POST", { name: "Northwind third", company_id: co });
  assert.equal(byId.status, 201);
  assert.equal(byId.json.stage, "SCREENING", "stage defaults when the column does not give one");

  const writes = harbor.writes().length;
  assert.equal((await call(seller, "/api/crm/summit/deals", "POST", { name: "x", company_name: "Northwind" })).status, 400, "name too short");
  assert.equal((await call(seller, "/api/crm/summit/deals", "POST", { name: "Bad stage", stage: "WON", company_name: "Northwind" })).status, 400);
  assert.equal((await call(seller, "/api/crm/summit/deals", "POST", { name: "No company" })).status, 400);
  assert.equal((await call(seller, "/api/crm/summit/deals", "POST", { name: "Bad amount", company_id: co, amount: "-3", currency: "USD" })).status, 400);
  assert.equal(harbor.writes().length, writes, "the other workspace was never written");
  assert.equal((await call(seller, "/api/crm/nowhere/deals", "POST", { name: "Hello", company_name: "Northwind" })).status, 400);
});

test("rename writes to Twenty, is logged with before and after, and rejects empty names", async () => {
  summit.reset();
  const out = await call(seller, `/api/crm/summit/deals/${dealA}/name`, "PATCH", { name: "  Northwind   full renewal 2027 " });
  assert.equal(out.status, 200);
  assert.equal(out.json.name, "Northwind full renewal 2027");
  assert.equal(summit.data.opportunities.find((o) => o.id === dealA)!.name, "Northwind full renewal 2027");
  const log = app.store.prepare("SELECT before_json, after_json FROM change_log WHERE op = 'set_name'").get() as { before_json: string; after_json: string };
  assert.deepEqual([JSON.parse(log.before_json), JSON.parse(log.after_json)], [{ name: "Northwind renewal" }, { name: "Northwind full renewal 2027" }]);
  assert.equal((await call(seller, `/api/crm/summit/deals/${dealA}/name`, "PATCH", { name: " " })).status, 400);
  assert.equal(summit.data.opportunities.find((o) => o.id === dealA)!.name, "Northwind full renewal 2027");
  assert.equal((await call(seller, `/api/crm/harbor/deals/${dealA}/name`, "PATCH", { name: "Stolen name" })).status, 404, "a deal from the other workspace is not found");
  // The undo in the change log puts the old name back.
  const entry = app.store.prepare("SELECT id FROM change_log WHERE op = 'set_name'").get() as { id: string };
  assert.equal((await call(seller, `/api/changes/${entry.id}/undo`, "POST", {})).status, 200);
  assert.equal(summit.data.opportunities.find((o) => o.id === dealA)!.name, "Northwind renewal");
});

test("stage move: written after confirm, refused moves leave Twenty and the deal alone, moving back is a second move", async () => {
  summit.reset();
  const ask = await call(seller, `/api/crm/summit/deals/${dealA}`, "PATCH", { stage: "PROPOSAL" });
  assert.equal(ask.status, 409, "the stage is never written without confirm");
  assert.equal(summit.writes().length, 0);
  const moved = await call(seller, `/api/crm/summit/deals/${dealA}`, "PATCH", { stage: "PROPOSAL", confirm: true });
  assert.deepEqual([moved.status, moved.json.from, moved.json.stage], [200, "MEETING", "PROPOSAL"]);
  assert.equal(summit.data.opportunities.find((o) => o.id === dealA)!.stage, "PROPOSAL");
  assert.ok(changeOps().some((c) => c.op === "set_stage" && c.record_id === dealA));
  // Twenty refuses an unknown stage: the route says so (the board rolls the card back) and nothing changes.
  const refused = await call(seller, `/api/crm/summit/deals/${dealA}`, "PATCH", { stage: "NOT_A_STAGE", confirm: true });
  assert.equal(refused.status, 400);
  assert.equal(summit.data.opportunities.find((o) => o.id === dealA)!.stage, "PROPOSAL");
  assert.equal((await call(seller, `/api/crm/summit/deals/${dealA}`, "PATCH", { stage: "PROPOSAL", confirm: true })).status, 400, "already there");
  // A deal id from the other workspace is not found there, so a move on the wrong workspace writes nothing.
  const down = await call(seller, `/api/crm/harbor/deals/${dealA}`, "PATCH", { stage: "MEETING", confirm: true });
  assert.equal(down.status, 404, "the deal is not in the other workspace");
  const undo = await call(seller, `/api/crm/summit/deals/${dealA}`, "PATCH", { stage: "MEETING", confirm: true });
  assert.deepEqual([undo.status, undo.json.stage], [200, "MEETING"]);
  const board = await call(seller, "/api/crm/summit/deals?refresh=1");
  assert.equal(board.json.deals.find((d: any) => d.id === dealA).stage, "MEETING");
});

test("delete: soft-deletes in Twenty, keeps the Kritt meeting and unlinks it, is logged", async () => {
  const doomed = (await call(seller, "/api/crm/summit/deals", "POST", { name: "Doomed deal", company_id: co })).json.id as string;
  const boardRow = (await call(seller, "/api/boards", "POST", { opportunity_name: "Doomed meeting", language: "en" })).json;
  app.store.setCrmLink(boardRow.id, { workspace: "summit", company_id: co, opportunity_id: doomed });
  await call(seller, `/api/crm/summit/deals/${doomed}/postits`, "POST", { text: "Ring them" });
  summit.reset();
  const out = await call(seller, `/api/crm/summit/deals/${doomed}`, "DELETE");
  assert.deepEqual([out.status, out.json.trashed, out.json.unlinked_meetings], [200, true, 1]);
  const del = summit.calls.find((c) => c.method === "DELETE")!;
  assert.equal(del.query.soft_delete, "true", "Twenty's trash, not a hard delete");
  assert.ok(!summit.data.opportunities.some((o) => o.id === doomed));
  assert.ok(summit.trash.opportunities.some((o) => o.id === doomed), "the deal sits in Twenty's trash");
  const kept = app.store.prepare("SELECT crm_opportunity_id, crm_workspace, crm_company_id FROM boards WHERE id = ?").get(boardRow.id) as { crm_opportunity_id: string | null; crm_workspace: string; crm_company_id: string };
  assert.deepEqual([kept.crm_opportunity_id, kept.crm_workspace, kept.crm_company_id], [null, "summit", co], "the meeting is kept, only the deal link is dropped");
  assert.equal((await call(seller, `/api/boards/${boardRow.id}`)).status, 200);
  assert.ok(changeOps().some((c) => c.op === "delete_deal" && c.record_id === doomed));
  const undo = app.store.prepare("SELECT id FROM change_log WHERE op = 'delete_deal'").get() as { id: string };
  assert.equal((await call(seller, `/api/changes/${undo.id}/undo`, "POST", {})).status, 409, "restoring is done in Twenty's trash");
  assert.equal((await call(seller, `/api/crm/summit/deals/${doomed}`, "DELETE")).status, 404, "already gone");
  assert.equal((await call(seller, `/api/crm/harbor/deals/${dealA}`, "DELETE")).status, 404, "a deal from the other workspace is not deleted");
  assert.ok(summit.data.opportunities.some((o) => o.id === dealA));
});
