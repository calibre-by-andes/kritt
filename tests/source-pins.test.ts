// Source pins: the service routes (list the unpinned, pin one), the walls between workspaces and owners, the pin_due gap in the daily
// reconciliation, and that the gap and the listing never carry names or summaries. Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import type { PersonSources } from "../src/person-lookup.ts";
import { DEFAULT_PIN_PATTERN, pinMatcher } from "../src/source-pins.ts";
import { setup } from "./bot-fixture.ts";
import { addEvent } from "./pages-fixture.ts";

const SERVICE = "svc-" + "p".repeat(40);
const DAY = 86_400_000;
const NOW = Date.parse("2026-11-22T10:00:00Z");
const ago = (d: number) => new Date(NOW - d * DAY).toISOString();
let clock = NOW;
const sources: PersonSources = { people: async () => ({ people: [], truncated: false }), directory: async () => null };

const off = await setup();
process.env.KRITT_SERVICE_TOKEN = SERVICE;
process.env.KRITT_SERVICE_OWNER = "owner@example.com";
const t = await setup({ overrides: { reconcile: { sources, now: () => clock } } });
const { call, store } = t;
test.after(async () => { delete process.env.KRITT_SERVICE_TOKEN; delete process.env.KRITT_SERVICE_OWNER; await t.close(); await off.close(); });
const owner = await t.signUp("owner@example.com");
await t.signUp("other@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;
const otherId = store.userByEmail("other@example.com")!.id;
const bot = await t.makeBot(owner, "Pin Bot");

const D1 = randomUUID();
const D2 = randomUUID();
const put = (ws: string, who: string, source: string, over: Record<string, unknown> = {}) =>
  addEvent(store, who, ws, { kind: "email", deal_id: D1, ts: ago(10), summary: "Secret digest summary", source, people: [{ twenty_id: null, name_as_typed: "Test Person One" }], ...over } as never);
const e1 = put("summit", ownerId, "digests/2026-11-01-alpha.md", { ts: ago(30) });
const e2 = put("summit", ownerId, "C:\\directory\\Digests\\2026-11-02-beta.md", { ts: ago(20), deal_id: D2 });
const e3 = put("summit", ownerId, "Digest/2026-11-03-gamma.md", { ts: ago(10) });
const plain = put("summit", ownerId, "gmail:plain00001");
const nearMiss = put("summit", ownerId, "https://example.com/digests-index");
const backfilled = put("summit", ownerId, "digests/2026-06-01-old.md", { provenance: "backfill", ts: ago(160) });
const withdrawn = put("summit", ownerId, "digests/2026-11-04-withdrawn.md");
addEvent(store, ownerId, "summit", { kind: "retraction", deal_id: D1, ts: ago(1), summary: "wrong", source: "digests/2026-11-05-retraction.md", supersedes: withdrawn.event_id });
const erased = put("summit", ownerId, "digests/2026-11-06-erased.md");
store.prepare("UPDATE case_events SET source = ?, summary = '[erased on request]' WHERE event_id = ?").run(`erased:${erased.event_id}`, erased.event_id);
const harborOne = put("harbor", ownerId, "digests/2026-11-07-harbor.md");
const otherOwners = put("summit", otherId, "digests/2026-11-08-other.md");

const list = (ws: string, who = SERVICE) => call(who, `/api/service/sources/unpinned?ws=${ws}`);
const pin = (body: Record<string, unknown>, who = SERVICE) => call(who, "/api/service/sources/pin", "POST", body);
const HASH = "a".repeat(64);
const good = (id: string, over: Record<string, unknown> = {}) => ({ workspace: "summit", event_id: id, sha256: HASH, pinned_ref: "digests/pins/a.md", ...over });

test("auth: no token 401, service unset 404, bad ws 400, a workspace that is off 404; a session, a bot token and a personal token are refused", async () => {
  assert.equal((await list("summit", "")).status, 401);
  assert.equal((await list("summit", "wrong-" + "x".repeat(40))).status, 401);
  assert.equal((await off.call(SERVICE, "/api/service/sources/unpinned?ws=summit")).status, 404);
  assert.equal((await off.call(SERVICE, "/api/service/sources/pin", "POST", {})).status, 404);
  assert.equal((await call(SERVICE, "/api/service/sources/unpinned")).status, 400);
  assert.equal((await list("mars")).status, 400);
  const personal = (await call(owner, "/api/tokens", "POST", { label: "mine" })).json.token as string;
  for (const who of [owner, personal, bot.token]) {
    assert.ok([401, 403].includes((await list("summit", who)).status), "listing refused");
    assert.ok([401, 403].includes((await pin(good(e1.event_id), who)).status), "pin refused");
  }
  assert.equal(store.pins.pinnedIds(ownerId, "summit").size, 0);
});

test("the unpinned list: matching sources only, oldest first, no retraction, withdrawn or erased row; ids, times and the source, never a name or a summary", async () => {
  const r = await list("summit");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.workspace, r.json.due_days], ["summit", 60]);
  assert.deepEqual(r.json.events.map((e: any) => e.event_id), [backfilled.event_id, e1.event_id, e2.event_id, e3.event_id]);
  assert.deepEqual(Object.keys(r.json.events[1]), ["event_id", "ts", "age_days", "source", "deal_id", "case_id"]);
  assert.deepEqual(r.json.events[1], { event_id: e1.event_id, ts: e1.ts, age_days: 30, source: "digests/2026-11-01-alpha.md", deal_id: D1, case_id: null });
  assert.equal(r.json.events[2].source, "C:\\directory\\Digests\\2026-11-02-beta.md", "a Windows path and any case match");
  for (const x of ["Secret digest", "Test Person", "summary"]) assert.ok(!r.text.includes(x), `the list holds no ${x}`);
  for (const gone of [plain, nearMiss, withdrawn, erased, harborOne, otherOwners]) assert.ok(!r.text.includes(gone.event_id), "not listed");
  assert.equal(r.text.includes("retraction"), false);
});

test("the listing is capped at 500, oldest first", async () => {
  for (let i = 0; i < 502; i++) store.prepare("INSERT INTO case_events (event_id, key, schema, ts, workspace, owner_id, bot_id, deal_id, case_id, kind, people_json, summary, source, provenance, expires_at, caution_owner, supersedes) VALUES (?, ?, 1, ?, 'harbor', ?, 'bot_x', ?, NULL, 'email', '[]', 's', ?, 'live', NULL, NULL, NULL)").run(`evt_cap${String(i).padStart(6, "0")}`, `cap${i}`, ago(500 - i / 10), ownerId, D1, `digests/cap-${i}.md`);
  const r = await list("harbor");
  assert.equal(r.json.events.length, 500);
  assert.equal(r.json.events[0].event_id, "evt_cap000000");
  assert.ok(r.json.events.every((e: any, i: number, all: any[]) => i === 0 || all[i - 1].ts <= e.ts));
  store.prepare("DELETE FROM case_events WHERE event_id LIKE 'evt_cap%'").run();
});

test("pin: created, the same hash again is a no-op 200, another hash is 409, and the event row is never rewritten", async () => {
  const before = JSON.stringify(store.prepare("SELECT * FROM case_events WHERE event_id = ?").get(e1.event_id));
  const first = await pin(good(e1.event_id));
  assert.equal(first.status, 201, first.text);
  assert.deepEqual([first.json.event_id, first.json.sha256, first.json.created], [e1.event_id, HASH, true]);
  const again = await pin(good(e1.event_id, { sha256: HASH.toUpperCase(), pinned_ref: "digests/pins/other-name.md" }));
  assert.equal(again.status, 200);
  assert.deepEqual([again.json.created, again.json.pinned_at], [false, first.json.pinned_at]);
  assert.equal(store.pins.get(ownerId, "summit", e1.event_id)?.pinned_ref, "digests/pins/a.md", "the first copy stays");
  const clash = await pin(good(e1.event_id, { sha256: "b".repeat(64) }));
  assert.equal(clash.status, 409);
  assert.equal(store.pins.get(ownerId, "summit", e1.event_id)?.sha256, HASH);
  assert.equal(JSON.stringify(store.prepare("SELECT * FROM case_events WHERE event_id = ?").get(e1.event_id)), before);
  assert.ok(!(await list("summit")).text.includes(e1.event_id), "a pinned event leaves the list");
  assert.equal(store.pins.countFor(ownerId).event_source_pins, 1);
});

test("pin validation: hash, reference, event and workspace", async () => {
  const id = e2.event_id;
  assert.equal((await pin(good(id, { sha256: "abc" }))).status, 400);
  assert.equal((await pin(good(id, { sha256: "g".repeat(64) }))).status, 400);
  assert.equal((await pin(good(id, { pinned_ref: "free words here" }))).status, 400, "not a reference");
  assert.equal((await pin(good(id, { pinned_ref: "digests/" + "x".repeat(200) + ".md" }))).status, 400, "over 200 characters");
  assert.equal((await pin(good(id, { pinned_ref: "" }))).status, 400);
  assert.equal((await pin(good(id, { event_id: 7 }))).status, 400);
  assert.equal((await pin(good(id, { workspace: "mars" }))).status, 400);
  assert.equal((await pin(good("evt_doesnotexist"))).status, 404);
  assert.equal((await pin(good(harborOne.event_id))).status, 404, "an harbor event is not in summit");
  assert.equal((await pin(good(harborOne.event_id, { workspace: "harbor" }))).status, 201, "but it is in harbor");
  assert.equal((await pin(good(otherOwners.event_id))).status, 404, "another owner's event");
  assert.equal(store.pins.get(ownerId, "summit", id), null, "nothing was written for the refused calls");
});

test("pin_due: not before the due days, a gap after them with ids only, gone once pinned; a backfilled step is due at once", async () => {
  const gaps = async () => (await call(SERVICE, "/api/service/reconciliation?ws=summit")).json.groups.flatMap((g: any) => g.gaps).filter((g: any) => g.type === "pin_due");
  const r0 = await gaps();
  assert.deepEqual(r0.map((g: any) => g.event_id), [backfilled.event_id], "only the backfilled step: the others are younger than 60 days");
  assert.equal(r0[0].days, undefined);
  clock = NOW + 55 * DAY;
  const r1 = await call(SERVICE, "/api/service/reconciliation?ws=summit");
  const due = r1.json.groups.flatMap((g: any) => g.gaps).filter((g: any) => g.type === "pin_due");
  assert.deepEqual(due.map((g: any) => g.event_id).sort(), [backfilled.event_id, e2.event_id, e3.event_id].sort(), "e1 is pinned already; e2 (75 days) and e3 (65 days) are due");
  assert.deepEqual(due.find((g: any) => g.event_id === e2.event_id).record, { kind: "deal", id: D2 });
  assert.equal(due.find((g: any) => g.event_id === e2.event_id).days, 75);
  assert.equal(r1.json.groups.reduce((n: number, g: any) => n + g.counts.pin_due, 0), 3);
  for (const x of ["digests", "Digests", "alpha", "beta", "Secret", "Test Person"]) assert.ok(!r1.text.includes(x), `the gap carries no ${x}`);
  for (const id of [e2.event_id, e3.event_id, backfilled.event_id]) assert.equal((await pin(good(id))).status, 201);
  assert.deepEqual(await gaps(), [], "pinned: no gap");
  clock = NOW;
});

test("erasing an event deletes its pin in the same transaction, and an erased event cannot be pinned again", async () => {
  assert.ok(store.pins.get(ownerId, "summit", e3.event_id));
  // The events are typed with no Twenty id, so they are picked by id from the candidates of the name.
  const unlinked = new Set(store.erasure.candidates(ownerId, "summit", "test person one").unlinked.map((c) => c.event_id));
  const done = store.erasure.erase(ownerId, "summit", { twenty_id: null, name: "test person one", unlinked }, { at: new Date().toISOString(), request_ref: "T-PIN", stakeholders_remaining: 0 });
  assert.ok((done?.counts.events ?? 0) >= 4);
  assert.equal(done?.counts.pins, 4, "e1, e2, e3 and the backfilled step were pinned");
  assert.equal(store.pins.get(ownerId, "summit", e3.event_id), null);
  assert.equal(store.pins.get(ownerId, "summit", e1.event_id), null);
  assert.equal(store.pins.get(ownerId, "harbor", harborOne.event_id)?.sha256, HASH, "another workspace keeps its pin");
  assert.equal((await pin(good(e3.event_id))).status, 409);
  const gaps = (await call(SERVICE, "/api/service/reconciliation?ws=summit")).json.groups.flatMap((g: any) => g.gaps);
  assert.deepEqual(gaps.filter((g: any) => g.type === "pin_due" && g.event_id === e3.event_id), [], "an erased source needs no pin");
});

const removals = (ws: string, who = SERVICE) => call(who, `/api/service/sources/removals?ws=${ws}`);
const removed = (body: Record<string, unknown>, who = SERVICE) => call(who, "/api/service/sources/removed", "POST", body);

test("the removal queue: an erasure queues the one copy its pins shared; nothing for the other workspace; no name in the answer", async () => {
  const r = await removals("summit");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.removals.map((x: any) => x.pinned_ref), ["digests/pins/a.md"], "four pins, one shared path, one removal");
  assert.deepEqual(Object.keys(r.json.removals[0]), ["pinned_ref", "at"]);
  assert.deepEqual((await removals("harbor")).json, { workspace: "harbor", removals: [] });
  for (const x of ["Test Person", "Secret", "evt_"]) assert.ok(!r.text.includes(x), `the queue holds no ${x}`);
  assert.deepEqual(store.pins.countFor(ownerId), { event_source_pins: 1, pin_removals: 1 });
  assert.equal((store.pins.exportRemovalsFor(ownerId) as any[]).length, 1);
});

test("a path another pin still uses is never queued, and is queued once the last pin goes", () => {
  const X = randomUUID();
  const Y = randomUUID();
  const ex = put("summit", ownerId, "digests/2026-11-10-x.md", { people: [{ twenty_id: X, name_as_typed: "Test Person X" }] });
  const ey = put("summit", ownerId, "digests/2026-11-10-y.md", { people: [{ twenty_id: Y, name_as_typed: "Test Person Y" }] });
  for (const e of [ex, ey]) store.pins.put(ownerId, "summit", { event_id: e.event_id, sha256: "c".repeat(64), pinned_ref: "digests/pins/shared.md", pinned_at: new Date().toISOString() });
  const input = { at: new Date().toISOString(), request_ref: "T-Q", stakeholders_remaining: 0 };
  const first = store.erasure.erase(ownerId, "summit", { twenty_id: X, name: null, unlinked: new Set() }, input);
  assert.equal(first?.counts.pins, 1);
  assert.ok(!store.pins.removals(ownerId, "summit").some((x) => x.pinned_ref === "digests/pins/shared.md"), "event Y still pins it");
  assert.equal(store.prepare("SELECT COUNT(*) AS n FROM pin_removals WHERE pinned_ref = 'digests/pins/shared.md'").get()!.n, 0, "not even a queue row");
  store.erasure.erase(ownerId, "summit", { twenty_id: Y, name: null, unlinked: new Set() }, input);
  assert.ok(store.pins.removals(ownerId, "summit").some((x) => x.pinned_ref === "digests/pins/shared.md"), "the last pin went: queued");
});

test("the listing never names a path a pin uses, a new pin of the same path drops the queue row, and the acknowledgement removes it", async () => {
  const ev = put("summit", ownerId, "digests/2026-11-11-z.md", { people: [{ twenty_id: randomUUID(), name_as_typed: "Test Person Z" }] });
  store.pins.put(ownerId, "summit", { event_id: ev.event_id, sha256: "d".repeat(64), pinned_ref: "digests/pins/live.md", pinned_at: new Date().toISOString() });
  store.prepare("INSERT INTO pin_removals (owner_id, workspace, pinned_ref, at) VALUES (?, 'summit', 'digests/pins/live.md', ?)").run(ownerId, new Date().toISOString());
  assert.ok(!(await removals("summit")).text.includes("digests/pins/live.md"), "a row in the queue is not listed while a pin uses the path");
  store.prepare("DELETE FROM pin_removals WHERE pinned_ref = 'digests/pins/live.md'").run();
  // a new pin of a queued path: the copy is wanted again
  const queued = (await removals("summit")).json.removals.map((x: any) => x.pinned_ref) as string[];
  assert.ok(queued.includes("digests/pins/a.md"));
  const fresh = put("summit", ownerId, "digests/2026-11-12-w.md", { people: [{ twenty_id: randomUUID(), name_as_typed: "Test Person W" }] });
  assert.equal((await pin(good(fresh.event_id))).status, 201);
  assert.ok(!(await removals("summit")).json.removals.some((x: any) => x.pinned_ref === "digests/pins/a.md"), "pinned again: no longer queued");
  assert.equal(store.prepare("SELECT COUNT(*) AS n FROM pin_removals WHERE pinned_ref = 'digests/pins/a.md'").get()!.n, 0, "the row itself is gone");
  // acknowledge
  const next = (await removals("summit")).json.removals[0];
  assert.ok(next, "the shared path of the previous test is still queued");
  assert.deepEqual((await removed({ workspace: "summit", pinned_ref: next.pinned_ref })).json, { workspace: "summit", removed: true });
  assert.deepEqual((await removed({ workspace: "summit", pinned_ref: next.pinned_ref })).json, { workspace: "summit", removed: false }, "a second acknowledgement finds nothing");
});

test("removal routes: service token only, workspace and reference checked, other workspaces and owners untouched", async () => {
  const personal = (await call(owner, "/api/tokens", "POST", { label: "mine2" })).json.token as string;
  for (const who of [owner, personal, bot.token, "", "wrong-" + "x".repeat(40)]) {
    assert.ok([401, 403].includes((await removals("summit", who)).status), "listing refused");
    assert.ok([401, 403].includes((await removed({ workspace: "summit", pinned_ref: "digests/pins/a.md" }, who)).status), "acknowledgement refused");
  }
  assert.equal((await off.call(SERVICE, "/api/service/sources/removals?ws=summit")).status, 404);
  assert.equal((await call(SERVICE, "/api/service/sources/removals")).status, 400);
  assert.equal((await removals("mars")).status, 400);
  assert.equal((await removed({ workspace: "mars", pinned_ref: "x" })).status, 400);
  assert.equal((await removed({ workspace: "summit", pinned_ref: "" })).status, 400);
  assert.equal((await removed({ workspace: "summit", pinned_ref: 5 })).status, 400);
  assert.equal((await removed({ workspace: "summit", pinned_ref: "x".repeat(201) })).status, 400);
  store.prepare("INSERT OR IGNORE INTO pin_removals (owner_id, workspace, pinned_ref, at) VALUES (?, 'harbor', 'digests/pins/harbor-only.md', ?)").run(ownerId, new Date().toISOString());
  assert.equal((await removed({ workspace: "summit", pinned_ref: "digests/pins/harbor-only.md" })).json.removed, false, "the other workspace's row is not acknowledged here");
  assert.deepEqual((await removals("harbor")).json.removals.map((x: any) => x.pinned_ref), ["digests/pins/harbor-only.md"]);
  store.prepare("DELETE FROM pin_removals WHERE pinned_ref = 'digests/pins/harbor-only.md'").run();
});

test("the pattern and the due days are configurable and clamped", () => {
  assert.equal(pinMatcher("")("digests/a.md"), true);
  assert.equal(pinMatcher(DEFAULT_PIN_PATTERN)("C:\\v\\DIGEST\\a.md"), true);
  assert.equal(pinMatcher("directory-x/")("directory-x/a.md"), true);
  assert.equal(pinMatcher("directory-x/")("digests/a.md"), false);
  assert.equal(pinMatcher("(unclosed")("digests/a.md"), true, "a pattern that does not compile falls back to the default");
  assert.deepEqual([loadConfig({}).pinDueDays, loadConfig({ KRITT_PIN_DUE_DAYS: "200" }).pinDueDays, loadConfig({ KRITT_PIN_DUE_DAYS: "0" }).pinDueDays, loadConfig({ KRITT_PIN_DUE_DAYS: "x" }).pinDueDays, loadConfig({ KRITT_PIN_DUE_DAYS: "30" }).pinDueDays], [60, 89, 1, 60, 30]);
  assert.equal(loadConfig({ KRITT_PIN_SOURCE_PATTERN: " directory-x/ " }).pinSourcePattern, "directory-x/");
});
