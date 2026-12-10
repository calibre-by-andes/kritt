import { z } from "zod";
import { FACTOR_KEYS } from "../business-case-model.ts";
import { plainSignal,signalLink } from "../signals/sanitize.ts";
import { blockedDomain } from "./blocked-domains.ts";
const max={thought:240,situation:300,complication:300,title:160,evidence:500,impact:240,
  next:240,gap:240,url:500,sourceTitle:200,host:250,date:40,quote:280,findings:5,sources:25} as const;
const txt=(n:number)=>z.string().min(1).max(n);
const id=z.number().int().min(1).max(999);
const finding=z.object({title:txt(max.title),factor:z.enum(FACTOR_KEYS),evidence:txt(max.evidence),so_what:txt(max.impact),
  confidence:z.enum(["high","medium","low"]),source_ids:z.array(id).min(1).max(25)});
const findings=z.array(finding).min(1).max(max.findings);
const source=z.object({id,url:txt(max.url),title:txt(max.sourceTitle),host:txt(max.host),
  published_at:z.string().max(max.date).nullable(),quote:z.string().max(max.quote)});
export const researchSchema=z.object({
  governing_thought:txt(max.thought),situation:txt(max.situation),complication:txt(max.complication),
  findings,next_step:z.object({text:txt(max.next),factor:z.enum(FACTOR_KEYS),why:txt(max.next)}),
  gaps:z.array(txt(max.gap)).max(5),sources:z.array(source).min(1).max(max.sources),
});
// A URL is an identifier, not prose. Permit it through input validation so an
// invalid or overlong URL is dropped as a whole, never shortened into a new URL.
const inputSchema=researchSchema.extend({sources:z.array(source.extend({url:z.string()})).max(max.sources)});
export type ResearchResult=z.infer<typeof researchSchema>;
function clamp(value:unknown,limit:number) {
  if(typeof value!=="string")return value; // Never manufacture missing required text.
  const clean=plainSignal(value,8192);
  if(clean.length<=limit)return clean;
  const prefix=clean.slice(0,limit-1).replace(/[\uD800-\uDBFF]$/u,"");
  const boundary=prefix.lastIndexOf(" ");
  const cut=clean[prefix.length]===" "||boundary<0?prefix:prefix.slice(0,boundary);
  return (cut||prefix).trimEnd()+"…";
}
const record=(value:unknown,f:(x:Record<string,unknown>)=>unknown)=>
  value!==null&&typeof value==="object"&&!Array.isArray(value)?f(value as Record<string,unknown>):value;
const list=(value:unknown,cap:number,f:(x:unknown)=>unknown)=>Array.isArray(value)?value.slice(0,cap).map(f):value;
export function validatedResult(input:unknown):ResearchResult {
  const b=inputSchema.parse(record(input,x=>({
    governing_thought:clamp(x.governing_thought,max.thought),situation:clamp(x.situation,max.situation),complication:clamp(x.complication,max.complication),
    findings:list(x.findings,max.findings,v=>record(v,f=>({title:clamp(f.title,max.title),factor:f.factor,evidence:clamp(f.evidence,max.evidence),
      so_what:clamp(f.so_what,max.impact),confidence:f.confidence,source_ids:f.source_ids}))),
    next_step:record(x.next_step,n=>({text:clamp(n.text,max.next),factor:n.factor,why:clamp(n.why,max.next)})),
    gaps:list(x.gaps,5,v=>clamp(v,max.gap)),
    sources:list(x.sources,max.sources,v=>record(v,s=>({id:s.id,url:s.url,title:clamp(s.title,max.sourceTitle),host:clamp(s.host,max.host),
      published_at:clamp(s.published_at,max.date),quote:clamp(s.quote,max.quote)}))),
  })));
  const seen=new Set<number>();
  const sources=b.sources.flatMap(s=>{
    const u=signalLink(s.url,true);
    if(!u||u.hostname.length>max.host||blockedDomain(u.hostname)||seen.has(s.id))return [];
    seen.add(s.id);
    return [{id:s.id,url:u.href,host:u.hostname,title:s.title,published_at:s.published_at&&Number.isFinite(Date.parse(s.published_at))?
      new Date(s.published_at).toISOString():null,quote:s.quote}];
  });
  const retained=b.findings.map(f=>({...f,source_ids:[...new Set(f.source_ids.filter(i=>seen.has(i)))]})).filter(f=>f.source_ids.length);
  // Report the actionable finding floor even if every source was filtered out.
  if(!retained.length)researchSchema.pick({findings:true}).parse({findings:retained});
  return researchSchema.parse({...b,findings:retained,sources});
}
