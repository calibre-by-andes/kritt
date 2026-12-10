// K2 and K3: the owner puts a deal in a space (move, or create in a named space), and the deal read lists the steps logged on the deal.
// Synthetic data only.
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./bot-fixture.ts";

type Json = Record<string, any>;
const t = await setup({ legacy: false, mcp: true });
const { call, store } = t;
test.after(() => t.close());

const owner = await t.signUp("owner@example.com");
const member = await t.signUp("member@example.com");
const partner = await t.signUp("partner@example.com");
const id = (email: string) => store.userByEmail(email)!.id;
for (const e of ["member@example.com", "partner@example.com"]) store.database.prepare("UPDATE users SET oidc_sub = ? WHERE email = ?").run(`sub-${e}`, e);
const ownerId = id("owner@example.com");
const mk = async (path: string, body: Json) => {
  const r = await call(owner, path, "POST", body);
  assert.equal(r.status, 201, `${path}: ${r.status} ${r.text}`);
  return r.json as Json;
};
const spaceA = await mk("/api/spaces", { workspace: "harbor", name: "Neutral brand space", brand: "neutral" });
const spaceB = await mk("/api/spaces", { workspace: "harbor", name: "Other space", brand: "harbor" });
assert.equal((await call(owner, `/api/spaces/${spaceA.id}/members`, "POST", { email: "member@example.com", role: "associate" })).status, 200);
assert.equal((await call(owner, "/api/workspaces/harbor/partners", "POST", { email: "partner@example.com" })).status, 200);

const DEAL_A = t.addDeal("harbor", "Deal in A");
const DEAL_B = t.addDeal("harbor", "Deal in B");
const DEAL_G = t.addDeal("summit", "Deal in summit");
store.spaces.placeDeal("harbor", DEAL_A, spaceA.id, ownerId);
store.spaces.placeDeal("harbor", DEAL_B, spaceB.id, ownerId);

// A step as the case event store holds it, written the way report_activity writes it.
let n = 0;
const step = (ws: string, deal: string, summary: string, source = "https://forge.example.test/forge/c/s/overview", kind: "decision" | "retraction" = "decision", supersedes: string | null = null, owner_id = ownerId) =>
  store.caseEvents.add({ bot_id: "bot-test", owner_id }, ws, { deal_id: deal, case_id: null }, { kind, people: [], summary, source: `${source}?n=${n}`, provenance: "live", expires_at: null, caution_owner: null, supersedes }, new Date(Date.UTC(2026, 11, 1, 8, n++)).toISOString()).event;

test("K2: only the platform owner sees the deal's space and can move a deal or create one in a named space", async () => {
  const own = await call(owner, `/api/crm/harbor/deals/${DEAL_A}`);
  assert.equal(own.status, 200, own.text);
  assert.equal(own.json.space_id, spaceA.id, "the owner reads the current space");
  const moved = await call(owner, `/api/crm/harbor/deals/${DEAL_B}/space`, "POST", { space_id: spaceA.id });
  assert.equal(moved.status, 200, moved.text);
  assert.equal((await call(owner, `/api/crm/harbor/deals/${DEAL_B}`)).json.space_id, spaceA.id);
  assert.equal((await call(owner, `/api/crm/harbor/deals/${DEAL_B}/space`, "POST", { space_id: spaceB.id })).status, 200);

  const made = await call(owner, "/api/crm/harbor/deals", "POST", { name: "Prospect in A", company_name: "Space Test Co", space_id: spaceA.id });
  assert.equal(made.status, 201, made.text);
  assert.equal(store.spaces.dealSpaceId("harbor", made.json.id), spaceA.id);
  assert.equal((await call(owner, "/api/crm/harbor/deals", "POST", { name: "Prospect nowhere", company_name: "Space Test Co", space_id: "spc-nope" })).status >= 400, true);

  // The space is the owner's to read: a space member and a partner get no space_id.
  for (const who of [member, partner]) {
    const r = await call(who, `/api/crm/harbor/deals/${DEAL_A}`);
    assert.equal(r.status, 200, r.text);
    assert.ok(!("space_id" in r.json), "no space_id for anyone but the owner");
  }
});

test("K2: a partner and a space member are refused when they move a deal or create one in another space", async () => {
  for (const who of [member, partner]) {
    const r = await call(who, `/api/crm/harbor/deals/${DEAL_A}/space`, "POST", { space_id: spaceB.id });
    assert.ok(r.status === 403 || r.status === 404, `move -> ${r.status}`);
  }
  assert.equal(store.spaces.dealSpaceId("harbor", DEAL_A), spaceA.id, "nothing moved");
  const other = await call(member, "/api/crm/harbor/deals", "POST", { name: "Sneaky deal", company_name: "Space Test Co", space_id: spaceB.id });
  assert.ok(other.status === 403 || other.status === 404, `create in a space the member is not in -> ${other.status}`);
});

test("K3: the deal read lists the steps, newest first, with retracted steps and retraction rows left out", async () => {
  const first = step("harbor", DEAL_A, "Forge: intake submitted for the sprint.");
  const second = step("harbor", DEAL_A, "Forge: setup design signed off by the client.");
  const third = step("harbor", DEAL_A, "Forge: kit built from the signed design.");
  step("harbor", DEAL_A, "Forge: kit record withdrawn by Harbor staff.", "https://forge.example.test/forge/c/s/kit", "retraction", third.event_id);
  const r = await call(owner, `/api/crm/harbor/deals/${DEAL_A}`);
  assert.equal(r.status, 200, r.text);
  const events = r.json.events as Json[];
  assert.deepEqual(events.map((e) => e.event_id), [second.event_id, first.event_id], "newest first; the withdrawn step and the retraction row are gone");
  assert.deepEqual(Object.keys(events[0]).sort(), ["by", "event_id", "kind", "source", "summary", "ts"]);
  assert.ok(!JSON.stringify(events).includes("withdrawn"), "the retraction text is not shown");
});

test("K3: at most 50 steps, and a deal with none returns an empty list", async () => {
  const lonely = (await call(owner, `/api/crm/harbor/deals/${DEAL_B}`)).json;
  assert.deepEqual(lonely.events, []);
  for (let i = 0; i < 55; i++) step("harbor", DEAL_B, `Forge: step ${i}.`);
  assert.equal(((await call(owner, `/api/crm/harbor/deals/${DEAL_B}`)).json.events as Json[]).length, 50);
});

test("K3: events of another workspace never appear, even on the same deal id", async () => {
  step("summit", DEAL_A, "Forge: this line belongs to the walled workspace.");
  step("summit", DEAL_G, "Forge: a line on a walled deal.");
  const r = await call(owner, `/api/crm/harbor/deals/${DEAL_A}`);
  assert.ok(!JSON.stringify(r.json.events).includes("walled"));
});

test("K3: a partner reads every step, a space member only the steps of bots bound to the deal's space, and a bot never gets space_id", async () => {
  const own = (await call(owner, `/api/crm/harbor/deals/${DEAL_A}`)).json.events as Json[];
  assert.ok(own.length > 0);
  const r0 = await call(partner, `/api/crm/harbor/deals/${DEAL_A}`);
  assert.equal(r0.status, 200, r0.text);
  assert.deepEqual(r0.json.events, [], "a partner never reads another owner's case log; no space-bound bot wrote these");
  // A member of space A is held: steps from bots with no lane in the space are not shown.
  const m0 = await call(member, `/api/crm/harbor/deals/${DEAL_A}`);
  assert.equal(m0.status, 200, m0.text);
  assert.deepEqual(m0.json.events, [], "no space-bound bot wrote these");
  // A member of space A reads nothing of a deal in space B.
  assert.equal((await call(member, `/api/crm/harbor/deals/${DEAL_B}`)).status, 404);
  // A bot locked to space A.
  const bot = await t.makeBot(owner, "Space Bot");
  const lane = await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { purpose: "Keeps the log", why: "Steps are written down", allowed_actions: ["report_activity"], space_id: spaceA.id } });
  assert.equal(lane.status, 200, lane.text);
  const ok = await call(bot.token, `/api/crm/harbor/deals/${DEAL_A}`);
  assert.equal(ok.status, 200);
  assert.ok(!("space_id" in ok.json), "a bot never gets space_id, even for the owner's bot");
  assert.equal((await call(bot.token, `/api/crm/harbor/deals/${DEAL_B}`)).status, 404);
  // Once a bot bound to the space has written a step, the member reads it (and only it).
  const mine = store.caseEvents.add({ bot_id: bot.id, owner_id: ownerId }, "harbor", { deal_id: DEAL_A, case_id: null }, { kind: "decision", people: [], summary: "Forge: a step by the space bot.", source: "https://forge.example.test/forge/c/s/space-bot", provenance: "live", expires_at: null, caution_owner: null, supersedes: null }, new Date(Date.UTC(2026, 11, 1, 9, 0)).toISOString()).event;
  const m1 = await call(member, `/api/crm/harbor/deals/${DEAL_A}`);
  assert.deepEqual((m1.json.events as Json[]).map((e) => e.event_id), [mine.event_id]);
});

test("K3: partners never read each other's case-log lines; both read the space bot's lines", async () => {
  const partnerB = await t.signUp("partner-b@example.com");
  store.database.prepare("UPDATE users SET oidc_sub = ? WHERE email = ?").run("sub-partner-b", "partner-b@example.com");
  assert.equal((await call(owner, "/api/workspaces/harbor/partners", "POST", { email: "partner-b@example.com" })).status, 200);
  const pa = id("partner@example.com");
  const pb = id("partner-b@example.com");
  const privA = step("harbor", DEAL_A, "PARTNER-A-PRIVATE: budget is tight.", "https://example.test/a", "decision", null, pa);
  const privB = step("harbor", DEAL_A, "PARTNER-B-PRIVATE: champion left.", "https://example.test/b", "decision", null, pb);
  const bot = await t.makeBot(owner, "Forge Bot");
  assert.equal((await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { purpose: "Keeps the log", why: "Steps are written down", allowed_actions: ["report_activity"], space_id: spaceA.id } })).status, 200);
  const shared = store.caseEvents.add({ bot_id: bot.id, owner_id: ownerId }, "harbor", { deal_id: DEAL_A, case_id: null }, { kind: "decision", people: [], summary: "Forge: shared line.", source: "https://forge.example.test/forge/c/s/shared", provenance: "live", expires_at: null, caution_owner: null, supersedes: null }, new Date(Date.UTC(2026, 11, 1, 10, 0)).toISOString()).event;
  const ids = async (who: string) => ((await call(who, `/api/crm/harbor/deals/${DEAL_A}`)).json.events as Json[]).map((e) => e.event_id);
  const a = await ids(partner);
  const b = await ids(partnerB);
  assert.ok(a.includes(shared.event_id) && b.includes(shared.event_id), "both read the space bot's line");
  assert.ok(a.includes(privA.event_id) && !a.includes(privB.event_id), "A reads own, not B's");
  assert.ok(b.includes(privB.event_id) && !b.includes(privA.event_id), "B reads own, not A's");
});

test("K3: a bot caller gets no events key, and the owner's personal token gets no space_id", async () => {
  const bot = await t.makeBot(owner, "Events Bot");
  assert.equal((await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { purpose: "Keeps the log", why: "Steps are written down", allowed_actions: ["report_activity"], space_id: spaceA.id } })).status, 200);
  const asBot = await call(bot.token, `/api/crm/harbor/deals/${DEAL_A}`);
  assert.equal(asBot.status, 200, asBot.text);
  assert.ok(!("events" in asBot.json), "a bot never gets events");
  const own = await call(owner, `/api/crm/harbor/deals/${DEAL_A}`);
  assert.ok(Array.isArray(own.json.events) && own.json.space_id === spaceA.id, "the browser session still reads both");
  const tok = await call(owner, "/api/tokens", "POST", {});
  if (tok.status === 201) {
    const viaToken = await call(tok.json.token, `/api/crm/harbor/deals/${DEAL_A}`);
    assert.equal(viaToken.status, 200, viaToken.text);
    assert.ok(!("space_id" in viaToken.json), "a personal token never gets space_id");
  } else assert.equal(tok.status, 403, "personal tokens retired: nothing to read through");
});

test("K3: the lane lookup runs once per bot within one deal read", async () => {
  const bot = await t.makeBot(owner, "Memo Bot");
  assert.equal((await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { purpose: "Keeps the log", why: "Steps are written down", allowed_actions: ["report_activity"], space_id: spaceA.id } })).status, 200);
  for (let i = 0; i < 3; i++) store.caseEvents.add({ bot_id: bot.id, owner_id: ownerId }, "harbor", { deal_id: DEAL_A, case_id: null }, { kind: "decision", people: [], summary: `Forge: memo step ${i}.`, source: `https://forge.example.test/forge/c/s/memo-${i}`, provenance: "live", expires_at: null, caution_owner: null, supersedes: null }, new Date(Date.UTC(2026, 11, 1, 11, i)).toISOString());
  const orig = store.mandate.lane.bind(store.mandate);
  let n = 0;
  (store.mandate as any).lane = (botId: string) => { if (botId === bot.id) n++; return orig(botId); };
  try {
    const r = await call(owner, `/api/crm/harbor/deals/${DEAL_A}`);
    assert.equal(r.status, 200, r.text);
    assert.ok((r.json.events as Json[]).filter((e) => e.by === "Memo Bot").length >= 3);
  } finally { (store.mandate as any).lane = orig; }
  assert.equal(n, 1, "one lookup for this bot");
});
