// Deal list and deal read include workstreams and their history. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setup } from "./bot-fixture.ts";

const t = await setup();
const { call, store } = t;
test.after(() => t.close());

const owner = await t.signUp("owner@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;
const bot = await t.makeBot(owner, "Workstream reader");
const lane = await call(owner, `/api/bots/${bot.id}/lane`, "PUT", {
  lane: { purpose: "Reads workstreams", why: "Needs the account work", allowed_actions: ["report_activity"], workspaces: ["harbor"] },
});
assert.equal(lane.status, 200, lane.text);

const harborDeal = t.addDeal("harbor", "Fjord Test deal");
const otherDeal = t.addDeal("summit", "Other Test deal");
const made = store.workstreams.create(ownerId, "harbor", harborDeal, {
  kind: "event",
  title: "Supplier day, Bergen",
  owner_us: "Anna Test",
  owner_them: "Maria Test",
  status: "agreed",
  next_step: "Confirm the venue",
  due: "2026-12-20",
  proof_ref: "",
});
store.workstreams.update(ownerId, "harbor", harborDeal, made.id, { status: "scheduled" });
store.workstreams.create(ownerId, "summit", otherDeal, {
  kind: "kickoff",
  title: "Other workspace only",
  owner_us: "",
  owner_them: "",
  status: "idea",
  next_step: "",
  due: null,
  proof_ref: "",
});

const WS_FIELDS = ["id", "deal_id", "kind", "title", "owner_us", "owner_them", "status", "open", "next_step", "due", "proof_ref", "created_at", "updated_at"];

function assertWork(row: Record<string, unknown>, where: string) {
  assert.ok(Array.isArray(row.workstreams), `${where} has workstreams`);
  assert.ok(Array.isArray(row.workstream_history), `${where} has workstream_history`);
  assert.equal(row.workstreams.length, 1, where);
  const w = row.workstreams[0] as Record<string, unknown>;
  assert.deepEqual(Object.keys(w).sort(), [...WS_FIELDS].sort(), `${where} workstream fields`);
  assert.equal(w.title, "Supplier day, Bergen");
  assert.equal(w.status, "scheduled");
  assert.equal(w.open, true);
  assert.equal(w.deal_id, harborDeal);
  assert.ok(!("space_id" in w) && !("created_by" in w) && !("workspace" in w), `${where} omits wall fields`);
  assert.equal(row.open_count, 1);
  assert.equal((row.next_due as { id: string }).id, w.id);
  const hist = row.workstream_history as Record<string, unknown>[];
  assert.ok(hist.length >= 2, `${where} history has create and status change`);
  assert.ok(hist.every((e) => e.kind === "workstream"), `${where} history is the workstream log`);
  assert.ok(!JSON.stringify(row.workstreams).includes("space_id"), `${where} never returns a space id`);
}

test("GET /deals and /deals/:id include workstreams and workstream_history for a person and for a bot", async () => {
  for (const [who, label] of [[owner, "person"], [bot.token, "bot"]] as const) {
    const list = await call(who, "/api/crm/harbor/deals");
    assert.equal(list.status, 200, label);
    const row = list.json.deals.find((d: { id: string }) => d.id === harborDeal);
    assert.ok(row, `${label} list contains the harbor deal`);
    assertWork(row, `${label} list`);
    const one = await call(who, `/api/crm/harbor/deals/${harborDeal}`);
    assert.equal(one.status, 200, label);
    assertWork(one.json, `${label} detail`);
  }
});

test("a bot bound to harbor cannot read another workspace's workstreams, including on the deal routes", async () => {
  assert.equal((await call(bot.token, "/api/crm/summit/deals")).status, 403);
  assert.equal((await call(bot.token, `/api/crm/summit/deals/${otherDeal}`)).status, 403);
  assert.equal((await call(bot.token, `/api/crm/summit/deals/${otherDeal}/workstreams`)).status, 403);
  assert.equal((await call(bot.token, `/api/crm/summit/deals/${otherDeal}/history`)).status, 403);
  const list = await call(bot.token, "/api/crm/harbor/deals");
  assert.equal(list.status, 200);
  assert.equal(list.json.deals.some((d: { id: string }) => d.id === otherDeal), false);
  assert.ok(!JSON.stringify(list.json).includes("Other workspace only"));
});

test("GET /api/me lists the workstream read endpoints and /api/skill documents them", async () => {
  const me = await call(bot.token, "/api/me");
  assert.equal(me.status, 200);
  const paths = me.json.endpoints.map((e: { method: string; path: string }) => `${e.method} ${e.path}`);
  for (const p of [
    "GET /api/crm/:ws/deals",
    "GET /api/crm/:ws/deals/:id",
    "GET /api/crm/:ws/deals/:id/workstreams",
    "GET /api/crm/:ws/deals/:id/history",
  ]) assert.ok(paths.includes(p), p);
  assert.match(me.json.prompt, /GET \/api\/crm\/:ws\/deals\/:id\/workstreams/);
  const skill = await call(bot.token, "/api/skill?format=json");
  assert.equal(skill.status, 200);
  assert.match(skill.json.markdown, /workstream_history/);
  assert.match(skill.json.markdown, /\/api\/crm\/harbor\/deals\/<dealId>\/workstreams/);
  const doc = readFileSync(new URL("../docs/bot-skill.md", import.meta.url), "utf8");
  assert.equal(skill.json.markdown, doc);
});
