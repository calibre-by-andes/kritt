import { createHash } from "node:crypto";
import type http from "node:http";
import { z } from "zod";
import { currentActor } from "../actor.ts";
import type { BusinessCase } from "../business-case-model.ts";
import { isRecordId } from "../crm-twenty.ts";
import type { createDeals } from "../deals-routes.ts";
import { researchAllowed } from "../research-store.ts";
import { HttpError,type Store,type User } from "../store.ts";
import { buildResearchBrief,renderBrief } from "./brief.ts";
import { TEST_CAP_CENTS,TEST_TOTAL_CENTS } from "./ledger.ts";
import type { ResearchEngine } from "./engine.ts";
import type { createResearchJob } from "./job.ts";
import { workspaceHas } from "../workspaces.ts";
type Fn=(req:http.IncomingMessage,res:http.ServerResponse,url:URL,params:Record<string,string>,user:User|null)=>Promise<void>;
const input=z.strictObject({focus:z.string().max(200).optional(),competitors:z.array(z.string().max(100)).max(5).optional()});
const startInput=input.extend({preview_hash:z.string().regex(/^[a-f0-9]{64}$/),fresh:z.boolean().optional()});
export function createResearchRoutes({store,deals,engine,job,cap,daily,live}:{store:Store;deals:ReturnType<typeof createDeals>;engine:ResearchEngine;
  job:ReturnType<typeof createResearchJob>;cap:number;daily:number;live?:{engine:ResearchEngine;allows:(user:User,ws:string,id:string)=>boolean}}) {
  const seen=new Map<string,number>();
  const previews=new Map<string,{brief:string;until:number;synthetic:boolean}>();
  const hash=(brief:string)=>createHash("sha256").update(brief).digest("hex");
  const previewKey=(me:string,ws:string,deal:string,digest:string)=>[me,ws,deal,digest].join("\0");
  const base="/api/crm/:ws/deals/:id/research";
  function access(me:User,p:Record<string,string>,write=false) {
    const id=p.id;
    if(!id||!isRecordId(id)||!researchAllowed(p.ws??"")) throw new HttpError(404,"Research not available.");
    const {ws,client}=deals.need(me.id,p.ws);
    if(!store.spaces.mayDeal(me.id,ws,id,"read"))throw new HttpError(404,"Deal not found.");
    if(write&&(currentActor()||!store.spaces.mayDeal(me.id,ws,id,"write")))throw new HttpError(403,"This deal is read-only.");
    return {id,ws,client};
  }
  function isDemo(me:User,ws:string,deal:string) {
    return workspaceHas(ws,"research")&&engine.synthetic&&store.signals.list(me.id,ws,deal,{limit:300}).some(row=>row.synthetic===1);
  }
  function scope(me:User,ws:string,deal:string) {
    if(workspaceHas(ws,"research")&&live?.allows(me,ws,deal)&&store.spaces.mayDeal(me.id,ws,deal,"read"))return {synthetic:false,cap:TEST_CAP_CENTS,daily:Math.min(daily,TEST_TOTAL_CENTS)};
    return isDemo(me,ws,deal)?{synthetic:true,cap,daily}:null;
  }
  function requireScope(me:User,ws:string,deal:string) {
    const selection=scope(me,ws,deal);
    if(!selection)throw new HttpError(404,"Research not available.");
    return selection;
  }
  async function preview(me:User,p:Record<string,string>,options:z.infer<typeof input>) {
    const {ws,id,client}=access(me,p,true);
    const selection=requireScope(me,ws,id);
    const dc=store.dealCases.byDeal(ws,id);
    const local=store.signals.target(me.id,ws,id);
    let company=selection.synthetic&&typeof local?.company_name==="string"?local.company_name:"";

    if(!company) {
      const deal=await deals.twenty(()=>client.getDeal(id));
      if(!deal.companyId)throw new HttpError(400,"Link the deal to an organisation before researching it.");
      const co=await deals.twenty(()=>client.companyNames([deal.companyId!]));
      company=co.get(deal.companyId)?.name??"";
    }
    const businessCase=dc&&store.dealCases.may(me.id,dc,"read")?store.dealCases.latest(dc.id)?.json as Partial<BusinessCase>|undefined:undefined;
    if(!selection.synthetic&&!businessCase)throw new HttpError(409,"A business case is required for this research test.");
    let brief:string;
    try {brief=renderBrief(buildResearchBrief({company,businessCase,workstreams:store.workstreams.list(me.id,ws,id),...options}));}
    catch {throw new HttpError(400,"The research brief needs privacy review.");}
    if(previews.size>=1000)previews.delete(previews.keys().next().value!);
    previews.set(previewKey(me.id,ws,id,hash(brief)),{brief,until:Date.now()+600000,synthetic:selection.synthetic});
    return {brief,preview_hash:hash(brief),cap_cents:selection.cap,synthetic:selection.synthetic};
  }
  async function botRequest(user:User,ws:string,deal:string,bot:string,awaiting:boolean) {
    const selection=requireScope(user,ws,deal);
    const current=store.research.latest(user.id,ws,deal,selection.synthetic);
    if(current.run)return current;
    // The web call is postponed if the bot needs approval; the person sees the exact brief before it leaves.
    const dc=store.dealCases.byDeal(ws,deal);
    const {client}=deals.need(user.id,ws);
    const record=await deals.twenty(()=>client.getDeal(deal));
    const companyId=record.companyId;
    const company=companyId?(await deals.twenty(()=>client.companyNames([companyId]))).get(companyId)?.name:"";
    if(!company)throw new HttpError(400,"Set a research organisation on the deal first.");
    const bc=dc&&store.dealCases.may(user.id,dc,"read")?store.dealCases.latest(dc.id)?.json as Partial<BusinessCase>|undefined:undefined;
    if(!selection.synthetic&&!bc)throw new HttpError(409,"A business case is required for this research test.");
    let brief:string;try{brief=renderBrief(buildResearchBrief({company,businessCase:bc,workstreams:store.workstreams.list(user.id,ws,deal)}));}
    catch{throw new HttpError(400,"The research brief needs privacy review.");}
    const run=store.research.reserve({user:user.id,ws,deal,brief,...selection,bot,awaiting:awaiting||!selection.synthetic});
    if(run.state==="queued")job.wake(run.id);return {run,result:null};
  }
  function mount({on,send,requireUser,readJson,readRaw}:{on:(m:string,p:string,f:Fn)=>void;send:(r:http.ServerResponse,s:number,b:unknown)=>void;
    requireUser:(u:User|null)=>User;readJson:<T>(r:http.IncomingMessage)=>Promise<T>;readRaw:(r:http.IncomingMessage,cap:number)=>Promise<Buffer>}) {
    on("GET",base,async(_req,res,_url,p,u)=>{
      const me=requireUser(u);
      if(!researchAllowed(p.ws??"")){send(res,200,{available:false,can_write:false});return;}
      const {ws,id}=access(me,p);
      const selection=scope(me,ws,id); if(!selection){send(res,200,{available:false,can_write:false});return;}
      send(res,200,{...store.research.latest(me.id,ws,id,selection.synthetic),available:true,cap_cents:selection.cap,synthetic:selection.synthetic,
        can_write:!currentActor()&&store.spaces.mayDeal(me.id,ws,id,"write")});
    });
    on("GET",base+"/brief",async(_req,res,url,p,u)=>{
      const me=requireUser(u);
      if(url.searchParams.has("request")) {
        const {ws,id}=access(me,p,true);
        const selection=requireScope(me,ws,id);
        const brief=store.research.awaitingBrief(me.id,ws,id,url.searchParams.get("request")!);
        if(brief.synthetic!==selection.synthetic)throw new HttpError(404,"Research not available.");
        send(res,200,brief);
        return;
      }
      const options=input.safeParse({focus:url.searchParams.get("focus")??undefined,
        competitors:url.searchParams.getAll("competitor")});
      if(!options.success)throw new HttpError(400,"Invalid research focus.");
      send(res,200,await preview(me,p,options.data));
    });
    on("POST",base,async(req,res,_url,p,u)=>{
      const me=requireUser(u), {ws,id}=access(me,p,true), data=startInput.safeParse(await readJson<unknown>(req));
      const selection=requireScope(me,ws,id);
      if(!data.success)throw new HttpError(400,"Preview the exact research brief first.");
      const {preview_hash,fresh}=data.data;
      const shown=previews.get(previewKey(me.id,ws,id,preview_hash));
      if(!shown||shown.until<Date.now()||shown.synthetic!==selection.synthetic)throw new HttpError(409,"Preview the brief again.");
      const run=store.research.reserve({user:me.id,ws,deal:id,brief:shown.brief,...selection,fresh:selection.synthetic?fresh:false});
      if(run.state==="queued")job.wake(run.id);
      send(res,202,{run});
    });
    for(const action of ["approve","decline","cancel"] as const)on("POST",base+"/:rid/"+action,async(req,res,_url,p,u)=>{
      const me=requireUser(u),{ws,id}=access(me,p,true);
      const selection=requireScope(me,ws,id);
      if(action==="approve") {
        const shown=store.research.awaitingBrief(me.id,ws,id,p.rid??"");
        if(shown.synthetic!==selection.synthetic)throw new HttpError(404,"Research not available.");
        const data=z.strictObject({preview_hash:z.string()}).safeParse(await readJson<unknown>(req));
        if(!data.success||data.data.preview_hash!==shown.preview_hash)throw new HttpError(409,"Review the exact research brief before approving.");
      }
      const run=store.research.act(me.id,ws,id,p.rid??"",action,selection.daily);
      if(["queued","cancelled"].includes(run.state))job.wake(run.id);send(res,200,{run});
    });
    for(const action of ["pin","propose"] as const)on("POST",base+"/:rid/findings/:fid/"+action,async(_req,res,_url,p,u)=>{
      const me=requireUser(u),{ws,id}=access(me,p,true),rid=p.rid??"",fid=p.fid??"";
      const f=store.research.finding(me.id,ws,id,rid,fid,requireScope(me,ws,id).synthetic);
      let proposal=f.proposal_id??undefined;
      if(action==="propose"&&!proposal)proposal=store.workstreams.propose(me.id,ws,id,{raw:{kind:"research",title:f.title,next_step:f.so_what}},{by:"person"}).proposal.id;
      store.research.markFinding(me.id,ws,id,rid,fid,action==="pin"?"pinned":f.state==="pinned"?"pinned":"proposed",proposal);
      send(res,200,{ok:true,...(proposal?{proposal_id:proposal}:{})});
    });
    on("POST","/api/research/webhook",async(req,res)=>{
      try {
        const verifier=live?.engine??engine;
        if(!verifier.unwrap)throw Error();
        const bytes=await readRaw(req,262144);
        const headers=Object.fromEntries(Object.entries(req.headers).flatMap(([key,val])=>typeof val==="string"?[[key,val]]:[]));
        const event=await verifier.unwrap(bytes.toString("utf8"),headers);
        if(!seen.has(event.eventId)) {
          if(seen.size>=10000)seen.delete(seen.keys().next().value!);
          seen.set(event.eventId,Date.now());
          const id=event.sessionId?store.research.bySession(event.sessionId):undefined;
          if(id)job.wake(id);
        }
        send(res,202,{ok:true});
      } catch {send(res,400,{error:"Research webhook could not be verified."});}
    });
  }
  return {mount,botRequest};
}
