import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { TEST_CAP_CENTS,TEST_COMPANY,TEST_MARGIN_CENTS,testLedger } from "../src/research/ledger.ts";
import { createFixtureEngine } from "../src/research/fixture-engine.ts";
import { rehearseOne } from "../scripts/research-live-test.ts";
const usage=(costCents:number)=>({costCents,inputTokens:1,outputTokens:2,webSearches:0,activeSeconds:1});
test("research rehearsal reserves atomically, refuses real deals, and caps ten attempts",()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const ledger=testLedger(db);
    assert.throws(()=>ledger.reserve("g","summit",TEST_COMPANY),/scope/);
    assert.throws(()=>ledger.reserve("a","harbor","Real Company"),/scope/);
    for(let n=0;n<10;n++){
      ledger.reserve("r"+n,"harbor",TEST_COMPANY);
      assert.equal(ledger.get("r"+n)?.reserved_cents,TEST_CAP_CENTS+TEST_MARGIN_CENTS);
      assert.throws(()=>ledger.reserve("parallel","harbor",TEST_COMPANY),/cleanup|attempt/);
      ledger.finish("r"+n,"done");ledger.clean("r"+n);
    }
    assert.throws(()=>ledger.reserve("eleven","harbor",TEST_COMPANY),/attempt/);
  }finally{db.close();}
});
test("persisted measured usage may stop a batch before the tenth attempt",()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const ledger=testLedger(db);
    ledger.reserve("one","harbor",TEST_COMPANY);ledger.session("one","fixture");
    assert.equal(ledger.usage("one",usage(2_300)),true);
    ledger.finish("one","capped");ledger.clean("one");
    assert.equal(ledger.get("one")?.charged_cents,2300);
    assert.throws(()=>ledger.reserve("two","harbor",TEST_COMPANY),/spend|halted/);
  }finally{db.close();}
});
test("a timed-out create is recovered by run ID and charged once before cleanup",async()=>{
 const db=new DatabaseSync(":memory:");
 try {
   const ledger=testLedger(db);let cancelled=0,deleted=0;
   const engine={...createFixtureEngine(),async start(){throw Error("Mock timeout");},
     async findSession(id:string){assert.equal(id,"orphan");return "recorded-orphan";},
     async cancel(){cancelled++;},async check(){return {state:"terminated" as const,usage:usage(26)};},async cleanup(){deleted++;}};
   const args={ledger,engine,id:"orphan",ws:"harbor",company:TEST_COMPANY,brief:JSON.stringify({company:TEST_COMPANY}),
     clock:{now:Date.now,sleep:async()=>{}}};
   await assert.rejects(rehearseOne(args),/Mock timeout/);const one=ledger.get("orphan");assert.equal(one?.cleanup,1);assert.equal(one?.charged_cents,26);assert.equal(cancelled,1);assert.equal(deleted,1);
   await assert.rejects(rehearseOne({...args,engine:{...engine,synthetic:false}}),/Paid testing is disabled/);
 }finally{db.close();}
});
