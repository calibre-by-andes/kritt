// POST /api/erasure and GET /api/erasure end to end: who may call it, the dry run, the erasure itself and what a raw scan of the database
// finds afterwards, replay of an erased step, what readers show, and the walls between owners and workspaces. Synthetic names only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { sha256 } from "../src/ids.ts";
import { createPages } from "../src/page-builder.ts";
import { createPersonLookup } from "../src/person-lookup.ts";
import { renderPersonPage } from "../src/person-page.ts";
import { setup } from "./bot-fixture.ts";
import { addEvent, person, spy } from "./pages-fixture.ts";

const SERVICE = "svc-" + "e".repeat(40);
process.env.KRITT_SERVICE_TOKEN = SERVICE;
process.env.KRITT_SERVICE_OWNER = "owner@example.com";
const t = await setup({ mcp: true, env: { KRITT_OWNER_EMAILS: "owner@example.com,owner2@example.com" } });
const { call, store } = t;
test.after(async () => { delete process.env.KRITT_SERVICE_TOKEN; delete process.env.KRITT_SERVICE_OWNER; await t.close(); });
const owner = await t.signUp("owner@example.com");
const owner2 = await t.signUp("owner2@example.com");
const plain = await t.signUp("plain@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;
const owner2Id = store.userByEmail("owner2@example.com")!.id;

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const LANE = { purpose: "Keeps the case log", why: "Every step of a case is written down", allowed_actions: ["report_activity"], routines: [{ id: "mail", kind: "first_touch", label: "First-touch emails", target: 5, days: ALL_DAYS }], workspaces: ["summit"] };
const bot = await t.makeBot(owner, "Summit Scribe");
assert.equal((await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: LANE })).status, 200);

const DAY = 86_400_000;
const P1 = randomUUID();
const P2 = randomUUID();
const TARGET = "Zanthe Brightwater";
const NAME_TOKENS = ["zanthe", "brightwater"];
const WORDS = ["zeppelin", "marmalade", "gizmo", "wombat", "ocelot"];
const D1 = t.addDeal("summit", "Test Deal One");
const D2 = t.addDeal("summit", "Test Deal Two");
const post = (body: Record<string, unknown>) => call(bot.token, "/api/activity", "POST", { kind: "reply", workspace: "summit", refs: ["gmail:18c1f2a3b4"], ...body });

const E1_BODY = { deal_id: D1, event: { kind: "email", people: [{ twenty_id: P1, name_as_typed: TARGET }, { twenty_id: P2, name_as_typed: "Orlin Fairweather" }], summary: "Sent the zeppelin proposal to Zanthe Brightwater", source: "digests/wombat-zanthe-notes.md" } };
const e1 = (await post(E1_BODY)).json.event;
const e2 = (await post({ deal_id: D1, event: { kind: "call", people: [{ twenty_id: null, name_as_typed: "ZANTHE   brightwater" }], summary: "Zanthe asked about marmalade licences", source: "gmail:ocelot0002" } })).json.event;
const e3 = (await post({ deal_id: D1, event: { kind: "caution", people: [{ twenty_id: P1, name_as_typed: TARGET }], summary: "gizmo caution about the contact", source: "https://example.com/ocelot-caution", caution_owner: TARGET, expires_at: new Date(Date.now() + 30 * DAY).toISOString() } })).json.event;
const E4_BODY = { deal_id: D2, occurred_at: new Date(Date.now() - 60 * DAY).toISOString(), event: { kind: "meeting", provenance: "backfill", people: [{ twenty_id: P1, name_as_typed: TARGET }], summary: "backfill gizmo meeting", source: "https://example.com/ocelot-backfill" } };
const e4 = (await post(E4_BODY)).json.event;
const e5 = (await post({ deal_id: D1, event: { kind: "retraction", supersedes: e2.event_id, summary: "wrong call: Zanthe marmalade never happened", source: "https://example.com/ocelot-retract" } })).json.event;
const e6 = (await post({ deal_id: D1, event: { kind: "email", people: [{ twenty_id: P2, name_as_typed: "Orlin Fairweather" }], summary: "colleague neutral note", source: "gmail:neutral0006" } })).json.event;
const e7 = (await post({ deal_id: D2, event: { kind: "decision", summary: "no people neutral note", source: "gmail:neutral0007" } })).json.event;
for (const e of [e1, e2, e3, e4, e5, e6, e7]) assert.match(e.event_id, /^evt_/, JSON.stringify(e));
const ERASED = [e1, e2, e3, e4, e5].map((e) => e.event_id as string);

// The same name in another owner's log, and in the other workspace of this owner: neither may be touched.
const otherOwnerEvent = addEvent(store, owner2Id, "summit", { kind: "email", deal_id: randomUUID(), ts: new Date().toISOString(), summary: "owner two zeppelin note", source: "gmail:owner2note1", people: [{ twenty_id: P1, name_as_typed: TARGET }] });
const harborEvent = addEvent(store, ownerId, "harbor", { kind: "email", deal_id: randomUUID(), ts: new Date().toISOString(), summary: "harbor zeppelin note", source: "gmail:note1", people: [{ twenty_id: P1, name_as_typed: TARGET }] });
// Stored pages that repeat the summary, a prep case that names the person as a stakeholder, and a page in the other workspace.
const page = (kind: "person" | "case", ref: string, markdown: string) => ({ kind, ref, markdown, data_json: JSON.stringify({ text: markdown }), log_mark: "1:1", built_at: new Date().toISOString() });
store.pages.put(ownerId, "summit", page("person", P1, "# Zanthe Brightwater\nzeppelin proposal"));
store.pages.put(ownerId, "summit", page("case", `deal:${D1}`, "Sent the zeppelin proposal to Zanthe Brightwater"));
store.pages.put(ownerId, "summit", page("case", `deal:${D2}`, "backfill gizmo meeting"));
store.pages.put(ownerId, "harbor", page("person", P1, "harbor copy"));
const prep = store.cases.create(ownerId, { workspace: "summit", company_id: null, opportunity_id: null, title: "Prep", company_name: "Acme Test AS", language: "en" });
store.prepare("INSERT INTO case_models (id, case_id, version, json, created_by, created_at) VALUES (?, ?, 1, ?, 'test', ?)").run("cm_erasure1", prep.id, JSON.stringify({ stakeholders: [{ name: "Zanthe  Brightwater", role: "CFO" }, { name: "Orlin Fairweather", role: "COO" }] }), new Date().toISOString());

const rows = (sql: string, ...a: unknown[]) => store.prepare(sql).all(...(a as never[])) as Record<string, unknown>[];
/** Every row of the five tables a person can be left in, for one owner and workspace, as one lowercase string. */
const dump = (ws: string) => JSON.stringify([
  rows("SELECT * FROM case_events WHERE owner_id = ? AND workspace = ?", ownerId, ws),
  rows("SELECT * FROM change_log WHERE user_id = ? AND workspace = ?", ownerId, ws),
  rows("SELECT * FROM derived_pages WHERE owner_id = ? AND workspace = ?", ownerId, ws),
  rows("SELECT * FROM bot_activity WHERE owner_id = ? AND workspace = ?", ownerId, ws),
  rows("SELECT * FROM erasure_log WHERE owner_id = ?", ownerId),
  rows("SELECT * FROM event_source_pins WHERE owner_id = ?", ownerId),
]).toLowerCase();
const fingerprint = () => sha256(JSON.stringify(["case_events", "change_log", "derived_pages", "bot_activity", "erasure_log", "event_source_pins", "pin_removals"].map((tbl) => rows(`SELECT * FROM ${tbl} ORDER BY rowid`))));
const eventRow = (id: string) => rows("SELECT * FROM case_events WHERE event_id = ?", id)[0];
const MARKER = /\\?\[erased on request\\?\]/;
const erase = (who: string, body: Record<string, unknown>) => call(who, "/api/erasure", "POST", { workspace: "summit", ...body });
// The id reaches the linked entries; the id-less entry of e2 is picked by its event id (a name alone never erases).
const BY_ID = { twenty_id: P1, name_as_typed: TARGET, unlinked_event_ids: [e2.event_id], request_ref: "GDPR-2026-014", confirm: true };
const COUNTS0 = { pins: 0, shared_sources: 0 };

test("setup: the seed holds the person in every place the rule names", () => {
  for (const tok of [...NAME_TOKENS, ...WORDS]) assert.ok(dump("summit").includes(tok), `${tok} is in the seed`);
  assert.equal(rows("SELECT * FROM change_log WHERE user_id = ? AND op = 'report_activity'", ownerId).length >= 7, true);
});

test("only the owner's browser session may call it: a bot token, the service token, a personal token, another user and nobody are refused", async () => {
  const before = fingerprint();
  const personal = (await call(owner, "/api/tokens", "POST", { label: "mine" })).json.token as string;
  const body = { ...BY_ID };
  const refused = [
    ["bot token", (await erase(bot.token, body)).status],
    ["service token", (await erase(SERVICE, body)).status],
    ["personal token", (await erase(personal, body)).status],
    ["non-owner", (await erase(plain, body)).status],
    ["no auth", (await erase("", body)).status],
  ] as const;
  for (const [who, status] of refused) assert.ok([401, 403].includes(status), `${who} got ${status}`);
  assert.equal((await call(bot.token, "/api/erasure")).status, 403);
  assert.equal((await call(plain, "/api/erasure")).status, 403);
  assert.equal((await call("", "/api/erasure")).status, 401);
  assert.equal(fingerprint(), before, "nothing changed");
});

test("validation: workspace, ids, name and request_ref are checked; confirm needs a reference; at least a name or an id", async () => {
  assert.equal((await call(owner, "/api/erasure", "POST", { twenty_id: P1 })).status, 400, "no workspace");
  assert.equal((await erase(owner, { workspace: "mars", twenty_id: P1 })).status, 400);
  assert.equal((await erase(owner, {})).status, 400, "neither id nor name");
  assert.equal((await erase(owner, { twenty_id: "not-a-uuid" })).status, 400);
  assert.equal((await erase(owner, { name_as_typed: "x".repeat(81) })).status, 400);
  assert.equal((await erase(owner, { name_as_typed: "!!!" })).status, 400, "nothing left once normalised");
  assert.equal((await erase(owner, { twenty_id: P1, request_ref: "has space" })).status, 400);
  assert.equal((await erase(owner, { twenty_id: P1, request_ref: "-leading" })).status, 400);
  assert.equal((await erase(owner, { twenty_id: P1, request_ref: "a".repeat(41) })).status, 400);
  assert.equal((await erase(owner, { twenty_id: P1, confirm: true })).status, 400, "confirm needs request_ref");
  assert.equal((await erase(owner, { twenty_id: P1, request_ref: "GDPR 1", confirm: true })).status, 400);
  assert.equal((await erase(owner, { name_as_typed: TARGET, request_ref: "ok.ref_1-2" })).status, 200, "a valid reference passes; without confirm it is a dry run");
});

test("the dry run returns the counts and writes nothing at all", async () => {
  const before = fingerprint();
  // By id alone the entry typed with no id is a different row: only a picked event id reaches it.
  const byIdOnly = await erase(owner, { twenty_id: P1 });
  assert.deepEqual(byIdOnly.json, { dry_run: true, workspace: "summit", events: 3, change_rows: 3, pages: 3, stakeholders_remaining: 1, ...COUNTS0 });
  // A name alone selects nothing: the dry run lists who the name might be.
  const nameOnly = await erase(owner, { name_as_typed: TARGET });
  assert.deepEqual(nameOnly.json, { dry_run: true, workspace: "summit", events: 0, change_rows: 0, pages: 0, stakeholders_remaining: 0, ...COUNTS0, nothing_to_erase: true, candidates: { linked: [{ twenty_id: P1, events: 3 }], unlinked: [{ event_id: e2.event_id, ts: e2.ts, kind: "call", deal_id: D1, case_id: null }], unlinked_truncated: false } });
  for (const x of ["zanthe", "brightwater", "marmalade"]) assert.ok(!nameOnly.text.toLowerCase().includes(x), `the candidates carry no ${x}`);
  for (const body of [BY_ID, { ...BY_ID, request_ref: undefined }, { ...BY_ID, confirm: "yes", request_ref: "GDPR-2026-014" }]) {
    const dry = await erase(owner, { ...body, confirm: body.confirm === true ? undefined : body.confirm });
    assert.equal(dry.status, 200, dry.text);
    const { candidates, ...rest } = dry.json;
    assert.deepEqual(rest, { dry_run: true, workspace: "summit", events: 5, change_rows: 5, pages: 3, stakeholders_remaining: 1, ...COUNTS0 }, JSON.stringify(body));
    assert.deepEqual(candidates.unlinked.map((c: any) => c.event_id), [e2.event_id]);
  }
  assert.equal(fingerprint(), before, "row counts and a hash of all rows of the seven tables are identical");
  assert.equal(rows("SELECT * FROM erasure_log").length, 0);
  assert.deepEqual((await call(owner, "/api/erasure")).json, { erasures: [] });
  assert.equal(rows("SELECT * FROM derived_pages WHERE owner_id = ? AND workspace = 'summit'", ownerId).length, 3, "no page was deleted");
});

test("a name that matches nobody: zero counts and nothing_to_erase, also on confirm, with no audit row", async () => {
  const before = fingerprint();
  const dry = await erase(owner, { name_as_typed: "Nobody Atall" });
  assert.deepEqual(dry.json, { dry_run: true, workspace: "summit", events: 0, change_rows: 0, pages: 0, stakeholders_remaining: 0, ...COUNTS0, nothing_to_erase: true, candidates: { linked: [], unlinked: [], unlinked_truncated: false } });
  const sure = await erase(owner, { twenty_id: randomUUID(), name_as_typed: "Nobody Atall", request_ref: "GDPR-0", confirm: true });
  assert.equal(sure.status, 200);
  assert.deepEqual([sure.json.nothing_to_erase, sure.json.events, sure.json.erasure_id], [true, 0, undefined]);
  assert.equal(fingerprint(), before, "no audit row, no page deleted");
});

const beforeKeep = Object.fromEntries([e6, e7, otherOwnerEvent, harborEvent].map((e) => [e.event_id, JSON.stringify(eventRow(e.event_id))]));
const beforeStable = Object.fromEntries(ERASED.map((id) => [id, eventRow(id)]));
const otherPages = JSON.stringify(rows("SELECT * FROM derived_pages WHERE workspace = 'harbor'"));
const colleaguePeople = JSON.stringify([{ twenty_id: P2, name_as_typed: "Orlin Fairweather" }]);
let erasure: any;

test("confirmed erasure: the counts, the audit id, the manual steps, and a raw scan finds nothing of the person", async () => {
  const done = await erase(owner, BY_ID);
  assert.equal(done.status, 200, done.text);
  erasure = done.json;
  assert.deepEqual([erasure.dry_run, erasure.workspace, erasure.events, erasure.change_rows, erasure.pages, erasure.stakeholders_remaining, erasure.pins, erasure.shared_sources], [false, "summit", 5, 5, 3, 1, 0, 0]);
  assert.equal("candidates" in erasure, false, "the erasure answer lists no candidates");
  assert.match(erasure.erasure_id, /^ers_/);
  assert.ok(Math.abs(Date.parse(erasure.at) - Date.now()) < 60_000);
  assert.equal(erasure.next.length, 2);
  assert.match(erasure.next[0], /Twenty/);
  assert.match(erasure.next[1], /1 prep case/);
  const scan = dump("summit");
  for (const tok of [...NAME_TOKENS, ...WORDS]) assert.ok(!scan.includes(tok), `"${tok}" is still in case_events, change_log, derived_pages, bot_activity, erasure_log or pins`);
  assert.ok(!JSON.stringify(erasure).toLowerCase().includes("brightwater"), "the answer does not repeat the name");
  assert.ok(!JSON.stringify(erasure).includes(P1), "nor the Twenty id");
});

test("what an erased row keeps and loses; others on the same event stay; events that did not name the person are byte-identical", () => {
  for (const id of ERASED) {
    const was = beforeStable[id];
    const now = eventRow(id);
    for (const col of ["event_id", "key", "ts", "kind", "workspace", "owner_id", "deal_id", "case_id", "provenance", "bot_id", "schema", "expires_at", "supersedes"]) assert.equal(now[col], was[col], `${col} of ${id}`);
    assert.equal(now.summary, "[erased on request]");
    assert.equal(now.source, `erased:${id}`);
  }
  assert.equal(eventRow(e1.event_id).people_json, colleaguePeople, "the colleague stays on the shared event");
  for (const id of [e2, e3, e4].map((e) => e.event_id)) assert.equal(eventRow(id).people_json, "[]");
  assert.equal(eventRow(e3.event_id).caution_owner, "[erased]");
  assert.equal(eventRow(e1.event_id).caution_owner, null);
  assert.equal(eventRow(e5.event_id).kind, "retraction", "the retraction row is redacted, not removed");
  for (const [id, was] of Object.entries(beforeKeep)) assert.equal(JSON.stringify(eventRow(id)), was, `${id} is byte-identical`);
});

test("the change log keeps its rows and other fields; only the copied note is cleared; the report refs keep their count", () => {
  const lines = rows("SELECT * FROM change_log WHERE user_id = ? AND op = 'report_activity'", ownerId).map((r) => JSON.parse(r.after_json as string) as Record<string, unknown>);
  const erasedLines = lines.filter((a) => ERASED.includes(a.event_id as string));
  assert.equal(erasedLines.length, 5);
  for (const a of erasedLines) assert.deepEqual([a.note, "activity_id" in a, typeof a.kind], ["[erased on request]", true, "string"]);
  const neutral = lines.find((a) => a.event_id === e6.event_id)!;
  assert.equal(neutral.note, "colleague neutral note");
  const refs = rows("SELECT refs_json FROM bot_activity WHERE owner_id = ? AND workspace = 'summit'", ownerId).map((r) => JSON.parse(r.refs_json as string) as string[]);
  assert.ok(refs.some((r) => r.includes(`erased:${e1.event_id}`)), "the digest path in a report is replaced");
  assert.ok(refs.every((r) => r.length >= 1));
});

test("the owner's pages of the workspace are gone, other workspaces and owners are not; the other owner's and other workspace's events are untouched", () => {
  assert.deepEqual(rows("SELECT * FROM derived_pages WHERE owner_id = ? AND workspace = 'summit'", ownerId), []);
  assert.equal(JSON.stringify(rows("SELECT * FROM derived_pages WHERE workspace = 'harbor'")), otherPages);
  for (const id of [otherOwnerEvent.event_id, harborEvent.event_id]) assert.ok(JSON.stringify(eventRow(id)).includes("zeppelin"));
  assert.equal(eventRow(otherOwnerEvent.event_id).people_json, JSON.stringify([{ twenty_id: P1, name_as_typed: TARGET }]));
});

test("the audit row has exactly the allowed columns and no name, id or hash of either", async () => {
  const cols = (rows("PRAGMA table_info(erasure_log)") as { name: string }[]).map((c) => c.name);
  assert.deepEqual(cols, ["id", "at", "owner_id", "workspace", "events", "change_rows", "pages", "pins", "stakeholders_remaining", "request_ref"]);
  const audit = rows("SELECT * FROM erasure_log");
  assert.equal(audit.length, 1);
  assert.deepEqual({ ...audit[0] }, { id: erasure.erasure_id, at: erasure.at, owner_id: ownerId, workspace: "summit", events: 5, change_rows: 5, pages: 3, pins: 0, stakeholders_remaining: 1, request_ref: "GDPR-2026-014" });
  const listed = (await call(owner, "/api/erasure")).json.erasures;
  const text = (JSON.stringify(audit) + JSON.stringify(listed)).toLowerCase();
  for (const secret of [TARGET, "zanthe", "brightwater", P1, sha256(TARGET), sha256(TARGET.toLowerCase()), sha256("zanthe brightwater"), sha256(P1)]) assert.ok(!text.includes(secret.toLowerCase()), `the audit holds no ${secret.slice(0, 6)}...`);
  assert.deepEqual(listed, [{ id: erasure.erasure_id, at: erasure.at, workspace: "summit", events: 5, change_rows: 5, pages: 3, pins: 0, stakeholders_remaining: 1, request_ref: "GDPR-2026-014" }]);
  assert.deepEqual((await call(owner2, "/api/erasure")).json, { erasures: [] }, "another owner sees none of it");
});

test("run again: zero counts, nothing_to_erase, no second audit row", async () => {
  const again = await erase(owner, { ...BY_ID, unlinked_event_ids: undefined });
  assert.deepEqual([again.status, again.json.nothing_to_erase, again.json.events, again.json.erasure_id], [200, true, 0, undefined]);
  // The event that was picked is erased now: it is no longer a candidate, so the old selection is refused, not silently shortened.
  assert.equal((await erase(owner, BY_ID)).status, 400);
  assert.equal(rows("SELECT * FROM erasure_log").length, 1);
});

test("replay: the same step returns the erased row, writes nothing and echoes nothing from the request", async () => {
  const counts = () => [rows("SELECT * FROM case_events").length, rows("SELECT * FROM bot_activity").length, rows("SELECT * FROM change_log").length].join("/");
  const before = counts();
  const sneaky = { ...E1_BODY, event: { ...E1_BODY.event, summary: "Zanthe Brightwater told the zeppelin story again", people: [{ twenty_id: P1, name_as_typed: TARGET }] } };
  const live = await post(sneaky);
  assert.equal(live.json.counted_as, "duplicate");
  assert.equal(live.json.event.duplicate, true);
  assert.equal(live.json.event.event_id, e1.event_id);
  assert.equal(live.json.event.summary, "[erased on request]");
  assert.equal(live.json.event.source, `erased:${e1.event_id}`);
  assert.deepEqual(live.json.event.people, [{ twenty_id: P2, name_as_typed: "Orlin Fairweather" }]);
  const backfill = await post({ ...E4_BODY, event: { ...E4_BODY.event, summary: "zeppelin again for Zanthe", people: [{ twenty_id: P1, name_as_typed: TARGET }] } });
  assert.equal(backfill.json.counted_as, "duplicate");
  assert.equal(backfill.json.event.summary, "[erased on request]");
  for (const r of [live, backfill]) for (const tok of [...NAME_TOKENS, ...WORDS]) assert.ok(!r.text.toLowerCase().includes(tok), `the replay answer echoes ${tok}`);
  assert.equal(counts(), before, "no event, no activity row, no change-log line");
});

test("readers: lookup finds no event for the person; case and person pages show the marker without them and do not break", async () => {
  const sources = spy({ summit: [person("Orlin Fairweather", "COO", null, P2)] });
  const lookup = createPersonLookup({ store, sources });
  const gone = await lookup.lookup(ownerId, "summit", TARGET);
  const goneText = JSON.stringify(gone).toLowerCase();
  assert.ok(!goneText.includes("zeppelin") && !goneText.includes(P1), "no event, no id");
  // The prep case still lists the person as a stakeholder: Kritt does not change it, and the answer to the erasure says so.
  for (const c of gone.candidates.filter((x) => x.name.toLowerCase().includes("zanthe"))) assert.deepEqual([c.sources, c.recent, c.last_contact, c.deals, c.retracted], [["stakeholder"], [], null, [], 0], "no event names them any more");
  assert.ok(gone.sources.events >= 3, "the erased steps are still visible events: they happened");
  const pages = createPages({ store, sources, workspaces: () => ["summit", "harbor"] });
  const casePage = await pages.casePage(ownerId, "summit", { deal_id: D1 });
  assert.match(casePage.page, MARKER);
  assert.match(casePage.page, new RegExp(`erased:${e1.event_id}`));
  assert.ok(!/zanthe|brightwater|zeppelin|marmalade|gizmo|wombat|ocelot/i.test(casePage.page + JSON.stringify(casePage.view)));
  assert.match(casePage.page, /Orlin Fairweather/, "the colleague stays on the shared step");
  const colleague = (await lookup.lookup(ownerId, "summit", "Orlin Fairweather")).candidates[0];
  const md = renderPersonPage(colleague, "summit");
  assert.match(md, MARKER);
  assert.ok(!/zanthe|brightwater|zeppelin/i.test(md));
  const backfilled = await pages.casePage(ownerId, "summit", { deal_id: D2 });
  assert.match(backfilled.page, MARKER);
  assert.ok(!/zanthe|brightwater/.test(dump("summit")), "a rebuilt page that is stored again holds nothing of the person either");
});

test("reconciliation: an erased step makes no unmatched_person gap", async () => {
  const gaps = (await call(SERVICE, "/api/service/reconciliation?ws=summit")).json.groups.flatMap((g: any) => g.gaps);
  assert.deepEqual(gaps.filter((g: any) => g.type === "unmatched_person" && ERASED.includes(g.event_id)), []);
});
