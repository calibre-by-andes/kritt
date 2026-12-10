import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { buildResearchBrief,renderBrief } from "../src/research/brief.ts";
import { emptyBusinessCase,blankRow } from "../src/business-case-model.ts";
test("outbound brief snapshot and privacy canary",()=>{
  const c=emptyBusinessCase(), row=blankRow(), Canary="never-export-08";
  c.corporate_objective={...c.corporate_objective,text:"Modernise grid operations",kpi:{metric:Canary,baseline:Canary,target:Canary,by_when:Canary}};
  c.people=[{id:"PRIVATE",status:"unknown",sources:[],last_confirmed_at:null,name:"Sample Person",title:"Grid lead",roles:["sponsor"],cares_about:Canary,layers:[]}];
  row.challenge={...row.challenge,status:"hypothesis",text:"Replace manual handover. Ask Sample Person at demo@example.com or +47 123 45 678. See https://private.example.com/file."};
  row.initiative={...row.initiative,name:"Substation handover",owner:Canary};row.anticipated_roi.text=Canary;
  row.challenge.sources=[{quote:Canary,date:"2026-12-04"}];c.rows=[row];c.scores={fit:65,value:50,power:30,plan:41,weakest:"power"};
  const b=renderBrief(buildResearchBrief({company:"Nordic Grid Co",businessCase:c,workstreams:[{title:"Review autumn plans"},{title:Canary,status:"done"}],focus:"Check public evidence."}));
  assert.equal(b.trim(),readFileSync(new URL("./fixtures/research/outbound.txt",import.meta.url),"utf8").replace(/\r\n/g,"\n").trim());
  assert.doesNotMatch(b,/Sample Person|demo@example|private\.example|123 45|never-export|PRIVATE/i);
});
test("accent variants that survive the scrub refuse to leave",()=>{
  assert.throws(()=>buildResearchBrief({company:"Nordic Grid Co",knownPeople:["Émile Test"],focus:"Ask Emile Test."}),/privacy review/);
});
