import type { RawSignal } from "./adapter.ts";

const entities:Record<string,string> = { amp:"&",lt:"<",gt:">",quot:'"',apos:"'",nbsp:" " };
const decode=(s:string)=>s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(m,k:string)=>{
  if (k[0]!=="#") return entities[k.toLowerCase()] ?? m;
  const hex=k[1]?.toLowerCase()==="x";
  const n=Number.parseInt(k.slice(hex?2:1),hex?16:10);
  return n>0 && n<=0x10ffff && !(n>=0xd800 && n<=0xdfff) ? String.fromCodePoint(n) : "";
});
export function plainSignal(value:unknown, max:number) {
  if(typeof value!=="string") return "";
  const s=decode(value.slice(0,8192)).replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi," ")
    .replace(/<[^>]*>/g," ").replace(/\s+/g," ").replace(/\p{C}/gu,"").trim();
  return Array.from(s).slice(0,max).join("");
}
export function signalLink(input:unknown, httpsOnly=false) {
  if(typeof input!=="string" || input.length>500 || /\p{C}/u.test(input)) return null;
  let u:URL;
  try { u=new URL(input); } catch { return null; }
  if(!(u.protocol==="https:" || (!httpsOnly && u.protocol==="http:")) || u.username || u.password || !u.hostname) return null;
  u.hash="";
  for(const key of [...u.searchParams.keys()]) {
    if (/^(utm_.+|gclid|fbclid|msclkid|li_fat_id)$/i.test(key)) u.searchParams.delete(key);
    else if (/^(access_token|token|api[_-]?key|sig|signature|auth|credential|password)$/i.test(key)) return null;
  }
  return u.href.length<=500 ? u : null;
}
export function sanitizeSignal(raw:RawSignal) {
  const url=signalLink(raw.url),title=plainSignal(raw.title,200),kind=plainSignal(raw.kind,48);
  const sourceId=plainSignal(raw.sourceId,500);
  if(!url || !title || !kind || !sourceId) return null;
  const publishedAt=raw.publishedAt && Number.isFinite(Date.parse(raw.publishedAt)) ? new Date(raw.publishedAt).toISOString() : null;
  const canonicalId=/^https?:/i.test(sourceId) ? signalLink(sourceId)?.href : sourceId;
  if(!canonicalId) return null;
  return { title,kind,sourceId:canonicalId,snippet:plainSignal(raw.snippet,280),url:url.href,source_host:url.hostname,published_at:publishedAt };
}
