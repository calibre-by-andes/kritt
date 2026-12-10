import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { local360Fixture } from "../scripts/seed-360-demo.ts";
import { createFixtureEngine,sampleResearch } from "../src/research/fixture-engine.ts";
import { emptyBusinessCase,blankRow } from "../src/business-case-model.ts";
import { ResearchResultPending } from "../src/research/engine.ts";
import { parseWorkstream } from "../src/workstream-model.ts";
async function until(test:()=>boolean){for(let i=0;i<100;i++){if(test())return;await sleep(20);}throw Error("Fixture did not settle");}
test("the served research flow is non-blocking, excludes private data and verifies the raw webhook",async t=>{
  const starts:any[]=[];let checks=0,cleanup=0,unwrapped=0,phase:"running"|"done"="running", indexed=false;
  const raw='  {"shape":1}\n', sid="recorded-research";
  let release!:()=>void;
  const blocked=new Promise<void>(r=>{release=r;});
  const engine={...createFixtureEngine(),
    async start(args:unknown){starts.push(args);await blocked;return sid;},
    async check(){checks++;return {state:phase};},
    async collect(){if(!indexed)throw new ResearchResultPending("not indexed");return sampleResearch;},
    async cleanup(){if(++cleanup===1)throw Error("mock retry");},
    async unwrap(body:string,headers:Record<string,string>){
      assert.equal(body,raw);unwrapped++;
      const eventId=headers["x-fixture-event"];
      if(!eventId)throw Error("unverified");
      return {eventId,sessionId:eventId==="unknown"?"unknown":sid};
    }};
  const f=await local360Fixture("00000000-0000-4000-8000-000000003603",{researchFixtureEngine:engine});
  t.after(async()=>{release();await f.close();});
  const dc=f.store.dealCases.byDeal("harbor",f.deal)!;
  const c=emptyBusinessCase(),row=blankRow();
  const person={id:"private",status:"unknown" as const,sources:[],last_confirmed_at:null,name:"Mock Privateperson",title:"Grid Lead",roles:[],cares_about:"privatecanary",layers:[]};
  c.people=[person];
  c.corporate_objective={...c.corporate_objective,text:"Replace manual grid handovers"};
  row.challenge={...row.challenge,status:"confirmed",text:"Modernise with Mock Privateperson",sources:[{quote:"privatecanary source",date:"2026-12-04"}]};
  c.rows=[row];f.store.dealCases.save(dc.id,c,"user");
  f.store.postits.add("harbor",f.deal,f.ownerId,{text:"privatecanary postit",due:null});
  f.store.workstreams.create(f.ownerId,"harbor",f.deal,parseWorkstream({kind:"research",title:"privatecanary web title",next_step:"privatecanary advice",status:"agreed"}));
  f.store.signals.ingest(f.ownerId,"harbor",f.deal,"news","test",[{sourceId:"canary",title:"privatecanary signal",snippet:"privatecanary note",kind:"news",publishedAt:null,url:"https://example.com/fixture"}],true);
  const root="/api/crm/harbor/deals/"+f.deal, base=root+"/research";
  const shown=await f.call(f.owner,base+"/brief");assert.equal(shown.status,200,shown.text);
  assert.match(shown.json.brief,/Replace manual grid handovers/);
  assert.doesNotMatch(shown.json.brief,/privatecanary|Privateperson/i);
  const start=await f.call(f.owner,base,"POST",{preview_hash:shown.json.preview_hash});
  assert.equal(start.status,202);assert.equal(start.json.run.state,"queued");
  await until(()=>starts.length===1);
  assert.equal(checks,0);assert.equal(starts[0].brief,shown.json.brief);
  assert.doesNotMatch(JSON.stringify(starts[0]),/privatecanary|Privateperson/i);
  release();await until(()=>checks===1);
  const webhook=(id:string)=>f.call("","/api/research/webhook","POST",undefined,{headers:{"x-fixture-event":id,"content-type":"application/json"},bytes:Buffer.from(raw)});
  assert.equal((await webhook("unknown")).status,202);await sleep(40);assert.equal(checks,1);
  assert.equal((await webhook("first")).status,202);await until(()=>checks===2);
  assert.equal((await webhook("first")).status,202);await sleep(40);assert.equal(checks,2);assert.equal(unwrapped,3);
  phase="done";
  assert.equal((await webhook("unindexed")).status,202);await until(()=>checks===3);
  assert.equal((await f.call(f.owner,base)).json.run.state,"running");
  indexed=true;await webhook("second");
  await until(()=>cleanup===1);
  assert.equal((await f.call(f.owner,base)).json.run.cleanup_pending,true);
  await webhook("third");await until(()=>cleanup===2);
  assert.equal((await f.call(f.owner,base)).json.run.cleanup_pending,false);
});
test("research is off for an unseeded Harbor deal and Summit, including direct routes and bot calls",async t=>{
  let starts=0;
  const f=await local360Fixture("00000000-0000-4000-8000-000000003604",{researchFixtureEngine:{...createFixtureEngine(),async start(){starts++;return "unexpected";}}});t.after(f.close);
  const wrong=f.addDeal("summit","Restricted fixture"),regular=f.addDeal("harbor","Unseeded local fixture");
  for(const [ws,id] of [["summit",wrong],["harbor",regular]]){
    const base="/api/crm/"+ws+"/deals/"+id;
    assert.deepEqual((await f.call(f.owner,base+"/research")).json,{available:false,can_write:false});
    assert.equal((await f.call(f.owner,base+"/research/brief")).status,404);
    assert.equal((await f.call(f.owner,base+"/research","POST",{preview_hash:"0".repeat(64)})).status,404);
    assert.doesNotMatch((await f.call(f.owner,base+"/history?kind=research")).text,/governing_thought/);
  }
  const bot=await f.makeBot(f.owner,"Research wall test");
  assert.equal((await f.call(f.owner,"/api/bots/"+bot.id+"/lane","PUT",{lane:{purpose:"Test wall",why:"Synthetic only",workspaces:["harbor","summit"],allowed_actions:["request_research"],routines:[]}})).status,200);
  for(const [ws,id] of [["summit",wrong],["harbor",regular]]){
    const tool=await f.call(bot.token,"/mcp","POST",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"request_deal_research",arguments:{deal_id:id,workspace:ws,reason:"fixture only"}}},{headers:{accept:"application/json, text/event-stream"}});
    assert.equal(tool.json.result.isError,true);
  }
  assert.equal(starts,0);
});
test("the research space wall survives a real move and viewers cannot start or mutate research",async t=>{
  const f=await local360Fixture("00000000-0000-4000-8000-000000003605");t.after(f.close);
  const email="research-viewer@example.com", viewer=await f.signUp(email);
  f.store.database.prepare("UPDATE users SET oidc_sub=?,seat='held' WHERE email=?").run("verified-synthetic-viewer",email);
  const spaces:string[]=[];
  for(const name of ["Research AA","Research BB"]){
    const r=await f.call(f.owner,"/api/spaces","POST",{workspace:"harbor",name,brand:"harbor"});
    assert.equal(r.status,201,r.text);spaces.push(r.json.id);
  }
  assert.equal((await f.call(f.owner,"/api/spaces/"+spaces[0]+"/members","POST",{email,role:"viewer"})).status,200);
  f.store.spaces.moveDeal("harbor",f.deal,spaces[0]!,f.ownerId);
  const base="/api/crm/harbor/deals/"+f.deal+"/research";
  assert.equal((await f.call(viewer,base)).json.can_write,false);
  const shown=await f.call(f.owner,base+"/brief");assert.equal(shown.status,200,shown.text);
  const attempt=await f.call(viewer,base,"POST",{preview_hash:shown.json.preview_hash});
  assert.ok([403,404].includes(attempt.status));
  const created=await f.call(f.owner,base,"POST",{preview_hash:shown.json.preview_hash});
  assert.equal(created.status,202,created.text);
  const runId=created.json.run.id;
  await until(()=>f.store.research.raw(runId)?.state==="done");
  const result=await f.call(viewer,base);assert.equal(result.status,200);
  const id=result.json.result.findings[0].id;
  for(const op of ["/approve","/cancel","/findings/"+id+"/pin","/findings/"+id+"/propose"]) {
    assert.ok([403,404].includes((await f.call(viewer,base+"/"+runId+op,"POST",{})).status));
  }
  const bot=await f.makeBot(f.owner,"Fixture user in old space");
  assert.equal((await f.call(f.owner,"/api/bots/"+bot.id+"/lane","PUT",{lane:{purpose:"Read local data",why:"Fixture",workspaces:["harbor"],space_id:spaces[0],allowed_actions:["request_research"],routines:[]}})).status,200);
  f.store.spaces.moveDeal("harbor",f.deal,spaces[1]!,f.ownerId);
  assert.equal((await f.call(viewer,base)).status,404);
  assert.equal((await f.call(f.owner,base)).json.run.id,runId);
  const denied=await f.call(bot.token,"/mcp","POST",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"request_deal_research",arguments:{deal_id:f.deal,reason:"Verify wall"}}},{headers:{accept:"application/json, text/event-stream"}});
  assert.equal(denied.json.result.isError,true);
  assert.match(denied.json.result.content[0].text,/not found|404/i);
});
