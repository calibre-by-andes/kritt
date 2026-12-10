// Ask Kritt with a scripted model (no network): page context, proposals never write, apply and undo through the change log,
// drift (409), spend caps, escalation, the workspace wall, guards, and the panel's absence from share, privacy, demo and sign-in pages.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { callCost, MAX_ROUNDS } from "../src/ask.ts";
import { createChanges } from "../src/changes.ts";
import { openStore } from "../src/store.ts";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { setNavUser, topbar } from "../web/nav.js";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const env = (db: string) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
});
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-ask-")), name);

type Reply = { content: unknown[]; usage?: Record<string, number>; stop_reason?: string };
const mock = {
  queue: [] as Reply[],
  calls: [] as any[],
  async create(body: Record<string, unknown>) {
    mock.calls.push(structuredClone(body));
    const r = mock.queue.shift();
    if (!r) throw new Error("no scripted reply");
    return r;
  },
};
const U = (input = 2000, output = 100, extra: Record<string, number> = {}) => ({ input_tokens: input, output_tokens: output, ...extra });
const say = (text: string, usage = U()): Reply => ({ content: [{ type: "text", text }], usage, stop_reason: "end_turn" });
const use = (name: string, input: unknown, usage = U()): Reply => ({ content: [{ type: "tool_use", id: `tu_${randomUUID().slice(0, 8)}`, name, input }], usage, stop_reason: "tool_use" });
const script = (...r: Reply[]) => { mock.queue.length = 0; mock.calls.length = 0; mock.queue.push(...r); };

const app = createApp(loadConfig(env(tmp("t.sqlite"))), { askClient: mock as never });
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
  const r = await fetch(base + p, { method, headers: { ...(cookie ? { cookie } : {}), ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

const co = randomUUID();
const p1 = randomUUID();
const p2 = randomUUID();
const D1 = randomUUID();
const D2 = randomUUID();
const A1 = randomUUID();
const deal = (id: string, name: string, stage: string, extra: Record<string, unknown> = {}) => ({ id, name, stage, amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, ...extra });
summit.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
summit.data.people.push({ id: p1, name: { firstName: "Ola", lastName: "Nordmann" }, jobTitle: "CTO", emails: { primaryEmail: "ola@northwind.example" }, companyId: co }, { id: p2, name: { firstName: "Kari", lastName: "Hansen" }, jobTitle: "CFO", emails: { primaryEmail: "kari@northwind.example" }, companyId: co });
summit.data.opportunities.push(deal(D1, "Northwind Pitch", "MEETING", { pointOfContactId: p1, amount: { amountMicros: 250_000_000_000, currencyCode: "NOK" } }), deal(D2, "Stonehaven Study", "NEW"));
harbor.data.opportunities.push({ id: A1, name: "Harbor deal", stage: "NEW", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: null });
const stageOf = (id: string) => summit.data.opportunities.find((o) => o.id === id)!.stage;

const owner = await signUp("owner@example.com");
const seller = await signUp("seller@example.com");
const other = await signUp("other@example.com");
const askAs = (cookie: string, message: string, context: unknown, extra: Record<string, unknown> = {}) => call(cookie, "/api/ask", "POST", { message, context, ...extra });
const firstUser = (i = 0) => String(mock.calls[i].messages.find((m: any) => m.role === "user" && typeof m.content === "string" && m.content.startsWith("Page context")).content);

test("the model call is cached, bounded and cheap: system and tools cached, Haiku first, price table", async () => {
  script(say("The deal is in Meeting."));
  const out = await askAs(seller, "where is this deal?", { page: "deal", workspace: "summit", deal_id: D1 });
  assert.equal(out.status, 200);
  assert.equal(out.json.model, "claude-haiku-5-5");
  assert.equal(mock.calls.length, 1);
  assert.deepEqual(mock.calls[0].system[0].cache_control, { type: "ephemeral" });
  assert.deepEqual(mock.calls[0].tools.at(-1).cache_control, { type: "ephemeral" });
  assert.deepEqual(mock.calls[0].tool_choice, { type: "auto" });
  assert.deepEqual(mock.calls[0].tools.map((t: any) => t.name), ["list_deals", "get_deal", "get_board", "get_meeting_summary", "search_people", "search_companies", "escalate", "propose_change"]);
  assert.equal(callCost("haiku", { input_tokens: 1_000_000, output_tokens: 1_000_000 }), 0.6);
  assert.equal(callCost("sonnet", { input_tokens: 1_000_000, output_tokens: 1_000_000 }), 12);
  assert.equal(callCost("sonnet", { cache_read_input_tokens: 1_000_000 }), 0.1);
  assert.equal(out.json.usage.cost_usd, callCost("haiku", U()));
  assert.equal(out.json.usage.cost_usd, 0.00025);
});

test("context: each page is resolved on the server to compact records, never whole transcripts", async () => {
  script(say("ok"));
  await askAs(seller, "what is missing?", { page: "deal", workspace: "summit", deal_id: D1 });
  const deal1 = firstUser();
  assert.match(deal1, /Northwind Pitch/);
  assert.match(deal1, /Ola Nordmann/);
  assert.match(deal1, /"gaps"/);
  assert.ok(deal1.length < 6000);

  script(say("ok"));
  await askAs(seller, "which are stale?", { page: "deals", workspace: "summit", deal_ids: [D2, "not-an-id"], filters: "search eq" });
  const board = firstUser();
  assert.match(board, /Stonehaven Study/);
  assert.doesNotMatch(board, /Northwind Pitch/, "only the visible deals are in the context");
  assert.match(board, /search eq/);

  script(say("ok"));
  await askAs(seller, "triage", { page: "triage", workspace: "summit", deal_ids: [D1, D2] });
  assert.match(firstUser(), /visible_deals/);

  const mine = (await call(seller, "/api/boards", "POST", { opportunity_name: "Mine board", language: "en" })).json;
  const theirs = (await call(other, "/api/boards", "POST", { opportunity_name: "Their board", language: "en" })).json;
  script(say("ok"));
  await askAs(seller, "summary", { page: "boards", workspace: "summit", board_ids: [mine.id, theirs.id] });
  assert.match(firstUser(), /Mine board/);
  assert.doesNotMatch(firstUser(), /Their board/, "another seller's board is dropped");

  script(say("ok"));
  await askAs(seller, "gaps?", { page: "board", board_id: mine.id });
  assert.match(firstUser(), /"page":"board"/);
  assert.match(firstUser(), /Mine board/);
  const foreign = await askAs(seller, "gaps?", { page: "board", board_id: theirs.id });
  assert.equal(foreign.status, 404, "a board that is not yours is not found");

  script(say("ok"));
  await askAs(seller, "prep", { page: "prep", workspace: "summit", case_id: "case-1", deal_id: D1 });
  assert.match(firstUser(), /case-1/);
  assert.match(firstUser(), /Northwind Pitch/);
});

test("read tools run against this workspace only and feed the answer", async () => {
  script(use("list_deals", { stage: "NEW" }), say("One deal is new: Stonehaven Study."));
  const out = await askAs(seller, "what is new?", { page: "deals", workspace: "summit", deal_ids: [] });
  assert.equal(out.status, 200);
  const result = mock.calls[1].messages.at(-1).content[0];
  assert.equal(result.type, "tool_result");
  assert.match(result.content, /Stonehaven Study/);
  assert.doesNotMatch(result.content, /Northwind Pitch/);
  script(use("search_people", { query: "kari" }), say("Kari Hansen, CFO."));
  await askAs(seller, "who is kari?", { page: "deals", workspace: "summit", deal_ids: [] });
  assert.match(mock.calls[1].messages.at(-1).content[0].content, /Kari Hansen/);
});

test("a proposal writes nothing: it comes back as a change card with before and after", async () => {
  summit.reset();
  script(use("propose_change", { summary: "Move to proposal", changes: [{ op: "set_stage", deal_id: D1, stage: "PROPOSAL" }] }), say("I propose moving Northwind Pitch to Proposal."));
  const out = await askAs(seller, "move this deal to proposal", { page: "deal", workspace: "summit", deal_id: D1 });
  assert.equal(out.status, 200);
  assert.equal(summit.writes().length, 0, "no write reached Twenty");
  assert.equal(stageOf(D1), "MEETING");
  assert.equal(out.json.proposal.cards.length, 1);
  assert.deepEqual({ ...out.json.proposal.cards[0], i: undefined }, { i: undefined, op: "set_stage", record_type: "deal", record_id: D1, record: "Northwind Pitch", field: "Stage", before: "MEETING", after: "PROPOSAL", editable: true });
  assert.equal(((await call(owner, "/api/changes")).json.changes as any[]).filter((c) => c.source === "ask").length, 0, "nothing logged yet");
});

test("apply writes through the change log, with before and after; undo puts it back", async () => {
  script(use("propose_change", { changes: [{ op: "set_stage", deal_id: D1, stage: "PROPOSAL" }, { op: "set_next_step", deal_id: D1, text: "Send pricing", date: "2026-12-01" }] }), say("Two changes proposed."));
  const asked = await askAs(seller, "move to proposal and set the next step", { page: "deal", workspace: "summit", deal_id: D1 });
  summit.reset();
  const done = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id });
  assert.equal(done.status, 200);
  assert.equal(done.json.applied, 2);
  assert.equal(stageOf(D1), "PROPOSAL");
  assert.equal(summit.data.opportunities.find((o) => o.id === D1)!.nextStep, "Send pricing");
  const log = ((await call(owner, "/api/changes")).json.changes as any[]).filter((c) => c.request_id === asked.json.request_id);
  assert.equal(log.length, 2);
  const stage = log.find((c) => c.op === "set_stage");
  assert.deepEqual([stage.before, stage.after, stage.source, stage.record_type, stage.record_id, stage.workspace], [{ stage: "MEETING" }, { stage: "PROPOSAL" }, "ask", "deal", D1, "summit"]);
  const again = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id });
  assert.equal(again.json.applied, 0, "a card is applied once");

  const undo = await call(seller, `/api/changes/${stage.id}/undo`, "POST", {});
  assert.equal(undo.status, 200);
  assert.equal(stageOf(D1), "MEETING");
  assert.equal((await call(seller, `/api/changes/${stage.id}/undo`, "POST", {})).status, 409, "already undone");
  const next = log.find((c) => c.op === "set_next_step");
  assert.equal((await call(seller, `/api/changes/${next.id}/undo`, "POST", {})).status, 200);
});

test("an edited card applies the edited value", async () => {
  script(use("propose_change", { changes: [{ op: "set_amount", deal_id: D2, amount: 100000, currency: "NOK" }] }), say("Proposed."));
  const asked = await askAs(seller, "set the amount to 100k", { page: "deal", workspace: "summit", deal_id: D2 });
  assert.equal(asked.json.proposal.cards[0].after, "100 000 NOK");
  const done = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id, edits: { "0": "150000 NOK" } });
  assert.equal(done.json.applied, 1);
  assert.deepEqual(summit.data.opportunities.find((o) => o.id === D2)!.amount, { amountMicros: 150_000_000_000, currencyCode: "NOK" });
  const row = ((await call(owner, "/api/changes")).json.changes as any[]).find((c) => c.request_id === asked.json.request_id);
  assert.deepEqual(row.before, { amountMicros: null, currencyCode: null });
  await call(seller, `/api/changes/${row.id}/undo`, "POST", {});
  assert.deepEqual(summit.data.opportunities.find((o) => o.id === D2)!.amount, { amountMicros: null, currencyCode: null });
});

test("undo warns with 409 when the record changed since, and force overrides", async () => {
  script(use("propose_change", { changes: [{ op: "set_stage", deal_id: D2, stage: "SCREENING" }] }), say("ok"));
  const asked = await askAs(seller, "screening", { page: "deal", workspace: "summit", deal_id: D2 });
  await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id });
  const row = ((await call(owner, "/api/changes")).json.changes as any[]).find((c) => c.request_id === asked.json.request_id);
  summit.data.opportunities.find((o) => o.id === D2)!.stage = "MEETING"; // someone moved it in Twenty
  const warn = await call(seller, `/api/changes/${row.id}/undo`, "POST", {});
  assert.equal(warn.status, 409);
  assert.match(warn.json.error, /changed/);
  assert.equal(stageOf(D2), "MEETING");
  const forced = await call(seller, `/api/changes/${row.id}/undo`, "POST", { force: true });
  assert.equal(forced.status, 200);
  assert.equal(stageOf(D2), "NEW");
});

test("undo rights: your own changes, or the owner's; list is owner only; 30 days", async () => {
  script(use("propose_change", { changes: [{ op: "set_close_date", deal_id: D2, date: "2027-01-31" }] }), say("ok"));
  const asked = await askAs(seller, "close date", { page: "deal", workspace: "summit", deal_id: D2 });
  await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id });
  const row = ((await call(owner, "/api/changes")).json.changes as any[]).find((c) => c.request_id === asked.json.request_id);
  assert.equal((await call(seller, "/api/changes")).status, 403, "list is for the owner");
  assert.equal((await call("", "/api/changes")).status, 401);
  assert.equal((await call(other, `/api/changes/${row.id}/undo`, "POST", {})).status, 404, "not someone else's");
  assert.equal((await call(owner, `/api/changes/${row.id}/undo`, "POST", {})).status, 200, "the owner can undo anyone's change");
  assert.equal(summit.data.opportunities.find((o) => o.id === D2)!.closeDate, null);
  // 30 days: age the row in the database through a fresh app on the same file is overkill; check the rule on a second app with a clock.
  assert.equal((await call(owner, "/api/changes/missing/undo", "POST", {})).status, 404);
});

test("link and unlink a person, link a board to a deal, add a note; never a delete", async () => {
  const board = (await call(seller, "/api/boards", "POST", { opportunity_name: "Loose board", language: "en" })).json;
  script(use("propose_change", { changes: [
    { op: "unlink_person_from_deal", deal_id: D1, person_id: p1 },
    { op: "link_person_to_deal", deal_id: D1, person_id: p2 },
    { op: "link_board_to_deal", deal_id: D1, board_id: board.id },
    { op: "add_note", deal_id: D1, title: "Call", text: "They want a pilot." },
    { op: "delete_company", deal_id: D1 },
  ] }), say("Proposed."));
  const asked = await askAs(seller, "tidy up", { page: "deal", workspace: "summit", deal_id: D1 });
  assert.deepEqual(asked.json.proposal.cards.map((c: any) => c.op), ["unlink_person_from_deal", "link_person_to_deal", "link_board_to_deal", "add_note"], "an unknown or delete operation is rejected");
  assert.match(mock.calls[1].messages.at(-1).content[0].content, /Unknown operation/);
  const notesBefore = summit.data.notes.length;
  const done = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id });
  assert.equal(done.json.applied, 4);
  assert.equal(summit.data.opportunities.find((o) => o.id === D1)!.pointOfContactId, p2);
  assert.equal(summit.data.notes.length, notesBefore + 1);
  assert.equal(summit.data.noteTargets.some((t) => t.targetOpportunityId === D1), true);
  assert.equal((await call(seller, `/api/boards/${board.id}/deal`)).json.deal.id, D1);
  assert.equal(summit.writes().some((w) => w.method === "DELETE"), false);
  const log = ((await call(owner, "/api/changes")).json.changes as any[]).filter((c) => c.request_id === asked.json.request_id);
  for (const c of log) assert.equal((await call(seller, `/api/changes/${c.id}/undo`, "POST", {})).status, 200, c.op);
  assert.equal(summit.data.opportunities.find((o) => o.id === D1)!.pointOfContactId, p1);
  assert.equal(summit.data.notes.length, notesBefore);
  assert.equal((await call(seller, `/api/boards/${board.id}/deal`)).json.linked, false);
});

test("the existing stage change and triage next step write the change log too, source ui", async () => {
  const before = ((await call(owner, "/api/changes?limit=500")).json.changes as any[]).length;
  const moved = await call(seller, `/api/crm/summit/deals/${D2}`, "PATCH", { stage: "MEETING", confirm: true });
  assert.equal(moved.status, 200);
  const triaged = await call(seller, "/api/crm/summit/deals/triage/apply", "POST", { changes: [{ id: D2, action: "live", next_step: "Call Kari", next_step_date: "2027-02-01" }] });
  assert.equal(triaged.json.applied, 1);
  const rows = ((await call(owner, "/api/changes?limit=500")).json.changes as any[]).slice(0, ((await call(owner, "/api/changes?limit=500")).json.changes as any[]).length - before);
  assert.deepEqual(rows.map((r) => [r.source, r.op]).sort(), [["ui", "set_next_step"], ["ui", "set_stage"]]);
  const step = rows.find((r) => r.op === "set_next_step");
  assert.deepEqual(step.after, { nextStep: "Call Kari", nextStepDate: "2027-02-01" });
  assert.equal((await call(seller, `/api/changes/${step.id}/undo`, "POST", {})).status, 200);
  assert.equal(summit.data.opportunities.find((o) => o.id === D2)!.nextStepDate, null);
  await call(seller, `/api/crm/summit/deals/${D2}`, "PATCH", { stage: "NEW", confirm: true });
});

test("escalation: Haiku asks for the stronger model, or the seller ticks Deeper", async () => {
  script(use("escalate", { reason: "two deals match" }), say("Which one, Northwind or Stonehaven?", U(3000, 200)));
  const out = await askAs(seller, "move it", { page: "deals", workspace: "summit", deal_ids: [D1, D2] });
  assert.equal(mock.calls[0].model, "claude-haiku-5-5");
  assert.equal(mock.calls[1].model, "claude-sonnet-5-5");
  assert.equal(out.json.escalated, true);
  assert.ok(Math.abs(out.json.usage.cost_usd - (callCost("haiku", U()) + callCost("sonnet", U(3000, 200)))) < 1e-6);
  script(say("Strategy answer."));
  const deep = await askAs(seller, "how should I approach Northwind?", { page: "deal", workspace: "summit", deal_id: D1 }, { deeper: true });
  assert.equal(mock.calls[0].model, "claude-sonnet-5-5");
  assert.equal(deep.json.escalated, true);
  script(say("quick"));
  assert.equal((await askAs(seller, "hi", { page: "deal", workspace: "summit", deal_id: D1 })).json.escalated, false);
});

test("at most four rounds of tool calls", async () => {
  script(...Array.from({ length: 8 }, () => use("list_deals", {})));
  const out = await askAs(seller, "loop forever", { page: "deals", workspace: "summit", deal_ids: [] });
  assert.equal(out.status, 200);
  assert.equal(mock.calls.length, MAX_ROUNDS);
  assert.equal(out.json.usage.rounds, MAX_ROUNDS);
});

test("workspace wall: one workspace per request, that workspace's key only", async () => {
  harbor.reset();
  summit.reset();
  script(use("propose_change", { changes: [{ op: "set_stage", deal_id: D1, stage: "PROPOSAL" }] }), use("get_deal", { deal_id: D1 }), say("I cannot find that deal here."));
  const out = await askAs(seller, "move Northwind to proposal", { page: "deals", workspace: "harbor", deal_ids: [A1] });
  assert.equal(out.status, 200);
  assert.equal(out.json.proposal, null, "a Summit deal is not reachable from an OIDC request");
  assert.equal(harbor.writes().length, 0);
  assert.equal(summit.calls.length, 0, "the other workspace was never called");
  assert.equal(harbor.calls.some((c) => c.auth !== "Bearer harbor-key" && c.auth !== "harbor-key"), false);
  const gb = (await call(seller, "/api/boards", "POST", { opportunity_name: "G board", language: "en" })).json;
  await call(seller, `/api/crm/summit/deals/${D1}/boards`, "POST", {});
  assert.equal((await call(seller, "/api/ask/apply", "POST", { proposal_id: "none" })).status, 404);
  // a board that already belongs to Summit cannot be moved onto an OIDC deal
  const linked = (await call(seller, `/api/crm/summit/deals/${D1}/boards`, "POST", {})).json;
  script(use("propose_change", { changes: [{ op: "link_board_to_deal", deal_id: A1, board_id: linked.board_id }] }), say("no"));
  const wall = await askAs(seller, "link it", { page: "deals", workspace: "harbor", deal_ids: [A1] });
  assert.equal(wall.json.proposal, null);
  assert.match(mock.calls[1].messages.at(-1).content[0].content, /other workspace/);
  void gb;
});

test("bulk guard: more than ten records needs a second confirm", async () => {
  const ids = Array.from({ length: 12 }, () => randomUUID());
  for (const [i, id] of ids.entries()) summit.data.opportunities.push(deal(id, `Bulk ${i}`, "NEW"));
  script(use("propose_change", { changes: ids.map((id) => ({ op: "set_next_step", deal_id: id, text: "Follow up" })) }), say("Twelve proposed."));
  const asked = await askAs(seller, "follow up everywhere", { page: "deals", workspace: "summit", deal_ids: ids });
  assert.equal(asked.json.proposal.cards.length, 12);
  assert.equal(asked.json.proposal.needs_bulk_confirm, true);
  summit.reset();
  const first = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id });
  assert.equal(first.status, 409);
  assert.equal(first.json.needs_confirm, true);
  const one = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id, indexes: [0] });
  assert.equal(one.status, 409, "applying card by card does not get around the guard");
  assert.equal(summit.writes().length, 0);
  const done = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id, confirm_bulk: true });
  assert.equal(done.status, 200);
  assert.equal(done.json.applied, 12);
});

test("spend caps: warn at 80%, Haiku only at 100%, answers refused past 110%; apply and undo still work", async () => {
  assert.equal((await call(seller, "/api/ask/settings", "POST", { daily_cap_usd: 5 })).status, 403, "caps are the owner's");
  const dayNow = (await call(seller, "/api/ask/usage")).json.day_usd as number;
  const unit = callCost("haiku", U(40_000, 100));
  assert.ok(unit > 0.003);
  const setCap = (usd: number) => call(owner, "/api/ask/settings", "POST", { daily_cap_usd: usd, monthly_cap_usd: 20 });
  assert.equal((await call(owner, "/api/ask/settings", "POST", { daily_cap_usd: 0 })).status, 400);

  await setCap(dayNow + unit * 5); // this request will use 20%
  script(say("a", U(40_000, 100)));
  let out = await askAs(seller, "q1", { page: "deal", workspace: "summit", deal_id: D1 });
  assert.equal(out.json.spend.mode, "ok");

  await setCap(Math.max(0.0001, (dayNow + unit) / 0.85)); // 85%
  const usage = (await call(seller, "/api/ask/usage")).json;
  assert.equal(usage.mode, "warn");
  assert.match(usage.message, /% of the daily budget/);

  await setCap((dayNow + unit) / 1.05); // 105%
  script(use("escalate", { reason: "x" }), say("small model answer", U(1000, 50)));
  out = await askAs(seller, "q2", { page: "deal", workspace: "summit", deal_id: D1 }, { deeper: true });
  assert.equal(out.status, 200);
  assert.equal(mock.calls[0].model, "claude-haiku-5-5", "Deeper is ignored at 100%");
  assert.equal(mock.calls[1].model, "claude-haiku-5-5", "escalate is refused at 100%");
  assert.match(mock.calls[1].messages.at(-1).content[0].content, /not available/);

  script(use("propose_change", { changes: [{ op: "set_stage", deal_id: D2, stage: "PROPOSAL" }] }), say("ok", U(10, 10)));
  // The last answer went into Haiku-only, so a proposal made now is still possible; then the budget ends.
  const asked = await askAs(seller, "q3", { page: "deal", workspace: "summit", deal_id: D2 });
  await setCap((dayNow + unit) / 1.5); // 150%
  summit.reset();
  mock.calls.length = 0;
  const refused = await askAs(seller, "q4", { page: "deal", workspace: "summit", deal_id: D1 });
  assert.equal(refused.status, 429);
  assert.match(refused.json.error, /budget/);
  assert.equal(mock.calls.length, 0, "no model call once refused");
  const applied = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id });
  assert.equal(applied.json.applied, 1, "Apply does not call the model, so it still works");
  const row = ((await call(owner, "/api/changes")).json.changes as any[]).find((c) => c.request_id === asked.json.request_id);
  assert.equal((await call(seller, `/api/changes/${row.id}/undo`, "POST", {})).status, 200);
  await setCap(2);
  assert.equal((await call(seller, "/api/ask/usage")).json.monthly_cap_usd, 20);
});

test("every model call is recorded in ask_usage and the account page shows the total", async () => {
  const usage = (await call(owner, "/api/ask/usage")).json;
  assert.equal(usage.owner, true);
  assert.ok(usage.month_usd > 0 && usage.month_usd >= usage.day_usd);
  assert.equal(usage.monthly_cap_usd, 20);
  assert.equal((await call(seller, "/api/ask/usage")).json.owner, false);
  assert.equal((await call("", "/api/ask/usage")).status, 401);
});

test("guards: sign-in, a message, a model that fails, and no key", async () => {
  assert.equal((await call("", "/api/ask", "POST", { message: "hi", context: {} })).status, 401);
  assert.equal((await call("", "/api/ask/apply", "POST", { proposal_id: "x" })).status, 401);
  assert.equal((await askAs(seller, "  ", { page: "deal" })).status, 400);
  mock.queue.length = 0;
  assert.equal((await askAs(seller, "hi", { page: "deals", workspace: "summit" })).status, 502, "model down");
  assert.equal((await call(seller, "/api/ask/apply", "POST", { proposal_id: "x" })).status, 404);
  const noKey = createApp(loadConfig(env(tmp("n.sqlite"))));
  const nb = `http://127.0.0.1:${await noKey.listen(0)}`;
  await fetch(`${nb}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email: "n@example.com", name: "n", password: "long-password" }) });
  const login = await fetch(`${nb}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email: "n@example.com", password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${nb}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  const r = await fetch(`${nb}/api/ask`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ message: "hi", context: { page: "deals", workspace: "summit" } }) });
  assert.equal(r.status, 503);
  await noKey.close();
});

test("panel: on every signed-in page's top bar, off share, client, privacy, demo and sign-in pages", () => {
  setNavUser(null);
  assert.match(topbar("deals", "summit", ["summit"]), /data-ask/);
  assert.match(topbar("boards", "harbor", ["harbor", "summit"]), />Ask <kbd>\/<\/kbd>/);
  assert.doesNotMatch(topbar("boards", "", []), /data-ask/, "no CRM, nothing to ask about");
  for (const f of ["client.html", "client.js", "privacy.html", "demo.html", "demo.js"]) {
    const src = readFileSync(path.join(web, f), "utf8");
    assert.doesNotMatch(src, /nav\.js|ask\.js|data-ask/, `${f} must not carry the panel`);
  }
  const nav = readFileSync(path.join(web, "nav.js"), "utf8");
  assert.match(nav, /import\("\/ask\.js"\)/);
  assert.match(nav, /e\.key !== "\/"/);
  // The sign-in screens in app.js render without topbar(); every signed-in page registers what it shows.
  const reg = (f: string, page: string) => assert.match(readFileSync(path.join(web, f), "utf8"), new RegExp(`setContext\\(\\{ page: "${page}"`), `${f} registers ${page}`);
  reg("deals.js", "deals");
  reg("case.js", "deal");
  reg("deals-triage.js", "triage");
  reg("prep-studio.js", "prep");
  reg("live.js", "live");
  const appJs = readFileSync(path.join(web, "app.js"), "utf8");
  assert.match(appJs, /setContext\(\{ page: "boards", workspace/);
  assert.match(appJs, /setContext\(\{ page: "board", board_id/);
  assert.match(readFileSync(path.join(web, "app-core.js"), "utf8"), /setContext\(\{ page: active/);
});

test("undo expires after 30 days", async () => {
  const store = openStore(":memory:");
  let t = Date.parse("2026-11-01T00:00:00Z");
  const changes = createChanges({ store, clientFor: () => null, forget() {}, isOwner: () => false, now: () => t });
  const row = changes.log({ user_id: "u", workspace: "summit", record_type: "deal", record_id: "x", op: "set_stage", before: { stage: "NEW" }, after: { stage: "MEETING" }, source: "ask" });
  t += 29 * 86_400_000;
  await assert.rejects(changes.undo({ id: "u" }, row.id), (e: { status: number }) => e.status === 404, "inside 30 days it gets as far as the workspace check");
  t += 2 * 86_400_000;
  await assert.rejects(changes.undo({ id: "u" }, row.id), (e: { status: number }) => e.status === 410);
});
