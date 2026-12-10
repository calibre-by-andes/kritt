// The top line of the Case page: the next meeting and its goal, and the next workstream due. The words are pure; the data is what the case read and the
// workstreams read already return (the running meeting's goal, the next due workstream). Synthetic data only.
import assert from "node:assert/strict";
import test from "node:test";
import { ACCOUNT_UI } from "../src/i18n-account-work.ts";
import { nextDueOf, nextMeeting, toplineHtml } from "../web/case-topline-model.js";
import { setup } from "./bot-fixture.ts";

const w = ACCOUNT_UI.en;
const running = (o: Record<string, unknown> = {}) => ({ id: "lv_1", status: "running", url: "/case/harbor/d/live?mode=real&m=lv_1", goal: "Written yes to host the event", ...o });
const caseOf = (...live: (Record<string, unknown> | null)[]) => ({ meetings: live.map((l) => ({ live: l })) });
const crmOf = (latest: Record<string, unknown> | null, deal: Record<string, unknown> = {}) => ({ next_steps: { latest }, deal });

test("the next meeting is the one open now, with its goal; else the next step recorded on the deal, with its day; else nothing", () => {
  assert.deepEqual(nextMeeting(caseOf(running()), crmOf({ text: "Send the deck", date: "2026-12-10" })), { kind: "open", url: "/case/harbor/d/live?mode=real&m=lv_1", goal: "Written yes to host the event", text: "", date: "" }, "an open meeting comes before a step");
  assert.deepEqual(nextMeeting(caseOf({ ...running(), status: "ended" }), crmOf({ text: "Supplier day kickoff", date: "2026-12-10" })), { kind: "step", url: "", goal: "", text: "Supplier day kickoff", date: "2026-12-10" }, "an ended meeting is not the next one");
  assert.equal(nextMeeting(caseOf(null), crmOf(null, { crm_next_step: "Call Maria", crm_next_step_date: "2026-12-12" }))!.text, "Call Maria", "Twenty's own next step when the meetings name none");
  assert.equal(nextMeeting(caseOf(null), crmOf({ text: "Call", by: "2026-12-12" }))!.date, "2026-12-12", "a day the step carries");
  assert.equal(nextMeeting(caseOf(null), crmOf({ text: "Call", date: "next week" }))!.date, "", "only a real day is shown as a day");
  assert.equal(nextMeeting(caseOf(null), crmOf(null)), null);
  assert.equal(nextMeeting(null, null), null);
  assert.equal(nextMeeting({ meetings: [] }, crmOf({ text: "   " })), null);
  assert.equal(nextMeeting(caseOf(running({ goal: null })), null)!.goal, "", "an open meeting with no goal");
});

test("the next due workstream is the server's next_due when it is open and has a real day", () => {
  assert.equal(nextDueOf({ next_due: { title: "Intro", status: "agreed", due: "2026-12-05" } }).title, "Intro");
  assert.equal(nextDueOf({ next_due: { title: "Old", status: "done", due: "2026-12-05" } }), null);
  assert.equal(nextDueOf({ next_due: { title: "Soon", status: "agreed", due: "soon" } }), null);
  assert.equal(nextDueOf({ next_due: null }), null);
  assert.equal(nextDueOf(null), null);
});

test("the line says where the open meeting is and what its goal is, or the next step; and the next workstream due, marking one already past; both halves always say something", () => {
  const due = { title: "Introduction to the CFO", status: "agreed", due: "2026-12-05" };
  const open = toplineHtml({ next: nextMeeting(caseOf(running()), null), due }, w, "2026-12-02");
  assert.match(open, /Meeting open now<\/span> <a href="\/case\/harbor\/d\/live\?mode=real&amp;m=lv_1">Resume<\/a> · <span class="tl-k">Goal<\/span> Written yes to host the event/);
  assert.match(open, /Next due<\/span> <a href="#workstreams">Introduction to the CFO<\/a> <span class="num ">on 2026-12-05<\/span>/);
  assert.match(toplineHtml({ next: nextMeeting(caseOf(running()), null), due }, w, "2026-12-09"), /on 2026-12-05 \(overdue\)/);
  assert.match(toplineHtml({ next: nextMeeting(caseOf(running({ goal: null })), null), due: null }, w), /Goal<\/span> <span class="hint">No goal set: write one when you start the meeting<\/span>/);
  const step = toplineHtml({ next: nextMeeting(caseOf(null), crmOf({ text: "Supplier day kickoff", date: "2026-12-10" })), due: null }, w);
  assert.match(step, /Next<\/span> Supplier day kickoff <span class="num">on 2026-12-10<\/span>/);
  assert.match(step, /No workstream is due/);
  const none = toplineHtml({ next: null, due: null }, w);
  assert.match(none, /No next meeting or step recorded/);
  assert.match(none, /No workstream is due/);
  assert.match(toplineHtml({ next: { kind: "step", url: "", goal: "", text: "<img onerror=x>", date: "" }, due: { ...due, title: "<b>x</b>" } }, w), /&lt;img onerror=x&gt;[\s\S]*&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(toplineHtml({ next: null, due }, ACCOUNT_UI.nb, "2026-12-02"), /Neste frist<\/span>/);
});

// ---------- the data the line reads ----------

const t = await setup({ legacy: true });
const { call, store } = t;
test.after(() => t.close());
type Json = Record<string, any>;
const seller = await t.signUp("seller@example.com");
const sellerId = store.userByEmail("seller@example.com")!.id;
const D = t.addDeal("summit", "Fjord Test deal");
store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: D, company_id: null, title: "Fjord Test deal" });

test("the case read carries the running meeting's goal; the workstreams read names the next due one, skipping undated, done and dropped work", async () => {
  const goal = "Written yes to host the event and a dated calendar";
  const made = (await call(seller, `/api/deal-cases/summit/${D}/live`, "POST", { mode: "real", meeting_type: "delivery", goal })).json as Json;
  const read = (await call(seller, `/api/deal-cases/summit/${D}`)).json as Json;
  assert.equal(read.meetings.find((m: Json) => m.live?.id === made.meeting.id)?.live.goal, goal);
  assert.deepEqual(nextMeeting(read, null)!.goal, goal);
  const url = `/api/crm/summit/deals/${D}/workstreams`;
  const add = (b: Json) => call(seller, url, "POST", { kind: "event", status: "agreed", ...b });
  await add({ title: "No date" });
  await add({ title: "Later", due: "2027-02-01" });
  await add({ title: "Soonest", due: "2026-12-05" });
  await add({ title: "Finished", due: "2026-11-01", status: "done" });
  await add({ title: "Dropped", due: "2026-11-02", status: "dropped" });
  const list = (await call(seller, url)).json as Json;
  assert.equal(list.next_due.title, "Soonest");
  assert.equal(list.open_count, 3);
  assert.equal(nextDueOf(list).title, "Soonest");
  await call(seller, `${url}/${list.next_due.id}`, "PATCH", { status: "done" });
  assert.equal(((await call(seller, url)).json as Json).next_due.title, "Later", "done work leaves the line");
  await call(seller, `/api/live/${made.meeting.id}/end`, "POST", {});
  const after = (await call(seller, `/api/deal-cases/summit/${D}`)).json as Json;
  assert.equal(nextMeeting(after, null), null, "an ended meeting is no longer the next one");
});

test("the page draws the line above the tabs and keeps it current when the workstreams load", async () => {
  const { readFileSync } = await import("node:fs");
  const { default: path } = await import("node:path");
  const web = path.resolve(import.meta.dirname, "..", "web");
  const page = readFileSync(path.join(web, "case.js"), "utf8");
  assert.match(page, /id="case-topline"/);
  assert.match(page, /toplineHtml\(\{ next: nextMeeting\(d, crm\), due: null \}/);
  assert.match(page, /nextDueOf\(data\)/);
});
