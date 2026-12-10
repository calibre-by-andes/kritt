// lookup_person: the lookup behind the MCP tool. London style: Twenty is a stand-in (PersonSources), Kritt's own store is real. A second
// block drives the tool end to end over /mcp with the Twenty stub, to prove the workspace wall. Fictional names only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { type EventInput } from "../src/case-events-store.ts";
import type { PersonFull } from "../src/crm-twenty.ts";
import { createPersonLookup, type PersonSources } from "../src/person-lookup.ts";
import { setup } from "./bot-fixture.ts";

const t = await setup({ mcp: true });
const { call, store, base } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const LANE = { purpose: "Looks people up", why: "A name has to be right before an email goes out", allowed_actions: ["report_activity"], routines: [{ id: "mail", kind: "first_touch", label: "First-touch emails", target: 5, days: ALL_DAYS }] };
const harborBot = await t.makeBot(owner, "Harbor Finder");
const summitBot = await t.makeBot(owner, "Summit Finder");
const bothBot = await t.makeBot(owner, "Both Finder");
const freshBot = await t.makeBot(owner, "Fresh");
for (const [bot, workspaces] of [[harborBot, ["harbor"]], [summitBot, ["summit"]], [bothBot, ["harbor", "summit"]]] as const) assert.equal((await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { ...LANE, workspaces } })).status, 200);

const person = (name: string, jobTitle: string, companyId: string | null = null, id: string = randomUUID()): PersonFull => ({ id, name, jobTitle, email: null, companyId });
type Spy = PersonSources & { calls: { people: number; directoryFor: string[][] } };
function sources(people: PersonFull[], opts: { down?: boolean; truncated?: boolean; companies?: Record<string, string>; deals?: Record<string, { name: string; pointOfContactId: string | null }> } = {}): Spy {
  const calls = { people: 0, directoryFor: [] as string[][] };
  return {
    calls,
    async people() {
      calls.people++;
      return opts.down ? null : { people, truncated: Boolean(opts.truncated) };
    },
    async directory(_u, _w, companyIds) {
      calls.directoryFor.push(companyIds);
      return { deals: new Map(Object.entries(opts.deals ?? {})), companies: new Map(Object.entries(opts.companies ?? {})) };
    },
  };
}
const lookupWith = (s: PersonSources, now?: () => number) => createPersonLookup({ store, sources: s, now }).lookup;
const NOW = Date.parse("2026-11-21T10:00:00Z");

let n = 0;
/** One event straight into the store. The wall is the lane check in report_activity and is tested below; here only the lookup is under test. */
function addEvent(ws: string, e: Partial<EventInput> & { kind: EventInput["kind"]; deal_id?: string | null; case_id?: string | null; ts: string }, who = ownerId) {
  const { deal_id = null, case_id = null, ts, ...rest } = e;
  const input: EventInput = { people: [], summary: "A step", source: `gmail:seed${String(++n).padStart(8, "0")}`, provenance: "live", expires_at: null, caution_owner: null, supersedes: null, ...rest };
  return store.caseEvents.add({ bot_id: harborBot.id, owner_id: who }, ws, { deal_id: deal_id ?? (case_id ? null : randomUUID()), case_id }, input, ts).event;
}

test("one clear match: role, organisation, id, last contact with its source, the deals they are on, and only the people it asked Twenty about", async () => {
  const sigbjorn = person("Sigbjørn Vollan", "Head of operations", "c0000000-0000-4000-8000-000000000001");
  const s = sources([sigbjorn, person("Sigrid Havnes", "Buyer", "c0000000-0000-4000-8000-000000000002"), person("Eline Moen", "CFO")], { companies: { "c0000000-0000-4000-8000-000000000001": "Fjordvik Kraft" } });
  const dealA = randomUUID();
  const dealB = randomUUID();
  addEvent("summit", { kind: "email", deal_id: dealA, people: [{ twenty_id: sigbjorn.id, name_as_typed: "Sigbjorn" }], summary: "Sent the intro", source: "gmail:a1b2c3d4e5f6", ts: "2026-11-10T09:00:00.000Z" });
  addEvent("summit", { kind: "call", deal_id: dealB, people: [{ twenty_id: sigbjorn.id, name_as_typed: "Sigbjorn Vollan" }], summary: "Call about the budget cycle", source: "https://example.com/notes/42", ts: "2026-11-18T14:00:00.000Z" });
  addEvent("summit", { kind: "decision", deal_id: dealB, people: [{ twenty_id: sigbjorn.id, name_as_typed: "Sigbjorn Vollan" }], summary: "Parked until January", ts: "2026-11-20T08:00:00.000Z" });
  const r = await lookupWith(s)(ownerId, "summit", "Sigbjorn");
  assert.deepEqual([r.status, r.ambiguous, r.candidates.length], ["match", false, 1]);
  const hit = r.candidates[0];
  assert.deepEqual([hit.name, hit.org, hit.role, hit.twenty_id, hit.confidence], ["Sigbjørn Vollan", "Fjordvik Kraft", "Head of operations", sigbjorn.id, 1]);
  assert.deepEqual([hit.last_contact!.kind, hit.last_contact!.ts, hit.last_contact!.summary, hit.last_contact!.source, hit.last_contact!.deal_id], ["call", "2026-11-18T14:00:00.000Z", "Call about the budget cycle", "https://example.com/notes/42", dealB], "a decision is not contact");
  assert.deepEqual(hit.deals.map((d) => d.deal_id).sort(), [dealA, dealB].sort());
  assert.deepEqual([s.calls.people, s.calls.directoryFor.length], [1, 1]);
  assert.deepEqual(s.calls.directoryFor[0], ["c0000000-0000-4000-8000-000000000001"], "names were asked for the one person shown, not everybody");
  assert.deepEqual(r.sources, { twenty: "ok", stakeholders: 0, events: r.sources.events });
});

test("ambiguous: two people called Anders Moen come back with their organisations and ids, and nothing is picked", async () => {
  const a = person("Anders Moen", "Engineer", "c0000000-0000-4000-8000-0000000000a1");
  const b = person("Anders Moen", "Buyer", "c0000000-0000-4000-8000-0000000000b2");
  const s = sources([a, b, person("Marit Dalen", "CEO")], { companies: { "c0000000-0000-4000-8000-0000000000a1": "Fjordvik Kraft", "c0000000-0000-4000-8000-0000000000b2": "Nordlys Bygg" } });
  for (const typed of ["Anders", "Anders Moen"]) {
    const r = await lookupWith(s)(ownerId, "summit", typed);
    assert.deepEqual([r.status, r.ambiguous, r.candidates.length], ["ambiguous", true, 2], typed);
    assert.deepEqual(r.candidates.map((c) => c.org).sort(), ["Fjordvik Kraft", "Nordlys Bygg"]);
    assert.deepEqual(r.candidates.map((c) => c.twenty_id).sort(), [a.id, b.id].sort());
    assert.match(r.note, /do not pick/);
  }
  // A step logged by Twenty id lands on that Anders alone; a typed name with no id cannot be given to either of them.
  addEvent("summit", { kind: "email", people: [{ twenty_id: a.id, name_as_typed: "Anders" }], summary: "Mailed Anders at Fjordvik", ts: "2026-11-15T09:00:00.000Z" });
  addEvent("summit", { kind: "email", people: [{ twenty_id: null, name_as_typed: "Anders Moen" }], summary: "Mailed an Anders", ts: "2026-11-19T09:00:00.000Z" });
  const r = await lookupWith(s)(ownerId, "summit", "Anders Moen");
  const byOrg = Object.fromEntries(r.candidates.map((c) => [c.org, c.last_contact?.summary ?? null]));
  assert.deepEqual(byOrg, { "Fjordvik Kraft": "Mailed Anders at Fjordvik", "Nordlys Bygg": null });
});

test("a misheard name finds the person; no match says so", async () => {
  const s = sources([person("Ingrid Fjeldstad", "CIO"), person("Åse Nygård", "CTO")]);
  assert.equal((await lookupWith(s)(ownerId, "summit", "Inkrid Fjeldstadt")).candidates[0]?.name, "Ingrid Fjeldstad");
  assert.equal((await lookupWith(s)(ownerId, "summit", "ase nygard")).candidates[0]?.name, "Åse Nygård");
  const none = await lookupWith(s)(ownerId, "summit", "Zebulon Quark");
  assert.deepEqual([none.status, none.candidates, none.ambiguous], ["none", [], false]);
});

test("backfill never outranks live for last contact, whatever its date; with no live step the backfill is shown as backfill", async () => {
  const who = person("Torvald Brekka", "Programme lead");
  const ref = { twenty_id: who.id, name_as_typed: "Torvald Brekka" };
  addEvent("summit", { kind: "email", people: [ref], summary: "Live email", provenance: "live", ts: "2026-10-02T09:00:00.000Z" });
  addEvent("summit", { kind: "meeting", people: [ref], summary: "Backfilled meeting, much later date", provenance: "backfill", ts: "2026-11-19T09:00:00.000Z" });
  const mixed = (await lookupWith(sources([who]))(ownerId, "summit", "Torvald Brekka")).candidates[0];
  assert.deepEqual([mixed.last_contact!.summary, mixed.last_contact!.provenance], ["Live email", "live"]);
  const onlyBackfill = person("Gunhild Aas", "Adviser");
  addEvent("summit", { kind: "call", people: [{ twenty_id: onlyBackfill.id, name_as_typed: "Gunhild Aas" }], summary: "Recovered from old notes", provenance: "backfill", ts: "2026-09-01T09:00:00.000Z" });
  const old = (await lookupWith(sources([onlyBackfill]))(ownerId, "summit", "Gunhild Aas")).candidates[0];
  assert.deepEqual([old.last_contact!.summary, old.last_contact!.provenance], ["Recovered from old notes", "backfill"]);
});

test("open cautions: not expired, not superseded; a caution on a deal applies to the people on it", async () => {
  const who = person("Rakel Strand", "Procurement lead");
  const ref = { twenty_id: who.id, name_as_typed: "Rakel Strand" };
  const deal = randomUUID();
  const caution = (summary: string, expires_at: string, extra: Partial<EventInput> = {}, people = [ref]) => addEvent("summit", { kind: "caution", deal_id: deal, people, summary, source: `file:holds/${summary.replace(/\W+/g, "-")}.md`, expires_at, caution_owner: "Domain lead", ts: "2026-11-10T09:00:00.000Z", ...extra });
  const old = caution("Hold on pricing talk", "2026-12-31T00:00:00.000Z");
  const lapsed = caution("Do not mention the audit", "2026-11-01T00:00:00.000Z");
  const replaced = caution("Wait for the board", "2026-12-15T00:00:00.000Z");
  const fix = caution("Board has met, only the pilot may be discussed", "2026-12-20T00:00:00.000Z", { supersedes: replaced.event_id });
  const onDeal = caution("Whole deal on hold", "2026-12-25T00:00:00.000Z", {}, []);
  addEvent("summit", { kind: "email", deal_id: deal, people: [ref], summary: "Mailed Rakel", ts: "2026-11-12T09:00:00.000Z" });
  const open = (await lookupWith(sources([who]), () => NOW)(ownerId, "summit", "Rakel")).candidates[0].open_cautions;
  assert.deepEqual(open.map((c) => c.event_id).sort(), [old.event_id, fix.event_id, onDeal.event_id].sort());
  assert.ok(!open.some((c) => [lapsed.event_id, replaced.event_id].includes(c.event_id)), "expired and superseded are not open");
  assert.deepEqual([open.find((c) => c.event_id === old.event_id)!.applies_to, open.find((c) => c.event_id === onDeal.event_id)!.applies_to], ["person", "deal_or_case"]);
  assert.deepEqual([open[0].caution_owner, typeof open[0].expires_at, typeof open[0].source], ["Domain lead", "string", "string"]);
  // Later, the same rows hold fewer open cautions: they lapse on their own.
  const later = (await lookupWith(sources([who]), () => Date.parse("2026-12-27T00:00:00Z"))(ownerId, "summit", "Rakel")).candidates[0].open_cautions;
  assert.deepEqual(later.map((c) => c.event_id), [old.event_id]);
});

test("stakeholders on the owner's prep cases are candidates, with the case as their link; Twenty down falls back to Kritt's own records", async () => {
  const made = await call(owner, "/api/cases", "POST", { workspace: "summit", company_name: "Brekka Havn", title: "Prep for Brekka" });
  const caseId = made.json.case.id as string;
  store.cases.saveModel(caseId, { stakeholders: [{ name: "Halvor Tvedt", role: "Harbour master" }, { name: "Solveig Rud", role: "Finance" }] }, "user");
  const r = await lookupWith(sources([], { down: true }))(ownerId, "summit", "Halvor");
  assert.deepEqual([r.status, r.sources.twenty, r.sources.stakeholders], ["match", "unavailable", 2]);
  assert.deepEqual([r.candidates[0].name, r.candidates[0].org, r.candidates[0].role, r.candidates[0].sources], ["Halvor Tvedt", "Brekka Havn", "Harbour master", ["stakeholder"]]);
  assert.deepEqual(r.candidates[0].cases, [{ case_id: caseId, title: "Prep for Brekka" }]);
  assert.match(r.note, /Twenty did not answer/);
  // A case in the other workspace, or another owner's case, is not searched.
  assert.equal((await lookupWith(sources([], { down: true }))(ownerId, "harbor", "Halvor")).status, "none");
  assert.equal((await lookupWith(sources([], { down: true }))(randomUUID(), "summit", "Halvor")).status, "none");
  const trunc = await lookupWith(sources([person("Vera Lund", "COO")], { truncated: true }))(ownerId, "summit", "Vera");
  assert.match(trunc.note, /more people than one read returns/);
});

test("events are never read across owners or workspaces", async () => {
  const who = person("Leif Brenna", "CTO");
  addEvent("harbor", { kind: "email", people: [{ twenty_id: who.id, name_as_typed: "Leif Brenna" }], summary: "An harbor-side email", ts: "2026-11-17T09:00:00.000Z" });
  addEvent("summit", { kind: "email", people: [{ twenty_id: who.id, name_as_typed: "Leif Brenna" }], summary: "A summit-side email", ts: "2026-11-16T09:00:00.000Z" });
  const g = (await lookupWith(sources([who]))(ownerId, "summit", "Leif")).candidates[0];
  assert.equal(g.last_contact!.summary, "A summit-side email");
  const other = randomUUID();
  const foreign = await lookupWith(sources([who]))(other, "summit", "Leif");
  assert.equal(foreign.candidates[0].last_contact, null, "another owner's events are invisible");
});

// ---- over /mcp, with the Twenty stub: the wall ----
type Json = Record<string, any>;
let rpcId = 1;
async function tool(token: string, name: string, args: Json = {}) {
  const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }) });
  const json = JSON.parse(await res.text()) as Json;
  const result = json.result ?? {};
  const body = result.content?.[1]?.text;
  return { status: res.status, isError: Boolean(result.isError) || Boolean(json.error), text: (result.content?.[0]?.text ?? json.error?.message ?? "") as string, data: body ? (JSON.parse(body) as Json) : null };
}
const stubPerson = (first: string, last: string, jobTitle: string, companyId: string | null = null) => ({ id: randomUUID(), name: { firstName: first, lastName: last }, jobTitle, companyId, emails: { primaryEmail: null } });
const fjordDeal = t.addDeal("summit", "Fjordvik renewal"); // before the first lookup: the deal list is cached for about a minute
const fjordvik = { id: randomUUID(), name: "Fjordvik Kraft", domainName: { primaryLinkUrl: "fjordvik.example" } };
t.summit.data.companies.push(fjordvik);
const summitOnly = stubPerson("Bjørnar", "Skaug", "Head of operations", fjordvik.id);
const harborOnly = stubPerson("Tordis", "Eng", "Founder");
t.summit.data.people.push(summitOnly, stubPerson("Eline", "Moen", "CFO"));
t.harbor.data.people.push(harborOnly);

test("over /mcp: a summit bot finds a summit person with the company name; an harbor bot cannot reach summit by name or by workspace, and the reverse", async () => {
  const g = await tool(summitBot.token, "lookup_person", { query: "Bjornar" });
  assert.equal(g.isError, false, g.text);
  assert.deepEqual([g.data!.status, g.data!.workspace, g.data!.candidates[0].name, g.data!.candidates[0].org, g.data!.candidates[0].twenty_id], ["match", "summit", "Bjørnar Skaug", "Fjordvik Kraft", summitOnly.id]);
  // The harbor bot sees only harbor: the summit person does not exist for it.
  const a = await tool(harborBot.token, "lookup_person", { query: "Bjornar" });
  assert.deepEqual([a.isError, a.data!.status, a.data!.workspace, a.data!.candidates], [false, "none", "harbor", []]);
  assert.doesNotMatch(JSON.stringify(a.data), /Skaug|Fjordvik Kraft/);
  const wrong = await tool(harborBot.token, "lookup_person", { query: "Bjornar", workspace: "summit" });
  assert.deepEqual([wrong.isError, /not bound to the summit workspace/.test(wrong.text)], [true, true]);
  const back = await tool(summitBot.token, "lookup_person", { query: "Tordis", workspace: "harbor" });
  assert.deepEqual([back.isError, /not bound to the harbor workspace/.test(back.text)], [true, true]);
  assert.equal((await tool(summitBot.token, "lookup_person", { query: "Tordis" })).data!.status, "none", "and a summit bot does not find an harbor person");
  assert.equal((await tool(harborBot.token, "lookup_person", { query: "Tordis" })).data!.candidates[0].name, "Tordis Eng");
});

test("over /mcp: a bot bound to two workspaces must name one; an unlocked lane, a person token and bad input are refused", async () => {
  const both = await tool(bothBot.token, "lookup_person", { query: "Eline" });
  assert.deepEqual([both.isError, /more than one workspace/.test(both.text)], [true, true]);
  const named = await tool(bothBot.token, "lookup_person", { query: "Eline", workspace: "summit" });
  assert.equal(named.data!.candidates[0].name, "Eline Moen");
  const fresh = await tool(freshBot.token, "lookup_person", { query: "Eline" });
  assert.deepEqual([fresh.isError, /Lane not locked yet/.test(fresh.text)], [true, true]);
  const person = (await call(owner, "/api/tokens", "POST", { label: "mine" })).json.token as string;
  assert.equal((await tool(person, "lookup_person", { query: "Eline" })).isError, true, "a person's token has no such tool");
  for (const args of [{}, { query: "" }, { query: "x".repeat(81) }, { query: "Eline", workspace: "elsewhere" }]) assert.equal((await tool(harborBot.token, "lookup_person", args)).isError, true, JSON.stringify(args).slice(0, 40));
  // Read-only: it wrote nothing.
  const before = Number((store.prepare("SELECT COUNT(*) AS n FROM case_events").get() as { n: number }).n);
  await tool(summitBot.token, "lookup_person", { query: "Bjornar" });
  assert.equal(Number((store.prepare("SELECT COUNT(*) AS n FROM case_events").get() as { n: number }).n), before);
});

test("end to end: an event written by report_activity shows up as the person's last contact and open caution", async () => {
  const deal = fjordDeal;
  const w = await tool(summitBot.token, "report_activity", { type: "email_sent", deal_id: deal, event: { kind: "email", people: [{ twenty_id: summitOnly.id, name_as_typed: "Bjornar Skaug" }], summary: "Sent the renewal outline", source: "gmail:e2e000000001" } });
  assert.equal(w.isError, false, w.text);
  const c = await tool(summitBot.token, "report_activity", { type: "other", deal_id: deal, event: { kind: "caution", people: [{ twenty_id: summitOnly.id, name_as_typed: "Bjornar" }], summary: "Commercial hold until the board has met", source: "file:holds/e2e.md", caution_owner: "Domain lead", expires_at: new Date(Date.now() + 20 * 86_400_000).toISOString() } });
  assert.equal(c.isError, false, c.text);
  const r = await tool(summitBot.token, "lookup_person", { query: "Bjornar Skaug" });
  const hit = r.data!.candidates[0];
  assert.deepEqual([hit.last_contact.summary, hit.last_contact.source, hit.last_contact.deal_id, hit.last_contact.provenance], ["Sent the renewal outline", "gmail:e2e000000001", deal, "live"]);
  assert.deepEqual([hit.open_cautions.length, hit.open_cautions[0].caution_owner, hit.deals.map((d: Json) => [d.deal_id, d.name])], [1, "Domain lead", [[deal, "Fjordvik renewal"]]]);
  // The page for the same person, over the same tool.
  const page = (await tool(summitBot.token, "lookup_person", { query: "Bjornar Skaug", format: "page" })).data!.page as string;
  assert.match(page, /^# Bjørnar Skaug/);
  assert.match(page, new RegExp(`/case/summit/${deal}`));
  assert.match(page, /Commercial hold until the board has met/);
  assert.equal((await tool(summitBot.token, "lookup_person", { query: "Bjornar Skaug" })).data!.page, undefined, "json by default");
  // The harbor bot, bound to the other workspace, learns none of it.
  assert.doesNotMatch(JSON.stringify((await tool(harborBot.token, "lookup_person", { query: "Bjornar Skaug" })).data), /renewal|commercial hold/i);
});

test("performance: 5,000 people and 20,000 events answer a lookup well under five seconds", async () => {
  const first = ["Aksel", "Bjørg", "Cecilie", "Dagny", "Einar", "Frida", "Gustav", "Hedda", "Ivar", "Jorunn", "Knut", "Liv", "Magnus", "Nora", "Olav", "Pernille", "Ragna", "Sigurd", "Tora", "Ulrik"];
  const last = Array.from({ length: 250 }, (_, i) => `${["Fjell", "Dal", "Strand", "Berg", "Vik", "Lund", "Haug", "Moen", "Nes", "Bakke"][i % 10]}${["stad", "heim", "vold", "nes", "by", "dal", "rud", "set", "land", "gard"][Math.floor(i / 10) % 10]}${i >= 100 ? "sen" : ""}`);
  const people: PersonFull[] = Array.from({ length: 5000 }, (_, i) => person(`${first[i % first.length]} ${last[Math.floor(i / first.length) % last.length]}${i >= 4000 ? ` ${String.fromCharCode(65 + (i % 26))}` : ""}`, "Role", `c0000000-0000-4000-8000-${String(i % 400).padStart(12, "0")}`));
  const target = person("Sigbjørn Vollan", "Head of operations", "c0000000-0000-4000-8000-000000000007");
  people.push(target);
  const owner2 = randomUUID();
  const ws = "summit";
  const seed = process.hrtime.bigint();
  store.caseEvents.transaction(() => {
    for (let i = 0; i < 20_000; i++) {
      const who = people[(i * 7) % people.length];
      const ts = new Date(Date.parse("2026-01-01T00:00:00Z") + i * 900_000).toISOString();
      store.caseEvents.add({ bot_id: harborBot.id, owner_id: owner2 }, ws, { deal_id: `d0000000-0000-4000-8000-${String(i % 900).padStart(12, "0")}`, case_id: null }, { kind: i % 5 === 0 ? "call" : "email", people: [{ twenty_id: who.id, name_as_typed: who.name }], summary: "Seeded step", source: `gmail:perf${String(i).padStart(10, "0")}`, provenance: i % 9 === 0 ? "backfill" : "live", expires_at: null, caution_owner: null, supersedes: null }, ts);
    }
    store.caseEvents.add({ bot_id: harborBot.id, owner_id: owner2 }, ws, { deal_id: randomUUID(), case_id: null }, { kind: "email", people: [{ twenty_id: target.id, name_as_typed: "Sigbjorn" }], summary: "The one that matters", source: "gmail:perf-target-1", provenance: "live", expires_at: null, caution_owner: null, supersedes: null }, "2026-11-20T09:00:00.000Z");
  });
  const seedMs = Number(process.hrtime.bigint() - seed) / 1e6;
  assert.equal(store.caseEvents.countFor(owner2).case_events, 20_001);
  const s = sources(people, { companies: { "c0000000-0000-4000-8000-000000000007": "Fjordvik Kraft" } });
  const lookup = lookupWith(s);
  const timings: number[] = [];
  let out;
  for (const typed of ["Sigbjorn", "Sigbjron Wollan", "Aksel Fjellstad", "Nora"]) {
    const t0 = process.hrtime.bigint();
    out = await lookup(owner2, ws, typed);
    timings.push(Number(process.hrtime.bigint() - t0) / 1e6);
    if (typed === "Sigbjorn") assert.deepEqual([out.status, out.candidates[0].name, out.candidates[0].last_contact?.summary], ["match", "Sigbjørn Vollan", "The one that matters"]);
  }
  console.log(`# seeded 5,001 people and 20,001 events in ${seedMs.toFixed(0)} ms; lookups took ${timings.map((x) => `${x.toFixed(0)} ms`).join(", ")} (queries: Sigbjorn, Sigbjron Wollan, Aksel Fjellstad, Nora)`);
  assert.ok(out);
  for (const ms of timings) assert.ok(ms < 5000, `a lookup took ${ms} ms`);
  assert.ok(Math.max(...timings) < 2500, "and with room to spare");
});
