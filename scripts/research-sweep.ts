import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { BETAS,createResearchClient,researchAgents } from "../src/research/managed-agents.ts";

type Receipt={id:string;state:string;charged_cents:number|null;usage_json:string|null;cleanup:number;session_id:string|null};
const notFound=(e:unknown)=>Boolean(e&&typeof e==="object"&&"status" in e&&e.status===404);
export async function verifyResearchSweep(client:Anthropic,leadId:string,receipts:Receipt[]) {
  if(!receipts.length||receipts.some(r=>!r.cleanup||r.charged_cents==null||
    (r.state!=="not_started"&&!r.session_id)))throw Error("The local ledger is not fully reconciled.");
  const runIds=new Set(receipts.map(r=>r.id)),sessionIds=new Set(receipts.flatMap(r=>r.session_id?[r.session_id]:[]));
  for await(const s of client.beta.sessions.list({agent_id:leadId,include_archived:true,betas:[...BETAS],limit:100})){
    if(sessionIds.has(s.id)||runIds.has(s.metadata.kritt_run??""))throw Error("A cohort provider session still exists.");
  }
  for(const scope_id of sessionIds){
    try {
      const files=await client.beta.files.list({scope_id,betas:[...BETAS],limit:1});
      if(files.data.length)throw Error("A cohort provider output still exists.");
    } catch(e){if(!notFound(e))throw e;}
  }
  return receipts.map((r,i)=>({attempt:i+1,state:r.state,list_cost_cents:r.charged_cents,usage:r.usage_json?JSON.parse(r.usage_json):null}));
}

if(process.argv[1]?.replaceAll("\\","/").endsWith("/research-sweep.ts")){
  const [approved,dbPath,manifest]=process.argv.slice(2);
  if(approved!=="--verify-approved-cohort"||!dbPath||!manifest)throw Error("The explicit approved cohort database and manifest are required.");
  const key=process.env.KRITT_RESEARCH_API_KEY??process.env.S2_ANTHROPIC_API_KEY;
  if(!key)throw Error("The approved research credential is not configured.");
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try{
    const a=researchAgents.parse(JSON.parse(readFileSync(manifest,"utf8")));
    const rows=db.prepare("SELECT r.id,r.state,r.charged_cents,r.usage_json,r.cleanup,i.session_id FROM research_test_receipts r LEFT JOIN research_test_session_ids i ON i.run_id=r.id ORDER BY r.rowid").all() as unknown as Receipt[];
    const verified=await verifyResearchSweep(createResearchClient(key),a.lead_id,rows);
    console.log(JSON.stringify({cleanup_verified:true,runs:verified},null,2));
  }catch(e){
    // Report the class and HTTP status, not a provider body containing private material.
    const status=e&&typeof e==="object"&&"status" in e&&Number.isInteger(e.status)?e.status:"local-verification";
    console.error("Research cleanup sweep failed:",status);
    process.exitCode=1;
  }finally{db.close();}
}
