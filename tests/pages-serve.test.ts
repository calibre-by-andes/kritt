// Serving stored pages end to end over /mcp: lookup_person (format page) and case_page serve the nightly copy while it is current, rebuild
// on demand when it is stale, and never cross a workspace or an owner. Then the nightly tick, the service routes and the 5-second budget.
// Twenty is a counting stand-in (PersonSources); everything else is the real app. Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPages } from "../src/page-builder.ts";
import { setup } from "./bot-fixture.ts";
import { addEvent, person, spy } from "./pages-fixture.ts";

type Json = Record<string, any>;
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const LANE = { purpose: "Looks people up", why: "A name has to be right before an email goes out", allowed_actions: ["report_activity"], routines: [{ id: "mail", kind: "first_touch", label: "First-touch emails", target: 5, days: ALL_DAYS }] };
const ACME = "c0000000-0000-4000-8000-000000000001";
const HOUR = 3_600_000;

let clock = Date.parse("2026-11-21T10:00:00Z");
const gOne = person("Test Person One", "Head of operations", ACME);
const aOne = person("Test Person One", "Founder");
const dupA = person("Test Person Dup", "Buyer");
const dupB = person("Test Person Dup", "Engineer");
const D1 = randomUUID();
const D_EMPTY = randomUUID();
const src = spy(
  { summit: [gOne, dupA, dupB, person("Test Person Two", "CFO")], harbor: [aOne, person("Harbor Person", "Adviser")] },
  { summit: { deals: { [D1]: { name: "Acme Test renewal", pointOfContactId: gOne.id } }, companies: { [ACME]: "Acme Test AS" } }, harbor: {} },
);
const t = await setup({ mcp: true, now: () => clock, overrides: { personSources: src } });
const { call, store, base } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const other = await t.signUp("other@example.com");
const A = store.userByEmail("owner@example.com")!.id;
const B = store.userByEmail("other@example.com")!.id;
const gBot = await t.makeBot(owner, "Summit Finder");
const aBot = await t.makeBot(owner, "Harbor Finder");
const bothBot = await t.makeBot(owner, "Both Finder");
const otherBot = await t.makeBot(other, "Other Finder");
const freshBot = await t.makeBot(owner, "Fresh");
for (const [bot, workspaces] of [[gBot, ["summit"]], [aBot, ["harbor"]], [bothBot, ["harbor", "summit"]], [otherBot, ["summit"]]] as const) assert.equal((await call(bot === otherBot ? other : owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { ...LANE, workspaces } })).status, 200);

let rpcId = 1;
async function tool(token: string, name: string, args: Json = {}) {
  const send = () => fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }) });
  const res = await send().catch(() => send()); // a pooled socket the server closed while the test was busy is retried once
  const json = JSON.parse(await res.text()) as Json;
  const result = json.result ?? {};
  const body = result.content?.[1]?.text;
  return { status: res.status, isError: Boolean(result.isError) || Boolean(json.error), text: (result.content?.[0]?.text ?? json.error?.message ?? "") as string, data: body ? (JSON.parse(body) as Json) : null };
}
const page = (token: string, query: string, ws?: string) => tool(token, "lookup_person", { query, format: "page", ...(ws ? { workspace: ws } : {}) });

// Seed: the deal D1 has an email naming Test Person One, a withdrawn wrong step, and an open caution.
const email = addEvent(store, A, "summit", { kind: "email", deal_id: D1, people: [{ twenty_id: gOne.id, name_as_typed: "Test Person One" }], summary: "Sent the intro", source: "gmail:a1b2c3d4e5f6", ts: "2026-11-10T09:00:00.000Z" });
const wrong = addEvent(store, A, "summit", { kind: "call", deal_id: D1, people: [{ twenty_id: gOne.id, name_as_typed: "Test Person One" }], summary: "SECRET-WRONG-CALL", source: "https://example.com/wrong", ts: "2026-11-11T09:00:00.000Z" });
addEvent(store, A, "summit", { kind: "retraction", deal_id: D1, summary: "Never happened", source: "file:notes/never.md", supersedes: wrong.event_id, ts: "2026-11-12T09:00:00.000Z" });
addEvent(store, A, "summit", { kind: "caution", deal_id: D1, summary: "Commercial hold until the board has met", source: "file:holds/hold.md", caution_owner: "Domain lead", expires_at: "2026-12-31T00:00:00.000Z", ts: "2026-11-13T09:00:00.000Z" });
void email;
const prepG = store.cases.create(A, { workspace: "summit", company_id: null, opportunity_id: null, title: "Prep for Acme Test", company_name: "Acme Test AS", language: "en" });
const prepA = store.cases.create(A, { workspace: "harbor", company_id: null, opportunity_id: null, title: "Harbor prep", company_name: "Harbor Co", language: "en" });
const prepOther = store.cases.create(B, { workspace: "summit", company_id: null, opportunity_id: null, title: "Someone else's prep", company_name: "Other Co", language: "en" });
addEvent(store, A, "summit", { kind: "meeting", case_id: prepG.id, people: [{ twenty_id: null, name_as_typed: "Typed Case Person" }], summary: "Kick-off meeting", source: "file:notes/kickoff.md", ts: "2026-11-14T09:00:00.000Z" });
addEvent(store, A, "harbor", { kind: "email", case_id: prepA.id, summary: "Harbor case step", source: "gmail:aaaaaaaaaaaa", ts: "2026-11-14T09:00:00.000Z" });

test("before any build a page is built on demand and stored; after the nightly run it is served from the stored copy", async () => {
  const first = await page(gBot.token, "Test Person One");
  assert.equal(first.isError, false, first.text);
  assert.deepEqual([first.data!.page_source, first.data!.status], ["built", "match"]);
  assert.match(first.data!.page, /^# Test Person One/);
  assert.equal(store.pages.list(A, "summit", "person").length, 1, "the on-demand page was stored");
  const again = await page(gBot.token, "Test Person One");
  assert.deepEqual([again.data!.page_source, again.data!.page, again.data!.page_built_at], ["stored", first.data!.page, first.data!.page_built_at]);

  store.pages.deleteFor(A);
  assert.equal(await t.app.pagesTick(), "ran", "the tick at 11:00 Oslo builds everything");
  assert.ok(store.pages.list(A, "summit", "person").some((r) => r.ref === gOne.id));
  assert.ok(store.pages.list(A, "summit", "case").length >= 2 && store.pages.list(A, "harbor", "case").length === 1);
  const stored = await page(gBot.token, "Test Person One");
  assert.deepEqual([stored.data!.page_source, typeof stored.data!.page_built_at], ["stored", "string"]);
  assert.equal(stored.data!.page, first.data!.page, "the stored text is the on-demand text");
  const { page: _p, page_source: _s, page_built_at: _b, ...json } = stored.data!;
  const plain = (await tool(gBot.token, "lookup_person", { query: "Test Person One" })).data!;
  assert.deepEqual(json, plain, "the JSON part is the same with or without a page");
});

test("a new event makes the stored page stale: built, then stored again; a page older than the max age is rebuilt", async () => {
  assert.equal((await page(gBot.token, "Test Person One")).data!.page_source, "stored");
  addEvent(store, A, "summit", { kind: "email", deal_id: D1, people: [{ twenty_id: gOne.id, name_as_typed: "Test Person One" }], summary: "Sent the follow-up", source: "gmail:b1b2c3d4e5f6", ts: "2026-11-18T09:00:00.000Z" });
  const stale = await page(gBot.token, "Test Person One");
  assert.equal(stale.data!.page_source, "built", "stale by log mark");
  assert.match(stale.data!.page, /Sent the follow-up/, "and the rebuilt page has the new step");
  assert.equal((await page(gBot.token, "Test Person One")).data!.page_source, "stored");
  clock += 35 * HOUR;
  assert.equal((await page(gBot.token, "Test Person One")).data!.page_source, "stored", "35 hours is inside the 36-hour limit");
  clock += 2 * HOUR;
  assert.equal((await page(gBot.token, "Test Person One")).data!.page_source, "built", "37 hours is past it");
  assert.equal((await page(gBot.token, "Test Person One")).data!.page_source, "stored");
});

test("a stored hit asks Twenty for nothing a plain lookup would not, and a rebuild reads people once per workspace", async () => {
  await page(gBot.token, "Test Person One"); // make sure it is stored
  const c0 = { ...src.calls };
  await tool(gBot.token, "lookup_person", { query: "Test Person One" });
  const json = { people: src.calls.people - c0.people, directory: src.calls.directory - c0.directory };
  const c1 = { ...src.calls };
  const hit = await page(gBot.token, "Test Person One");
  assert.equal(hit.data!.page_source, "stored");
  assert.deepEqual({ people: src.calls.people - c1.people, directory: src.calls.directory - c1.directory }, json, "no extra reads for the page body");
  const c2 = { ...src.calls };
  await createPages({ store, sources: src, workspaces: () => ["summit"], now: () => clock, log: () => {} }).rebuild(A, "summit");
  assert.deepEqual({ people: src.calls.people - c2.people, directory: src.calls.directory - c2.directory }, { people: 1, directory: 1 });
});

test("a looser match is built on demand with its own confidence, and the stored copy stays the full-confidence page", async () => {
  await page(gBot.token, "Test Person One");
  const loose = await page(gBot.token, "Test Persn One");
  assert.equal(loose.data!.status, "match");
  assert.equal(loose.data!.page_source, "built");
  assert.doesNotMatch(loose.data!.page, /Match 1\.00/);
  assert.match((await page(gBot.token, "Test Person One")).data!.page, /Match 1\.00/);
});

test("an ambiguous or empty result is never stored and carries no page_source", async () => {
  const before = store.pages.list(A, "summit", "person").length;
  const amb = await page(gBot.token, "Test Person Dup");
  assert.equal(amb.data!.status, "ambiguous");
  assert.equal(amb.data!.page_source, undefined);
  assert.match(amb.data!.page, /Several people could be meant/);
  const none = await page(gBot.token, "Zebulon Quark");
  assert.deepEqual([none.data!.status, none.data!.page_source], ["none", undefined]);
  assert.equal(store.pages.list(A, "summit", "person").length, before);
});

test("retracted steps never appear in a stored page: only the count", async () => {
  const r = await page(gBot.token, "Test Person One");
  assert.doesNotMatch(r.data!.page, /SECRET-WRONG-CALL|Never happened/);
  assert.match(r.data!.page, /retracted: 1 /);
  const c = await tool(gBot.token, "case_page", { deal_id: D1 });
  assert.doesNotMatch(JSON.stringify(c.data) + c.data!.page, /SECRET-WRONG-CALL|Never happened/);
  assert.equal(c.data!.retracted, 1);
  for (const row of [...store.pages.list(A, "summit", "person"), ...store.pages.list(A, "summit", "case")]) {
    const p = store.pages.get(A, "summit", row.ref.startsWith("deal:") || row.ref.startsWith("case:") ? "case" : "person", row.ref)!;
    assert.doesNotMatch(p.markdown + p.data_json, /SECRET-WRONG-CALL|Never happened/, row.ref);
  }
});

test("case_page: deal timeline newest first with sources, people and open cautions; stored, then built after a new event", async () => {
  const c = await tool(gBot.token, "case_page", { deal_id: D1 });
  assert.equal(c.isError, false, c.text);
  const d = c.data!;
  assert.deepEqual([d.workspace, d.ref, d.page_source], ["summit", `deal:${D1}`, "stored"], "the nightly run built it");
  assert.match(d.page, /^# Acme Test renewal/);
  assert.match(d.page, /## Open cautions\n\n- \*\*Until 2026-12-31\*\* \(owner Domain lead\): Commercial hold until the board has met/);
  assert.match(d.page, /email: Sent the intro \(source `gmail:a1b2c3d4e5f6`\) with Test Person One/);
  assert.deepEqual(d.events.map((e: Json) => e.summary), ["Sent the follow-up", "Commercial hold until the board has met", "Sent the intro"], "newest first, without the withdrawn call");
  assert.equal(d.open_cautions.length, 1);
  assert.match(d.page, /## People involved\n\n- Test Person One/);
  addEvent(store, A, "summit", { kind: "decision", deal_id: D1, summary: "Agreed the scope", source: "file:notes/scope.md", ts: "2026-11-19T09:00:00.000Z" });
  const built = (await tool(gBot.token, "case_page", { deal_id: D1 })).data!;
  assert.deepEqual([built.page_source, built.events[0].summary], ["built", "Agreed the scope"]);
  assert.equal((await tool(gBot.token, "case_page", { deal_id: D1 })).data!.page_source, "stored");
});

test("case_page: a prep case by id, an empty deal says none are recorded, and the input rules hold", async () => {
  const k = (await tool(gBot.token, "case_page", { case_id: prepG.id })).data!;
  assert.deepEqual([k.workspace, k.ref], ["summit", `case:${prepG.id}`]);
  assert.match(k.page, /^# Prep for Acme Test/);
  assert.match(k.page, /meeting: Kick-off meeting \(source `file:notes\/kickoff.md`\) with Typed Case Person/);
  const empty = await tool(gBot.token, "case_page", { deal_id: D_EMPTY });
  assert.equal(empty.isError, false, "no events is a page, not an error");
  assert.match(empty.data!.page, /No steps are recorded for this yet\./);
  assert.deepEqual([empty.data!.events, empty.data!.open_cautions, empty.data!.retracted], [[], [], 0]);
  for (const args of [{}, { deal_id: D1, case_id: prepG.id }, { deal_id: "not-an-id" }]) assert.equal((await tool(gBot.token, "case_page", args)).isError, true, JSON.stringify(args));
  assert.equal((await tool(freshBot.token, "case_page", { deal_id: D1 })).isError, true, "an unlocked lane is refused");
  assert.match((await tool(freshBot.token, "case_page", { deal_id: D1 })).text, /not locked/i);
});

test("the wall: summit pages are never returned to an harbor bot and the reverse; a one-workspace bot gets 403 naming the other", async () => {
  // Same name in both workspaces, different people and different histories.
  const g = await page(gBot.token, "Test Person One");
  const a = await page(aBot.token, "Test Person One");
  assert.equal(g.data!.workspace, "summit");
  assert.equal(a.data!.workspace, "harbor");
  assert.notEqual(g.data!.candidates[0].twenty_id, a.data!.candidates[0].twenty_id);
  assert.doesNotMatch(a.data!.page, /Sent the intro|Acme Test|Commercial hold/, "no summit text in an harbor page");
  assert.match(a.data!.page, /Workspace harbor/);
  assert.equal(store.pages.get(A, "harbor", "person", gOne.id), null, "the summit person has no harbor page");
  const wrongLookup = await page(aBot.token, "Test Person One", "summit");
  assert.deepEqual([wrongLookup.isError, /not bound to the summit workspace/.test(wrongLookup.text)], [true, true]);
  const wrongBack = await page(gBot.token, "Test Person One", "harbor");
  assert.deepEqual([wrongBack.isError, /not bound to the harbor workspace/.test(wrongBack.text)], [true, true]);
  // case_page: a summit deal asked by an harbor bot finds nothing of summit's; naming summit is refused.
  const dealFromHarbor = await tool(aBot.token, "case_page", { deal_id: D1 });
  assert.equal(dealFromHarbor.data!.workspace, "harbor");
  assert.deepEqual(dealFromHarbor.data!.events, []);
  assert.doesNotMatch(dealFromHarbor.data!.page, /Sent the intro|Commercial hold/);
  assert.match((await tool(aBot.token, "case_page", { deal_id: D1, workspace: "summit" })).text, /not bound to the summit workspace/);
  assert.match((await tool(gBot.token, "case_page", { deal_id: D1, workspace: "harbor" })).text, /not bound to the harbor workspace/);
  // A prep case in the other workspace is outside the lane; a prep case that is not the owner's is not found.
  assert.match((await tool(aBot.token, "case_page", { case_id: prepG.id })).text, /outside the workspaces this bot is bound to/);
  assert.match((await tool(gBot.token, "case_page", { case_id: prepA.id })).text, /outside the workspaces this bot is bound to/);
  assert.match((await tool(gBot.token, "case_page", { case_id: prepOther.id })).text, /Case not found/);
  assert.equal(store.pages.list(A, "harbor", "case").some((r) => r.ref === `deal:${D1}`), true, "the harbor empty page is harbor' own, built from harbor data");
  // A bot with two workspaces must name one.
  assert.equal((await page(bothBot.token, "Test Person One")).isError, true);
  assert.equal((await tool(bothBot.token, "case_page", { deal_id: D1 })).isError, true);
  assert.equal((await tool(bothBot.token, "case_page", { deal_id: D1, workspace: "summit" })).data!.events.length > 0, true);
});

test("an owner's pages are never served to another owner", async () => {
  assert.equal((await page(gBot.token, "Test Person One")).data!.page_source, "stored");
  const theirs = await page(otherBot.token, "Test Person One");
  assert.equal(theirs.data!.page_source, "built", "the other owner has no stored copy of their own yet");
  assert.doesNotMatch(theirs.data!.page, /Sent the intro|Commercial hold|gmail:a1b2c3d4e5f6/, "Twenty is shared, but Kritt's events are the owner's own");
  const dealForOther = (await tool(otherBot.token, "case_page", { deal_id: D1 })).data!;
  assert.deepEqual(dealForOther.events, []);
  assert.doesNotMatch(dealForOther.page, /Sent the intro|Commercial hold/);
  assert.ok(store.pages.get(B, "summit", "person", gOne.id), "stored under the other owner");
  assert.equal(store.pages.get(A, "summit", "person", gOne.id)!.markdown.includes("Sent the intro"), true);
  assert.equal(store.pages.get(B, "summit", "person", gOne.id)!.markdown.includes("Sent the intro"), false);
});

test("nightly tick through the app: it ran once today, and hour -1 switches the timer and the tick off", async () => {
  assert.equal(await t.app.pagesTick(), "skipped", "already claimed for this Oslo day by the first test");
  const off = await setup({ env: { KRITT_PAGES_REBUILD_HOUR: "-1" } });
  try {
    assert.equal(await off.app.pagesTick(), "skipped");
    assert.equal(off.store.pages.lastRun(), null);
  } finally {
    await off.close();
  }
});

// ---- service routes ----

const SERVICE = "svc-" + "y".repeat(40);
const svc = await setup({ env: { KRITT_SERVICE_TOKEN: SERVICE, KRITT_SERVICE_OWNER: "owner@example.com" }, overrides: { personSources: src }, now: () => clock });
const unconfigured = await setup();
test.after(async () => { await svc.close(); await unconfigured.close(); });
await svc.signUp("owner@example.com");
const SV = svc.store.userByEmail("owner@example.com")!.id;
addEvent(svc.store, SV, "summit", { kind: "email", deal_id: D1, people: [{ twenty_id: gOne.id, name_as_typed: "Test Person One" }], summary: "Service seed step", source: "gmail:5e5e5e5e5e5e", ts: "2026-11-10T09:00:00.000Z" });

test("service routes: 404 unconfigured, 401 without the token, 400 for a bad workspace, and no names or page text in any answer", async () => {
  assert.equal((await unconfigured.call(SERVICE, "/api/service/pages/rebuild", "POST", { workspace: "summit" })).status, 404);
  assert.equal((await unconfigured.call(SERVICE, "/api/service/pages/status?ws=summit")).status, 404);
  for (const who of ["", "wrong-" + "y".repeat(40)]) {
    assert.equal((await svc.call(who, "/api/service/pages/rebuild", "POST", { workspace: "summit" })).status, 401);
    assert.equal((await svc.call(who, "/api/service/pages/status?ws=summit")).status, 401);
  }
  assert.equal((await svc.call(await svc.signUp("owner@example.com"), "/api/service/pages/status?ws=summit")).status, 401, "a session is not the service");
  for (const body of [{}, { workspace: "elsewhere" }, { workspace: 7 }]) assert.equal((await svc.call(SERVICE, "/api/service/pages/rebuild", "POST", body)).status, 400, JSON.stringify(body));
  for (const ws of ["", "?ws=elsewhere"]) assert.equal((await svc.call(SERVICE, `/api/service/pages/status${ws}`)).status, 400, ws);

  const built = await svc.call(SERVICE, "/api/service/pages/rebuild", "POST", { workspace: "summit" });
  assert.equal(built.status, 200, built.text);
  assert.deepEqual(Object.keys(built.json).sort(), ["cases", "ms", "persons", "removed", "twenty", "workspace"]);
  assert.deepEqual([built.json.workspace, built.json.persons, built.json.cases, built.json.twenty], ["summit", 1, 1, "ok"]);
  const status = await svc.call(SERVICE, "/api/service/pages/status?ws=summit");
  assert.equal(status.status, 200);
  assert.deepEqual([status.json.persons, status.json.cases, status.json.log_mark, status.json.last_run], [1, 1, svc.store.caseEvents.mark(SV, "summit"), null]);
  assert.ok(status.json.oldest && status.json.newest);
  for (const text of [built.text, status.text]) assert.doesNotMatch(text, /Test Person One|Service seed step|Acme Test|gmail:|Commercial/, "names, summaries and sources stay off the service routes");
  const other = await svc.call(SERVICE, "/api/service/pages/status?ws=harbor");
  assert.deepEqual([other.json.persons, other.json.cases], [0, 0], "another workspace is counted apart");
});

// ---- the 5-second budget ----

test("performance: 2,000 people in Twenty and 5,000 events, a lookup answers in under 5 seconds on the stored and the on-demand path", async () => {
  // Distinct invented names, so one query is one clear match and not an ambiguous list.
  const word = (i: number, salt: number) => {
    let x = Math.imul(i + 1, 2654435761) ^ salt;
    let w = "";
    for (let k = 0; k < 7; k++) { x = Math.imul(x ^ (x >>> 15), 2246822519) >>> 0; w += "abcdefghijklmnopqrstuvwxyz"[x % 26]; }
    return w[0].toUpperCase() + w.slice(1);
  };
  const people = Array.from({ length: 2000 }, (_, i) => person(`${word(i, 11)} ${word(i, 97)}`, "Buyer", null));
  const target = people[42].name;
  const big = spy({ summit: people, harbor: [] }, { summit: { deals: {}, companies: {} } });
  const p = await setup({ mcp: true, now: () => clock, overrides: { personSources: big } });
  try {
    const cookie = await p.signUp("owner@example.com");
    const id = p.store.userByEmail("owner@example.com")!.id;
    const bot = await p.makeBot(cookie, "Perf Finder");
    assert.equal((await p.call(cookie, `/api/bots/${bot.id}/lane`, "PUT", { lane: { ...LANE, workspaces: ["summit"] } })).status, 200);
    const deals = Array.from({ length: 400 }, () => randomUUID());
    p.store.caseEvents.transaction(() => {
      for (let i = 0; i < 5000; i++) addEvent(p.store, id, "summit", { kind: i % 7 === 0 ? "call" : "email", deal_id: deals[i % deals.length], people: [{ twenty_id: people[i % people.length].id, name_as_typed: people[i % people.length].name }], summary: `Perf step ${i}`, source: `gmail:p${String(i).padStart(11, "0")}`, ts: new Date(Date.parse("2026-10-01T00:00:00Z") + i * 60_000).toISOString() });
    });
    const rebuilt = await createPages({ store: p.store, sources: big, workspaces: () => ["summit"], now: () => clock, log: () => {} }).rebuild(id, "summit");
    const clockMs = rebuilt.ms;
    // Seeding blocks the loop for seconds, so the server may have closed the pooled keep-alive socket: send once to refresh it, then time.
    const send = (q: string) => fetch(`${p.base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${bot.token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "lookup_person", arguments: { query: q, format: "page" } } }) });
    const lookup = async (q: string) => {
      const t0 = performance.now();
      const res = await send(q);
      const json = JSON.parse(await res.text()) as Json;
      return { ms: performance.now() - t0, data: JSON.parse(json.result.content[1].text) as Json };
    };
    await send(people[1].name).catch(() => send(people[1].name));
    const stored = await lookup(target);
    assert.equal(stored.data.page_source, "stored");
    addEvent(p.store, id, "summit", { kind: "email", deal_id: deals[0], summary: "Fresh perf step", source: "gmail:p99999999999", ts: "2026-11-20T00:00:00.000Z" });
    const built = await lookup(target);
    assert.equal(built.data.page_source, "built");
    console.log(`# perf: rebuild of ${rebuilt.persons} people and ${rebuilt.cases} cases took ${clockMs} ms; lookup stored ${Math.round(stored.ms)} ms, on demand ${Math.round(built.ms)} ms`);
    assert.ok(rebuilt.persons >= 1900 && rebuilt.cases === 400, `${rebuilt.persons} people, ${rebuilt.cases} cases`);
    assert.ok(stored.ms < 5000, `stored lookup took ${stored.ms} ms`);
    assert.ok(built.ms < 5000, `on-demand lookup took ${built.ms} ms`);
  } finally {
    await p.close();
  }
});

test("an erasure that commits while lookup_person awaits Twenty: the page is returned as built and not stored", async () => {
  const racer = person("Test Person Racer", "Buyer");
  addEvent(store, A, "summit", { kind: "email", deal_id: D1, people: [{ twenty_id: racer.id, name_as_typed: "Test Person Racer" }], summary: "Racer step", source: "gmail:racer000001", ts: "2026-11-19T09:00:00.000Z" });
  const original = src.people;
  src.people = async (u, ws) => {
    const r = await original(u, ws);
    src.people = original;
    store.erasure.erase(A, "summit", { twenty_id: racer.id, name: null, unlinked: new Set() }, { at: new Date().toISOString(), request_ref: "T-LOOKUP", stakeholders_remaining: 0 });
    return r && { ...r, people: [...r.people, racer] };
  };
  try {
    const raced = await page(gBot.token, "Test Person Racer");
    assert.equal(raced.isError, false, raced.text);
    assert.equal(raced.data!.page_source, "built");
    assert.match(raced.data!.page, /Test Person Racer/, "the caller still gets the page it asked for");
  } finally {
    src.people = original;
  }
  assert.ok(!JSON.stringify(store.prepare("SELECT * FROM derived_pages WHERE owner_id = ?").all(A)).includes("Racer"), "no stored page names the erased person");
  assert.equal(store.pages.get(A, "summit", "person", racer.id), null);
});
