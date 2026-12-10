// The lane is enforced on the server for bot tokens: every write needs an action in the lane, a workspace the bot is bound to, a stage
// within the highest stage and never won or lost, a cap not used, and no deletes. A refusal is a 403 with the reason and is logged.
// A token without a bot keeps today's behaviour. Also: who may reassign an owner, and who may undo what.
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./bot-fixture.ts";

const t = await setup();
const { call, store } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const other = await t.signUp("other@example.com");
const A = await t.makeBot(owner, "Guarded");
const B = await t.makeBot(owner, "Second");
const O = await t.makeBot(other, "Their bot");
const personal = (await call(owner, "/api/tokens", "POST", { label: "mine" })).json.token as string;

const setLane = async (bot: { id: string }, lane: Record<string, unknown>, cookie = owner) => {
  const r = await call(cookie, `/api/bots/${bot.id}/lane`, "PUT", { lane });
  assert.equal(r.status, 200, JSON.stringify(r.json));
};
const refused = (bot: { id: string }) => store.mandate.checks(bot.id, 200).filter((c) => c.decision === "refused");
const writes = (ws: "summit" | "harbor") => (ws === "summit" ? t.summit : t.harbor).writes().length;
const newDeal = (token: string, ws = "summit", name = "Guard deal") => call(token, `/api/crm/${ws}/deals`, "POST", { name, stage: "NEW", company_name: "Northwind" });

test("a bot with no lane can write nothing, and the refusal is logged with its reason", async () => {
  const r = await newDeal(A.token);
  assert.equal(r.status, 403);
  assert.match(r.json.error, /Lane not locked yet/);
  assert.equal(refused(A).length, 1);
  assert.deepEqual([refused(A)[0].action, refused(A)[0].reasons[0].rule], ["create_deal", "lane_not_locked"]);
  assert.equal((await call(A.token, "/api/crm/summit/deals")).status, 403, "reading is refused too until the lane is locked and names the workspace");
});

test("deal writes: caps, allowed actions, the highest stage, won or lost, and deletes", async () => {
  await setLane(A, { workspaces: ["harbor", "summit"], purpose: "Guarded", allowed_actions: ["create_deal"], caps: { deals_per_day: 1 }, max_stage: "SCREENING" });
  const first = await newDeal(A.token);
  assert.equal(first.status, 201);
  const second = await newDeal(A.token, "summit", "Second deal");
  assert.equal(second.status, 403);
  assert.match(second.json.error, /cap of 1 new deals/);
  const id = first.json.id as string;
  const before = writes("summit");

  assert.equal((await call(A.token, `/api/crm/summit/deals/${id}`, "PATCH", { stage: "SCREENING", confirm: true })).status, 403, "move_stage is not in the lane");
  await setLane(A, { workspaces: ["harbor", "summit"], purpose: "Guarded", allowed_actions: ["create_deal", "move_stage", "add_postit", "upload_prep"], caps: { deals_per_day: 5 }, max_stage: "SCREENING" });
  assert.equal((await call(A.token, `/api/crm/summit/deals/${id}`, "PATCH", { stage: "SCREENING", confirm: true })).status, 200);
  const beyond = await call(A.token, `/api/crm/summit/deals/${id}`, "PATCH", { stage: "MEETING", confirm: true });
  assert.deepEqual([beyond.status, /beyond SCREENING/.test(beyond.json.error)], [403, true]);
  assert.equal((await call(A.token, `/api/crm/summit/deals/${id}`, "PATCH", { stage: "NOT_A_STAGE", confirm: true })).status, 403, "an unknown stage counts as beyond the limit");
  for (const stage of ["WON", "LOST"]) assert.match((await call(A.token, `/api/crm/summit/deals/${id}`, "PATCH", { stage, confirm: true })).json.error, /won or lost is for the owner/);
  assert.equal(t.summit.data.opportunities.find((o) => o.id === id)!.stage, "SCREENING", "nothing beyond the limit reached Twenty");

  const del = await call(A.token, `/api/crm/summit/deals/${id}`, "DELETE");
  assert.deepEqual([del.status, /may not delete/.test(del.json.error)], [403, true]);
  assert.ok(t.summit.data.opportunities.some((o) => o.id === id), "the deal is still there");
  assert.equal((await call(A.token, `/api/crm/summit/deals/${id}/name`, "PATCH", { name: "Renamed by the bot" })).status, 200, "editing a deal record is create_deal");

  const triage = await call(A.token, "/api/crm/summit/deals/triage/apply", "POST", { changes: [{ id, action: "lost" }], confirm: true });
  assert.equal(triage.status, 403);
  assert.equal(t.summit.data.opportunities.find((o) => o.id === id)!.stage, "SCREENING");
  await setLane(A, { workspaces: ["harbor", "summit"], purpose: "Guarded", allowed_actions: ["create_deal", "move_stage"], caps: { deals_per_day: 5 }, max_stage: "SCREENING" });
  const live = await call(A.token, "/api/crm/summit/deals/triage/apply", "POST", { changes: [{ id, action: "live", text: "Call back", date: "2027-01-05" }] });
  assert.equal(live.status, 403, "a next step is add_postit, which this lane lacks");
  assert.ok(writes("summit") >= before);
  assert.ok(refused(A).some((c) => c.reasons[0].rule === "max_stage" && c.facts && c.action === "move_stage"));
  assert.ok(refused(A).every((c) => c.decision === "refused"));
});

test("post-its, prep cases, files and notes need their action; a bot may not delete a case or a file", async () => {
  const deal = (await t.call(owner, "/api/crm/summit/deals")).json.deals[0].id as string;
  await setLane(B, { workspaces: ["harbor", "summit"], purpose: "No prep", allowed_actions: ["create_deal"] });
  assert.equal((await call(B.token, `/api/crm/summit/deals/${deal}/postits`, "POST", { text: "x" })).status, 403);
  assert.equal((await call(B.token, "/api/cases", "POST", { company_name: "Northwind" })).status, 403);
  const mine = await call(owner, "/api/cases", "POST", { company_name: "Northwind", title: "Mine" });
  assert.equal((await call(B.token, `/api/cases/${mine.json.case.id}/notes`, "POST", { text: "a note" })).status, 403, "a case of the owner's, but upload_prep is not in the lane");
  await setLane(B, { workspaces: ["harbor", "summit"], purpose: "Prep", allowed_actions: ["create_deal", "upload_prep", "add_postit"] });
  const made = await call(B.token, "/api/cases", "POST", { company_name: "Northwind", title: "Bot prep" });
  assert.equal(made.status, 201);
  const cid = made.json.case.id as string;
  assert.equal((await call(B.token, `/api/cases/${cid}/notes`, "POST", { text: "tender notes", title: "N" })).status, 201);
  assert.equal((await call(B.token, `/api/cases/${cid}`, "PATCH", { title: "Renamed" })).status, 200);
  assert.equal((await call(B.token, `/api/crm/summit/deals/${deal}/postits`, "POST", { text: "Chase" })).status, 201);
  const del = await call(B.token, `/api/cases/${cid}`, "DELETE");
  assert.deepEqual([del.status, /may not delete/.test(del.json.error)], [403, true]);
  const file = (await call(owner, `/api/cases/${cid}`)).json.files[0];
  assert.equal((await call(B.token, `/api/cases/${cid}/files/${file.id}`, "DELETE")).status, 403);
  assert.equal((await call(owner, `/api/cases/${cid}`)).status, 200, "the case is still there");
});

test("a route outside the bot list is refused and logged; a token without a bot keeps today's behaviour", async () => {
  const r = await call(B.token, "/api/boards", "POST", { opportunity_name: "Practice board" });
  assert.equal(r.status, 403);
  assert.match(r.json.error, /not something a bot may do/);
  assert.equal(refused(B).filter((c) => c.reasons[0].rule === "route").length, 1);
  assert.equal((await call(personal, "/api/boards", "POST", { opportunity_name: "Practice board" })).status, 201, "a personal token is as before");
  assert.equal((await newDeal(personal, "summit", "Personal token deal")).status, 201);
  const row = t.changes("op = 'create_deal' AND record_id = ?", (await call(owner, "/api/crm/summit/deals")).json.deals.find((d: any) => d.name === "Personal token deal").id)[0];
  assert.deepEqual([row.source, row.bot_id], ["ui", null]);
});

test("a bot is bound to the workspaces its lane names", async () => {
  await setLane(B, { purpose: "Summit only", workspaces: ["summit"], allowed_actions: ["create_deal", "add_postit"] });
  const blocked = await newDeal(B.token, "harbor", "Wrong workspace");
  assert.deepEqual([blocked.status, /not bound to the harbor workspace/.test(blocked.json.error)], [403, true]);
  assert.equal((await newDeal(B.token, "summit", "Right workspace")).status, 201);
  const check = (ws: string | undefined, facts = {}) => call(B.token, "/api/mandate/check", "POST", { ...(ws ? { workspace: ws } : {}), action: "create_deal", facts });
  assert.equal((await check("harbor")).status, 403, "a check cannot name a workspace the bot is not bound to");
});

test("a check without a workspace uses the bot's own, and the strictest floor when it has several", async () => {
  const floorHarbor = (await call(owner, "/api/mandate/harbor")).json.floor;
  await call(owner, "/api/mandate/harbor", "PUT", { floor: { ...floorHarbor, no: [{ kind: "country", value: "Russia", reason: "Sanctions" }] } });
  await setLane(A, { purpose: "Both", allowed_actions: ["create_deal"], workspaces: ["summit", "harbor"] });
  const r = await call(A.token, "/api/mandate/check", "POST", { action: "create_deal", facts: { country: "Russia" } });
  assert.equal(r.json.decision, "no_go", "the harbor floor stands, though the summit floor says nothing");
  assert.equal(r.json.reasons[0].reason, "Sanctions");
  await setLane(B, { purpose: "Summit only", workspaces: ["summit"], allowed_actions: ["create_deal"] });
  const g = await call(B.token, "/api/mandate/check", "POST", { action: "create_deal", facts: { country: "Russia" } });
  assert.equal(g.json.decision, "go", "bound to summit alone, it is held to the summit floor");
  assert.equal(store.mandate.checks(B.id, 1)[0].workspace, "summit");
});

test("every deal-creation path is logged and owned by the bot: companies and company opportunities", async () => {
  await setLane(A, { workspaces: ["harbor", "summit"], purpose: "Creator", allowed_actions: ["create_deal"] });
  const company = await call(A.token, "/api/crm/summit/companies", "POST", { name: "Fresh Co" });
  assert.equal(company.status, 201);
  const made = await call(A.token, `/api/crm/summit/companies/${company.json.id}/opportunities`, "POST", { name: "Via company" });
  assert.equal(made.status, 201);
  const row = t.changes("op = 'create_deal' AND record_id = ?", made.json.id)[0];
  assert.deepEqual([row.source, row.bot_id], ["bot", A.id]);
  const board = (await call(owner, "/api/crm/summit/deals")).json.deals.find((d: any) => d.id === made.json.id);
  assert.equal(board.owner_bot.name, "Guarded");
  await setLane(A, { workspaces: ["harbor", "summit"], purpose: "No creating", allowed_actions: ["add_postit"] });
  assert.equal((await call(A.token, `/api/crm/summit/companies/${company.json.id}/opportunities`, "POST", { name: "Refused" })).status, 403);
  assert.equal((await call(A.token, "/api/crm/summit/companies", "POST", { name: "Refused Co" })).status, 403);
  // A person's own call to the same route is logged too.
  const own = await call(owner, `/api/crm/summit/companies/${company.json.id}/opportunities`, "POST", { name: "By a person" });
  const ownRow = t.changes("op = 'create_deal' AND record_id = ?", own.json.id)[0];
  assert.deepEqual([ownRow.source, ownRow.bot_id], ["ui", null]);
});

test("reassigning an owner: not another person's bot's deal, and every reassignment is logged", async () => {
  await setLane(O, { workspaces: ["harbor", "summit"], purpose: "Theirs", allowed_actions: ["create_deal"] }, other);
  const theirs = await call(O.token, "/api/crm/summit/deals", "POST", { name: "Their deal", stage: "NEW", company_name: "Northwind" });
  assert.equal(theirs.status, 201);
  const refuse = await call(owner, `/api/crm/summit/deals/${theirs.json.id}/owner`, "PUT", { bot_id: A.id });
  assert.equal(refuse.status, 403);
  assert.equal(store.bots.ownerOf("deal", `summit:${theirs.json.id}`), O.id, "still theirs");
  const mine = await call(owner, "/api/crm/summit/deals", "POST", { name: "My deal", stage: "NEW", company_name: "Northwind" });
  const done = await call(owner, `/api/crm/summit/deals/${mine.json.id}/owner`, "PUT", { bot_id: B.id });
  assert.equal(done.status, 200);
  const row = t.changes("op = 'set_owner' AND record_id = ?", mine.json.id)[0];
  assert.deepEqual([row.source, row.bot_id, JSON.parse(row.after_json)], ["ui", null, { bot_id: B.id }]);
  const c = await call(owner, "/api/cases", "POST", { company_name: "Northwind", title: "Owned case" });
  await call(owner, `/api/cases/${c.json.case.id}/owner`, "PUT", { bot_id: A.id });
  assert.ok(t.changes("op = 'set_owner' AND record_id = ?", c.json.case.id).length === 1);
  const undo = await call(owner, `/api/changes/${row.id}/undo`, "POST", {});
  assert.equal(undo.status, 409, "an owner change is not undone from the log");
});

test("undo is attributed to whoever does it, and a bot may undo only its own bot's changes", async () => {
  await setLane(A, { workspaces: ["harbor", "summit"], purpose: "Undo", allowed_actions: ["create_deal"] });
  await setLane(B, { workspaces: ["harbor", "summit"], purpose: "Undo", allowed_actions: ["create_deal"] });
  const mine = await newDeal(A.token, "summit", "Undo mine");
  const row = t.changes("op = 'create_deal' AND record_id = ?", mine.json.id)[0];
  assert.equal((await call(B.token, `/api/changes/${row.id}/undo`, "POST", {})).status, 403, "another bot's change");
  const person = await call(owner, `/api/changes/${row.id}/undo`, "POST", {});
  assert.equal(person.status, 200);
  const entry = t.changes("op = 'undo:create_deal' AND record_id = ?", mine.json.id)[0];
  assert.deepEqual([entry.source, entry.bot_id], ["ui", null], "a person's undo is the person's, not the bot's");
  const again = await newDeal(A.token, "summit", "Undo own");
  const row2 = t.changes("op = 'create_deal' AND record_id = ?", again.json.id)[0];
  assert.equal((await call(A.token, `/api/changes/${row2.id}/undo`, "POST", {})).status, 200, "its own change");
  const entry2 = t.changes("op = 'undo:create_deal' AND record_id = ?", again.json.id)[0];
  assert.deepEqual([entry2.source, entry2.bot_id], ["bot", A.id]);
});
