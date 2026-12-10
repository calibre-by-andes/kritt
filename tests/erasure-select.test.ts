// Whom an erasure reaches, over HTTP: a Twenty id reaches the entries that carry it, picked event ids reach the entries typed with no id, and
// a name alone reaches nobody. Two people with the same typed name stay apart. Synthetic names only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setup } from "./bot-fixture.ts";
import { addEvent } from "./pages-fixture.ts";

const t = await setup({ mcp: true, env: { KRITT_OWNER_EMAILS: "owner@example.com" } });
const { call, store } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;

const NAME = "Test Person A";
const A1 = randomUUID();
const A2 = randomUUID();
const ts = "2026-11-05T10:00:00.000Z";
const D = randomUUID();
const ev = (kind: "email" | "call" | "meeting", summary: string, people: { twenty_id: string | null; name_as_typed: string }[], extra: Record<string, unknown> = {}) =>
  addEvent(store, ownerId, "summit", { kind, ts, deal_id: D, summary, people, source: `gmail:sel${String(++n).padStart(6, "0")}`, ...extra } as never);
let n = 0;
const linkedOne = ev("email", "first linked step", [{ twenty_id: A1, name_as_typed: NAME }]);
const linkedTwo = ev("email", "second linked step", [{ twenty_id: A2, name_as_typed: "test  person a" }]);
const both = ev("meeting", "step naming both", [{ twenty_id: A1, name_as_typed: NAME }, { twenty_id: A2, name_as_typed: NAME }]);
const freeOne = ev("call", "free typed step one", [{ twenty_id: null, name_as_typed: NAME }]);
const freeTwo = ev("call", "free typed step two", [{ twenty_id: null, name_as_typed: "TEST PERSON A" }]);
const unrelated = ev("email", "somebody else", [{ twenty_id: randomUUID(), name_as_typed: "Alex Example" }]);

const rows = (sql: string, ...a: unknown[]) => store.prepare(sql).all(...(a as never[])) as Record<string, unknown>[];
const eventRow = (id: string) => JSON.stringify(rows("SELECT * FROM case_events WHERE event_id = ?", id)[0]);
const auditCount = () => rows("SELECT * FROM erasure_log").length;
const snapshot = () => JSON.stringify(rows("SELECT * FROM case_events ORDER BY rowid"));
const erase = (body: Record<string, unknown>) => call(owner, "/api/erasure", "POST", { workspace: "summit", ...body });
const REF = { request_ref: "SEL-1", confirm: true };

test("the dry run with a name lists both linked people and the id-less events, and no name or summary", async () => {
  const dry = await erase({ name_as_typed: NAME });
  assert.equal(dry.status, 200, dry.text);
  assert.equal(dry.json.events, 0, "nothing is selected by a name");
  assert.deepEqual([...dry.json.candidates.linked].sort((a: any, b: any) => a.twenty_id.localeCompare(b.twenty_id)), [{ twenty_id: A1, events: 2 }, { twenty_id: A2, events: 2 }].sort((a, b) => a.twenty_id.localeCompare(b.twenty_id)));
  assert.deepEqual(dry.json.candidates.unlinked.map((c: any) => c.event_id).sort(), [freeOne.event_id, freeTwo.event_id].sort());
  assert.deepEqual(Object.keys(dry.json.candidates.unlinked[0]).sort(), ["case_id", "deal_id", "event_id", "kind", "ts"]);
  assert.equal(dry.json.candidates.unlinked_truncated, false);
  assert.ok(!/test person|step/i.test(dry.text), "no name and no summary in the answer");
  const withId = await erase({ name_as_typed: NAME, twenty_id: A1, unlinked_event_ids: [freeOne.event_id] });
  assert.equal(withId.json.events, 3, "A1's two events plus the picked id-less one");
});

test("a name alone never confirms; picked ids without a name, an unknown id and a malformed list are refused; nothing is written", async () => {
  const before = snapshot();
  const refused = [
    await erase({ name_as_typed: NAME, ...REF }),
    await erase({ name_as_typed: NAME, unlinked_event_ids: [], ...REF }),
    await erase({ twenty_id: A1, unlinked_event_ids: [freeOne.event_id], ...REF }),
    await erase({ name_as_typed: NAME, unlinked_event_ids: [freeOne.event_id, "evt_doesnotexist"], ...REF }),
    await erase({ name_as_typed: NAME, unlinked_event_ids: [linkedOne.event_id], ...REF }),
    await erase({ name_as_typed: NAME, unlinked_event_ids: [unrelated.event_id], ...REF }),
    await erase({ name_as_typed: "Alex Example", unlinked_event_ids: [freeOne.event_id], ...REF }),
    await erase({ name_as_typed: NAME, unlinked_event_ids: "evt_x", ...REF }),
    await erase({ name_as_typed: NAME, unlinked_event_ids: [5], ...REF }),
    await erase({ name_as_typed: NAME, unlinked_event_ids: ["x".repeat(65)], ...REF }),
    await erase({ name_as_typed: NAME, unlinked_event_ids: Array.from({ length: 501 }, (_, i) => `evt_${i}`), ...REF }),
  ];
  refused.forEach((r, i) => assert.equal(r.status, 400, `case ${i}: ${r.text}`));
  assert.match(refused[0].json.error ?? refused[0].text, /dry run/i, "the message says to run the dry run and pick");
  assert.equal(auditCount(), 0, "no audit row");
  assert.equal(snapshot(), before, "nothing was written");
  const full = await erase({ name_as_typed: NAME, unlinked_event_ids: Array.from({ length: 500 }, (_, i) => `evt_${i}`) });
  assert.equal(full.status, 200, "500 ids is the limit and a dry run takes them");
});

test("a picked id-less event that is no candidate is refused whole: the valid ones are not erased alone", async () => {
  const before = snapshot();
  const r = await erase({ name_as_typed: NAME, unlinked_event_ids: [freeOne.event_id, linkedTwo.event_id], ...REF });
  assert.equal(r.status, 400);
  assert.equal(snapshot(), before);
  assert.equal(auditCount(), 0);
});

test("erasing one person by id leaves the same-named other person byte for byte; the event that names both keeps the other entry", async () => {
  const keep = [linkedTwo, freeOne, freeTwo, unrelated].map((e) => [e.event_id, eventRow(e.event_id)] as const);
  const done = await erase({ twenty_id: A1, name_as_typed: NAME, ...REF });
  assert.equal(done.status, 200, done.text);
  assert.equal(done.json.events, 2, "A1's own event and the shared one");
  for (const [id, was] of keep) assert.equal(eventRow(id), was, `${id} is byte for byte untouched`);
  assert.deepEqual(store.caseEvents.get(ownerId, "summit", both.event_id)?.people, [{ twenty_id: A2, name_as_typed: NAME }], "A2 stays on the shared event");
  assert.equal(store.caseEvents.get(ownerId, "summit", linkedOne.event_id)?.summary, "[erased on request]");
  assert.equal(auditCount(), 1);
});

test("picking one id-less event erases only that event", async () => {
  const keep = [linkedTwo, freeTwo, unrelated, both].map((e) => [e.event_id, eventRow(e.event_id)] as const);
  const done = await erase({ name_as_typed: NAME, unlinked_event_ids: [freeOne.event_id], ...REF });
  assert.equal(done.status, 200, done.text);
  assert.equal(done.json.events, 1);
  assert.equal(store.caseEvents.get(ownerId, "summit", freeOne.event_id)?.summary, "[erased on request]");
  for (const [id, was] of keep) assert.equal(eventRow(id), was, `${id} is untouched`);
  assert.equal(auditCount(), 2);
  const left = await erase({ name_as_typed: NAME });
  assert.deepEqual(left.json.candidates.unlinked.map((c: any) => c.event_id), [freeTwo.event_id], "the other id-less event is still a candidate");
  assert.deepEqual(left.json.candidates.linked, [{ twenty_id: A2, events: 2 }]);
});

test("the dry run caps the id-less candidates at 200 and says so", async () => {
  for (let i = 0; i < 205; i++) addEvent(store, ownerId, "harbor", { kind: "email", ts: new Date(Date.parse(ts) + i * 1000).toISOString(), summary: "bulk", source: `gmail:bulk${String(i).padStart(6, "0")}`, people: [{ twenty_id: null, name_as_typed: "Test Person Bulk" }] });
  const dry = await call(owner, "/api/erasure", "POST", { workspace: "harbor", name_as_typed: "Test Person Bulk" });
  assert.equal(dry.json.candidates.unlinked.length, 200);
  assert.equal(dry.json.candidates.unlinked_truncated, true);
  assert.deepEqual(dry.json.candidates.linked, []);
  const all = rows("SELECT event_id FROM case_events WHERE workspace = 'harbor'").map((r) => r.event_id as string);
  const over = await call(owner, "/api/erasure", "POST", { workspace: "harbor", name_as_typed: "Test Person Bulk", unlinked_event_ids: all.slice(0, 500), request_ref: "SEL-2", confirm: true });
  assert.equal(over.status, 200, "ids beyond the first 200 candidates are still candidates");
  assert.equal(over.json.events, 205);
});
