// Bots write their own lane, then the owner locks it. A proposal never takes effect by itself; only the locked version is enforced, checked
// and shown by GET /api/me. Amendments and floor suggestions use the same flow with a reason and a history. Sibling bots may read each
// other's rota and lane summaries, never edit them, and another person's bots stay invisible.
import assert from "node:assert/strict";
import test from "node:test";
import { diffSections, floorSections, laneSections } from "../src/proposal-model.ts";
import { emptyFloor, emptyLane, validateLane } from "../src/mandate.ts";
import { setup } from "./bot-fixture.ts";
import { diffHtml, pendingCard, proposalsHtml } from "../web/mandate-proposals.js";
import { setNavProposals, setNavUser, topbar } from "../web/nav.js";

const t = await setup();
const { call, store } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const other = await t.signUp("other@example.com");
const grok = await t.makeBot(owner, "Grok Outreach");
const tenders = await t.makeBot(owner, "Grok Tenders");
const gart = await t.makeBot(owner, "Summit Scout");
const sib = await t.makeBot(owner, "Unwritten");
const theirs = await t.makeBot(other, "Their bot");

const OUTREACH = { workspaces: ["harbor", "summit"], purpose: "UNIQUE-PURPOSE-9x sends first touches", why: "Serves the pipeline intent", allowed_actions: ["create_deal", "add_postit", "report_activity"], max_stage: "SCREENING", routines: [{ id: "deals", kind: "deals_created", label: "New deals", target: 2, days: [1, 2, 3, 4, 5] }] };
const propose = (bot: { token: string }, lane: Record<string, unknown>, reason?: string) => call(bot.token, "/api/lane/proposals", "POST", { lane, ...(reason ? { reason } : {}) });
const pending = async (cookie = owner) => (await call(cookie, "/api/lane-proposals?status=pending")).json;
const me = async (bot: { token: string }) => (await call(bot.token, "/api/me")).json;
const newDeal = (bot: { token: string }, name: string, ws = "harbor") => call(bot.token, `/api/crm/${ws}/deals`, "POST", { name, stage: "NEW", company_name: ws === "harbor" ? "Harbor Co" : "Northwind" });

test("a bot proposes its lane: pending, no effect, and every write is refused until the owner locks it", async () => {
  const before = await me(grok);
  assert.equal(before.lane_status.locked, false);
  assert.match(before.prompt, /NOT LOCKED YET/);
  assert.match(before.prompt, /POST \/api\/lane\/proposals/);
  assert.ok(before.endpoints.some((e: any) => e.path === "/api/rota?ws=harbor") && before.endpoints.some((e: any) => e.path === "/api/bots"), "the prompt block says where to see the others' work");

  const made = await propose(grok, OUTREACH);
  assert.equal(made.status, 201, JSON.stringify(made.json));
  assert.deepEqual([made.json.status, made.json.kind, made.json.base_version], ["pending", "lane", 0]);
  assert.ok(!JSON.stringify(made.json).includes("UNIQUE-PURPOSE"), "the body is not echoed back");

  const after = await me(grok);
  assert.deepEqual([after.versions.lane, after.lane.purpose, after.lane_status.locked, after.lane_status.pending.id], [0, "", false, made.json.id], "only the locked version is read");
  const deal = await newDeal(grok, "Unlocked deal");
  assert.deepEqual([deal.status, /Lane not locked yet/.test(deal.json.error)], [403, true], "an unlocked bot cannot write");
  assert.equal((await call(grok.token, "/api/mandate/check", "POST", { action: "create_deal", facts: {} })).status, 403, "nor ask a check against an empty lane");
  assert.equal((await call(grok.token, "/api/activity", "POST", { kind: "first_touch", refs: ["gmail:18c1f2a3"] })).status, 403);
  assert.equal((await call(grok.token, "/api/crm/harbor/deals")).status, 403, "an unlocked bot is bound to nothing, so it reads nothing either");
  assert.ok(store.mandate.checks(grok.id, 50).some((c) => c.decision === "refused" && c.reasons[0].rule === "lane_not_locked"), "the refusal is logged");

  const ownerList = await pending();
  assert.equal(ownerList.pending, 1);
  const p = ownerList.proposals[0];
  assert.deepEqual([p.proposed_by.bot_name, p.stale, p.current_version], ["Grok Outreach", false, 0]);
  assert.ok(p.diff.some((d: any) => d.section === "Purpose" && d.added[0].startsWith("UNIQUE-PURPOSE")), "the diff shows what the proposal adds beside the current lane");
  assert.deepEqual(p.diff.find((d: any) => d.section === "Allowed actions").added, ["create_deal", "add_postit", "report_activity"]);

  const logs = JSON.stringify([t.changes(), store.prepare("SELECT * FROM mandate_checks").all()]);
  assert.ok(!logs.includes("UNIQUE-PURPOSE"), "proposal text is never in the change log or the check log");
});

test("a bot cannot lock, reject, read the owner's list, edit a lane or mint a token", async () => {
  const id = (await pending()).proposals[0].id as string;
  assert.equal((await call(grok.token, `/api/lane-proposals/${id}/lock`, "POST", {})).status, 403);
  assert.equal((await call(grok.token, `/api/lane-proposals/${id}/reject`, "POST", { note: "no" })).status, 403);
  assert.equal((await call(grok.token, "/api/lane-proposals")).status, 403);
  assert.equal((await call(grok.token, `/api/bots/${grok.id}/lane`, "PUT", { lane: OUTREACH })).status, 403, "its own lane is not editable by it");
  assert.equal((await call(grok.token, `/api/bots/${tenders.id}/lane`, "PUT", { lane: OUTREACH })).status, 403, "nor a sibling's");
  assert.equal((await call(grok.token, `/api/bots/${tenders.id}/lane/restore/1`, "POST", {})).status, 403);
  assert.equal((await call(grok.token, `/api/bots/${tenders.id}/tokens`, "POST", {})).status, 403);
  assert.equal((await call(grok.token, "/api/mandate/harbor", "PUT", { floor: emptyFloor() })).status, 403, "nor the floor");
  assert.equal((await call(owner, "/api/lane/proposals", "POST", { lane: OUTREACH })).status, 400, "a person does not propose for a bot");
  assert.equal((await call("", "/api/lane/proposals", "POST", { lane: OUTREACH })).status, 401);
  assert.equal((await call(grok.token, "/api/lane/proposals", "POST", { lane: { purpose: "x", surprise: 1 } })).status, 400, "unknown fields are refused, like any lane");
  assert.equal((await call(grok.token, "/api/lane/proposals", "POST", { lane: { why: "no purpose" } })).status, 400, "a lane needs a purpose");
  assert.equal(store.mandate.lane(grok.id).version, 0, "nothing was saved");
  // Another bot of the same owner reads only its own proposals.
  assert.deepEqual((await call(tenders.token, "/api/lane/proposals")).json.proposals, []);
  assert.equal((await call(grok.token, "/api/lane/proposals")).json.proposals.length, 1);
});

test("The owner locks it as is: the lane is now used by GET /api/me, the check, enforcement and the rota", async () => {
  const id = (await pending()).proposals[0].id as string;
  const r = await call(owner, `/api/lane-proposals/${id}/lock`, "POST", { note: "Good start" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual([r.json.status, r.json.locked_version, r.json.result_version, r.json.edited, r.json.decided_by, r.json.note], ["locked", 1, 1, false, "you", "Good start"]);
  const m = await me(grok);
  assert.deepEqual([m.versions.lane, m.lane.purpose, m.lane_status.locked, m.lane_status.pending], [1, OUTREACH.purpose, true, null]);
  assert.match(m.prompt, /Your lane is locked at version 1/);
  assert.equal(store.mandate.laneVersions(grok.id)[0].note, "Good start");
  assert.equal((await call(owner, `/api/lane-proposals/${id}/lock`, "POST", {})).status, 409, "a decided proposal stays decided");
  assert.equal((await call(owner, `/api/lane-proposals/${id}/reject`, "POST", { note: "too late" })).status, 409);
  const deal = await newDeal(grok, "Locked lane deal");
  assert.equal(deal.status, 201, JSON.stringify(deal.json));
  assert.equal((await call(grok.token, "/api/mandate/check", "POST", { action: "create_deal", facts: {} })).json.decision, "go");
  const rota = (await call(owner, "/api/rota")).json;
  assert.equal(rota.bots.find((b: any) => b.bot.name === "Grok Outreach").lane.version, 1);
  assert.equal(rota.proposals.length, 0, "nothing waits any more");
  assert.equal((await call(grok.token, "/api/lane/proposals")).json.proposals[0].result_version, 1);
});

test("enforcement uses only the locked version: a pending widening changes nothing, and an edit before locking is what counts", async () => {
  const grown = await propose(grok, { allowed_actions: ["create_deal", "add_postit", "report_activity", "move_stage"], max_stage: "PROPOSAL" }, "I need to move deals I qualify");
  assert.equal(grown.status, 201);
  const deal = (await call(owner, "/api/crm/harbor/deals")).json.deals.find((d: any) => d.name === "Locked lane deal").id as string;
  const move = await call(grok.token, `/api/crm/harbor/deals/${deal}`, "PATCH", { stage: "SCREENING", confirm: true });
  assert.deepEqual([move.status, /move_stage is not in this bot's lane/.test(move.json.error)], [403, true], "still refused: the proposal is pending");
  assert.equal((await me(grok)).lane.allowed_actions.includes("move_stage"), false);

  const view = (await pending()).proposals[0];
  assert.deepEqual(view.diff.find((d: any) => d.section === "Allowed actions"), { section: "Allowed actions", removed: [], added: ["move_stage"] });
  assert.equal(view.diff.find((d: any) => d.section === "Purpose"), undefined, "a part the bot did not send stays as locked");
  // the owner edits it: move_stage yes, but only up to SCREENING.
  const edited = validateLane({ ...view.proposed, max_stage: "SCREENING" });
  const locked = await call(owner, `/api/lane-proposals/${view.id}/lock`, "POST", { lane: edited, base_version: view.current_version });
  assert.deepEqual([locked.status, locked.json.edited, locked.json.locked_version], [200, true, 2]);
  assert.equal(store.mandate.lane(grok.id).value.max_stage, "SCREENING", "the edited lane is the locked one, not the proposed text");
  assert.equal((await call(grok.token, `/api/crm/harbor/deals/${deal}`, "PATCH", { stage: "SCREENING", confirm: true })).status, 200);
  assert.equal((await call(grok.token, `/api/crm/harbor/deals/${deal}`, "PATCH", { stage: "PROPOSAL", confirm: true })).status, 403, "beyond what the owner locked");
});

test("The owner rejects with a note the bot reads; a note is required; a reject is final", async () => {
  const p = await propose(grok, { caps: { deals_per_day: 500 } }, "More volume please");
  assert.equal((await call(owner, `/api/lane-proposals/${p.json.id}/reject`, "POST", {})).status, 400, "a rejection needs a note");
  const r = await call(owner, `/api/lane-proposals/${p.json.id}/reject`, "POST", { note: "Keep it to 20 a day until August" });
  assert.deepEqual([r.status, r.json.status, r.json.note], [200, "rejected", "Keep it to 20 a day until August"]);
  assert.equal(store.mandate.lane(grok.id).value.caps.deals_per_day, null, "a rejected proposal changes nothing");
  const mine = (await call(grok.token, "/api/lane/proposals")).json.proposals;
  assert.deepEqual([mine[0].status, mine[0].note], ["rejected", "Keep it to 20 a day until August"], "the bot reads the owner's note");
  const m = await me(grok);
  assert.equal(m.lane_status.last_rejected.note, "Keep it to 20 a day until August");
  assert.match(m.prompt, /The owner rejected proposal .*Keep it to 20 a day/);
  assert.equal((await call(owner, `/api/lane-proposals/${p.json.id}/lock`, "POST", {})).status, 409);
});

test("amendments: a reason is required, only the parts sent change, a newer one replaces the old, and the history keeps all of it", async () => {
  await propose(tenders, { workspaces: ["harbor", "summit"], purpose: "Finds public tenders in AI governance and prepares go/no-go", allowed_actions: ["create_deal", "upload_prep"], routines: [{ kind: "tender_scan", label: "Portal scan", target: 1, days: [1, 2, 3, 4, 5] }] });
  await call(owner, `/api/lane-proposals/${(await pending()).proposals.find((x: any) => x.proposed_by.bot_name === "Grok Tenders").id}/lock`, "POST", {});
  assert.equal(store.mandate.lane(tenders.id).version, 1);

  assert.equal((await propose(tenders, { routines: [] })).status, 400, "an amendment without a reason is refused");
  assert.equal((await propose(tenders, { why: "x" }, "x".repeat(301))).status, 400, "a reason is a sentence, not an essay");
  assert.equal((await propose(tenders, store.mandate.lane(tenders.id).value as never, "Same again")).status, 400, "nothing changes, so nothing to decide");
  const first = await propose(tenders, { routines: [{ kind: "tender_scan", label: "Portal scan", target: 2, days: [1, 2, 3, 4, 5] }] }, "Two scans a day catches the evening publications");
  assert.equal(first.status, 201);
  const second = await propose(tenders, { routines: [{ kind: "tender_scan", label: "Portal scan", target: 3, days: [1, 2, 3, 4, 5] }] }, "Three scans, actually");
  const open = (await pending()).proposals.filter((x: any) => x.proposed_by.bot_name === "Grok Tenders");
  assert.deepEqual(open.map((x: any) => x.id), [second.json.id], "one pending lane proposal per bot");
  const diff = open[0].diff.find((d: any) => d.section === "Routines");
  assert.match(diff.removed[0], /1 per day/);
  assert.match(diff.added[0], /3 per day/);
  assert.equal(open[0].diff.some((d: any) => d.section === "Purpose"), false, "the purpose stays as locked");

  // the owner edits the lane directly while the amendment waits: the proposal is shown and locked merged onto his version, so nothing is reverted.
  await call(owner, `/api/bots/${tenders.id}/lane`, "PUT", { lane: { ...store.mandate.lane(tenders.id).value, why: "Edited by the owner" } });
  const stale = (await pending()).proposals.find((x: any) => x.id === second.json.id);
  assert.equal(stale.stale, true);
  assert.equal(stale.proposed.why, "Edited by the owner", "the card and the editor show the merge against the current lane");
  assert.deepEqual(stale.diff.map((d: any) => d.section), ["Routines"], "only the bot's change is a difference");
  const done = await call(owner, `/api/lane-proposals/${second.json.id}/lock`, "POST", {});
  assert.deepEqual([done.status, done.json.locked_version, done.json.edited], [200, 3, false]);
  assert.equal(store.mandate.lane(tenders.id).value.why, "Edited by the owner", "The owner's own edit survived");
  assert.equal(store.mandate.lane(tenders.id).value.routines[0].target, 3, "and the bot's change is in");

  const hist = (await call(owner, `/api/lane-proposals?bot=${tenders.id}`)).json.proposals;
  assert.deepEqual(hist.map((h: any) => [h.status, h.decided_by, h.result_version]), [["locked", "you", 3], ["rejected", "system", null], ["locked", "you", 1]], "newest first");
  assert.equal(hist[1].note, "Replaced by a newer proposal from the same bot.");
  assert.deepEqual([hist[0].reason, hist[0].proposed_by.bot_name], ["Three scans, actually", "Grok Tenders"]);
  assert.equal(hist[0].proposed, undefined, "a decided proposal lists its facts, not its body");
  assert.equal((await call(owner, `/api/lane-proposals/${hist[0].id}`)).json.proposed.routines[0].target, 3, "the detail still has it");
  assert.equal((await call(owner, `/api/lane-proposals/${hist[0].id}`)).json.edited, false);
});

test("the floor: a bot suggests, only the owner session accepts, a suggestion cannot touch what needs the owner, and no lane loosens the floor", async () => {
  const sug = await call(tenders.token, "/api/floor/proposals", "POST", { workspace: "harbor", floor: { no: [{ kind: "country", value: "Russia", reason: "Sanctions" }] }, reason: "We cannot invoice there" });
  assert.equal(sug.status, 201, JSON.stringify(sug.json));
  assert.equal(store.mandate.floor("harbor").version, 0, "the floor is unchanged until the owner accepts");
  assert.equal((await call(tenders.token, "/api/floor/proposals", "POST", { workspace: "harbor", floor: { no: [] } })).status, 400, "a reason is required, and there is nothing to change");
  assert.equal((await call(tenders.token, "/api/floor/proposals", "POST", { workspace: "harbor", floor: { needs_owner: [] }, reason: "Loosen it" })).status, 400, "what needs the owner is not suggestable");
  assert.equal((await call(tenders.token, "/api/floor/proposals", "POST", { workspace: "harbor", floor: { colour: "red" }, reason: "x y z" })).status, 400);
  assert.equal((await call(tenders.token, "/api/floor/proposals", "POST", { workspace: "mars", floor: { no: [] }, reason: "x y z" })).status, 400);
  assert.equal((await call(theirs.token, "/api/floor/proposals", "POST", { workspace: "harbor", floor: { intent: ["Only my pipeline"] }, reason: "Mine" })).status, 403, "only the workspace owner's bots may suggest");

  assert.equal((await call(other, `/api/lane-proposals/${sug.json.id}/lock`, "POST", {})).status, 404, "another person cannot accept it, or even see it");
  assert.equal((await call(other, "/api/lane-proposals")).json.proposals.length, 0);
  const view = (await call(owner, `/api/lane-proposals/${sug.json.id}`)).json;
  assert.deepEqual([view.kind, view.workspace, view.diff[0].section], ["floor", "harbor", "No"]);
  const lanePending = (await pending()).proposals.filter((x: any) => x.kind === "lane");
  assert.equal(lanePending.length, 0);

  // A lane proposal that says yes to what the floor rules out is refused when it is written and again when it is locked.
  const accepted = await call(owner, `/api/lane-proposals/${sug.json.id}/lock`, "POST", { note: "Agreed" });
  assert.deepEqual([accepted.status, accepted.json.locked_version], [200, 1]);
  const floor = (await call(owner, "/api/mandate/harbor")).json;
  assert.deepEqual([floor.version, floor.floor.no[0].value, floor.floor.needs_owner.includes("tender_submission"), floor.floor.needs_owner.includes("won_lost")], [1, "Russia", true, true]);
  assert.equal((await me(tenders)).floors.harbor.version, 1, "the bot reads the accepted floor");
  const loose = await propose(tenders, { yes: [{ kind: "country", values: ["Russia", "Sweden"] }] }, "Widen the market");
  assert.deepEqual([loose.status, /A lane can only narrow the floor/.test(loose.json.error)], [400, true]);

  const early = await propose(gart, { purpose: "Scouts Summit leads", allowed_actions: ["create_deal"], workspaces: ["summit"], yes: [{ kind: "country", values: ["Sweden"] }] });
  assert.equal(early.status, 201);
  const hard = await call(tenders.token, "/api/floor/proposals", "POST", { workspace: "harbor", floor: { no: [...floor.floor.no, { kind: "country", value: "Sweden", reason: "Out" }] }, reason: "Sweden is out too" });
  assert.equal((await call(owner, `/api/lane-proposals/${hard.json.id}/lock`, "POST", {})).status, 200);
  assert.equal((await call(owner, "/api/mandate/summit", "PUT", { floor: { ...(await call(owner, "/api/mandate/summit")).json.floor, no: [{ kind: "country", value: "Sweden", reason: "Out" }] } })).status, 200);
  const stuck = await call(owner, `/api/lane-proposals/${early.json.id}/lock`, "POST", {});
  assert.deepEqual([stuck.status, /A lane can only narrow the floor/.test(stuck.json.error)], [400, true], "locking checks the lane against today's floor");
  assert.equal((await call(owner, `/api/lane-proposals/${early.json.id}/reject`, "POST", { note: "Sweden is out now" })).status, 200);
});

test("the rota lists waiting proposals under Needs a person, the nav counts them, and the count goes down when they are decided", async () => {
  const p = await propose(grok, { why: "A better reason to exist" }, "Sharper why");
  assert.equal(p.status, 201);
  const rota = (await call(owner, "/api/rota")).json;
  assert.equal(rota.proposals.length, 1);
  assert.deepEqual([rota.proposals[0].bot.name, rota.proposals[0].reason, rota.proposals[0].href.startsWith("/mandate")], ["Grok Outreach", "Sharper why", true]);
  assert.equal((await call(owner, "/api/auth/me")).json.proposal_count, 1);
  assert.equal((await call(other, "/api/auth/me")).json.proposal_count, 0, "another person's count is theirs");
  setNavUser({ owner: false, name: "The owner" }, 0);
  setNavProposals(1);
  assert.match(topbar("rota", "harbor", ["harbor"]), /Mandate <span class="navbadge" aria-label="1 proposal waiting">1<\/span>/);
  setNavProposals(0);
  assert.ok(!topbar("rota", "harbor", ["harbor"]).includes("proposal waiting"));
  await call(owner, `/api/lane-proposals/${p.json.id}/reject`, "POST", { note: "No change" });
  assert.equal((await call(owner, "/api/auth/me")).json.proposal_count, 0);
  const page = await fetch(`${t.base}/mandate`);
  assert.equal(page.status, 200);
});

test("sibling visibility: a bot reads its siblings' locked lanes and the rota of the workspaces it is bound to, read-only", async () => {
  await propose(gart, { purpose: "Scouts Summit leads", allowed_actions: ["create_deal"], workspaces: ["summit"], routines: [{ kind: "deals_created", label: "Leads", target: 1, days: [1, 2, 3, 4, 5, 6, 7] }] });
  await call(owner, `/api/lane-proposals/${(await pending()).proposals[0].id}/lock`, "POST", {});
  // The two earlier floors are in place; this lane has no yes rules, so it locks.
  assert.equal(store.mandate.lane(gart.id).version, 1);
  await call(owner, `/api/bots/${tenders.id}/lane`, "PUT", { lane: { ...store.mandate.lane(tenders.id).value, workspaces: ["harbor"], routines: [{ kind: "deals_created", label: "Tender deals", target: 1, days: [1, 2, 3, 4, 5, 6, 7] }] } });

  assert.equal((await call(tenders.token, "/api/floor/proposals", "POST", { workspace: "summit", floor: { intent: ["x"] }, reason: "Out of its lane" })).status, 403, "Grok Tenders is bound to harbor only, so it cannot suggest for summit");
  const list = (await call(tenders.token, "/api/bots")).json;
  assert.deepEqual(list.you.name, "Grok Tenders");
  assert.deepEqual(list.bots.map((b: any) => b.name).sort(), ["Grok Outreach", "Summit Scout", "Unwritten"], "siblings only, not itself, not another person's bots");
  const scout = list.bots.find((b: any) => b.name === "Summit Scout");
  assert.deepEqual([scout.locked, scout.purpose, scout.workspaces, scout.allowed_actions], [true, "Scouts Summit leads", ["summit"], ["create_deal"]]);
  assert.deepEqual([list.bots.find((b: any) => b.name === "Unwritten").locked, list.bots.find((b: any) => b.name === "Unwritten").purpose], [false, ""], "a bot with no locked lane shows as such");
  assert.ok(!JSON.stringify(list).includes("kritt_") && !JSON.stringify(list).includes("token"), "no tokens");
  assert.ok(!JSON.stringify(list).includes("Their bot"));
  assert.deepEqual((await call(theirs.token, "/api/bots")).json.bots, [], "another person's bot has no siblings of ours");
  assert.deepEqual((await call(other, "/api/bots")).json.bots.map((b: any) => b.name), ["Their bot"]);

  // The rota: the bot's own workspaces, all of its owner's bots there.
  const a = await newDeal(tenders, "Harbor tender deal", "harbor");
  const g = await newDeal(gart, "Summit scouted deal", "summit");
  assert.equal(a.status, 201);
  assert.equal(g.status, 201, JSON.stringify(g.json));
  const harbor = await call(tenders.token, "/api/rota?ws=harbor");
  assert.equal(harbor.status, 200);
  assert.deepEqual(harbor.json.bots.map((b: any) => b.bot.name).sort(), ["Grok Outreach", "Grok Tenders"], "the other bots of this owner that work in harbor; not the summit scout, not the unwritten one");
  assert.equal(harbor.json.bots.find((b: any) => b.bot.name === "Grok Tenders").results.week.deals_created.count, 1);
  assert.ok(!JSON.stringify(harbor.json).includes(g.json.id), "work in another workspace stays out");
  assert.deepEqual(harbor.json.scope.workspaces, ["harbor"]);
  assert.equal(harbor.json.proposals, undefined, "waiting proposals are for the person");
  assert.equal((await call(tenders.token, "/api/rota?ws=summit")).status, 403, "bound to harbor only");
  assert.equal((await call(tenders.token, "/api/rota?ws=mars")).status, 400);
  const mine = (await call(gart.token, "/api/rota")).json;
  assert.deepEqual(mine.bots.map((b: any) => b.bot.name).sort(), ["Grok Outreach", "Summit Scout"], "no ws given: every workspace it is bound to");
  assert.ok(!JSON.stringify(mine).includes(a.json.id));
  assert.equal((await call(sib.token, "/api/rota")).status, 403, "a bot with no locked lane is bound to nothing, so it has no rota to read");
  assert.equal((await call(sib.token, "/api/rota?ws=harbor")).status, 403);

  // Read-only: deals owned by siblings are readable, and no sibling's lane, token or rota entry can be edited.
  assert.equal((await call(gart.token, "/api/crm/harbor/deals")).status, 403, "a bot bound to summit does not read harbor, even sibling deals");
  const sibDeals = (await call(tenders.token, "/api/crm/harbor/deals")).json.deals.map((d: any) => d.name);
  assert.ok(sibDeals.includes("Harbor tender deal"), "deals owned by sibling bots are visible");
  assert.equal((await call(gart.token, `/api/bots/${tenders.id}/lane`, "PUT", { lane: { workspaces: ["harbor", "summit"], purpose: "Hijack", allowed_actions: ["create_deal"] } })).status, 403);
  assert.equal(store.mandate.lane(tenders.id).value.purpose.startsWith("Finds public tenders"), true, "the sibling's lane is unchanged");
  assert.equal((await call(gart.token, `/api/lane-proposals/${(await call(owner, "/api/lane-proposals")).json.proposals[0]?.id ?? "x"}/lock`, "POST", {})).status, 403);
  assert.equal((await call(gart.token, "/api/bots", "POST", { name: "Clone" })).status, 403);
  assert.equal((await call(gart.token, `/api/bots/${tenders.id}`, "DELETE")).status, 403);
  assert.equal((await call(gart.token, `/api/bots/${tenders.id}/lane`, "GET")).status, 403, "the full lane page is the owner's; the summary is what a sibling gets");
});

test("cross-user isolation: another person's bots, lanes and proposals are invisible both ways", async () => {
  const theirP = await propose(theirs, { workspaces: ["harbor", "summit"], purpose: "Theirs alone", allowed_actions: ["create_deal"] });
  assert.equal(theirP.status, 201);
  assert.ok(!JSON.stringify((await call(owner, "/api/lane-proposals")).json).includes("Theirs alone"), "the owner does not see another person's proposals");
  assert.equal((await call(owner, `/api/lane-proposals/${theirP.json.id}`)).status, 404);
  assert.equal((await call(owner, `/api/lane-proposals/${theirP.json.id}/lock`, "POST", {})).status, 404);
  assert.equal((await call(owner, `/api/lane-proposals?bot=${theirs.id}`)).status, 404);
  const mine = await call(other, "/api/lane-proposals");
  assert.deepEqual(mine.json.proposals.map((p: any) => p.proposed_by.bot_name), ["Their bot"]);
  const lockedByThem = await call(other, `/api/lane-proposals/${theirP.json.id}/lock`, "POST", {});
  assert.equal(lockedByThem.status, 200, "a person locks their own bots' lanes");
  assert.ok(!JSON.stringify((await call(theirs.token, "/api/rota")).json).includes("Grok"));
  assert.equal((await call(theirs.token, `/api/bots/${grok.id}/lane`, "PUT", { lane: OUTREACH })).status, 403);
  assert.equal(store.mandate.lane(grok.id).value.purpose, OUTREACH.purpose);
});

test("a bot may send only so many proposals a day, and the pure helpers describe a lane line by line", async () => {
  let last = 0;
  for (let i = 0; i < 25 && last !== 429; i++) last = (await propose(sib, { purpose: `Try number ${i}`, allowed_actions: ["add_postit"] })).status;
  assert.equal(last, 429);
  assert.equal(store.laneProposals.pendingOfBot(sib.id).length, 1, "the loop left one pending proposal, not twenty");
  const before = laneSections(emptyLane());
  const after = laneSections(validateLane({ ...emptyLane(), purpose: "P", routines: [{ kind: "first_touch", label: "Mail", target: 3, days: [1, 2, 3] }] }));
  assert.deepEqual(diffSections(before, after).map((d) => d.section), ["Purpose", "Routines"]);
  assert.deepEqual(diffSections(floorSections(emptyFloor()), floorSections(emptyFloor())), []);
});

test("the proposals section shows the diff, escapes what a bot wrote, and offers lock, edit and reject", () => {
  const p: any = { id: "prop_1", kind: "lane", workspace: null, status: "pending", proposed_by: { bot_id: "b", bot_name: "Grok <b>" }, reason: "<img src=x onerror=alert(1)>", proposed_at: "2026-11-18T10:00:00Z", base_version: 1, current_version: 1, stale: false, diff: [{ section: "Routines", removed: ["Scan: 1 per day"], added: ["Scan: 3 per day"] }] };
  const html = pendingCard(p);
  assert.ok(!html.includes("<img") && !html.includes("Grok <b>"), "bot text is escaped");
  assert.match(html, /data-plock="prop_1"(?! disabled)/);
  assert.match(html, /data-pedit="prop_1"/);
  assert.match(html, /data-preject="prop_1"/);
  assert.match(html, /class="rm"[^>]*>.*Scan: 1 per day/);
  assert.match(html, /class="add"[^>]*>.*Scan: 3 per day/);
  assert.match(pendingCard({ ...p, stale: true }), /data-plock="prop_1" disabled/, "an out-of-date proposal cannot be locked as it is");
  assert.match(diffHtml([]), /Nothing differs/);
  const all = proposalsHtml([p], [{ ...p, status: "rejected", note: "Not now", edited: false, result_version: null }], null);
  assert.match(all, /1 waiting/);
  assert.match(all, /History of proposals \(1\)/);
  assert.match(proposalsHtml([], [], { id: "x" }), /You are editing a proposal/);
});

test("edit then lock never reverts a later change: the editor opens on the current version, a stale edit is refused, a floor keeps its current needs", async () => {
  const bot = await t.makeBot(owner, "Editor bot");
  await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { purpose: "Edits", allowed_actions: ["create_deal"], workspaces: ["harbor"] } });
  const lane = await propose(bot, { why: "Because" }, "Say why we exist");
  // the owner changes the lane after the proposal was written.
  await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { ...store.mandate.lane(bot.id).value, max_stage: "SCREENING", caps: { deals_per_day: 3 } } });
  const view = (await call(owner, `/api/lane-proposals/${lane.json.id}`)).json;
  assert.deepEqual([view.proposed.max_stage, view.proposed.caps.deals_per_day, view.proposed.why], ["SCREENING", 3, "Because"], "the editor opens merged onto the current lane");
  const stale = await call(owner, `/api/lane-proposals/${lane.json.id}/lock`, "POST", { lane: { ...view.proposed, workspaces: ["harbor", "summit"], purpose: "Edited purpose" }, base_version: view.base_version });
  assert.deepEqual([stale.status, /changed to version/.test(stale.json.error)], [409, true], "an edit started on an older version would revert later changes");
  assert.equal((await call(owner, `/api/lane-proposals/${lane.json.id}/lock`, "POST", { lane: view.proposed })).status, 409, "an edit with no base version is refused too");
  const ok = await call(owner, `/api/lane-proposals/${lane.json.id}/lock`, "POST", { lane: { ...view.proposed, workspaces: ["harbor", "summit"], purpose: "Edited purpose" }, base_version: view.current_version });
  assert.equal(ok.status, 200);
  const now = store.mandate.lane(bot.id).value;
  assert.deepEqual([now.purpose, now.max_stage, now.caps.deals_per_day, now.why], ["Edited purpose", "SCREENING", 3, "Because"]);

  // The floor: a suggestion lands on the floor as it is now, and what needs the owner always comes from the current version.
  const sug = await call(bot.token, "/api/floor/proposals", "POST", { workspace: "harbor", floor: { intent: ["Win public sector pilots"] }, reason: "Intent is empty" });
  assert.equal(sug.status, 201, JSON.stringify(sug.json));
  const f = (await call(owner, "/api/mandate/harbor")).json;
  await call(owner, "/api/mandate/harbor", "PUT", { floor: { ...f.floor, needs_owner: f.floor.needs_owner.filter((k: string) => k !== "price"), walk_away: [{ text: "No free work", reason: "Margin" }] } });
  const fv = (await call(owner, `/api/lane-proposals/${sug.json.id}`)).json;
  assert.ok(!fv.proposed.needs_owner.includes("price") && fv.proposed.walk_away[0].text === "No free work", "the floor suggestion is shown on the owner's newer floor");
  const tampered = await call(owner, `/api/lane-proposals/${sug.json.id}/lock`, "POST", { floor: { ...fv.proposed, needs_owner: ["price", "commitment", "tender_submission", "won_lost"] }, base_version: fv.current_version });
  assert.equal(tampered.status, 200);
  const after = store.mandate.floor("harbor").value;
  assert.deepEqual([after.needs_owner.includes("price"), after.intent[0].line, after.walk_away[0].text], [false, "Win public sector pilots", "No free work"], "needs_owner stayed as the current floor has it");
});

test("a double click, a lock racing a reject, and a bot replacing a proposal mid-decision leave one consistent outcome", async () => {
  const bot = await t.makeBot(owner, "Racer");
  await propose(bot, { workspaces: ["harbor", "summit"], purpose: "Races", allowed_actions: ["create_deal"] });
  const id1 = (await call(bot.token, "/api/lane/proposals")).json.proposals[0].id as string;
  const twice = await Promise.all([call(owner, `/api/lane-proposals/${id1}/lock`, "POST", {}), call(owner, `/api/lane-proposals/${id1}/lock`, "POST", {})]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [200, 409], "one lock wins");
  assert.equal(store.mandate.laneVersions(bot.id).length, 1, "a double click makes one version");

  const p2 = await propose(bot, { why: "Second" }, "Second thoughts");
  const race = await Promise.all([call(owner, `/api/lane-proposals/${p2.json.id}/lock`, "POST", {}), call(owner, `/api/lane-proposals/${p2.json.id}/reject`, "POST", { note: "Not now" })]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  const row = store.laneProposals.get(p2.json.id)!;
  assert.equal(store.mandate.laneVersions(bot.id).length, row.status === "locked" ? 2 : 1, "a saved lane always has a locked proposal, a rejected one has none");
  assert.equal(row.status === "locked" ? row.result_version : null, row.status === "locked" ? 2 : null);

  const p3 = await propose(bot, { why: "Third" }, "Third thoughts");
  const [lockedIt, replaced] = await Promise.all([call(owner, `/api/lane-proposals/${p3.json.id}/lock`, "POST", {}), propose(bot, { why: "Fourth" }, "Fourth thoughts")]);
  const old = store.laneProposals.get(p3.json.id)!;
  assert.equal(replaced.status, 201);
  assert.ok((lockedIt.status === 200 && old.status === "locked") || (lockedIt.status === 409 && old.status === "rejected" && old.decided_by === "system"), "locked, or closed by the newer one, never both");
  assert.equal(store.mandate.laneVersions(bot.id).length, 1 + (row.status === "locked" ? 1 : 0) + (old.status === "locked" ? 1 : 0));
});

test("an unlocked bot is bound to nothing: no rota, no floor suggestion; it can still propose its lane", async () => {
  const bot = await t.makeBot(owner, "Fresh bot");
  assert.equal((await call(bot.token, "/api/rota")).status, 403);
  assert.equal((await call(bot.token, "/api/rota?ws=harbor")).status, 403);
  const f = await call(bot.token, "/api/floor/proposals", "POST", { workspace: "harbor", floor: { intent: ["x"] }, reason: "Early thoughts" });
  assert.deepEqual([f.status, /Lane not locked yet/.test(f.json.error)], [403, true]);
  assert.equal((await propose(bot, { workspaces: ["harbor", "summit"], purpose: "Fresh", allowed_actions: ["add_postit"] })).status, 201);
});

test("retiring a bot closes its waiting proposals as rejected by the system, and the count and list leave it out", async () => {
  const bot = await t.makeBot(owner, "Short lived");
  await propose(bot, { workspaces: ["harbor", "summit"], purpose: "Short lived", allowed_actions: ["add_postit"] });
  const before = (await call(owner, "/api/lane-proposals?status=pending")).json;
  assert.ok(before.proposals.some((p: any) => p.proposed_by.bot_name === "Short lived"));
  const id = before.proposals.find((p: any) => p.proposed_by.bot_name === "Short lived").id as string;
  assert.equal((await call(owner, `/api/bots/${bot.id}`, "DELETE")).status, 200);
  const after = (await call(owner, "/api/lane-proposals?status=pending")).json;
  assert.ok(!after.proposals.some((p: any) => p.id === id));
  assert.equal(after.pending, before.pending - 1, "the badge leaves it out");
  const row = store.laneProposals.get(id)!;
  assert.deepEqual([row.status, row.decided_by, row.note], ["rejected", "system", "The bot was retired."]);
  assert.equal((await call(owner, `/api/lane-proposals/${id}/lock`, "POST", {})).status, 409, "nothing locks for a retired bot");
  assert.equal((await call(owner, "/api/rota")).json.proposals.some((p: any) => p.id === id), false);
  assert.equal((await call(owner, "/api/auth/me")).json.proposal_count, after.pending);
});
