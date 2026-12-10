// The rota and the activity reports: planned against completed by Oslo day, the states of a cell, observed against reported against
// unverified, results totals with their links, escalations and overdue post-its, and who may report and who may read.
import assert from "node:assert/strict";
import test from "node:test";
import type { ActivityRow } from "../src/activity-store.ts";
import { emptyLane, validateLane, osloDay, addWorkingDays, type Lane } from "../src/mandate.ts";
import { buildRota, rotaWindows, weekStart, type RotaOp } from "../src/rota.ts";
import { marks, cellText, linkLabel } from "../web/rota-model.js";
import { setup } from "./bot-fixture.ts";

// 2026-11-19 is a Thursday. The week is Monday the 16th to Sunday the 22nd.
const TODAY = "2026-11-19";
const lane = (routines: unknown[]): Lane => validateLane({ ...emptyLane(), workspaces: ["harbor", "summit"], purpose: "Finds tenders", routines });
const BOT = { id: "bot_1", name: "Grok Tenders", lane_version: 2 };
const op = (day: string, kind: string, extra: Partial<RotaOp> = {}): RotaOp => ({ bot_id: "bot_1", op: kind, record_type: "deal", record_id: `d-${day}-${Math.random().toString(36).slice(2, 6)}`, workspace: "harbor", created_at: `${day}T10:00:00.000Z`, after: null, undone: false, ...extra });
const act = (day: string, kind: string, refs: number, extra: Partial<ActivityRow> = {}): ActivityRow => ({ id: `a-${day}-${Math.random()}`, bot_id: "bot_1", at: `${day}T10:00:00.000Z`, kind, count: 1, refs, routine_id: null, workspace: null, deal_id: null, ...extra });
const rota = (routines: unknown[], ops: RotaOp[] = [], activity: ActivityRow[] = [], postits: any[] = []) => {
  const w = rotaWindows(TODAY, null, null);
  return buildRota({ today: TODAY, week_start: w.week_start, month_start: w.month_start, month_end: w.month_end, bots: [{ ...BOT, lane: lane(routines) }], ops, activity, postits });
};

test("the week runs Monday to Sunday and the month follows it", () => {
  assert.equal(weekStart("2026-11-22"), "2026-11-16", "a Sunday belongs to the week before it");
  assert.equal(weekStart("2026-11-16"), "2026-11-16");
  assert.deepEqual(rotaWindows(TODAY, null, null), { week_start: "2026-11-16", week_end: "2026-11-22", month: "2026-11", month_start: "2026-11-01", month_end: "2026-11-30" });
  assert.deepEqual(rotaWindows(TODAY, "2026-12-30", null).month_end, "2026-12-31");
  assert.equal(rotaWindows(TODAY, "2026-01-05", "2026-02").month_start, "2026-02-01", "a month can be chosen");
});

test("cells: planned against completed, in the states on target, short, missed, over cap, today and upcoming; unplanned days stay empty", () => {
  const routines = [{ kind: "first_touch", label: "First-touch emails", target: 20, days: [1, 2, 3, 4], cap: 25 }];
  const refs = (day: string, n: number) => act(day, "first_touch", 1, { count: n });
  const r = rota(routines, [], [refs("2026-11-16", 20), refs("2026-11-17", 12), refs("2026-11-18", 26), act("2026-11-19", "first_touch", 1, { count: 5 })]);
  const row = r.bots[0].routines[0];
  assert.deepEqual(row.cells.map((c) => c && c.state), ["on_target", "short", "over_cap", "pending", null, null, null], "Monday to Sunday; Friday to Sunday are not planned");
  assert.deepEqual(row.cells.map((c) => c && [c.planned, c.done]), [[20, 20], [20, 12], [20, 26], [20, 5], null, null, null]);
  assert.equal(row.cells[0]!.date, "2026-11-16");
  assert.equal(cellText(row.cells[1]!), "12 / 20");
  assert.deepEqual([row.week.planned, row.week.done], [80, 63]);
  const missed = rota(routines, [], []).bots[0].routines[0].cells.map((c) => c && c.state);
  assert.deepEqual(missed, ["missed", "missed", "missed", "pending", null, null, null]);
  const future = rotaWindows(TODAY, "2026-11-23", null);
  const next = buildRota({ today: TODAY, week_start: future.week_start, month_start: future.month_start, month_end: future.month_end, bots: [{ ...BOT, lane: lane(routines) }], ops: [], activity: [], postits: [] });
  assert.ok(next.bots[0].routines[0].cells.filter(Boolean).every((c) => c!.state === "upcoming"), "next week has not happened");
  const today = rota([{ kind: "first_touch", target: 3, days: [4] }], [], [act(TODAY, "first_touch", 1, { count: 3 })]).bots[0].routines[0].cells[3]!;
  assert.equal(today.state, "on_target", "today counts as met once it is met");
});

test("days are Oslo days: work done after 23:00 UTC belongs to the next Oslo day", () => {
  const routines = [{ kind: "deals_created", target: 1, days: [1, 2, 3, 4, 5] }];
  const ops = [op("2026-11-16", "create_deal", { created_at: "2026-11-17T23:30:00.000Z" }), op("2026-11-17", "create_deal", { created_at: "2026-11-17T22:30:00.000Z" })];
  const cells = rota(routines, ops).bots[0].routines[0].cells;
  assert.deepEqual([cells[0]!.done, cells[1]!.done, cells[2]!.done], [0, 1, 1], "22:30Z is Tuesday evening in Oslo, 23:30Z is already Wednesday");
  assert.equal(osloDay(Date.parse("2026-11-17T23:30:00Z")), "2026-11-18");
});

test("a weekly target is spread over the planned days", () => {
  const cells = rota([{ kind: "tender_scan", target: 5, period: "week", days: [1, 3, 5] }]).bots[0].routines[0].cells.filter(Boolean).map((c) => c!.planned);
  assert.deepEqual(cells, [2, 2, 1]);
});

test("observed, reported and unverified are kept apart; unverified never counts toward the target", () => {
  const routines = [{ id: "scan", kind: "tender_scan", label: "Scan", target: 2, days: [1, 2, 3, 4, 5] }, { id: "obs", kind: "postits_added", target: 1, days: [1, 2, 3, 4, 5] }, { id: "touch", kind: "first_touch", target: 4, days: [1] }, { id: "touch2", kind: "first_touch", target: 4, days: [2] }];
  const r = rota(routines, [op("2026-11-16", "add_postit", { record_type: "postit" }), op("2026-11-16", "add_postit", { record_type: "postit", undone: true })], [
    act("2026-11-16", "tender_scan", 2, { count: 1 }),
    act("2026-11-16", "tender_scan", 0, { count: 3 }),
    act("2026-11-16", "first_touch", 1, { count: 4, routine_id: "touch2" }),
    act("2026-11-16", "first_touch", 1, { count: 2 }),
  ]);
  const by = Object.fromEntries(r.bots[0].routines.map((x) => [x.id, x]));
  const mon = by.scan.cells[0]!;
  assert.deepEqual([mon.completed, mon.done, mon.state], [{ observed: 0, reported: 1, unverified: 3 }, 1, "short"], "three unverified do not make it on target");
  assert.deepEqual(marks(mon).map((m) => [m.kind, m.n]), [["reported", 1], ["unverified", 3]]);
  assert.deepEqual(by.obs.cells[0]!.completed, { observed: 1, reported: 0, unverified: 0 }, "an undone change is not counted");
  assert.equal(by.obs.source, "observed");
  assert.equal(by.scan.source, "reported");
  assert.equal(by.touch.cells[0]!.completed.reported, 2, "a report with no routine id goes to the first routine of its kind");
  assert.equal(by.touch2.cells[1]!.completed.reported, 0, "the report named its own routine, and that routine is planned for Tuesday");
  assert.equal(by.touch2.week.done, 4);
});

test("results totals for the week and the month, with the deals and cases behind them", () => {
  const stage = (day: string, id: string, to: string, extra: Partial<RotaOp> = {}) => op(day, "set_stage", { record_id: id, after: { stage: to }, ...extra });
  const ops = [
    op("2026-11-16", "create_deal", { record_id: "d1" }),
    op("2026-11-18", "create_deal", { record_id: "d2" }),
    op("2026-11-03", "create_deal", { record_id: "d0" }),
    stage("2026-11-17", "d1", "MEETING"),
    stage("2026-11-18", "d1", "PROPOSAL"),
    stage("2026-11-18", "d2", "MEETING", { undone: true }),
    stage("2026-11-19", "d1", "WON"),
    stage("2026-11-05", "d0", "LOST", { workspace: "summit" }),
    op("2026-11-17", "create_case", { record_type: "case", record_id: "c1" }),
    op("2026-11-17", "add_file", { record_type: "case", record_id: "c1" }),
    op("2026-11-18", "add_note", { record_type: "case", record_id: "c2" }),
    op("2026-11-24", "create_deal", { record_id: "late" }),
  ];
  const acts = [
    act("2026-11-17", "reply", 1, { count: 2, workspace: "harbor", deal_id: "11111111-1111-4111-8111-111111111111" }),
    act("2026-11-17", "reply", 0, { count: 1 }),
    act("2026-11-04", "meeting_booked", 1),
    act("2026-11-18", "first_touch", 3, { count: 10 }),
  ];
  const { week, month } = rota([], ops, acts).bots[0].results;
  assert.deepEqual([week.deals_created.count, week.moved_to_meeting.count, week.moved_to_proposal.count, week.won.count, week.lost.count, week.prep_delivered.count], [2, 1, 1, 1, 0, 2]);
  assert.deepEqual([month.deals_created.count, month.lost.count, month.won.count], [4, 1, 1], "the month holds the whole of November, the 24th included");
  assert.deepEqual(week.deals_created.links.map((l) => l.href), ["/case/harbor/d1", "/case/harbor/d2"]);
  assert.deepEqual(month.lost.links.map((l) => [l.ws, l.href]), [["summit", "/case/summit/d0"]]);
  assert.deepEqual(week.prep_delivered.links.map((l) => l.href), ["/prep/c1", "/prep/c2"]);
  assert.deepEqual([week.replies.reported, week.replies.unverified, week.meetings_booked.reported, month.meetings_booked.reported], [2, 1, 0, 1]);
  assert.equal(week.replies.links[0].href, "/case/harbor/11111111-1111-4111-8111-111111111111");
  assert.equal(linkLabel(week.deals_created.links[0], new Map([["d1", "Telvik pilot"]])), "Telvik pilot");
  assert.equal(linkLabel({ kind: "deal", id: "abcdef123456" } as any), "Deal abcdef12");
});

test("escalations and overdue post-its are grouped by bot", () => {
  const p = (id: string, text: string, due: string | null, bot = "bot_1") => ({ id, workspace: "harbor", opportunity_id: `deal-${id}`, text, due, bot_id: bot });
  const r = rota([], [], [], [p("1", "[Owner] Grok Tenders: Submitting a tender", "2026-11-23"), p("2", "[Owner] Grok Tenders: A price or fee", "2026-11-18"), p("3", "Call back", "2026-11-17"), p("4", "Future task", "2026-12-01"), p("5", "No date", null), p("6", "Other bot overdue", "2026-11-01", "bot_2")]).bots[0];
  assert.deepEqual(r.escalations.map((e) => [e.id, e.overdue]), [["1", false], ["2", true]]);
  assert.deepEqual(r.overdue.map((e) => e.id), ["3"], "only post-its past their day, and not the escalations again");
  assert.equal(r.overdue[0].href, "/case/harbor/deal-3");
});

// ---------- over HTTP ----------

const t = await setup();
const { call, store } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const other = await t.signUp("other@example.com");
const grok = await t.makeBot(owner, "Grok Outreach");
const quiet = await t.makeBot(other, "Other bot");

test("a bot reports activity with references; without them it counts as unverified; text and unknown fields are never kept", async () => {
  const lanePut = { lane: { workspaces: ["harbor", "summit"], purpose: "Sends first touches", allowed_actions: ["create_deal", "add_postit", "move_stage", "report_activity"], max_stage: "PROPOSAL", routines: [{ id: "mail", kind: "first_touch", label: "First-touch emails", target: 20, days: [1, 2, 3, 4, 5], cap: 25 }, { kind: "deals_created", label: "New deals", target: 1, days: [1, 2, 3, 4, 5] }] } };
  assert.equal((await call(owner, `/api/bots/${grok.id}/lane`, "PUT", lanePut)).status, 200);
  const withRefs = await call(grok.token, "/api/activity", "POST", { kind: "first_touch", count: 12, refs: ["gmail:18c1", "gmail:18c2", "gmail:18c1"], routine_id: "mail", body: "Dear Anna, this is the whole email text" });
  assert.deepEqual([withRefs.status, withRefs.json.counted_as], [201, "reported"]);
  const without = await call(grok.token, "/api/activity", "POST", { kind: "first_touch", count: 3 });
  assert.deepEqual([without.status, without.json.counted_as], [201, "unverified"]);
  assert.match(without.json.note, /unverified/);
  const rows = store.prepare("SELECT * FROM bot_activity WHERE bot_id = ?").all(grok.id) as any[];
  assert.equal(rows.length, 2);
  assert.deepEqual(JSON.parse(rows[0].refs_json), ["gmail:18c1", "gmail:18c2"], "references are de-duplicated");
  assert.ok(!JSON.stringify(rows).includes("whole email text"), "no text body is stored");
  for (const bad of [{ kind: "deals_created" }, { kind: "nonsense" }, { kind: "first_touch", count: 0 }, { kind: "first_touch", count: 1.5 }, { kind: "first_touch", refs: "x" }, { kind: "first_touch", refs: ["x".repeat(201)] }, { kind: "first_touch", routine_id: "nope" }, { kind: "tender_scan", routine_id: "mail" }, { kind: "reply", deal_id: "11111111-1111-4111-8111-111111111111" }, { kind: "reply", workspace: "mars" }]) {
    assert.equal((await call(grok.token, "/api/activity", "POST", bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call(owner, "/api/activity", "POST", { kind: "first_touch" })).status, 400, "a person does not report for a bot");
  assert.equal((await call("", "/api/activity", "POST", { kind: "first_touch" })).status, 401);
  await call(grok.token, "/api/activity", "POST", { kind: "reply", count: 2, refs: ["gmail:r1x9"], workspace: "harbor", deal_id: t.addDeal("harbor", "Replied deal") });
});

test("the rota: observed counts come from the change log by bot, reported from activity, and the owner alone reads it", async () => {
  const deal = await call(grok.token, "/api/crm/harbor/deals", "POST", { name: "Rota deal", stage: "NEW", company_name: "Harbor Co" });
  assert.equal(deal.status, 201);
  await call(grok.token, `/api/crm/harbor/deals/${deal.json.id}`, "PATCH", { stage: "MEETING", confirm: true });
  const late = await call(grok.token, `/api/crm/harbor/deals/${deal.json.id}/postits`, "POST", { text: "Chase the buyer", due: "2020-01-02" });
  assert.equal(late.status, 201);
  const own = await call(owner, "/api/crm/harbor/deals", "POST", { name: "Owner deal", stage: "NEW", company_name: "Harbor Co" });
  assert.equal(own.status, 201, "a person's own deal is not the bot's");

  const botRota = await call(grok.token, "/api/rota");
  assert.equal(botRota.status, 200, "a bot reads the rota of its owner's bots in the workspaces it is bound to (see tests/lane-drafts.test.ts)");
  assert.deepEqual(botRota.json.bots.map((b: any) => b.bot.name), ["Grok Outreach"]);
  assert.equal((await call("", "/api/rota")).status, 401);
  const r = (await call(owner, "/api/rota")).json;
  assert.equal(r.bots.length, 1);
  const bot = r.bots[0];
  assert.deepEqual([bot.bot.name, bot.lane.purpose, bot.lane.version], ["Grok Outreach", "Sends first touches", 1]);
  const mail = bot.routines.find((x: any) => x.id === "mail");
  const created = bot.routines.find((x: any) => x.kind === "deals_created");
  const todayIdx = r.week.days.findIndex((d: any) => d.date === r.today);
  assert.ok(todayIdx >= 0);
  const planned = (row: any) => row.cells[todayIdx];
  const weekend = todayIdx >= 5;
  if (!weekend) {
    assert.deepEqual(planned(created).completed, { observed: 1, reported: 0, unverified: 0 }, "one deal by the bot, not two");
    assert.deepEqual(planned(mail).completed, { observed: 0, reported: 12, unverified: 3 });
    assert.equal(planned(mail).state, "pending");
  }
  // The month shown is the month of the week's Monday. A deal created today is in the week, and in that month only when today is.
  const dealHref = `/case/harbor/${deal.json.id}`;
  const inWindow = (window: { from: string; to: string }) => r.today >= window.from && r.today <= window.to;
  assert.equal(bot.results.week.deals_created.links.some((link: { href: string }) => link.href === dealHref), inWindow(bot.results.week));
  assert.equal(bot.results.month.deals_created.links.some((link: { href: string }) => link.href === dealHref), inWindow(bot.results.month));
  assert.equal(bot.results.week.deals_created.links[0].href, `/case/harbor/${deal.json.id}`);
  assert.equal(bot.results.week.moved_to_meeting.count, 1);
  assert.deepEqual([bot.results.week.replies.reported, bot.results.week.replies.unverified], [2, 0]);
  assert.deepEqual(bot.overdue.map((e: any) => [e.text, e.due, e.overdue]), [["Chase the buyer", "2020-01-02", true]]);
  assert.equal(bot.escalations.length, 0);

  // A [Owner] escalation made by a check shows under the bot.
  const esc = await call(grok.token, "/api/mandate/check", "POST", { workspace: "harbor", action: "submit_tender", deal_id: deal.json.id });
  assert.equal(esc.json.decision, "needs_owner");
  const again = (await call(owner, "/api/rota")).json.bots[0];
  assert.deepEqual(again.escalations.map((e: any) => [e.text, e.due]), [["[Owner] Grok Outreach: Submitting a tender", addWorkingDays(osloDay(Date.now()), 2)]]);

  const lastWeek = (await call(owner, `/api/rota?week=${r.week.days[0].date.replace(/\d\d$/, "01")}`)).json;
  assert.equal(lastWeek.week.start <= lastWeek.week.days[0].date, true);
  assert.equal(lastWeek.bots[0].results.week.deals_created.count, 0, "a week with no work shows nothing");
});

test("cross-user isolation: another seller sees none of this person's bots, work or reports", async () => {
  const theirs = (await call(other, "/api/rota")).json;
  assert.deepEqual(theirs.bots.map((b: any) => b.bot.name), ["Other bot"]);
  assert.equal(theirs.bots[0].results.week.deals_created.count, 0);
  assert.ok(!JSON.stringify(theirs).includes("Rota deal") && !JSON.stringify(theirs).includes("Chase the buyer"));
  assert.equal((await call(quiet.token, "/api/rota")).status, 403, "a bot with no locked lane is bound to nothing");
  await call(other, `/api/bots/${quiet.id}/lane`, "PUT", { lane: { workspaces: ["harbor", "summit"], purpose: "Quiet", allowed_actions: ["add_postit"] } });
  const theirBot = (await call(quiet.token, "/api/rota")).json;
  assert.deepEqual(theirBot.bots.map((b: any) => b.bot.name), ["Other bot"], "a bot of another seller reads only that seller's bots");
  assert.ok(!JSON.stringify(theirBot).includes("Rota deal"));
  const own = store.prepare("SELECT COUNT(*) AS n FROM bot_activity WHERE bot_id = ?").get(quiet.id) as any;
  assert.equal(own.n, 0);
  assert.equal(store.activity.between([grok.id], "2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z").length, 3);
  assert.equal((await call(other, `/api/bots/${grok.id}/checks`)).status, 404);
});

test("the rota page is served and its model reads cells and links", async () => {
  const page = await fetch(`${t.base}/rota`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /\/rota\.js/);
  assert.deepEqual(marks({ completed: { observed: 2, reported: 0, unverified: 1 } }).map((m) => m.kind), ["observed", "unverified"]);
});

// ---------- review fixes ----------

test("a weekly routine compares the week with its cap, and work on an unplanned day shows as an extra mark with no target", () => {
  const weekly = rota([{ kind: "tender_scan", target: 3, period: "week", days: [1, 3, 5], cap: 4 }], [], [act("2026-11-16", "tender_scan", 1, { count: 3 }), act("2026-11-17", "tender_scan", 1, { count: 2 })]).bots[0].routines[0];
  assert.deepEqual(weekly.cells.map((c) => c && c.state), ["on_target", "extra", "missed", null, "upcoming", null, null], "no day is over a cap that belongs to the week");
  assert.equal(weekly.cells[1]!.planned, 0);
  assert.equal(cellText(weekly.cells[1]!), "2 extra");
  assert.deepEqual([weekly.week.done, weekly.week.planned, weekly.week.over_cap], [5, 3, true], "five against a weekly cap of four");
  const within = rota([{ kind: "tender_scan", target: 3, period: "week", days: [1, 3, 5], cap: 6 }], [], [act("2026-11-16", "tender_scan", 1, { count: 5 })]).bots[0].routines[0];
  assert.equal(within.week.over_cap, false);
  assert.equal(within.cells[0]!.state, "on_target", "five on a day planned for one is not over a weekly cap of six");
  const daily = rota([{ kind: "first_touch", target: 2, days: [1], cap: 3 }], [], [act("2026-11-16", "first_touch", 1, { count: 4 }), act("2026-11-17", "first_touch", 0, { count: 2 })]).bots[0].routines[0];
  assert.deepEqual(daily.cells.map((c) => c && c.state), ["over_cap", "extra", null, null, null, null, null]);
  assert.deepEqual(daily.cells[1]!.completed, { observed: 0, reported: 0, unverified: 2 }, "unverified work on an unplanned day shows too");
  assert.equal(daily.week.over_cap, false, "a daily cap is read day by day");
});

test("prep_uploaded counts only prep case writes, the same ones the results total counts", () => {
  const routines = [{ kind: "prep_uploaded", target: 1, days: [1, 2, 3, 4, 5] }];
  const ops = [op("2026-11-16", "add_file", { record_type: "case", record_id: "c1" }), op("2026-11-16", "add_note", { record_type: "case", record_id: "c1" }), op("2026-11-16", "create_case", { record_type: "case", record_id: "c2" }), op("2026-11-16", "add_file", { record_type: "deal", record_id: "d1" }), op("2026-11-16", "delete_file", { record_type: "case", record_id: "c1" })];
  const r = rota(routines, ops).bots[0];
  assert.equal(r.routines[0].cells[0]!.completed.observed, 3, "three prep writes on cases; the deal op and the delete are not prep");
  assert.equal(r.results.week.prep_delivered.count, 2, "two cases touched");
});

test("a bad week or month is a 400, not a 500", async () => {
  const s = await setup();
  try {
    const owner = await s.signUp("owner@example.com");
    for (const q of ["week=2026-02-31", "week=banana", "week=2026-13-01", "month=2026-13", "month=nope", "week=2026-11-1"]) assert.equal((await s.call(owner, `/api/rota?${q}`)).status, 400, q);
    assert.equal((await s.call(owner, "/api/rota?week=2026-11-18&month=2026-11")).status, 200);
  } finally {
    await s.close();
  }
});

test("POST /api/activity: report_activity must be in the lane, the workspace and deal must be the bot's, and a reference must look like one", async () => {
  const s = await setup();
  try {
    const owner = await s.signUp("owner@example.com");
    const bot = await s.makeBot(owner, "Reporter");
    const post = (body: unknown) => s.call(bot.token, "/api/activity", "POST", body);
    assert.equal((await post({ kind: "first_touch", refs: ["gmail:18c1f2a3"] })).status, 403, "no lane yet, so no report_activity");
    await s.call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { purpose: "Reports", workspaces: ["summit"], allowed_actions: ["report_activity"] } });
    const ok = await post({ kind: "first_touch", count: 3, refs: ["18c1f2a3b4c5d6e7", "https://mail.google.com/mail/u/0/#inbox/18c1", "/receipts/2026-11-18/send.json", "C:\\receipts\\send.json", "gmail:18c1f2a3", "free text about the email", "interesting"] });
    assert.deepEqual([ok.status, ok.json.counted_as, ok.json.refs_accepted, ok.json.refs_ignored], [201, "reported", 5, 2]);
    const loose = await post({ kind: "first_touch", count: 2, refs: ["sent them a nice note", "done"] });
    assert.deepEqual([loose.json.counted_as, loose.json.refs_accepted], ["unverified", 0], "free words are not a reference");
    assert.equal((await post({ kind: "reply", workspace: "harbor", deal_id: s.addDeal("harbor", "Wrong place") })).status, 403, "harbor is not this bot's workspace");
    assert.equal((await post({ kind: "reply", workspace: "summit", deal_id: "11111111-1111-4111-8111-111111111111" })).status, 404, "a deal that is not in the workspace");
    assert.equal((await post({ kind: "reply", workspace: "summit", deal_id: s.addDeal("summit", "Real deal"), refs: ["gmail:18c1f2a3"] })).status, 201);
  } finally {
    await s.close();
  }
});
