import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { SpaceStore } from "./spaces-store.ts";
import { HttpError } from "./store.ts";
import { FEEDS, type Feed, type RawSignal, type SignalTarget } from "./signals/adapter.ts";
import { plainSignal, sanitizeSignal, signalLink } from "./signals/sanitize.ts";
import { featureWorkspace, workspaceHas } from "./workspaces.ts";

export const SIGNAL_SCHEMA=`
CREATE TABLE IF NOT EXISTS signal_targets (
  workspace TEXT NOT NULL, opportunity_id TEXT NOT NULL, space_id TEXT NOT NULL,
  company_id TEXT NOT NULL, company_name TEXT NOT NULL, news_query TEXT NOT NULL,
  org_number TEXT NOT NULL, careers_url TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(workspace,opportunity_id)
);
CREATE TABLE IF NOT EXISTS signal_register_baselines (
  workspace TEXT NOT NULL, opportunity_id TEXT NOT NULL, org_number TEXT NOT NULL, field_hashes TEXT NOT NULL,
  PRIMARY KEY(workspace,opportunity_id)
);
CREATE TABLE IF NOT EXISTS signals (
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, space_id TEXT NOT NULL, opportunity_id TEXT NOT NULL,
  feed TEXT NOT NULL CHECK(feed IN ('news','hires','jobs','data')),
  kind TEXT NOT NULL, title TEXT NOT NULL, snippet TEXT NOT NULL, url TEXT NOT NULL,
  source_host TEXT NOT NULL, published_at TEXT, fetched_at TEXT NOT NULL,
  adapter TEXT NOT NULL, synthetic INTEGER NOT NULL CHECK(synthetic IN (0,1)),
  state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new','pinned','dismissed')),
  state_by TEXT, state_at TEXT, dedupe_key TEXT NOT NULL, UNIQUE(workspace,opportunity_id,dedupe_key)
);
CREATE INDEX IF NOT EXISTS signal_deal_state ON signals(workspace,opportunity_id,state,fetched_at);
`;
type SignalRow={ id:string; feed:Feed; kind:string; title:string; snippet:string; url:string; source_host:string;
  published_at:string|null; fetched_at:string; synthetic:0|1; state:"new"|"pinned"|"dismissed"; state_at:string|null };
const publicCols="id, feed, kind, title, snippet, url, source_host, published_at, fetched_at, synthetic, state, state_at";
export class SignalStore {
  constructor(private db:DatabaseSync,private spaces:Pick<SpaceStore,"mayDeal"|"dealSpaceId">,private now=()=>Date.now()){}
  private guard(user:string,ws:string,deal:string,mode:"read"|"write") {
    if(!this.spaces.mayDeal(user,ws,deal,"read")) throw new HttpError(404,"Deal not found");
    if(mode==="write" && !this.spaces.mayDeal(user,ws,deal,"write")) throw new HttpError(403,"This deal is read-only.");
    const space=this.spaces.dealSpaceId(ws,deal);
    if(!space) throw new HttpError(404,"Deal not found");
    return space;
  }
  target(user:string,ws:string,deal:string) {
    const space=this.guard(user,ws,deal,"read");
    const row=this.db.prepare("SELECT company_name, news_query,org_number,careers_url FROM signal_targets WHERE workspace=? AND opportunity_id=? AND space_id=?").get(ws,deal,space);
    return row ?? null;
  }
  setTarget(user:string,ws:string,deal:string,company:{id:string;name:string},input:{news_query?:string;org_number?:string;careers_url?:string}) {
    const space=this.guard(user,ws,deal,"write");
    if(!workspaceHas(ws,"signals")) throw new HttpError(403,"External signals are not available in this workspace.");
    const org=input.org_number?.trim() ?? "", career=input.careers_url?.trim() ?? "";
    if(org && !/^\d{9}$/.test(org)) throw new HttpError(400,"Use a nine-digit organisation number.");
    const url=career ? signalLink(career,true) : null;
    if(career && !url) throw new HttpError(400,"Use a public HTTPS careers link.");
    this.db.prepare("INSERT INTO signal_targets VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(workspace,opportunity_id) DO UPDATE SET space_id=excluded.space_id, company_id=excluded.company_id, company_name=excluded.company_name, news_query=excluded.news_query, org_number=excluded.org_number, careers_url=excluded.careers_url, updated_by=excluded.updated_by, updated_at=excluded.updated_at")
      .run(ws,deal,space,company.id,plainSignal(company.name,160),plainSignal(input.news_query,120),org,url?.href ?? "",user,new Date(this.now()).toISOString());
    return this.target(user,ws,deal);
  }
  jobTargets() {
    const rows=this.db.prepare(`SELECT * FROM signal_targets WHERE workspace='${featureWorkspace("signals")}' ORDER BY updated_at`).all() as unknown as SignalTarget[];
    return rows.filter(t=>this.spaces.dealSpaceId(t.workspace,t.opportunity_id)===t.space_id &&
      this.spaces.mayDeal(t.updated_by,t.workspace,t.opportunity_id,"write"));
  }
  list(user:string,ws:string,deal:string,opts:{feed?:Feed;limit?:number;pinned?:boolean}={}) {
    const space=this.guard(user,ws,deal,"read");
    return this.db.prepare("SELECT "+publicCols+" FROM signals WHERE workspace=? AND opportunity_id=? AND space_id=? AND state!='dismissed' AND (? IS NULL OR feed=?) AND (?=0 OR state='pinned') ORDER BY COALESCE(published_at,fetched_at) DESC,id LIMIT ?")
      .all(ws,deal,space,opts.feed ?? null,opts.feed ?? null,opts.pinned?1:0,Math.max(1,Math.min(opts.limit ?? 100,300))) as unknown as SignalRow[];
  }
  ingest(user:string,ws:string,deal:string,feed:Feed,adapter:string,raw:RawSignal[],synthetic:boolean) {
    const space=this.guard(user,ws,deal,"write");
    if(!FEEDS.includes(feed)) return 0;
    const insert=this.db.prepare("INSERT OR IGNORE INTO signals (id,workspace,space_id,opportunity_id,feed,kind,title,snippet,url,source_host,published_at,fetched_at,adapter,synthetic,dedupe_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    let count=0;
    for(const item of raw.slice(0,10)) {
      const s=sanitizeSignal(item); if(!s) continue;
      const key=createHash("sha256").update(JSON.stringify([ws,deal,feed,s.sourceId])).digest("hex");
      count+=Number(insert.run("sig_"+key,ws,space,deal,feed,s.kind,s.title,s.snippet,s.url,s.source_host,s.published_at,
        new Date(this.now()).toISOString(),adapter,synthetic?1:0,key).changes);
    }
    return count;
  }
  state(user:string,ws:string,deal:string,id:string,action:"pinned"|"dismissed") {
    const space=this.guard(user,ws,deal,"write"), t=new Date(this.now()).toISOString();
    const found=this.db.prepare("UPDATE signals SET state=?,state_by=?,state_at=?, title=CASE WHEN ?='dismissed' THEN '' ELSE title END, snippet=CASE WHEN ?='dismissed' THEN '' ELSE snippet END, url=CASE WHEN ?='dismissed' THEN '' ELSE url END, source_host=CASE WHEN ?='dismissed' THEN '' ELSE source_host END, kind=CASE WHEN ?='dismissed' THEN '' ELSE kind END, published_at=CASE WHEN ?='dismissed' THEN NULL ELSE published_at END, adapter=CASE WHEN ?='dismissed' THEN '' ELSE adapter END WHERE id = ? AND workspace=? AND opportunity_id=? AND space_id=? AND state!='dismissed'")
      .run(action,action==="dismissed"?null:user,t,action,action,action,action,action,action,action,id,ws,deal,space);
    if(!found.changes) throw new HttpError(404,"Signal not found.");
  }
  registerBaseline(ws:string,deal:string,org:string) {
    const row=this.db.prepare("SELECT field_hashes FROM signal_register_baselines WHERE workspace=? AND opportunity_id=? AND org_number=?").get(ws,deal,org);
    return row ? JSON.parse(String(row.field_hashes)) as Record<string,string> : undefined;
  }
  saveRegisterBaseline(ws:string,deal:string,org:string,fields:Record<string,string>) {
    this.db.prepare("INSERT INTO signal_register_baselines VALUES (?,?,?,?) ON CONFLICT(workspace,opportunity_id) DO UPDATE SET org_number=excluded.org_number,field_hashes=excluded.field_hashes")
      .run(ws,deal,org,JSON.stringify(fields));
  }
  deleteFor(user:string) {
    this.db.prepare("UPDATE signals SET state_by=NULL WHERE state_by=?").run(user);
    this.db.prepare("UPDATE signal_targets SET updated_by='' WHERE updated_by=?").run(user);
  }
  forgetRegisterBaseline(ws:string,deal:string) {
    this.db.prepare("DELETE FROM signal_register_baselines WHERE workspace=? AND opportunity_id=?").run(ws,deal);
  }
  prune() {
    this.db.exec("DELETE FROM signal_register_baselines WHERE NOT EXISTS (SELECT 1 FROM signal_targets t WHERE t.workspace=signal_register_baselines.workspace AND t.opportunity_id=signal_register_baselines.opportunity_id AND t.org_number=signal_register_baselines.org_number)");
    this.db.prepare(`DELETE FROM signals WHERE workspace='${featureWorkspace("signals")}' AND state='new' AND fetched_at<?`)
     .run(new Date(this.now()-180*86400000).toISOString());
  }
}
