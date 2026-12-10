import assert from "node:assert/strict";
import {test} from "node:test";
import {DatabaseSync} from "node:sqlite";
import {ResearchStore,RESEARCH_SCHEMA} from "../src/research-store.ts";
import {createResearchJob} from "../src/research/job.ts";
import {createFixtureEngine,sampleResearch} from "../src/research/fixture-engine.ts";
import type { ResearchEngine } from "../src/research/engine.ts";
import {local360Fixture} from "../scripts/seed-360-demo.ts";
test("budget is reserved before dispatch and stalled work is cancelled and cleaned",async()=>{
  let t=Date.now(), calls=0,cancels=0,deletes=0;
  const db=new DatabaseSync(":memory:");db.exec(RESEARCH_SCHEMA);
  const s=new ResearchStore(db,{dealSpaceId:()=>"demo",mayDeal:()=>true},()=>t);
  const api={...createFixtureEngine(),async start(){calls++;return "fixture-open";},async check(){return {state:"running" as const};},
    async cancel(){cancels++;},async cleanup(){deletes++;}};
  const job=createResearchJob(s,api,()=>t);
  try{
    const base={user:"owner",ws:"harbor",brief:"sample",cap:300,daily:300,synthetic:true};
    const {id}=s.reserve({...base,deal:"a"});
    assert.throws(()=>s.reserve({...base,deal:"b"}),/daily cap/);assert.equal(calls,0);
    assert.throws(()=>s.reserve({...base,ws:"summit",deal:"a"}),/not available/);
    await job.tick(); assert.equal(calls,1);
    t+=20*60000;
    await job.tick();
    assert.equal(s.raw(id)?.state,"failed");assert.equal(s.raw(id)?.error,"timeout");assert.equal(cancels,1);assert.equal(deletes,1);
  } finally {await job.stop();db.close();}
});
test("local research route previews exact text, returns 202 and rejects unauthenticated webhook",async t=>{
  const f=await local360Fixture("00000000-0000-4000-8000-000000003601");t.after(f.close);
  const {owner:cookie,ownerId:uid,deal:id}=f;
  const base="/api/crm/harbor/deals/"+id+"/research";
  const preview=await f.call(cookie,base+"/brief");
  assert.equal(preview.status,200);assert.match(preview.json.brief,/Nordic Grid Co/);
  const invalid=await f.call(cookie,base,"POST",{preview_hash:"0".repeat(64)});assert.equal(invalid.status,409);
  const start=await f.call(cookie,base,"POST",{preview_hash:preview.json.preview_hash});
  assert.equal(start.status,202);assert.equal(start.json.run.state,"queued");
  for(let i=0;i<30&&f.store.research.latest(uid,"harbor",id).run?.state!=="done";i++)await new Promise(r=>setTimeout(r,10));
  const read=await f.call(cookie,base);assert.equal(read.json.run.state,"done");
  assert.ok(read.json.result.governing_thought);
  const finding=read.json.result.findings[0].id,rid=read.json.run.id, p=base+"/"+rid+"/findings/"+finding;
  assert.equal((await f.call(cookie,p+"/pin","POST",{})).status,200);
  const h=await f.call(cookie,"/api/crm/harbor/deals/"+id+"/history?kind=research");
  assert.equal(h.json.entries[0].kind,"research");
  assert.ok((await f.call(cookie,p+"/propose","POST",{})).json.proposal_id);
  assert.equal(f.store.workstreams.pending(uid,"harbor",id).length,1);
  assert.equal((await f.call("", "/api/research/webhook","POST",{})).status,400);
  const broken=f.store.research.reserve({user:uid,ws:"harbor",deal:id,brief:"synthetic format diagnosis",cap:300,daily:900,synthetic:true,fresh:true});
  assert.equal(f.store.research.startClaim(broken.id),true);
  f.store.research.settle(broken.id,"failed",undefined,undefined,"format:findings");
  const failed=await f.call(cookie,base);
  assert.equal(failed.status,200);
  assert.equal(failed.json.run.error,"format:findings");
  assert.equal(failed.json.result,null);
});
test("one open run per deal, two per workspace; a provider cap settles without collecting",async()=>{
  const db=new DatabaseSync(":memory:");db.exec(RESEARCH_SCHEMA);
  const store=new ResearchStore(db,{dealSpaceId:()=>"fixture",mayDeal:()=>true});
  let starts=0,collects=0;
  const engine={...createFixtureEngine(),async start({runId}:{runId:string}){starts++;return runId;},
    async check(){return {state:"capped" as const};},async collect(){collects++;return null;}};
  const job=createResearchJob(store,engine);
  try{
    const base={user:"owner",ws:"harbor",brief:"synthetic",cap:300,daily:900,synthetic:true};
    const first=store.reserve({...base,deal:"first"});
    assert.equal(store.reserve({...base,deal:"first",fresh:true}).id,first.id);
    const second=store.reserve({...base,deal:"second"});
    assert.throws(()=>store.reserve({...base,deal:"third"}),/Two research runs/);
    await job.tick();
    assert.equal(starts,2);assert.equal(collects,0);
    assert.equal(store.raw(first.id)?.state,"capped");
    assert.equal(store.raw(second.id)?.state,"capped");
  } finally {await job.stop();db.close();}
});

test("fixtures persist clamped text and resolve results with two findings",async()=>{
  await formatFixture({...sampleResearch,situation:"Clear evidence ".repeat(40),findings:sampleResearch.findings.slice(0,2)},async(store,id,job)=>{
    await job.tick();
    assert.equal(store.raw(id)?.state,"done");
    const result=store.latest("owner","harbor","format").result;
    assert.match(result!.situation,/evidence…$|Clear…$/);
    assert.ok(result!.situation.length<=300);
    assert.equal(result!.findings.length,2);
  });
});
test("zero findings stores a safe reason, survives cleanup, and exposes it to a viewer",async()=>{
  await formatFixture({...sampleResearch,findings:[]},async(store,id,job)=>{
    await job.tick();
    assert.equal(store.raw(id)?.state,"failed");
    assert.equal(store.raw(id)?.error,"format:findings");
    const read=store.latest("viewer","harbor","format");
    assert.equal(read.run?.error,"format:findings");
    assert.equal(read.result,null);
    store.markCleanupPending(id);store.cleanupStuck(id);
    assert.equal(store.latest("viewer","harbor","format").run?.cleanup_stuck,true);
    assert.equal(store.latest("viewer","harbor","format").run?.error,"format:findings");
    store.cleaned(id);
    assert.equal(store.latest("viewer","harbor","format").run?.cleanup_stuck,false);
    assert.equal(store.raw(id)?.error,"format:findings");
  });
});
test("repair is called only once with field paths and codes and never the rejected text",async()=>{
  let sent:unknown[]=[];
  const input={...sampleResearch,situation:undefined,findings:sampleResearch.findings.map((f,i)=>i===2?{...f,confidence:"private fixture content"}:f)};
  await formatFixture(input,async(store,id,job)=>{
    await job.tick();
    assert.equal(store.raw(id)?.error,"repair_attempted");
    assert.equal(store.latest("owner","harbor","format").run?.error,null);
    await job.tick();
    assert.deepEqual(sent,[[{path:"situation",code:"invalid_type"},{path:"findings.2.confidence",code:"invalid_value"}]]);
    assert.equal(store.raw(id)?.error,"format:situation,findings.2.confidence");
  },async(_session,issues)=>{sent.push(issues);});
});
async function formatFixture(input:unknown,fn:(s:ResearchStore,id:string,job:ReturnType<typeof createResearchJob>)=>Promise<void>,repair?:ResearchEngine["repair"]){
  const db=new DatabaseSync(":memory:");db.exec(RESEARCH_SCHEMA);
  const store=new ResearchStore(db,{dealSpaceId:()=>"demo",mayDeal:()=>true});
  const job=createResearchJob(store,{...createFixtureEngine(),async collect(){return input;},repair});
  try{const {id}=store.reserve({user:"owner",ws:"harbor",deal:"format",brief:"fixture",cap:300,daily:300,synthetic:true});await fn(store,id,job);}
  finally{await job.stop();db.close();}
}
