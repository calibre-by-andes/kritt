import { test } from "node:test";
import assert from "node:assert/strict";
import { createSafeFetch,robotsAllowed } from "../src/signals/safe-fetch.ts";
import { createSignalJob,enabledSignalSources } from "../src/signals/fetch-job.ts";
import { newsAdapter,jobsAdapter,makeRegisterAdapter } from "../src/signals/sources.ts";
import { createStubSignals } from "../src/signals/stubs.ts";
import type { SignalStore } from "../src/signal-store.ts";
import type { SignalTarget } from "../src/signals/adapter.ts";
const t:SignalTarget={workspace:"harbor",opportunity_id:"sample",space_id:"sample",company_id:"sample",company_name:"Nordic Grid Co",
  news_query:"Synthetic grid",org_number:"111222333",careers_url:"https://jobs.example.com/list",updated_by:"sample",updated_at:"2026-12-01"};
const now=()=>Date.parse("2026-12-04");
const sample=(body:string,type="application/json")=>({status:200,type,body});
test("adapters accept recorded shapes and the shared output stays bounded",async()=>{
  const article={url:"https://news.example.com/sample",title:"Synthetic headline",seendate:"20261204T010203Z"};
  const news=await newsAdapter.fetch(t,{http:async()=>sample(JSON.stringify({articles:Array.from({length:15},()=>article)})),now});
  assert.equal(news.length,10); assert.equal(news[0]?.publishedAt,"2026-12-04T01:02:03.000Z");
  const posting={ "@type":"JobPosting",title:"Grid role",url:"https://jobs.example.com/a" };
  const jobs=await jobsAdapter.fetch(t,{http:async()=>sample('<script type="application/ld+json">'+JSON.stringify(posting)+'</script>',"text/html"),now});
  assert.equal(jobs[0]?.sourceId,posting.url);
  const a=makeRegisterAdapter();let n=50;
  const register={now,http:async()=>sample(JSON.stringify({organisasjonsnummer:t.org_number,navn:"Synthetic AS",antallAnsatte:n}))};
  assert.deepEqual(await a.fetch(t,register),[]);
  n=60;const updated=await a.fetch(t,register);
  assert.equal(updated.length,1); assert.equal(updated[0]?.kind,"filing");
  assert.deepEqual(await a.fetch({...t,opportunity_id:"another"},register),[]);
  for(const result of [...news,...jobs,...updated])assert.deepEqual(Object.keys(result).sort(),["kind","publishedAt","snippet","sourceId","title","url"]);
  for(const adapter of [newsAdapter,jobsAdapter,a,...createStubSignals(()=>"not a record")]){
    await assert.rejects(adapter.fetch(t,{http:async()=>sample("not a record"),now}),error=>error instanceof SignalSourceError&&error.message==="bad_response");
  }
});
test("fetch rejects blocked destinations, obeys robots and enforces its cap without network",async()=>{
  let time=0;const trace:string[]=[];
  const fetch=createSafeFetch({now:()=>time,sleep:async n=>{time+=n;},resolve:async name=>[
    {address:name==="local.example.com"?"127.0.0.1":"8.8.8.8",family:4},
  ],send:async (u,_ip,h,ms)=>{
    trace.push(u.pathname);assert.ok(ms<=8000);assert.match(h["user-agent"]!,/KrittSignals/);
    if(u.pathname==="/robots.txt")return sample("User-agent: *\nDisallow: /private\nAllow: /private/public$","text/plain");
    if(u.pathname==="/redirect")return {...sample("","text/plain"),status:302,location:"https://local.example.com/dashboard"};
    return sample("x".repeat(524289),"text/plain");
  }});
  assert.equal(robotsAllowed("User-agent: *\nDisallow: /a*\nAllow: /a/test$",new URL("https://example.com/a/test")),true);
  await assert.rejects(fetch("https://example.com/private"),{message:"disallowed"});
  assert.deepEqual(trace,["/robots.txt"]);
  await assert.rejects(fetch("https://example.com/redirect"),{message:"disallowed"});
  await assert.rejects(fetch("https://example.com/public"),{message:"bad_response"});
});
test("default off and the restricted workspace stays off regardless of flag and targets",async()=>{
  let calls=0;const writes:string[]=[];
  const store={prune(){},jobTargets:()=>[{...t,workspace:"summit"},t],
    ingest:(_u:string,ws:string)=>{writes.push(ws);} } as unknown as SignalStore;
  const http=async()=>{calls++;return sample(JSON.stringify({articles:[]}));};
  assert.equal(await createSignalJob(store,{env:{},http,now}).tick(),false);
  assert.equal(calls,0);
  const env={KRITT_SIGNALS_REAL:"news"};
  assert.equal(enabledSignalSources(env,"summit").size,0);
  const job=createSignalJob(store,{env,http,now});
  assert.ok(await job.tick());assert.equal(job.refresh("summit","sample"),"unavailable");
  assert.equal(calls,1);assert.deepEqual(writes,["harbor"]);
  assert.equal(await job.tick(),false);
});
import {SignalSourceError} from "../src/signals/adapter.ts";
test("crawl delay applies between the robots request and each public response",async()=>{
  let time=0;const hits:number[]=[];
  const fetch=createSafeFetch({now:()=>time,sleep:async ms=>{time+=ms;},resolve:async()=>[{address:"8.8.8.8",family:4}],
    send:async(u)=>{hits.push(time);return u.pathname==="/robots.txt"?sample("User-agent: *\nCrawl-delay: 10","text/plain"):sample("{}");}});
  await fetch("https://example.com/first");await fetch("https://example.com/second");
  assert.deepEqual(hits,[0,10_000,20_000]);
});
test("initial private DNS destination makes no request, and a hung public request times out",async()=>{
  let sent=0;
  const reject=createSafeFetch({resolve:async()=>[{address:"127.0.0.1",family:4}],send:async()=>{sent++;return sample("{}");}});
  await assert.rejects(reject("https://blocked.example.com/"),{message:"disallowed"});
  assert.equal(sent,0);
  const deadline=createSafeFetch({requestTimeoutMs:15,resolve:async()=>[{address:"8.8.8.8",family:4}],send:async()=>{sent++;return new Promise(()=>{});}});
  await assert.rejects(deadline("https://slow.example.com/"),{message:"unavailable"});
  assert.equal(sent,1);
});
test("retention runs with all sources off; limited results can retry and identical resaves cannot reset status",async()=>{
  let time=0,hit=0,prunes=0;
  let target={...t};
  const store={prune(){prunes++;},jobTargets:()=>[target],ingest(){}} as unknown as SignalStore;
  assert.equal(await createSignalJob(store,{env:{}}).tick(),false);assert.equal(prunes,1);
  const job=createSignalJob(store,{env:{KRITT_SIGNALS_REAL:"news"},now:()=>time,http:async()=>{
    if(++hit===1)throw new SignalSourceError("limited");
    return sample('{"articles":[]}');
  }});
  assert.equal(await job.tick(),false);assert.equal(await job.tick(),true);
  target={...target,updated_at:"new"};time+=5000;
  assert.equal(await job.tick(),false);assert.equal(hit,2);
  target={...target,news_query:"New local target"};assert.equal(await job.tick(),true);assert.equal(hit,3);
});
test("an accepted refresh is queued, a concurrent one is busy and a completed one is rate limited",async()=>{
  let done!:(a:ReturnType<typeof sample>)=>void;
  const store={prune(){},jobTargets:()=>[t],ingest(){}} as unknown as SignalStore;
  const job=createSignalJob(store,{env:{KRITT_SIGNALS_REAL:"news"},now,http:()=>new Promise(r=>{done=r;})});
  assert.equal(job.refresh("harbor",t.opportunity_id),"queued");
  assert.equal(job.refreshState("harbor",t.opportunity_id),"queued");
  assert.equal(job.refresh("harbor",t.opportunity_id),"busy");
  done(sample('{"articles":[]}'));await new Promise<void>(r=>setImmediate(r));
  assert.equal(job.refreshState("harbor",t.opportunity_id),"done");
  assert.equal(job.refresh("harbor",t.opportunity_id),"recent");
});
test("a failed manual refresh releases its button slot without bypassing the source guard",async()=>{
  let calls=0;
  const store={prune(){},jobTargets:()=>[t],ingest(){}} as unknown as SignalStore;
  const job=createSignalJob(store,{env:{KRITT_SIGNALS_REAL:"news"},now,http:async()=>{
    if(++calls===1)throw new SignalSourceError("limited");
    return sample('{"articles":[]}');
  }});
  assert.equal(job.refresh("harbor",t.opportunity_id),"queued");
  await new Promise<void>(r=>setImmediate(r));
  assert.equal(job.refreshState("harbor",t.opportunity_id),"failed");
  assert.equal(job.refresh("harbor",t.opportunity_id),"queued");
  await new Promise<void>(r=>setImmediate(r));
  assert.equal(job.refreshState("harbor",t.opportunity_id),"done");
});
