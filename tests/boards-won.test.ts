// Won stage (board, triage, deal page), the Twenty sync wording, and the Boards summary (shape, one read per workspace, no cross-workspace reads).
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { BOARD_STAGES, isClosedStage, isTriageStage, meetingCounts } from "../src/deals.ts";
import { boardState, lastSession, LIVE_WINDOW_MS } from "../src/boards-summary.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { filterRows, linkText, meetingText, rowHtml, statusChip, type SummaryRow } from "../web/boards-list.js";
import { syncText } from "../web/deals-sync.js";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-won-")), name);
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
type Conn = { url: string; key: string };
const env = (db: string, on: { harbor?: Conn; summit?: Conn } = { harbor, summit }) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000",
  KRITT_TWENTY_URL_HARBOR: on.harbor?.url ?? "", KRITT_TWENTY_KEY_HARBOR: on.harbor?.key ?? "", KRITT_TWENTY_URL_SUMMIT: on.summit?.url ?? "", KRITT_TWENTY_KEY_SUMMIT: on.summit?.key ?? "",
});
const app = createApp(loadConfig(env(tmp("w.sqlite"))));
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await harbor.close(); await summit.close(); });

async function signUp(email: string, at = base) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${at}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${at}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${at}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, p: string, method = "GET", body?: unknown, at = base) {
  const r = await fetch(at + p, { method, headers: { cookie, ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

// ---- seed ----
const gNorthwind = randomUUID(), gTele = randomUUID(), aCo = randomUUID(), aCoOnly = randomUUID();
const gRenew = randomUUID(), gWon = randomUUID(), gLost = randomUUID(), gCust = randomUUID(), gNew = randomUUID(), aDeal = randomUUID();
const deal = (id: string, name: string, stage: string, companyId: string | null, extra: Record<string, unknown> = {}) => ({ id, name, stage, amount: { amountMicros: 50_000_000_000, currencyCode: "NOK" }, closeDate: null, companyId, ...extra });
summit.data.companies.push({ id: gNorthwind, name: "Northwind" }, { id: gTele, name: "Telvik" });
summit.data.opportunities.push(
  deal(gRenew, "Renewal 2027", "MEETING", gNorthwind, { nextStep: "Send the pack", nextStepDate: "2026-12-01" }), deal(gWon, "Telvik pilot", "WON", gTele),
  deal(gLost, "Old Telvik", "LOST", gTele), deal(gCust, "Northwind customer", "CUSTOMER", gNorthwind), deal(gNew, "Fresh lead", "NEW", gNorthwind),
);
harbor.data.companies.push({ id: aCo, name: "Harbor Client AS" }, { id: aCoOnly, name: "Company Only AS" });
harbor.data.opportunities.push(deal(aDeal, "Harbor pilot", "PROPOSAL", aCo));
const note = (title: string, markdown: string) => ({ id: randomUUID(), createdAt: "2026-11-01T10:00:00.000Z", title, bodyV2: { markdown } });
const nSent = note("Kritt: Board one (2026-10-01)", "# Meeting note\n- Date: 2026-10-01\n");
const nTwentyOnly = note("Kritt: typed in Twenty (2026-09-01)", "# Meeting note\n- Date: 2026-09-01\n");
summit.data.notes.push(nSent, nTwentyOnly);
summit.data.noteTargets.push({ id: randomUUID(), noteId: nSent.id, targetOpportunityId: gRenew }, { id: randomUUID(), noteId: nTwentyOnly.id, targetOpportunityId: gRenew });

const seller = await signUp("won@example.com");
const other = await signUp("someone-else@example.com");

async function board(cookie: string, alias: string, link: { ws: string; company: string; opp: string | null } | null, held: string | null) {
  const b = (await call(cookie, "/api/boards", "POST", { opportunity_name: alias, language: "en" })).json;
  if (held) {
    const s = (await call(cookie, `/api/boards/${b.id}/sessions`, "POST", { kind: "upload" })).json;
    await call(cookie, `/api/sessions/${s.id}/consent`, "POST", { checkbox: true });
    app.store.setSessionTimes(s.id, `${held}T10:00:00.000Z`, `${held}T10:45:00.000Z`);
    b.sessionId = s.id;
  }
  if (link) app.store.setCrmLink(b.id, { workspace: link.ws, company_id: link.company, opportunity_id: link.opp });
  return b as { id: string; sessionId?: string };
}
const bSent = await board(seller, "Alias Sent", { ws: "summit", company: gNorthwind, opp: gRenew }, "2026-10-01");
await board(seller, "Alias Not Sent", { ws: "summit", company: gNorthwind, opp: gRenew }, "2026-11-05");
await board(seller, "Alias Draft", { ws: "summit", company: gTele, opp: gWon }, null);
await board(seller, "Alias Harbor", { ws: "harbor", company: aCo, opp: aDeal }, "2026-11-10");
await board(seller, "Alias Company Only", { ws: "harbor", company: aCoOnly, opp: null }, "2026-09-09");
await board(seller, "Alias Unlinked", null, "2026-08-08");
const bTheirs = await board(other, "Alias Theirs", { ws: "summit", company: gNorthwind, opp: gRenew }, "2026-11-12");
app.store.saveCrmNote(bSent.id, bSent.sessionId!, "summit", nSent.id);

const stage = (id: string) => summit.data.opportunities.find((o) => o.id === id)!.stage;
const apply = (changes: unknown[], confirm?: boolean, ws = "summit") => call(seller, `/api/crm/${ws}/deals/triage/apply`, "POST", { changes, confirm });

// ---- 1. Won ----

test("stage helpers: WON and LOST are closed, CUSTOMER is open but not triaged, and the deal page offers WON", () => {
  assert.deepEqual(BOARD_STAGES, ["NEW", "SCREENING", "MEETING", "PROPOSAL", "CUSTOMER", "WON"]);
  assert.equal(isClosedStage("WON") && isClosedStage("LOST"), true);
  assert.equal(isClosedStage("CUSTOMER") || isClosedStage("MEETING") || isClosedStage(null), false);
  assert.deepEqual(["NEW", "MEETING", "CUSTOMER", "WON", "LOST", null].map(isTriageStage), [true, true, false, false, false, true]);
});

test("board: WON deals come back with their stage and the stage list includes WON; the deal page offers it", async () => {
  const b = await call(seller, "/api/crm/summit/deals");
  assert.ok(b.json.stages.includes("WON"));
  assert.equal(b.json.deals.find((d: any) => d.id === gWon).stage, "WON");
  assert.equal(b.json.deals.find((d: any) => d.id === gCust).stage, "CUSTOMER", "CUSTOMER stays as it was");
  const d = await call(seller, `/api/crm/summit/deals/${gRenew}`);
  assert.ok(d.json.deal.stages.includes("WON"));
});

test("triage: Won and Lost are closed and leave the list; Won needs the one batch confirm and writes WON", async () => {
  const list = await call(seller, "/api/crm/summit/deals/triage");
  assert.deepEqual(list.json.deals.map((d: any) => d.name).sort(), ["Fresh lead", "Renewal 2027"], "WON, LOST and CUSTOMER are not triaged");
  summit.reset();
  const ask = await apply([{ id: gNew, action: "won" }]);
  assert.equal(ask.status, 409);
  assert.deepEqual([ask.json.would.won, ask.json.would.lost], [1, 0]);
  assert.equal(summit.writes().length, 0);
  const done = await apply([{ id: gNew, action: "won" }, { id: gRenew, action: "lost" }], true);
  assert.equal(done.json.applied, 2);
  assert.deepEqual([stage(gNew), stage(gRenew)], ["WON", "LOST"]);
  assert.equal(summit.writes().length, 2);
  const after = await call(seller, "/api/crm/summit/deals/triage");
  assert.equal(after.json.deals.length, 0, "both left triage");
  summit.reset();
  const back = await apply(done.json.results.map((r: any) => ({ id: r.id, action: "restore", stage: r.from })));
  assert.equal(back.json.applied, 2, "restore needs no confirm and works from WON as well as LOST");
  assert.deepEqual([stage(gNew), stage(gRenew)], ["NEW", "MEETING"]);
  assert.equal((await apply([{ id: gNew, action: "restore", stage: "WON" }])).status, 400, "restore cannot target a closed stage");
});

test("triage refusals around Won: customer deals, an already Won deal, live or lost on a closed deal, restore of an open deal", async () => {
  summit.reset();
  const a = await apply([{ id: gCust, action: "won" }, { id: gWon, action: "won" }], true);
  assert.deepEqual(a.json.results.map((r: any) => r.ok), [false, false]);
  assert.match(a.json.results[0].error, /Customer/);
  assert.match(a.json.results[1].error, /already Won/);
  const b = await apply([{ id: gWon, action: "lost" }, { id: gLost, action: "won" }], true);
  assert.match(b.json.results[0].error, /Won; restore it first/);
  assert.match(b.json.results[1].error, /Lost; restore it first/);
  const c = await apply([{ id: gWon, action: "live", next_step: "x" }, { id: gNew, action: "restore", stage: "NEW" }], true);
  assert.deepEqual(c.json.results.map((r: any) => r.ok), [false, false]);
  assert.equal(summit.writes().length, 0);
  assert.equal(stage(gWon), "WON");
});

test("stage change on the deal page can set WON, after a confirm", async () => {
  const ask = await call(seller, `/api/crm/summit/deals/${gNew}`, "PATCH", { stage: "WON" });
  assert.equal(ask.status, 409);
  const go = await call(seller, `/api/crm/summit/deals/${gNew}`, "PATCH", { stage: "WON", confirm: true });
  assert.equal(go.status, 200);
  assert.equal(stage(gNew), "WON");
  await call(seller, `/api/crm/summit/deals/${gNew}`, "PATCH", { stage: "NEW", confirm: true });
  assert.equal(stage(gNew), "NEW");
});

test("web: the Won column, stage label, and triage key and button exist", () => {
  const read = (n: string) => readFileSync(path.join(web, n), "utf8");
  assert.match(read("deals.js"), /const CLOSED = \["WON", "LOST"\]/);
  assert.match(read("deals-util.js"), /WON: "Won"/);
  assert.match(read("deals-triage.js"), /w: "won"/);
  assert.match(read("deals-triage.js"), /data-act="won" class="b-won"/);
  assert.match(read("deals.css"), /\.closedstack/);
});

// ---- 2. Twenty sync wording ----

test("syncText: every case in the brief", () => {
  const held = (sent: boolean) => ({ held: true, sent });
  assert.equal(syncText(meetingCounts([], 0)), "No meetings");
  assert.equal(syncText(meetingCounts([held(true), held(true), held(true), held(true)], 0)), "4 meetings · all saved to Twenty");
  assert.equal(syncText(meetingCounts([held(true), held(true), held(true), held(false)], 0)), "4 meetings · 3 saved to Twenty, 1 not sent (Send to CRM)");
  assert.equal(syncText(meetingCounts([held(true)], 0)), "1 meeting · all saved to Twenty");
  assert.equal(syncText(meetingCounts([held(false), held(false)], 0)), "2 meetings · none saved to Twenty, 2 not sent (Send to CRM)");
  assert.equal(syncText(meetingCounts([held(true)], 2)), "3 meetings · all saved to Twenty · 2 Twenty-only notes");
  assert.equal(syncText(meetingCounts([held(true), held(false)], 1)), "3 meetings · 1 saved to Twenty, 1 not sent (Send to CRM) · 1 Twenty-only note");
  assert.equal(syncText(meetingCounts([], 2)), "2 meetings · 2 Twenty-only notes");
  assert.equal(syncText(meetingCounts([{ held: false, sent: false }], 0)), "1 meeting · 1 not held yet", "a planned board is not 'not sent'");
  assert.equal(syncText(meetingCounts([held(true), { held: false, sent: false }], 0)), "2 meetings · all saved to Twenty · 1 not held yet");
  assert.equal(syncText(null), "No meetings");
});

test("deal and board payloads carry the sync counts: a registered Kritt note counts as saved, never as a Twenty note", async () => {
  const d = await call(seller, `/api/crm/summit/deals/${gRenew}`);
  assert.deepEqual(d.json.meetings, { total: 3, kritt: 2, notes: 1, held: 2, sent: 1, unsent: 1, unheld: 0 });
  assert.equal(syncText(d.json.meetings), "3 meetings · 1 saved to Twenty, 1 not sent (Send to CRM) · 1 Twenty-only note");
  const b = await call(seller, "/api/crm/summit/deals");
  assert.deepEqual(b.json.deals.find((x: any) => x.id === gRenew).meetings, d.json.meetings, "the card says what the deal page says");
  assert.equal(syncText(b.json.deals.find((x: any) => x.id === gWon).meetings), "1 meeting · 1 not held yet");
});

// ---- 3. Boards summary ----

test("boardState and lastSession: live beats everything, a stale 'live' is not live, draft until held, sent or not", () => {
  const now = Date.parse("2026-11-16T12:00:00Z");
  const held = { status: "ended", started_at: "2026-11-10T10:00:00Z", ended_at: "2026-11-10T10:45:00Z", created_at: "2026-11-10T09:00:00Z" };
  const live = { status: "live", started_at: new Date(now - 600_000).toISOString(), ended_at: null, created_at: "2026-11-16T11:00:00Z" };
  const stuck = { status: "live", started_at: new Date(now - LIVE_WINDOW_MS - 1000).toISOString(), ended_at: null, created_at: "2026-11-15T01:00:00Z" };
  const fresh = { status: "pending", started_at: null, ended_at: null, created_at: "2026-11-16T11:00:00Z" };
  assert.equal(boardState({ sessions: [held, live], passes: 0, sent: true, now }).state, "live");
  assert.equal(boardState({ sessions: [stuck], passes: 0, sent: false, now }).state, "not_sent", "a session left open for a day is not a live meeting");
  assert.equal(boardState({ sessions: [], passes: 0, sent: false, now }).state, "draft");
  assert.equal(boardState({ sessions: [fresh], passes: 0, sent: false, now }).state, "draft");
  assert.equal(boardState({ sessions: [held], passes: 0, sent: true, now }).state, "sent");
  assert.equal(boardState({ sessions: [held], passes: 0, sent: false, now }).state, "not_sent");
  assert.deepEqual(lastSession([held, fresh]), { date: "2026-11-10", length_min: 45 });
  assert.equal(lastSession([fresh]), null);
});

test("summary: one row per own board with alias, names, last meeting and length, coverage bar, state and next step; newest activity first", async () => {
  summit.reset(); harbor.reset();
  const r = await call(seller, "/api/boards/summary");
  assert.equal(r.status, 200);
  assert.equal(r.json.crm, true);
  assert.deepEqual([...r.json.workspaces].sort(), ["harbor", "summit"]);
  assert.equal(r.json.boards.length, 6, "only this seller's boards");
  assert.equal(r.json.boards.some((b: any) => b.id === bTheirs.id), false);
  const by = Object.fromEntries(r.json.boards.map((b: any) => [b.alias, b]));
  const sent = by["Alias Sent"];
  assert.deepEqual([sent.link, sent.company, sent.deal, sent.names], [{ workspace: "summit", kind: "deal" }, "Northwind", "Renewal 2027", "ok"]);
  assert.deepEqual([sent.last_meeting, sent.length_min, sent.state, sent.sent, sent.held], ["2026-10-01", 45, "sent", true, true]);
  assert.equal(sent.coverage.topics.length, 6);
  assert.equal(sent.coverage.total, 6);
  assert.ok(sent.coverage.topics.every((t: any) => ["done", "active", "open"].includes(t.state) && t.title));
  assert.deepEqual(sent.next_step, { text: "Send the pack", date: "2026-12-01" }, "the deal's CRM next step");
  assert.equal(by["Alias Not Sent"].state, "not_sent");
  assert.equal(by["Alias Draft"].state, "draft");
  assert.deepEqual([by["Alias Draft"].last_meeting, by["Alias Draft"].length_min, by["Alias Draft"].held], [null, null, false]);
  assert.equal(by["Alias Draft"].deal, "Telvik pilot");
  assert.deepEqual([by["Alias Harbor"].company, by["Alias Harbor"].deal, by["Alias Harbor"].state], ["Harbor Client AS", "Harbor pilot", "not_sent"]);
  assert.deepEqual([by["Alias Company Only"].company, by["Alias Company Only"].deal, by["Alias Company Only"].link.kind], ["Company Only AS", null, "company"]);
  assert.deepEqual([by["Alias Unlinked"].link, by["Alias Unlinked"].names, by["Alias Unlinked"].state], [null, null, "not_sent"]);
  const order = r.json.boards.map((b: any) => b.last_activity);
  assert.deepEqual(order, [...order].sort().reverse(), "sorted by last activity, newest first");
  assert.equal(JSON.stringify(r.json).includes("transcript"), false);
});

test("summary: one batched read per workspace, cached, and a workspace never reads or sees the other's records", async () => {
  const fresh = createApp(loadConfig(env(tmp("fresh.sqlite"))));
  const at = `http://127.0.0.1:${await fresh.listen(0)}`;
  try {
    const me = await signUp("fresh@example.com", at);
    const mk = async (alias: string, ws: string, company: string, opp: string | null) => {
      const b = (await call(me, "/api/boards", "POST", { opportunity_name: alias, language: "en" }, at)).json;
      fresh.store.setCrmLink(b.id, { workspace: ws, company_id: company, opportunity_id: opp });
    };
    for (let i = 0; i < 12; i++) await mk(`G ${i}`, "summit", gNorthwind, gRenew);
    for (let i = 0; i < 12; i++) await mk(`A ${i}`, "harbor", aCoOnly, null);
    summit.reset(); harbor.reset();
    const first = await call(me, "/api/boards/summary", "GET", undefined, at);
    assert.equal(first.status, 200);
    assert.equal(first.json.boards.length, 24);
    assert.ok(first.json.boards.filter((b: any) => b.alias.startsWith("G ")).every((b: any) => b.deal === "Renewal 2027" && b.company === "Northwind"));
    assert.ok(first.json.boards.filter((b: any) => b.alias.startsWith("A ")).every((b: any) => b.company === "Company Only AS" && b.deal === null));
    const lists = (s: typeof summit, object: string) => s.calls.filter((c) => c.method === "GET" && c.path === `/rest/${object}`);
    assert.equal(lists(summit, "opportunities").length, 1, "one deals read for Summit, however many boards");
    assert.equal(lists(harbor, "opportunities").length, 1, "one deals read for Harbor");
    assert.ok(lists(summit, "companies").length <= 1 && lists(harbor, "companies").length <= 1, "at most one companies read each");
    assert.ok(summit.calls.length + harbor.calls.length <= 4, `a handful of calls for 24 boards, got ${summit.calls.length + harbor.calls.length}`);
    assert.ok(summit.calls.every((c) => c.auth === "Bearer summit-key") && harbor.calls.every((c) => c.auth === "Bearer harbor-key"));
    const asked = (s: typeof summit) => JSON.stringify(s.calls.map((c) => c.query));
    assert.equal(asked(summit).includes(aCoOnly) || asked(summit).includes(aDeal), false, "Summit is not asked about Harbor records");
    assert.equal(asked(harbor).includes(gNorthwind) || asked(harbor).includes(gRenew), false, "Harbor is not asked about Summit records");
    assert.equal(summit.writes().length + harbor.writes().length, 0, "read only");
    const before = summit.calls.length + harbor.calls.length;
    await call(me, "/api/boards/summary", "GET", undefined, at);
    assert.equal(summit.calls.length + harbor.calls.length, before, "the second call is served from the cache");
  } finally {
    await fresh.close();
  }
});

test("summary: Twenty down gives rows with labels and no error", async () => {
  const dead = await startStub("x", "dead");
  const url = dead.url;
  await dead.close();
  const down = createApp(loadConfig(env(tmp("down.sqlite"), { harbor: { url, key: "x" }, summit: { url, key: "x" } })));
  const at = `http://127.0.0.1:${await down.listen(0)}`;
  try {
    const me = await signUp("down@example.com", at);
    const b = (await call(me, "/api/boards", "POST", { opportunity_name: "Alias Down", language: "en" }, at)).json;
    down.store.setCrmLink(b.id, { workspace: "summit", company_id: gNorthwind, opportunity_id: gRenew });
    const r = await call(me, "/api/boards/summary", "GET", undefined, at);
    assert.equal(r.status, 200);
    const row = r.json.boards[0];
    assert.deepEqual([row.names, row.company, row.deal, row.link], ["unavailable", null, null, { workspace: "summit", kind: "deal" }]);
    assert.equal(linkText(row, true), "Summit · deal", "the fallback label from the brief");
  } finally {
    await down.close();
  }
});

test("summary guards: sign-in is required, and a seller without CRM gets rows with no CRM state", async () => {
  assert.equal((await fetch(`${base}/api/boards/summary`)).status, 401);
  const none = createApp(loadConfig(env(tmp("none.sqlite"), {})));
  const at = `http://127.0.0.1:${await none.listen(0)}`;
  try {
    const me = await signUp("nocrm@example.com", at);
    await call(me, "/api/boards", "POST", { opportunity_name: "Alias Plain", language: "en" }, at);
    const r = await call(me, "/api/boards/summary", "GET", undefined, at);
    assert.deepEqual([r.status, r.json.crm, r.json.boards.length, r.json.boards[0].link, r.json.boards[0].state], [200, false, 1, null, "draft"]);
    assert.equal(statusChip({ ...r.json.boards[0], state: "not_sent" }, false), null, "no Sent or Not sent chip without CRM");
    assert.equal(linkText(r.json.boards[0], false), "");
  } finally {
    await none.close();
  }
  assert.equal((await call(seller, `/api/boards/${bSent.id}`)).status, 200, "/api/boards/:id still works beside /summary");
});

test("rows and filters: chips, link text, meeting text, workspace, company search, not sent, has gaps", async () => {
  const rows: SummaryRow[] = (await call(seller, "/api/boards/summary")).json.boards;
  const names = (f: Parameters<typeof filterRows>[1]) => filterRows(rows, f).map((b) => b.alias).sort();
  assert.equal(filterRows(rows, {}).length, 6);
  assert.deepEqual(names({ ws: "harbor" }), ["Alias Company Only", "Alias Harbor"]);
  assert.deepEqual(names({ ws: "summit" }), ["Alias Draft", "Alias Not Sent", "Alias Sent"]);
  assert.deepEqual(names({ q: "northwind" }), ["Alias Not Sent", "Alias Sent"], "company search");
  assert.deepEqual(names({ q: "telvik pilot" }), ["Alias Draft"], "deal search");
  assert.deepEqual(names({ notSent: true }), ["Alias Company Only", "Alias Harbor", "Alias Not Sent", "Alias Unlinked"]);
  assert.deepEqual(names({ ws: "summit", notSent: true }), ["Alias Not Sent"], "filters combine");
  assert.equal(names({ gaps: true }).includes("Alias Draft"), false, "a draft has nothing to be a gap in");
  assert.equal(names({ gaps: true }).includes("Alias Not Sent"), true);
  const row = rows.find((b) => b.alias === "Alias Sent")!;
  assert.equal(linkText(row, true), "Summit · Northwind · Renewal 2027");
  assert.equal(meetingText(row), "Oct 1, 2026 · 45 min");
  assert.equal(meetingText(rows.find((b) => b.alias === "Alias Draft")!), "No meeting yet");
  assert.deepEqual(statusChip(row, true), { cls: "ok", text: "Sent to CRM" });
  assert.equal(statusChip({ ...row, state: "live" }, true)!.text, "Live now");
  assert.equal(statusChip({ ...row, state: "draft" }, true)!.text, "Draft");
  assert.equal(linkText(rows.find((b) => b.alias === "Alias Unlinked")!, true), "No CRM link");
  const html = rowHtml(row, { crm: true, lang: "English" });
  assert.match(html, /href="#\/b\//);
  assert.equal((html.match(/class="mseg /g) || []).length, 6, "six segments");
  assert.match(html, /Sent to CRM/);
  assert.match(html, /Next<\/b> Send the pack/);
  assert.equal(rowHtml({ ...row, alias: "<img src=x onerror=1>" }, { crm: true }).includes("<img"), false, "aliases are escaped");
});
