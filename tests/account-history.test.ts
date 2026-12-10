// The account history: one timeline of ended meetings (with goal and result), the steps logged on the deal and the workstream log, newest first,
// filterable by kind, read-only, behind the same wall as the deal. The merge and the page words are pure and tested without a server.
// Synthetic data only.
import assert from "node:assert/strict";
import test from "node:test";
import { changeEntry, eventEntry, HISTORY_MAX, meetingEntry, mergeHistory, type HistoryEntry } from "../src/account-history.ts";
import { ACCOUNT_UI } from "../src/i18n-account-work.ts";
import type { LiveRow } from "../src/live-store.ts";
import { entryHtml, entryText, filterEntries, historyHtml, safeHref } from "../web/case-history-model.js";
import { setup } from "./bot-fixture.ts";

// ---------- the merge ----------

const live = (o: Partial<LiveRow> = {}): LiveRow => ({ id: "lv_1", owner_id: "u", workspace: "harbor", opportunity_id: "d", deal_case_id: "dc", mode: "real", board_id: "b", rehearsal_id: null, prep_case_id: null, meeting_type: "delivery", slot_min: 30, goal: "Written yes to host the event", status: "ended", summary: { goal: { text: "Written yes to host the event", result: "met", line: "Yes, we will host.", by: "model" } }, created_at: "2026-12-01T09:00:00.000Z", ended_at: "2026-12-01T09:30:00.000Z", ...o });
const ev = (o: Record<string, unknown> = {}) => ({ event_id: "evt_1", ts: "2026-12-01T10:00:00.000Z", kind: "decision" as const, summary: "Agreed to host Supplier day", source: "https://example.com/mail/1", ...o });
const chg = (o: Record<string, unknown> = {}) => ({ id: "wc_1", workstream_id: "wk_1", at: "2026-12-01T11:00:00.000Z", kind: "status" as const, source: "manual", title: "Supplier day, Bergen", from_status: "idea", to_status: "agreed", summary: "x", meeting_id: null, bot_id: null, ...o });

test("a meeting entry carries its goal, its result and the line that met it; practice and running meetings are not history", () => {
  const e = meetingEntry(live())!;
  assert.deepEqual([e.kind, e.at, e.ref, e.label, e.goal, e.goal_result, e.goal_line], ["meeting", "2026-12-01T09:30:00.000Z", "lv_1", "delivery", "Written yes to host the event", "met", "Yes, we will host."]);
  assert.equal(e.href, "/case/harbor/d/live?mode=real&m=lv_1");
  assert.match(e.text, /^Meeting \(delivery\)\. Goal: Written yes to host the event\. Goal met: Yes, we will host\.$/);
  assert.equal(meetingEntry(live({ mode: "sim" })), null);
  assert.equal(meetingEntry(live({ status: "running", ended_at: null })), null);
  const noGoal = meetingEntry(live({ goal: null, summary: { practice: false } }))!;
  assert.deepEqual([noGoal.goal, noGoal.goal_result, noGoal.text], [null, null, "Meeting (delivery)"]);
  assert.equal(meetingEntry(live({ summary: null }))!.goal_result, null, "an ended meeting with no summary still shows its goal without a result");
  assert.equal(meetingEntry(live({ summary: { goal: { text: "x", result: "not_met", line: "", by: "rule" } } }))!.goal_line, null);
});

test("an event links to its source only when it is https; a change links to the Workstreams tab; the bot that made them is named", () => {
  assert.equal(eventEntry(ev(), "Scribe").href, "https://example.com/mail/1");
  for (const source of ["gmail:abc123", "C:/files/deck.pptx", "javascript:alert(1)", "http://example.com"]) assert.equal(eventEntry(ev({ source }), "").href, null, source);
  assert.equal(eventEntry(ev(), "Scribe").by, "Scribe");
  assert.equal(eventEntry(ev(), "Scribe").text, "Decision: Agreed to host Supplier day");
  const c = changeEntry(chg(), "Scribe");
  assert.deepEqual([c.kind, c.href, c.title, c.from_status, c.to_status, c.by], ["workstream", "#workstreams", "Supplier day, Bergen", "idea", "agreed", "Scribe"]);
});

test("the timeline is newest first across kinds, a tie never shuffles, a kind filter narrows it, an unknown kind is no filter, and it is capped", () => {
  const m = meetingEntry(live())!;
  const e = eventEntry(ev(), "");
  const c = changeEntry(chg(), "");
  assert.deepEqual(mergeHistory({ meetings: [m], events: [e], changes: [c] }).map((x) => x.kind), ["workstream", "event", "meeting"]);
  assert.deepEqual(mergeHistory({ meetings: [m], events: [e], changes: [c] }, { kind: "meeting" }).map((x) => x.kind), ["meeting"]);
  assert.deepEqual(mergeHistory({ meetings: [m], events: [e], changes: [c] }, { kind: "bogus" }).length, 3);
  assert.deepEqual(mergeHistory({ meetings: [m], events: [e], changes: [c] }, { kind: null }).length, 3);
  const same = "2026-12-05T10:00:00.000Z";
  const tie = [changeEntry(chg({ id: "wc_b", at: same }), ""), eventEntry(ev({ event_id: "evt_b", ts: same }), ""), changeEntry(chg({ id: "wc_a", at: same }), "")];
  assert.deepEqual(mergeHistory({ changes: tie }).map((x) => x.ref), ["evt_b", "wc_a", "wc_b"], "event before workstream, then by id");
  assert.deepEqual(mergeHistory({ changes: [...tie].reverse() }).map((x) => x.ref), ["evt_b", "wc_a", "wc_b"], "the same whatever order they arrive in");
  const many = Array.from({ length: HISTORY_MAX + 40 }, (_, i) => changeEntry(chg({ id: `wc_${String(i).padStart(4, "0")}`, at: `2026-11-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z` }), ""));
  assert.equal(mergeHistory({ changes: many }).length, HISTORY_MAX);
  assert.equal(mergeHistory({ changes: many }, { limit: 5 }).length, 5);
  assert.deepEqual(mergeHistory({}), []);
  const keys = Object.keys(m).sort();
  assert.deepEqual(keys, ["at", "by", "from_status", "goal", "goal_line", "goal_result", "href", "kind", "label", "ref", "text", "title", "to_status"], "no space id, owner id or creator in an entry");
});

const w = ACCOUNT_UI.en;
test("the page: one line each with the day, the kind, the words, the result chip and a link; the filter chips count and press; text is escaped; unsafe links are plain text", () => {
  const entries: HistoryEntry[] = mergeHistory({ meetings: [meetingEntry(live())!], events: [eventEntry(ev({ summary: "<b>x</b>" }), "Scribe")], changes: [changeEntry(chg(), ""), changeEntry(chg({ id: "wc_2", kind: "created", from_status: null, to_status: "idea", at: "2026-11-30T00:00:00.000Z" }), "")] });
  const html = historyHtml({ entries }, w);
  assert.equal((html.match(/class="hist-row"/g) ?? []).length, 4);
  assert.match(html, /2026-12-01<\/span> <span class="chip neutral">Meeting<\/span> <span class="hist-text"><a href="\/case\/harbor\/d\/live\?mode=real&amp;m=lv_1">Meeting \(delivery\)\. Goal: Written yes to host the event\. Goal met: Yes, we will host\.<\/a><\/span> <span class="chip ">Goal met<\/span>/);
  assert.match(html, /Supplier day, Bergen: Agreed|Supplier day, Bergen: Idea to Agreed/);
  assert.match(html, /Added: Supplier day, Bergen/);
  assert.match(html, /<a href="https:\/\/example.com\/mail\/1" target="_blank" rel="noopener noreferrer">Decision: &lt;b&gt;x&lt;\/b&gt;<\/a>/);
  assert.match(html, /by Scribe/);
  assert.match(html, /data-hist-filter="all" aria-pressed="true">All <span class="num">4<\/span>/);
  assert.match(html, /data-hist-filter="meeting" aria-pressed="false">Meetings <span class="num">1<\/span>/);
  assert.match(html, /data-hist-filter="workstream" aria-pressed="false">Workstreams <span class="num">2<\/span>/);
  const only = historyHtml({ entries }, w, "event");
  assert.equal((only.match(/class="hist-row"/g) ?? []).length, 1);
  assert.match(only, /data-hist-filter="event" aria-pressed="true"/);
  assert.equal(filterEntries(entries, "nonsense").length, 4);
  assert.match(historyHtml({ entries: [] }, w), /Nothing on record for this account yet/);
  assert.doesNotMatch(historyHtml({ entries: [] }, w), /hist-filters/);
  assert.doesNotMatch(entryHtml({ ...entries[0], href: "javascript:alert(1)" }, w), /<a /);
  assert.deepEqual(["/case/harbor/d/live?mode=real&m=lv_1", "#workstreams", "https://example.com/x", "javascript:x", "http://example.com", "//evil.example", "/api/live/1", ""].map(safeHref), ["/case/harbor/d/live?mode=real&m=lv_1", "#workstreams", "https://example.com/x", "", "", "", "", ""]);
  assert.match(entryText(meetingEntry(live({ summary: { goal: { text: "g", result: "partly", line: "Some of it.", by: "model" } } }))!, ACCOUNT_UI.nb), /^Møte \(leveranse\)\. Mål: Written yes to host the event\. Målet delvis nådd: Some of it\.$/);
  assert.match(entryText(changeEntry(chg(), ""), ACCOUNT_UI.nb), /^Supplier day, Bergen: Idé til Avtalt$/);
});

// ---------- over HTTP: the wall ----------

const t = await setup({ legacy: false, mcp: true });
const { call, store } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const a1 = await t.signUp("assoc-one@example.com");
const vw = await t.signUp("viewer@example.com");
const a2 = await t.signUp("assoc-two@example.com");
const gx = await t.signUp("summit-assoc@example.com");
const pa = await t.signUp("partner@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;
for (const e of ["assoc-one@example.com", "viewer@example.com", "assoc-two@example.com", "summit-assoc@example.com", "partner@example.com"]) store.database.prepare("UPDATE users SET oidc_sub = ? WHERE email = ?").run(`sub-${e}`, e);
type Json = Record<string, any>;
const mk = async (cookie: string, path: string, body: Json) => {
  const r = await call(cookie, path, "POST", body);
  assert.ok(r.status === 200 || r.status === 201, `${path}: ${r.status} ${r.text}`);
  return r.json as Json;
};
const spaceA = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Sales A", brand: "harbor" });
const spaceB = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Intern B", brand: "neutral" });
const spaceG = await mk(owner, "/api/spaces", { workspace: "summit", name: "Summit G" });
for (const [space, email, role] of [[spaceA, "assoc-one@example.com", "associate"], [spaceA, "viewer@example.com", "viewer"], [spaceB, "assoc-two@example.com", "associate"], [spaceG, "summit-assoc@example.com", "associate"]] as const) await mk(owner, `/api/spaces/${space.id}/members`, { email, role });
await mk(owner, "/api/workspaces/harbor/partners", { email: "partner@example.com" });
const DEAL = { A: t.addDeal("harbor", "Alpha Test deal"), B: t.addDeal("harbor", "Bravo Test deal"), G: t.addDeal("summit", "Gamma Test deal") };
store.spaces.placeDeal("harbor", DEAL.A, spaceA.id, ownerId);
store.spaces.placeDeal("harbor", DEAL.B, spaceB.id, ownerId);
store.spaces.placeDeal("summit", DEAL.G, spaceG.id, ownerId);
for (const d of [DEAL.A, DEAL.B]) store.dealCases.ensure(ownerId, { workspace: "harbor", opportunity_id: d, company_id: null, title: "Test deal" });
const url = (ws: string, deal: string, tail = "history") => `/api/crm/${ws}/deals/${deal}/${tail}`;

// A bot bound to space A logs a step on deal A (this is how the forge bot's steps reach a held associate).
const scribe = await t.makeBot(owner, "Space scribe");
assert.equal((await call(owner, `/api/bots/${scribe.id}/lane`, "PUT", { lane: { purpose: "Logs steps", why: "Case log", allowed_actions: ["report_activity", "propose_workstream"], workspaces: ["harbor"], space_id: spaceA.id, routines: [] } })).status, 200);
let rpc = 1;
async function tool(token: string, name: string, args: Json) {
  const res = await fetch(`${t.base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name, arguments: args } }) });
  const json = JSON.parse(await res.text()) as Json;
  return { refused: res.status >= 400 || Boolean(json.error) || Boolean(json.result?.isError), text: String(json.result?.content?.[0]?.text ?? JSON.stringify(json)) };
}
const logged = await tool(scribe.token, "report_activity", { type: "other", deal_id: DEAL.A, workspace: "harbor", event: { kind: "decision", summary: "Agreed to host Supplier day in January", source: "https://example.com/decision/1" } });
assert.equal(logged.refused, false, logged.text);

function say(boardId: string, lines: { speaker: string; text: string }[]) {
  const session = store.createSession(ownerId, boardId, "video");
  store.setConsent(ownerId, session.id, { checkbox: true });
  let at = 0;
  store.addSegments(ownerId, session.id, lines.map((l) => ({ speaker: l.speaker, start_ms: (at += 3000), end_ms: at + 2500, text: l.text, channel: l.speaker === "seller" ? "mic" : "tab" })));
}
await mk(owner, url("harbor", DEAL.A, "workstreams"), { title: "Supplier day, Bergen", kind: "event", status: "idea" });
const GOAL = "Written yes to host the peer event and a dated calendar";
const meeting = (await mk(owner, `/api/deal-cases/harbor/${DEAL.A}/live`, { mode: "real", meeting_type: "delivery", goal: GOAL })).meeting;
say(meeting.board_id, [{ speaker: "seller", text: "Will you host the peer event and send a dated calendar?" }, { speaker: "Maria Test", text: "Yes, we will host the peer event and send a written yes with a dated calendar." }]);
assert.equal((await call(owner, `/api/live/${meeting.id}/end`, "POST", {})).status, 200);
const wsRow = (await call(owner, url("harbor", DEAL.A, "workstreams"))).json.workstreams[0];
await call(owner, url("harbor", DEAL.A, `workstreams/${wsRow.id}`), "PATCH", { status: "agreed" });
// A practice-like row that is still running and another seller's data must not show: a second meeting left running.
await mk(owner, `/api/deal-cases/harbor/${DEAL.A}/live`, { mode: "real", new: true });

test("the owner reads the whole timeline: the workstream log, the step, the ended meeting with its goal and result; a running meeting is not in it", async () => {
  const r = await call(owner, url("harbor", DEAL.A));
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.kinds, ["meeting", "event", "workstream", "signal","research"]);
  const e = r.json.entries as Json[];
  const meetings = e.filter((x) => x.kind === "meeting");
  assert.equal(meetings.length, 1, "the second meeting is still running, so it is not history yet");
  assert.deepEqual([meetings[0].goal, meetings[0].goal_result, meetings[0].label], [GOAL, "met", "delivery"]);
  assert.match(meetings[0].goal_line, /^Yes, we will host the peer event/);
  assert.match(meetings[0].href, /^\/case\/harbor\/[\w-]+\/live\?mode=real&m=lv_/);
  const step = e.find((x) => x.kind === "event")!;
  assert.deepEqual([step.label, step.by, step.href], ["decision", "Space scribe", "https://example.com/decision/1"]);
  const log = e.filter((x) => x.kind === "workstream");
  assert.deepEqual(log.map((x) => [x.label, x.to_status]), [["status", "agreed"], ["created", "idea"]], "newest first");
  for (let i = 1; i < e.length; i++) assert.ok(e[i - 1].at >= e[i].at, "newest first across kinds");
  assert.doesNotMatch(r.text, /space_id|spc-|owner_id|created_by|usr_/, "no space or account id anywhere");
  assert.deepEqual((await call(owner, url("harbor", DEAL.A) + "?kind=meeting")).json.entries.map((x: Json) => x.kind), ["meeting"]);
  assert.deepEqual((await call(owner, url("harbor", DEAL.A) + "?kind=workstream")).json.entries.map((x: Json) => x.kind), ["workstream", "workstream"]);
  assert.equal((await call(owner, url("harbor", DEAL.A) + "?kind=bogus")).json.entries.length, e.length, "an unknown kind is no filter");
  assert.equal((await call("", url("harbor", DEAL.A))).status, 401);
  assert.equal((await call(owner, url("harbor", "not-an-id"))).status, 400);
  assert.equal((await call(owner, url("nowhere", DEAL.A))).status, 400);
  assert.equal((await call(owner, url("summit", DEAL.A))).json.entries.length, 0, "the other workspace holds nothing under this deal id");
  assert.equal((await call(owner, url("harbor", DEAL.B))).json.entries.length, 0, "an account with no history says so");
});

test("a held associate reads the history of their space (the owner's meetings, the space bot's steps, the log); another space, another workspace and a stranger are 404", async () => {
  const mine = await call(a1, url("harbor", DEAL.A));
  assert.equal(mine.status, 200);
  assert.deepEqual([...new Set((mine.json.entries as Json[]).map((x) => x.kind))].sort(), ["event", "meeting", "workstream"]);
  assert.equal((await call(a1, url("harbor", DEAL.B))).status, 404);
  assert.equal((await call(a1, url("summit", DEAL.G))).status, 404);
  assert.equal((await call(a2, url("harbor", DEAL.A))).status, 404);
  assert.equal((await call(gx, url("harbor", DEAL.A))).status, 404);
  assert.equal((await call(gx, url("summit", DEAL.A))).status, 404, "a deal id read through the workspace the person works in is in no space they hold");
  assert.equal((await call(vw, url("harbor", DEAL.A))).status, 200, "a viewer reads");
  assert.equal((await call(vw, url("harbor", DEAL.A), "POST", {})).status, 404, "and there is nothing to write: the route is read-only");
  assert.equal((await call(owner, url("harbor", DEAL.A), "POST", {})).status, 404);
  assert.equal((await call(owner, url("harbor", DEAL.A), "PATCH", {})).status, 404);
  assert.equal((await call(owner, url("harbor", DEAL.A), "DELETE")).status, 404);
});

test("a partner reads every space of the workspace and no other workspace; the same entries the owner sees for a space's steps", async () => {
  assert.equal((await call(pa, url("harbor", DEAL.A))).status, 200);
  assert.equal((await call(pa, url("harbor", DEAL.B))).status, 200);
  assert.equal((await call(pa, url("summit", DEAL.G))).status, 404);
  const p = (await call(pa, url("harbor", DEAL.A))).json.entries as Json[];
  const o = (await call(owner, url("harbor", DEAL.A))).json.entries as Json[];
  assert.deepEqual(p.map((x) => x.ref), o.map((x) => x.ref), "held callers and partners see what the deal shows them, nothing more");
});

test("a bot reads the workstream log only, inside its lane; no steps, no meetings; a bot of another workspace is refused", async () => {
  const r = await call(scribe.token, url("harbor", DEAL.A));
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([...new Set((r.json.entries as Json[]).map((x) => x.kind))], ["workstream"]);
  assert.doesNotMatch(r.text, /space_id|spc-|Supplier day in January|Yes, we will host/);
  assert.equal((await call(scribe.token, url("harbor", DEAL.B))).status, 404, "a bot bound to a space reaches that space only");
  assert.equal((await call(scribe.token, url("summit", DEAL.G))).status, 403);
  const other = await t.makeBot(owner, "Summit only");
  assert.equal((await call(owner, `/api/bots/${other.id}/lane`, "PUT", { lane: { purpose: "x", why: "y", allowed_actions: ["report_activity"], workspaces: ["summit"], routines: [] } })).status, 200);
  assert.equal((await call(other.token, url("harbor", DEAL.A))).status, 403, "outside its lane's workspaces");
  const unlocked = await t.makeBot(owner, "Unlocked");
  assert.equal((await call(unlocked.token, url("harbor", DEAL.A))).status, 403, "a bot with no locked lane is bound to nothing");
});
