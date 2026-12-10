import { failureReason,formatIssues,safeFailureReason } from "./failure.ts";
import type { ResearchStore,Run } from "../research-store.ts";
import { ResearchResultPending,ResearchSessionBusy,type ResearchEngine } from "./engine.ts";
import { validatedResult } from "./schema.ts";
const TIMEOUT=20*60*1000;
const log=(phase:string,reason:string)=>console.warn("Research",phase,reason);
export function createResearchJob(store:ResearchStore, fixture:ResearchEngine,now=Date.now,live?:{engine:ResearchEngine;allowed:(r:Run)=>boolean}) {
  const active=new Map<string,Promise<void>>(), cleanAttempts=new Map<string,number>();
  const idleRetry=new Map<string,{at:number;delay:number}>();
  let stopped=false;
  async function doStep(id:string) {
    let r=store.raw(id);if(!r)return;
    const chosen=r.synthetic?fixture:live?.engine;
    if(!chosen){
      if(r.state==="queued"&&store.startClaim(id)){
        log("start","cancelled_by_policy");
        store.settle(id,"failed",undefined,undefined,"cancelled_by_policy");
      }
      return;
    }
    const engine:ResearchEngine=chosen;
    const allowed=(row:Run)=>row.synthetic?true:Boolean(live?.allowed(row));

    const current=()=>store.raw(id);
    const still=()=>{const x=current();return !!x&&x.state==="running"&&store.stillAllowed(x)&&allowed(x);};
    const fail=(phase:string,reason:string,usage?:Parameters<ResearchStore["settle"]>[2])=>{
      log(phase,reason);
      store.settle(id,"failed",usage,undefined,reason);
    };
    async function clean(row:Run) {
      const retry=idleRetry.get(id);
      if(row.cleanup!=="pending"||(cleanAttempts.get(id)??0)>=5||(retry&&retry.at>now()))return;
      let session=row.session_id;
      if(!session&&engine.abandon?.(id)){store.cleaned(id);return;}
      try {
        if(!session&&engine.pending?.(id)){
          session=await engine.findSession?.(id)??null;
          if(session)store.session(id,session);
        }
        if(!session)return; // An uncertain provider create still blocks further spend.
        if(["cancelled","failed","capped"].includes(row.state))await engine.cancel(session);
        const remote=session;
        const partial=!row.synthetic&&["failed","capped"].includes(row.state)?async()=>{
          try{
            const data=validatedResult(await engine.collect(remote));
            // After lost access we discard any recovered output rather than writing it into the new scope.
            if(allowed(row)&&store.stillAllowed(row))store.savePartial(id,data);
          }catch(e){log("collect partial",failureReason(e));}
        }:undefined;
        await engine.cleanup(remote,partial);
        const final=engine.finalUsage?.(id);if(final)store.finalUsage(id,final);
        idleRetry.delete(id);cleanAttempts.delete(id);store.cleaned(id);store.trim(row);
      } catch(e) {
        if(e instanceof ResearchSessionBusy){
          const delay=Math.min((retry?.delay??2500)*2,60000);
          idleRetry.set(id,{at:now()+delay,delay});
          return;
        }
        const attempts=(cleanAttempts.get(id)??0)+1;
        cleanAttempts.set(id,attempts);
        if(attempts>=5)store.cleanupStuck(id);
        log("cleanup",failureReason(e));
      }
    }
    if(r.state==="queued") {
      if(!store.startClaim(id))return;
      if(!still()||Boolean(r.synthetic)!==engine.synthetic){engine.abandon?.(id);fail("start","cancelled_by_policy");return;}
      try {
        const session=await engine.start({runId:id,brief:r.brief_text,capCents:r.cap_cents,...(!r.synthetic?{workspace:r.workspace,dealId:r.opportunity_id}:{})});
        store.session(id,session);
      } catch(e) {
        if(engine.pending?.(id))store.markCleanupPending(id);
        fail("start",failureReason(e));const x=current();if(x)await clean(x);return;
      }
      r=current();if(!r)return;
    }
    if(r.state!=="running"){await clean(r);return;}
    if(!r.session_id&&engine.pending?.(id)){
      // Restart between reservation and create response: never start a second session.
      store.markCleanupPending(id);fail("start","collect:Error");const x=current();if(x)await clean(x);return;
    }
    const permitted=still(),timedOut=now()-Date.parse(r.started_at??r.created_at)>=TIMEOUT;
    if(!permitted||timedOut||!r.session_id) {
      fail("check",!permitted?"cancelled_by_policy":timedOut?"timeout":"collect:Error");const x=current();if(x)await clean(x);return;
    }
    try {
      const status=await engine.check(r.session_id);
      if(!still()){
        fail("check","cancelled_by_policy",status.usage);
        const x=current();if(x)await clean(x);
        return;
      }
      if(status.state==="running")return;
      if(status.state==="done"||status.state==="terminated") {
        try {
          const data=validatedResult(await engine.collect(r.session_id));
          if(still())store.settle(id,"done",status.usage,data);
          else fail("collect","cancelled_by_policy",status.usage);
        } catch(e) {
          if(e instanceof ResearchResultPending && status.state==="done") return;
          const issues=formatIssues(e);
          if(issues&&status.state==="done"&&r.error!=="repair_attempted"&&engine.repair&&still()) {
            store.markRepair(id);
            try{await engine.repair(r.session_id,issues);return;}catch(repairError){log("repair",failureReason(repairError));}
          }
          fail("collect",still()?failureReason(e):"cancelled_by_policy",status.usage);
        }
      } else if(status.state==="failed")fail("check",safeFailureReason(status.failure)??"collect:Error",status.usage);
      else store.settle(id,status.state,status.usage);
      const x=current();if(x&&x.state!=="running")await clean(x);
    } catch(e) {log("check",failureReason(e));}
  }
  function run(id:string) {
    if(stopped)return Promise.resolve();
    const existing=active.get(id);if(existing)return existing;
    const p=doStep(id).finally(()=>active.delete(id));active.set(id,p);return p;
  }
  return {
    tick:()=>Promise.allSettled(store.actionable().map(x=>run(x.id))),
    wake(id:string){if(!stopped)setImmediate(()=>{void run(id).catch(()=>{});});},
    async stop(){stopped=true;await Promise.allSettled([...active.values()]);},
  };
}
