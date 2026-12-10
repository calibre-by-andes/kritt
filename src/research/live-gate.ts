import type { DatabaseSync } from "node:sqlite";
import { TEST_CAP_CENTS,testLedger,type TestLedger } from "./ledger.ts";
import { failureReason } from "./failure.ts";
import { ResearchFanoutExceeded,type ResearchEngine,type Usage } from "./engine.ts";
import { workspaceHas } from "../workspaces.ts";
export const EMPTY_RESEARCH_IDS:ReadonlySet<string>=new Set();
const dealId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function parseResearchTestDeals(raw:string|undefined):ReadonlySet<string> {
  if(!raw?.trim())return EMPTY_RESEARCH_IDS;
  const ids=raw.split(",").map(id=>id.trim().toLowerCase());
  if(ids.length>10||ids.some(id=>!dealId.test(id))||new Set(ids).size!==ids.length)throw Error("Invalid research test allowlist.");
  return new Set(ids);
}
// Recheck the workspace, deal, cap and durable reservation at the last boundary before any paid call.
export function guardLiveResearch(db:DatabaseSync,upstream:ResearchEngine,deals:ReadonlySet<string>,opts?:{ledger:TestLedger;onSession?:(runId:string,id:string)=>void}):ResearchEngine {
  if(upstream.synthetic||!upstream.verifyBudget||!upstream.findSession||!upstream.readUsage||!upstream.readIdleUsage||!deals.size)throw Error("The guarded research test is not configured.");
  const verify=upstream.verifyBudget.bind(upstream),find=upstream.findSession.bind(upstream),read=upstream.readUsage.bind(upstream);
  const idleUsage=upstream.readIdleUsage.bind(upstream);
  const failures=new Map<string,number>();
  const ledger=opts?.ledger??testLedger(db,(ws,deal)=>workspaceHas(ws,"research")&&deals.has(deal));
  const receipt=(id:string)=>{
    const r=ledger.bySession(id);if(!r)throw Error("No open research reservation.");return r;
  };
  async function stop(id:string,runId:string,state:"failed"|"capped",halt:boolean,usage?:Usage,failure?:string){
    if(halt)ledger.halt();
    // An interrupt must not depend on an accounting read succeeding.
    try{await upstream.cancel(id);}catch{console.warn("Research interrupt failed; cleanup will retry.");}
    ledger.finish(runId,state);
    failures.delete(id);
    return {state,usage,...(failure?{failure}:{})};
  }
  return {synthetic:false,abandon:ledger.abandon,pending:runId=>ledger.get(runId)?.cleanup===0,unwrap:upstream.unwrap?.bind(upstream),
    async start(req) {
      if(req.capCents!==TEST_CAP_CENTS||!req.workspace||!workspaceHas(req.workspace,"research")||!req.dealId||!deals.has(req.dealId))throw Error("Not an eligible research test.");
      if(!ledger.begin(req.runId,req.dealId))throw Error("No committed live research reservation.");
      const id=await upstream.start({runId:req.runId,brief:req.brief,capCents:req.capCents});
      ledger.transaction(()=>{ledger.session(req.runId,id);opts?.onSession?.(req.runId,id);});
      try{if(!await verify(id,TEST_CAP_CENTS))throw Error("The provider did not confirm the test budget.");}
      catch(e){ledger.halt();throw e;}
      return id;
    },
    async findSession(runId){
      const r=ledger.get(runId);
      if(!r||r.cleanup)return undefined;
      if(r.session_id)return r.session_id;
      const id=await find(runId);
      if(id)ledger.session(runId,id);
      return id;
    },
    async check(id) {
      const r=receipt(id);
      let usage:Usage|undefined;
      try{
        usage=await read(id);
        // Persist spend before thread listing or any other progress call can fail.
        if(ledger.usage(r.id,usage))return stop(id,r.id,"capped",false,usage);
        const status=await upstream.check(id);
        failures.delete(id);
        if(ledger.usage(r.id,status.usage))return stop(id,r.id,"capped",false,status.usage);
        if(status.state!=="running")ledger.finish(r.id,status.state);
        return status;
      }catch(e){
        if(e instanceof ResearchFanoutExceeded)return stop(id,r.id,"capped",true,usage);
        const count=(failures.get(id)??0)+1;
        failures.set(id,count);
        if(count>=2)return stop(id,r.id,"failed",true,usage,failureReason(e));
        throw e;
      }
    },
    finalUsage(runId){
      const r=ledger.get(runId);
      if(!r?.cleanup||r.charged_cents===null||!r.usage_json)return undefined;
      return {...JSON.parse(r.usage_json) as Usage,costCents:r.charged_cents};
    },
    async collect(id){receipt(id);return upstream.collect(id);},
    async cancel(id){if(ledger.bySession(id))await upstream.cancel(id);},
    async cleanup(id,beforeDelete){
      const r=ledger.bySession(id);
      // The provider is already gone if a crash happened after local receipt cleanup.
      if(!r)return;
      const final=await idleUsage(id);
      ledger.usage(r.id,final);
      await beforeDelete?.();
      await upstream.cleanup(id);
      if(ledger.get(r.id)?.charged_cents===null){
        // Cleanup happened, but do not clear an attempt whose final spend could not be reconciled.
        ledger.halt();
        throw Error("Final provider usage is unavailable.");
      }
      ledger.finish(r.id,r.state==="running"?"ended":r.state);
      ledger.clean(r.id);
      failures.delete(id);
    },
  };
}
