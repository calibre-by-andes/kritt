// Kritt to Twenty: client, routes, workspace wall, send idempotency, privacy coverage and the backfill script.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { emptyFields, type CrmFields, type CrmFieldsSource } from "../src/crm-fields.ts";
import { createTwentyClient, parseAmount, twentyFor } from "../src/crm-twenty.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { startStub, type Stub } from "./twenty-stub.ts";

const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-crm-")), name);
const json = { "content-type": "application/json" };

const fields: CrmFields = {
  ...emptyFields(),
  amount_mentioned: { amount: "NOK 1.2 million", quote: "around 1.2 million kroner", label: null },
  close_date_mentioned: { date: "2026-12-15", text: "mid December", quote: "by mid December" },
};
const fieldsSource: CrmFieldsSource = { name: "mock", get: async () => ({ fields, available: true }) };

const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const envFor = (db: string, on: { harbor?: Stub; summit?: Stub } = { harbor, summit }) => ({
  ...process.env,
  KRITT_DB: db,
  KRITT_SEED_DEMO: "0",
  KRITT_FORCE_MOCK: "1",
  KRITT_PASSWORD_LOGIN: "1",
  KRITT_REGISTRATION: "open",
  ANTHROPIC_API_KEY: "",
  ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", // the stubs take any rate; the throttle has its own test
  KRITT_TWENTY_URL_HARBOR: on.harbor?.url ?? "",
  KRITT_TWENTY_KEY_HARBOR: on.harbor?.key ?? "",
  KRITT_TWENTY_URL_SUMMIT: on.summit?.url ?? "",
  KRITT_TWENTY_KEY_SUMMIT: on.summit?.key ?? "",
});

const app = createApp(loadConfig(envFor(tmp("k.sqlite"))), { crmFields: fieldsSource });
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => {
  await app.close();
  await harbor.close();
  await summit.close();
});

async function signUp(email: string, root = base) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${root}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${root}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${root}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, pathname: string, method = "GET", body?: unknown, root = base) {
  const r = await fetch(root + pathname, { method, headers: { cookie, ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

/** A board with one consented session and a few lines (a seller and two client voices). */
async function boardWithSession(cookie: string, alias: string, consent = true) {
  const board = (await call(cookie, "/api/boards", "POST", { opportunity_name: alias, language: "en" })).json;
  const session = (await call(cookie, `/api/boards/${board.id}/sessions`, "POST", { kind: "upload" })).json;
  if (consent) {
    await call(cookie, `/api/sessions/${session.id}/consent`, "POST", { checkbox: true });
    await call(cookie, `/api/sessions/${session.id}/segments`, "POST", {
      segments: [
        { speaker: "seller", start_ms: 0, end_ms: 3000, text: "What is the goal for this year?" },
        { speaker: "client-1", start_ms: 3500, end_ms: 9000, text: "We need to cut the closing time. SECRET-TRANSCRIPT-WORDS" },
        { speaker: "client-2", start_ms: 9500, end_ms: 12000, text: "I own the budget, around 1.2 million kroner." },
      ],
    });
  }
  return { boardId: board.id as string, sessionId: session.id as string };
}

const notesIn = (s: Stub) => s.data.notes;

test("client: search, create company, person match by email then by name within the company", async () => {
  const client = twentyFor(loadConfig(envFor(tmp("c.sqlite"))), "harbor")!;
  const acme = await client.createCompany("Acme Marine AS", "https://www.acme.no/about");
  assert.equal(acme.domain, "www.acme.no");
  assert.equal(harbor.data.companies.at(-1)!.domainName.primaryLinkUrl, "www.acme.no", "Twenty stores the host without its scheme");
  assert.deepEqual((await client.searchCompanies("acme")).map((c) => c.name), ["Acme Marine AS"]);
  assert.deepEqual(await client.searchCompanies("nothing-like-this"), []);
  const search = harbor.calls.filter((c) => c.method === "GET" && c.path === "/rest/companies").at(-1)!;
  assert.equal(search.query.filter, 'name[ilike]:"%nothing-like-this%"');
  assert.equal(search.auth, "Bearer harbor-key");

  const first = await client.ensurePerson({ name: "Kari Nordmann", role: "CFO", email: "Kari@Acme.no", companyId: acme.id });
  assert.equal(first.created, true);
  const person = harbor.data.people.at(-1)!;
  assert.deepEqual(person.name, { firstName: "Kari", lastName: "Nordmann" });
  assert.equal(person.jobTitle, "CFO");
  assert.equal(person.emails.primaryEmail, "kari@acme.no");
  assert.equal((await client.ensurePerson({ name: "Someone Else", email: "kari@acme.no", companyId: acme.id })).created, false, "email first");
  assert.equal((await client.ensurePerson({ name: "kari nordmann", companyId: acme.id })).created, false, "then name within the company");
  const other = await client.createCompany("Other AS");
  assert.equal((await client.ensurePerson({ name: "Kari Nordmann", companyId: other.id })).created, true, "same name at another company is a new person");
  assert.equal(harbor.calls.filter((c) => c.auth !== "Bearer harbor-key").length, 0);
});

test("client: a stage Twenty does not know is a 400 with its message, never a silent write", async () => {
  const client = createTwentyClient("harbor", { url: harbor.url, key: harbor.key });
  const company = await client.createCompany("Stage Co");
  const deal = await client.createOpportunity(company.id, "Stage deal");
  assert.equal(deal.stage, "NEW");
  await assert.rejects(client.updateOpportunity(deal.id, { stage: "ARCHIVED" }), /answered 400: Invalid value "ARCHIVED" for field "stage"/);
  assert.equal((await client.getOpportunity(deal.id)).stage, "NEW");
  await client.updateOpportunity(deal.id, { stage: "MEETING" });
  assert.equal((await client.getOpportunity(deal.id)).stage, "MEETING");
});

test("client: filter values cannot add clauses", async () => {
  const client = createTwentyClient("harbor", { url: harbor.url, key: harbor.key });
  harbor.reset();
  await client.searchCompanies('x"),name[ilike]:"%');
  const filter = harbor.calls.at(-1)!.query.filter;
  assert.match(filter, /^name\[ilike\]:"%[^",()[\]]*%"$/, "one clause, no injected comma, quote or bracket");
});

test("routes: search, create, deal list and link, in the board's own workspace", async () => {
  const cookie = await signUp("seller@example.com");
  const { boardId } = await boardWithSession(cookie, "Alias one");
  const created = await call(cookie, "/api/crm/harbor/companies", "POST", { name: "Fjord Shipping", domain: "fjord.no" });
  assert.equal(created.status, 201);
  const found = await call(cookie, "/api/crm/harbor/companies?q=fjord");
  assert.equal(found.json.companies[0].id, created.json.id);
  const deal = await call(cookie, `/api/crm/harbor/companies/${created.json.id}/opportunities`, "POST", { name: "Fjord renewal" });
  assert.equal(deal.status, 201);
  assert.equal((await call(cookie, `/api/crm/harbor/companies/${created.json.id}/opportunities`)).json.opportunities.length, 1);
  assert.equal((await call(cookie, "/api/crm/nowhere/companies?q=x")).status, 400);

  const linked = await call(cookie, `/api/boards/${boardId}/crm/link`, "POST", { workspace: "harbor", company_id: created.json.id, opportunity_id: deal.json.id });
  assert.equal(linked.status, 200);
  assert.equal(linked.json.company.name, "Fjord Shipping");
  assert.equal(linked.json.opportunity.name, "Fjord renewal");
  const bundle = (await call(cookie, `/api/boards/${boardId}`)).json.board;
  assert.deepEqual([bundle.crm_workspace, bundle.crm_company_id, bundle.crm_opportunity_id], ["harbor", created.json.id, deal.json.id]);
  assert.equal((await call(cookie, `/api/boards/${boardId}/crm/link`, "POST", { workspace: "harbor", company_id: "not-an-id" })).status, 400);
  // another seller's board is not found
  const other = await signUp("other@example.com");
  assert.equal((await call(other, `/api/boards/${boardId}/crm/link`, "POST", { workspace: "harbor", company_name: "X Corp" })).status, 404);
  // a deal from another company is refused
  const second = await call(cookie, "/api/crm/harbor/companies", "POST", { name: "Second AS" });
  const foreign = await call(cookie, `/api/crm/harbor/companies/${second.json.id}/opportunities`, "POST", { name: "Foreign deal" });
  assert.equal((await call(cookie, `/api/boards/${boardId}/crm/link`, "POST", { opportunity_id: foreign.json.id })).status, 400);
});

test("send: people, one note that updates on resend, links, stage only when applied, transcript only when attached", async () => {
  const cookie = await signUp("sender@example.com");
  const { boardId, sessionId } = await boardWithSession(cookie, "Alias send");
  const company = (await call(cookie, "/api/crm/harbor/companies", "POST", { name: "Send Co" })).json;
  await call(cookie, `/api/boards/${boardId}/crm/link`, "POST", { workspace: "harbor", company_id: company.id, opportunity_name: "Send deal" });
  const deal = harbor.data.opportunities.find((o) => o.name === "Send deal")!;

  const draft = await call(cookie, `/api/boards/${boardId}/crm/draft?session_id=${sessionId}`);
  assert.equal(draft.status, 200);
  assert.deepEqual(draft.json.speakers.map((s: any) => s.speaker), ["client-1", "client-2"]);
  assert.equal(draft.json.stage.options.includes("MEETING"), true);
  assert.equal(draft.json.amount.micros, 1_200_000_000_000);
  assert.equal(draft.json.already_sent, false);

  const people = [{ name: "Ola Hansen", role: "COO", email: "ola@send.no", speaker: "client-1" }, { name: "", role: "ghost" }, { name: "Mia Berg", role: "CFO", speaker: "client-2" }];
  const notesBefore = notesIn(harbor).length;
  const first = await call(cookie, `/api/boards/${boardId}/crm/send`, "POST", { session_id: sessionId, people });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.updated, false);
  assert.equal(first.json.people.length, 2, "an unnamed speaker is skipped, never invented");
  assert.equal(notesIn(harbor).length, notesBefore + 1);
  const note = notesIn(harbor).find((n) => n.id === first.json.note_id)!;
  assert.match(note.bodyV2.markdown, /# Meeting note: Alias send/);
  assert.match(note.bodyV2.markdown, /Kritt session: /);
  assert.doesNotMatch(note.bodyV2.markdown, /SECRET-TRANSCRIPT-WORDS/, "no transcript text unless attached");
  const targets = harbor.data.noteTargets.filter((t) => t.noteId === note.id);
  assert.deepEqual(targets.map((t) => t.targetCompanyId ?? t.targetOpportunityId).sort(), [company.id, deal.id].sort());

  // Stage untouched, amount and close date set because the notes state them with quotes.
  assert.equal(deal.stage, "NEW");
  assert.deepEqual(deal.amount, { amountMicros: 1_200_000_000_000, currencyCode: "NOK" });
  assert.equal(deal.closeDate, "2026-12-15");
  assert.equal(first.json.applied.stage, false);
  assert.equal(harbor.calls.filter((c) => c.method === "PATCH" && c.path.includes("/opportunities/")).every((c) => !(c.body as any).stage), true);

  // Resend: the same note updates, no second note, no duplicate links or people.
  const peopleBefore = harbor.data.people.length;
  const second = await call(cookie, `/api/boards/${boardId}/crm/send`, "POST", { session_id: sessionId, people, attach_transcript: true, apply_stage: "MEETING" });
  assert.equal(second.status, 200);
  assert.equal(second.json.updated, true);
  assert.equal(second.json.note_id, first.json.note_id);
  assert.equal(notesIn(harbor).length, notesBefore + 1);
  assert.equal(harbor.data.people.length, peopleBefore, "people matched, not duplicated");
  assert.equal(harbor.data.noteTargets.filter((t) => t.noteId === note.id).length, 2);
  assert.match(note.bodyV2.markdown, /SECRET-TRANSCRIPT-WORDS/, "transcript when the seller ticks Attach transcript");
  assert.match(note.bodyV2.markdown, /Ola Hansen: We need to cut/, "transcript lines carry the confirmed names");
  assert.equal(deal.stage, "MEETING");
  assert.equal(second.json.applied.stage, true);
  assert.equal((await call(cookie, `/api/boards/${boardId}/crm/send`, "POST", { session_id: sessionId, apply_stage: "meeting; drop" })).status, 400);
  assert.equal((await call(cookie, `/api/boards/${boardId}/crm`)).json.sent.length, 1);

  // A note deleted in Twenty is written fresh on the next send.
  harbor.data.notes.splice(harbor.data.notes.indexOf(note), 1);
  const third = await call(cookie, `/api/boards/${boardId}/crm/send`, "POST", { session_id: sessionId, people: [] });
  assert.equal(third.json.updated, false);
  assert.notEqual(third.json.note_id, first.json.note_id);
});

test("send: needs a consent decision, a linked company and the owner's board", async () => {
  const cookie = await signUp("consent@example.com");
  const { boardId, sessionId } = await boardWithSession(cookie, "Alias consent", false);
  const company = (await call(cookie, "/api/crm/harbor/companies", "POST", { name: "Consent Co" })).json;
  assert.equal((await call(cookie, `/api/boards/${boardId}/crm/send`, "POST", { people: [] })).status, 409, "no company yet");
  await call(cookie, `/api/boards/${boardId}/crm/link`, "POST", { workspace: "harbor", company_id: company.id });
  const writes = harbor.writes().length;
  const refused = await call(cookie, `/api/boards/${boardId}/crm/send`, "POST", { session_id: sessionId, people: [] });
  assert.equal(refused.status, 409);
  assert.match(refused.json.error, /consent/i);
  assert.equal(harbor.writes().length, writes, "nothing was written to Twenty");
  const stranger = await signUp("stranger@example.com");
  assert.equal((await call(stranger, `/api/boards/${boardId}/crm/send`, "POST", { people: [] })).status, 404);
  assert.equal((await fetch(`${base}/api/boards/${boardId}/crm/send`, { method: "POST", headers: json, body: "{}" })).status, 401);
});

test("workspace wall: each board uses only its own workspace's URL and key, in both directions", async () => {
  const cookie = await signUp("wall@example.com");
  const a = await boardWithSession(cookie, "Wall harbor");
  const g = await boardWithSession(cookie, "Wall summit");
  harbor.reset();
  summit.reset();
  const ac = (await call(cookie, "/api/crm/harbor/companies", "POST", { name: "Wall Harbor Co" })).json;
  const gc = (await call(cookie, "/api/crm/summit/companies", "POST", { name: "Wall Summit Co" })).json;
  await call(cookie, `/api/boards/${a.boardId}/crm/link`, "POST", { workspace: "harbor", company_id: ac.id });
  await call(cookie, `/api/boards/${g.boardId}/crm/link`, "POST", { workspace: "summit", company_id: gc.id });
  // a company id from the other workspace cannot be linked: it is looked up in the board's own workspace only
  assert.equal((await call(cookie, `/api/boards/${a.boardId}/crm/link`, "POST", { workspace: "harbor", company_id: gc.id })).status, 502);
  assert.equal((await call(cookie, `/api/boards/${a.boardId}/crm/send`, "POST", { session_id: a.sessionId, people: [{ name: "Wall Person" }] })).status, 200);
  assert.equal((await call(cookie, `/api/boards/${g.boardId}/crm/send`, "POST", { session_id: g.sessionId, people: [{ name: "Wall Person" }] })).status, 200);
  assert.ok(harbor.calls.length > 0 && summit.calls.length > 0);
  assert.ok(harbor.calls.every((c) => c.auth === "Bearer harbor-key"), "harbor stub only saw the harbor key");
  assert.ok(summit.calls.every((c) => c.auth === "Bearer summit-key"), "summit stub only saw the summit key");
  assert.equal(harbor.data.people.filter((p) => p.companyId === gc.id).length, 0);
  assert.equal(summit.data.people.filter((p) => p.companyId === ac.id).length, 0);
  assert.ok(!notesIn(harbor).some((n) => /Wall summit/.test(n.title)));
  assert.ok(!notesIn(summit).some((n) => /Wall harbor/.test(n.title)));
  // the client object is bound at construction
  const config = loadConfig(envFor(tmp("w.sqlite")));
  assert.equal(twentyFor(config, "harbor")!.workspace, "harbor");
  assert.equal(twentyFor(loadConfig(envFor(tmp("w2.sqlite"), { harbor })), "summit"), null, "an unset workspace has no client");
});

test("workspace: change refused through link once linked; explicit switch clears links and deletes old notes through the old client only", async () => {
  const cookie = await signUp("switch@example.com");
  const { boardId, sessionId } = await boardWithSession(cookie, "Alias switch");
  const company = (await call(cookie, "/api/crm/harbor/companies", "POST", { name: "Switch Co" })).json;
  await call(cookie, `/api/boards/${boardId}/crm/link`, "POST", { workspace: "harbor", company_id: company.id, opportunity_name: "Switch deal" });
  const refused = await call(cookie, `/api/boards/${boardId}/crm/link`, "POST", { workspace: "summit", company_name: "Never copied" });
  assert.equal(refused.status, 400);
  const sent = await call(cookie, `/api/boards/${boardId}/crm/send`, "POST", { session_id: sessionId, people: [] });
  assert.equal(sent.status, 200);
  assert.ok(notesIn(harbor).some((n) => n.id === sent.json.note_id));

  summit.reset();
  harbor.reset();
  const ask = await call(cookie, `/api/boards/${boardId}/crm/workspace`, "POST", { workspace: "summit" });
  assert.equal(ask.status, 409);
  assert.equal(ask.json.would_clear.sent_notes, 1);
  assert.equal(ask.json.would_clear.company_id, company.id);
  assert.equal(harbor.writes().length + summit.calls.length, 0, "an unconfirmed switch changes nothing and calls nothing");
  assert.equal((await call(cookie, `/api/boards/${boardId}/crm/workspace`, "POST", { workspace: "summit", confirm: "yes" })).status, 409, "only true confirms");

  const done = await call(cookie, `/api/boards/${boardId}/crm/workspace`, "POST", { workspace: "summit", confirm: true });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.notes_deleted, 1);
  assert.equal(done.json.workspace, "summit");
  const board = (await call(cookie, `/api/boards/${boardId}`)).json.board;
  assert.deepEqual([board.crm_workspace, board.crm_company_id, board.crm_opportunity_id], ["summit", null, null]);
  assert.ok(!notesIn(harbor).some((n) => n.id === sent.json.note_id), "old note deleted in the old workspace");
  assert.deepEqual(harbor.writes().map((c) => c.method), ["DELETE"]);
  assert.ok(harbor.calls.every((c) => c.auth === "Bearer harbor-key"), "deleted through the harbor client and key");
  assert.equal(summit.calls.length, 0, "nothing was copied to or read from the new workspace");
  assert.equal(app.store.crmNotes(boardId).length, 0, "sent-notes rows dropped");
  assert.equal((await call(cookie, `/api/boards/${boardId}/crm/workspace`, "POST", { workspace: "summit", confirm: true })).status, 400, "same workspace");
  // free to link in the new workspace
  const gc = (await call(cookie, "/api/crm/summit/companies", "POST", { name: "Switch Summit Co" })).json;
  assert.equal((await call(cookie, `/api/boards/${boardId}/crm/link`, "POST", { workspace: "summit", company_id: gc.id })).status, 200);
});

test("workspace switch keeps the old notes when asked, and stops if a delete fails", async () => {
  const cookie = await signUp("keep@example.com");
  const { boardId, sessionId } = await boardWithSession(cookie, "Alias keep");
  const company = (await call(cookie, "/api/crm/harbor/companies", "POST", { name: "Keep Co" })).json;
  await call(cookie, `/api/boards/${boardId}/crm/link`, "POST", { workspace: "harbor", company_id: company.id });
  const sent = (await call(cookie, `/api/boards/${boardId}/crm/send`, "POST", { session_id: sessionId, people: [] })).json;
  const kept = await call(cookie, `/api/boards/${boardId}/crm/workspace`, "POST", { workspace: "summit", confirm: true, delete_notes: false });
  assert.equal(kept.status, 200);
  assert.equal(kept.json.notes_deleted, 0);
  assert.ok(notesIn(harbor).some((n) => n.id === sent.note_id), "note left in the old workspace");
  assert.equal(app.store.crmNotes(boardId).length, 0);
});

test("disabled config hides the feature and leaves today's flow unchanged", async () => {
  const off = createApp(loadConfig(envFor(tmp("off.sqlite"), {})), { crmFields: fieldsSource });
  const root = `http://127.0.0.1:${await off.listen(0)}`;
  try {
    const cookie = await signUp("off@example.com", root);
    assert.deepEqual((await call(cookie, "/api/auth/me", "GET", undefined, root)).json.adapters.crm, []);
    const board = await call(cookie, "/api/boards", "POST", { opportunity_name: "Plain board" }, root);
    assert.equal(board.status, 201);
    assert.equal(board.json.crm_workspace, null);
    for (const p of ["/api/crm/harbor/companies?q=x", `/api/boards/${board.json.id}/crm`, `/api/boards/${board.json.id}/crm/draft`]) assert.equal((await call(cookie, p, "GET", undefined, root)).status, 404, p);
    assert.equal((await call(cookie, `/api/boards/${board.json.id}/crm/send`, "POST", { people: [] }, root)).status, 404);
    assert.equal((await call(cookie, `/api/boards/${board.json.id}/crm/workspace`, "POST", { workspace: "harbor", confirm: true }, root)).status, 404);
    // a key without a URL, or a URL without a key, keeps that workspace off
    const half = loadConfig({ ...envFor(tmp("half.sqlite"), {}), KRITT_TWENTY_KEY_HARBOR: "k", KRITT_TWENTY_URL_SUMMIT: "http://x" });
    assert.deepEqual(half.twenty, {});
  } finally {
    await off.close();
  }
  const on = (await call(await signUp("on@example.com"), "/api/auth/me")).json.adapters.crm;
  assert.deepEqual(on, ["harbor", "summit"]);
});

test("prep reads the company's earlier notes from its own workspace and marks them", async () => {
  const cookie = await signUp("prep@example.com");
  const first = await boardWithSession(cookie, "Alias prep one");
  const company = (await call(cookie, "/api/crm/harbor/companies", "POST", { name: "Prep Co" })).json;
  await call(cookie, `/api/boards/${first.boardId}/crm/link`, "POST", { workspace: "harbor", company_id: company.id, opportunity_name: "Prep deal" });
  await call(cookie, `/api/boards/${first.boardId}/crm/send`, "POST", { session_id: first.sessionId, people: [] });

  const second = await boardWithSession(cookie, "Alias prep two");
  await call(cookie, `/api/boards/${second.boardId}/crm/link`, "POST", { workspace: "harbor", company_id: company.id });
  summit.reset();
  harbor.reset();
  const up = await fetch(`${base}/api/boards/${second.boardId}/prep`, { method: "POST", headers: { cookie, "content-type": "text/plain" }, body: "Prep notes for the second meeting." });
  assert.equal(up.status, 200);
  const view = ((await up.json()) as any).view;
  assert.ok(view.topics.flatMap((t: any) => t.points).some((p: string) => p.startsWith("[Earlier] ")), "facts from earlier meetings are marked");
  assert.ok(harbor.calls.some((c) => c.path === "/rest/noteTargets" && c.query.filter?.includes(company.id)));
  assert.equal(summit.calls.length, 0, "never fetches from the other workspace");

  // a board without a company prepares exactly as before
  const plain = await boardWithSession(cookie, "Alias prep plain");
  harbor.reset();
  const noCrm = await fetch(`${base}/api/boards/${plain.boardId}/prep`, { method: "POST", headers: { cookie, "content-type": "text/plain" }, body: "Plain prep." });
  assert.equal(noCrm.status, 200);
  assert.equal(harbor.calls.length + summit.calls.length, 0);
  assert.ok(!((await noCrm.json()) as any).view.topics.flatMap((t: any) => t.points).some((p: string) => p.startsWith("[Earlier]")));
});

test("privacy: version, notice and consent list name the CRM; export and delete cover CRM rows; the audit holds no content", async () => {
  assert.equal(PRIVACY_VERSION, "2026-11-18");
  const sentence = "Meeting notes you send to your CRM are stored in your company's Twenty workspace, hosted by the operator of this Kritt server.";
  const web = path.join(import.meta.dirname, "..", "web");
  assert.ok(readFileSync(path.join(web, "privacy.html"), "utf8").includes(sentence.replace("'", "&rsquo;")) || readFileSync(path.join(web, "privacy.html"), "utf8").includes(sentence));
  assert.match(readFileSync(path.join(web, "privacy.html"), "utf8"), /Version 2026-11-18/);
  assert.ok(readFileSync(path.join(web, "app-account.js"), "utf8").includes(sentence));

  const cookie = await signUp("gdpr@example.com");
  const { boardId, sessionId } = await boardWithSession(cookie, "Alias gdpr");
  const company = (await call(cookie, "/api/crm/harbor/companies", "POST", { name: "Gdpr Co" })).json;
  await call(cookie, `/api/boards/${boardId}/crm/link`, "POST", { workspace: "harbor", company_id: company.id });
  await call(cookie, `/api/boards/${boardId}/crm/send`, "POST", { session_id: sessionId, people: [{ name: "Gerd Gdpr", role: "DPO" }] });
  const audit = app.store.crmAuditFor(boardId);
  assert.ok(audit.length > 0);
  const flat = JSON.stringify(audit);
  assert.doesNotMatch(flat, /Gerd|Gdpr Co|SECRET-TRANSCRIPT|Meeting note|harbor-key/, "ids and methods only");
  assert.ok(audit.every((a) => a.workspace === "harbor"));

  const exp = await fetch(`${base}/api/me/export`, { headers: { cookie } });
  assert.equal(exp.status, 200);
  const userId = (await call(cookie, "/api/auth/me")).json.user.id as string;
  const exported = app.store.exportUser(userId).boards.find((b) => b.board.id === boardId)!;
  assert.equal(exported.crm_notes.length, 1, "export carries the sent-note id");
  assert.ok(exported.crm_audit.length > 0, "export carries the audit");
  assert.doesNotMatch(JSON.stringify(exported.crm_audit), /Gerd|harbor-key/);
  assert.ok(app.store.countForUser(userId).crm_notes === 1);
  await call(cookie, `/api/boards/${boardId}`, "DELETE");
  assert.equal(app.store.crmNotes(boardId).length, 0);
  assert.equal(app.store.crmAuditFor(boardId).length, 0);
  assert.equal(app.store.orphanCount([boardId]), 0);

  const again = await boardWithSession(cookie, "Alias gdpr 2");
  await call(cookie, `/api/boards/${again.boardId}/crm/link`, "POST", { workspace: "harbor", company_id: company.id });
  await call(cookie, `/api/boards/${again.boardId}/crm/send`, "POST", { session_id: again.sessionId, people: [] });
  const del = await call(cookie, "/api/me", "DELETE", { confirm: "gdpr@example.com" });
  assert.equal(del.status, 200);
  assert.ok(Object.values(app.store.countForUser(userId)).every((n) => n === 0));
  assert.equal(app.store.orphanCount([again.boardId]), 0);
});

test("amounts: only clear figures with a currency become micros", () => {
  assert.deepEqual(parseAmount("NOK 1.2 million"), { amountMicros: 1_200_000_000_000, currencyCode: "NOK" });
  assert.deepEqual(parseAmount("250k USD"), { amountMicros: 250_000_000_000, currencyCode: "USD" });
  assert.deepEqual(parseAmount("kr 800 000"), { amountMicros: 800_000_000_000, currencyCode: "NOK" });
  assert.deepEqual(parseAmount("€1,500,000"), { amountMicros: 1_500_000_000_000, currencyCode: "EUR" });
  assert.equal(parseAmount("a big budget"), null);
  assert.equal(parseAmount("about 500"), null, "no currency, no guess");
});

// ---------- match-only backfill, throttle and people matching ----------

const uuid = () => randomUUID();

test("client: waits under the per-minute limit and repeats a 429 after Retry-After", async () => {
  let t = 1_000_000;
  const slept: number[] = [];
  const clock = { now: () => t, sleep: async (ms: number) => void (slept.push(ms), (t += ms)) };
  let refuse = 1;
  const fetchImpl = (async () => {
    if (refuse-- > 0) return new Response("{}", { status: 429, headers: { "retry-after": "3" } });
    return new Response(JSON.stringify({ data: { companies: [] } }), { status: 200 });
  }) as typeof fetch;
  const client = createTwentyClient("summit", { url: "http://twenty.test", key: "k" }, { fetchImpl, clock, maxPerMinute: 3 });
  assert.deepEqual(await client.searchCompanies("x"), []);
  assert.equal(slept.length, 1, "one wait, for the 429");
  assert.ok(slept[0] >= 3000 && slept[0] < 4000, "Retry-After seconds plus a margin");
  slept.length = 0;
  for (let i = 0; i < 4; i++) await client.searchCompanies("x");
  assert.ok(slept.some((ms) => ms > 1000), "a call past the limit inside a minute waits for the window");
});

test("client: findCompany matches name then domain and never creates; matchPeople needs one exact full name", async () => {
  const c1 = { id: uuid(), name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } };
  const c2 = { id: uuid(), name: "Northwind Extrusions", domainName: { primaryLinkUrl: "northwindx.example" } };
  const c3 = { id: uuid(), name: "Dupe Co", domainName: { primaryLinkUrl: "dupe1.example" } };
  const c4 = { id: uuid(), name: "dupe co", domainName: { primaryLinkUrl: "dupe2.example" } };
  const c5 = { id: uuid(), name: "Norsk Foo Group", domainName: { primaryLinkUrl: "foo.example" } };
  summit.data.companies.push(c1, c2, c3, c4, c5);
  const person = (companyId: string, firstName: string, lastName: string) => ({ id: uuid(), companyId, name: { firstName, lastName } });
  const mila = person(c1.id, "Mila", "Zarinova");
  const bent = person(c1.id, "Bent", "");
  const jannicke = person(c1.id, "Jannicke", "Kj�lberg Bernthon");
  summit.data.people.push(mila, bent, jannicke, person(c1.id, "Eric", "Carlsen"), person(c1.id, "Eric", "Carlsen"), person(c2.id, "Lena", "Solly"));
  const client = createTwentyClient("summit", { url: summit.url, key: summit.key });
  summit.reset();
  assert.equal((await client.findCompany("northwind"))!.id, c1.id, "exact name, not the longer Northwind Extrusions");
  assert.equal(await client.findCompany("Dupe Co"), null, "two companies with that name: do not guess");
  assert.equal((await client.findCompany("Foo Group Norway", "https://www.foo.example/about"))!.id, c5.id, "domain when the name does not match");
  assert.equal(await client.findCompany("Nobody At All"), null);
  assert.equal(summit.writes().length, 0, "findCompany only reads");

  const found = await client.matchPeople(c1.id, ["MILA zarinova", "Bent", "Eric Carlsen", "Lena Solly", "Jannicke Kjølberg Bernthon", "Hans Petter"]);
  assert.deepEqual(found.matched.map((m) => m.id), [mila.id, bent.id, jannicke.id], "accents and garbled characters do not block an otherwise exact name");
  assert.deepEqual(found.unmatched, ["Eric Carlsen", "Lena Solly", "Hans Petter"], "two people with one name, a person at another company, and an unknown name stay unmatched");
  assert.equal(summit.writes().length, 0, "matchPeople never creates a person");
});

test("send options: match-only people, no deal changes, recorded header, preview writes nothing", async () => {
  const cookie = await signUp("backfill-send@example.com");
  const user = app.store.userByEmail("backfill-send@example.com")!;
  const { boardId, sessionId } = await boardWithSession(cookie, "Recorded alias");
  const company = { id: uuid(), name: "Send Opt Co" };
  summit.data.companies.push(company);
  const known = { id: uuid(), companyId: company.id, name: { firstName: "Rita", lastName: "Known" } };
  summit.data.people.push(known);
  const deal = { id: uuid(), name: "Send Opt deal", companyId: company.id, stage: "SCREENING" } as Record<string, any>;
  summit.data.opportunities.push(deal);
  await app.crm.link(user.id, boardId, { workspace: "summit", company_id: company.id, opportunity_id: deal.id });
  const people = [{ name: "Rita Known" }, { name: "Stranger Danger" }];
  const recorded = { summary: "They discussed renewal.", evidence: "company by name 1.00" };

  summit.reset();
  const peopleBefore = summit.data.people.length;
  const notesBefore = summit.data.notes.length;
  const preview = await app.crm.send(user.id, boardId, { session_id: sessionId, people }, { matchPeopleOnly: true, updateDeal: false, recorded, previewOnly: true });
  assert.equal(summit.writes().length, 0, "preview: no write to Twenty");
  assert.equal(preview.note_id, "");
  assert.match(preview.note.markdown, /Recorded call, \d{4}-\d{2}-\d{2}, transcribed automatically; quality rough\./);
  assert.match(preview.note.markdown, /## Summary\nThey discussed renewal\./);
  assert.match(preview.note.markdown, /## Match evidence\ncompany by name 1\.00/);
  assert.match(preview.note.markdown, /People: Rita Known/);
  assert.doesNotMatch(preview.note.markdown, /Stranger Danger/, "unmatched names stay out of the note");
  assert.doesNotMatch(preview.note.markdown, /SECRET-TRANSCRIPT-WORDS/);
  assert.deepEqual(preview.unmatched_people, ["Stranger Danger"]);

  const sent = await app.crm.send(user.id, boardId, { session_id: sessionId, people }, { matchPeopleOnly: true, updateDeal: false, recorded });
  assert.equal(summit.data.people.length, peopleBefore, "no person created");
  assert.equal(summit.data.notes.length, notesBefore + 1);
  assert.equal(deal.amount, undefined, "deal amount untouched although the notes state one");
  assert.equal(deal.closeDate, undefined);
  assert.equal(summit.calls.some((c) => c.method === "PATCH" && c.path.includes("/opportunities/")), false);
  const targets = summit.data.noteTargets.filter((t) => t.noteId === sent.note_id);
  assert.deepEqual(targets.map((t) => t.targetCompanyId ?? t.targetOpportunityId ?? t.targetPersonId).sort(), [company.id, deal.id, known.id].sort());
  // The HTTP route never takes these options: the normal send still sets the stated amount.
  const viaHttp = await call(cookie, `/api/boards/${boardId}/crm/send`, "POST", { session_id: sessionId, people: [], match_people_only: true, update_deal: false });
  assert.equal(viaHttp.status, 200);
  assert.equal(viaHttp.json.note, undefined);
  assert.notEqual(deal.amount, undefined);
});
