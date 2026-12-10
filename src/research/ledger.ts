import type { DatabaseSync } from "node:sqlite";
import type { Usage } from "./engine.ts";
import { workspaceHas } from "../workspaces.ts";

export const TEST_COMPANY="Nordic Grid Co";
export const TEST_TOTAL_CENTS=2_000;
export const TEST_LIMIT=10;
export const TEST_CAP_CENTS=150;
export const TEST_MARGIN_CENTS=50;
export type LedgerRun={id:string;state:string;session_id:string|null;reserved_cents:number;charged_cents:number|null;usage_json:string|null;
  started_ms:number;finished_ms:number|null;cleanup:number};
export function testLedger(db:DatabaseSync,allowDeal?:(ws:string,id:string)=>boolean) {
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS research_test_receipts (
      id TEXT PRIMARY KEY,state TEXT NOT NULL,session_id TEXT,reserved_cents INTEGER NOT NULL,
      charged_cents INTEGER,usage_json TEXT,started_ms INTEGER NOT NULL,finished_ms INTEGER,cleanup INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS research_test_deals (deal_id TEXT PRIMARY KEY,run_id TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS research_test_session_ids (run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS research_test_batch (id INTEGER PRIMARY KEY CHECK(id=1),halted INTEGER NOT NULL);
  `);
  const rows=()=>db.prepare("SELECT * FROM research_test_receipts ORDER BY rowid").all() as unknown as LedgerRun[];
  const amount=(r:LedgerRun)=>r.cleanup&&r.charged_cents!==null?r.charged_cents:Math.max(r.charged_cents??0,r.reserved_cents);
  const get=(id:string)=>db.prepare("SELECT * FROM research_test_receipts WHERE id=?").get(id) as LedgerRun|undefined;
  const halted=()=>Boolean(db.prepare("SELECT halted FROM research_test_batch WHERE id=1").get()?.halted);
  function halt(){db.prepare("INSERT OR REPLACE INTO research_test_batch VALUES (1,1)").run();}
  function transaction<T>(fn:()=>T):T {
    db.exec("BEGIN IMMEDIATE");
    try{const value=fn();db.exec("COMMIT");return value;}
    catch(e){db.exec("ROLLBACK");throw e;}
  }
  function reserveInTransaction(id:string,ws:string,deal:string,now=Date.now()) {
    if(!workspaceHas(ws,"research")||(allowDeal?!allowDeal(ws,deal):deal!==TEST_COMPANY))throw Error("Only the selected research test scope is eligible.");
    if(halted())throw Error("The research test batch is halted.");
    const before=rows(),reserved=TEST_CAP_CENTS+TEST_MARGIN_CENTS;
    if(before.length>=TEST_LIMIT)throw Error("The test attempt limit is reached.");
    if(allowDeal&&db.prepare("SELECT 1 FROM research_test_deals WHERE deal_id=?").get(deal))throw Error("This test deal already has an attempt.");
    if(before.some(r=>!r.cleanup))throw Error("Unresolved provider cleanup blocks the next run.");
    if(before.reduce((sum,row)=>sum+amount(row),0)+reserved>TEST_TOTAL_CENTS)throw Error("The test spend limit is reached.");
    db.prepare("INSERT INTO research_test_receipts (id,state,reserved_cents,started_ms) VALUES (?,'reserved',?,?)").run(id,reserved,now);
    if(allowDeal)db.prepare("INSERT INTO research_test_deals (deal_id,run_id) VALUES (?,?)").run(deal,id);
  }
  return {rows,get,halt,halted,transaction,reserveInTransaction,hasOpen:()=>rows().some(r=>!r.cleanup),
    bySession:(remote:string)=>db.prepare("SELECT * FROM research_test_receipts WHERE session_id=? AND cleanup=0").get(remote) as LedgerRun|undefined,
    reserve:(id:string,ws:string,deal:string,now=Date.now())=>transaction(()=>reserveInTransaction(id,ws,deal,now)),
    begin(id:string,deal:string){
      if(halted()||!db.prepare("SELECT 1 FROM research_test_deals WHERE run_id=? AND deal_id=?").get(id,deal))return false;
      return Boolean(db.prepare("UPDATE research_test_receipts SET state='dispatching' WHERE id=? AND state='reserved' AND cleanup=0").run(id).changes);
    },
    abandon(id:string){
      return Boolean(db.prepare("UPDATE research_test_receipts SET state='not_started',cleanup=1,charged_cents=0 WHERE id=? AND state='reserved' AND cleanup=0").run(id).changes);
    },
    session(id:string,remote:string){
      db.prepare("INSERT OR IGNORE INTO research_test_session_ids VALUES (?,?)").run(id,remote);
      db.prepare("UPDATE research_test_receipts SET state=CASE WHEN state IN ('reserved','dispatching') THEN 'running' ELSE state END,session_id=? WHERE id=? AND cleanup=0").run(remote,id);
    },
    usage(id:string,value?:Usage) {
      if(value){
        const reported=value.costCents;
        const valid=typeof reported==="number"&&Number.isSafeInteger(reported)&&reported>=0;
        db.prepare("UPDATE research_test_receipts SET charged_cents=CASE WHEN ? IS NULL THEN charged_cents ELSE MAX(COALESCE(charged_cents,0),?) END, usage_json=? WHERE id=? AND cleanup=0")
          .run(valid?reported:null,valid?reported:null,JSON.stringify(value),id);
      }
      const row=get(id);
      if(!row||row.cleanup)return false;
      const charged=row.charged_cents??0;
      const total=rows().filter(r=>r.id!==id).reduce((sum,r)=>sum+amount(r),0)+charged;
      if(charged>=TEST_CAP_CENTS+TEST_MARGIN_CENTS/2||total>=TEST_TOTAL_CENTS)halt();
      return charged>TEST_CAP_CENTS||total>=TEST_TOTAL_CENTS;
    },
    finish(id:string,state:string,now=Date.now()){
      db.prepare("UPDATE research_test_receipts SET state=?,finished_ms=? WHERE id=? AND cleanup=0").run(state,now,id);
    },
    clean(id:string){db.prepare("UPDATE research_test_receipts SET cleanup=1,session_id=NULL WHERE id=?").run(id);},
  };
}
export type TestLedger=ReturnType<typeof testLedger>;
