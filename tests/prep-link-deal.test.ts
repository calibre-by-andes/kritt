// Prep case without a deal: link an existing deal or create one (company and deal) through the change log, the workspace wall,
// re-link confirm, undo rules, deal creation at case creation, and Ask Kritt's create_company, create_deal and link_case_to_deal
// (proposed only, written on Apply, undoable while the record is still empty). Twenty is a stub; the model is scripted.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mockCaseModel, type BuildInput } from "../src/case-builder.ts";
import { parseCompany, parseNewDeal } from "../src/deal-create.ts";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-link-")), name);
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const env = (db: string) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
});

type Reply = { content: unknown[]; usage?: Record<string, number>; stop_reason?: string };
const mock = {
  queue: [] as Reply[],
  async create() {
    const r = mock.queue.shift();
    if (!r) throw new Error("no scripted reply");
    return r;
  },
};
const U = { input_tokens: 2000, output_tokens: 100 };
const say = (text: string): Reply => ({ content: [{ type: "text", text }], usage: U, stop_reason: "end_turn" });
const use = (name: string, input: unknown): Reply => ({ content: [{ type: "tool_use", id: `tu_${randomUUID().slice(0, 8)}`, name, input }], usage: U, stop_reason: "tool_use" });
const script = (...r: Reply[]) => { mock.queue.length = 0; mock.queue.push(...r); };

const seen: BuildInput[] = [];
const app = createApp(loadConfig(env(tmp("t.sqlite"))), { askClient: mock as never, caseBuilder: async (input) => { seen.push(input); return { model: mockCaseModel(input), by: "mock" }; } });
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

const co = randomUUID();
const D1 = randomUUID();
const A1 = randomUUID();
summit.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
summit.data.opportunities.push({ id: D1, name: "Northwind Pitch", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
harbor.data.opportunities.push({ id: A1, name: "Harbor deal", stage: "NEW", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: null, pointOfContactId: null, ownerId: null });
const noteId = randomUUID();
summit.data.notes.push({ id: noteId, createdAt: "2026-11-10T10:00:00.000Z", title: "Northwind call", bodyV2: { markdown: "NORTHWIND-NOTE-FACT" } });
summit.data.noteTargets.push({ id: randomUUID(), noteId, targetOpportunityId: D1 });

const seller = await signUp("seller@example.com");
const other = await signUp("other@example.com");
const owner = await signUp("owner@example.com");
const newCase = async (cookie: string, body: Record<string, unknown> = { company_name: "Prospect AS" }) => (await call(cookie, "/api/cases", "POST", body)).json.case as any;
const link = (cookie: string, id: string, body: Record<string, unknown>) => call(cookie, `/api/cases/${id}/deal`, "POST", body);
// New prep cases are logged too (for the rota); these tests are about the link and the deal.
const changesOf = async () => ((await call(owner, "/api/changes?limit=200")).json.changes as any[]).filter((r) => r.op !== "create_case");
const gDeals = (name: string) => summit.data.opportunities.filter((o) => o.name === name);

test("link an existing deal: workspace and company come from the deal, nothing is written to Twenty, the log has one case entry, prep context follows", async () => {
  const c = await newCase(seller);
  assert.equal(c.opportunity_id, null);
  summit.reset();
  const out = await link(seller, c.id, { workspace: "summit", opportunity_id: D1 });
  assert.equal(out.status, 200);
  assert.deepEqual([out.json.case.workspace, out.json.case.company_id, out.json.case.opportunity_id, out.json.case.company_name], ["summit", co, D1, "Northwind"]);
  assert.equal(out.json.case.deal_page, `/deals/summit/${D1}`);
  assert.deepEqual(summit.writes(), [], "linking an existing deal writes nothing to Twenty");
  const log = (await changesOf()).filter((r) => r.record_id === c.id);
  assert.deepEqual(log.map((r) => [r.op, r.record_type, r.source]), [["link_case", "case", "ui"]]);
  assert.deepEqual(log[0].before, { workspace: null, company_id: null, opportunity_id: null, company_name: "Prospect AS" });
  await call(seller, `/api/cases/${c.id}/notes`, "POST", { text: "Prep brief" });
  const built = await call(seller, `/api/cases/${c.id}/build`, "POST", {});
  assert.equal(built.json.context.crm, "used");
  assert.match(JSON.stringify(seen.at(-1)!.context), /NORTHWIND-NOTE-FACT/);
});

test("create company and deal: Twenty gets the company, the deal and one patch; one create_deal entry and one link entry; undo in the right order", async () => {
  const c = await newCase(seller);
  summit.reset();
  const out = await link(seller, c.id, { workspace: "summit", new_company: { name: "Fjord Volt AS", domain: "https://www.fjordvolt.example/x" }, new_deal: { name: "Fjord pilot", stage: "meeting", amount: 90000, currency: "usd", close_date: "2026-12-31" } });
  assert.equal(out.status, 200);
  const company = summit.data.companies.find((x) => x.name === "Fjord Volt AS")!;
  const deal = gDeals("Fjord pilot")[0];
  assert.equal(company.domainName.primaryLinkUrl, "www.fjordvolt.example", "stored without its scheme");
  assert.deepEqual([deal.companyId, deal.stage, deal.amount, deal.closeDate], [company.id, "MEETING", { amountMicros: 90_000_000_000, currencyCode: "USD" }, "2026-12-31"]);
  assert.deepEqual(summit.writes().map((w) => `${w.method} ${w.path.split("/")[2]}`), ["POST companies", "POST opportunities", "PATCH opportunities"]);
  assert.deepEqual([out.json.case.opportunity_id, out.json.case.company_id, out.json.case.company_name], [deal.id, company.id, "Fjord Volt AS"]);
  const rows = (await changesOf()).filter((r) => r.record_id === deal.id || r.record_id === c.id);
  assert.deepEqual(rows.map((r) => r.op).sort(), ["create_deal", "link_case"]);
  const created = rows.find((r) => r.op === "create_deal");
  assert.equal(created.source, "ui");
  assert.deepEqual([created.before, created.after.company_created, created.after.name, created.after.stage], [null, true, "Fjord pilot", "MEETING"]);

  // The deal is linked to the case, so it cannot be removed yet. The case link goes first, then the deal and the company it created.
  const [linkId, dealId] = [out.json.change_ids[1], out.json.change_ids[0]];
  const blocked = await call(seller, `/api/changes/${dealId}/undo`, "POST", {});
  assert.equal(blocked.status, 409);
  assert.match(blocked.json.error, /1 prep case/);
  assert.ok(gDeals("Fjord pilot").length === 1, "still there");
  assert.equal((await call(seller, `/api/changes/${linkId}/undo`, "POST", {})).status, 200);
  assert.equal((await call(seller, `/api/cases/${c.id}`)).json.case.opportunity_id, null, "the case is unlinked again");
  assert.equal((await call(seller, `/api/changes/${dealId}/undo`, "POST", { force: true })).status, 200);
  assert.equal(gDeals("Fjord pilot").length, 0, "the empty deal is deleted");
  assert.ok(!summit.data.companies.some((x) => x.name === "Fjord Volt AS"), "the company it created goes with it");
  assert.ok(summit.calls.some((x) => x.method === "DELETE" && x.query.soft_delete === "true"), "deleted softly, so Twenty keeps it in its trash");
});

test("create a deal for an existing company, and a named company that already exists is found, not created twice", async () => {
  const c = await newCase(seller);
  summit.reset();
  const out = await link(seller, c.id, { workspace: "summit", company_id: co, new_deal: { name: "Northwind expansion" } });
  assert.equal(out.status, 200);
  assert.deepEqual(summit.writes().map((w) => `${w.method} ${w.path.split("/")[2]}`), ["POST opportunities", "PATCH opportunities"]);
  assert.equal(gDeals("Northwind expansion")[0].stage, "SCREENING", "default stage");
  assert.equal(out.json.case.company_name, "Northwind");
  const c2 = await newCase(seller);
  const companies = summit.data.companies.length;
  const out2 = await link(seller, c2.id, { workspace: "summit", new_company: { name: "northwind" }, new_deal: { name: "Northwind third" } });
  assert.equal(out2.status, 200);
  assert.equal(summit.data.companies.length, companies, "no duplicate company");
  assert.equal(out2.json.case.company_id, co);
  const entry = (await changesOf()).find((r) => r.op === "create_deal" && r.record_id === out2.json.case.opportunity_id);
  assert.equal(entry.after.company_created, false);
});

test("validation happens before anything is written; owner only", async () => {
  const c = await newCase(seller);
  summit.reset();
  for (const body of [
    { workspace: "summit", new_deal: { name: "x" } },
    { workspace: "summit", company_id: co, new_deal: { name: "Good deal", stage: "BOGUS" } },
    { workspace: "summit", company_id: co, new_deal: { name: "Good deal", amount: -4, currency: "NOK" } },
    { workspace: "summit", company_id: co, new_deal: { name: "Good deal", amount: 5 } },
    { workspace: "summit", company_id: co, new_deal: { name: "Good deal", close_date: "2026-02-31" } },
    { workspace: "summit", company_id: "nope", new_deal: { name: "Good deal" } },
    { workspace: "summit", opportunity_id: "nope" },
    { workspace: "summit" },
    { workspace: "mars", opportunity_id: D1 },
  ]) assert.equal((await link(seller, c.id, body)).status, 400, JSON.stringify(body));
  assert.deepEqual(summit.writes(), []);
  assert.equal((await link(other, c.id, { workspace: "summit", opportunity_id: D1 })).status, 404, "another seller's case");
  assert.equal((await call("", `/api/cases/${c.id}/deal`, "POST", { workspace: "summit", opportunity_id: D1 })).status, 401);
  assert.equal((await link(seller, c.id, { workspace: "summit", opportunity_id: randomUUID() })).status, 404, "unknown deal");
  assert.equal(parseNewDeal({ name: "Ok deal", stage: "proposal" }).stage, "PROPOSAL");
  assert.deepEqual(parseCompany({ company_name: " Acme  AS ", domain: "acme.no" }), { name: "Acme AS", domain: "acme.no" });
});

test("workspace wall: a linked case stays in its workspace, an unlinked case takes the chosen one", async () => {
  const c = await newCase(seller, { company_name: "Wall AS", workspace: "summit" });
  assert.equal(c.workspace, "summit");
  const wrong = await link(seller, c.id, { workspace: "harbor", opportunity_id: A1 });
  assert.equal(wrong.status, 409);
  assert.match(wrong.json.error, /summit/);
  harbor.reset();
  assert.equal((await link(seller, c.id, { workspace: "harbor", new_company: { name: "Nope" }, new_deal: { name: "Nope deal" } })).status, 409);
  assert.deepEqual(harbor.writes(), [], "no write reached the other workspace");
  const free = await newCase(seller, { company_name: "Free AS" });
  const out = await link(seller, free.id, { workspace: "harbor", opportunity_id: A1 });
  assert.equal(out.status, 200);
  assert.equal(out.json.case.workspace, "harbor");
  assert.equal((await link(seller, free.id, { workspace: "summit", opportunity_id: D1, confirm: true })).status, 409, "now it is an harbor case");
});

test("relink needs confirm; the same deal is refused; undo restores the earlier link", async () => {
  const c = await newCase(seller, { workspace: "summit", opportunity_id: D1 });
  const D2 = (await link(seller, (await newCase(seller)).id, { workspace: "summit", company_id: co, new_deal: { name: "Relink target" } })).json.case.opportunity_id as string;
  assert.equal((await link(seller, c.id, { workspace: "summit", opportunity_id: D1 })).status, 400, "already that deal");
  summit.reset();
  const first = await link(seller, c.id, { workspace: "summit", opportunity_id: D2 });
  assert.equal(first.status, 409);
  assert.equal(first.json.needs_confirm, true);
  assert.deepEqual(summit.calls.filter((x) => x.method !== "GET"), []);
  assert.equal((await call(seller, `/api/cases/${c.id}`)).json.case.opportunity_id, D1, "unchanged without confirm");
  const done = await link(seller, c.id, { workspace: "summit", opportunity_id: D2, confirm: true });
  assert.equal(done.status, 200);
  assert.equal(done.json.case.opportunity_id, D2);
  const entry = (await changesOf()).find((r) => r.id === done.json.change_ids[0]);
  assert.equal(entry.before.opportunity_id, D1);
  assert.equal((await call(seller, `/api/changes/${entry.id}/undo`, "POST", {})).status, 200);
  assert.equal((await call(seller, `/api/cases/${c.id}`)).json.case.opportunity_id, D1);
  // Drift: someone re-linked after Kritt wrote it.
  const again = await link(seller, c.id, { workspace: "summit", opportunity_id: D2, confirm: true });
  await link(seller, c.id, { workspace: "summit", opportunity_id: D1, confirm: true });
  assert.equal((await call(seller, `/api/changes/${again.json.change_ids[0]}/undo`, "POST", {})).status, 409);
});

test("undo of a created deal is refused once it has a note, a board or a contact; a bare one is removed", async () => {
  const make = async (name: string) => {
    const c = await newCase(seller);
    const out = await link(seller, c.id, { workspace: "summit", company_id: co, new_deal: { name } });
    await call(seller, `/api/changes/${out.json.change_ids[1]}/undo`, "POST", {}); // unlink the case so only the new attachment blocks
    return { id: out.json.case.opportunity_id as string, change: out.json.change_ids[0] as string };
  };
  const note = await make("Deal with a note");
  const nid = randomUUID();
  summit.data.notes.push({ id: nid, createdAt: "2026-11-11T10:00:00.000Z", title: "n", bodyV2: { markdown: "x" } });
  summit.data.noteTargets.push({ id: randomUUID(), noteId: nid, targetOpportunityId: note.id });
  const r1 = await call(seller, `/api/changes/${note.change}/undo`, "POST", { force: true });
  assert.equal(r1.status, 409);
  assert.match(r1.json.error, /1 note/);

  const board = await make("Deal with a board");
  const b = await call(seller, "/api/boards", "POST", { opportunity_name: "Board on new deal" });
  await call(seller, `/api/boards/${b.json.id ?? b.json.board?.id}/crm/link`, "POST", { workspace: "summit", company_id: co, opportunity_id: board.id });
  const r2 = await call(seller, `/api/changes/${board.change}/undo`, "POST", {});
  assert.ok([409].includes(r2.status), `board blocks the undo (got ${r2.status}: ${r2.json?.error})`);
  assert.match(r2.json.error, /board/);

  const contact = await make("Deal with a contact");
  summit.data.opportunities.find((o) => o.id === contact.id)!.pointOfContactId = randomUUID();
  assert.match((await call(seller, `/api/changes/${contact.change}/undo`, "POST", {})).json.error, /contact/);

  const bare = await make("Bare deal");
  assert.equal((await call(seller, `/api/changes/${bare.change}/undo`, "POST", {})).status, 200);
  assert.equal(gDeals("Bare deal").length, 0);
  assert.equal((await call(seller, `/api/changes/${bare.change}/undo`, "POST", {})).status, 409, "only once");
  assert.equal((await call(other, `/api/changes/${note.change}/undo`, "POST", {})).status, 404, "not someone else's change");
});

test("a new case can create its deal at once: company found or created, deal logged, case linked", async () => {
  summit.reset();
  const out = await call(seller, "/api/cases", "POST", { company_name: "Brand New Co", workspace: "summit", new_deal: { name: "Brand New pilot", stage: "PROPOSAL" } });
  assert.equal(out.status, 201);
  const deal = gDeals("Brand New pilot")[0];
  assert.equal(deal.stage, "PROPOSAL");
  assert.deepEqual([out.json.case.workspace, out.json.case.opportunity_id, out.json.case.company_name, out.json.case.title], ["summit", deal.id, "Brand New Co", "Brand New pilot"]);
  assert.ok((await changesOf()).some((r) => r.op === "create_deal" && r.record_id === deal.id && r.source === "ui"));
  assert.equal((await call(seller, "/api/cases", "POST", { company_name: "No workspace", new_deal: { name: "Nope deal" } })).status, 400);
  assert.equal((await call(seller, "/api/cases", "POST", { company_name: "Bad", workspace: "summit", new_deal: { name: "Nope deal", stage: "XX" } })).status, 400);
  assert.equal(gDeals("Nope deal").length, 0);
});

// ---- Ask Kritt ----
const askOnPrep = (cookie: string, message: string, caseId: string, extra: Record<string, unknown> = {}) => call(cookie, "/api/ask", "POST", { message, context: { page: "prep", workspace: "summit", case_id: caseId, ...extra } });

test("Ask: create_deal and create_company are proposed as cards, written only on Apply, logged as ask, undoable while empty", async () => {
  const c = await newCase(seller);
  summit.reset();
  script(use("propose_change", { summary: "New company and deal", changes: [
    { op: "create_company", name: "Askco AS", domain: "askco.example" },
    { op: "create_deal", company_id: co, name: "Northwind via Ask", stage: "MEETING", amount: 120000, currency: "NOK", date: "2026-12-15", workspace: "summit" },
  ] }), say("Two changes proposed."));
  const asked = await askOnPrep(seller, "create a company Askco and a Northwind deal", c.id);
  assert.equal(asked.status, 200);
  assert.deepEqual(asked.json.proposal.cards.map((k: any) => [k.op, k.record_type, k.field, k.editable]), [["create_company", "company", "New company", false], ["create_deal", "deal", "New deal", false]]);
  assert.match(asked.json.proposal.cards[1].after, /Northwind via Ask · MEETING · 120 000 NOK · closes 2026-12-15/);
  assert.deepEqual(summit.writes(), [], "proposing writes nothing");
  assert.equal(gDeals("Northwind via Ask").length, 0);

  const done = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id });
  assert.equal(done.json.applied, 2);
  const deal = gDeals("Northwind via Ask")[0];
  assert.deepEqual([deal.companyId, deal.stage, deal.closeDate], [co, "MEETING", "2026-12-15"]);
  assert.ok(summit.data.companies.some((x) => x.name === "Askco AS"));
  const rows = (await changesOf()).filter((r) => r.source === "ask" && ["create_company", "create_deal"].includes(r.op));
  assert.equal(rows.length >= 2, true);
  assert.deepEqual(done.json.results.map((r: any) => r.ok), [true, true]);

  const [companyChange, dealChange] = done.json.results.map((r: any) => r.change_id);
  assert.equal((await call(seller, `/api/changes/${dealChange}/undo`, "POST", {})).status, 200);
  assert.equal(gDeals("Northwind via Ask").length, 0);
  assert.ok(summit.data.companies.some((x) => x.id === co), "the existing company stays");
  assert.equal((await call(seller, `/api/changes/${companyChange}/undo`, "POST", {})).status, 200);
  assert.ok(!summit.data.companies.some((x) => x.name === "Askco AS"));
});

test("Ask: a company with deals will not be undone; a deal in a new company creates both and removes both while empty", async () => {
  const c = await newCase(seller);
  script(use("propose_change", { changes: [{ op: "create_deal", company_name: "Brandnew Ask Ltd", domain: "bn.example", name: "BN pilot", stage: "SCREENING" }] }), say("ok"));
  const asked = await askOnPrep(seller, "new deal at Brandnew Ask Ltd", c.id);
  assert.equal(asked.json.proposal.cards[0].field, "New company and deal");
  const done = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id });
  const dealChange = done.json.results[0].change_id;
  const newCo = summit.data.companies.find((x) => x.name === "Brandnew Ask Ltd")!;
  assert.equal(gDeals("BN pilot")[0].companyId, newCo.id);
  // A second deal lands on the company in Twenty: the company can no longer go with the first deal's undo.
  summit.data.opportunities.push({ id: randomUUID(), name: "Someone else's", stage: "NEW", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: newCo.id, pointOfContactId: null, ownerId: null });
  assert.equal((await call(seller, `/api/changes/${dealChange}/undo`, "POST", {})).status, 200);
  assert.equal(gDeals("BN pilot").length, 0);
  assert.ok(summit.data.companies.some((x) => x.id === newCo.id), "company kept: it has another deal");
  const asked2 = await askOnPrep(seller, "again", c.id).catch(() => null);
  void asked2;
});

test("Ask: link_case_to_deal from the prep page, with the case in the context; the wall and duplicates are guarded", async () => {
  const c = await newCase(seller);
  script(say("ok"));
  await askOnPrep(seller, "which case is this?", c.id);
  script(use("propose_change", { changes: [{ op: "link_case_to_deal", case_id: c.id, deal_id: D1 }] }), say("Proposed."));
  const asked = await askOnPrep(seller, "link this case to Northwind Pitch", c.id);
  const card = asked.json.proposal.cards[0];
  assert.deepEqual([card.op, card.record_type, card.record, card.before, card.after], ["link_case_to_deal", "case", "Prospect AS", "no deal", "Northwind Pitch"]);
  assert.equal((await call(seller, `/api/cases/${c.id}`)).json.case.opportunity_id, null, "not linked until Apply");
  const done = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id });
  assert.equal(done.json.applied, 1);
  const got = (await call(seller, `/api/cases/${c.id}`)).json.case;
  assert.deepEqual([got.workspace, got.opportunity_id, got.company_name], ["summit", D1, "Northwind"]);
  const logged = (await changesOf()).find((r) => r.id === done.json.results[0].change_id);
  assert.deepEqual([logged.source, logged.op, logged.record_type], ["ask", "link_case_to_deal", "case"]);
  assert.equal((await call(seller, `/api/changes/${logged.id}/undo`, "POST", {})).status, 200);
  assert.equal((await call(seller, `/api/cases/${c.id}`)).json.case.opportunity_id, null);

  // Guards: already linked, another seller's case, a case in the other workspace, an unknown case.
  const linked = await newCase(seller, { workspace: "summit", opportunity_id: D1 });
  const mine = await newCase(seller, { company_name: "Harbor only", workspace: "harbor" });
  const theirs = await newCase(other);
  script(use("propose_change", { changes: [{ op: "link_case_to_deal", case_id: linked.id, deal_id: D1 }, { op: "link_case_to_deal", case_id: theirs.id, deal_id: D1 }, { op: "link_case_to_deal", case_id: mine.id, deal_id: D1 }, { op: "link_case_to_deal", case_id: "case_nope", deal_id: D1 }] }), say("None."));
  const refused = await askOnPrep(seller, "link them all", c.id);
  assert.equal(refused.json.proposal, null, "every change was rejected, so no card");
});

test("Ask: create guards (duplicates, other workspace, missing fields, bad values) reject at proposal time and write nothing", async () => {
  const c = await newCase(seller);
  summit.reset();
  const bad = [
    { op: "create_deal", company_id: co, name: "Northwind Pitch" },
    { op: "create_deal", company_id: co, name: "Fine name", workspace: "harbor" },
    { op: "create_deal", name: "No company" },
    { op: "create_deal", company_id: co, name: "Bad stage", stage: "wat" },
    { op: "create_deal", company_id: co, name: "Bad date", date: "2026-13-01" },
    { op: "create_company", name: "Northwind" },
    { op: "create_company", name: "x" },
  ];
  script(use("propose_change", { changes: bad }), say("Rejected."));
  const out = await askOnPrep(seller, "make stuff", c.id);
  assert.equal(out.status, 200);
  assert.equal(out.json.proposal, null);
  assert.deepEqual(summit.writes(), []);
  // A duplicate that appears between proposal and Apply is caught at Apply.
  script(use("propose_change", { changes: [{ op: "create_deal", company_id: co, name: "Race deal" }] }), say("ok"));
  const asked = await askOnPrep(seller, "race", c.id);
  summit.data.opportunities.push({ id: randomUUID(), name: "Race deal", stage: "NEW", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
  const done = await call(seller, "/api/ask/apply", "POST", { proposal_id: asked.json.proposal.id });
  assert.equal(done.json.applied, 0);
  assert.match(done.json.results[0].error, /already exists/);
  assert.equal(gDeals("Race deal").length, 1);
});

test("the client files parse, the picker builds the right bodies, and the case page offers Link or create deal", async () => {
  const { pickerBody } = await import("../web/deal-picker-model.js");
  assert.deepEqual(pickerBody({ ws: "summit", company: { id: "c1", name: "A" } }, { deal: "d1" }), { workspace: "summit", opportunity_id: "d1" });
  assert.deepEqual(pickerBody({ ws: "summit", company: { id: "c1", name: "A" } }, { deal: "__new", name: " New deal ", stage: "MEETING", amount: "5", currency: "NOK", close: "2026-12-01" }), { workspace: "summit", company_id: "c1", new_deal: { name: "New deal", stage: "MEETING", amount: "5", currency: "NOK", close_date: "2026-12-01" } });
  assert.deepEqual(pickerBody({ ws: "harbor", company: { name: "B", domain: "b.no", isNew: true } }, { deal: "", name: "Deal B" }), { workspace: "harbor", new_company: { name: "B", domain: "b.no" }, new_deal: { name: "Deal B", stage: "SCREENING", amount: undefined, currency: undefined, close_date: undefined } });
  assert.throws(() => pickerBody({ ws: "harbor", company: null }, {}), /Pick a company/);
  assert.throws(() => pickerBody({ ws: "harbor", company: { id: "c" } }, { deal: "__new", name: "x" }), /name/);
  const src = readFileSync(path.join(web, "prep-studio.js"), "utf8");
  assert.match(src, /Link or create deal/);
  assert.match(src, /Open in Twenty/);
  assert.match(src, /Create a deal for this/);
});
