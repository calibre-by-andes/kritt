// The seller mandate: validation (a lane can only narrow the floor), the check (no go, needs the owner, prepare only, never go for a tender
// submission), the Oslo working-day calendar, the escalation post-it, the hard-line move from "What we sell", and who may edit what.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildCoachSystem } from "../src/coach.ts";
import { normalizeModel } from "../src/case-model.ts";
import { addWorkingDays, emptyFloor, emptyLane, evaluate, mandateText, osloDay, validateFloor, validateLane, weekday, type Facts, type Floor, type Lane } from "../src/mandate.ts";
import { profileText } from "../src/sell-profile.ts";
import { openStore } from "../src/store.ts";
import { setup } from "./bot-fixture.ts";

const floor = (over: Partial<Floor> = {}): Floor => validateFloor({ ...emptyFloor(), ...over });
const lane = (over: Partial<Lane> = {}, floors: Floor[] = []): Lane => validateLane({ ...emptyLane(), allowed_actions: ["create_deal", "add_postit", "upload_prep", "move_stage", "report_activity"], ...over }, floors);
const ask = (f: Floor, l: Lane, action: any, facts: Facts = {}, ctx: { today: string; dealsToday?: number } = { today: "2026-11-18", dealsToday: 0 }) => evaluate(f, l, { action, facts }, ctx);

// ---------- pure ----------

test("the floor always sends a tender submission to the owner, and refuses unknown fields and bad values", () => {
  assert.deepEqual(validateFloor({ needs_owner: ["price"] }).needs_owner, ["price", "tender_submission", "won_lost"], "a tender and closing a deal cannot be removed");
  assert.deepEqual(validateFloor({}).needs_owner, ["tender_submission", "won_lost"]);
  assert.deepEqual(emptyFloor().needs_owner, ["price", "commitment", "lift_decline", "norway", "won_lost", "tender_submission","research_spend"], "the default floor asks about all seven");
  assert.throws(() => validateFloor({ hard_lines: ["x"] }), /no field hard_lines/);
  assert.throws(() => validateFloor({ no: [{ kind: "colour", value: "red" }] }), /kind must be one of/);
  assert.throws(() => validateFloor({ no: [{ kind: "country", value: "" }] }), /needs a value/);
  assert.throws(() => validateFloor({ intent: ["1", "2", "3", "4", "5", "6"] }), /at most 5/);
  assert.throws(() => validateFloor({ do_not_contact: [{ name: "Acme", until: "tomorrow" }] }), /real day/);
  const ok = validateFloor({ intent: [{ line: " Win AI governance work ", example: "A bank first" }], walk_away: ["Free pilots", { text: "Exclusivity", reason: "Cannot honour it" }], do_not_contact: [{ name: "Acme", until: "2027-01-31", reason: "Asked us to wait" }] });
  assert.deepEqual([ok.intent[0].line, ok.walk_away.map((w) => w.text), ok.do_not_contact[0].until], ["Win AI governance work", ["Free pilots", "Exclusivity"], "2027-01-31"]);
});

test("a lane can only narrow the floor: no overrides, no yes to what the floor rules out", () => {
  const f = floor({ no: [{ kind: "country", value: "Norway", reason: "The owner handles Norway" }, { kind: "sector", value: "Gambling", reason: "" }] });
  assert.throws(() => validateLane({ override_floor: true }, [f]), /can only narrow the floor/);
  assert.throws(() => validateLane({ needs_owner_exempt: ["price"] }, [f]), /can only narrow the floor/);
  assert.throws(() => validateLane({ yes: [{ kind: "country", values: ["Sweden", "norway"] }] }, [f]), /rules out country "Norway"/);
  assert.throws(() => validateLane({ yes: [{ kind: "sector", values: ["Online gambling"] }] }, [f]), /rules out sector/);
  assert.throws(() => validateLane({ max_stage: "WON" }, [f]), /max_stage must be one of/);
  assert.throws(() => validateLane({ routines: [{ kind: "first_touch", target: 5, days: [1], cap: 3 }] }), /cap cannot be lower/);
  assert.throws(() => validateLane({ routines: [{ kind: "first_touch", target: 5, days: [8] }] }), /1 to 7/);
  assert.doesNotThrow(() => validateLane({ yes: [{ kind: "country", values: ["Sweden"] }], routines: [{ kind: "first_touch", target: 20, days: [1, 2, 3, 4], cap: 25 }] }, [f]));
  // Even a lane saved before the floor changed cannot win at check time: the floor is read first.
  const stale = lane({ yes: [{ kind: "country", values: ["Norway"] }] });
  assert.equal(ask(f, stale, "create_deal", { country: "Norway" }).decision, "no_go");
});

test("check: floor no rules, lane no rules, named stops and declared walk-away lines are no go, with the reasons", () => {
  const f = floor({ no: [{ kind: "country", value: "Russia", reason: "Sanctions" }], walk_away: [{ text: "Free pilots", reason: "Sets the price at zero" }], do_not_contact: [{ name: "Acme", until: "2026-12-31", reason: "Asked us to wait" }, { name: "OldCo", until: "2026-01-01", reason: "" }] });
  const l = lane({ no: [{ kind: "buyer_type", value: "Student", reason: "Not a buyer" }] });
  const r = ask(f, l, "create_deal", { country: "russia" });
  assert.equal(r.decision, "no_go");
  assert.deepEqual(r.reasons.map((x) => [x.source, x.rule, x.reason]), [["floor", "no", "Sanctions"]]);
  assert.equal(ask(f, l, "create_deal", { buyer_type: "student" }).reasons[0].source, "lane");
  assert.equal(ask(f, l, "contact", { organisation: "ACME Norge AS" }).decision, "no_go", "a stop matches the organisation by name");
  assert.equal(ask(f, l, "contact", { organisation: "OldCo" }).decision, "go", "a stop that has ended no longer applies");
  assert.equal(ask(f, l, "contact", { organisation: "Acme" }, { today: "2027-01-01" }).decision, "go");
  const wa = ask(f, l, "create_deal", { walk_away: ["free pilots"] });
  assert.equal(wa.decision, "no_go");
  assert.match(wa.reasons[0].text, /walk-away line applies: Free pilots/);
  assert.ok(ask(f, l, "create_deal", {}).questions.some((q) => /walk-away line: Free pilots/.test(q)), "the judgement question code cannot answer is handed back");
});

test("check: lane yes rules, allowed actions, highest stage, caps and tender limits", () => {
  const f = floor();
  const l = lane({ allowed_actions: ["create_deal", "add_postit", "move_stage"], max_stage: "MEETING", yes: [{ kind: "sector", values: ["Banking", "Insurance"] }], caps: { deals_per_day: 3 }, tender: { criteria: ["Public body", "Over 500k NOK"], max_value: 2_000_000 } });
  assert.equal(ask(f, l, "create_deal", { sector: "Retail" }).decision, "no_go");
  const missing = ask(f, l, "create_deal", {});
  assert.equal(missing.decision, "prepare_only", "a yes rule with no fact is not a go");
  assert.ok(missing.reasons.some((r) => r.rule === "missing_fact" && /sector/.test(r.text)), "the missing fact is listed");
  assert.ok(missing.questions.some((q) => /sector one of: Banking, Insurance/.test(q)), "and becomes a question");
  assert.equal(ask(f, l, "create_deal", { sector: "banking" }).decision, "go");
  assert.equal(ask(f, l, "move_stage", { stage_to: "MEETING", sector: "Banking" }).decision, "go");
  assert.equal(ask(f, l, "move_stage", { sector: "Banking" }).decision, "no_go", "with a highest stage set, a missing stage is beyond it");
  assert.equal(ask(f, l, "move_stage", { stage_to: "NOWHERE", sector: "Banking" }).decision, "no_go", "and so is an unknown one");
  const high = ask(f, l, "move_stage", { stage_to: "PROPOSAL" });
  assert.equal(high.decision, "no_go");
  assert.equal(high.reasons[0].rule, "max_stage");
  assert.equal(ask(f, l, "create_deal", { sector: "Banking" }, { today: "2026-11-18", dealsToday: 3 }).reasons[0].rule, "cap");
  assert.equal(ask(f, l, "upload_prep", {}).decision, "no_go", "an action the lane does not list, with nothing to prepare with, is no go");
  const prep = ask(f, lane({ allowed_actions: ["add_postit"] }), "create_deal", {});
  assert.equal(prep.decision, "prepare_only");
  assert.equal(prep.may_prepare, true);
  assert.equal(ask(f, lane({ allowed_actions: ["add_postit"] }), "move_stage", { stage_to: "MEETING" }).decision, "prepare_only");
  const big = ask(f, l, "submit_tender", { is_tender: true, value: 3_000_000 });
  assert.equal(big.decision, "no_go", "a tender above the lane limit is no go before it is anything else");
  assert.ok(ask(f, l, "contact", { is_tender: true }).questions.includes("Does the tender meet: Public body"));
});

test("check: prices, commitments, lifting a decline, Norway and won or lost need the owner; a tender submission is never go", () => {
  const f = floor({ needs_owner: ["price", "commitment", "lift_decline", "norway", "won_lost"] });
  const l = lane();
  const kinds = (facts: Facts, action: any = "contact") => ask(f, l, action, facts).needs;
  assert.deepEqual(kinds({ price: true }), ["price"]);
  assert.deepEqual(kinds({ commitment: true, lifts_decline: true }), ["commitment", "lift_decline"]);
  assert.deepEqual(kinds({ country: "Norge" }), ["norway"]);
  assert.deepEqual(kinds({ stage_to: "WON" }, "move_stage"), ["won_lost"]);
  assert.deepEqual(kinds({ stage_to: "LOST" }, "move_stage"), ["won_lost"], "closing never trips the highest-stage rule, it goes to the owner");
  assert.equal(ask(f, l, "contact", { price: true }).decision, "needs_owner");
  assert.equal(ask(f, l, "contact", {}).decision, "go");
  // A floor that does not list a kind does not escalate it.
  assert.equal(ask(floor({ needs_owner: [] }), l, "contact", { price: true }).decision, "go");
  assert.equal(ask(floor(), l, "contact", { price: true }).decision, "needs_owner", "the default floor asks about prices");
  // The lane can add kinds to the floor.
  assert.equal(ask(floor({ needs_owner: [] }), lane({ needs_owner: ["price"] }), "contact", { price: true }).decision, "needs_owner");
  // A tender submission: never go, whatever the floor and the lane say, even with nothing else wrong.
  for (const [ff, ll] of [[floor(), lane()], [f, lane({ allowed_actions: [] })], [floor({ needs_owner: [] }), lane({ needs_owner: [] })]] as const) {
    const r = ask(ff, ll, "submit_tender", { is_tender: true });
    assert.notEqual(r.decision, "go");
    assert.ok(r.needs.includes("tender_submission") || r.decision === "no_go");
  }
  assert.equal(ask(floor(), lane(), "submit_tender", {}).decision, "needs_owner");
  assert.equal(ask(floor({ needs_owner: [] }), lane(), "move_stage", { stage_to: "WON" }).decision, "needs_owner", "closing is forced on like a tender");
  // No go still beats needs the owner: a ruled-out country is not escalated.
  assert.equal(ask(floor({ no: [{ kind: "country", value: "Russia", reason: "" }] }), l, "submit_tender", { country: "Russia" }).decision, "no_go");
});

test("check facts keep only known short fields, so no text body is ever stored", async () => {
  const { cleanFacts } = await import("../src/mandate.ts");
  const facts = cleanFacts({ country: "Sweden", sector: "x".repeat(300), body: "Dear Anna, here is the whole email", transcript: "secret", price: true, commitment: "yes", value: -5, walk_away: ["Free pilots", 3] });
  assert.deepEqual(Object.keys(facts).sort(), ["country", "price", "sector", "walk_away"]);
  assert.equal(facts.sector!.length, 80);
  assert.deepEqual(facts.walk_away, ["Free pilots"]);
});

test("the Oslo calendar: working days skip weekends and a day ends at midnight in Oslo", () => {
  assert.equal(weekday("2026-11-20"), 5, "a Friday");
  assert.equal(addWorkingDays("2026-11-18", 2), "2026-11-20", "Wednesday plus two is Friday");
  assert.equal(addWorkingDays("2026-11-19", 2), "2026-11-23", "Thursday plus two is Monday");
  assert.equal(addWorkingDays("2026-11-20", 2), "2026-11-24", "Friday plus two is Tuesday");
  assert.equal(addWorkingDays("2026-11-21", 2), "2026-11-24", "Saturday plus two is Tuesday");
  assert.equal(addWorkingDays("2026-11-22", 1), "2026-11-23");
  assert.equal(osloDay(Date.parse("2026-11-17T23:30:00Z")), "2026-11-18", "winter: Oslo is one hour ahead of UTC");
  assert.equal(osloDay(Date.parse("2026-06-30T22:30:00Z")), "2026-07-01", "summer: two hours ahead");
  assert.equal(osloDay(Date.parse("2026-11-18T22:59:00Z")), "2026-11-18");
});

test("the prompt block names the bot, its lane, the floor and the versions to cite", () => {
  const text = mandateText({ bot: "Grok Tenders", laneVersion: 3, lane: lane({ workspaces: ["harbor", "summit"], purpose: "Finds public tenders in AI governance", yes: [{ kind: "buyer_type", values: ["Public body"] }] }), floors: [{ workspace: "harbor", version: 7, floor: floor({ intent: [{ line: "AI governance work", example: "" }], walk_away: [{ text: "Free pilots", reason: "" }] }) }] });
  assert.match(text, /You are Grok Tenders\. Lane version 3\. Floor versions: harbor v7\./);
  assert.match(text, /Purpose: Finds public tenders in AI governance/);
  assert.match(text, /FLOOR harbor[\s\S]*AI governance work[\s\S]*Free pilots/);
  assert.match(text, /Never submit a tender/);
});

// ---------- over HTTP ----------

const t = await setup();
const { call, store } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const seller = await t.signUp("seller@example.com");
const grok = await t.makeBot(owner, "Grok Tenders");
const sellerBot = await t.makeBot(seller, "Seller bot");

test("only the owner signed in as a person edits the floor; sellers read it; bots and tokens never write it", async () => {
  const body = { floor: { no: [{ kind: "country", value: "Russia", reason: "Sanctions" }], walk_away: [{ text: "Free pilots", reason: "Price" }] }, note: "First floor" };
  assert.equal((await call(grok.token, "/api/mandate/harbor", "PUT", body)).status, 403, "a bot token");
  assert.equal((await call(seller, "/api/mandate/harbor", "PUT", body)).status, 403, "a seller who is not the owner");
  assert.equal((await call("", "/api/mandate/harbor", "PUT", body)).status, 401);
  const mint = (await call(owner, "/api/tokens", "POST", { label: "mine" })).json.token;
  assert.equal((await call(mint, "/api/mandate/harbor", "PUT", body)).status, 403, "even the owner's own personal token is not a browser session");
  const saved = await call(owner, "/api/mandate/harbor", "PUT", body);
  assert.equal(saved.status, 200);
  assert.deepEqual([saved.json.version, saved.json.floor.needs_owner, saved.json.can_edit], [1, ["tender_submission", "won_lost"], true]);
  const read = await call(seller, "/api/mandate/harbor");
  assert.deepEqual([read.status, read.json.version, read.json.can_edit], [200, 1, false]);
  assert.equal((await call(grok.token, "/api/mandate/harbor")).json.can_edit, false);
  assert.equal((await call(owner, "/api/mandate/nowhere")).status, 400);
  const v2 = await call(owner, "/api/mandate/harbor", "PUT", { floor: { ...saved.json.floor, intent: [{ line: "AI governance", example: "" }] } });
  assert.equal(v2.json.version, 2);
  assert.deepEqual((await call(seller, "/api/mandate/harbor/versions")).json.versions.map((v: any) => v.version), [2, 1]);
  assert.equal((await call(grok.token, "/api/mandate/harbor/restore/1", "POST", {})).status, 403);
  const back = await call(owner, "/api/mandate/harbor/restore/1", "POST", {});
  assert.deepEqual([back.json.version, back.json.floor.intent], [3, []], "a restore is a new version");
});

test("a lane is edited only by its bot's person, narrows the floor, and is versioned", async () => {
  const lanePut = { lane: { workspaces: ["harbor", "summit"], purpose: "Finds public tenders in AI governance", why: "Serves the intent: AI governance work", allowed_actions: ["create_deal", "add_postit", "upload_prep"], yes: [{ kind: "sector", values: ["Public sector"] }], routines: [{ kind: "tender_scan", label: "Portal scan", target: 1, days: [1, 2, 3, 4, 5] }] } };
  assert.equal((await call(grok.token, `/api/bots/${grok.id}/lane`, "PUT", lanePut)).status, 403, "a bot cannot write its own lane");
  assert.equal((await call(seller, `/api/bots/${grok.id}/lane`, "PUT", lanePut)).status, 404, "nor can another person");
  assert.equal((await call(seller, `/api/bots/${grok.id}/lane`)).status, 404);
  assert.equal((await call(owner, `/api/bots/${grok.id}/lane`, "PUT", { lane: { purpose: "x", override: true } })).status, 400);
  assert.equal((await call(owner, `/api/bots/${grok.id}/lane`, "PUT", { lane: { yes: [{ kind: "country", values: ["Russia"] }] } })).status, 400, "the floor rules Russia out");
  const saved = await call(owner, `/api/bots/${grok.id}/lane`, "PUT", { ...lanePut, note: "Start" });
  assert.deepEqual([saved.status, saved.json.version, saved.json.lane.routines[0].id], [200, 1, "tender_scan-1"]);
  const v2 = await call(owner, `/api/bots/${grok.id}/lane`, "PUT", { lane: { ...saved.json.lane, why: "Changed" } });
  assert.equal(v2.json.version, 2);
  assert.deepEqual((await call(owner, `/api/bots/${grok.id}/lane/versions`)).json.versions.map((v: any) => v.version), [2, 1]);
  const back = await call(owner, `/api/bots/${grok.id}/lane/restore/1`, "POST", {});
  assert.deepEqual([back.json.version, back.json.lane.why], [3, "Serves the intent: AI governance work"]);
});

test("GET /api/me: a bot reads itself, its lane, the floor and their versions as one prompt block", async () => {
  const me = await call(grok.token, "/api/me");
  assert.equal(me.status, 200);
  assert.deepEqual([me.json.kind, me.json.bot.name, me.json.versions.lane, me.json.versions.floors.harbor], ["bot", "Grok Tenders", 3, 3]);
  assert.equal(me.json.lane.purpose, "Finds public tenders in AI governance");
  assert.equal(me.json.floors.harbor.no[0].value, "Russia");
  assert.match(me.json.prompt, /You are Grok Tenders\. Lane version 3\. Floor versions: harbor v3, summit v0\./);
  assert.ok(!JSON.stringify(me.json).includes("kritt_"), "no token in the block");
  const other = (await call(seller, "/api/me")).json;
  assert.deepEqual([other.kind, other.bots.map((b: any) => b.name)], ["person", ["Seller bot"]]);
  assert.equal((await call("", "/api/me")).status, 401);
  assert.equal((await call(sellerBot.token, "/api/me")).json.lane.purpose, "", "another bot has its own, empty lane");
});

test("check over HTTP: needs the owner makes one [Owner] post-it due in two Oslo working days; every check is logged with facts and reasons", async () => {
  const dealId = t.addDeal("harbor", "Agency tender");
  const call1 = () => call(grok.token, "/api/mandate/check", "POST", { workspace: "harbor", action: "submit_tender", deal_id: dealId, facts: { is_tender: true, sector: "Public sector", body: "Dear all, secret text" } });
  const before = addWorkingDays(osloDay(Date.now()), 2);
  const r = await call1();
  const after = addWorkingDays(osloDay(Date.now()), 2);
  assert.equal(r.status, 200);
  assert.equal(r.json.decision, "needs_owner");
  assert.deepEqual(r.json.needs_owner.kinds, ["tender_submission"]);
  assert.ok([before, after].includes(r.json.needs_owner.due), `due ${r.json.needs_owner.due}`);
  assert.deepEqual([r.json.floor_version, r.json.lane_version], [3, 3]);
  const live = (await call(owner, `/api/crm/harbor/deals/${dealId}/postits`)).json.live;
  assert.equal(live.length, 1);
  assert.deepEqual([live[0].text, live[0].due, live[0].bot_id], ["[Owner] Grok Tenders: Submitting a tender", r.json.needs_owner.due, grok.id]);
  assert.ok([1, 2, 3, 4, 5].includes(weekday(live[0].due)), "never a weekend");
  await call1();
  assert.equal((await call(owner, `/api/crm/harbor/deals/${dealId}/postits`)).json.live.length, 1, "the same escalation is not stuck twice");
  const ops = t.changes("record_type = 'postit' AND bot_id = ?", grok.id).map((c) => [c.op, c.source]);
  assert.deepEqual(ops, [["escalation_postit", "bot"]], "an escalation is the system speaking, not the bot's own add_postit");

  const all = (await call(owner, `/api/bots/${grok.id}/checks`)).json.checks;
  assert.deepEqual(all.filter((c: any) => c.decision === "refused").map((c: any) => c.reasons[0].rule), ["route", "route", "route"], "the earlier attempts to edit a floor and a lane with a bot token are in the log");
  const checks = all.filter((c: any) => c.decision !== "refused");
  assert.equal(checks.length, 2);
  assert.deepEqual([checks[0].decision, checks[0].action, checks[0].facts, checks[0].postit_id], ["needs_owner", "submit_tender", { is_tender: true, sector: "Public sector" }, live[0].id]);
  assert.ok(!JSON.stringify(checks).includes("secret text"), "no text a bot wrote is kept");
  assert.equal((await call(seller, `/api/bots/${grok.id}/checks`)).status, 404);

  const nogo = await call(grok.token, "/api/mandate/check", "POST", { workspace: "harbor", action: "create_deal", facts: { country: "Russia", sector: "Public sector" } });
  assert.deepEqual([nogo.json.decision, nogo.json.reasons[0].reason], ["no_go", "Sanctions"]);
  const go = await call(grok.token, "/api/mandate/check", "POST", { workspace: "harbor", action: "create_deal", facts: { country: "Sweden", sector: "Public sector" } });
  assert.equal(go.json.decision, "go");
  const wrongSector = await call(grok.token, "/api/mandate/check", "POST", { workspace: "harbor", action: "create_deal", facts: { sector: "Retail" } });
  assert.equal(wrongSector.json.decision, "no_go");
  const nodeal = await call(grok.token, "/api/mandate/check", "POST", { workspace: "harbor", action: "contact", facts: { price: true, sector: "Public sector" } });
  assert.equal(nodeal.json.decision, "go", "this floor does not escalate prices");
  const nod = await call(grok.token, "/api/mandate/check", "POST", { workspace: "harbor", action: "submit_tender", facts: {} });
  assert.equal(nod.json.decision, "needs_owner");
  assert.equal(nod.json.needs_owner.postit_id, null, "no deal id, no post-it");
  assert.ok(nod.json.reasons.some((x: any) => x.rule === "no_deal"));
  assert.equal((await call(grok.token, "/api/mandate/check", "POST", { workspace: "harbor", action: "teleport" })).status, 400);
  assert.equal((await call(grok.token, "/api/mandate/check", "POST", { workspace: "harbor", action: "create_deal", deal_id: "not-a-deal" })).status, 400);
  assert.equal((await call(owner, "/api/mandate/check", "POST", { workspace: "harbor", action: "create_deal" })).status, 400, "a check needs a bot token");
  assert.equal((await call("", "/api/mandate/check", "POST", {})).status, 401);
  assert.equal(store.mandate.checks(grok.id, 100).filter((c) => c.decision !== "refused").length, 7);
  assert.equal(store.mandate.checks(sellerBot.id).length, 0, "another bot's log is separate");
});

test("a deal cap counts today's deals the bot created, by Oslo day", async () => {
  await call(owner, `/api/bots/${grok.id}/lane`, "PUT", { lane: { ...(await call(owner, `/api/bots/${grok.id}/lane`)).json.lane, caps: { deals_per_day: 1 } } });
  const open = () => call(grok.token, "/api/mandate/check", "POST", { workspace: "harbor", action: "create_deal", facts: { sector: "Public sector" } });
  assert.equal((await open()).json.decision, "go");
  assert.equal((await call(grok.token, "/api/crm/harbor/deals", "POST", { name: "Capped deal", stage: "NEW", company_name: "Harbor Co" })).status, 201);
  const capped = await open();
  assert.equal(capped.json.decision, "no_go");
  assert.equal(capped.json.reasons[0].rule, "cap");
});

// ---------- the hard lines move to the walk-away list ----------

test("existing hard lines are copied to the mandate's walk-away list, and the profile, coach and rehearsal still read them", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "kritt-hl-")), "hl.sqlite");
  const s1 = openStore(file);
  s1.prepare("INSERT INTO sell_profile (workspace, version, json, note, created_at, created_by) VALUES ('harbor', 1, ?, '', '2026-11-01T00:00:00Z', 'u1')").run(JSON.stringify({ company: "Harbor", one_liner: "", offerings: [], alternatives: [], objections: [], hard_lines: ["Never name a customer without consent", "Never quote a price"] }));
  assert.equal(s1.mandate.floor("harbor").version, 0, "nothing is moved before the first start on the new code");
  s1.close();
  const s2 = openStore(file);
  const moved = s2.mandate.floor("harbor");
  assert.deepEqual([moved.version, moved.value.walk_away.map((w) => w.text), moved.created_by], [1, ["Never name a customer without consent", "Never quote a price"], "migration"]);
  s2.close();
  const s3 = openStore(file);
  assert.equal(s3.mandate.floor("harbor").version, 1, "a second start copies nothing again");
  const ctx = s3.sell.contextFor("harbor")!;
  assert.deepEqual(ctx.profile.hard_lines, ["Never name a customer without consent", "Never quote a price"]);
  assert.match(profileText(ctx.profile), /Hard lines of the profile \(never cross\): Never name a customer without consent; Never quote a price/);
  const empty = { business_issue: "", problems: [], visionmatch: "", value: "", power: "", plan: "" };
  const model = normalizeModel({ summary: "S", goal: "G", slot_min: 40, our_attendees: [], their_attendees: [], stakeholders: [{ id: "s1", name: "Jan", role: "", powers: [], cares_about: [], visionmatch: "", value_business: [], value_personal: [], objections: [], how_they_talk: "", relationships: [], vp: empty }], checklist: [], hard_lines: [], verify_flags: [], assets: [] }, { trust: true });
  assert.match(buildCoachSystem({ model, script: null, language: "en", meetingType: "x", sell: ctx }), /Never quote a price/, "the coach prompt carries the walk-away lines");
  s3.close();
});

test("the sell-profile API reads hard lines from the mandate; a change needs an owner session and the mandate version", async () => {
  const ws = "summit";
  assert.deepEqual((await call(owner, `/api/sell-profile/${ws}`)).json.profile.hard_lines, []);
  const floorNow = (await call(owner, `/api/mandate/${ws}`)).json;
  await call(owner, `/api/mandate/${ws}`, "PUT", { floor: { ...floorNow.floor, walk_away: [{ text: "No exclusivity", reason: "Cannot honour it" }] } });
  const read = (await call(seller, `/api/sell-profile/${ws}`)).json;
  assert.deepEqual(read.profile.hard_lines, ["No exclusivity"], "read returns them from the mandate");
  assert.equal(read.mandate_version, floorNow.version + 1);
  const body = (lines: string[], v: unknown) => ({ profile: { company: "Harbor", hard_lines: lines }, mandate_version: v });
  assert.equal((await call(owner, `/api/sell-profile/${ws}`, "PUT", body(["No exclusivity", "No free work"], undefined))).status, 409, "no version sent");
  assert.equal((await call(owner, `/api/sell-profile/${ws}`, "PUT", body(["No exclusivity", "No free work"], read.mandate_version - 1))).status, 409, "a stale version");
  const mint = (await call(owner, "/api/tokens", "POST", { label: "mine" })).json.token;
  assert.equal((await call(mint, `/api/sell-profile/${ws}`, "PUT", body(["No exclusivity", "No free work"], read.mandate_version))).status, 403, "a token cannot change walk-away lines");
  assert.equal((await call(owner, `/api/sell-profile/${ws}`, "PUT", { profile: { company: "Harbor", hard_lines: ["x".repeat(500)] }, mandate_version: read.mandate_version })).status, 400);
  const saved = await call(owner, `/api/sell-profile/${ws}`, "PUT", body(["No exclusivity", "No free work"], read.mandate_version));
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.profile.hard_lines, ["No exclusivity", "No free work"]);
  const mandate = (await call(owner, `/api/mandate/${ws}`)).json;
  assert.deepEqual(mandate.floor.walk_away, [{ text: "No exclusivity", reason: "Cannot honour it" }, { text: "No free work", reason: "" }], "the reason of a kept line is kept");
  // A save that leaves the lines as they are needs no version, and one that never mentions them leaves them alone.
  assert.equal((await call(owner, `/api/sell-profile/${ws}`, "PUT", { profile: { company: "Harbor Two", hard_lines: ["No exclusivity", "No free work"] } })).status, 200);
  const keep = await call(owner, `/api/sell-profile/${ws}`, "PUT", { profile: { company: "Harbor Three" } });
  assert.deepEqual(keep.json.profile.hard_lines, ["No exclusivity", "No free work"]);
  // The profile accepts as many lines as the floor does.
  const forty = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`);
  const many = await call(owner, `/api/sell-profile/${ws}`, "PUT", body(forty, keep.json.mandate_version));
  assert.equal(many.status, 200);
  assert.equal((await call(owner, `/api/mandate/${ws}`)).json.floor.walk_away.length, 40);
  assert.equal((await call(owner, `/api/sell-profile/${ws}`, "PUT", body([...forty, "one more"], many.json.mandate_version))).status, 400);
});

test("profile history: only the current version reads hard lines from the mandate; an older version keeps its own, and a restore brings them back", async () => {
  const ws = "harbor";
  const v0 = (await call(owner, `/api/sell-profile/${ws}`)).json;
  const first = await call(owner, `/api/sell-profile/${ws}`, "PUT", { profile: { company: "One", hard_lines: ["Line A"] }, mandate_version: v0.mandate_version });
  const second = await call(owner, `/api/sell-profile/${ws}`, "PUT", { profile: { company: "Two", hard_lines: ["Line B"] }, mandate_version: first.json.mandate_version });
  assert.deepEqual([first.status, second.status], [200, 200]);
  assert.deepEqual((await call(owner, `/api/sell-profile/${ws}/versions/${first.json.version}`)).json.profile.hard_lines, ["Line A"], "an older version keeps what it was saved with");
  assert.deepEqual((await call(owner, `/api/sell-profile/${ws}/versions/${second.json.version}`)).json.profile.hard_lines, ["Line B"]);
  const mv = (await call(owner, `/api/mandate/${ws}`)).json;
  await call(owner, `/api/mandate/${ws}`, "PUT", { floor: { ...mv.floor, walk_away: [{ text: "Line C", reason: "" }] } });
  assert.deepEqual((await call(owner, `/api/sell-profile/${ws}`)).json.profile.hard_lines, ["Line C"], "the current version follows the mandate");
  assert.deepEqual((await call(owner, `/api/sell-profile/${ws}/versions/${first.json.version}`)).json.profile.hard_lines, ["Line A"]);
  assert.equal((await call((await call(owner, "/api/tokens", "POST", { label: "r" })).json.token, `/api/sell-profile/${ws}/restore/${first.json.version}`, "POST", {})).status, 403, "a token cannot restore walk-away lines");
  const back = await call(owner, `/api/sell-profile/${ws}/restore/${first.json.version}`, "POST", {});
  assert.deepEqual(back.json.profile.hard_lines, ["Line A"], "the restore brings the old lines back");
  assert.deepEqual((await call(owner, `/api/mandate/${ws}`)).json.floor.walk_away.map((w: any) => w.text), ["Line A"]);
});

// ---------- the editor page ----------

test("the editor page is served, and its model turns a lane or floor into the payload the API takes and back", async () => {
  const page = await fetch(`${t.base}/mandate`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /\/mandate\.js/);
  const m = await import("../web/mandate-model.js");
  const l = lane({ workspaces: ["harbor", "summit"], purpose: "P", yes: [{ kind: "sector", values: ["Banking", "Insurance"] }], tender: { criteria: ["Public body"], max_value: 5 }, caps: { deals_per_day: 2 }, max_stage: "MEETING", routines: [{ id: "first_touch-1", kind: "first_touch", label: "Emails", target: 20, period: "day", days: [1, 2, 3, 4], cap: 25 }] });
  assert.deepEqual(validateLane(m.lanePayload(m.laneState(l))), l);
  const f = floor({ intent: [{ line: "A", example: "B" }], no: [{ kind: "country", value: "Russia", reason: "x" }], walk_away: [{ text: "Free pilots", reason: "" }], do_not_contact: [{ name: "Acme", until: "2027-01-01", reason: "" }] });
  assert.deepEqual(validateFloor(m.floorPayload(m.floorState(f))), f);
  assert.equal(m.daysText([1, 2, 3, 4]), "Mon to Thu");
  assert.equal(m.daysText([1, 3]), "Mon, Wed");
  assert.deepEqual(m.floorPayload({ ...m.floorState(f), no: [...m.floorState(f).no, m.blankNo()] }).no.length, 1, "a blank row is dropped");
});

// ---------- review fixes ----------

test("working days skip Norwegian public holidays", () => {
  assert.equal(addWorkingDays("2026-12-24", 2), "2026-12-29", "Christmas Day on the Friday, then a weekend");
  assert.equal(addWorkingDays("2026-04-01", 1), "2026-04-07", "Maundy Thursday, Good Friday, Easter Monday and the weekend are all off");
  assert.equal(addWorkingDays("2027-05-14", 1), "2027-05-18", "17 May 2027 is a Monday holiday, then Tuesday");
  assert.equal(addWorkingDays("2028-04-13", 1), "2028-04-18", "Easter 2028 falls on 16 April: Good Friday, the weekend and Easter Monday are off");
  assert.equal(addWorkingDays("2026-05-13", 1), "2026-05-15", "Ascension Day, 14 May 2026");
  assert.equal(addWorkingDays("2027-12-30", 2), "2028-01-03", "New Year Day is a Saturday in 2028, so Monday is a working day");
});

test("a floor made by the hard-line migration asks about every approval kind", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "kritt-six-")), "six.sqlite");
  const s1 = openStore(file);
  s1.prepare("INSERT INTO sell_profile (workspace, version, json, note, created_at, created_by) VALUES ('harbor', 1, ?, '', '2026-11-01T00:00:00Z', 'u1')").run(JSON.stringify({ company: "A", one_liner: "", offerings: [], alternatives: [], objections: [], hard_lines: ["Never quote a price"] }));
  s1.close();
  const s2 = openStore(file);
  assert.deepEqual(new Set(s2.mandate.floor("harbor").value.needs_owner), new Set(["price", "commitment", "lift_decline", "norway", "won_lost", "tender_submission","research_spend"]));
  assert.deepEqual(new Set(s2.mandate.floor("summit").value.needs_owner), new Set(["price", "commitment", "lift_decline", "norway", "won_lost", "tender_submission","research_spend"]), "and so does a workspace with no floor yet");
  s2.close();
});

test("an escalation is found by its key, not its words, and is never the bot's own add_postit", async () => {
  const deal = t.addDeal("summit", "Key deal");
  const check = () => call(grok.token, "/api/mandate/check", "POST", { workspace: "summit", action: "submit_tender", deal_id: deal, facts: { sector: "Public sector" } });
  const first = await check();
  assert.equal(first.json.decision, "needs_owner");
  const id = first.json.needs_owner.postit_id;
  const row = store.prepare("SELECT escalation_key FROM deal_postits WHERE id = ?").get(id) as any;
  assert.equal(row.escalation_key, `${grok.id}:tender_submission`);
  await call(owner, `/api/crm/summit/deals/${deal}/postits/${id}`, "PUT", { text: "[Owner] reworded by a person", due: null });
  const again = await check();
  assert.equal(again.json.needs_owner.postit_id, id, "the reworded post-it is still the same escalation");
  assert.equal((await call(owner, `/api/crm/summit/deals/${deal}/postits`)).json.live.length, 1);
  assert.equal(t.changes("record_id = ? AND op = 'add_postit'", id).length, 0);
  assert.equal(t.changes("record_id = ? AND op = 'escalation_postit'", id).length, 1);
  assert.equal((await call(owner, `/api/changes/${t.changes("record_id = ?", id)[0].id}/undo`, "POST", {})).status, 409);
});
