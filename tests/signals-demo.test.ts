import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { local360Fixture } from "../scripts/seed-360-demo.ts";
import { seed360 } from "../scripts/seed-360-demo.ts";
test("local demo seeds four sources, pins to History and is read by a scoped bot without fetching",async t=>{
  const f=await local360Fixture("00000000-0000-4000-8000-000000003600");t.after(f.close);
  const {owner,ownerId,deal,client}=f;
  assert.equal(f.count,12);
  const page=await f.call(owner,"/case/harbor/"+deal);
  assert.match(page.text,/case\.js/);
  const view=await f.call(owner,"/case-signals.js");
  assert.equal(view.status,200);
  for(const m of view.text.matchAll(/from "(\/[^"]+\.js)"/g)) assert.equal((await f.call(owner,m[1]!)).status,200,m[1]);
  assert.equal(await seed360(f.store,ownerId,"harbor",deal,client),0);
  await assert.rejects(seed360(f.store,ownerId,"summit",deal,client),/Only the local/);
  const name=client.companyNames;
  await assert.rejects(seed360(f.store,ownerId,"harbor",deal,{...client,companyNames:async ids=>{
    const found=await name(ids);
    for(const value of found.values()) value.name="Different demo company";
    return found;
  }}),/Only the local/);
  const root="/api/crm/harbor/deals/"+deal;
  const result=(await f.call(owner,root+"/signals")).json;
  assert.equal(result.demo,true);
  assert.equal(result.signals.length,12);
  assert.ok(result.feeds.every((s:{state:string})=>s.state==="demo"));
  assert.equal(result.can_refresh,false);
  assert.equal((await f.call(owner,root+"/signals/"+result.signals[0].id+"/pin","POST",{})).status,200);
  assert.equal((await f.call(owner,root+"/history?kind=signal")).json.entries.length,1);
  const bot=await f.makeBot(owner,"Signal reader");
  const lane=await f.call(owner,"/api/bots/"+bot.id+"/lane","PUT",{lane:{purpose:"Read synthetic signals",why:"Local test",workspaces:["harbor"],allowed_actions:[],routines:[]}});
  assert.equal(lane.status,200);
  const get=async(method:string,params:unknown,token=bot.token)=>(await fetch(f.base+"/mcp",{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream",authorization:"Bearer "+token},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})})).json() as Promise<any>;
  const meta=(await get("tools/list",{})).result.tools.find((x:{name:string})=>x.name==="customer_signals");
  assert.equal(meta.inputSchema.additionalProperties,false);
  assert.deepEqual(meta.annotations,{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false});
  const r=await get("tools/call",{name:"customer_signals",arguments:{deal_id:deal,limit:2}});
  assert.equal(JSON.parse(r.result.content[1].text).signals.length,2);
});
test("signal storage is not used by internal model contexts",()=>{
  for(const path of ["ask.ts","page-builder.ts","case-tree.ts","case-listener.ts"]){
    const src=readFileSync(new URL("../src/"+path,import.meta.url),"utf8");
    assert.doesNotMatch(src,/signal-store|\.signals\.|\bFROM signals\b|signal_targets/);
  }
});
