// The shelf: bots add what they use to make deliverables, the owner curates. Workspace wall, lane lock, sibling reads, owner-only curation,
// one Standard per slot, limits, and the /api/me standards list.
import assert from "node:assert/strict";
import test from "node:test";
import { shelfHtml } from "../web/mandate-shelf.js";
import { setup } from "./bot-fixture.ts";

const t = await setup();
const { call, store } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const other = await t.signUp("other@example.com");
const A = await t.makeBot(owner, "Shelf A");
const B = await t.makeBot(owner, "Shelf B");
const G = await t.makeBot(owner, "Shelf Summit");
const U = await t.makeBot(owner, "Unlocked");
const O = await t.makeBot(other, "Their bot");
for (const [bot, ws, cookie] of [[A, "harbor", owner], [B, "harbor", owner], [G, "summit", owner], [O, "harbor", other]] as const) {
  const r = await call(cookie, `/api/bots/${bot.id}/lane`, "PUT", { lane: { purpose: `${bot.name} lane`, workspaces: [ws] } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}
const entry = (o: Record<string, unknown> = {}) => ({ workspace: "harbor", kind: "template", deliverable_type: "QBR ", title: "QBR shape", when_to_use: "Quarterly review with a buyer", body: "## Structure\n1. Results", ...o });
const add = (token: string, o: Record<string, unknown> = {}) => call(token, "/api/shelf", "POST", entry(o));

test("a bot adds to its bound workspace; the type is normalised and the change is logged without text", async () => {
  const r = await add(A.token);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual([r.json.deliverable_type, r.json.version, r.json.status, r.json.added_by.name], ["qbr", 1, "active", "Shelf A"]);
  const row = t.changes("record_type = 'shelf' AND record_id = ?", r.json.id)[0];
  assert.deepEqual([row.op, row.source, row.bot_id], ["shelf_add", "bot", A.id]);
  assert.ok(!row.after_json.includes("QBR shape") && !row.after_json.includes("Structure"), "no title or text in the log");
});

test("refused for an unbound workspace and for an unlocked lane", async () => {
  const wall = await add(A.token, { workspace: "summit" });
  assert.equal(wall.status, 403);
  assert.match(wall.json.error, /not bound to the summit/);
  const locked = await add(U.token);
  assert.equal(locked.status, 403);
  assert.match(locked.json.error, /Lane not locked yet/);
  assert.equal((await call(U.token, "/api/shelf")).json.entries.length, 0, "an unlocked bot is bound to nothing");
});

test("a sibling reads and reuses; the workspace wall and other owners hold", async () => {
  const mine = (await add(A.token, { title: "Proposal outline", deliverable_type: "proposal" })).json;
  const sib = await call(B.token, "/api/shelf?ws=harbor");
  assert.ok(sib.json.entries.some((e: any) => e.id === mine.id), "the sibling sees it");
  assert.ok(!("body" in sib.json.entries[0]), "the list carries no text");
  assert.equal((await call(B.token, `/api/shelf/${mine.id}`)).json.body, "## Structure\n1. Results");
  assert.equal((await call(B.token, "/api/shelf?ws=summit")).status, 403);
  assert.equal((await call(G.token, `/api/shelf/${mine.id}`)).status, 404, "a Summit bot never reads an OIDC entry");
  assert.equal((await call(G.token, "/api/shelf")).json.entries.length, 0);
  assert.equal((await call(O.token, `/api/shelf/${mine.id}`)).status, 404, "another owner's bot cannot see it");
  assert.equal((await call(O.token, "/api/shelf?ws=harbor")).json.entries.length, 0);
  assert.equal((await call(other, "/api/shelf")).json.entries.length, 0);
});

test("a Summit entry never shows on the Harbor list", async () => {
  const g = (await add(G.token, { workspace: "summit", title: "Summit one-pager", deliverable_type: "one-pager" })).json;
  const harbor = (await call(owner, "/api/shelf?ws=harbor")).json.entries;
  assert.ok(!harbor.some((e: any) => e.id === g.id));
  assert.ok((await call(owner, "/api/shelf?ws=summit")).json.entries.some((e: any) => e.id === g.id));
});

test("only the adder edits; an edit bumps the version and keeps the old text", async () => {
  const e = (await add(A.token, { title: "Follow-up email", kind: "email", deliverable_type: "follow-up email" })).json;
  assert.equal((await call(B.token, `/api/shelf/${e.id}`, "PATCH", { title: "Hijack" })).status, 403);
  assert.equal((await call(O.token, `/api/shelf/${e.id}`, "PATCH", { title: "Hijack" })).status, 404);
  const r = await call(A.token, `/api/shelf/${e.id}`, "PATCH", { body: "Hi, thank you for today." });
  assert.deepEqual([r.status, r.json.version], [200, 2]);
  const d = (await call(A.token, `/api/shelf/${e.id}`)).json;
  assert.deepEqual(d.versions.map((v: any) => v.version), [2, 1]);
  const old = store.prepare("SELECT snapshot_json FROM shelf_versions WHERE entry_id = ? AND version = 1").get(e.id) as { snapshot_json: string };
  assert.match(old.snapshot_json, /Results/);
  assert.equal((await call(A.token, `/api/shelf/${e.id}`, "PATCH", { body: "Hi, thank you for today." })).status, 400, "no empty version bumps");
  const person = await call(owner, `/api/shelf/${e.id}`, "PATCH", { title: "Follow-up, shorter" });
  assert.deepEqual([person.status, person.json.version], [200, 3], "the owner edits in the browser");
});

test("only the owner marks Standard, retires and restores, and a slot has one Standard", async () => {
  const first = (await add(A.token, { title: "Std one", deliverable_type: "discussion document" })).json;
  const second = (await add(B.token, { title: "Std two", deliverable_type: "discussion document" })).json;
  for (const op of ["standard", "retire", "restore"]) {
    assert.equal((await call(A.token, `/api/shelf/${first.id}/${op}`, "POST", {})).status, 403, `a bot cannot ${op}`);
    assert.equal((await call(other, `/api/shelf/${first.id}/${op}`, "POST", {})).status, 404);
  }
  assert.equal((await call(owner, `/api/shelf/${first.id}/standard`, "POST", {})).json.status, "standard");
  assert.equal((await call(owner, `/api/shelf/${second.id}/standard`, "POST", {})).json.status, "standard");
  const list = (await call(owner, "/api/shelf?ws=harbor&type=discussion%20document")).json.entries;
  assert.deepEqual(list.map((e: any) => [e.title, e.status]), [["Std two", "standard"], ["Std one", "active"]], "the old Standard is demoted; Standard sorts first");
  // A bot editing the Standard takes the badge off until the owner marks it again.
  const edited = await call(B.token, `/api/shelf/${second.id}`, "PATCH", { title: "Std two v2" });
  assert.equal(edited.json.status, "active");
  assert.match(edited.json.message, /no longer Standard/);
});

test("retired entries are hidden until asked for, and restore brings them back", async () => {
  const e = (await add(A.token, { title: "To retire", deliverable_type: "one-pager" })).json;
  assert.equal((await call(owner, `/api/shelf/${e.id}/retire`, "POST", {})).json.status, "retired");
  assert.ok(!(await call(B.token, "/api/shelf?ws=harbor")).json.entries.some((x: any) => x.id === e.id));
  assert.ok((await call(B.token, "/api/shelf?ws=harbor&all=1")).json.entries.some((x: any) => x.id === e.id));
  assert.equal((await call(B.token, `/api/shelf/${e.id}`)).status, 404);
  assert.equal((await call(A.token, `/api/shelf/${e.id}`, "PATCH", { title: "x1" })).status, 409);
  assert.equal((await call(owner, `/api/shelf/${e.id}/standard`, "POST", {})).status, 409, "restore before marking Standard");
  assert.equal((await call(owner, `/api/shelf/${e.id}/restore`, "POST", {})).json.status, "active");
  assert.ok((await call(B.token, "/api/shelf?ws=harbor")).json.entries.some((x: any) => x.id === e.id));
});

test("GET /api/me lists the standards, titles only, for the bound workspaces", async () => {
  const me = (await call(B.token, "/api/me")).json;
  assert.equal(me.shelf.url, "/api/shelf");
  const std = (await add(A.token, { title: "Std for me", deliverable_type: "qbr", kind: "skill" })).json;
  await call(owner, `/api/shelf/${std.id}/standard`, "POST", {});
  const after = (await call(B.token, "/api/me")).json.shelf.standards;
  assert.deepEqual(after.find((x: any) => x.id === std.id), { workspace: "harbor", deliverable_type: "qbr", kind: "skill", title: "Std for me", id: std.id });
  assert.equal((await call(G.token, "/api/me")).json.shelf.standards.some((x: any) => x.id === std.id), false);
  assert.equal((await call(O.token, "/api/me")).json.shelf.standards.length, 0);
});

test("limits: sizes, kinds, links, a body or a link, and 50 adds a day", async () => {
  assert.equal((await add(A.token, { title: "x".repeat(121) })).status, 400);
  assert.equal((await add(A.token, { when_to_use: "y".repeat(601) })).status, 400);
  assert.equal((await add(A.token, { kind: "poem" })).status, 400);
  assert.equal((await add(A.token, { body: "z".repeat(40 * 1024 + 1) })).status, 413);
  assert.equal((await add(A.token, { body: "z".repeat(40 * 1024), title: "Full size" })).status, 201);
  assert.equal((await add(A.token, { link: "http://drive.google.com/x" })).status, 400);
  assert.equal((await add(A.token, { body: "", link: "https://drive.google.com/file/d/1", title: "Link only" })).status, 201);
  assert.equal((await add(A.token, { body: "", title: "Empty" })).status, 400);
  assert.equal((await add(A.token, { colour: "red" })).status, 400);
  const C = await t.makeBot(owner, "Busy");
  await call(owner, `/api/bots/${C.id}/lane`, "PUT", { lane: { purpose: "Busy lane", workspaces: ["harbor"] } });
  for (let i = 0; i < 50; i++) assert.equal((await add(C.token, { title: `Entry ${i}` })).status, 201);
  assert.equal((await add(C.token, { title: "One too many" })).status, 429);
});

test("only a bot adds: the browser session is told how to curate", async () => {
  assert.equal((await call(owner, "/api/shelf", "POST", entry())).status, 400);
  assert.equal((await call("", "/api/shelf")).status, 401);
});

test("the Shelf section groups by type, escapes what bots wrote and shows only https links", () => {
  const e = { id: "a", title: "<img src=x>", kind: "template", deliverable_type: "qbr", status: "standard", standard: true, version: 2, when_to_use: "w", added_by: { name: "Bot" }, created_at: "2026-11-18T10:00:00Z", updated_at: "2026-11-18T10:00:00Z", link: "javascript:alert(1)", body_bytes: 10 };
  const html = shelfHtml([e, { ...e, id: "b", status: "retired", standard: false, link: "https://drive.google.com/x" }], "Harbor");
  assert.ok(!html.includes("<img") && html.includes("&lt;img"));
  assert.ok(!html.includes("javascript:") && html.includes('href="https://drive.google.com/x"'));
  assert.match(html, /data-sres="b"/);
  assert.match(html, /data-sret="a"/);
  assert.ok(!/data-sstd="a"/.test(html), "a Standard has no Mark standard button");
});
