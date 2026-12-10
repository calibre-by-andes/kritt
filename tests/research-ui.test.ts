import {test} from "node:test";
import assert from "node:assert/strict";
import {researchHtml} from "../web/case-research-model.js";
import {ACCOUNT_UI} from "../src/i18n-account-work.ts";
import {sampleResearch} from "../src/research/fixture-engine.ts";
import {readFileSync} from "node:fs";
test("research panel starts with the argument, renders factors and safe citations, and has no viewer actions",()=>{
 const w=ACCOUNT_UI.en.research;
 const data={available:true,synthetic:true,cap_cents:300,can_write:false,run:{state:"done"},result:{...sampleResearch,
   governing_thought:"<script>bad()</script>",sources:[{...sampleResearch.sources[0],url:"javascript:bad()"}]}};
 const h=researchHtml(data,w);
 assert.match(h,/Cost USD 0.00 of 3.00/);assert.match(h,/&lt;script/);assert.match(h,/#research-source-1/);assert.match(h,/>Plan</);
 assert.doesNotMatch(h,/<script|href="javascript|data-finding-action|data-research-preview/);
 assert.match(researchHtml({...data,can_write:true},w,{brief:"exact",cap_cents:300}),/exact/);
 assert.match(researchHtml({available:false},w),/not available/);
});
test("research text is not read by internal prompts or derived pages",()=>{
  for(const name of ["ask.ts","page-builder.ts","case-tree.ts","case-listener.ts"]){
    const text=readFileSync(new URL("../src/"+name,import.meta.url),"utf8");
    assert.doesNotMatch(text,/research-store|\.research\.|research_findings|research_results/);
  }
});

const words=ACCOUNT_UI.en.research;
const panel={available:true,synthetic:true,cap_cents:300,can_write:true,run:null,result:null};
const outbound=JSON.stringify({company:"Grid & Co",focus:"Where can we help?",competitors:["Gridline","Voltic"],initiatives:["Supplier day","Peer group","Kickoff"],objective:"",roles:[],priorities:[],problems:[],scores:{fit:0,value:0,power:0,plan:0},weakest:"value"},null,2);
const preview={brief:outbound,preview_hash:"bound-to-exact-string",cap_cents:300};
const primaries=(html:string)=>html.match(/<button\b[^>]*class="primary"/g)?.length??0;

test("research has one primary review, preview or start action and no competing review button",()=>{
  assert.equal(primaries(researchHtml(panel,words)),1);
  for(const state of ["awaiting_approval","done","failed","capped","cancelled","declined"]){
    const data={...panel,run:{state,cost_cents:42}};
    const h=researchHtml(data,words);
    assert.equal(primaries(h),1,state);
    assert.match(h,state==="awaiting_approval"?/class="primary" data-research-review>Review the brief/:state==="failed"?/class="primary">Try again/:/class="primary">Preview brief/);
    const shown=researchHtml(data,words,preview);
    assert.equal(primaries(shown),1,`${state} with a brief`);
    assert.match(shown,/class="primary" data-research-start>/);
    assert.doesNotMatch(shown,/data-research-review/);
    assert.match(shown,state==="awaiting_approval"?/Approve and start · up to USD 3.00/:/Start research · up to USD 3.00/);
  }
  for(const state of ["queued","running"]){
    const h=researchHtml({...panel,run:{state}},words);
    assert.equal(primaries(h),0);
    assert.match(h,/data-research-action="cancel"/);
    assert.match(h,/Research is running\. It usually takes a few minutes\. You can leave this page\./);
    assert.doesNotMatch(h,/data-research-preview/);
  }
});

test("brief summary is readable, skips empty fields and retains the exact escaped outbound text",()=>{
  const h=researchHtml(panel,words,preview);
  assert.match(h,/<h3>What Kritt sends<\/h3><dl>/);
  assert.match(h,/<dt>Company<\/dt><dd>Grid &amp; Co<\/dd>/);
  assert.match(h,/<dt>Your question<\/dt><dd>Where can we help\?<\/dd>/);
  assert.match(h,/<dt>Competitors<\/dt><dd>Gridline, Voltic<\/dd>/);
  assert.match(h,/<dt>Workstreams named \(3\)<\/dt><dd>Supplier day, Peer group, Kickoff<\/dd>/);
  assert.match(h,/<dt>Business case detail<\/dt><dd>none yet<\/dd>/);
  assert.match(h,/Nothing else leaves Kritt\.<\/p><details><summary>Show the exact text<\/summary><pre>/);
  const raw=h.match(/<pre>([\s\S]*?)<\/pre>/)?.[1];
  const unescaped=raw?.replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&gt;/g,">").replace(/&lt;/g,"<").replace(/&amp;/g,"&");
  assert.equal(unescaped,outbound,"presentation never rewrites the hash-bound brief");
  assert.equal(preview.brief,outbound);
  const empty=researchHtml(panel,words,{...preview,brief:'{"company":"Grid","focus":"","competitors":[],"initiatives":[]}'});
  assert.doesNotMatch(empty,/<dt>Your question|<dt>Competitors|Workstreams named \(0\)/);
  assert.match(researchHtml(panel,words,{...preview,brief:"legacy <script>text</script>"}),/<pre>legacy &lt;script&gt;text&lt;\/script&gt;<\/pre>/);
});

test("summary includes meaningful business case detail and escapes every displayed field",()=>{
  const h=researchHtml(panel,words,{...preview,brief:JSON.stringify({company:'<img src=x onerror="bad()">',focus:"<script>x</script>",objective:"Cut waste",roles:["CFO"],priorities:["Growth"],problems:["Delay"],scores:{fit:50,value:0}})});
  assert.match(h,/Objective: Cut waste; Roles: CFO; Priorities: Growth; Problems: Delay; Fit: 50/);
  assert.doesNotMatch(h,/<script|<img|Value: 0/);
});

test("preview keeps form values collapsed and results precede the research-again form",()=>{
  const h=researchHtml(panel,words,preview,{focus:'Need "proof" <now>',competitors:"Gridline, Voltic",fresh:true});
  assert.match(h,/<details class="research-edit"><summary>Edit question<\/summary><form/);
  assert.match(h,/name="focus" maxlength="200" value="Need &quot;proof&quot; &lt;now&gt;"/);
  assert.match(h,/placeholder="Gridline, Voltic" value="Gridline, Voltic"/);
  assert.equal(primaries(h),1);
  const done=researchHtml({...panel,run:{state:"done"},result:sampleResearch},words,null,{fresh:true});
  assert.ok(done.indexOf("<article>")<done.indexOf('<details class="research-again">'));
  assert.match(done,/<summary>Research again<\/summary>/);
  assert.match(done,/type="checkbox" name="fresh" checked/);
});

test("status shows a readable date, state color and actual spend against the run limit",()=>{
  const finished="2026-12-04T18:16:13.531Z";
  const expected=new Date(finished).toLocaleString(undefined,{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
  for(const state of ["done","failed","capped","declined","cancelled"]){
    const h=researchHtml({...panel,cap_cents:900,run:{state,cap_cents:300,cost_cents:42,finished_at:finished}},words);
    assert.match(h,/Cost USD 0.42 of 3.00/);
    assert.ok(h.includes(`<time datetime="${finished}">${expected}</time>`));
    assert.match(h,["failed","capped","declined"].includes(state)?/<span class="chip error">/:/<span class="chip">/);
    assert.doesNotMatch(h,/Spend limit:/);
  }
  const pending=researchHtml({...panel,run:{state:"awaiting_approval",cap_cents:200,created_at:finished}},words);
  assert.match(pending,/Spend limit: USD 2.00/);
  assert.match(pending,/<span class="chip warn">Awaiting approval/);
  assert.doesNotMatch(researchHtml({...panel,run:{state:"done",finished_at:"bad date"}},words),/Invalid Date|<time/);
});

test("failed runs explain the error and charge; pinned and proposed findings expose their state",()=>{
  const failed=researchHtml({...panel,run:{state:"failed",cost_cents:42,error:"Provider <script>timeout</script>"}},words);
  assert.match(failed,/Research could not finish\./);
  assert.doesNotMatch(failed,/Provider|<script/);
  assert.match(failed,/Nothing was charged beyond USD 0.42\./);
  assert.match(failed,/>Try again<\/button>/);
  const result={...sampleResearch,findings:[{...sampleResearch.findings[0],id:"f1",state:"pinned",proposal_id:"p1"}]};
  const h=researchHtml({...panel,run:{state:"done"},result},words);
  assert.match(h,/aria-pressed="true" data-finding-action="pin"[^>]*>Pinned/);
  assert.match(h,/data-finding-action="propose"[^>]* disabled>Proposed/);
});

test("viewers have no buttons or editable form in every research state, even with a stale preview",()=>{
  for(const state of [null,"awaiting_approval","queued","running","done","failed","capped","declined","cancelled"]){
    const h=researchHtml({...panel,can_write:false,run:state?{state}:null,result:sampleResearch},words,preview);
    assert.doesNotMatch(h,/<button|<form|data-finding-action|data-research-start|class="research-brief"/);
  }
});

test("failed reason is readable to viewers and smaller finding lists render cleanly",()=>{
  for(const [code,label] of [["format:situation,findings.2.evidence","The answer didn’t fit the expected format (situation, findings.2.evidence)."],
    ["timeout","Research ran out of time."],["upstream:503","The research service returned an error (HTTP 503)."],
    ["cancelled_by_policy","Research stopped because this run was no longer allowed."]]){
    const html=researchHtml({...panel,can_write:false,run:{state:"failed",error:code}},words);
    assert.ok(html.includes(label));assert.doesNotMatch(html,/<button|<form/);
  }
  for(const count of [1,2]){
    const result={...sampleResearch,findings:sampleResearch.findings.slice(0,count)};
    const html=researchHtml({...panel,run:{state:"done"},result},words);
    const items=html.split('<ol class="research-findings">')[1]?.split("</ol>")[0];
    assert.equal((items?.match(/<li>/g)??[]).length,count);
  }
});
