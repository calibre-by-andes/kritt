import { createHash,randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { SpaceStore } from "./spaces-store.ts";
import { HttpError } from "./store.ts";
import {safeFailureReason,storedFailure} from "./research/failure.ts";
import type { ResearchResult } from "./research/schema.ts";
import type { Usage } from "./research/engine.ts";
import { TEST_CAP_CENTS,type TestLedger } from "./research/ledger.ts";
import { featureWorkspace, workspaceHas } from "./workspaces.ts";
export const researchAllowed=(ws:string)=>workspaceHas(ws,"research");
const RW=()=>featureWorkspace("research");
type State="awaiting_approval"|"queued"|"running"|"done"|"failed"|"capped"|"cancelled"|"declined";
export type Run={id:string;workspace:string;space_id:string;opportunity_id:string;state:State;requested_by:string;requested_bot_id:string|null;
 approved_by:string|null;brief_hash:string;brief_text:string;session_id:string|null;cap_cents:number;cost_cents:number;input_tokens:number;
 output_tokens:number;web_searches:number;active_seconds:number;cleanup:"pending"|"done";error:string|null;created_at:string;
 started_at:string|null;finished_at:string|null;synthetic:number};
export const RESEARCH_SCHEMA=`
CREATE TABLE IF NOT EXISTS research_runs(
 id TEXT PRIMARY KEY,workspace TEXT NOT NULL,space_id TEXT NOT NULL,opportunity_id TEXT NOT NULL,
 state TEXT NOT NULL,requested_by TEXT NOT NULL,requested_bot_id TEXT,approved_by TEXT,brief_hash TEXT NOT NULL,brief_text TEXT NOT NULL,
 session_id TEXT UNIQUE,cap_cents INTEGER NOT NULL,cost_cents INTEGER NOT NULL DEFAULT 0,input_tokens INTEGER NOT NULL DEFAULT 0,
 output_tokens INTEGER NOT NULL DEFAULT 0,web_searches INTEGER NOT NULL DEFAULT 0,active_seconds INTEGER NOT NULL DEFAULT 0,
 cleanup TEXT NOT NULL DEFAULT 'done',error TEXT,created_at TEXT NOT NULL,started_at TEXT,finished_at TEXT,synthetic INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS research_by_deal ON research_runs(workspace,opportunity_id,space_id,created_at);
CREATE TABLE IF NOT EXISTS research_results(
 run_id TEXT PRIMARY KEY,workspace TEXT NOT NULL,space_id TEXT NOT NULL,opportunity_id TEXT NOT NULL,
 governing_thought TEXT NOT NULL,situation TEXT NOT NULL,complication TEXT NOT NULL,next_step_json TEXT NOT NULL,
 gaps_json TEXT NOT NULL,sources_json TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS research_findings(
 id TEXT PRIMARY KEY,run_id TEXT NOT NULL,workspace TEXT NOT NULL,space_id TEXT NOT NULL,opportunity_id TEXT NOT NULL,
 position INTEGER NOT NULL,factor TEXT NOT NULL,title TEXT NOT NULL,evidence TEXT NOT NULL,so_what TEXT NOT NULL,confidence TEXT NOT NULL,
 source_ids_json TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'new',state_by TEXT,state_at TEXT,proposal_id TEXT
);
CREATE INDEX IF NOT EXISTS research_findings_run ON research_findings(run_id,workspace,space_id,position);
`;
const oslo=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Oslo",year:"numeric",month:"2-digit",day:"2-digit"});
const LIVE=["awaiting_approval","queued","running"];
const publicRun=(r:Run)=>({id:r.id,state:r.state,cap_cents:r.cap_cents,cost_cents:r.cost_cents,created_at:r.created_at,started_at:r.started_at,
  finished_at:r.finished_at,cleanup_pending:r.cleanup==="pending",cleanup_stuck:storedFailure(r.error).stuck,synthetic:Boolean(r.synthetic),error:r.state==="failed"?storedFailure(r.error).reason:null});
const spent=(r:Run)=>r.state==="queued"||r.state==="running"?r.cap_cents:r.cost_cents;
const publicFinding=(x:Record<string,unknown>)=>({ id:String(x.id),factor:String(x.factor),title:String(x.title),
  evidence:String(x.evidence),so_what:String(x.so_what),confidence:String(x.confidence),source_ids:JSON.parse(String(x.source_ids_json)) as number[],
  state:String(x.state),state_at:x.state_at==null?null:String(x.state_at),proposal_id:x.proposal_id==null?null:String(x.proposal_id) });
export class ResearchStore {
  constructor(private db:DatabaseSync,private spaces:Pick<SpaceStore,"mayDeal"|"dealSpaceId">,private now=Date.now,
    private userActive:(id:string)=>boolean=()=>true){}
  private testLedger?:TestLedger;
  useTestLedger(ledger:TestLedger){this.testLedger=ledger;}
  private admit(r:{id:string;workspace:string;opportunity_id:string;cap_cents:number},write:()=>void) {
    const ledger=this.testLedger;
    if(!ledger||r.cap_cents!==TEST_CAP_CENTS)throw new HttpError(404,"Research not available.");
    ledger.transaction(()=>{
      try{ledger.reserveInTransaction(r.id,r.workspace,r.opportunity_id,this.now());}
      catch{throw new HttpError(429,"The test budget, batch state or pending cleanup blocks a new attempt.");}
      write();
    });
  }
  private stamp(){return new Date(this.now()).toISOString();}
  private guard(user:string,ws:string,deal:string,mode:"read"|"write") {
    if(!researchAllowed(ws)||!this.spaces.mayDeal(user,ws,deal,"read"))throw new HttpError(404,"Research not available.");
    if(mode==="write"&&!this.spaces.mayDeal(user,ws,deal,"write"))throw new HttpError(403,"This deal is read-only.");
    const space=this.spaces.dealSpaceId(ws,deal);
    if(!space)throw new HttpError(404,"Deal not found.");
    return space;
  }
  latest(user:string,ws:string,deal:string,synthetic?:boolean) {
    const space=this.guard(user,ws,deal,"read");
    const r=this.db.prepare("SELECT * FROM research_runs WHERE workspace=? AND space_id=? AND opportunity_id=? AND (? IS NULL OR synthetic=?) ORDER BY created_at DESC,rowid DESC LIMIT 1").get(ws,space,deal,synthetic===undefined?null:Number(synthetic),Number(synthetic??false)) as Run|undefined;
    return r?{run:publicRun(r),result:this.result(r)}:{run:null,result:null};
  }
  waiting(user:string,ws:string) {
    if(!researchAllowed(ws))return [];
    return (this.db.prepare("SELECT * FROM research_runs WHERE workspace=? AND state='awaiting_approval' AND requested_by=? ORDER BY created_at DESC").all(ws,user) as unknown as Run[])
      .filter(r=>this.stillAllowed(r)).map(r=>({...publicRun(r),deal_id:r.opportunity_id}));
  }
  result(r:Run) {
    const x=this.db.prepare("SELECT * FROM research_results WHERE run_id=? AND workspace=? AND space_id=? AND opportunity_id=?").get(r.id,r.workspace,r.space_id,r.opportunity_id);
    return x?{ governing_thought:String(x.governing_thought),situation:String(x.situation),complication:String(x.complication),
      next_step:JSON.parse(String(x.next_step_json)),gaps:JSON.parse(String(x.gaps_json)),sources:JSON.parse(String(x.sources_json)),
      findings:this.db.prepare("SELECT * FROM research_findings WHERE run_id=? AND workspace=? AND space_id=? AND opportunity_id=? ORDER BY position")
        .all(r.id,r.workspace,r.space_id,r.opportunity_id).map(publicFinding) }:null;
  }
  private specific(user:string,ws:string,deal:string,id:string) {
    const s=this.guard(user,ws,deal,"write");
    const r=this.db.prepare("SELECT * FROM research_runs WHERE workspace=? AND space_id=? AND opportunity_id=? AND id=?").get(ws,s,deal,id) as Run|undefined;
    if(!r)throw new HttpError(404,"Research run not found.");return r;
  }
  awaitingBrief(user:string,ws:string,deal:string,id:string) {
    const r=this.specific(user,ws,deal,id);
    if(r.state!=="awaiting_approval")throw new HttpError(409,"This request is not waiting for approval.");
    return {brief:r.brief_text,preview_hash:r.brief_hash,cap_cents:r.cap_cents,synthetic:Boolean(r.synthetic)};
  }
  private cap(ws:string, amount:number, daily:number) {
    const recent=this.db.prepare("SELECT * FROM research_runs WHERE workspace=? AND (created_at>=? OR state IN ('queued','running'))").all(ws,new Date(this.now()-172800000).toISOString()) as unknown as Run[];
    if(recent.filter(r=>["queued","running"].includes(r.state)).length>=2)throw new HttpError(429,"Two research runs are already open.");
    const today=oslo.format(this.now());
    const used=recent.filter(r=>["queued","running"].includes(r.state)||oslo.format(new Date(r.finished_at??r.created_at))===today).reduce((sum,r)=>sum+spent(r),0);
    if(used+amount>daily)throw new HttpError(429,`Research daily cap is USD ${(daily/100).toFixed(2)}. It resets at midnight Oslo time.`);
  }
  reserve(input:{user:string;ws:string;deal:string;brief:string;cap:number;daily:number;synthetic:boolean;bot?:string;awaiting?:boolean;fresh?:boolean}) {
    const space=this.guard(input.user,input.ws,input.deal,"write"), hash=createHash("sha256").update(input.brief).digest("hex");
    const rows=this.db.prepare("SELECT * FROM research_runs WHERE workspace=? AND opportunity_id=? AND space_id=? AND synthetic=? ORDER BY created_at DESC,rowid DESC LIMIT 12").all(input.ws,input.deal,space,Number(input.synthetic)) as unknown as Run[];
    const prior=rows.find(r=>LIVE.includes(r.state)||(!input.fresh&&r.state==="done"&&r.brief_hash===hash&&Date.parse(r.created_at)>this.now()-86400000));
    if(prior)return publicRun(prior);
    if(!input.awaiting)this.cap(input.ws,input.cap,input.daily);
    const id="rr_"+randomUUID().replaceAll("-","");
    const insert=()=>{this.db.prepare("INSERT INTO research_runs (id,workspace,space_id,opportunity_id,state,requested_by,requested_bot_id,brief_hash,brief_text,cap_cents,created_at,synthetic) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id,input.ws,space,input.deal,input.awaiting?"awaiting_approval":"queued",input.user,input.bot??null,hash,input.brief,input.cap,this.stamp(),input.synthetic?1:0);};
    if(input.synthetic||input.awaiting)insert();
    else this.admit({id,workspace:input.ws,opportunity_id:input.deal,cap_cents:input.cap},insert);
    return publicRun(this.raw(id)!);
  }
  act(user:string,ws:string,deal:string,id:string,action:"approve"|"decline"|"cancel",daily:number) {
    const r=this.specific(user,ws,deal,id);
    if(action==="approve"||action==="decline") {
      if(r.state!=="awaiting_approval")throw new HttpError(409,"This request is not waiting for approval.");
      if(action==="approve")this.cap(ws,r.cap_cents,daily);
      const update=()=>{this.db.prepare("UPDATE research_runs SET state=?,approved_by=?,finished_at=? WHERE id=?")
        .run(action==="approve"?"queued":"declined",user,action==="decline"?this.stamp():null,id);};
      if(action==="approve"&&!r.synthetic)this.admit(r,update);
      else update();
    } else if(LIVE.includes(r.state)) {
      if(!r.synthetic&&r.state==="queued")this.testLedger?.abandon(id);
      const paidOpen=!r.synthetic&&this.testLedger?.get(id)?.cleanup===0;
      this.db.prepare("UPDATE research_runs SET state='cancelled',finished_at=?,cleanup=?,cost_cents=? WHERE id=?")
        .run(this.stamp(),(r.session_id||paidOpen)?"pending":"done",r.session_id||r.state==="running"?r.cap_cents:0,id);
    } else throw new HttpError(409,"No open research run to cancel.");
    return publicRun(this.raw(id)!);
  }
  raw(id:string){return this.db.prepare(`SELECT * FROM research_runs WHERE workspace='${RW()}' AND id=?`).get(id) as Run|undefined;}
  actionable(){return this.db.prepare(`SELECT * FROM research_runs WHERE workspace='${RW()}' AND (state IN ('queued','running') OR cleanup='pending') ORDER BY created_at`).all() as unknown as Run[];}
  bySession(session:string){return this.db.prepare(`SELECT id FROM research_runs WHERE workspace='${RW()}' AND session_id=?`).get(session)?.id as string|undefined;}
  stillAllowed(r:Run) {
    return researchAllowed(r.workspace)&&this.userActive(r.approved_by??r.requested_by)&&this.spaces.dealSpaceId(r.workspace,r.opportunity_id)===r.space_id&&
      this.spaces.mayDeal(r.approved_by??r.requested_by,r.workspace,r.opportunity_id,"write");
  }
  startClaim(id:string) {
    return Boolean(this.db.prepare(`UPDATE research_runs SET state='running',started_at=? WHERE workspace='${RW()}' AND id=? AND state='queued'`).run(this.stamp(),id).changes);
  }
  session(id:string,session:string) {this.db.prepare(`UPDATE research_runs SET session_id=?,cleanup='pending' WHERE id=? AND workspace='${RW()}'`).run(session,id);}
  markCleanupPending(id:string){this.db.prepare(`UPDATE research_runs SET cleanup='pending' WHERE workspace='${RW()}' AND id=?`).run(id);}
  markRepair(id:string){this.db.prepare("UPDATE research_runs SET error='repair_attempted' WHERE id=? AND state='running'").run(id);}
  settle(id:string,state:"done"|"failed"|"capped",usage?:Usage,data?:ResearchResult,reason?:string) {
    const r=this.raw(id);if(!r||r.state!=="running")return;
    const amount=usage?.costCents;
    const cost=typeof amount==="number"&&Number.isSafeInteger(amount)&&amount>=0?amount:(r.synthetic?0:r.cap_cents);
    this.db.exec("SAVEPOINT settle_research");
    try {
      this.db.prepare("UPDATE research_runs SET state=?,finished_at=?,cost_cents=?,input_tokens=?,output_tokens=?,web_searches=?,active_seconds=?,error=? WHERE id=?")
        .run(state,this.stamp(),cost,usage?.inputTokens??0,usage?.outputTokens??0,usage?.webSearches??0,usage?.activeSeconds??0,state==="failed"?(safeFailureReason(reason)??"collect:Error"):null,id);
      if(data&&(state==="done"||state==="capped"))this.insertResult(r,data);
      this.db.exec("RELEASE settle_research");
    } catch(e){this.db.exec("ROLLBACK TO settle_research; RELEASE settle_research");throw e;}
  }
  private insertResult(r:Run,data:ResearchResult){
    const id=r.id;
        this.db.prepare("INSERT INTO research_results VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(id,r.workspace,r.space_id,r.opportunity_id,
          data.governing_thought,data.situation,data.complication,JSON.stringify(data.next_step),JSON.stringify(data.gaps),JSON.stringify(data.sources),this.stamp());
        for(const [i,f] of data.findings.entries())this.db.prepare("INSERT INTO research_findings (id,run_id,workspace,space_id,opportunity_id,position,factor,title,evidence,so_what,confidence,source_ids_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
          .run("rf_"+randomUUID().replaceAll("-",""),id,r.workspace,r.space_id,r.opportunity_id,i,f.factor,f.title,f.evidence,f.so_what,f.confidence,JSON.stringify(f.source_ids));
  }
  savePartial(id:string,data:ResearchResult){
    const r=this.raw(id);
    if(!r||r.synthetic||!["failed","capped"].includes(r.state)||!this.stillAllowed(r)||this.result(r))return;
    this.db.exec("SAVEPOINT research_partial");
    try{this.insertResult(r,data);this.db.exec("RELEASE research_partial");}
    catch(e){this.db.exec("ROLLBACK TO research_partial; RELEASE research_partial");throw e;}
  }
  cleanupStuck(id:string){
    const reason=storedFailure(this.raw(id)?.error??null).reason;
    this.db.prepare(`UPDATE research_runs SET error=? WHERE workspace='${RW()}' AND id=? AND cleanup='pending'`)
      .run(reason?"cleanup_stuck|"+reason:"cleanup_stuck",id);
  }
  finalUsage(id:string,u:Usage){
    if(u.costCents===null)return;
    this.db.prepare(`UPDATE research_runs SET cost_cents=?,input_tokens=MAX(input_tokens,?),output_tokens=MAX(output_tokens,?),web_searches=MAX(web_searches,?),active_seconds=MAX(active_seconds,?) WHERE id=? AND workspace='${RW()}' AND synthetic=0`)
      .run(u.costCents,u.inputTokens,u.outputTokens,u.webSearches,u.activeSeconds,id);
  }
  cleaned(id:string){this.db.prepare(`UPDATE research_runs SET cleanup='done',session_id=NULL,error=CASE WHEN error='cleanup_stuck' THEN NULL WHEN error LIKE 'cleanup_stuck|%' THEN substr(error,15) ELSE error END WHERE id=? AND workspace='${RW()}'`).run(id);}
  finding(user:string,ws:string,deal:string,id:string,fid:string,expectedSynthetic?:boolean) {
    const r=this.specific(user,ws,deal,id);
    if(expectedSynthetic!==undefined&&Boolean(r.synthetic)!==expectedSynthetic)throw new HttpError(404,"Research not available.");
    const row=this.db.prepare("SELECT * FROM research_findings WHERE id=? AND run_id=? AND workspace=? AND space_id=? AND opportunity_id=?").get(fid,id,ws,r.space_id,deal);
    if(!row)throw new HttpError(404,"Finding not found.");return publicFinding(row);
  }
  markFinding(user:string,ws:string,deal:string,id:string,fid:string,state:"pinned"|"proposed",proposal?:string) {
    this.finding(user,ws,deal,id,fid);
    this.db.prepare("UPDATE research_findings SET state=?,state_by=?,state_at=?,proposal_id=COALESCE(?,proposal_id) WHERE id=? AND run_id=?")
      .run(state,user,this.stamp(),proposal??null,fid,id);
  }
  pinned(user:string,ws:string,deal:string) {
    if(!researchAllowed(ws))return [];
    const s=this.guard(user,ws,deal,"read");
    return this.db.prepare("SELECT * FROM research_findings WHERE workspace=? AND opportunity_id=? AND space_id=? AND state='pinned' ORDER BY state_at DESC LIMIT 300").all(ws,deal,s).map(publicFinding);
  }
  trim(r:Run) {
    const rows=this.db.prepare("SELECT id,state,cleanup FROM research_runs WHERE workspace=? AND opportunity_id=? AND space_id=? ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET 5")
      .all(r.workspace,r.opportunity_id,r.space_id);
    for(const x of rows)if(x.cleanup==="done"&&!LIVE.includes(String(x.state))&&!this.db.prepare("SELECT 1 FROM research_findings WHERE run_id=? AND state!='new'").get(String(x.id))) {
      this.db.prepare("DELETE FROM research_findings WHERE run_id=?").run(String(x.id));
      this.db.prepare("DELETE FROM research_results WHERE run_id=?").run(String(x.id));
      this.db.prepare("DELETE FROM research_runs WHERE id=?").run(String(x.id));
    }
  }
}
