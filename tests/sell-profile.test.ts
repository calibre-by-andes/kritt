// "What we sell" (mock model, no network): profile CRUD, versions and restore, validation (including the objection playbook), the workspace wall,
// the offerings a case has in play, the coach's static block, the objection match, the synthetic prospect staying blind to it,
// and the business case builder drawing on the profile as a hypothesis.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { callCost } from "../src/ask.ts";
import { buildPrompt, gatherEvidence } from "../src/business-case.ts";
import { normalizeBusinessCase } from "../src/business-case-model.ts";
import { normalizeModel } from "../src/case-model.ts";
import { buildCoachSystem, buildPlanSystem, createCoach } from "../src/coach.ts";
import { loadConfig } from "../src/config.ts";
import { analyse, newMemory, type Clock } from "../src/meeting-memory.ts";
import { buildPersona } from "../src/rehearse.ts";
import { hintLines, matchPlaybook, profileText, validateProfile, type SellProfile } from "../src/sell-profile.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { blankObjection, linesOf, move, textOf, toPayload } from "../web/sell-model.js";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-sell-")), name);
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const env = (db: string, both = true) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: both ? summit.url : "", KRITT_TWENTY_KEY_SUMMIT: both ? summit.key : "",
});

const calls: any[] = [];
const mock = {
  async create(body: Record<string, unknown>) {
    if ((body.tools as any[] | undefined)?.[0]?.name === "plan") return { content: [{ type: "tool_use", id: "tu_plan", name: "plan", input: { goal: "Agree a pilot.", arc: ["Discovery", "VisionMatch", "Power"], pov: "A hypothesis.", target_next_step: "A dated pilot." } }], usage: { input_tokens: 10, output_tokens: 10 } };
    calls.push(structuredClone(body));
    return { content: [{ type: "tool_use", id: "tu_s", name: "suggest", input: { say: "What would a good result look like?", why: "Opens.", type: "open", topic: "objective", alternatives: ["Who else is involved?", "When does this need to land?"], segment_hint: "stay" } }], usage: { input_tokens: 10, output_tokens: 10 } };
  },
};
const app = createApp(loadConfig(env(tmp("a.sqlite"))), { askClient: mock as never });
const base = `http://127.0.0.1:${await app.listen(0)}`;
const only = createApp(loadConfig(env(tmp("b.sqlite"), false)), { askClient: mock as never });
const onlyBase = `http://127.0.0.1:${await only.listen(0)}`;
test.after(async () => { await app.close(); await only.close(); await harbor.close(); await summit.close(); });

async function signUp(b: string, email: string) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  const st = b === onlyBase ? only.store : app.store;
  if (/owner/i.test(email) && !st.userByEmail(email)) st.createUser(email, email, "long-password");
  await fetch(`${b}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${b}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${b}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
const call = async (b: string, cookie: string, p: string, method = "GET", body?: unknown) => {
  const r = await fetch(b + p, { method, headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? json : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  try { return { status: r.status, json: JSON.parse(text) as any }; } catch { return { status: r.status, json: text as any }; }
};
const owner = await signUp(base, "owner@example.com");
const seller = await signUp(base, "seller@example.com");
const ownerOnly = await signUp(onlyBase, "owner@example.com");
const sellerId = app.store.userByEmail("seller@example.com")!.id;

const PROFILE = (): SellProfile => ({
  company: "Harbor", one_liner: "Calmer audits, one place for the evidence.",
  offerings: [
    { id: "harborview", name: "Harborview", what_it_is: "Review workspace", for_whom: "Quality heads", problems_solved: ["Evidence in three places"], value: ["Fewer repeat findings"], why_us: ["Built with auditors, not for them"], proof_points: ["Used in 40 audits"], discovery_questions: ["Where does the evidence live today?"] },
    { id: "pilot", name: "Pilot programme", what_it_is: "Six week pilot", for_whom: "Sponsors", problems_solved: [], value: [], why_us: ["Starts on your own data"], proof_points: [], discovery_questions: [] },
  ],
  alternatives: [
    { name: "Build it ourselves", how_we_differ: "We carry the upkeep so your engineers build something else.", when_they_win: "A team with spare capacity and a narrow need." },
    { name: "Big consultancy", how_we_differ: "A product, not a project.", when_they_win: "A one-off redesign." },
  ],
  objections: [
    { id: "validated", objection: "We already have a validated system", behind_it: "Fear of revalidation", probe: "What does the validated system not cover today?", answer: "We sit on top of it, so nothing is revalidated.", proof: ["Used alongside three validated systems"], offering_ids: ["harborview"] },
    { id: "security", objection: "Our security team will never approve this", behind_it: "Review workload", probe: "What would their review need to see?", answer: "We bring the security pack ready.", proof: [], offering_ids: ["pilot"] },
  ],
  hard_lines: ["Never name a customer without consent"],
});

// ---------- CRUD, versions, restore ----------

test("profile: empty to start, owner saves versions, restore copies an old one forward, history only grows", async () => {
  const first = await call(base, seller, "/api/sell-profile/harbor");
  assert.equal(first.status, 200);
  assert.equal(first.json.version, 0);
  assert.equal(first.json.can_edit, false);
  assert.deepEqual(first.json.profile.offerings, []);
  assert.deepEqual(first.json.profile.objections, []);

  assert.equal((await call(base, seller, "/api/sell-profile/harbor", "PUT", { profile: PROFILE() })).status, 403, "a seller cannot save");
  assert.equal((await call(base, "", "/api/sell-profile/harbor")).status, 401);

  const v1 = await call(base, owner, "/api/sell-profile/harbor", "PUT", { profile: PROFILE(), note: "First draft", mandate_version: 0 });
  assert.equal(v1.status, 200);
  assert.equal(v1.json.version, 1);
  assert.equal(v1.json.can_edit, true);
  const changed = PROFILE();
  changed.one_liner = "Changed line";
  changed.offerings.pop();
  changed.objections.pop();
  const v2 = await call(base, owner, "/api/sell-profile/harbor", "PUT", { profile: changed });
  assert.equal(v2.json.version, 2);

  const read = await call(base, seller, "/api/sell-profile/harbor");
  assert.equal(read.json.version, 2);
  assert.equal(read.json.profile.one_liner, "Changed line");
  assert.equal(read.json.profile.objections.length, 1);

  const list = await call(base, seller, "/api/sell-profile/harbor/versions");
  assert.deepEqual(list.json.versions.map((v: any) => v.version), [2, 1]);
  assert.equal(list.json.versions[1].note, "First draft");
  assert.equal((await call(base, seller, "/api/sell-profile/harbor/versions/1")).json.profile.one_liner, PROFILE().one_liner);

  assert.equal((await call(base, seller, "/api/sell-profile/harbor/restore/1", "POST", {})).status, 403);
  const back = await call(base, owner, "/api/sell-profile/harbor/restore/1", "POST", {});
  assert.equal(back.status, 200);
  assert.equal(back.json.version, 3, "a restore is a new version");
  assert.equal(back.json.profile.one_liner, PROFILE().one_liner);
  assert.equal(back.json.profile.offerings.length, 2);
  assert.match(back.json.note, /Restored from version 1/);
  assert.deepEqual((await call(base, seller, "/api/sell-profile/harbor/versions")).json.versions.map((v: any) => v.version), [3, 2, 1]);
  assert.equal((await call(base, owner, "/api/sell-profile/harbor/restore/9", "POST", {})).status, 404);
  assert.equal((await call(base, owner, "/api/sell-profile/harbor/restore/x", "POST", {})).status, 400);
});

// ---------- validation ----------

test("validation: counts, lengths, types, ids and the objection playbook are checked at the boundary", async () => {
  const put = (p: unknown) => call(base, owner, "/api/sell-profile/harbor", "PUT", { profile: p });
  const offering = (i: number) => ({ name: `Offering ${i}` });
  assert.equal((await put({ offerings: Array.from({ length: 20 }, (_, i) => offering(i)) })).status, 200, "20 offerings are allowed");
  assert.equal((await put({ offerings: Array.from({ length: 21 }, (_, i) => offering(i)) })).status, 400, "21 are not");
  assert.equal((await put({ alternatives: Array.from({ length: 15 }, (_, i) => ({ name: `A${i}` })) })).status, 200);
  assert.equal((await put({ alternatives: Array.from({ length: 16 }, (_, i) => ({ name: `A${i}` })) })).status, 400);
  assert.equal((await put({ objections: Array.from({ length: 30 }, (_, i) => ({ objection: `O${i}` })) })).status, 200, "30 objections are allowed");
  const many = await put({ objections: Array.from({ length: 31 }, (_, i) => ({ objection: `O${i}` })) });
  assert.equal(many.status, 400);
  assert.match(many.json.error, /at most 30/);
  assert.equal((await put({ company: "x".repeat(201) })).status, 400);
  assert.equal((await put({ offerings: [{ name: "A", problems_solved: Array.from({ length: 21 }, () => "x") }] })).status, 400);
  assert.equal((await put({ offerings: [{ name: "A", value: "not a list" }] })).status, 400);
  assert.equal((await put({ offerings: [{ name: 5 }] })).status, 400);
  assert.equal((await put({ offerings: "no" })).status, 400);
  assert.equal((await put({ offerings: [{ id: "x", name: "A" }, { id: "x", name: "B" }] })).status, 400, "an offering id is used once");
  assert.equal((await put({ offerings: [{ id: "bad id!", name: "A" }] })).status, 400);
  assert.equal((await put({ objections: [{ objection: "Too dear", offering_ids: ["ghost"] }] })).status, 400, "an objection points at a real offering");
  assert.equal((await put({ objections: [{ id: "a", objection: "x" }, { id: "a", objection: "y" }] })).status, 400);
  assert.equal((await put({ objections: [{ objection: "x".repeat(401) }] })).status, 400);
  assert.equal((await put({ objections: [{ objection: "ok", answer: "x".repeat(1201) }] })).status, 400);
  const ok = validateProfile({ offerings: [{ name: "Harborview Review" }, { name: "Harborview Review" }], objections: [{ objection: "Too expensive", offering_ids: [] }], hard_lines: ["  never  ", ""] });
  assert.deepEqual(ok.offerings.map((o) => o.id), ["harborview-review", "harborview-review-2"], "missing ids are made from the name and kept unique");
  assert.equal(ok.objections[0].id, "too-expensive");
  assert.deepEqual(ok.hard_lines, ["never"], "blank lines drop and spaces trim");
  assert.deepEqual(ok.objections[0].proof, []);
  await call(base, owner, "/api/sell-profile/harbor", "PUT", { profile: PROFILE(), mandate_version: 0 });
});

// ---------- the wall ----------

test("workspace wall: one workspace's profile never shows in the other, and a workspace that is not switched on is a 404", async () => {
  await call(base, owner, "/api/sell-profile/harbor", "PUT", { profile: { ...PROFILE(), company: "Harbor only" } });
  const g = await call(base, owner, "/api/sell-profile/summit", "PUT", { profile: { ...PROFILE(), company: "Summit only" }, mandate_version: 0 });
  assert.equal(g.json.version, 1, "its own history");
  assert.equal((await call(base, seller, "/api/sell-profile/summit")).json.profile.company, "Summit only");
  assert.equal((await call(base, seller, "/api/sell-profile/harbor")).json.profile.company, "Harbor only");
  assert.deepEqual((await call(base, seller, "/api/sell-profile/summit/versions")).json.versions.map((v: any) => v.version), [1]);
  assert.equal((await call(base, owner, "/api/sell-profile/summit/restore/4", "POST", {})).status, 404, "harbor versions cannot be restored into summit");
  assert.equal((await call(base, seller, "/api/sell-profile/nowhere")).status, 400);
  const off = await call(onlyBase, ownerOnly, "/api/sell-profile/summit");
  assert.equal(off.status, 404, "summit is not switched on there");
  assert.equal((await call(onlyBase, ownerOnly, "/api/sell-profile/summit", "PUT", { profile: PROFILE() })).status, 404);
  assert.equal((await call(onlyBase, ownerOnly, "/api/sell-profile/harbor")).status, 200);
});

// ---------- the case link ----------

const co = randomUUID();
const D1 = randomUUID();
harbor.data.companies.push({ id: co, name: "Bayer", domainName: { primaryLinkUrl: "bayer.com" } });
harbor.data.opportunities.push({ id: D1, name: "Bayer pilot", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });

test("case link: a case picks the offerings in play; empty means all; an unknown offering is refused", async () => {
  const view0 = await call(base, seller, `/api/deal-cases/harbor/${D1}`);
  assert.deepEqual(view0.json.offerings.map((o: any) => o.id), ["harborview", "pilot"]);
  assert.deepEqual(view0.json.offering_ids, []);
  assert.equal((await call(base, seller, `/api/deal-cases/harbor/${D1}/offerings`, "PUT", { offering_ids: ["ghost"] })).status, 400);
  assert.equal((await call(base, seller, `/api/deal-cases/harbor/${D1}/offerings`, "PUT", { offering_ids: "harborview" })).status, 400);
  const set = await call(base, seller, `/api/deal-cases/harbor/${D1}/offerings`, "PUT", { offering_ids: ["pilot"] });
  assert.deepEqual(set.json.offering_ids, ["pilot"]);
  assert.deepEqual((await call(base, seller, `/api/deal-cases/harbor/${D1}`)).json.offering_ids, ["pilot"]);
  const dc = app.store.dealCases.byDeal("harbor", D1)!;
  const ctx = app.store.sell.contextFor("harbor", dc.id)!;
  const text = profileText(ctx.profile, ctx.offeringIds);
  assert.match(text, /Offering: Pilot programme/);
  assert.doesNotMatch(text, /Offering: Harborview/, "an offering not in play stays out");
  assert.doesNotMatch(text, /validated system/, "so does a playbook entry that belongs to it");
  assert.match(text, /Our security team will never approve this/);
  assert.match(text, /Big consultancy/, "alternatives and hard lines always come along");
  await call(base, seller, `/api/deal-cases/harbor/${D1}/offerings`, "PUT", { offering_ids: [] });
  assert.match(profileText(ctx.profile, app.store.sell.offeringIds(dc.id)), /Offering: Harborview[\s\S]*Offering: Pilot programme/, "empty means all");
});

// ---------- the coach reads it, the prospect does not ----------

const empty = { business_issue: "", problems: [], visionmatch: "", value: "", power: "", plan: "" };
const caseModel = normalizeModel({
  summary: "Bayer wants calmer audits.", goal: "Agree a pilot.", slot_min: 40, our_attendees: [], their_attendees: [],
  stakeholders: [{ id: "s1", name: "Jan Berg", role: "Head of Quality", powers: ["influencer"], cares_about: [], visionmatch: "One place for evidence", value_business: [], value_personal: [], objections: [], how_they_talk: "", relationships: [], vp: { ...empty } }],
  checklist: [], hard_lines: [], verify_flags: [], assets: [],
}, { trust: true });

test("coach: the cached static block and the planner carry the profile; with no profile nothing changes", async () => {
  const profile = PROFILE();
  const base0 = { model: caseModel, script: null, language: "en", meetingType: "Bayer pilot" };
  const withSell = buildCoachSystem({ ...base0, sell: { profile, offeringIds: ["harborview"] } });
  assert.match(withSell, /WHAT WE SELL/);
  assert.match(withSell, /Why us \(what only we bring\): Built with auditors, not for them/);
  assert.match(withSell, /Proof points: Used in 40 audits/);
  assert.match(withSell, /ALTERNATIVES[\s\S]*Build it ourselves/);
  assert.match(withSell, /Never name a customer without consent/);
  assert.doesNotMatch(withSell, /Starts on your own data/, "only the offerings in play");
  assert.match(buildPlanSystem({ ...base0, sell: { profile, offeringIds: [] } }), /Starts on your own data/);
  assert.match(withSell, /Never state a price/);
  assert.match(withSell, /matches? an OBJECTION PLAYBOOK entry|matches an OBJECTION PLAYBOOK entry/);
  assert.equal(buildCoachSystem({ ...base0, sell: null }), buildCoachSystem(base0), "no profile: the prompt is the one it was");
  assert.equal(buildCoachSystem({ ...base0, sell: { profile: validateProfile({}), offeringIds: [] } }), buildCoachSystem(base0), "an empty profile adds nothing");

  const coach = createCoach({ store: app.store, config: loadConfig(env(tmp("c.sqlite"))), spend: () => ({ mode: "ok", message: "" }), meter: (_u, _w, _r, _m, tier, usage) => callCost(tier, usage), client: mock as never, view: () => { throw new Error("unused"); }, speakerOf: () => "client", scriptOf: () => null });
  calls.length = 0;
  const out = (await coach.suggest({ userId: sellerId, ws: "harbor", context: { ...base0, sell: { profile, offeringIds: ["harborview"] } }, view: null, segmentId: "", turns: [], key: "k1" })) as any;
  assert.equal(out.off, false);
  assert.match(calls[0].system[0].text, /WHAT WE SELL/);
  assert.equal(calls[0].system[0].cache_control.type, "ephemeral", "the profile sits in the cached block");
  assert.doesNotMatch(calls[0].messages[0].content, /Built with auditors/, "never in the per-call message");
});

test("the synthetic prospect never gets the profile", () => {
  const persona = buildPersona({ model: caseModel, stakeholderIds: ["s1"], difficulty: "realistic" as never, language: "en" });
  for (const marker of ["WHAT WE SELL", "Built with auditors", "Used in 40 audits", "OBJECTION PLAYBOOK", "Build it ourselves", "Never name a customer"]) assert.ok(!persona.includes(marker), marker);
  const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "rehearse.ts"), "utf8");
  const personaCall = src.slice(src.indexOf("const system = buildPersona({"), src.indexOf("const system = buildPersona({") + 400);
  assert.doesNotMatch(personaCall, /sell/i, "the persona call takes no profile");
});

// ---------- the objection playbook ----------

const clock: Clock = { mode: "turns", slotMin: 40 };
test("playbook: an open objection matches an entry by kind or by keywords, and the handle directive follows it", () => {
  const p = PROFILE();
  assert.equal(matchPlaybook(p, { kind: "incumbent", label: "We already have a system for this" })?.id, "validated", "the incumbent kind matches 'we already have'");
  assert.equal(matchPlaybook(p, { kind: "x", label: "Security approval", text: "our security team is the blocker" })?.id, "security", "keywords match");
  assert.equal(matchPlaybook(p, { kind: "price", label: "It is too expensive" }), null);
  assert.equal(matchPlaybook(p, { kind: "incumbent", label: "x" }, ["pilot"]), null, "an entry for an offering not in play does not match");
  assert.equal(matchPlaybook(p, { kind: "incumbent", label: "x" }, ["harborview"])?.id, "validated");
  assert.equal(matchPlaybook({ ...p, objections: [] }, { kind: "incumbent", label: "x" }), null);

  const turns = [{ who: "seller" as const, text: "What causes the repeat findings?" }, { who: "them" as const, text: "We already have a validated system for that." }];
  const hints = hintLines(p, ["harborview"]);
  const a = analyse(newMemory(0), { turns, now: 0, clock, hints });
  assert.match(a.text, /OBJECTION OPEN: "We already have a system for this"/);
  assert.match(a.text, /OBJECTION PLAYBOOK has an entry for this \("We already have a validated system"\)/);
  assert.match(a.text, /What does the validated system not cover today\?/);
  assert.match(a.text, /We sit on top of it, so nothing is revalidated\./);
  assert.match(a.text, /Used alongside three validated systems/);
  assert.doesNotMatch(analyse(newMemory(0), { turns, now: 0, clock }).text, /OBJECTION PLAYBOOK/, "no profile: no playbook line");
  const build = [{ who: "them" as const, text: "We would probably build it ourselves." }];
  assert.match(analyse(newMemory(0), { turns: build, now: 0, clock, hints }).text, /ALTERNATIVES entry "Build it ourselves"/);
});

// ---------- the page helpers ----------

test("page model: one item per line, reorder, ids for new cards, and stale offering ids dropped", () => {
  assert.deepEqual(linesOf(" a \n\n b\r\nc "), ["a", "b", "c"]);
  assert.equal(textOf(["a", "b"]), "a\nb");
  assert.deepEqual(move([1, 2, 3], 0, 1), [2, 1, 3]);
  assert.deepEqual(move([1, 2, 3], 0, -1), [1, 2, 3]);
  const state = { ...PROFILE(), objections: [{ ...blankObjection(), objection: "Too dear", offering_ids: ["harborview", "gone"] }] };
  const out = toPayload({ ...state, offerings: [...state.offerings, { ...state.offerings[0], id: "", name: "Harborview" }] });
  assert.deepEqual(out.offerings.map((o: any) => o.id), ["harborview", "pilot", "harborview-2"]);
  assert.deepEqual(out.objections[0].offering_ids, ["harborview"]);
  const html = readFileSync(path.join(web, "sell.html"), "utf8");
  assert.match(html, /name="viewport"/);
  assert.doesNotMatch(html, /client\.js/, "never a client page");
});

test("the page is served and reachable from the nav", async () => {
  const r = await fetch(`${base}/sell`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /sell\.js/);
  assert.match(readFileSync(path.join(web, "nav.js"), "utf8"), /What we sell/);
});

// ---------- the business case builder ----------

test("business case: level 5 draws on the profile as our hypothesis, never as a confirmation", async () => {
  const dc = app.store.dealCases.byDeal("harbor", D1)!;
  app.store.sell.setOfferingIds(dc.id, ["harborview"]);
  const deps = { store: app.store, ai: {} as never, clientFor: () => null, caller: async () => ({ raw: {}, by: "x" }) };
  const { input, evidence } = await gatherEvidence(deps, sellerId, dc);
  assert.ok(input.sell, "the profile travels with the build input");
  assert.match(input.sell!.text, /Built with auditors, not for them/);
  assert.doesNotMatch(input.sell!.text, /Starts on your own data/, "only the offerings in play");
  const prompt = buildPrompt(input);
  assert.match(prompt, new RegExp(`<what_we_sell prep_case_id="${input.sell!.id}">`));
  assert.match(prompt, /Why us \(what only we bring\)/);
  const raw = {
    rows: [{ mcp_name: "Audit readiness", challenge: { text: "Evidence in three places", status: "hypothesis", sources: [{ prep_case_id: input.sell!.id, quote: "Evidence in three places" }] }, client_initiative: { name: "One review workspace", status: "hypothesis", sources: [{ prep_case_id: input.sell!.id, quote: "Review workspace" }] },
      fix_picture: {
        our_match: { text: "Harborview gives one place for the evidence", status: "confirmed", sources: [{ prep_case_id: input.sell!.id, quote: "Review workspace" }] },
        why_us: { text: "Built with auditors", status: "hypothesis", sources: [{ prep_case_id: input.sell!.id, quote: "Built with auditors, not for them" }] },
      } }],
  };
  const bc = normalizeBusinessCase(raw, { evidence });
  const row = bc.rows[0];
  assert.equal(row.fix_picture.why_us.status, "hypothesis");
  assert.equal(row.fix_picture.why_us.sources[0].prep_case_id, input.sell!.id);
  assert.equal(row.fix_picture.our_match.status, "hypothesis", "a profile can never confirm: only a client quote in a meeting does");
  assert.equal(evidence.get(input.sell!.id)!.kind, "prep");
  const fake = normalizeBusinessCase({ rows: [{ mcp_name: "A", challenge: { text: "c", status: "hypothesis", sources: [{ prep_case_id: input.sell!.id, quote: "Evidence in three places" }] }, fix_picture: { why_us: { text: "Made up", status: "confirmed", sources: [{ prep_case_id: input.sell!.id, quote: "This sentence is not in the profile" }] } } }] }, { evidence });
  assert.notEqual(fake.rows[0].fix_picture.why_us.status, "confirmed", "a quote that is not in the profile supports nothing");
  assert.ok(fake.rows[0].fix_picture.why_us.sources.every((x) => !x.quote));
  app.store.sell.setOfferingIds(dc.id, []);
  const none = await gatherEvidence(deps, sellerId, app.store.dealCases.byDeal("harbor", D1)!);
  assert.ok(none.input.sell, "empty means all offerings");
  const noProfile = await gatherEvidence(deps, sellerId, app.store.dealCases.ensure(sellerId, { workspace: "harbor", opportunity_id: randomUUID(), company_id: null, title: "x" })!.row);
  assert.ok(noProfile.input.sell, "the workspace profile applies to every deal in it");
  const bare = createApp(loadConfig(env(tmp("d.sqlite"))), { askClient: mock as never });
  try {
    // The same seller exists in the second database too, as a legacy seat (the older world this suite is written for).
    bare.store.database.prepare("INSERT INTO users (id, email, name, password_hash, created_at, seat) VALUES (?, 'bare-seller@example.com', 'Bare', '', ?, 'legacy')").run(sellerId, new Date().toISOString());
    const dc2 = bare.store.dealCases.ensure(sellerId, { workspace: "harbor", opportunity_id: randomUUID(), company_id: null, title: "x" })?.row;
    assert.equal(dc2 && bare.store.sell.contextFor("harbor", dc2.id), null, "with no profile saved, there is nothing to draw on");
    assert.doesNotMatch(buildPrompt({ ...input, sell: undefined }), /what_we_sell/);
  } finally {
    await bare.close();
  }
});
