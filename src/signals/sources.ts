import { createHash } from "node:crypto";
import { SignalSourceError,type SignalAdapter,type SafeFetch,type RawSignal } from "./adapter.ts";
import { plainSignal,signalLink } from "./sanitize.ts";
const bad=()=>new SignalSourceError("bad_response");
function obj(x:unknown):Record<string,unknown> { return x&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:{}; }
const scalar=(x:unknown)=>typeof x==="string"?x:typeof x==="number"?String(x):"";
function parse(body:string) { try { return obj(JSON.parse(body)); } catch { throw bad(); } }
function time(s:unknown) {
  if(typeof s!=="string") return null;
  if(/^\d{8}T\d{6}Z$/.test(s)) s=s.slice(0,4)+"-"+s.slice(4,6)+"-"+s.slice(6,8)+"T"+s.slice(9,11)+":"+s.slice(11,13)+":"+s.slice(13,15)+"Z";
  const n=Date.parse(String(s));return Number.isFinite(n)?new Date(n).toISOString():null;
}
export const newsAdapter:SignalAdapter={
  id:"news-search",feed:"news",real:true,
  async fetch(t,{http}) {
    if(!t.news_query) return [];
    const u=new URL("https://api.gdeltproject.org/api/v2/doc/doc");
    u.search=new URLSearchParams({query:t.news_query,mode:"artlist",format:"json",maxrecords:"10",sort:"datedesc"}).toString();
    const data=parse((await http(u.href)).body);
    if(!Array.isArray(data.articles))throw bad();
    return data.articles.slice(0,10).flatMap(x=>{
      const r=obj(x),url=signalLink(r.url),title=scalar(r.title);
      return url&&title?[{sourceId:url.href,kind:"news",title,snippet:"",url:url.href,publishedAt:time(r.seendate)}]:[];
    });
  },
};
export function makeRegisterAdapter(baseline?:{get:(t:Parameters<SignalAdapter["fetch"]>[0])=>Record<string,string>|undefined;set:(t:Parameters<SignalAdapter["fetch"]>[0],v:Record<string,string>)=>void}):SignalAdapter {
  const last=new Map<string,Record<string,string>>();
  return { id:"register-no",feed:"news",real:true,async fetch(t,{http,now}) {
    if(!/^\d{9}$/.test(t.org_number))return [];
    const base="https://data.brreg.no/enhetsregisteret/api/enheter/"+t.org_number;
    const r=parse((await http(base)).body);
    if(r.organisasjonsnummer!==t.org_number||typeof r.navn!=="string")throw bad();
    const address=obj(r.forretningsadresse), industry=obj(r.naeringskode1);
    const fields={name:scalar(r.navn),address:[...(Array.isArray(address.adresse)?address.adresse:[]),address.postnummer,address.poststed].map(scalar).join(" ").trim(),
      industry:scalar(industry.kode),headcount:scalar(r.antallAnsatte),bankruptcy:String(r.konkurs===true),windup:String(r.underAvvikling===true)};
    const key=JSON.stringify([t.workspace,t.opportunity_id,t.org_number]);
    const hashes=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,createHash("sha256").update(v).digest("hex")]));
    const prev=baseline?baseline.get(t):last.get(key);
    if(baseline)baseline.set(t,hashes);
    else {if(last.size>=5000&&!prev)last.delete(last.keys().next().value!);last.set(key,hashes);}
    if(!prev)return [];
    const labels={name:"Registered name changed",address:"Business address changed",industry:"Industry classification changed",
      headcount:"Employee count changed",bankruptcy:"Bankruptcy status changed",windup:"Wind-up status changed"};
    return (Object.keys(fields) as (keyof typeof fields)[]).flatMap(f=>hashes[f]===prev[f]?[]:[{
      sourceId:t.org_number+":"+f+":"+createHash("sha256").update(fields[f]).digest("hex").slice(0,16),kind:"filing",
      title:labels[f],snippet:plainSignal(fields[f],200),url:base,publishedAt:new Date(now()).toISOString(),
    }]);
  }};
}
const jobs = (raw:unknown):Record<string,unknown>[] => Array.isArray(raw)?raw.slice(0,50).flatMap(jobs):
  raw&&typeof raw==="object"?(()=>{const o=obj(raw);return o["@type"]==="JobPosting"?[o]:
    Array.isArray(o["@graph"])?o["@graph"].slice(0,50).map(obj).filter(x=>x["@type"]==="JobPosting"):[];})():[];
export const jobsAdapter:SignalAdapter={id:"careers-page",feed:"jobs",real:true,async fetch(t,{http}) {
  if(!t.careers_url)return [];
  const r=await http(t.careers_url), found:RawSignal[]=[];
  const input=r.body;
  if(/xml/.test(r.type)) {
    if(!/<(?:rss|feed)\b/i.test(input))throw bad();
    for(const m of input.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      const s=m[2]??"", title=plainSignal(/<title[^>]*>([\s\S]*?)<\/title>/.exec(s)?.[1],200);
      const candidate=/<link[^>]*href=["']([^"']+)/i.exec(s)?.[1]??/<link[^>]*>([^<]+)<\/link>/i.exec(s)?.[1];
      const url=signalLink(candidate?.trim());
      if(title&&url) found.push({sourceId:url.href,kind:"job",title,snippet:"",url:url.href,publishedAt:time(/<(?:published|pubDate)>([^<]+)</i.exec(s)?.[1])});
      if(found.length>=10)break;
    }
    return found;
  }
  if(!/html/.test(r.type))throw bad();
  for(const m of input.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    let v:unknown;try{v=JSON.parse(m[1]??"");}catch{continue;}
    for(const job of jobs(v)) {
      const title=scalar(job.title),url=signalLink(job.url??t.careers_url);
      if(!url||!title)continue;
      const sourceId=scalar(obj(job.identifier).value) || (job.url ? url.href : "job:"+createHash("sha256").update(url.href+"\0"+title).digest("hex"));
      found.push({sourceId,kind:"job",title,snippet:"",url:url.href,publishedAt:time(job.datePosted)});
      if(found.length>=10)return found;
    }
  }
  return found;
}};
export function checkedConditional(http:SafeFetch,saved:{etag?:string;lastModified?:string},update:(v:{etag?:string;lastModified?:string})=>void):SafeFetch {
  return async(url)=>{
    const r=await http(url,{...(saved.etag?{"if-none-match":saved.etag}:{}),...(saved.lastModified?{"if-modified-since":saved.lastModified}:{})});
    if(r.status===304) throw new NotModified();
    if(r.status!==200)throw bad();
    update({etag:r.etag,lastModified:r.lastModified});return r;
  };
}
export class NotModified extends Error {}
