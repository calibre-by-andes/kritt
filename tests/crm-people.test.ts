// POST /api/crm/:ws/companies/:cid/people: a person added to a Twenty company. Validated at the boundary, held to the same lane and
// workspace guards as the company and deal writes, logged in the change log, and undone by moving the person to Twenty's trash.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { parseNewPerson } from "../src/crm-person-input.ts";
import { forgetPersonFields } from "../src/crm-twenty.ts";
import { setup } from "./bot-fixture.ts";

const t = await setup();
const { call } = t;
// A second app where accounts are held by default (not legacy), for the partner and member checks.
const w = await setup({ legacy: false });
test.after(async () => { await t.close(); await w.close(); });
const owner = await t.signUp("owner@example.com");
const bot = await t.makeBot(owner, "People bot");
const harborCo = t.harbor.data.companies.find((c) => c.name === "Harbor Co")!;
const add = (who: string, ws: string, cid: string, body: unknown) => call(who, `/api/crm/${ws}/companies/${cid}/people`, "POST", body);
const setLane = async (lane: Record<string, unknown>) => assert.equal((await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane })).status, 200);

test("a person is created on the company with every field, and logged", async () => {
  const r = await add(owner, "harbor", harborCo.id, { first_name: "Andrea", job_title: "AI partner", city: "Barcelona", email: "Andrea@Example.com", linkedin: "linkedin.com/in/andrea-x", phone: "+34 600 000 000", last_name: "" });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.created, true);
  const row = t.harbor.data.people.find((p) => p.id === r.json.id)!;
  assert.deepEqual(row.name, { firstName: "Andrea", lastName: "" });
  assert.equal(row.companyId, harborCo.id);
  assert.equal(row.jobTitle, "AI partner");
  assert.equal(row.city, "Barcelona");
  assert.deepEqual(row.emails, { primaryEmail: "andrea@example.com" });
  assert.deepEqual(row.linkedinLink, { primaryLinkUrl: "https://linkedin.com/in/andrea-x" });
  assert.deepEqual(row.phones, { primaryPhoneNumber: "+34 600 000 000" });
  const log = t.changes("op = 'create_person' AND record_id = ?", r.json.id);
  assert.equal(log.length, 1);
  assert.deepEqual([log[0].record_type, log[0].workspace, log[0].source, log[0].bot_id], ["person", "harbor", "ui", null]);
  assert.equal(JSON.parse(log[0].after_json).company_id, harborCo.id);
  const listed = (await call(owner, `/api/crm/harbor/companies/${harborCo.id}/people`)).json.people;
  assert.ok(listed.some((p: any) => p.id === r.json.id && p.job_title === "AI partner"));
});

test("the same person twice is not created again", async () => {
  const again = await add(owner, "harbor", harborCo.id, { first_name: "Andrea", job_title: "AI partner" });
  assert.deepEqual([again.status, again.json.created], [200, false]);
  assert.equal(t.harbor.data.people.filter((p) => p.name?.firstName === "Andrea").length, 1);
});

test("a missing first name, a bad email, a bad LinkedIn link or a bad phone is a 400 and writes nothing", async () => {
  const before = t.harbor.data.people.length;
  for (const body of [{ job_title: "No name" }, { first_name: "   " }, { first_name: "Eve", email: "not-an-email" }, { first_name: "Eve", linkedin: "https://example.com/eve" }, { first_name: "Eve", phone: "call me" }, { first_name: 42 }, []]) {
    const r = await add(owner, "harbor", harborCo.id, body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal(t.harbor.data.people.length, before);
});

test("an unknown company is a 404, a malformed id a 400, and an unknown workspace a 400", async () => {
  assert.equal((await add(owner, "harbor", randomUUID(), { first_name: "Ghost" })).status, 404);
  assert.equal((await add(owner, "harbor", "not-an-id", { first_name: "Ghost" })).status, 400);
  assert.equal((await add(owner, "nowhere", harborCo.id, { first_name: "Ghost" })).status, 400);
  // A company of the other workspace is not in this one.
  assert.equal((await add(owner, "harbor", t.company.id, { first_name: "Ghost" })).status, 404);
  assert.ok(!t.harbor.data.people.some((p) => p.name?.firstName === "Ghost"));
});

test("a bot needs a locked lane with create_deal on that workspace", async () => {
  const before = t.harbor.data.people.length;
  assert.equal((await add(bot.token, "harbor", harborCo.id, { first_name: "Unlocked" })).status, 403, "an unlocked lane writes nothing");
  await setLane({ purpose: "Summit only", workspaces: ["summit"], allowed_actions: ["create_deal"] });
  assert.equal((await add(bot.token, "harbor", harborCo.id, { first_name: "Wrong lane" })).status, 403, "a lane bound to summit cannot touch harbor");
  await setLane({ purpose: "Harbor, no creating", workspaces: ["harbor"], allowed_actions: ["add_postit"] });
  assert.equal((await add(bot.token, "harbor", harborCo.id, { first_name: "No action" })).status, 403, "create_deal is not in the lane");
  assert.equal(t.harbor.data.people.length, before);
  await setLane({ purpose: "Harbor people", workspaces: ["harbor"], allowed_actions: ["create_deal"] });
  const ok = await add(bot.token, "harbor", harborCo.id, { first_name: "Bot", last_name: "Added" });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  const row = t.changes("op = 'create_person' AND record_id = ?", ok.json.id)[0];
  assert.deepEqual([row.source, row.bot_id], ["bot", bot.id]);
});

test("undo moves a person Kritt added to Twenty's trash", async () => {
  const made = await add(owner, "harbor", harborCo.id, { first_name: "Temp", last_name: "Person" });
  const change = t.changes("op = 'create_person' AND record_id = ?", made.json.id)[0];
  const r = await call(owner, `/api/changes/${change.id}/undo`, "POST", {});
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(!t.harbor.data.people.some((p) => p.id === made.json.id));
});

test("parseNewPerson keeps only clean fields", () => {
  const p = parseNewPerson({ first_name: "  Ana  ", linkedin: "https://www.linkedin.com/in/ana/", extra: "ignored" });
  assert.deepEqual(p, { firstName: "Ana", lastName: "", jobTitle: "", email: "", linkedin: "https://www.linkedin.com/in/ana", phone: "", city: "" });
});

test("the Add people box: one person per line, empty fields skipped, nameless lines dropped", async () => {
  const { parsePeopleLines } = await import("../web/case-people-model.js");
  assert.deepEqual(parsePeopleLines("Andrea, AI partner, , , , Barcelona\r\nJo Ann Smith, CTO, jo@x.com\n , nobody\n\n"), [
    { first_name: "Andrea", last_name: "", job_title: "AI partner", city: "Barcelona" },
    { first_name: "Jo", last_name: "Ann Smith", job_title: "CTO", email: "jo@x.com" },
  ]);
  assert.equal(parsePeopleLines(Array.from({ length: 40 }, (_, i) => `P${i}`).join("\n")).length, 25);
});

test("the same name with another email is a new person; the same email in other case is the same person; no email given matches the name", async () => {
  const made = await add(owner, "harbor", harborCo.id, { first_name: "Sam", last_name: "Twin", email: "sam@one.example" });
  assert.equal(made.status, 201);
  const other = await add(owner, "harbor", harborCo.id, { first_name: "Sam", last_name: "Twin", email: "sam@two.example" });
  assert.deepEqual([other.status, other.json.created], [201, true]);
  assert.notEqual(other.json.id, made.json.id);
  const shout = await add(owner, "harbor", harborCo.id, { first_name: "Sam", last_name: "Twin", email: "SAM@ONE.EXAMPLE" });
  assert.deepEqual([shout.status, shout.json.id], [200, made.json.id]);
  const nameOnly = await add(owner, "harbor", harborCo.id, { first_name: "Sam", last_name: "Twin" });
  assert.equal(nameOnly.status, 200);
  assert.equal(t.harbor.data.people.filter((x) => x.name?.firstName === "Sam").length, 2);
});

test("an email or LinkedIn link over the limit is a 400, not cut short", async () => {
  const before = t.harbor.data.people.length;
  const longEmail = `${"a".repeat(60)}@${"b".repeat(190)}.com${"c".repeat(10)}`;
  const longIn = `https://www.linkedin.com/in/${"x".repeat(300)}`;
  for (const body of [{ first_name: "Long", email: longEmail }, { first_name: "Long", linkedin: longIn }]) assert.equal((await add(owner, "harbor", harborCo.id, body)).status, 400);
  assert.equal(t.harbor.data.people.length, before);
});

test("undo of a person is a 409 once a deal or a note points at them", async () => {
  const noted = await add(owner, "harbor", harborCo.id, { first_name: "Noted", last_name: "Person" });
  t.harbor.data.noteTargets.push({ id: randomUUID(), noteId: randomUUID(), targetPersonId: noted.json.id });
  const c1 = t.changes("op = 'create_person' AND record_id = ?", noted.json.id)[0];
  const r1 = await call(owner, `/api/changes/${c1.id}/undo`, "POST", {});
  assert.equal(r1.status, 409, JSON.stringify(r1.json));
  assert.match(r1.json.error, /1 note/);
  const linked = await add(owner, "harbor", harborCo.id, { first_name: "Linked", last_name: "Person" });
  t.harbor.data.opportunities.push({ id: randomUUID(), name: "Deal", stage: "NEW", companyId: harborCo.id, pointOfContactId: linked.json.id });
  const c2 = t.changes("op = 'create_person' AND record_id = ?", linked.json.id)[0];
  const r2 = await call(owner, `/api/changes/${c2.id}/undo`, "POST", {});
  assert.equal(r2.status, 409, JSON.stringify(r2.json));
  assert.match(r2.json.error, /1 deal/);
  assert.ok(t.harbor.data.people.some((x) => x.id === linked.json.id && x.id), "nothing was removed");
});

test("a bot's new people count toward the same daily cap as new deals, and the cap is a 429", async () => {
  await setLane({ purpose: "Harbor people", workspaces: ["harbor"], allowed_actions: ["create_deal"], caps: { deals_per_day: 2 } });
  const used = t.changes("op IN ('create_deal','create_person') AND bot_id = ?", bot.id).length;
  const room = Math.max(0, 2 - used);
  for (let i = 0; i < room; i++) assert.equal((await add(bot.token, "harbor", harborCo.id, { first_name: `Capped${i}` })).status, 201);
  const over = await add(bot.token, "harbor", harborCo.id, { first_name: "Over cap" });
  assert.equal(over.status, 429, JSON.stringify(over.json));
  assert.ok(!t.harbor.data.people.some((x) => x.name?.firstName === "Over cap"));
});

test("a partner adds people in their own workspace only; the summit wall holds; a non-partner member is refused", async () => {
  const wOwner = await w.signUp("owner@example.com");
  const partner = await w.signUp("partner@example.com");
  const member = await w.signUp("member@example.com");
  const ownerId = w.store.userByEmail("owner@example.com")!.id;
  w.store.spaces.addPartner("harbor", w.store.userByEmail("partner@example.com")!.id, ownerId);
  const space = w.store.spaces.create({ workspace: "harbor", name: "Space M", brand: "neutral", created_by: ownerId });
  w.store.spaces.addMember(space.id, w.store.userByEmail("member@example.com")!.id, "associate", ownerId);
  const harborId = w.harbor.data.companies[0]?.id ?? (w.harbor.data.companies.push({ id: randomUUID(), name: "W Harbor", domainName: { primaryLinkUrl: "w.example" } }), w.harbor.data.companies[0].id);
  const summitId = w.company.id;
  const post = (who: string, ws: string, cid: string, first_name: string) => w.call(who, `/api/crm/${ws}/companies/${cid}/people`, "POST", { first_name });
  const ok = await post(partner, "harbor", harborId, "Partner Added");
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  assert.equal((await post(partner, "summit", summitId, "Walled")).status, 403, "a partner of harbor cannot touch summit");
  assert.ok(!w.summit.data.people.some((x) => x.name?.firstName === "Walled"));
  assert.equal((await post(member, "harbor", harborId, "Member Try")).status, 403, "a member who is not a partner is refused");
  assert.ok(!w.harbor.data.people.some((x) => x.name?.firstName === "Member Try"));
  assert.equal((await post(wOwner, "harbor", harborId, "Owner Added")).status, 201);
});

test("the Add people box accepts quoted CSV, tabs and | without commas shifting the fields", async () => {
  const { parsePeopleLines } = await import("../web/case-people-model.js");
  assert.deepEqual(parsePeopleLines('Ben Hall, "VP, Sales", ben@x.com\nCy Lee | CTO | cy@x.com\nDi Fox\tCFO\t\tlinkedin.com/in/di'), [
    { first_name: "Ben", last_name: "Hall", job_title: "VP, Sales", email: "ben@x.com" },
    { first_name: "Cy", last_name: "Lee", job_title: "CTO", email: "cy@x.com" },
    { first_name: "Di", last_name: "Fox", job_title: "CFO", linkedin: "linkedin.com/in/di" },
  ]);
});

test("a workspace with no city field saves the person without it and says so", async () => {
  forgetPersonFields();
  t.harbor.flags.noPersonCity = true;
  try {
    const r = await add(owner, "harbor", harborCo.id, { first_name: "Carla", job_title: "CTO", city: "Oslo" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual(r.json.warnings, ["city not saved: this workspace has no city field"]);
    const row = t.harbor.data.people.find((p) => p.id === r.json.id)!;
    assert.equal(row.jobTitle, "CTO");
    assert.equal("city" in row, false);
    // Learned once: the next person is sent without the city and gets the same warning, with no failed try.
    t.harbor.reset();
    const r2 = await add(owner, "harbor", harborCo.id, { first_name: "Dag", city: "Bergen" });
    assert.equal(r2.status, 201);
    assert.deepEqual(r2.json.warnings, ["city not saved: this workspace has no city field"]);
    assert.equal(t.harbor.calls.filter((c) => c.method === "POST").length, 1);
    // No city given, no warning.
    const r3 = await add(owner, "harbor", harborCo.id, { first_name: "Eli" });
    assert.equal(r3.status, 201);
    assert.equal(r3.json.warnings, undefined);
  } finally {
    t.harbor.flags.noPersonCity = false;
    forgetPersonFields();
  }
});

test("a workspace with a city field returns no warning", async () => {
  const r = await add(owner, "harbor", harborCo.id, { first_name: "Fay", city: "Madrid" });
  assert.equal(r.status, 201);
  assert.equal(r.json.warnings, undefined);
});
