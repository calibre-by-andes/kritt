import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import type { AddressInfo } from "node:net";
import { createSpaceFeedRoutes, readSpaceFeed } from "../src/space-feed.ts";
import { HttpError, type User } from "../src/store.ts";
import { CHANGE_LOG_SQL } from "../src/bot-store.ts";
import { SPACES_SCHEMA } from "../src/spaces-store.ts";
import { DEAL_CASES_SCHEMA } from "../src/deal-cases-store.ts";
import { WORKSTREAM_SCHEMA } from "../src/workstream-store.ts";

const sample = JSON.parse(readFileSync(new URL("./fixtures/space-feed.json", import.meta.url),"utf8"));
const earlier="2026-12-04T00:00:00.000Z";
const change="2026-12-04T00:00:01.000Z";
function data() {
  const db = new DatabaseSync(":memory:");
  for (const schema of [CHANGE_LOG_SQL,SPACES_SCHEMA,DEAL_CASES_SCHEMA,WORKSTREAM_SCHEMA]) db.exec(schema);
  for (const id of ["sample-alfa", "sample-beta", "old-sample"]) {
    db.prepare("INSERT INTO spaces (id,workspace,name,brand,created_at,updated_at,archived_at) VALUES (?,'harbor',?,'sample',?,?,?)")
      .run(id,id,earlier,earlier,id === "old-sample" ? earlier : null);
  }
  for (const [seat, title] of [["alfa","Alfa Eksempel AS"],["beta","Beta Eksempel AS"]]) {
    db.prepare("INSERT INTO deal_spaces (workspace,opportunity_id,space_id,updated_at) VALUES ('harbor',?,?,?)").run("deal-"+seat,"sample-"+seat,earlier);
    db.prepare("INSERT INTO deal_cases (id,owner_id,workspace,opportunity_id,title,created_at,updated_at) VALUES (?,'fixture','harbor',?,?,?,?)").run("case-"+seat,"deal-"+seat,title,earlier,earlier);
    db.prepare("INSERT INTO change_log (id,user_id,workspace,record_type,record_id,op,before_json,after_json,created_at,source) VALUES (?,'fixture','harbor','deal',?,'set_stage',?,?,?,'ui')")
      .run("change-"+seat,"deal-"+seat,'{"stage":"DISCOVERY"}','{"stage":"REVIEW"}',change);
  }
  return db;
}
test("scope and service auth: only the requested space; fixture matches live HTTP shape", async t => {
  const db = data(); t.after(() => db.close());
  let route!: Parameters<Parameters<ReturnType<typeof createSpaceFeedRoutes>["mount"]>[0]["on"]>[2];
  createSpaceFeedRoutes({ db, authorize: req => {
    if (req.headers.authorization !== "Bearer fixture-control") throw new HttpError(401,"Unauthorized");
    return {} as User;
  }}).mount({ on(method, path, fn) {
    assert.equal(method,"GET"); assert.equal(path,"/api/service/space-feed"); route=fn;
  }, send(res,status,body) { res.writeHead(status,{ "content-type":"application/json" }).end(JSON.stringify(body)); } });
  const s = createServer((req,res) => {
    route(req,res,new URL(req.url ?? "", "http://fixture.test"),{},null)
      .catch(e=>res.writeHead(e instanceof HttpError ? e.status : 500).end());
  });
  await new Promise<void>(resolve=>s.listen(0,"127.0.0.1",resolve));
  t.after(() => new Promise<void>(resolve=> { s.close(()=>resolve()); s.closeAllConnections(); }));
  const url = "http://127.0.0.1:"+(s.address() as AddressInfo).port+"/api/service/space-feed?space=sample-beta";
  assert.equal((await fetch(url)).status,401);
  const headers = {authorization:"Bearer fixture-control"};
  const result = await fetch(url,{headers});
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),sample);
  assert.equal((await fetch(url+"&space=sample-alfa",{headers})).status,400);
});
test("cursor pagination emits only allowed fields and gives no pre-assignment rows", () => {
  const db=data();
  try {
    const seed = readSpaceFeed(db,"sample-beta",null,20);
    const insert=db.prepare("INSERT INTO change_log (id,user_id,workspace,record_type,record_id,op,before_json,after_json,created_at,source) VALUES (?,'fixture','harbor',?,?,?,'null',?,?,'ui')");
    insert.run("note-row","case","case-beta","case_note_add",'{"note_id":"note-beta","text":"sample private note"}',"2026-12-04T00:00:02.000Z");
    insert.run("note-other","case","case-alfa","case_note_add",'{"note_id":"note-alfa","text":"other sample note"}',"2026-12-04T00:00:02.000Z");
    insert.run("note-old","case","case-beta","case_note_add",'{"note_id":"old-note"}',"2026-12-03T23:59:59.000Z");
    db.prepare("INSERT INTO workstream_changes (id,workspace,space_id,opportunity_id,workstream_id,kind,title,to_status,at,actor_id,source,summary) VALUES (?,'harbor','sample-beta',?,?,'status',?,'active',?,'fixture','manual','Not exported')")
      .run("work-change","deal-beta","work-beta","Sample work","2026-12-04T00:00:03.000Z");
    const page = readSpaceFeed(db,"sample-beta",seed.cursor,1);
    assert.equal(page.has_more,true);
    assert.deepEqual(page.changes,[{ id:"note-row",kind:"kritt.note.added",deal_id:"deal-beta",note_id:"note-beta",
      deal_name:"Beta Eksempel AS",at:"2026-12-04T00:00:02.000Z" }]);
    const next = readSpaceFeed(db,"sample-beta",page.cursor,1);
    assert.equal(next.has_more,false);
    assert.equal(next.changes[0]?.id,"work-change");
    const dup = readSpaceFeed(db,"sample-beta",next.cursor,20);
    assert.deepEqual(dup.changes,[]);
    assert.equal(dup.cursor,next.cursor);
    assert.throws(()=>readSpaceFeed(db,"old-sample",null,20), /Space not available/);
    assert.throws(()=>readSpaceFeed(db,"sample-beta","bad",20), /Invalid feed cursor/);
  } finally { db.close(); }
});
test("idle space advances past unrelated rows without moving historical case notes", () => {
  const db = data();
  try {
    const start = readSpaceFeed(db,"sample-beta",null,20);
    db.prepare("UPDATE deal_cases SET updated_at=? WHERE id='case-beta'").run("2026-12-04T00:00:08.000Z");
    const insert = db.prepare("INSERT INTO change_log (id,user_id,workspace,record_type,record_id,op,before_json,after_json,created_at,source) VALUES (?,'fixture','harbor','case',?,'case_note_add','null',?,?,'ui')");
    insert.run("legacy-note","case-beta",'{"note_id":"old-note"}',"2026-12-04T00:00:02.000Z");
    insert.run("explicit-note","case-beta",'{"note_id":"source-note","opportunity_id":"deal-alfa"}',"2026-12-04T00:00:03.000Z");
    const idle = readSpaceFeed(db,"sample-beta",start.cursor,20);
    assert.deepEqual(idle.changes,[]);
    assert.notEqual(idle.cursor,start.cursor);
    assert.deepEqual(readSpaceFeed(db,"sample-beta",idle.cursor,20).changes,[]);
    assert.deepEqual(readSpaceFeed(db,"sample-alfa",start.cursor,20).changes.map(x => x.id),["explicit-note"]);
  } finally { db.close(); }
});
