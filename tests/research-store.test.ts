import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { RESEARCH_SCHEMA,ResearchStore } from "../src/research-store.ts";
import { createFixtureEngine,sampleResearch } from "../src/research/fixture-engine.ts";
import { validatedResult } from "../src/research/schema.ts";
import { BLOCKED_DOMAINS,validBlockedDomains } from "../src/research/blocked-domains.ts";
test("fixture results are stored with scoped provenance and hostile text stays inert",async()=>{
  const db=new DatabaseSync(":memory:");db.exec(RESEARCH_SCHEMA);
  try {
    const s=new ResearchStore(db,{dealSpaceId:()=>"owned",mayDeal:(user)=>user==="owner"});
    const {id}=s.reserve({user:"owner",ws:"harbor",deal:"alfa",brief:"synthetic",daily:1500,cap:300,synthetic:true});
    assert.equal(s.startClaim(id),true);
    const source={...sampleResearch,governing_thought:"<script>hidden()</script><b>Visible</b> &amp; clear"};
    const engine=createFixtureEngine(source),session=await engine.start({runId:id,brief:"synthetic",capCents:300});
    s.session(id,session);
    const check=await engine.check(session);
    s.settle(id,"done",check.usage,validatedResult(await engine.collect(session)));
    assert.equal(s.latest("owner","harbor","alfa").result?.governing_thought,"Visible & clear");
    assert.equal(s.latest("owner","harbor","beta").result,null);
    assert.throws(()=>s.latest("owner","summit","alfa"),/not available/);
    assert.throws(()=>s.latest("other","harbor","alfa"),/not available/);
    await engine.cleanup(session);s.cleaned(id);
    assert.equal(s.latest("owner","harbor","alfa").run?.cleanup_pending,false);
  } finally {db.close();}
});
test("strict result source references and blocked domain policy",()=>{
  assert.ok(validBlockedDomains(BLOCKED_DOMAINS));
  assert.ok(!validBlockedDomains(["example.com","example.com"]));
  for(const url of ["javascript:bad()","data:text/plain,a","https://u:p@example.com/","https://www.linkedin.com/demo"]){
    const b=structuredClone(sampleResearch);b.sources[0]!.url=url;
    const result=validatedResult(b);
    assert.equal(result.findings.length,2);
    assert.ok(result.sources.every(s=>s.url!==url&&s.id!==1));
    assert.throws(()=>validatedResult({...b,sources:b.sources.slice(0,1)}));
  }
  assert.throws(()=>validatedResult({...sampleResearch,findings:[]}));
  assert.equal(validatedResult({...sampleResearch,governing_thought:"x".repeat(241)}).governing_thought,"x".repeat(239)+"…");
});

test("long prose is clipped at a word boundary and unknown keys are discarded",()=>{
  const long="reliable evidence ".repeat(110);
  const b=validatedResult({...sampleResearch,governing_thought:long,situation:long,complication:long,extra:"not stored",
    findings:sampleResearch.findings.map(f=>({...f,title:long,evidence:long,so_what:long,extra:"not stored"})),
    next_step:{...sampleResearch.next_step,text:long,why:long,extra:"not stored"},gaps:[long],
    sources:sampleResearch.sources.map(s=>({...s,title:long,host:long,quote:long,extra:"not stored"}))});
  for(const [value,cap] of [[b.governing_thought,240],[b.situation,300],[b.complication,300],[b.findings[0]!.title,160],
    [b.findings[0]!.evidence,500],[b.findings[0]!.so_what,240],[b.next_step.text,240],[b.next_step.why,240],[b.gaps[0]!,240],
    [b.sources[0]!.title,200],[b.sources[0]!.quote,280]] as const){
    assert.ok(value.length<=cap);assert.match(value,/(reliable|evidence)…$/);
  }
  assert.ok(!JSON.stringify(b).includes("not stored"));
  assert.ok(validatedResult({...sampleResearch,situation:"😀".repeat(180)}).situation.length<=300);
  assert.throws(()=>validatedResult({...sampleResearch,situation:undefined}));
});

test("extra array items are dropped; source filtering may leave one finding",()=>{
  const f=sampleResearch.findings[0]!,s=sampleResearch.sources[0]!;
  const sources=Array.from({length:27},(_,i)=>({...s,id:i+1,url:"https://example.org/proof/"+i}));
  const b=validatedResult({...sampleResearch,findings:Array.from({length:6},(_,i)=>({...f,source_ids:[i+1]})),sources});
  assert.equal(b.findings.length,5);assert.equal(b.sources.length,25);
  assert.equal(validatedResult({...sampleResearch,findings:[{...f,source_ids:[1]},{...f,source_ids:[2]}],
    sources:[s,{...s,id:2,url:"https://example.org/"+"x".repeat(520)}]}).findings.length,1);
  assert.equal(validatedResult({...sampleResearch,findings:sampleResearch.findings.slice(0,2)}).findings.length,2);
});
