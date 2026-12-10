import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { setup } from "./bot-fixture.ts";
import { emptyBusinessCase } from "../src/business-case-model.ts";
import { RESEARCH_SCHEMA,ResearchStore } from "../src/research-store.ts";
import { createResearchJob } from "../src/research/job.ts";
import { createFixtureEngine,sampleResearch } from "../src/research/fixture-engine.ts";
import { guardLiveResearch,parseResearchTestDeals } from "../src/research/live-gate.ts";
import { TEST_CAP_CENTS,testLedger } from "../src/research/ledger.ts";
import { ResearchFanoutExceeded,ResearchSessionBusy,type ResearchEngine } from "../src/research/engine.ts";
const one="00000000-0000-4000-8000-000000003620", two="00000000-0000-4000-8000-000000003621",
  three="00000000-0000-4000-8000-000000003622", four="00000000-0000-4000-8000-000000003623";
const usage={costCents:29,inputTokens:3,outputTokens:5,webSearches:1,activeSeconds:2};
const recorded=(extra:Partial<ResearchEngine>={}):ResearchEngine=>({
  synthetic:false,async start(){return "recorded-session";},async cancel(){},async cleanup(){},
  async check(){return {state:"done",usage};},async collect(){return sampleResearch;},
  async verifyBudget(_id,cap){return cap===TEST_CAP_CENTS;},async readUsage(){return usage;},async readIdleUsage(){return usage;},async findSession(){return undefined;},
  ...extra,
});
async function until(done:()=>boolean){for(let i=0;i<100;i++){if(done())return;await delay(20);}throw Error("Mock did not settle");}
test("strict live allowlist and durable guard reject unlisted/wrong-workspace starts before a provider call",async()=>{
  assert.equal(parseResearchTestDeals("").size,0);
  assert.throws(()=>parseResearchTestDeals("not-a-deal"));
  assert.throws(()=>parseResearchTestDeals(one+","+one));
  const db=new DatabaseSync(":memory:");
  try {
    let starts=0,verifies=0;
    const driver=recorded({async start(r){starts++;assert.equal("dealId" in r,false);assert.equal("workspace" in r,false);return "recorded-session";},
      async verifyBudget(_id,cap){verifies++;return cap===TEST_CAP_CENTS;}});
    const ids=parseResearchTestDeals(one+","+two);
    const ledger=testLedger(db,(ws,deal)=>ws==="harbor"&&ids.has(deal));
    const gate=guardLiveResearch(db,driver,ids,{ledger});
    const req={runId:"fixture",brief:"No real data",capCents:TEST_CAP_CENTS,workspace:"harbor",dealId:one};
    await assert.rejects(gate.start({...req,workspace:"summit"}),/eligible/);
    await assert.rejects(gate.start({...req,dealId:"not-allowed"}),/eligible/);
    await assert.rejects(gate.start({...req,capCents:1000}),/eligible/);
    assert.equal(starts,0);
    ledger.reserve(req.runId,"harbor",one);
    const id=await gate.start(req);assert.equal(verifies,1);
    assert.equal((await gate.check(id)).state,"done");
    assert.equal(testLedger(db).rows()[0]?.charged_cents,29);
    assert.throws(()=>ledger.reserve("parallel","harbor",two),/cleanup/);
    await gate.cleanup(id);
    assert.throws(()=>ledger.reserve("same-deal","harbor",one),/already has an attempt/);
    assert.equal(starts,1);
  }finally{db.close();}
});
test("a timed out create can be recovered after restarting with the same ledger, but never redispatched",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const provider=recorded({async start(){throw Error("mock timeout");},async findSession(id){return id==="orphan"?"recorded-orphan":undefined;}});
    const ids=parseResearchTestDeals(one+","+two);
    const ledger=testLedger(db,(ws,deal)=>ws==="harbor"&&ids.has(deal));
    ledger.reserve("orphan","harbor",one);
    const first=guardLiveResearch(db,provider,ids,{ledger});
    await assert.rejects(first.start({runId:"orphan",brief:"synthetic only",capCents:TEST_CAP_CENTS,workspace:"harbor",dealId:one}),/timeout/);
    const next=guardLiveResearch(db,provider,ids);
    const found=await next.findSession!("orphan");assert.equal(found,"recorded-orphan");
    await next.cancel(found!);await next.cleanup(found!);
    assert.equal(next.pending!("orphan"),false);
    assert.equal(testLedger(db).rows().length,1);
  }finally{db.close();}
});
test("reviewed server routes use one live ledger for approved human and bot paths",async t=>{
  let calls:string[]=[];
  const f=await setup({mcp:true,localOnly:true,env:{KRITT_RESEARCH_LIVE:"1",KRITT_RESEARCH_TEST_DEALS:[one,two,three,four].join(",")},
    overrides:{researchLiveEngine:recorded({async start(r){calls.push(r.brief);return "recorded-operation-"+calls.length;},async verifyBudget(id){return !id.endsWith("-3");},async readIdleUsage(){return {...usage,costCents:31};}})}});
  t.after(f.close);
  const owner=await f.signUp("owner@example.com"),uid=f.store.userByEmail("owner@example.com")!.id;
  const outsider=await f.signUp("local-member@example.com");
  const company=f.harbor.data.companies[0]!.id;
  for(const id of [one,two,three,four]){
    f.harbor.data.opportunities.push({id,name:"Private mock account",companyId:company,stage:"NEW",amount:{amountMicros:null,currencyCode:null},closeDate:null,pointOfContactId:null,ownerId:null});
    const dc=f.store.dealCases.ensure(uid,{workspace:"harbor",opportunity_id:id,company_id:company,title:"Mock own case"})!.row;
    const bc=emptyBusinessCase();bc.corporate_objective={...bc.corporate_objective,text:"Prepare test renewal"};
    f.store.dealCases.save(dc.id,bc,"user");
  }
  f.summit.data.opportunities.push({...f.harbor.data.opportunities[0]!});
  const unlisted=f.addDeal("harbor","Unlisted fixture");
  const route=(id:string,ws="harbor")=>"/api/crm/"+ws+"/deals/"+id+"/research";
  assert.equal((await f.call(owner,route(one,"summit")+"/brief")).status,404);
  assert.equal((await f.call(owner,route(unlisted)+"/brief")).status,404);
  assert.equal((await f.call(outsider,route(one)+"/brief")).status,404);
  assert.equal(calls.length,0);
  const first=await f.call(owner,route(one)+"/brief");assert.equal(first.status,200,first.text);
  assert.equal(first.json.synthetic,false);
  assert.equal(first.json.cap_cents,TEST_CAP_CENTS);
  const started=await f.call(owner,route(one),"POST",{preview_hash:first.json.preview_hash});
  assert.equal(started.status,202,started.text);
  await until(()=>testLedger(f.store.database).rows()[0]?.cleanup===1);
  assert.deepEqual(calls,[first.json.brief]);
  const b=await f.makeBot(owner,"Live research fixture bot");
  assert.equal((await f.call(owner,"/api/bots/"+b.id+"/lane","PUT",{lane:{purpose:"Research test",why:"Local mock",workspaces:["harbor"],allowed_actions:["request_research"],routines:[]}})).status,200);
  const requested=await f.call(b.token,"/mcp","POST",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"request_deal_research",arguments:{deal_id:two,reason:"Test only"}}},{headers:{accept:"application/json, text/event-stream"}});
  const waiting=JSON.parse(requested.json.result.content[1].text).run;
  assert.equal(waiting.state,"awaiting_approval");
  assert.equal(calls.length,1);
  const check=await f.call(owner,route(two)+"/brief?request="+waiting.id);
  assert.equal((await f.call(owner,route(two)+"/"+waiting.id+"/approve","POST",{preview_hash:check.json.preview_hash})).status,200);
  await until(()=>testLedger(f.store.database).rows()[1]?.cleanup===1);
  assert.equal(calls.length,2);
  const ledger=testLedger(f.store.database);
  assert.equal(ledger.rows().reduce((sum,row)=>sum+(row.charged_cents??0),0),62);
  assert.equal((await f.call(owner,route(two))).json.run.cost_cents,31);
  const preview3=await f.call(owner,route(three)+"/brief");
  const r3=await f.call(owner,route(three),"POST",{preview_hash:preview3.json.preview_hash});
  assert.equal(r3.status,202);
  await until(()=>ledger.rows()[2]?.cleanup===1);
  assert.ok(ledger.halted());
  assert.equal((await f.call(owner,route(three))).json.run.state,"failed");
  const preview4=await f.call(owner,route(four)+"/brief");
  assert.equal((await f.call(owner,route(four),"POST",{preview_hash:preview4.json.preview_hash})).status,429);
  assert.equal(calls.length,3);
  assert.equal(ledger.rows().length,3);
});
test("the app route refuses the eleventh attempt and the 20 USD ledger ceiling before dispatch",async t=>{
  let calls=0;
  const f=await setup({mcp:true,localOnly:true,env:{KRITT_RESEARCH_LIVE:"1",KRITT_RESEARCH_TEST_DEALS:one},
    overrides:{researchLiveEngine:recorded({async start(){calls++;return "unexpected";}})}});
  t.after(f.close);
  const owner=await f.signUp("owner@example.com"),uid=f.store.userByEmail("owner@example.com")!.id;
  const company=f.harbor.data.companies[0]!.id;
  f.harbor.data.opportunities.push({id:one,name:"Mock case",companyId:company,stage:"NEW",amount:{amountMicros:null,currencyCode:null},closeDate:null,pointOfContactId:null,ownerId:null});
  const dc=f.store.dealCases.ensure(uid,{workspace:"harbor",opportunity_id:one,company_id:company,title:"Mock case"})!.row;
  f.store.dealCases.save(dc.id,emptyBusinessCase(),"user");
  const base="/api/crm/harbor/deals/"+one+"/research", preview=await f.call(owner,base+"/brief");
  assert.equal(preview.status,200);
  const hash={preview_hash:preview.json.preview_hash};
  const db=f.store.database;
  const insert=db.prepare("INSERT INTO research_test_receipts (id,state,reserved_cents,charged_cents,cleanup,started_ms) VALUES (?,'done',200,?,1,0)");
  insert.run("recorded-budget",1801);
  assert.equal((await f.call(owner,base,"POST",hash)).status,429);
  db.prepare("UPDATE research_test_receipts SET charged_cents=0").run();
  for(let i=1;i<10;i++)insert.run("recorded-"+i,0);
  assert.equal((await f.call(owner,base,"POST",hash)).status,429);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM research_runs").get()?.n,0);
  assert.equal(calls,0);
});
test("live progress stops at 151 cents, and 175 cents persistently halts the batch",async()=>{
  for(const cents of [151,175]){
    const db=new DatabaseSync(":memory:");
    try{
      let interrupts=0,progress=0;
      const ids=parseResearchTestDeals(one), ledger=testLedger(db,(_ws,d)=>ids.has(d));
      ledger.reserve("r","harbor",one);
      const gate=guardLiveResearch(db,recorded({
        async readUsage(){return {...usage,costCents:cents};},
        async check(){progress++;return {state:"running",usage};},
        async cancel(){interrupts++;},
      }),ids,{ledger});
      const sid=await gate.start({runId:"r",brief:"fixture",capCents:TEST_CAP_CENTS,workspace:"harbor",dealId:one});
      assert.equal((await gate.check(sid)).state,"capped");
      assert.equal(ledger.get("r")?.charged_cents,cents);
      assert.equal(progress,0,"usage is written and enforced before another progress request");
      assert.equal(interrupts,1);
      assert.equal(ledger.halted(),cents===175);
    }finally{db.close();}
  }
});
test("a fan-out error interrupts immediately; consecutive progress errors halt and fail",async()=>{
  for(const fanout of [true,false]){
    const db=new DatabaseSync(":memory:");
    try{
      let interrupts=0,reads=0;
      const ids=parseResearchTestDeals(one), ledger=testLedger(db,(_ws,d)=>ids.has(d));
      ledger.reserve("r","harbor",one);
      const gate=guardLiveResearch(db,recorded({
        async readUsage(){reads++;return usage;},
        async check(){assert.equal(ledger.get("r")?.charged_cents,usage.costCents);throw fanout?new ResearchFanoutExceeded():Error("mock progress failure");},
        async cancel(){interrupts++;},
      }),ids,{ledger});
      const sid=await gate.start({runId:"r",brief:"fixture",capCents:TEST_CAP_CENTS,workspace:"harbor",dealId:one});
      if(!fanout){
        await assert.rejects(gate.check(sid),/mock progress/);
        assert.equal(interrupts,0);
      }
      assert.equal((await gate.check(sid)).state,fanout?"capped":"failed");
      assert.equal(interrupts,1);assert.ok(ledger.halted());
      assert.equal(reads,fanout?1:2,"interrupt does not wait for an extra usage read");
    }finally{db.close();}
  }
});
test("timed-out live research keeps retrying while busy and saves validated partial before deletion",async()=>{
  const db=new DatabaseSync(":memory:");db.exec(RESEARCH_SCHEMA);
  let now=Date.now(), attempts=0, allowIdle=false;
  const seen:string[]=[];
  const ledger=testLedger(db,(_ws,d)=>d===one);
  const store=new ResearchStore(db,{dealSpaceId:()=>"fixture",mayDeal:()=>true},()=>now);store.useTestLedger(ledger);
  const gate=guardLiveResearch(db,recorded({
    async check(){return {state:"running",usage};},
    async cancel(){},
    async readIdleUsage(){attempts++;if(!allowIdle)throw new ResearchSessionBusy();seen.push("idle usage");return {...usage,costCents:33};},
    async collect(){seen.push("validated partial");return sampleResearch;},
    async cleanup(){seen.push("delete");},
  }),parseResearchTestDeals(one),{ledger,onSession:(id,sid)=>store.session(id,sid)});
  const job=createResearchJob(store,createFixtureEngine(),()=>now,{engine:gate,allowed:()=>true});
  try{
    const r=store.reserve({user:"owner",ws:"harbor",deal:one,brief:"fixture",cap:TEST_CAP_CENTS,daily:2000,synthetic:false});
    await job.tick();
    now+=20*60_000;
    await job.tick();assert.equal(store.raw(r.id)?.state,"failed");
    await job.tick();assert.equal(attempts,1,"backoff suppresses immediate retries");
    for(let i=0;i<6;i++){now+=60_000;await job.tick();}
    assert.ok(attempts>5);assert.equal(store.raw(r.id)?.cleanup,"pending");assert.deepEqual(seen,[]);
    allowIdle=true;now+=60_000;await job.tick();
    assert.deepEqual(seen,["idle usage","validated partial","delete"]);
    assert.equal(store.raw(r.id)?.cleanup,"done");
    assert.equal(store.raw(r.id)?.cost_cents,33);
    assert.ok(store.latest("owner","harbor",one).result?.governing_thought);
  }finally{await job.stop();db.close();}
});
