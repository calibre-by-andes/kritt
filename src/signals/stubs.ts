import { FEEDS, SignalSourceError,type Feed, type RawSignal, type SignalAdapter } from "./adapter.ts";
import { readFileSync } from "node:fs";
import { workspaceHas } from "../workspaces.ts";
const fixture=new URL("./demo.json",import.meta.url);
export const createStubSignals=(read=()=>readFileSync(fixture,"utf8")):SignalAdapter[]=>FEEDS.map(feed=>({
  id:"stub-"+feed,feed,real:false,
  async fetch(target,{now}) {
    if(!workspaceHas(target.workspace,"signals") || target.company_name!=="Nordic Grid Co") return [];
    let titles:Record<Feed,string[]>;
    try {
      titles=JSON.parse(read());
      if(!Array.isArray(titles?.[feed])||titles[feed].some(x=>typeof x!=="string"))throw Error();
    }catch{throw new SignalSourceError("bad_response");}
    return titles[feed].map((title,i):RawSignal=>{
      const url="https://signals.example.com/"+feed+"/"+(i+1);
      return { sourceId:url,kind:feed,title,snippet:"Synthetic example for Nordic Grid Co.",url,
        publishedAt:new Date(now()-(i+1)*86400000).toISOString() };
    });
  },
}));
export const stubSignals=createStubSignals();
