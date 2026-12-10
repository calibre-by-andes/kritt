// Deal board: per-workspace deals, coverage across boards, timeline merge, stage change after confirm, cache and throttle, access.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { createTwentyClient } from "../src/crm-twenty.ts";
import { aggregateCoverage, daysBetween, isStale, mergeTimeline, noteDate, parseNextStep, pickNextStep, type KrittMeeting, type NoteMeeting } from "../src/deals.ts";
import { createDeals } from "../src/deals-routes.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-deals-")), name);
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const env = (db: string, on: { harbor?: typeof harbor; summit?: typeof summit } = { harbor, summit }) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000",
  KRITT_TWENTY_URL_HARBOR: on.harbor?.url ?? "", KRITT_TWENTY_KEY_HARBOR: on.harbor?.key ?? "", KRITT_TWENTY_URL_SUMMIT: on.summit?.url ?? "", KRITT_TWENTY_KEY_SUMMIT: on.summit?.key ?? "",
});
const app = createApp(loadConfig(env(tmp("d.sqlite"))));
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

// ---- seed: Summit has the real-looking data, Harbor has one unrelated deal ----
const gNorthwind = randomUUID(), gTele = randomUUID(), gD1 = randomUUID(), gD2 = randomUUID(), gD3 = randomUUID(), aDeal = randomUUID(), aCo = randomUUID();
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const note = (title: string, markdown: string) => ({ id: randomUUID(), createdAt: "2026-11-15T21:00:00.000Z", title, bodyV2: { markdown } });
const nRecorded = note("Kritt: Northwind renewal (2026-08-10)", "# Meeting note: Northwind renewal\n\n**Recorded call, 2026-08-10, transcribed automatically; quality rough.**\n\n## Summary\nThey want a single agreement.\n- Date: 2026-08-10\n");
const nWritten = note("Kritt: Northwind renewal (2026-09-01)", "# Meeting note: Northwind renewal\n- Date: 2026-09-01\n\n## Neste steg\n- Send the benchmark pack | Eier: selger | innen 2026-09-12\n");
const nSentByKritt = note("Kritt: Board one (2026-10-01)", "# Meeting note\n- Date: 2026-10-01\n");
const person = (first: string, last: string, title: string, company: string) => ({ id: randomUUID(), name: { firstName: first, lastName: last }, jobTitle: title, emails: { primaryEmail: "" }, companyId: company });
const pAnna = person("Anna", "Berg", "CIO", gNorthwind), pOla = person("Ola", "Nordmann", "Head of Procurement", gNorthwind);
summit.data.companies.push({ id: gNorthwind, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } }, { id: gTele, name: "Telvik", domainName: { primaryLinkUrl: "telvik.no" } });
summit.data.opportunities.push(
  { id: gD1, name: "Northwind full renewal", stage: "MEETING", amount: { amountMicros: 90_000_000_000, currencyCode: "USD" }, closeDate: inDays(5), companyId: gNorthwind, pointOfContactId: pAnna.id, ownerId: null },
  { id: gD2, name: "Telvik CISO seat", stage: "SCREENING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: gTele, pointOfContactId: null, ownerId: null },
  { id: gD3, name: "Old Telvik deal", stage: "LOST", amount: { amountMicros: 5_000_000_000, currencyCode: "NOK" }, closeDate: "2026-01-01", companyId: gTele, pointOfContactId: null, ownerId: null },
);
summit.data.people.push(pAnna, pOla);
const nCompanyOnly = note("Kritt: Northwind intro (2026-07-01)", "# Meeting note - Date: 2026-07-01");
const nOtherDeal = note("Kritt: Telvik side deal (2026-07-02)", "# Meeting note");
summit.data.notes.push(nCompanyOnly, nOtherDeal);
summit.data.noteTargets.push({ id: randomUUID(), noteId: nCompanyOnly.id, targetCompanyId: gNorthwind }, { id: randomUUID(), noteId: nOtherDeal.id, targetCompanyId: gNorthwind }, { id: randomUUID(), noteId: nOtherDeal.id, targetOpportunityId: gD3 });
summit.data.notes.push(nRecorded, nWritten, nSentByKritt);
for (const n of [nRecorded, nWritten, nSentByKritt]) summit.data.noteTargets.push({ id: randomUUID(), noteId: n.id, targetOpportunityId: gD1 });
summit.data.noteTargets.push({ id: randomUUID(), noteId: nWritten.id, targetPersonId: pAnna.id }, { id: randomUUID(), noteId: nRecorded.id, targetPersonId: pAnna.id });
harbor.data.companies.push({ id: aCo, name: "Harbor Client AS" });
harbor.data.opportunities.push({ id: aDeal, name: "Harbor only deal", stage: "NEW", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: aCo });

const seller = await signUp("seller@example.com");

/** A board linked to a Summit deal with a consented session on a chosen date and some checks set by hand. */
async function boardOn(cookie: string, name: string, opp: string | null, date: string, checks: Record<string, "have" | "ask">, ws = "summit") {
  const board = (await call(cookie, "/api/boards", "POST", { opportunity_name: name, language: "en" })).json;
  const session = (await call(cookie, `/api/boards/${board.id}/sessions`, "POST", { kind: "upload" })).json;
  await call(cookie, `/api/sessions/${session.id}/consent`, "POST", { checkbox: true });
  app.store.setSessionTimes(session.id, `${date}T10:00:00.000Z`, `${date}T10:40:00.000Z`);
  for (const [key, status] of Object.entries(checks)) await call(cookie, `/api/boards/${board.id}/station/check`, "POST", { key, status });
  if (opp) app.store.setCrmLink(board.id, { workspace: ws, company_id: ws === "summit" ? gNorthwind : aCo, opportunity_id: opp });
  return { id: board.id as string, sessionId: session.id as string };
}
const b1 = await boardOn(seller, "Board one", gD1, "2026-10-01", { "objective.goal": "have", "objective.timing": "have", "objective.issue": "have", "problems.cause": "ask", "power.decider": "have" });
const b2 = await boardOn(seller, "Board two", gD1, "2026-11-05", { "problems.cause": "have", "problems.impact": "have", "problems.tried": "have", "power.decider": "ask", "plan.next_step": "have" });
app.store.saveCrmNote(b1.id, b1.sessionId, "summit", nSentByKritt.id);
app.store.crmNotes(b1.id); // the note Kritt wrote for board one is a board, not a separate meeting

test("deals endpoint: one workspace per call, never the other key; every field the card needs", async () => {
  harbor.reset(); summit.reset();
  const g = await call(seller, "/api/crm/summit/deals");
  assert.equal(g.status, 200);
  assert.ok(summit.calls.length > 0 && summit.calls.every((c) => c.auth === "Bearer summit-key"));
  assert.equal(harbor.calls.length, 0, "the Harbor workspace was not touched");
  assert.deepEqual(g.json.deals.map((d: any) => d.name).sort(), ["Northwind full renewal", "Old Telvik deal", "Telvik CISO seat"]);
  assert.ok(g.json.stages.includes("LOST"), "an unknown stage is offered, not dropped");
  const d = g.json.deals.find((x: any) => x.name === "Northwind full renewal");
  assert.deepEqual([d.company.name, d.stage, d.amount.currency, d.amount.amount], ["Northwind", "MEETING", "USD", 90000]);
  assert.equal(d.meetings.kritt, 2);
  assert.equal(d.meetings.notes, 2, "two Twenty notes; the one Kritt wrote is the board");
  assert.equal(d.last_meeting, "2026-11-05");
  assert.equal(d.next_step.text.length > 0, true);
  assert.deepEqual(d.coverage.topics.map((t: any) => t.state), ["done", "done", "open", "open", "active", "active"]);
  assert.equal(d.coverage.gaps, true);
  const empty = g.json.deals.find((x: any) => x.name === "Telvik CISO seat");
  assert.deepEqual([empty.meetings.total, empty.coverage.covered, empty.stale], [0, 0, true]);
  harbor.reset();
  const a = await call(seller, "/api/crm/harbor/deals");
  assert.deepEqual(a.json.deals.map((x: any) => x.name), ["Harbor only deal"]);
  assert.ok(harbor.calls.every((c) => c.auth === "Bearer harbor-key"));
  assert.equal((await call(seller, "/api/crm/nowhere/deals")).status, 400);
});

test("coverage: best status per check across boards, a later board wins a tie, a topic can be covered in pieces", () => {
  const m = (id: string, date: string, checks: KrittMeeting["checks"]): KrittMeeting => ({ kind: "kritt", board_id: id, name: id, date, held: true, sent: false, length_min: 30, planned_min: 45, covered: [], checks, next_step: null, questions: [] });
  const cov = aggregateCoverage([
    m("late", "2026-11-05", { "objective.goal": { status: "have", note: "late goal" }, "objective.timing": { status: "missing", note: "" }, "problems.cause": { status: "have", note: "" } }),
    m("early", "2026-10-01", { "objective.goal": { status: "have", note: "early goal" }, "objective.timing": { status: "have", note: "Q1" }, "objective.issue": { status: "ask", note: "" }, "problems.cause": { status: "ask", note: "" } }),
  ]);
  const objective = cov.topics.find((t) => t.id === "objective")!;
  assert.equal(objective.checks[0].meeting?.board_id, "late", "tie goes to the later board");
  assert.equal(objective.checks[0].note, "late goal");
  assert.equal(objective.checks[1].meeting?.board_id, "early", "best status wins even from an earlier board");
  assert.equal(objective.checks[2].status, "ask");
  assert.equal(objective.state, "active");
  assert.equal(cov.topics.find((t) => t.id === "problems")!.checks[0].status, "have");
  assert.ok(cov.gaps.some((g) => g.topic === "objective" && g.check === "issue" && g.status === "ask"));
  const pieces = aggregateCoverage([
    m("a", "2026-10-01", { "plan.next_step": { status: "have", note: "" } }),
    m("b", "2026-10-02", { "plan.timeline": { status: "have", note: "" }, "plan.concerns": { status: "have", note: "" } }),
  ]);
  assert.equal(pieces.topics.find((t) => t.id === "plan")!.state, "done");
  assert.equal(aggregateCoverage([]).covered, 0);
});

test("deal page: coverage across the boards, timeline merging boards and Twenty notes, people, next steps", async () => {
  const d = await call(seller, `/api/crm/summit/deals/${gD1}`);
  assert.equal(d.status, 200);
  const j = d.json;
  assert.equal(j.deal.name, "Northwind full renewal");
  assert.equal(j.company.name, "Northwind");
  assert.equal(j.point_of_contact.name, "Anna Berg");
  assert.equal(j.coverage.topics.find((t: any) => t.id === "objective").state, "done");
  assert.equal(j.coverage.topics.find((t: any) => t.id === "objective").checks[0].meeting.board_id, b1.id);
  assert.equal(j.coverage.topics.find((t: any) => t.id === "problems").state, "done");
  assert.equal(j.coverage.topics.find((t: any) => t.id === "power").checks[0].status, "have", "have in one board beats ask in the other");
  assert.ok(j.coverage.gaps.length > 0);
  // timeline: two boards plus two notes, newest first, numbered oldest first
  assert.deepEqual(j.timeline.map((e: any) => [e.kind, e.date, e.no]), [["kritt", "2026-11-05", 4], ["kritt", "2026-10-01", 3], ["note", "2026-09-01", 2], ["note", "2026-08-10", 1]]);
  assert.match(j.timeline[0].link, /^\/#\/b\//);
  assert.equal(j.timeline[0].length_min, 40);
  assert.deepEqual(j.timeline[1].topics_covered.map((t: any) => t.id), ["objective"]);
  const rec = j.timeline[3];
  assert.equal(rec.title, "Kritt: Northwind renewal (2026-08-10)");
  assert.match(rec.excerpt.join(" "), /Recorded call, 2026-08-10/);
  assert.match(rec.url, /\/object\/note\//);
  assert.ok(!j.timeline.some((e: any) => e.id === nSentByKritt.id), "Kritt's own note is not a second meeting");
  // company notes that sit on no deal are listed apart, never counted as the deal's meetings
  assert.deepEqual(j.company_notes.map((n: any) => n.title), [nCompanyOnly.title]);
  assert.equal(j.meetings.total, 4);
  // people with appearance counts
  const anna = j.people.find((p: any) => p.name === "Anna Berg");
  assert.deepEqual([anna.job_title, anna.meetings, anna.point_of_contact], ["CIO", 2, true]);
  assert.equal(j.people.find((p: any) => p.name === "Ola Nordmann").meetings, 0);
  // next steps: latest Kritt board has no next-step note, the Twenty note has one with owner and date
  assert.equal(j.next_steps.latest.text, "Send the benchmark pack");
  assert.deepEqual([j.next_steps.latest.owner, j.next_steps.latest.by], ["selger", "2026-09-12"]);
  assert.equal(j.next_steps.plan_from.board_id, b2.id);
  assert.equal(j.next_steps.crm, null);
  assert.equal((await call(seller, `/api/crm/harbor/deals/${gD1}`)).status, 404, "a Summit deal id does not exist in Harbor");
});

test("timeline helpers: note dates, next-step parsing in any language, numbering, stale", () => {
  assert.equal(noteDate("Kritt: X (2026-03-04)", "", "2026-11-15T00:00:00Z"), "2026-03-04");
  assert.equal(noteDate("t", "Recorded call, 2025-12-01, transcribed", "2026-11-15T00:00:00Z"), "2025-12-01");
  assert.equal(noteDate("t", "nothing", "2026-11-15T21:00:00Z"), "2026-11-15");
  assert.deepEqual(parseNextStep("## Next step\n- Call the CIO | Owner: seller | by 2026-12-01"), { text: "Call the CIO", owner: "seller", by: "2026-12-01" });
  assert.deepEqual(parseNextStep("## Neste steg\n- Ring kunden | Eier: selger | innen fredag"), { text: "Ring kunden", owner: "selger", by: "fredag" });
  assert.equal(parseNextStep("## Topics\n- a"), null);
  const note = (id: string, date: string): NoteMeeting => ({ kind: "note", id, title: id, date, excerpt: [], url: "", person_ids: [], next_step: null });
  const kritt: KrittMeeting = { kind: "kritt", board_id: "b", name: "b", date: "2026-02-01", held: true, sent: false, length_min: null, planned_min: 45, covered: ["plan"], checks: {}, next_step: "Book demo", questions: [] };
  const t = mergeTimeline([kritt], [note("n1", "2026-03-01"), note("n0", "2026-01-01")]);
  assert.deepEqual(t.map((e) => e.no), [3, 2, 1]);
  assert.equal(pickNextStep([kritt], [{ ...note("n1", "2026-03-01"), next_step: { text: "Later", owner: null, by: null } }])!.text, "Later");
  assert.equal(pickNextStep([kritt], [{ ...note("n2", "2026-02-01"), next_step: { text: "Same day", owner: null, by: null } }])!.source, "kritt", "a board wins a same-day tie");
  assert.equal(daysBetween("2026-01-01", "2026-01-31"), 30);
  assert.equal(isStale("2026-01-01", "2026-01-31"), false);
  assert.equal(isStale("2026-01-01", "2026-02-01"), true);
  assert.equal(isStale(null, "2026-02-01"), true);
});

test("stage change: nothing is written until confirm is true, then one PATCH to the workspace's own Twenty", async () => {
  summit.reset(); harbor.reset();
  const ask = await call(seller, `/api/crm/summit/deals/${gD2}`, "PATCH", { stage: "MEETING" });
  assert.equal(ask.status, 409);
  assert.deepEqual([ask.json.would.from, ask.json.would.to], ["SCREENING", "MEETING"]);
  assert.equal(summit.writes().length, 0, "no write before the confirm");
  assert.equal(summit.data.opportunities.find((o) => o.id === gD2)!.stage, "SCREENING");
  assert.equal((await call(seller, `/api/crm/summit/deals/${gD2}`, "PATCH", { stage: "meeting", confirm: true })).status, 400);
  assert.equal((await call(seller, `/api/crm/summit/deals/${gD2}`, "PATCH", { stage: "SCREENING", confirm: true })).status, 400, "same stage");
  assert.equal((await call(seller, `/api/crm/summit/deals/${gD2}`, "PATCH", { stage: "NOT_A_STAGE", confirm: true })).status, 400, "Twenty refuses an unknown stage");
  const done = await call(seller, `/api/crm/summit/deals/${gD2}`, "PATCH", { stage: "PROPOSAL", confirm: true });
  assert.equal(done.status, 200);
  assert.equal(summit.data.opportunities.find((o) => o.id === gD2)!.stage, "PROPOSAL");
  assert.equal(harbor.writes().length, 0);
  const again = await call(seller, "/api/crm/summit/deals");
  assert.equal(again.json.deals.find((d: any) => d.id === gD2).stage, "PROPOSAL", "the cache is dropped after a change");
  summit.data.opportunities.find((o) => o.id === gD2)!.stage = "SCREENING";
});

test("new meeting on a deal makes a board linked to its company and deal, in that workspace; board header counts the meeting", async () => {
  const made = await call(seller, `/api/crm/summit/deals/${gD1}/boards`, "POST", {});
  assert.equal(made.status, 201);
  const bundle = (await call(seller, `/api/boards/${made.json.board_id}`)).json.board;
  assert.deepEqual([bundle.crm_workspace, bundle.crm_company_id, bundle.crm_opportunity_id], ["summit", gNorthwind, gD1]);
  assert.match(made.json.name, /meeting 3$/);
  const head = (await call(seller, `/api/boards/${made.json.board_id}/deal`)).json;
  assert.equal(head.linked, true);
  assert.equal(head.deal.name, "Northwind full renewal");
  assert.equal(head.deal.page, `/deals/summit/${gD1}`);
  assert.equal(head.m >= 5, true);
  assert.equal(typeof head.n, "number");
  assert.equal((await call(seller, `/api/crm/harbor/deals/${gD1}/boards`, "POST", {})).status, 404, "a deal from the other workspace cannot be used");
  const plain = (await call(seller, "/api/boards", "POST", { opportunity_name: "No link" })).json;
  assert.equal((await call(seller, `/api/boards/${plain.id}/deal`)).json.linked, false);
});

test("cache: a second read inside a minute makes no Twenty call, a refresh inside 5 s is still cached, and the cache expires", async () => {
  summit.reset();
  const first = await call(seller, "/api/crm/summit/deals");
  assert.equal(first.json.cached, true, "the earlier tests already filled it");
  assert.equal(summit.calls.length, 0);
  const refresh = await call(seller, "/api/crm/summit/deals?refresh=1");
  assert.equal(summit.calls.length, 0, "a refresh button cannot hammer Twenty");
  assert.equal(refresh.status, 200);

  // The same logic with a clock we control.
  let t = 1_000_000;
  const calls: string[] = [];
  const fetchImpl = (async (url: URL) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ data: { opportunities: [], companies: [], noteTargets: [], notes: [] } }), { status: 200 });
  }) as unknown as typeof fetch;
  const client = createTwentyClient("summit", { url: "http://twenty.test", key: "k" }, { fetchImpl, clock: { now: () => t, sleep: async () => {} }, maxPerMinute: 1000 });
  const fake = { clientFor: () => client, workspaces: () => ["summit"], enabled: () => true } as never;
  const deals = createDeals({ store: { dealBoards: () => [], listBoards: () => [], crmNotes: () => [], bots: { dealOwners: () => new Map(), chip: () => null, list: () => [], get: () => null } } as never, crm: fake, view: (() => null) as never, now: () => t });
  await deals.board("u", "summit", false);
  const n = calls.length;
  assert.ok(n > 0);
  t += 1_000; await deals.board("u", "summit", true);
  assert.equal(calls.length, n, "refresh inside 5 s is cached");
  t += 20_000; await deals.board("u", "summit", false);
  assert.equal(calls.length, n, "inside a minute is cached");
  t += 20_000; await deals.board("u", "summit", true);
  assert.ok(calls.length > n, "a refresh after 5 s reads Twenty again");
  const m = calls.length;
  t += 61_000; await deals.board("u", "summit", false);
  assert.ok(calls.length > m, "after a minute it expires");
});

test("throttle: a deal board read waits under the per-minute limit instead of bursting", async () => {
  let t = 5_000_000;
  const slept: number[] = [];
  const clock = { now: () => t, sleep: async (ms: number) => void (slept.push(ms), (t += ms)) };
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const fetchImpl = (async (url: URL) => {
    const p = new URL(String(url)).pathname;
    if (p.endsWith("/opportunities")) return reply({ data: { opportunities: [{ id: gD1, name: "x", companyId: gNorthwind, stage: "NEW" }] } });
    return reply({ data: { companies: [], noteTargets: [], notes: [] } });
  }) as unknown as typeof fetch;
  const client = createTwentyClient("summit", { url: "http://twenty.test", key: "k2" }, { fetchImpl, clock, maxPerMinute: 2 });
  const fake = { clientFor: () => client, workspaces: () => ["summit"], enabled: () => true } as never;
  const deals = createDeals({ store: { dealBoards: () => [], listBoards: () => [], crmNotes: () => [], bots: { dealOwners: () => new Map(), chip: () => null, list: () => [], get: () => null } } as never, crm: fake, view: (() => null) as never, now: () => t });
  const out = await deals.board("u", "summit", false);
  assert.equal(out.deals.length, 1);
  assert.ok(slept.some((ms) => ms > 1000), "calls past the limit inside a minute wait for the window");
});

test("access: sign-in, approval and consent are required; other sellers' boards never show; no share or client exposure; off when no CRM", async () => {
  const anon = await fetch(`${base}/api/crm/summit/deals`);
  assert.equal(anon.status, 401);
  assert.equal((await fetch(`${base}/api/crm/summit/deals/${gD1}`)).status, 401);
  assert.equal((await fetch(`${base}/api/crm/summit/deals/${gD1}`, { method: "PATCH", headers: json, body: JSON.stringify({ stage: "MEETING", confirm: true }) })).status, 401);
  // registered but without the privacy consent
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email: "noconsent@example.com", name: "n", password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email: "noconsent@example.com", password: "long-password" }) });
  const raw = (login.headers.get("set-cookie") || "").split(";")[0];
  assert.equal((await call(raw, "/api/crm/summit/deals")).status, 403);
  // another approved seller sees the deals but none of this seller's boards
  const other = await signUp("other-seller@example.com");
  const theirs = await call(other, "/api/crm/summit/deals");
  assert.equal(theirs.status, 200);
  assert.equal(theirs.json.deals.find((d: any) => d.id === gD1).meetings.kritt, 0);
  assert.equal((await call(other, `/api/crm/summit/deals/${gD1}`)).json.timeline.filter((e: any) => e.kind === "kritt").length, 0);
  assert.equal((await call(other, `/api/boards/${b1.id}/deal`)).status, 404);
  // share and client views carry no CRM data
  const link = await call(seller, `/api/boards/${b1.id}/shares`, "POST", { mode: "live" });
  const token = link.json?.token;
  assert.ok(token, "a share link was made");
  {
    const shared = await fetch(`${base}/api/share/${token}`);
    const text = await shared.text();
    assert.ok(!/crm_|opportunity_id|Northwind full renewal|"deal"/i.test(text), "the client view has no deal data");
    assert.equal((await fetch(`${base}/api/crm/summit/deals?token=${token}`)).status, 401, "a share token is not a seller session");
  }
  const clientPage = await (await fetch(`${base}/c/anything`)).text();
  assert.ok(!/\/deals|intake/.test(clientPage), "the client page links to no deal pages");
  // the pages themselves are static shells; their data is behind the routes above
  assert.equal((await fetch(`${base}/deals`)).status, 200);
  assert.equal((await fetch(`${base}/deals/summit/${gD1}`)).status, 200);
  // no CRM configured: the routes do not exist
  const off = createApp(loadConfig(env(tmp("off.sqlite"), {})));
  const offBase = `http://127.0.0.1:${await off.listen(0)}`;
  await fetch(`${offBase}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email: "x@example.com", name: "x", password: "long-password" }) });
  const l2 = await fetch(`${offBase}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email: "x@example.com", password: "long-password" }) });
  const c2 = (l2.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${offBase}/api/me/consent`, { method: "POST", headers: { ...json, cookie: c2 }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  assert.equal((await fetch(`${offBase}/api/crm/summit/deals`, { headers: { cookie: c2 } })).status, 404);
  await off.close();
});
