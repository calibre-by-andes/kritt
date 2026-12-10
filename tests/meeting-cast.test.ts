// "Choose your character": the counterpart picker on the live screen. The cast (attendees, voices, case people, Twenty people) merged by a loose
// name key, the owner's pick with its limits, the brief that follows it, and the workspace wall.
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
import { buildCast, findLoose, looseKey } from "../src/meeting-cast.ts";
import { castHtml, castSig } from "../web/live-cast.js";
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
  delay: 0,
  script: (_content: string): Record<string, unknown> => ({ people: [] }),
  async create(body: Record<string, unknown>) {
    const tools = body.tools as { name: string }[] | undefined;
    if (tools?.[0]?.name !== "brief") throw new Error("unexpected model call");
    model.calls++;
    if (model.delay) await new Promise((r) => setTimeout(r, model.delay));
    const content = String(((body.messages as { content: string }[])[0] ?? {}).content);
    return { content: [{ type: "tool_use", id: "tu_brief", name: "brief", input: model.script(content) }], usage: { input_tokens: 1000, output_tokens: 100 }, stop_reason: "tool_use" };
  },
};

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


const G = meeting("summit", D1, co, "Northwind AI Strategy", "Agree who hosts the Q1 event");
store.caseNotes.upsert(G.dc.id, G.board.id, { name: "Anna Berg", org: "Northwind", side: "client" }, "manual");
store.caseNotes.upsert(G.dc.id, G.board.id, { name: "Cleo Name", role: "Adviser", org: "Northwind", side: "client" }, "manual");
store.dealCases.save(G.dc.id, { ...emptyBusinessCase(), people: [{ id: "p1", name: "Mattias Karimi", role: "Founder", title: "Founder", sources: [] }] as never }, "user");
// A voice named "Matias" says two lines in this meeting.
const sess = store.createSession(sellerId, G.board.id, "upload");
store.setConsent(sellerId, sess.id, { checkbox: true });
store.saveIntake(G.board.id, { workspace: "summit", opportunity_id: D1, text_hash: randomUUID(), speakers: { seller: { role: "seller", name: "Me" }, "client-1": { role: "client", name: "Matias" } } });
store.addSegments(sellerId, sess.id, [
  { speaker: "seller", start_ms: 0, end_ms: 2000, text: "Tell me what matters most to you this year." },
  { speaker: "client-1", start_ms: 2500, end_ms: 6500, text: "We want the board to see the plan." },
  { speaker: "client-1", start_ms: 7000, end_ms: 9000, text: "And we prefer mornings." },
]);
// harbor: an account with its own people; none of them may reach the summit cast.
const A = meeting("harbor", DA, coA, "Fjord Pilot", "Sign the pilot");
store.caseNotes.upsert(A.dc.id, A.board.id, { name: "Zed Harbor", side: "client" }, "manual");
store.dealCases.save(A.dc.id, { ...emptyBusinessCase(), people: [{ id: "a1", name: "Harbor Secret", role: "", title: "", sources: [] }] as never }, "user");

const castOf = (id: string, who = seller) => call(who, `/api/live/${id}/cast`);
const pick = (id: string, refs: string[], who = seller) => call(who, `/api/live/${id}/counterparts`, "PUT", { refs });
const refOf = (cast: any[], name: string) => cast.find((c) => c.name === name)?.ref as string;

test("loose matching ignores accents, case and doubled letters, and never guesses between two first names", () => {
  assert.equal(looseKey("Mattias Karimi"), looseKey("matias  KARIMI"));
  assert.equal(looseKey("José Álvarez"), looseKey("Jose Alvarez"));
  const people = [{ name: "Mattias Karimi" }, { name: "Anna Berg" }, { name: "Anna Dahl" }];
  assert.equal(findLoose("Matias", people, (p) => p.name)?.name, "Mattias Karimi");
  assert.equal(findLoose("Matias Karimi", people, (p) => p.name)?.name, "Mattias Karimi");
  assert.equal(findLoose("Anna", people, (p) => p.name), null, "two Annas: no match");
  assert.equal(findLoose("Anna Berg", people, (p) => p.name)?.name, "Anna Berg");
  assert.equal(findLoose("Matias Other", people, (p) => p.name), null, "a full name must match in full");
  assert.equal(findLoose("", people, (p) => p.name), null);
});

test("the cast unions attendees, voices, case people and Twenty people, and merges Matias with Mattias Karimi", async () => {
  const r = await castOf(G.row.id);
  assert.equal(r.status, 200);
  assert.equal(r.json.owner, true);
  const names = r.json.cast.map((c: any) => c.name).sort();
  assert.deepEqual(names, ["Anna Berg", "Bo Dahl", "Cleo Name", "Mattias Karimi"]);
  const m = r.json.cast.find((c: any) => c.name === "Mattias Karimi");
  assert.equal(m.talk, 2);
  assert.ok(m.sources.includes("voice") && m.sources.includes("case"));
  assert.equal(m.role, "Founder");
  assert.equal(m.initials, "MK");
  const a = r.json.cast.find((c: any) => c.name === "Anna Berg");
  assert.equal(a.ref, anna.id, "a Twenty person is shown by its Twenty id");
  assert.ok(a.sources.includes("attendee") && a.sources.includes("twenty"));
  assert.equal(a.role, "CFO");
  assert.equal(a.talk, 0);
  assert.equal(r.json.cast[0].name, "Mattias Karimi", "the one talking comes first when nobody is picked");
  assert.deepEqual(r.json.suggest.map((s: any) => [s.voice, s.name]), [["Matias", "Mattias Karimi"]]);
  assert.ok(r.json.cast.every((c: any) => c.picked === false));
  assert.ok(r.json.cast.length <= 24);
});

test("PUT counterparts: the owner picks, a non-owner gets 403, unknown refs and more than three get 400, another user's meeting is 404", async () => {
  const cast = (await castOf(G.row.id)).json.cast;
  const ok = await pick(G.row.id, [refOf(cast, "Mattias Karimi")]);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.cast.filter((c: any) => c.picked).map((c: any) => c.name), ["Mattias Karimi"]);
  assert.deepEqual(ok.json.suggest, [], "a picked voice is no longer suggested");
  assert.equal(store.live.counterparts(G.row.id)[0].name, "Mattias Karimi");
  assert.equal((await pick(G.row.id, ["nope"])).status, 400);
  assert.equal((await pick(G.row.id, cast.slice(0, 4).map((c: any) => c.ref))).status, 400);
  assert.equal((await call(seller, `/api/live/${G.row.id}/counterparts`, "PUT", { refs: "x" })).status, 400);
  assert.equal((await pick(G.row.id, [])).status, 200, "an empty list clears the pick");
  assert.equal((await pick(G.row.id, [refOf(cast, "Bo Dahl")], other)).status, 404, "another user's meeting is not found");
  assert.equal((await castOf(G.row.id, other)).status, 404);
  // A reader who may see the meeting but does not own it: read-only.
  const real = store.live.access;
  store.live.access = { mayRow: () => true, seesOthers: () => true } as never;
  try {
    assert.equal((await pick(G.row.id, [refOf(cast, "Bo Dahl")], other)).status, 403);
  } finally {
    store.live.access = real;
  }
  assert.deepEqual(store.live.counterparts(G.row.id), [], "the 403 changed nothing");
});

test("a pick works on an ended meeting too: the record keeps who it was with", async () => {
  const done = meeting("summit", D1, co, "Northwind Ended", "Done");
  store.live.finish(done.row.id, { ok: true });
  const cast = (await castOf(done.row.id)).json.cast;
  assert.ok(cast.length >= 2);
  const r = await pick(done.row.id, [cast[0].ref, cast[1].ref]);
  assert.equal(r.status, 200);
  assert.equal(r.json.ended, true);
  assert.equal(store.live.counterparts(done.row.id).length, 2);
});

test("after a pick the brief lists exactly the picked people in pick order, and the cache is not stale", async () => {
  const before = (await call(seller, `/api/live/${G.row.id}/brief`)).json;
  assert.deepEqual(before.people.map((p: any) => p.name).sort(), ["Anna Berg", "Cleo Name"], "no pick: the attendees");
  const cast = (await castOf(G.row.id)).json.cast;
  const r = await pick(G.row.id, [refOf(cast, "Mattias Karimi"), refOf(cast, "Bo Dahl")]);
  assert.equal(r.status, 200);
  const after = (await call(seller, `/api/live/${G.row.id}/brief`)).json;
  assert.deepEqual(after.people.map((p: any) => p.name), ["Mattias Karimi", "Bo Dahl"]);
  assert.equal(after.people[1].who.role.text, "Head of IT");
  const rows = store.database.prepare("SELECT cache_key FROM meeting_briefs WHERE meeting_id = ?").all(G.row.id) as { cache_key: string }[];
  assert.equal(rows.length, 1);
  // Changing the pick again changes what the next GET returns, with no Refresh.
  await pick(G.row.id, [refOf(cast, "Cleo Name")]);
  const again = (await call(seller, `/api/live/${G.row.id}/brief`)).json;
  assert.deepEqual(again.people.map((p: any) => p.name), ["Cleo Name"]);
  const keyNow = (store.database.prepare("SELECT cache_key FROM meeting_briefs WHERE meeting_id = ?").get(G.row.id) as any).cache_key;
  assert.notEqual(keyNow, rows[0].cache_key);
  // Clearing the pick falls back to the attendees.
  await pick(G.row.id, []);
  assert.deepEqual((await call(seller, `/api/live/${G.row.id}/brief`)).json.people.map((p: any) => p.name).sort(), ["Anna Berg", "Cleo Name"]);
});

test("the wall: a summit meeting's cast never holds harbor people, and the other way round", async () => {
  const g = (await castOf(G.row.id)).json.cast.map((c: any) => c.name).join("|");
  assert.ok(!/Zed|Harbor/.test(g));
  const a = await castOf(A.row.id);
  assert.equal(a.status, 200);
  const an = a.json.cast.map((c: any) => c.name).sort();
  assert.deepEqual(an, ["Harbor Secret", "Zed Harbor"]);
  assert.ok(!/Anna|Mattias|Bo Dahl/.test(an.join("|")));
  // A ref from the other workspace is not in this cast.
  assert.equal((await pick(G.row.id, [zed.id])).status, 400);
});

test("the strip is a row of buttons with aria-pressed, a dot for those who spoke, and no editing for a reader", () => {
  const w = new Proxy({}, { get: (_t, k) => String(k) }) as Record<string, string>;
  const d = { owner: true, max: 3, ended: false, suggest: [{ voice: "Matias", ref: "r1", name: "Mattias Karimi" }], cast: [{ ref: "r1", name: "Mattias Karimi", role: "Founder", org: "", initials: "MT", sources: ["case"], talk: 2, picked: true }, { ref: "r2", name: "<b>Bo</b>", role: "", org: "Northwind", initials: "B", sources: [], talk: 0, picked: false }] };
  const html = castHtml(d, w);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /aria-pressed="false"/);
  assert.match(html, /cs-dot/);
  assert.match(html, /cs-add/);
  assert.ok(!html.includes("<b>Bo</b>"), "names are escaped");
  assert.ok(!/ disabled/.test(html));
  assert.match(castHtml({ ...d, owner: false }, w), / disabled/);
});

const tw = (id: string, name: string, jobTitle = "") => ({ id, name, jobTitle, email: null });
const att = (id: string, name: string) => ({ id, deal_case_id: "d", board_id: "b", name, email: "", org: "", role: "", side: "client", origin: "manual", note_id: null, created_at: "", updated_at: "" }) as never;
const gathered = (o: Partial<Parameters<typeof buildCast>[0]>) => ({ twenty: [], attendees: [], voices: new Map<string, number>(), casePeople: [], company: "", ...o });

test("a full name joins a first-name-only entry only when that entry holds no other full name", () => {
  // Erling Berg in Twenty, "Erling" on the invite, Erling Haaland on the business case: two people.
  const e = buildCast(gathered({ twenty: [tw("t-berg", "Erling Berg")], attendees: [att("a1", "Erling")], casePeople: [{ name: "Erling Haaland", title: "Striker" }] }), []);
  assert.deepEqual(e.map((c) => c.name).sort(), ["Erling", "Erling Berg", "Erling Haaland"], "the first name fits two people: it stays its own tile and joins neither");
  assert.equal(e.find((c) => c.name === "Erling Berg")!.ref, "t-berg");
  assert.notEqual(e.find((c) => c.name === "Erling Haaland")!.ref, "t-berg");
  // The same with a first-name voice and a first-name attendee for "Bo".
  const b = buildCast(gathered({ twenty: [tw("t-dahl", "Bo Dahl")], attendees: [att("a2", "Bo")], voices: new Map([["Bo", 3]]), casePeople: [{ name: "Bo Svensson", title: "" }] }), []);
  assert.deepEqual(b.map((c) => c.name).sort(), ["Bo", "Bo Dahl", "Bo Svensson"], "Bo Svensson is not Bo Dahl, and Bo is neither");
  assert.equal(b.find((c) => c.name === "Bo")!.talk, 3, "the voice Bo and the invite's Bo are one tile");
  assert.equal(b.find((c) => c.name === "Bo Dahl")!.talk, 0);
  assert.equal(b.find((c) => c.name === "Bo Dahl")!.ref, "t-dahl");
  assert.ok(b.find((c) => c.name === "Bo Svensson")!.ref.startsWith("case:"));
  // A first name alone still joins the one full name that has it.
  const m = buildCast(gathered({ attendees: [att("a3", "Matias")], casePeople: [{ name: "Mattias Karimi", title: "Founder" }] }), []);
  assert.equal(m.length, 1);
  assert.equal(m[0].name, "Mattias Karimi");
});

test("two Twenty contacts never merge, even with one name", () => {
  const c = buildCast(gathered({ twenty: [tw("t1", "Anna Berg"), tw("t2", "Anna Berg")], attendees: [att("a1", "Anna Berg")] }), []);
  assert.equal(c.length, 2);
  assert.deepEqual(c.map((x) => x.ref).sort(), ["t1", "t2"]);
  // A name shared by a Twenty person and a case person keeps the Twenty id.
  const one = buildCast(gathered({ twenty: [tw("t9", "Madonna")], casePeople: [{ name: "Madonna Ciccone", title: "" }] }), []);
  assert.equal(one.length, 1);
  assert.equal(one[0].name, "Madonna", "the name is not overwritten while a Twenty person holds it");
  assert.equal(one[0].ref, "t9");
});

test("an exact spelling beats the loose one: Ane Hansen is not Anne Hansen", () => {
  const people = [{ name: "Anne Hansen" }, { name: "Ane Hansen" }];
  assert.equal(findLoose("Ane Hansen", people, (p) => p.name)?.name, "Ane Hansen");
  assert.equal(findLoose("Anne Hansen", people, (p) => p.name)?.name, "Anne Hansen");
});

test("a pick builds nothing: two PUTs make no model call, and the next read builds once, past the rebuild gap", async () => {
  const cast = (await castOf(G.row.id)).json.cast;
  await call(seller, `/api/live/${G.row.id}/brief`);
  process.env.KRITT_BRIEF_MIN_GAP_MS = "30000";
  try {
    const before = model.calls;
    assert.equal((await pick(G.row.id, [refOf(cast, "Bo Dahl")])).status, 200);
    assert.equal((await pick(G.row.id, [refOf(cast, "Mattias Karimi")])).status, 200);
    assert.equal(model.calls, before, "no model call on a pick");
    const r = await call(seller, `/api/live/${G.row.id}/brief`);
    assert.equal(r.json.fresh_in, undefined, "the old person's brief is not held back");
    assert.deepEqual(r.json.people.map((p: any) => p.name), ["Mattias Karimi"]);
    assert.equal(model.calls, before + 1, "one build when the brief is read");
    await call(seller, `/api/live/${G.row.id}/brief`);
    assert.equal(model.calls, before + 1, "read again: cached");
  } finally {
    process.env.KRITT_BRIEF_MIN_GAP_MS = "0";
    await pick(G.row.id, []);
  }
});

test("a picked case person's title is the brief's role, shown with the source case; the pick is in the data export", async () => {
  const cast = (await castOf(G.row.id)).json.cast;
  await pick(G.row.id, [refOf(cast, "Mattias Karimi")]);
  const p = (await call(seller, `/api/live/${G.row.id}/brief`)).json.people[0];
  assert.equal(p.who.role.text, "Founder");
  assert.equal(p.who.role.sources[0].kind, "case");
  const row = (store.exportUser(sellerId) as any).live_meetings.find((m: any) => m.id === G.row.id);
  assert.deepEqual(row.counterparts.map((c: any) => c.name), ["Mattias Karimi"]);
  assert.equal(row.goal_source, null);
  await pick(G.row.id, []);
});

test("a second pick while the first brief is building: the brief ends up showing the second person", async () => {
  const cast = (await castOf(G.row.id)).json.cast;
  await pick(G.row.id, [refOf(cast, "Cleo Name")]);
  await call(seller, `/api/live/${G.row.id}/brief`);
  model.delay = 400;
  try {
    await pick(G.row.id, [refOf(cast, "Bo Dahl")]);
    const first = call(seller, `/api/live/${G.row.id}/brief`);
    await new Promise((r) => setTimeout(r, 150));
    await pick(G.row.id, [refOf(cast, "Mattias Karimi")]);
    const second = await call(seller, `/api/live/${G.row.id}/brief`);
    await first;
    assert.deepEqual(second.json.people.map((p: any) => p.name), ["Mattias Karimi"]);
    assert.deepEqual((await call(seller, `/api/live/${G.row.id}/brief`)).json.people.map((p: any) => p.name), ["Mattias Karimi"], "and it stays that way");
    // Refresh honours the pick prefix the same way: after a pick it is not held back either.
    process.env.KRITT_BRIEF_MIN_GAP_MS = "30000";
    await pick(G.row.id, [refOf(cast, "Cleo Name")]);
    const r = await call(seller, `/api/live/${G.row.id}/brief/refresh`, "POST");
    assert.deepEqual(r.json.people.map((p: any) => p.name), ["Cleo Name"]);
    assert.equal(r.json.fresh_in, undefined);
  } finally {
    model.delay = 0;
    process.env.KRITT_BRIEF_MIN_GAP_MS = "0";
    await pick(G.row.id, []);
  }
});

test("the strip redraws for picks, suggestions and people, not for talk counts", () => {
  const base = { owner: true, ended: false, max: 3, suggest: [], cast: [{ ref: "a", talk: 1, picked: false }, { ref: "b", talk: 0, picked: true }] };
  assert.equal(castSig(base), castSig({ ...base, cast: base.cast.map((c) => ({ ...c, talk: c.talk + 5 })) }));
  assert.notEqual(castSig(base), castSig({ ...base, cast: [...base.cast, { ref: "c", talk: 0, picked: false }] }));
  assert.notEqual(castSig(base), castSig({ ...base, suggest: [{ ref: "a", voice: "A", name: "A" }] }));
  assert.notEqual(castSig(base), castSig({ ...base, cast: [{ ref: "a", talk: 1, picked: true }, base.cast[1]] }));
  // One suggestion row is always reserved for the owner, with or without a chip.
  const w = new Proxy({}, { get: (_t, k) => String(k) }) as Record<string, string>;
  assert.match(castHtml({ ...base, cast: [] }, w), /cs-sugbox/);
});
