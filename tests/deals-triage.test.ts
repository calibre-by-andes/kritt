// Deal triage: Kritt's guess rules, the list (open deals only, oldest first), one batch write that touches only changed deals,
// LOST with a single confirm and an undo, the workspace wall, and the same sign-in guards as /deals.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { agoText, isCalendarDay, parseOpenQuestion, triageGuess } from "../src/deals.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const env = (db: string, on: { harbor?: typeof harbor; summit?: typeof summit } = { harbor, summit }) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000",
  KRITT_TWENTY_URL_HARBOR: on.harbor?.url ?? "", KRITT_TWENTY_KEY_HARBOR: on.harbor?.key ?? "", KRITT_TWENTY_URL_SUMMIT: on.summit?.url ?? "", KRITT_TWENTY_KEY_SUMMIT: on.summit?.key ?? "",
});
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-triage-")), name);
const app = createApp(loadConfig(env(tmp("t.sqlite"))));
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

const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const co = randomUUID();
const ids = { fresh: randomUUID(), cool: randomUUID(), cold: randomUUID(), none: randomUUID(), future: randomUUID(), customer: randomUUID(), lost: randomUUID() };
const aDeal = randomUUID();
const note = (title: string, markdown: string) => ({ id: randomUUID(), createdAt: "2026-01-01T00:00:00.000Z", title, bodyV2: { markdown } });
const onDeal = (n: ReturnType<typeof note>, opp: string) => { summit.data.notes.push(n); summit.data.noteTargets.push({ id: randomUUID(), noteId: n.id, targetOpportunityId: opp }); };
const deal = (id: string, name: string, stage: string, extra: Record<string, unknown> = {}) => ({ id, name, stage, amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, ...extra });

summit.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
summit.data.opportunities.push(
  deal(ids.fresh, "Fresh deal", "MEETING"), deal(ids.cool, "Cool deal", "SCREENING"), deal(ids.cold, "Cold deal", "PROPOSAL"), deal(ids.none, "Untouched deal", "NEW"),
  deal(ids.future, "Dated deal", "MEETING", { nextStep: "Board vote", nextStepDate: inDays(7) }), deal(ids.customer, "Won deal", "CUSTOMER"), deal(ids.lost, "Dead deal", "LOST"),
);
onDeal(note(`Kritt: fresh (${day(10)})`, `# Meeting note\n- Date: ${day(10)}\n\n## Next step\n- Send the pack | by ${inDays(3)}\n\n## Open questions\n- What is the budget?\n`), ids.fresh);
onDeal(note(`Kritt: cool (${day(100)})`, `# Meeting note\nThey liked the demo and want to talk to procurement first.\n`), ids.cool);
onDeal(note(`Kritt: cold (${day(300)})`, "# Meeting note\nIntro call.\n"), ids.cold);
onDeal(note(`Kritt: dated (${day(400)})`, "# Meeting note\nOld call.\n"), ids.future);
onDeal(note(`Kritt: won (${day(5)})`, "# Meeting note\nWon.\n"), ids.customer);
harbor.data.companies.push({ id: randomUUID(), name: "Harbor Client" });
harbor.data.opportunities.push({ id: aDeal, name: "Harbor only deal", stage: "NEW", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: null });

const seller = await signUp("triage@example.com");
const stage = (id: string) => summit.data.opportunities.find((o) => o.id === id)!.stage;
const apply = (changes: unknown[], confirm?: boolean, ws = "summit") => call(seller, `/api/crm/${ws}/deals/triage/apply`, "POST", { changes, confirm });

test("guess rules: 60 days or a future next step is live, 61 to 180 stale, beyond 180 or nothing at all likely dead", () => {
  const today = "2026-11-16";
  const ago = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  assert.equal(triageGuess(ago(0), today, null), "live");
  assert.equal(triageGuess(ago(60), today, null), "live");
  assert.equal(triageGuess(ago(61), today, null), "stale");
  assert.equal(triageGuess(ago(180), today, null), "stale");
  assert.equal(triageGuess(ago(181), today, null), "dead");
  assert.equal(triageGuess(null, today, null), "dead");
  assert.equal(triageGuess(ago(400), today, "2026-11-17"), "live", "a dated next step in the future wins over age");
  assert.equal(triageGuess(null, today, today), "live", "a next step due today has not passed");
  assert.equal(triageGuess(ago(400), today, "2026-11-15"), "dead", "a next step that has passed does not count");
  assert.equal(triageGuess(ago(400), today, "not a date"), "dead");
  assert.equal(agoText(214), "214 days ago");
  assert.equal(agoText(1), "yesterday");
  assert.equal(agoText(0), "today");
  assert.equal(agoText(null), "No meetings or notes");
  assert.equal(isCalendarDay("2026-02-30"), false);
  assert.equal(isCalendarDay("2026-02-28"), true);
  assert.equal(parseOpenQuestion("# T\n## Open questions\n- Who signs? | x\n## Next\n- no"), "Who signs? | x");
  assert.equal(parseOpenQuestion("# T\n## Åpne spørsmål\n- Hvem signerer?"), "Hvem signerer?");
  assert.equal(parseOpenQuestion("# T\n## Open questions\n## Next step\n- a"), null);
});

test("triage list: open deals only, oldest activity first, guess, age, meetings and a two-line summary; read-only; no LLM", async () => {
  summit.reset();
  const out = await call(seller, "/api/crm/summit/deals/triage");
  assert.equal(out.status, 200);
  assert.equal(out.json.workspace, "summit");
  assert.deepEqual(out.json.deals.map((d: any) => d.name), ["Untouched deal", "Dated deal", "Cold deal", "Cool deal", "Fresh deal"], "CUSTOMER and LOST are left out; no activity first, then oldest");
  const by = Object.fromEntries(out.json.deals.map((d: any) => [d.name, d]));
  assert.equal(by["Untouched deal"].guess, "dead");
  assert.equal(by["Untouched deal"].last_activity, null);
  assert.equal(by["Untouched deal"].ago, "No meetings or notes");
  assert.equal(by["Dated deal"].guess, "live");
  assert.equal(by["Cold deal"].guess, "dead");
  assert.equal(by["Cold deal"].ago, "300 days ago");
  assert.equal(by["Cool deal"].guess, "stale");
  assert.equal(by["Fresh deal"].guess, "live");
  assert.equal(by["Fresh deal"].meetings, 1);
  assert.equal(by["Fresh deal"].company, "Northwind");
  assert.equal(by["Fresh deal"].stage, "MEETING");
  assert.equal(by["Fresh deal"].where.length, 2);
  assert.match(by["Fresh deal"].where[0], /^Next step: Send the pack/);
  assert.equal(by["Fresh deal"].where[1], "Open question: What is the budget?");
  assert.match(by["Dated deal"].where[0], /^Next step: Board vote/);
  assert.match(by["Cool deal"].where[1], /^Last note: They liked the demo/);
  assert.equal(by["Untouched deal"].where[0], "No next step recorded.");
  assert.deepEqual(out.json.counts, { live: 2, stale: 1, dead: 2 });
  assert.equal(summit.writes().length, 0, "viewing never writes");
  assert.equal(harbor.calls.length, 0, "the other workspace is not touched");
});

test("apply writes only the changed deals, one PATCH each, and a Live without text writes nothing", async () => {
  summit.reset();
  const out = await apply([{ id: ids.fresh, action: "live", next_step: "  Call Anna  ", next_step_date: inDays(10) }, { id: ids.cold, action: "lost" }], true);
  assert.equal(out.status, 200);
  assert.equal(out.json.applied, 2);
  const writes = summit.writes();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes.map((w) => w.method), ["PATCH", "PATCH"]);
  assert.deepEqual(new Set(writes.map((w) => w.path.split("/").pop())), new Set([ids.fresh, ids.cold]));
  const live = summit.data.opportunities.find((o) => o.id === ids.fresh)!;
  assert.equal(live.stage, "MEETING", "Live keeps the stage");
  assert.equal(live.nextStep, "Call Anna");
  assert.equal(live.nextStepDate, inDays(10));
  assert.equal(stage(ids.cold), "LOST");
  for (const id of [ids.cool, ids.none, ids.future]) assert.equal(summit.writes().some((w) => w.path.endsWith(id)), false, "an untouched deal is not written");
  assert.deepEqual(out.json.results.find((r: any) => r.id === ids.cold), { id: ids.cold, name: "Cold deal", action: "lost", ok: true, from: "PROPOSAL" });
  const again = await call(seller, "/api/crm/summit/deals/triage");
  assert.equal(again.json.deals.some((d: any) => d.id === ids.cold), false, "a Lost deal leaves the triage list (cache dropped)");
  assert.equal(again.json.deals.find((d: any) => d.id === ids.fresh).where[0].startsWith("Next step: Call Anna"), true);
  const board = await call(seller, "/api/crm/summit/deals");
  assert.deepEqual(board.json.deals.find((d: any) => d.id === ids.fresh).crm_next, { text: "Call Anna", date: inDays(10) }, "the board card shows the CRM next step");
  assert.equal(board.json.deals.find((d: any) => d.id === ids.cold).stage, "LOST");
});

test("Lost needs one confirm for the whole batch; undo puts the deal back in its previous stage", async () => {
  summit.reset();
  const batch = [{ id: ids.cool, action: "lost" }, { id: ids.none, action: "lost" }];
  const ask = await apply(batch);
  assert.equal(ask.status, 409);
  assert.equal(ask.json.would.lost, 2);
  assert.equal(summit.writes().length, 0, "nothing is written before the confirm");
  const done = await apply(batch, true);
  assert.equal(done.json.applied, 2);
  assert.equal(summit.writes().length, 2, "one PATCH per deal, one confirm for both");
  assert.deepEqual([stage(ids.cool), stage(ids.none)], ["LOST", "LOST"]);
  const back = done.json.results.map((r: any) => ({ id: r.id, action: "restore", stage: r.from }));
  summit.reset();
  const undone = await apply(back);
  assert.equal(undone.status, 200, "an undo needs no confirm");
  assert.equal(undone.json.applied, 2);
  assert.deepEqual([stage(ids.cool), stage(ids.none)], ["SCREENING", "NEW"]);
  const twice = await apply(back);
  assert.equal(twice.json.failed, 2, "a deal that is no longer Lost cannot be restored again");
  assert.equal((await apply([{ id: ids.cool, action: "restore", stage: "LOST" }])).status, 400, "restore cannot target LOST");
  assert.equal((await apply([{ id: ids.cool, action: "restore", stage: "no stage" }])).status, 400);
});

test("refusals: customer deals, an already Lost deal, a bad date, nothing to write, duplicates and junk", async () => {
  summit.reset();
  const out = await apply([{ id: ids.customer, action: "lost" }], true);
  assert.equal(out.json.results[0].ok, false);
  assert.match(out.json.results[0].error, /Customer/);
  const more = await apply([{ id: ids.lost, action: "lost" }, { id: ids.fresh, action: "live", next_step: "x", next_step_date: "2026-02-30" }, { id: ids.none, action: "live" }], true);
  assert.deepEqual(more.json.results.map((r: any) => r.ok), [false, false, false]);
  assert.match(more.json.results[0].error, /already Lost/);
  assert.match(more.json.results[1].error, /real day/);
  assert.match(more.json.results[2].error, /Nothing to write/);
  assert.equal(summit.writes().length, 0, "refused items write nothing");
  assert.equal((await apply([{ id: ids.fresh, action: "lost" }, { id: ids.fresh, action: "lost" }], true)).status, 400);
  assert.equal((await apply([], true)).status, 400);
  assert.equal((await apply([{ id: "nope", action: "lost" }], true)).status, 400);
  assert.equal((await apply([{ id: ids.fresh, action: "delete" }], true)).status, 400);
  assert.equal(summit.writes().length, 0);
});

test("workspace wall: a deal from one workspace is not found, and not written, through the other", async () => {
  summit.reset();
  harbor.reset();
  const out = await apply([{ id: aDeal, action: "lost" }], true, "summit");
  assert.equal(out.json.results[0].ok, false);
  assert.equal(out.json.results[0].action, "lost");
  assert.equal(summit.writes().length, 0);
  assert.equal(harbor.calls.length, 0, "the Harbor key is never used for a Summit request");
  const reverse = await apply([{ id: ids.fresh, action: "lost" }], true, "harbor");
  assert.equal(reverse.json.results[0].ok, false);
  assert.equal(stage(ids.fresh), "MEETING");
  assert.equal(harbor.writes().length, 0);
  const own = await call(seller, "/api/crm/harbor/deals/triage");
  assert.deepEqual(own.json.deals.map((d: any) => d.name), ["Harbor only deal"], "each workspace lists only its own deals");
  assert.equal((await call(seller, "/api/crm/nowhere/deals/triage")).status, 400);
  assert.equal((await apply([{ id: ids.fresh, action: "lost" }], true, "nowhere")).status, 400);
});

test("guards: sign-in and consent are required, the workspace must be switched on, and the page is served like /deals", async () => {
  assert.equal((await fetch(`${base}/api/crm/summit/deals/triage`)).status, 401);
  assert.equal((await fetch(`${base}/api/crm/summit/deals/triage/apply`, { method: "POST", headers: json, body: JSON.stringify({ changes: [{ id: ids.fresh, action: "lost" }], confirm: true }) })).status, 401);
  assert.equal(stage(ids.fresh), "MEETING");
  const page = await fetch(`${base}/deals/triage?ws=summit`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /deals\.js/);
  assert.equal((await fetch(`${base}/deals-triage.js`)).status, 200);
  const off = createApp(loadConfig(env(tmp("off.sqlite"), { summit })));
  const offBase = `http://127.0.0.1:${await off.listen(0)}`;
  try {
    const reg = (e: string) => fetch(`${offBase}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email: e, name: e, password: "long-password" }) });
    await reg("o@example.com");
    const login = await fetch(`${offBase}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email: "o@example.com", password: "long-password" }) });
    const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
    await fetch(`${offBase}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
    assert.equal((await fetch(`${offBase}/api/crm/harbor/deals/triage`, { headers: { cookie } })).status, 404, "a workspace that is not switched on is 404");
    assert.equal((await fetch(`${offBase}/api/crm/harbor/deals/triage/apply`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ changes: [{ id: aDeal, action: "lost" }], confirm: true }) })).status, 404);
  } finally {
    await off.close();
  }
});
