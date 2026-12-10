import type http from "node:http";
import { z } from "zod";
import { currentActor } from "./actor.ts";
import { isRecordId } from "./crm-twenty.ts";
import { HttpError,type Store,type User } from "./store.ts";
import type { createDeals } from "./deals-routes.ts";
import { FEEDS } from "./signals/adapter.ts";
import { workspaceHas } from "./workspaces.ts";
type Fn=(req:http.IncomingMessage,res:http.ServerResponse,url:URL,params:Record<string,string>,user:User|null)=>Promise<void>;
const fields=z.strictObject({ news_query:z.string().max(120).optional(),org_number:z.string().max(9).optional(),
  careers_url:z.string().max(500).optional() });
export function createSignalRoutes({store,deals,enabled=()=>new Set<string>(),refresh=()=>"unavailable",refreshState=()=>null}:{
  store:Store;deals:ReturnType<typeof createDeals>;enabled?:()=>ReadonlySet<string>;
  refresh?:(ws:string,id:string)=>"queued"|"busy"|"recent"|"unavailable";
  refreshState?:(ws:string,id:string)=>"queued"|"done"|"failed"|null;
}) {
  return {mount({on,send,requireUser,readJson}:{on:(m:string,p:string,fn:Fn)=>void;
    send:(r:http.ServerResponse,s:number,b:unknown)=>void;requireUser:(u:User|null)=>User;
    readJson:<T>(r:http.IncomingMessage)=>Promise<T>}) {
    const base="/api/crm/:ws/deals/:id";
    function deal(me:User,p:Record<string,string>,write=false) {
      const id=p.id;
      if(!id || !isRecordId(id)) throw new HttpError(404,"Deal not found");
      const {ws,client}=deals.need(me.id,p.ws);
      if(!store.spaces.mayDeal(me.id,ws,id,"read")) throw new HttpError(404,"Deal not found");
      if(write && (currentActor() || !store.spaces.mayDeal(me.id,ws,id,"write"))) throw new HttpError(403,"This deal is read-only.");
      return {ws,id,client};
    }
    on("GET",base+"/signals",async(_req,res,_url,p,u)=>{
      const me=requireUser(u),{ws,id}=deal(me,p);
      const signals=store.signals.list(me.id,ws,id),target=store.signals.target(me.id,ws,id);
      const sources=workspaceHas(ws,"signals")?enabled():new Set<string>();
      const feeds=FEEDS.map(feed=>({ feed,count:signals.filter(s=>s.feed===feed).length,
        state:signals.some(s=>s.feed===feed&&s.synthetic)&&workspaceHas(ws,"signals")?"demo":
          feed==="news" && ((sources.has("news")&&target?.news_query)||(sources.has("register")&&target?.org_number)) ||
          feed==="jobs" && sources.has("jobs") && target?.careers_url ? "connected":"off" }));
      const can_write=!currentActor()&&store.spaces.mayDeal(me.id,ws,id,"write");
      send(res,200,{signals,target,feeds,can_write,can_configure:can_write&&workspaceHas(ws,"signals"),
        can_refresh:can_write&&workspaceHas(ws,"signals")&&sources.size>0,refresh_state:workspaceHas(ws,"signals")&&sources.size?refreshState(ws,id):null,demo:workspaceHas(ws,"signals")&&signals.some(x=>x.synthetic)});
    });
    on("PUT",base+"/signal-target",async(req,res,_url,p,u)=>{
      const me=requireUser(u),{ws,id,client}=deal(me,p,true);
      if(!workspaceHas(ws,"signals")) throw new HttpError(403,"External signals are not available in this workspace.");
      const parsed=fields.safeParse(await readJson<unknown>(req));
      if(!parsed.success) throw new HttpError(400,"Invalid signal target.");
      const record=await deals.twenty(()=>client.getDeal(id));
      if(!record.companyId) throw new HttpError(400,"Link an organisation to this deal first.");
      const co=await deals.twenty(()=>client.companyNames([record.companyId!]));
      const name=co.get(record.companyId)?.name;
      if(!name) throw new HttpError(404,"Organisation not found.");
      send(res,200,{target:store.signals.setTarget(me.id,ws,id,{id:record.companyId,name},parsed.data)});
    });
    for(const [verb,state] of [["pin","pinned"],["dismiss","dismissed"]] as const) {
      on("POST",base+"/signals/:sid/"+verb,async(_req,res,_url,p,u)=>{
        const me=requireUser(u),{ws,id}=deal(me,p,true);
        if(!/^sig_[a-f0-9]{64}$/.test(p.sid ?? "")) throw new HttpError(404,"Signal not found.");
        store.signals.state(me.id,ws,id,p.sid!,state); send(res,200,{ok:true});
      });
    }
    on("POST",base+"/signals/refresh",async(_req,res,_url,p,u)=>{
      const me=requireUser(u),{ws,id}=deal(me,p,true);
      if(!workspaceHas(ws,"signals") || !enabled().size) throw new HttpError(403,"External sources are not enabled.");
      const state=refresh(ws,id);
      if(state==="busy"){send(res,409,{error:"A signal refresh is already running.",code:"busy"});return;}
      if(state==="recent"){send(res,429,{error:"This deal was refreshed recently.",code:"recent"});return;}
      if(state!=="queued"){send(res,409,{error:"This deal has no active source.",code:"unavailable"});return;}
      send(res,202,{ok:true,state:"queued"});
    });
  }};
}
