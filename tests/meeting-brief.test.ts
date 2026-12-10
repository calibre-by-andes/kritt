// "Who you're meeting": the brief on the live screen. Attendees with sources, the cite check on model items, LinkedIn only when Twenty
// stores it, the cache and Refresh, the workspace wall, another seller's 404, the owner's goal edit and the owner's corrections.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { AUTO } from "../src/i18n.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { briefHtml } from "../web/live-brief.js";
import { startStub } from "./twenty-stub.ts";
import { emptyBusinessCase } from "../src/business-case-model.ts";

// The spend gap between model rebuilds is off for most tests; the spend test turns it on.
process.env.KRITT_BRIEF_MIN_GAP_MS = "0";
const json = { "content-type": "application/json" };
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-brief-")), name);
const summit = await startStub("summit-key", "summit");
const harbor = await startStub("harbor-key", "harbor");
const env = (db: string) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
});

/** The model: it answers only the brief call. `script` builds the answer from the numbered facts in the prompt. */
const model = {
  calls: 0,
  script: (_content: string): Record<string, unknown> => ({ people: [] }),
  async create(body: Record<string, unknown>) {
    const tools = body.tools as { name: string }[] | undefined;
    if (tools?.[0]?.name !== "brief") throw new Error("unexpected model call");
    model.calls++;
    const content = String(((body.messages as { content: string }[])[0] ?? {}).content);
    return { content: [{ type: "tool_use", id: "tu_brief", name: "brief", input: model.script(content) }], usage: { input_tokens: 1000, output_tokens: 100 }, stop_reason: "tool_use" };
  },
};
const idOf = (content: string, needle: string) => new RegExp(`\\[(p\\d+f\\d+)\\][^\\n]*${needle}`).exec(content)?.[1] ?? "none";

const app = createApp(loadConfig(env(tmp("t.sqlite"))), { askClient: model as never });
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await summit.close(); await harbor.close(); });
const store = app.store;

async function signUp(email: string) {
  if (/owner/i.test(email) && !store.userByEmail(email)) store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, p: string, method = "GET", body?: unknown) {
  const r = await fetch(base + p, { method, headers: { cookie, ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, json: parsed, text };
}

const seller = await signUp("owner@example.com");
const other = await signUp("other@example.com");
const sellerId = store.userByEmail("owner@example.com")!.id;

const person = (first: string, last: string, extra: Record<string, unknown> = {}) => ({ id: randomUUID(), name: { firstName: first, lastName: last }, emails: { primaryEmail: null }, ...extra });
// ---- summit: Northwind, Anna (with a LinkedIn address) and Bo (without) ----
const co = randomUUID();
const D1 = randomUUID();
const anna = person("Anna", "Berg", { jobTitle: "CFO", companyId: co, linkedinLink: { primaryLinkUrl: "https://www.linkedin.com/in/anna-berg" } });
const bo = person("Bo", "Dahl", { jobTitle: "Head of IT", companyId: co });
summit.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
summit.data.people.push(anna, bo);
summit.data.opportunities.push({ id: D1, name: "Northwind AI Strategy", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: anna.id, ownerId: null, nextStep: "Send the Q1 calendar", nextStepDate: "2026-12-15" });
// ---- harbor: another account with its own people and steps, one of them also called Anna Berg ----
const coA = randomUUID();
const DA = randomUUID();
const zed = person("Zed", "Harbor", { jobTitle: "Founder", companyId: coA });
harbor.data.companies.push({ id: coA, name: "Fjord", domainName: { primaryLinkUrl: "fjord.no" } });
harbor.data.people.push(zed);
harbor.data.opportunities.push({ id: DA, name: "Fjord Pilot", stage: "SCREENING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: coA, pointOfContactId: zed.id, ownerId: null });

function meeting(ws: "summit" | "harbor", deal: string, company: string, title: string, goal: string | null) {
  const dc = store.dealCases.ensure(sellerId, { workspace: ws, opportunity_id: deal, company_id: company, title })!.row;
  const board = store.createBoard(sellerId, { opportunity_name: title, language: AUTO });
  store.setCrmLink(board.id, { workspace: ws, company_id: company, opportunity_id: deal });
  const row = store.live.create({ owner_id: sellerId, workspace: ws, opportunity_id: deal, deal_case_id: dc.id, mode: "real", board_id: board.id, goal });
  return { dc, board, row };
}
const step = (ws: string, deal: string, kind: any, summary: string, who: { twenty_id: string | null; name_as_typed: string }[], ts: string, extra: Record<string, unknown> = {}) =>
  store.caseEvents.add({ bot_id: "bot-test", owner_id: sellerId }, ws, { deal_id: deal, case_id: null }, { kind, people: who, summary, source: `https://x.test/${randomUUID()}`, provenance: "live", expires_at: null, caution_owner: null, supersedes: null, ...extra } as any, ts).event;

const G = meeting("summit", D1, co, "Northwind AI Strategy", "Agree who hosts the Q1 event");
store.caseNotes.upsert(G.dc.id, G.board.id, { name: "Anna Berg", org: "Northwind", side: "client" }, "manual");
store.caseNotes.upsert(G.dc.id, G.board.id, { name: "Bo Dahl", side: "client" }, "manual");
store.caseNotes.upsert(G.dc.id, G.board.id, { name: "Cleo Name", role: "Adviser", org: "Northwind", side: "client" }, "manual");
const intro = step("summit", D1, "meeting", "Intro from Per at the Oslo summit; Anna wants the board to see the plan", [{ twenty_id: anna.id, name_as_typed: "Anna Berg" }], "2026-10-01T09:00:00.000Z");
step("summit", D1, "email", "Sent the agenda, Anna replied she prefers morning slots", [{ twenty_id: anna.id, name_as_typed: "Anna Berg" }], "2026-11-20T09:00:00.000Z");
const caution = step("summit", D1, "caution", "Do not mention the 2025 price dispute", [{ twenty_id: anna.id, name_as_typed: "Anna Berg" }], "2026-11-21T09:00:00.000Z", { expires_at: "2099-01-01T00:00:00.000Z", caution_owner: "owner" });
store.workstreams.create(sellerId, "summit", D1, { kind: "event", title: "Q1 peer event", owner_us: "Me", owner_them: "Anna Berg", status: "agreed", next_step: "Confirm the venue", due: "2026-12-20", proof_ref: "" });
step("harbor", DA, "meeting", "HARBOR-ONLY Anna Berg asked for a discount", [{ twenty_id: null, name_as_typed: "Anna Berg" }], "2026-11-01T09:00:00.000Z");
const A = meeting("harbor", DA, coA, "Fjord Pilot", "Sign the pilot");
store.caseNotes.upsert(A.dc.id, A.board.id, { name: "Zed Harbor", side: "client" }, "manual");
store.caseNotes.upsert(A.dc.id, A.board.id, { name: "Cleo Name", side: "client" }, "manual");

const get = (id: string, who = seller) => call(who, `/api/live/${id}/brief`);

test("the brief lists each attendee with name, role and organisation, and every fact carries its source", async () => {
  const r = await get(G.row.id);
  assert.equal(r.status, 200);
  const names = r.json.people.map((p: any) => p.name).sort();
  assert.deepEqual(names, ["Anna Berg", "Bo Dahl", "Cleo Name"]);
  const a = r.json.people.find((p: any) => p.name === "Anna Berg");
  assert.equal(a.who.role.text, "CFO");
  assert.equal(a.who.role.sources[0].kind, "twenty");
  assert.equal(a.who.org.text, "Northwind");
  assert.ok(a.who.org.sources.length);
  assert.equal(a.how_met.source.text, "intro");
  assert.equal(a.how_met.date.text, "2026-10-01");
  assert.equal(a.how_met.source.sources[0].ref, intro.event_id);
  assert.match(a.know.commitments.map((i: any) => i.text).join(" "), /Confirm the venue/);
  assert.ok(a.know.commitments.every((i: any) => i.sources.length && i.sources[0].ref));
  assert.match(a.know.risks[0].text, /price dispute/);
  assert.equal(a.know.risks[0].sources[0].ref, caution.event_id);
  assert.equal(a.last.length, 2);
  assert.equal(a.hypothesis.text, "You are meeting Anna Berg to Agree who hosts the Q1 event");
  assert.match(r.json.account.line, /MEETING/);
  const cleo = r.json.people.find((p: any) => p.name === "Cleo Name");
  assert.equal(cleo.who.role.text, "Adviser");
  assert.equal(cleo.how_met.source.text, "unknown");
  assert.deepEqual(cleo.how_met.source.sources, []);
});

test("a model item without a valid cite is dropped, and a missing fact reads unknown", async () => {
  model.script = (content) => {
    const ev = idOf(content, "prefers morning");
    return { people: [{ ref: "p0", priorities: [{ text: "Wants the board to see the plan", cites: [ev] }, { text: "Made up with no cite", cites: [] }, { text: "Made up with a wrong id", cites: ["p9f9"] }], rapport: [{ text: "Prefers mornings", cites: [ev] }, { text: "Rapport from a workstream", cites: [idOf(content, "Q1 peer event")] }], asks: [{ text: "Venue details", cites: [ev] }] }] };
  };
  const r = await call(seller, `/api/live/${G.row.id}/brief/refresh`, "POST");
  assert.equal(r.status, 200);
  const p = r.json.people[0];
  assert.deepEqual(p.know.priorities.map((i: any) => i.text), ["Wants the board to see the plan"]);
  assert.equal(p.know.priorities[0].sources[0].kind, "event");
  assert.deepEqual(p.rapport.map((i: any) => i.text), ["Prefers mornings"], "rapport rests on our own records only");
  assert.equal(p.asks[0].text, "Venue details");
  assert.equal(p.avoid[0].text, "unknown");
  assert.deepEqual(p.avoid[0].sources, []);
  assert.equal(r.json.people[1].know.priorities[0].text, "unknown");
  assert.match(briefHtml(r.json, { briefUnknown: "unknown", briefNoOne: "", briefOwner: "You" } as any), /unknown/);
});

test("the LinkedIn address shows only when Twenty already stores one", async () => {
  const r = await get(G.row.id);
  const a = r.json.people.find((p: any) => p.name === "Anna Berg");
  const b = r.json.people.find((p: any) => p.name === "Bo Dahl");
  assert.equal(a.who.linkedin.text, "https://www.linkedin.com/in/anna-berg");
  assert.equal(a.who.linkedin.sources[0].kind, "twenty");
  assert.equal(b.who.linkedin.text, "unknown");
  assert.doesNotMatch(JSON.stringify(b), /linkedin\.com/);
});

test("a second read comes from the cache, and Refresh makes the brief again", async () => {
  model.script = () => ({ people: [] });
  await call(seller, `/api/live/${G.row.id}/brief/refresh`, "POST");
  const before = model.calls;
  const one = await get(G.row.id);
  const two = await get(G.row.id);
  assert.equal(model.calls, before, "no model call for a cached brief");
  assert.equal(two.json.generated_at, one.json.generated_at);
  await new Promise((r) => setTimeout(r, 5));
  const fresh = await call(seller, `/api/live/${G.row.id}/brief/refresh`, "POST");
  assert.equal(model.calls, before + 1);
  assert.notEqual(fresh.json.generated_at, one.json.generated_at);
});

test("the wall: a summit brief holds nothing from harbor, and the harbor brief nothing from summit", async () => {
  const g = await get(G.row.id);
  assert.doesNotMatch(g.text, /HARBOR-ONLY|Zed Harbor|Fjord|Sign the pilot/);
  const a = await get(A.row.id);
  assert.equal(a.status, 200);
  assert.deepEqual(a.json.people.map((p: any) => p.name).sort(), ["Cleo Name", "Zed Harbor"]);
  assert.doesNotMatch(a.text, /Northwind|price dispute|Q1 peer event|Agree who hosts/);
});

test("another seller's meeting is a 404 on every brief route", async () => {
  assert.equal((await get(G.row.id, other)).status, 404);
  assert.equal((await call(other, `/api/live/${G.row.id}/brief/refresh`, "POST")).status, 404);
  assert.equal((await call(other, `/api/live/${G.row.id}/brief/goal`, "PUT", { goal: "Take over" })).status, 404);
  assert.equal((await call(other, `/api/live/${G.row.id}/brief/person`, "PUT", { person_ref: "x", field: "role", value: "x" })).status, 404);
  assert.equal(store.live.get(sellerId, G.row.id).goal, "Agree who hosts the Q1 event");
});

test("the owner's edit of the hypothesis becomes the meeting goal, survives Refresh and makes the brief again", async () => {
  model.script = () => ({ people: [{ ref: "p0", hypothesis: { text: "Model sentence that must not replace the owner's goal", cites: ["c1"] } }] });
  const before = model.calls;
  const r = await call(seller, `/api/live/${G.row.id}/brief/goal`, "PUT", { goal: "  Get a yes\nto host the event  " });
  assert.equal(r.status, 200);
  assert.equal(model.calls, before + 1, "the rest of the brief is made again");
  assert.equal(store.live.get(sellerId, G.row.id).goal, "Get a yes to host the event");
  assert.equal(store.live.goalSource(G.row.id), "owner");
  assert.equal(r.json.people[0].hypothesis.text, "You are meeting Anna Berg to Get a yes to host the event");
  assert.equal(r.json.people[0].hypothesis.by, "owner");
  assert.equal(r.json.goal.by, "owner");
  const again = await call(seller, `/api/live/${G.row.id}/brief/refresh`, "POST");
  assert.equal(again.json.people[0].hypothesis.text, "You are meeting Anna Berg to Get a yes to host the event");
  assert.equal(store.live.get(sellerId, G.row.id).goal, "Get a yes to host the event");
  assert.equal((await call(seller, `/api/live/${G.row.id}/brief/goal`, "PUT", { goal: "   " })).status, 400);
});

test("a correction of a person overrides the derived fact, shows the source owner, survives Refresh and is never sent to Twenty", async () => {
  const brief = (await get(G.row.id)).json;
  const a = brief.people.find((p: any) => p.name === "Anna Berg");
  const twentyBefore = JSON.stringify(summit.data.people);
  const r = await call(seller, `/api/live/${G.row.id}/brief/person`, "PUT", { person_ref: a.ref, field: "role", value: "Chief Financial Officer" });
  assert.equal(r.status, 200);
  const fixed = r.json.people.find((p: any) => p.name === "Anna Berg");
  assert.equal(fixed.who.role.text, "Chief Financial Officer");
  assert.equal(fixed.who.role.sources[0].kind, "owner");
  await call(seller, `/api/live/${G.row.id}/brief/person`, "PUT", { person_ref: a.ref, field: "introduced_by", value: "Per Hansen" });
  const refreshed = (await call(seller, `/api/live/${G.row.id}/brief/refresh`, "POST")).json.people.find((p: any) => p.name === "Anna Berg");
  assert.equal(refreshed.who.role.text, "Chief Financial Officer");
  assert.equal(refreshed.how_met.introduced_by.text, "Per Hansen");
  assert.equal(refreshed.how_met.introduced_by.sources[0].kind, "owner");
  assert.equal(JSON.stringify(summit.data.people), twentyBefore, "Twenty is not written");
  const bad = await call(seller, `/api/live/${G.row.id}/brief/person`, "PUT", { person_ref: a.ref, field: "email", value: "x" });
  assert.equal(bad.status, 400);
  const nobody = await call(seller, `/api/live/${G.row.id}/brief/person`, "PUT", { person_ref: "name:nobody", field: "role", value: "x" });
  assert.equal(nobody.status, 404);
  const long = await call(seller, `/api/live/${G.row.id}/brief/person`, "PUT", { person_ref: a.ref, field: "org", value: "x".repeat(500) });
  assert.equal(long.json.people.find((p: any) => p.name === "Anna Berg").who.org.text.length, 160);
});

test("a correction in summit never shows in harbor, even for a person with the same reference", async () => {
  const g = (await get(G.row.id)).json.people.find((p: any) => p.name === "Cleo Name");
  const aBefore = (await get(A.row.id)).json.people.find((p: any) => p.name === "Cleo Name");
  assert.equal(g.ref, aBefore.ref, "both workspaces name Cleo the same way");
  await call(seller, `/api/live/${G.row.id}/brief/person`, "PUT", { person_ref: g.ref, field: "role", value: "Board chair" });
  const a = (await get(A.row.id)).json.people.find((p: any) => p.name === "Cleo Name");
  assert.notEqual(a.who.role.text, "Board chair");
  assert.ok(a.who.role.sources.every((s: any) => s.kind !== "owner"));
  assert.equal((await get(G.row.id)).json.people.find((p: any) => p.name === "Cleo Name").who.role.text, "Board chair");
});

// ---- review fixes ----
const otherId = store.userByEmail("other@example.com")!.id;
const D2 = randomUUID();
summit.data.opportunities.push({ id: D2, name: "Northwind Second Deal", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });

test("two readers of one meeting never see each other's cached brief", async () => {
  // A meeting of the other seller on a deal of its own, opened by the platform owner too.
  const D3 = randomUUID();
  summit.data.opportunities.push({ id: D3, name: "Northwind Third Deal", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
  const dc = store.dealCases.ensure(otherId, { workspace: "summit", opportunity_id: D3, company_id: co, title: "Northwind Third Deal" })!.row;
  const board = store.createBoard(otherId, { opportunity_name: "Northwind other", language: AUTO });
  store.setCrmLink(board.id, { workspace: "summit", company_id: co, opportunity_id: D3 });
  const row = store.live.create({ owner_id: otherId, workspace: "summit", opportunity_id: D3, deal_case_id: dc.id, mode: "real", board_id: board.id, goal: "Their own goal" });
  store.caseNotes.upsert(dc.id, board.id, { name: "Anna Berg", side: "client" }, "manual");
  step("summit", D3, "meeting", "MINE-ONLY private step on Anna", [{ twenty_id: anna.id, name_as_typed: "Anna Berg" }], "2026-11-25T09:00:00.000Z");
  store.caseEvents.add({ bot_id: "bot-test", owner_id: otherId }, "summit", { deal_id: D3, case_id: null }, { kind: "meeting", people: [{ twenty_id: anna.id, name_as_typed: "Anna Berg" }], summary: "THEIRS-ONLY step on Anna", source: `https://x.test/${randomUUID()}`, provenance: "live", expires_at: null, caution_owner: null, supersedes: null } as any, "2026-11-26T09:00:00.000Z");
  // Under the legacy seats of this file nobody reads another seller's meeting; the platform owner does once the seat is a held one.
  // Both are held accounts here, and the deal sits in a space, which is what lets the owner read the other seller's rows.
  store.database.prepare("UPDATE users SET seat = NULL, oidc_sub = 'sub-' || id WHERE id IN (?, ?)").run(sellerId, otherId);
  try {
  const space = await call(seller, "/api/spaces", "POST", { workspace: "summit", name: "Brief space", brand: "summit" });
  assert.equal(space.status, 201, space.text);
  store.spaces.placeDeal("summit", D3, space.json.id, sellerId);
  const member = await call(seller, `/api/spaces/${space.json.id}/members`, "POST", { email: "other@example.com", role: "associate", confirm: true });
  assert.equal(member.status, 200, member.text);
  const theirs = await get(row.id, other);
  assert.equal(theirs.status, 200);
  const mineRead = await get(row.id, seller);
  assert.equal(mineRead.status, 200, "the platform owner can open the meeting");
  assert.match(theirs.text, /THEIRS-ONLY/);
  assert.doesNotMatch(theirs.text, /MINE-ONLY/);
  assert.match(mineRead.text, /MINE-ONLY/);
  assert.doesNotMatch(mineRead.text, /THEIRS-ONLY/);
  const again = await get(row.id, other);
  assert.doesNotMatch(again.text, /MINE-ONLY/, "the second reader's build did not overwrite the first reader's cache");
  assert.equal((store.database.prepare("SELECT COUNT(*) AS n FROM meeting_briefs WHERE meeting_id = ?").get(row.id) as any).n, 2);
  // Only the meeting's owner sets its goal from the brief.
  const hijack = await call(seller, `/api/live/${row.id}/brief/goal`, "PUT", { goal: "Not yours" });
  assert.equal(hijack.status, 403);
  assert.equal(store.live.get(otherId, row.id).goal, "Their own goal");
  assert.equal(store.live.goalSource(row.id), null);
  } finally {
    store.database.prepare("UPDATE users SET seat = 'legacy' WHERE id IN (?, ?)").run(sellerId, otherId);
  }
});

test("a same-name person's step on another deal never appears, and a name-keyed correction stays on its deal", async () => {
  step("summit", D2, "meeting", "OTHERDEAL-SECRET another Anna Berg said she is leaving", [{ twenty_id: null, name_as_typed: "Anna Berg" }], "2026-11-27T09:00:00.000Z");
  step("summit", D2, "meeting", "OTHERDEAL-CLEO a different Cleo Name", [{ twenty_id: null, name_as_typed: "Cleo Name" }], "2026-11-27T10:00:00.000Z");
  const g = await call(seller, `/api/live/${G.row.id}/brief/refresh`, "POST");
  assert.doesNotMatch(g.text, /OTHERDEAL/);
  const M2 = meeting("summit", D2, co, "Northwind Second Deal", "Second goal");
  store.caseNotes.upsert(M2.dc.id, M2.board.id, { name: "Cleo Name", side: "client" }, "manual");
  const second = await get(M2.row.id);
  const cleo = second.json.people.find((p: any) => p.name === "Cleo Name");
  assert.notEqual(cleo.who.role.text, "Board chair", "the correction made on the first deal does not follow a typed name to another deal");
  assert.ok(cleo.who.role.sources.every((s: any) => s.kind !== "owner"));
  assert.equal(cleo.how_met.date.text, "2026-11-27", "its own deal's step does count there");
  assert.equal((await get(G.row.id)).json.people.find((p: any) => p.name === "Cleo Name").who.role.text, "Board chair");
});

test("a valid cite is not enough: counters, cautions and an introducer not named in the fact are refused", async () => {
  model.script = (content) => {
    const ev = idOf(content, "Intro from Per");
    const caution = idOf(content, "price dispute");
    return { people: [{ ref: "p0",
      priorities: [{ text: "Counter dressed as a priority", cites: ["c2"] }, { text: "A caution dressed as a priority", cites: [caution] }, { text: "Wants the plan at board level", cites: [ev] }],
      rapport: [{ text: "Rapport from a caution", cites: [caution] }, { text: "Met at the Oslo summit", cites: [ev] }],
      introduced_by: { text: "Kari Nordmann", cites: [ev] } }] };
  };
  const anyAnna = (await get(G.row.id)).json.people.find((p: any) => p.name === "Anna Berg");
  await call(seller, `/api/live/${G.row.id}/brief/person`, "PUT", { person_ref: anyAnna.ref, field: "introduced_by", value: "" });
  const r = await call(seller, `/api/live/${G.row.id}/brief/refresh`, "POST");
  const a = r.json.people.find((p: any) => p.name === "Anna Berg");
  assert.deepEqual(a.know.priorities.map((i: any) => i.text), ["Wants the plan at board level"]);
  assert.deepEqual(a.rapport.map((i: any) => i.text), ["Met at the Oslo summit"]);
  assert.equal(a.how_met.introduced_by.text, "unknown", "Kari Nordmann is not written in the cited fact");
  model.script = (content) => ({ people: [{ ref: "p0", introduced_by: { text: "Per", cites: [idOf(content, "Intro from Per")] } }] });
  const ok = await call(seller, `/api/live/${G.row.id}/brief/refresh`, "POST");
  assert.equal(ok.json.people.find((p: any) => p.name === "Anna Berg").how_met.introduced_by.text, "Per");
});

test("the cache goes stale when the goal, the attendees or the step log change", async () => {
  model.script = () => ({ people: [] });
  await get(G.row.id);
  const before = model.calls;
  await get(G.row.id);
  assert.equal(model.calls, before, "unchanged: from cache");
  step("summit", D1, "email", `New step ${randomUUID()}`, [{ twenty_id: anna.id, name_as_typed: "Anna Berg" }], "2026-11-28T09:00:00.000Z");
  await get(G.row.id);
  assert.equal(model.calls, before + 1, "a new step rebuilds the brief");
  store.caseNotes.upsert(G.dc.id, G.board.id, { name: "Dag New", side: "client" }, "manual");
  const r = await get(G.row.id);
  assert.equal(model.calls, before + 2, "a new attendee rebuilds the brief");
  assert.ok(r.json.people.some((p: any) => p.name === "Dag New"));
});

test("two concurrent first opens make one model call, and a rebuild inside the gap returns the cached brief with a hint", async () => {
  const fresh = meeting("summit", D2, co, "Northwind Second Deal", "Concurrent goal");
  store.caseNotes.upsert(fresh.dc.id, fresh.board.id, { name: "Eli Parallel", side: "client" }, "manual");
  model.script = () => ({ people: [] });
  const before = model.calls;
  const [a, b] = await Promise.all([get(fresh.row.id), get(fresh.row.id)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(model.calls, before + 1);
  process.env.KRITT_BRIEF_MIN_GAP_MS = "30000";
  try {
    const held = await call(seller, `/api/live/${fresh.row.id}/brief/refresh`, "POST");
    assert.equal(held.status, 200);
    assert.ok(held.json.fresh_in > 0 && held.json.fresh_in <= 30);
    assert.equal(model.calls, before + 1, "no model call inside the gap");
    assert.equal(held.json.generated_at, a.json.generated_at);
  } finally {
    process.env.KRITT_BRIEF_MIN_GAP_MS = "0";
  }
});

test("deleting a board removes its cached briefs, and the data export carries the corrections", async () => {
  const gone = meeting("summit", D2, co, "Northwind Gone", "To be deleted");
  store.caseNotes.upsert(gone.dc.id, gone.board.id, { name: "Fay Gone", side: "client" }, "manual");
  await get(gone.row.id);
  assert.equal((store.database.prepare("SELECT COUNT(*) AS n FROM meeting_briefs WHERE meeting_id = ?").get(gone.row.id) as any).n, 1);
  store.deleteBoard(sellerId, gone.board.id);
  assert.equal((store.database.prepare("SELECT COUNT(*) AS n FROM meeting_briefs WHERE meeting_id = ?").get(gone.row.id) as any).n, 0);
  const exported = store.exportUser(sellerId) as any;
  assert.ok(exported.person_corrections.some((c: any) => c.field === "role" && c.value === "Board chair"));
});

test("with no attendee list, the brief falls back to the people on the deal's business case", async () => {
  const solo = meeting("summit", randomUUID(), co, "Northwind Solo", null);
  store.dealCases.save(solo.dc.id, { ...emptyBusinessCase(), people: [{ id: "p1", name: "Dina Case", role: "", sources: [] }, { id: "p2", name: "Speaker1", role: "", sources: [] }] }, "user");
  const names = (await get(solo.row.id)).json.people.map((p: any) => p.name);
  assert.deepEqual(names, ["Dina Case"], "named case people only; a generic voice label is not a person");
  // A first name alone matches the one person at the company who has it, and takes their full name and role.
  store.dealCases.save(solo.dc.id, { ...emptyBusinessCase(), people: [{ id: "p3", name: "Bo", role: "", sources: [] }] }, "user");
  const bo2 = (await call(seller, `/api/live/${solo.row.id}/brief/refresh`, "POST")).json.people[0];
  assert.equal(bo2.name, "Bo Dahl");
  assert.equal(bo2.who.role.text, "Head of IT");
  // A first name alone also finds the one full name on this deal's steps that starts with it.
  store.dealCases.save(solo.dc.id, { ...emptyBusinessCase(), people: [{ id: "p4", name: "Fred", role: "", sources: [] }] }, "user");
  store.caseEvents.add({ bot_id: "bot-test", owner_id: sellerId }, "summit", { deal_id: solo.row.opportunity_id, case_id: null }, { kind: "email", people: [{ twenty_id: null, name_as_typed: "Fred Full" }], summary: "Fred asked for the Q1 calendar", source: `https://x.test/${randomUUID()}`, provenance: "live", expires_at: null, caution_owner: null, supersedes: null } as any, "2026-11-27T09:00:00.000Z");
  const fred = (await call(seller, `/api/live/${solo.row.id}/brief/refresh`, "POST")).json.people[0];
  assert.ok(fred.last.some((x: any) => /Q1 calendar/.test(x.text)), "the step on Fred Full counts for Fred");
});

// Last in the file: it deletes the seller's account.
test("deleting an account removes the briefs it read and the corrections it made", async () => {
  const n = (sql: string) => (store.database.prepare(sql).get(sellerId) as any).n;
  assert.ok(n("SELECT COUNT(*) AS n FROM meeting_briefs WHERE user_id = ?") > 0);
  assert.ok(n("SELECT COUNT(*) AS n FROM person_corrections WHERE owner_id = ?") > 0);
  store.deleteUserData(sellerId);
  assert.equal(n("SELECT COUNT(*) AS n FROM meeting_briefs WHERE user_id = ?"), 0);
  assert.equal(n("SELECT COUNT(*) AS n FROM person_corrections WHERE owner_id = ?"), 0);
});
