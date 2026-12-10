import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList,isIP } from "node:net";
import { SignalSourceError,type SafeFetch } from "./adapter.ts";
import { signalLink } from "./sanitize.ts";

const blocked=new BlockList();
for(const [ip,n] of [["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.168.0.0",16],["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",3]] as const) blocked.addSubnet(ip,n,"ipv4");
for(const [ip,n] of [["2001::",23],["2001:db8::",32],["2002::",16],["3fff::",20]] as const) blocked.addSubnet(ip,n,"ipv6");
export function publicSignalIp(ip:string) {
  const version=isIP(ip);
  if(!version || (version===6 && !/^[23][a-f0-9]{3}:/i.test(ip))) return false;
  return !blocked.check(ip,version===4?"ipv4":"ipv6");
}
type Answer={status:number;type:string;body:string;location?:string;etag?:string;lastModified?:string};
type Resolve=(name:string)=>Promise<{address:string;family:number}[]>;
type Wire=(url:URL,address:{address:string;family:number},headers:Record<string,string>,ms:number)=>Promise<Answer>;
const UA="KrittSignals/1.0 (public-source reader)";
const accepted=/^(?:application\/(?:[\w.+-]+\+)?(?:json|xml)|text\/(?:html|xml|plain))(?:\s*;|$)/i;
function wire(url:URL, ip:{address:string;family:number}, h:Record<string,string>, ms:number):Promise<Answer>{
  return new Promise((resolve,reject)=>{
    const req=request(url,{agent:false,headers:h,signal:AbortSignal.timeout(ms),
      lookup:(_n,_o,cb)=>{ if(_o.all) cb(null,[{address:ip.address,family:ip.family}]); else cb(null,ip.address,ip.family); }},res=>{
      const status=res.statusCode??0,type=String(res.headers["content-type"]??"");
      const out={status,type,body:"",location:res.headers.location,etag:res.headers.etag,lastModified:res.headers["last-modified"]};
      if((status>=300&&status<400)||status>=400){res.destroy();resolve(out);return;}
      if(!accepted.test(type)||Number(res.headers["content-length"]??0)>524288){res.destroy();reject(new SignalSourceError("bad_response"));return;}
      const chunks:Buffer[]=[];let count=0;
      res.on("data",(b:Buffer)=>{count+=b.length;if(count>524288){res.destroy();reject(new SignalSourceError("bad_response"));}else chunks.push(b);});
      res.on("end",()=>resolve({...out,body:Buffer.concat(chunks).toString("utf8")}));
      res.on("error",()=>reject(new SignalSourceError("unavailable")));
    });
    req.on("error",()=>reject(new SignalSourceError("unavailable")));req.end();
  });
}
const different=new SignalSourceError("disallowed");
function matchesRobot(pattern:string,value:string) {
  const end=pattern.endsWith("$");
  const parts=(end?pattern.slice(0,-1):pattern).split("*");
  if(parts.length===1) return end?value===parts[0]:value.startsWith(parts[0]??"");
  const first=parts.shift()??"", last=end?(parts.pop()??""):"";
  if(!value.startsWith(first)||(end&&!value.endsWith(last)))return false;
  let at=first.length;
  const max=end?value.length-last.length:value.length;
  for(const part of parts) {
    if(!part)continue;
    const next=value.indexOf(part,at);
    if(next<0||next+part.length>max)return false;
    at=next+part.length;
  }
  return at<=max;
}
export function robotsAllowed(body:string,url:URL) {
  const groups:{agents:string[];rules:[boolean,string][]}[]=[];let agents:string[]=[],rules:[boolean,string][]=[];
  const flush=()=>{if(agents.length)groups.push({agents,rules});agents=[];rules=[];};
  for(const row of body.split(/\r?\n/)){
    const colon=row.indexOf(":");if(colon<0)continue;
    const k=row.slice(0,colon).trim().toLowerCase(), value=row.slice(colon+1).split("#")[0]?.trim()??"";
    if(k==="user-agent"){if(rules.length)flush();agents.push(value.toLowerCase());}
    if((k==="allow"||k==="disallow")&&agents.length&&value)rules.push([k==="allow",value.slice(0,500)]);
  }
  flush();
  const exact=groups.filter(g=>g.agents.some(a=>a!=="*" && a && "krittsignals".startsWith(a)));
  const candidates=(exact.length?exact:groups.filter(g=>g.agents.includes("*"))).flatMap(g=>g.rules);
  let best=-1,allowed=true;
  for(const [allow,pat] of candidates) {
    if(matchesRobot(pat,url.pathname+url.search) && (pat.length>best||pat.length===best&&allow)){best=pat.length;allowed=allow;}
  }
  return allowed;
}
export function createSafeFetch(opts:{resolve?:Resolve;send?:Wire;now?:()=>number;sleep?:(ms:number)=>Promise<void>;
  requestTimeoutMs?:number;budget?:()=>boolean;log?:(host:string,status:number)=>void}={}):SafeFetch {
  const resolve=opts.resolve??(name=>lookup(name,{all:true})),send=opts.send??wire,now=opts.now??Date.now;
  const sleep=opts.sleep??(ms=>new Promise(r=>setTimeout(r,ms)));
  const robots=new Map<string,{until:number;body:string}>();
  const recent=new Map<string,number>();
  const delays=new Map<string,number>();
  async function hop(u:URL,headers:Record<string,string>,deadline:number) {
    const host=u.hostname.replace(/^\[|\]$/g,""), remaining=()=>deadline-now();
    if(remaining()<=0)throw new SignalSourceError("unavailable");
    let dnsTimer:ReturnType<typeof setTimeout>|undefined;
    const records=isIP(host)?[{address:host,family:isIP(host)}]:await Promise.race([resolve(host),new Promise<never>((_,reject)=>{
      dnsTimer=setTimeout(()=>reject(new SignalSourceError("unavailable")),Math.max(1,Math.min(8000,remaining())));
    })]).finally(()=>{if(dnsTimer)clearTimeout(dnsTimer);});
    if(!records.length||!records.every(x=>publicSignalIp(x.address))) throw different;
    const ready=Math.max(now(),(recent.get(host)??-Infinity)+Math.max(5000,delays.get(host)??0));
    if(ready>=deadline)throw new SignalSourceError("limited");
    recent.set(host,ready);
    if(ready>now())await sleep(ready-now());
    if(remaining()<=0)throw new SignalSourceError("unavailable");
    if(opts.budget && !opts.budget())throw new SignalSourceError("limited");
    const timeout=Math.max(1,Math.min(8000,opts.requestTimeoutMs??8000,remaining()));
    let wireTimer:ReturnType<typeof setTimeout>|undefined;
    const r=await Promise.race([send(u,records[0]!,{...headers,"user-agent":UA,accept:"application/json, application/xml, text/html, text/plain"},timeout),new Promise<never>((_,reject)=>{
      wireTimer=setTimeout(()=>reject(new SignalSourceError("unavailable")),timeout);
    })]).finally(()=>{if(wireTimer)clearTimeout(wireTimer);});
    if(Buffer.byteLength(r.body)>524288 || (r.status>=200&&r.status<300&&!accepted.test(r.type)))throw new SignalSourceError("bad_response");
    opts.log?.(host,r.status); return r;
  }
  async function robot(u:URL,deadline:number) {
    let a=robots.get(u.origin);
    if(!a||a.until<=now()) {
      let link:URL|null=new URL("/robots.txt",u.origin),r:Answer|undefined;
      for(let i=0;i<=3 && link;i++) {
        r=await hop(link,{},deadline);
        if(![301,302,303,307,308].includes(r.status))break;
        link=r.location?signalLink(new URL(r.location,link).href,true):null;
        if(!link || (link.port && link.port!=="443"))throw different;
      }
      if(!r)throw different;
      if(r.status===404||r.status===410) a={until:now()+86400000,body:""};
      else if(r.status===200) a={until:now()+86400000,body:r.body};
      else throw different;
      robots.set(u.origin,a);
      const requested=[...a.body.matchAll(/^[ \t]*crawl-delay:[ \t]*(\d+(?:\.\d+)?)[ \t]*(?:#.*)?\r?$/gim)].reduce((highest,m)=>Math.max(highest,Number(m[1])*1000),0);
      delays.set(u.hostname,Math.min(60000,requested));
    }
    if(!robotsAllowed(a.body,u))throw different;
  }
  return async(input,h={})=>{
    let u=signalLink(input,true);
    if(!u || (u.port && u.port!=="443"))throw different;
    const deadline=now()+40000,origin=u.origin;
    for(let i=0;i<=3;i++) {
      await robot(u,deadline);
      const headers:Record<string,string>={};
      if(u.origin===origin) for(const key of ["if-none-match","if-modified-since"]) if(h[key] && !/[\x00-\x1F\x7F]/.test(h[key])&&h[key].length<=256) headers[key]=h[key];
      const r=await hop(u,headers,deadline);
      if(r.status===304)return r;
      if(r.status<300) {
        if(/^text\/plain(?:\s*;|$)/i.test(r.type))throw new SignalSourceError("bad_response");
        return r;
      }
      if(![301,302,303,307,308].includes(r.status)||!r.location)throw new SignalSourceError("unavailable");
      try {u=signalLink(new URL(r.location,u).href,true);}catch{u=null;}
      if(!u || (u.port && u.port!=="443"))throw different;
    }
    throw new SignalSourceError("unavailable");
  };
}
