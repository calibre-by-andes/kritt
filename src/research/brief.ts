import { FACTOR_KEYS,ROLES,type BusinessCase,type FactorKey } from "../business-case-model.ts";
import { plainSignal } from "../signals/sanitize.ts";
export type ResearchBrief={company:string; roles:string[]; objective:string; priorities:string[]; problems:string[];
  initiatives:string[]; competitors:string[]; scores:Record<FactorKey,number>; weakest:FactorKey; focus:string};
const esc=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
const tokenPattern=(name:string)=>new RegExp("(?<![\\p{L}\\p{N}])"+name.trim().split(/\s+/).map(esc).join("\\s+")+"(?![\\p{L}\\p{N}])","giu");
const fold=(s:string)=>s.normalize("NFKD").replace(/\p{M}/gu,"").toLocaleLowerCase("en");
function extractText(input:unknown) {return typeof input==="string"?plainSignal(input.normalize("NFKC"),1200):"";}
export function buildResearchBrief(input:{company:string;businessCase?:Partial<BusinessCase>|null; workstreams?:{title:string;status?:string;kind?:string}[];
  focus?:string; competitors?:string[];knownPeople?:string[]}):ResearchBrief {
  const c=input.businessCase,people=Array.isArray(c?.people)?c.people:[];
  const names=[...new Set([...people.map(p=>p.name),...(input.knownPeople??[])].map(extractText).filter(n=>n.length>=2))].sort((a,b)=>b.length-a.length);
  function scrub(v:unknown,max=160) {
    let s=extractText(v);
    for(const name of names)s=s.replace(tokenPattern(name),"[redacted]");
    s=s.replace(/\b(?:https?:\/\/|www\.)[^\s]+/giu,"[redacted]").replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu,"[redacted]")
      .replace(/(?<!\w)\+?\d(?:[\s().-]*\d){6,}(?!\w)/gu,"[redacted]").replace(/\d{6,}/g,"[redacted]");
    return Array.from(s.replace(/\s+/g," ").trim()).slice(0,max).join("");
  }
  const bounded=(values:unknown[],n:number)=>[...new Set(values.slice(0,100).map(v=>scrub(v)).filter(Boolean))].slice(0,n);
  const scores=Object.fromEntries(FACTOR_KEYS.map(k=>{const n=c?.scores?.[k];return [k,typeof n==="number"&&Number.isFinite(n)?Math.min(100,Math.max(0,n)):0];})) as Record<FactorKey,number>;
  const briefs:ResearchBrief={
    company:scrub(input.company),objective:scrub(c?.corporate_objective?.text),
    roles:bounded(people.flatMap(p=>[p.title,...(p.roles??[]).filter(r=>ROLES.includes(r))]),12),
    priorities:bounded((c?.mission_critical_priorities??[]).map(p=>p.name),8),
    problems:bounded((c?.rows??[]).flatMap(r=>["confirmed","hypothesis"].includes(r.challenge?.status)?[r.challenge.text]:[]),8),
    initiatives:bounded([...(c?.rows??[]).map(r=>r.initiative?.name),...(input.workstreams??[]).filter(w=>w.kind!=="research"&&!["done","dropped"].includes(w.status??"")).map(w=>w.title)],12),
    competitors:bounded(input.competitors??[],5),scores,
    weakest:FACTOR_KEYS.includes(c?.scores?.weakest as FactorKey)?c!.scores!.weakest:"value",
    focus:scrub(input.focus,200),
  };
  const candidate=fold(JSON.stringify(briefs));
  if(!briefs.company || names.some(n=>tokenPattern(fold(n)).test(candidate))) throw new Error("The research brief needs privacy review.");
  return briefs;
}
export function renderBrief(b:ResearchBrief) {
  return JSON.stringify(b,null,2);
}
