import assert from "node:assert/strict";
import {test} from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import {agentTools,configuredResearch,managedEngine} from "../src/research/managed-agents.ts";
import { ResearchFanoutExceeded,ResearchSessionBusy } from "../src/research/engine.ts";
import {sampleResearch} from "../src/research/fixture-engine.ts";

test("flag off constructs no live engine and tool defaults disable execution",()=>{
  assert.equal(configuredResearch({researchLive:false,researchKey:"unused fixture",researchAgentsPath:"must-not-be-read"}),null);
  for(const lead of [true,false]){
    const [policy]=agentTools(lead);
    assert.equal(policy?.type,"agent_toolset_20260401");
    if(policy?.type==="agent_toolset_20260401"){
      assert.equal(policy.default_config?.enabled,false);
      assert.deepEqual(policy.configs?.map(x=>x.name),lead?["web_search","web_fetch","read","write"]:["web_search","web_fetch"]);
    }
  }
});
test("managed client pins budget, collects files, denies paused calls and cleans scope",async()=>{
  const calls:Array<[string,unknown]>=[];
  let state="requires_action";
  const f={beta:{
    sessions:{
      async create(p:unknown){calls.push(["start",p]);return {id:"fixture-session"};},
      async retrieve(){return {status:"idle",usage:{list_cost:{amount:"137",currency:"USD"},input_tokens:11,
        output_tokens:18,server_tool_use:{web_search_requests:2},active_seconds:12}};},
      events:{
        async list(){return {data:[{type:"session.status_idle",stop_reason:{type:state,event_ids:["paused"]}}]};},
        async send(_id:string,p:unknown){calls.push(["send",p]);},
      },
      async delete(id:string){calls.push(["deleteSession",id]);},
    },
    files:{
      async list(p:unknown){calls.push(["files",p]);return {data:[{id:"fixture-file",filename:"research.json",size_bytes:3000}]};},
      async download(id:string){calls.push(["download",id]);return Response.json(sampleResearch);},
      async delete(id:string){calls.push(["deleteFile",id]);},
    },
    webhooks:{unwrap(body:string,p:{key:string}){if(p.key!=="fixture"||body!=="signed sample")throw Error("bad signature");
      return {id:"fixture-event",type:"event",data:{id:"fixture-session",type:"session.status_idled"}};}},
  }} as unknown as Anthropic;
  const engine=managedEngine(f,{environment_id:"env-fixture",lead_id:"lead",lead_version:2,worker_id:"worker",worker_version:1},"fixture");
  const sid=await engine.start({runId:"r",brief:"outbound fixture only",capCents:200});
  const start=calls[0]?.[1] as any;
  assert.equal(start.budget.max_list_cost.amount,"200");
  assert.equal(start.initial_events.length,1);
  assert.equal(start.initial_events[0].type,"user.define_outcome");
  assert.equal(start.title,"research r");
  assert.equal((await engine.check(sid)).state,"running");
  assert.equal(((calls[1]?.[1] as any).events[0]).result,"deny");
  state="budget_reached";assert.equal((await engine.check(sid)).state,"capped");
  state="end_turn";const done=await engine.check(sid);assert.equal(done.usage?.costCents,137);
  assert.deepEqual(await engine.collect(sid),sampleResearch);
  await engine.repair!(sid,[{path:"situation",code:"too_big"},{path:"findings.2.evidence",code:"invalid_type"},{path:"secret fixture content",code:"invalid_type"}]);
  const repair=JSON.stringify(calls.at(-1));
  assert.match(repair,/situation: too_big; findings\.2\.evidence: invalid_type/);
  assert.doesNotMatch(repair,/secret fixture content/);
  await engine.cleanup(sid);
  assert.deepEqual(calls.slice(-2),[["deleteFile","fixture-file"],["deleteSession","fixture-session"]]);
  assert.equal((await engine.unwrap!("signed sample",{"webhook-id":"fixture-event"})).sessionId,sid);
  await assert.rejects(engine.unwrap!("wrong",{"webhook-id":"fixture-event"}));
});
test("hosted watcher counts rescheduling workers, and reads final usage only from an idle session",async()=>{
  let status="rescheduling";
  let retrieved=0;
  const client={beta:{sessions:{
    async retrieve(){
      retrieved++;
      return {status,usage:{list_cost:{amount:status==="idle"?"32":"29",currency:"USD"}},budget:{type:"limit",max_list_cost:{amount:"150",currency:"USD"}}};
    },
    threads:{async *list(_id:string,opts:{statuses:string[]}){
      assert.deepEqual(opts.statuses,["running","rescheduling"]);
      yield {parent_thread_id:null};
      for(let i=0;i<4;i++)yield {parent_thread_id:"root"};
    }},
  }}} as unknown as Anthropic;
  const engine=managedEngine(client,{environment_id:"e",lead_id:"a",lead_version:1,worker_id:"b",worker_version:1},undefined,"medium",true);
  await assert.rejects(engine.check("local"),ResearchFanoutExceeded);
  await assert.rejects(engine.readIdleUsage!("local"),ResearchSessionBusy);
  status="idle";
  const before=retrieved;
  assert.equal((await engine.readIdleUsage!("local"))?.costCents,32);
  assert.equal(retrieved,before+1,"idle state and final usage come from one response");
  assert.equal(await engine.verifyBudget!("local",150),true);
});
