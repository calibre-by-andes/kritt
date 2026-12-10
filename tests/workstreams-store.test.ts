// Account workstreams at the store: the tables, validation, the change log, proposals, and the wall deals pass (a held person only in spaces they
// belong to, a viewer reads and never writes, a partner works across the workspace, a space-bound bot only in its space, another workspace never).
// Synthetic data only.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { runAs } from "../src/actor.ts";
import { openStore } from "../src/store.ts";
import { WORKSTREAM_SCHEMA, workstreamView } from "../src/workstream-store.ts";
import { coachWorkstreams, dueWithin, nextDue, openOf, parseWorkstream, parseWorkstreamPatch, type Workstream, WORKSTREAMS_PER_DEAL_MAX } from "../src/workstream-model.ts";

const store = openStore(":memory:");
const owner = store.createUser("owner@example.com", "Owner", "long-password");
store.spaces.isPlatformOwner = (id) => id === owner.id;
const person = (email: string) => store.createUser(email, email, "long-password");
const assoc = person("assoc-a@example.com"); //  harbor, space A, associate
const viewer = person("viewer-a@example.com"); // harbor, space A, viewer
const assocB = person("assoc-b@example.com"); //  harbor, space B, associate
const gassoc = person("summit-assoc@example.com"); // summit space G
const partner = person("partner@example.com"); // partner of harbor
const plain = person("plain@example.com");
store.database.prepare("UPDATE users SET seat = 'legacy' WHERE id = ?").run(plain.id); // a person who was never held: today's rule
const A = store.spaces.create({ workspace: "harbor", name: "Sales A", brand: "harbor", created_by: owner.id });
const B = store.spaces.create({ workspace: "harbor", name: "Intern B", brand: "neutral", created_by: owner.id });
const G = store.spaces.create({ workspace: "summit", name: "Summit G", created_by: null });
store.spaces.addMember(A.id, assoc.id, "associate", owner.id);
store.spaces.addMember(A.id, viewer.id, "viewer", owner.id);
store.spaces.addMember(B.id, assocB.id, "associate", owner.id);
store.spaces.addMember(G.id, gassoc.id, "associate", owner.id);
store.spaces.addPartner("harbor", partner.id, owner.id);
const DEAL_A = "11111111-1111-4111-8111-111111111111";
const DEAL_B = "22222222-2222-4222-8222-222222222222";
const DEAL_G = "33333333-3333-4333-8333-333333333333";
store.spaces.placeDeal("harbor", DEAL_A, A.id, owner.id);
store.spaces.placeDeal("harbor", DEAL_B, B.id, owner.id);
store.spaces.placeDeal("summit", DEAL_G, G.id, owner.id);

const input = (o: Record<string, unknown> = {}) => parseWorkstream({ title: "Supplier day, Bergen", kind: "event", ...o });
const ws = store.workstreams;

// ---------- the model: validation ----------

test("a workstream needs a title; kind and status are from the lists; the day is real; text is one clean line", () => {
  assert.deepEqual(parseWorkstream({ title: "  Kickoff \n with  Fjord " }), { kind: "other", title: "Kickoff with Fjord", owner_us: "", owner_them: "", status: "idea", next_step: "", due: null, proof_ref: "" });
  for (const bad of [{}, { title: "" }, { title: "x".repeat(161) }, { title: "ok", kind: "party" }, { title: "ok", status: "maybe" }, { title: "ok", due: "2026-02-30" }, { title: "ok", due: "soon" }, { title: "ok", owner_us: 4 }, { title: "ok", owner_them: "y".repeat(81) }, { title: "ok", next_step: "n".repeat(201) }, null, "text", [1]]) {
    assert.throws(() => parseWorkstream(bad), (e: any) => e.status === 400, JSON.stringify(bad));
  }
  assert.equal(parseWorkstream({ title: "ok", due: "" }).due, null);
  assert.equal(parseWorkstream({ title: "ok", due: "2026-12-31" }).due, "2026-12-31");
  assert.deepEqual(parseWorkstreamPatch({ status: "agreed", junk: 1 }), { status: "agreed" }, "unknown fields are dropped");
  assert.throws(() => parseWorkstreamPatch({}), (e: any) => e.status === 400);
  assert.throws(() => parseWorkstreamPatch({ junk: 1 }), (e: any) => e.status === 400);
  assert.throws(() => parseWorkstreamPatch({ title: "" }), (e: any) => e.status === 400);
  assert.equal(parseWorkstreamPatch({ due: null }).due, null, "a date can be cleared");
});

const row = (id: string, o: Partial<Workstream> = {}): Workstream => ({ id, workspace: "harbor", space_id: null, opportunity_id: DEAL_A, kind: "event", title: id, owner_us: "", owner_them: "", status: "agreed", next_step: "", due: null, proof_ref: "", created_by: "u", created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", ...o });

test("open work is sorted by due day, undated last; due within 30 days counts days already past; the next due skips undated work", () => {
  const rows = [row("none"), row("late", { due: "2027-01-10" }), row("past", { due: "2026-11-20" }), row("soon", { due: "2026-12-10" }), row("done", { status: "done", due: "2026-12-01" })];
  assert.deepEqual(openOf(rows).map((r) => r.id), ["past", "soon", "late", "none"]);
  assert.deepEqual(rows.filter((r) => dueWithin(r, "2026-12-02")).map((r) => r.id), ["past", "soon"]);
  assert.equal(dueWithin(row("edge", { due: "2027-01-01" }), "2026-12-02"), true, "day 30 counts");
  assert.equal(dueWithin(row("edge2", { due: "2027-01-02" }), "2026-12-02"), false);
  assert.equal(nextDue(rows)?.id, "past");
  assert.equal(nextDue([row("none")]), null);
  assert.equal(coachWorkstreams([], "2026-12-02").length, 0);
});

// ---------- the store: add, change, log ----------

test("create, list and update: open first, the log records each change, a patch that changes nothing logs nothing", () => {
  const a = ws.create(owner.id, "harbor", DEAL_A, input({ title: "Supplier day, Bergen", due: "2026-12-20", owner_them: "Maria Test" }));
  const b = ws.create(owner.id, "harbor", DEAL_A, input({ title: "Intro to the CFO", kind: "introduction", due: "2026-12-05" }));
  assert.equal(ws.openCount(owner.id, "harbor", DEAL_A), 2);
  assert.deepEqual(ws.list(owner.id, "harbor", DEAL_A).map((r) => r.title), ["Intro to the CFO", "Supplier day, Bergen"], "due soonest first");
  assert.equal(a.space_id, A.id, "stamped with the deal's space");
  assert.deepEqual([a.status, a.created_by], ["idea", owner.id]);
  assert.equal(ws.get(owner.id, "harbor", DEAL_A, a.id).owner_them, "Maria Test");
  const moved = ws.update(owner.id, "harbor", DEAL_A, a.id, { status: "agreed", next_step: "Send the invite" });
  assert.deepEqual([moved.status, moved.next_step], ["agreed", "Send the invite"]);
  const logAfterMove = ws.changes(owner.id, "harbor", DEAL_A);
  assert.deepEqual(logAfterMove.map((c) => [c.kind, c.title, c.from_status, c.to_status]), [["status", "Supplier day, Bergen", "idea", "agreed"], ["created", "Intro to the CFO", null, "idea"], ["created", "Supplier day, Bergen", null, "idea"]], "newest first");
  ws.update(owner.id, "harbor", DEAL_A, a.id, { status: "agreed" });
  assert.equal(ws.changes(owner.id, "harbor", DEAL_A).length, 3, "no change, no log line");
  ws.update(owner.id, "harbor", DEAL_A, a.id, { owner_us: "Anna Test" });
  assert.equal(ws.changes(owner.id, "harbor", DEAL_A)[0].kind, "updated");
  ws.update(owner.id, "harbor", DEAL_A, b.id, { status: "done" });
  assert.equal(ws.openCount(owner.id, "harbor", DEAL_A), 1);
  assert.equal(ws.list(owner.id, "harbor", DEAL_A).at(-1)?.title, "Intro to the CFO", "done work moves below the open work");
  assert.throws(() => ws.get(owner.id, "harbor", DEAL_A, "wk_missing"), (e: any) => e.status === 404);
  assert.throws(() => ws.update(owner.id, "harbor", DEAL_A, "wk_missing", { status: "done" }), (e: any) => e.status === 404);
});

test("a view shows no space, creator or workspace key; the log has no update or delete method", () => {
  const w = ws.list(owner.id, "harbor", DEAL_A)[0];
  assert.deepEqual(Object.keys(workstreamView(w)).sort(), ["created_at", "deal_id", "due", "id", "kind", "next_step", "open", "owner_them", "owner_us", "proof_ref", "status", "title", "updated_at"]);
  const surface = Object.getOwnPropertyNames(Object.getPrototypeOf(ws));
  assert.ok(!surface.some((m) => /deleteChange|updateChange|editChange|removeChange/.test(m)), "append only");
  const sql = (store.database.prepare("SELECT sql FROM sqlite_master WHERE name = 'workstreams'").get() as { sql: string }).sql;
  for (const col of ["id", "workspace", "space_id", "opportunity_id", "kind", "title", "owner_us", "owner_them", "status", "next_step", "due", "proof_ref", "created_by", "created_at", "updated_at"]) assert.match(sql, new RegExp(`\\b${col}\\b`), col);
});

test("an account holds at most 200 workstreams", () => {
  const D = "44444444-4444-4444-8444-444444444444";
  for (let i = 0; i < WORKSTREAMS_PER_DEAL_MAX; i++) ws.create(owner.id, "harbor", D, input({ title: `W${i}` }));
  assert.throws(() => ws.create(owner.id, "harbor", D, input({ title: "one too many" })), (e: any) => e.status === 400);
});

// ---------- the schema is additive and safe on an old database ----------

test("the schema is idempotent and leaves existing rows alone; a database without the tables gets them", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE deal_postits (id TEXT PRIMARY KEY, text TEXT)");
  db.prepare("INSERT INTO deal_postits VALUES ('p1', 'keep me')").run();
  db.exec(WORKSTREAM_SCHEMA);
  db.exec(WORKSTREAM_SCHEMA);
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
  for (const t of ["workstreams", "workstream_changes", "workstream_proposals"]) assert.ok(names.includes(t), t);
  assert.equal((db.prepare("SELECT text FROM deal_postits").get() as { text: string }).text, "keep me");
});

// ---------- proposals ----------

test("a proposal changes nothing until it is confirmed; confirming makes the workstream and logs it as from a proposal; a replay is the same proposal", () => {
  const D = "55555555-5555-4555-8555-555555555555";
  const p = ws.propose(owner.id, "harbor", D, { raw: { title: "Symposium in March", kind: "event", status: "agreed", due: "2027-03-10" } }, { by: "listener", meeting_id: "lv_1", quote: "We will host it on 10 March." });
  assert.equal(p.created, true);
  assert.equal(ws.list(owner.id, "harbor", D).length, 0, "nothing was written to the workstreams");
  assert.equal(ws.pending(owner.id, "harbor", D).length, 1);
  const again = ws.propose(owner.id, "harbor", D, { raw: { title: "Symposium in March", kind: "event", status: "agreed", due: "2027-03-10" } }, { by: "listener", meeting_id: "lv_1", quote: "x" });
  assert.deepEqual([again.created, again.proposal.id], [false, p.proposal.id], "same meeting, same content");
  assert.equal(ws.propose(owner.id, "harbor", D, { raw: { title: "Symposium in March", kind: "event", status: "agreed", due: "2027-03-10" } }, { by: "listener", meeting_id: "lv_2" }).created, true, "another meeting is another proposal");
  const out = ws.confirm(owner.id, "harbor", D, p.proposal.id);
  assert.equal(out.proposal.status, "confirmed");
  assert.deepEqual([out.workstream.title, out.workstream.status, out.workstream.due], ["Symposium in March", "agreed", "2027-03-10"]);
  const log = ws.changes(owner.id, "harbor", D);
  assert.deepEqual([log[0].kind, log[0].source, log[0].meeting_id], ["created", "proposal", "lv_1"]);
  assert.throws(() => ws.confirm(owner.id, "harbor", D, p.proposal.id), (e: any) => e.status === 409, "decided once");
  assert.throws(() => ws.dismiss(owner.id, "harbor", D, p.proposal.id), (e: any) => e.status === 409);
  assert.equal(ws.pending(owner.id, "harbor", D).length, 1, "the other is still waiting");
});

test("a change proposal updates an open workstream when confirmed; a dismissed one is kept as a record and changes nothing", () => {
  const D = "66666666-6666-4666-8666-666666666666";
  const w = ws.create(owner.id, "harbor", D, input({ title: "Peer group", kind: "peer_group", status: "proposed" }));
  const up = ws.propose(owner.id, "harbor", D, { workstream_id: w.id, raw: { status: "agreed", owner_them: "Maria Test" } }, { by: "listener", meeting_id: "lv_3", quote: "Maria agreed to host." });
  assert.equal(up.proposal.kind, "update");
  assert.equal(up.proposal.workstream_title, "Peer group");
  assert.equal(ws.get(owner.id, "harbor", D, w.id).status, "proposed");
  const no = ws.propose(owner.id, "harbor", D, { workstream_id: w.id, raw: { status: "dropped" } }, { by: "listener", meeting_id: "lv_3" });
  ws.dismiss(owner.id, "harbor", D, no.proposal.id);
  assert.equal(ws.get(owner.id, "harbor", D, w.id).status, "proposed", "dismissed: unchanged");
  assert.equal((store.database.prepare("SELECT status FROM workstream_proposals WHERE id = ?").get(no.proposal.id) as { status: string }).status, "dismissed", "the row stays");
  const done = ws.confirm(owner.id, "harbor", D, up.proposal.id);
  assert.deepEqual([done.workstream.status, done.workstream.owner_them], ["agreed", "Maria Test"]);
  assert.deepEqual(ws.changes(owner.id, "harbor", D)[0].source, "proposal");
  assert.throws(() => ws.propose(owner.id, "harbor", D, { workstream_id: "wk_nope", raw: { status: "agreed" } }, { by: "bot" }), (e: any) => e.status === 404, "a change names a workstream of this deal");
  assert.throws(() => ws.propose(owner.id, "harbor", D, { workstream_id: w.id, raw: { status: "bogus" } }, { by: "bot" }), (e: any) => e.status === 400, "validated when proposed");
  assert.throws(() => ws.propose(owner.id, "harbor", D, { raw: {} }, { by: "bot" }), (e: any) => e.status === 400, "a new one needs a title");
});

test("confirming is atomic: a proposal whose workstream was removed from under it fails whole and stays pending", () => {
  const D = "77777777-7777-4777-8777-777777777777";
  const w = ws.create(owner.id, "harbor", D, input({ title: "Gone soon" }));
  const up = ws.propose(owner.id, "harbor", D, { workstream_id: w.id, raw: { status: "agreed" } }, { by: "listener", meeting_id: "lv_4" });
  store.database.prepare("DELETE FROM workstreams WHERE id = ?").run(w.id);
  assert.throws(() => ws.confirm(owner.id, "harbor", D, up.proposal.id), (e: any) => e.status === 404);
  assert.equal(ws.pending(owner.id, "harbor", D).length, 1, "still waiting");
});

test("at most 40 proposals wait on one account", () => {
  const D = "88888888-8888-4888-8888-888888888888";
  for (let i = 0; i < 40; i++) ws.propose(owner.id, "harbor", D, { raw: { title: `Idea ${i}` } }, { by: "bot" });
  assert.throws(() => ws.propose(owner.id, "harbor", D, { raw: { title: "Idea 41" } }, { by: "bot" }), (e: any) => e.status === 429);
});

// ---------- the wall ----------

const status = (fn: () => unknown): number => {
  try { fn(); return 200; } catch (e: any) { return e.status ?? 500; }
};

test("a held associate reads and writes the deals of their own space only; another space, another workspace and a missing deal are all 404", () => {
  const w = ws.create(assoc.id, "harbor", DEAL_A, input({ title: "Associate work" }));
  assert.equal(ws.list(assoc.id, "harbor", DEAL_A).some((r) => r.id === w.id), true);
  assert.equal(status(() => ws.update(assoc.id, "harbor", DEAL_A, w.id, { status: "agreed" })), 200);
  assert.equal(status(() => ws.list(assoc.id, "harbor", DEAL_B)), 404, "a deal of another space");
  assert.equal(status(() => ws.create(assoc.id, "harbor", DEAL_B, input())), 404);
  assert.equal(status(() => ws.list(assoc.id, "summit", DEAL_G)), 404, "another workspace");
  assert.equal(status(() => ws.list(assoc.id, "summit", DEAL_A)), 404, "the deal id in the wrong workspace is in no space the person holds");
  assert.equal(ws.openCount(assoc.id, "harbor", DEAL_B), 0, "a count never leaks that work exists");
  assert.equal(status(() => ws.changes(assoc.id, "harbor", DEAL_B)), 404);
  assert.equal(status(() => ws.pending(assoc.id, "harbor", DEAL_B)), 404);
  // Rows keyed by another workspace never match, whoever asks.
  assert.equal(ws.list(owner.id, "summit", DEAL_A).length, 0);
  assert.equal(status(() => ws.get(owner.id, "summit", DEAL_A, w.id)), 404, "an id read through the other workspace is not found");
});

test("a viewer reads and cannot write; a person in another space and another workspace sees nothing", () => {
  const any = ws.list(owner.id, "harbor", DEAL_A)[0];
  assert.equal(status(() => ws.list(viewer.id, "harbor", DEAL_A)), 200);
  assert.equal(ws.openCount(viewer.id, "harbor", DEAL_A) > 0, true);
  assert.equal(status(() => ws.create(viewer.id, "harbor", DEAL_A, input())), 404, "a viewer's write is refused as a missing deal, as for deals");
  assert.equal(status(() => ws.update(viewer.id, "harbor", DEAL_A, any.id, { status: "done" })), 404);
  const p = ws.propose(owner.id, "harbor", DEAL_A, { raw: { title: "Viewer cannot decide" } }, { by: "listener", meeting_id: "lv_9" });
  assert.equal(status(() => ws.confirm(viewer.id, "harbor", DEAL_A, p.proposal.id)), 404);
  assert.equal(status(() => ws.dismiss(viewer.id, "harbor", DEAL_A, p.proposal.id)), 404);
  assert.equal(status(() => ws.list(assocB.id, "harbor", DEAL_A)), 404);
  assert.equal(status(() => ws.list(gassoc.id, "harbor", DEAL_A)), 404);
  assert.equal(status(() => ws.list(gassoc.id, "summit", DEAL_G)), 200);
});

test("a partner works in every space of the workspace and in no other; a person never held keeps today's rule (their own world)", () => {
  assert.equal(status(() => ws.create(partner.id, "harbor", DEAL_B, input({ title: "Partner work" }))), 200);
  assert.equal(status(() => ws.list(partner.id, "harbor", DEAL_A)), 200);
  assert.equal(status(() => ws.list(partner.id, "summit", DEAL_G)), 404, "a partner of harbor has no seat in summit");
  assert.equal(status(() => ws.create(plain.id, "harbor", DEAL_A, input({ title: "Plain" }))), 200, "not held: as for deals");
});

test("a bot bound to a space reaches that space only; it cannot confirm or dismiss even there", () => {
  const bound = <T>(space: string, fn: () => T): T => runAs({ bot_id: "bot_1", bot_name: "Scribe", space_id: space }, fn, { write: true });
  assert.equal(status(() => bound(A.id, () => ws.list(owner.id, "harbor", DEAL_A))), 200);
  assert.equal(status(() => bound(A.id, () => ws.list(owner.id, "harbor", DEAL_B))), 404, "the bot's owner reaches the deal, the bot's lane does not");
  assert.equal(status(() => bound(A.id, () => ws.propose(owner.id, "harbor", DEAL_B, { raw: { title: "Bot out of space" } }, { by: "bot" }))), 404);
  const made = bound(A.id, () => ws.propose(owner.id, "harbor", DEAL_A, { raw: { title: "Bot idea" } }, { by: "bot" }));
  assert.equal(made.proposal.bot_id, "bot_1");
  assert.equal(status(() => bound(A.id, () => ws.confirm(owner.id, "harbor", DEAL_A, made.proposal.id))), 403, "a bot proposes; a person decides");
  assert.equal(status(() => bound(A.id, () => ws.dismiss(owner.id, "harbor", DEAL_A, made.proposal.id))), 403);
  assert.equal(ws.pending(owner.id, "harbor", DEAL_A).some((x) => x.id === made.proposal.id), true, "still pending");
  const entry = bound(A.id, () => ws.create(owner.id, "harbor", DEAL_A, input({ title: "Made by a bot" })));
  assert.equal(entry.title, "Made by a bot");
  assert.equal(ws.changes(owner.id, "harbor", DEAL_A).find((c) => c.title === "Made by a bot")?.bot_id, "bot_1", "the log names the bot");
});

test("moving a deal to another space moves the stamp with it, and the wall follows the deal", () => {
  const D = "99999999-9999-4999-8999-999999999999";
  store.spaces.placeDeal("harbor", D, A.id, owner.id);
  const w = ws.create(owner.id, "harbor", D, input({ title: "Travels with the deal" }));
  ws.propose(owner.id, "harbor", D, { raw: { title: "Proposal that travels" } }, { by: "bot" });
  assert.equal(status(() => ws.list(assoc.id, "harbor", D)), 200);
  store.spaces.moveDeal("harbor", D, B.id, owner.id);
  assert.equal(status(() => ws.list(assoc.id, "harbor", D)), 404, "no longer in the associate's space");
  assert.equal(status(() => ws.list(assocB.id, "harbor", D)), 200);
  for (const t of ["workstreams", "workstream_changes", "workstream_proposals"]) assert.equal((store.database.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE opportunity_id = ? AND space_id <> ?`).get(D, B.id) as { n: number }).n, 0, `${t} restamped`);
  assert.equal(ws.get(assocB.id, "harbor", D, w.id).title, "Travels with the deal", "the rows themselves never change");
});

// ---------- the person's own data ----------

test("export and count cover the three tables; deleting the account blanks the person on shared work and log rows, keeps them, and deletes only what holds no shared value", () => {
  const u = person("leaver@example.com");
  store.spaces.isPlatformOwner = (id) => id === owner.id || id === u.id;
  const D = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const w = ws.create(u.id, "harbor", D, input({ title: "Leaver work" }));
  ws.update(u.id, "harbor", D, w.id, { status: "agreed" });
  ws.propose(u.id, "harbor", D, { raw: { title: "Still waiting idea" } }, { by: "bot" });
  const decided = ws.propose(u.id, "harbor", D, { raw: { title: "Decided idea" } }, { by: "bot" });
  ws.dismiss(u.id, "harbor", D, decided.proposal.id);
  assert.deepEqual(ws.countFor(u.id), { workstreams: 1, workstream_changes: 2, workstream_proposals: 2 });
  assert.equal((ws.exportFor(u.id).workstreams as unknown[]).length, 1);
  assert.equal((store.exportUser(u.id) as any).workstream_proposals.length, 2, "the account export carries them");
  assert.equal(w.id.startsWith("wk_"), true);
  store.deleteUserData(u.id);
  assert.deepEqual(ws.countFor(u.id), { workstreams: 0, workstream_changes: 0, workstream_proposals: 0 }, "nothing is attributed to the account any more");
  const kept = ws.list(owner.id, "harbor", D);
  assert.deepEqual(kept.map((r) => [r.title, r.status, r.created_by]), [["Leaver work", "agreed", ""]], "the shared workstream stays, with no author");
  assert.equal(ws.changes(owner.id, "harbor", D).length, 2, "and its log stays");
  assert.deepEqual((store.database.prepare("SELECT DISTINCT actor_id FROM workstream_changes WHERE opportunity_id = ?").all(D) as { actor_id: string }[]).map((r) => r.actor_id), [""]);
  assert.deepEqual(ws.pending(owner.id, "harbor", D).map((p) => (p.payload as any).title), ["Still waiting idea"], "a proposal still waiting stays; the decided one is gone");
  assert.equal((store.database.prepare("SELECT COUNT(*) AS n FROM workstream_proposals WHERE opportunity_id = ? AND status <> 'pending'").get(D) as { n: number }).n, 0);
  store.spaces.isPlatformOwner = (id) => id === owner.id;
});

// ---------- review fixes ----------

test("a pending proposal's quote is shown only to a caller who may open the proposal owner's meeting; others get the proposal without it", () => {
  const D = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  store.spaces.placeDeal("harbor", D, A.id, owner.id);
  ws.propose(owner.id, "harbor", D, { raw: { title: "Supplier day, Bergen" } }, { by: "listener", meeting_id: "lv_q", quote: "Maria said we will host it." });
  const quoteFor = (id: string) => ws.pending(id, "harbor", D)[0].quote;
  assert.equal(quoteFor(owner.id), "Maria said we will host it.", "the owner");
  assert.equal(quoteFor(assoc.id), "Maria said we will host it.", "a member of the space");
  assert.equal(quoteFor(viewer.id), "Maria said we will host it.", "a viewer of the space");
  assert.equal(quoteFor(partner.id), "Maria said we will host it.", "a partner of the workspace");
  assert.equal(quoteFor(plain.id), "", "a person never held, who cannot open the owner's meeting");
  assert.equal(ws.pending(plain.id, "harbor", D)[0].payload && (ws.pending(plain.id, "harbor", D)[0].payload as { title: string }).title, "Supplier day, Bergen", "the proposal itself is still there");
  const own = ws.propose(plain.id, "harbor", D, { raw: { title: "Plain idea" } }, { by: "person", meeting_id: "lv_p", quote: "Plain's own words" });
  assert.equal(ws.pending(plain.id, "harbor", D).find((p) => p.id === own.proposal.id)!.quote, "Plain's own words", "their own proposal");
});

test("proposal dedupe matches pending rows only: a decided proposal can be made again, and a replay of a pending one returns it with its real status", () => {
  const D = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const raw = { title: "Peer group, Oslo", kind: "peer_group" };
  const first = ws.propose(owner.id, "harbor", D, { raw }, { by: "bot", meeting_id: null });
  const replay = ws.propose(owner.id, "harbor", D, { raw }, { by: "bot", meeting_id: null });
  assert.deepEqual([replay.created, replay.proposal.id, replay.proposal.status], [false, first.proposal.id, "pending"]);
  ws.dismiss(owner.id, "harbor", D, first.proposal.id);
  const again = ws.propose(owner.id, "harbor", D, { raw }, { by: "bot", meeting_id: null });
  assert.equal(again.created, true, "a dismissed idea may return");
  assert.notEqual(again.proposal.id, first.proposal.id);
  assert.equal(again.proposal.status, "pending");
  ws.confirm(owner.id, "harbor", D, again.proposal.id);
  const third = ws.propose(owner.id, "harbor", D, { raw }, { by: "bot", meeting_id: null });
  assert.deepEqual([third.created, third.proposal.status], [true, "pending"], "after a confirm the same words are a new proposal, never the old confirmed row");
  assert.equal((store.database.prepare("SELECT COUNT(*) AS n FROM workstream_proposals WHERE opportunity_id = ?").get(D) as { n: number }).n, 3);
});

test("confirming a change is refused with 409 when the workstream is no longer open or changed after the proposal; the proposal stays pending", () => {
  const D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const mk = (title: string) => ws.create(owner.id, "harbor", D, input({ title, status: "proposed" }));
  const closed = mk("Closed meanwhile");
  const edited = mk("Edited meanwhile");
  const fresh = mk("Untouched");
  const pc = ws.propose(owner.id, "harbor", D, { workstream_id: closed.id, raw: { status: "agreed" } }, { by: "listener", meeting_id: "lv_c1" });
  const pe = ws.propose(owner.id, "harbor", D, { workstream_id: edited.id, raw: { owner_them: "Maria Test" } }, { by: "listener", meeting_id: "lv_c2" });
  const pf = ws.propose(owner.id, "harbor", D, { workstream_id: fresh.id, raw: { status: "agreed" } }, { by: "listener", meeting_id: "lv_c3" });
  // Closed: its status is done, though its last change is older than the proposal.
  store.database.prepare("UPDATE workstreams SET status = 'done', updated_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(closed.id);
  // Edited: someone changed it after the proposal was made.
  store.database.prepare("UPDATE workstreams SET next_step = 'moved', updated_at = '2999-01-01T00:00:00.000Z' WHERE id = ?").run(edited.id);
  assert.throws(() => ws.confirm(owner.id, "harbor", D, pc.proposal.id), (e: any) => e.status === 409 && /no longer open/.test(e.message));
  assert.throws(() => ws.confirm(owner.id, "harbor", D, pe.proposal.id), (e: any) => e.status === 409 && /changed after/.test(e.message));
  assert.equal(ws.get(owner.id, "harbor", D, closed.id).status, "done", "nothing was written");
  assert.equal(ws.get(owner.id, "harbor", D, edited.id).owner_them, "");
  assert.equal(ws.pending(owner.id, "harbor", D).length, 3, "all three still wait: the person dismisses or decides again");
  assert.equal(ws.confirm(owner.id, "harbor", D, pf.proposal.id).workstream.status, "agreed", "an untouched one confirms as before");
  ws.dismiss(owner.id, "harbor", D, pc.proposal.id);
  ws.dismiss(owner.id, "harbor", D, pe.proposal.id);
});
