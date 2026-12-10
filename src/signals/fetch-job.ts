import type { SignalStore } from "../signal-store.ts";
import { SignalSourceError,type SafeFetch,type SignalTarget } from "./adapter.ts";
import { createSafeFetch } from "./safe-fetch.ts";
import { checkedConditional,jobsAdapter,makeRegisterAdapter,newsAdapter,NotModified } from "./sources.ts";
import { featureWorkspace, workspaceHas } from "../workspaces.ts";
const day=86400000;
const providers=["news","register","jobs"] as const;
const targetFields={news:"news_query",register:"org_number",jobs:"careers_url"} as const;
export function enabledSignalSources(env:NodeJS.ProcessEnv,workspace:string) {
  return new Set(workspaceHas(workspace,"signals")?(env.KRITT_SIGNALS_REAL ?? "").split(",").map(x=>x.trim()).filter(x=>providers.some(p=>x===p)):[]);
}
export function createSignalJob(store:SignalStore,{env=process.env,now=Date.now,http:provided,log=()=>{}}:{
  env?:NodeJS.ProcessEnv;now?:()=>number;http?:SafeFetch;log?:(host:string,status:number)=>void}={}) {
  const pendingBaselines=new Map<SignalTarget,Record<string,string>>();
  const adapters={news:newsAdapter,register:makeRegisterAdapter({
    get:t=>store.registerBaseline(t.workspace,t.opportunity_id,t.org_number),
    set:(t,v)=>{pendingBaselines.set(t,v);},
  }),jobs:jobsAdapter};
  const status=new Map<string,{at:number;target:string;etag?:string;lastModified?:string;failed?:boolean}>();
  const manual=new Map<string,number>();
  const refreshState=new Map<string,"queued"|"done"|"failed">();
  let daily=0,date=-1,used=0,busy=false;
  const budget=()=>{const d=Math.floor(now()/day);if(d!==date){date=d;daily=0;}if(used>=20||daily>=300)return false;used++;daily++;return true;};
  const http=provided ? ((url,headers)=>{if(!budget())return Promise.reject(new SignalSourceError("limited"));return provided(url,headers);}) as SafeFetch
    :createSafeFetch({budget,now,log});
  const enabled=()=>enabledSignalSources(env,featureWorkspace("signals"));
  async function run(targets:SignalTarget[],force=false) {
    if(busy||!enabled().size)return false;
    busy=true;used=0;
    try {
      let done=false;
      for(const t of targets) {
        if(!workspaceHas(t.workspace,"signals"))continue;
        for(const provider of enabled()) {
          const id=provider as typeof providers[number];
          if(used>=20) return done;
          const key=JSON.stringify([t.workspace,t.opportunity_id,id]);
          const target=t[targetFields[id]], saved=status.get(key), prev=saved?.target===target?saved:undefined;
          if(!target){status.delete(key);continue;}
          const threshold=force&&!prev?.failed?3600000:day;
          if(prev&&now()-prev.at<threshold)continue;
          const adapter=adapters[id];
          const current={...prev,target,at:now(),failed:false};
          try {
            const result=await adapter.fetch(t,{ http:checkedConditional(http,prev??{},v=>Object.assign(current,v)),now });
            store.ingest(t.updated_by,t.workspace,t.opportunity_id,adapter.feed,adapter.id,result,false);
            done=true;
            const fields=pendingBaselines.get(t);
            if(fields)store.saveRegisterBaseline(t.workspace,t.opportunity_id,t.org_number,fields);
          } catch(e) {
            if(e instanceof SignalSourceError && e.message==="limited") continue;
            if(e instanceof NotModified)done=true;else {current.at=now();current.failed=true;}
          } finally {pendingBaselines.delete(t);}
          if(status.size>=5000&&!saved)status.delete(status.keys().next().value!);
          status.set(key,current);
        }
      }
      return done;
    } finally {busy=false;}
  }
  return {enabled,refreshState:(ws:string,id:string)=>workspaceHas(ws,"signals")?refreshState.get(ws+":"+id)??null:null,
    async tick(){store.prune();if(!enabled().size)return false;return run(store.jobTargets());},
    refresh(ws:string,id:string):"queued"|"busy"|"recent"|"unavailable"{
      if(!workspaceHas(ws,"signals")||!enabled().size)return "unavailable";
      if(busy)return "busy";
      const key=ws+":"+id;
      if((manual.get(key)??-Infinity)+3600000>now())return "recent";
      const all=store.jobTargets().filter(t=>t.workspace===ws&&t.opportunity_id===id&&[...enabled()].some(p=>t[targetFields[p as keyof typeof targetFields]]));
      if(!all.length)return "unavailable";
      if(manual.size>=5000&&!manual.has(key)){const oldest=manual.keys().next().value!;manual.delete(oldest);refreshState.delete(oldest);}
      manual.set(key,now());
      // The timer callback and HTTP refresh share one runner. It claims busy synchronously.
      refreshState.set(key,"queued");
      const failed=()=>{manual.delete(key);refreshState.set(key,"failed");};
      void run(all,true).then(done=>{if(done)refreshState.set(key,"done");else failed();},failed);
      return "queued";
    },
  };
}
