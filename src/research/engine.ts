import type { RepairIssue } from "./failure.ts";
export type Usage={costCents:number|null;inputTokens:number;outputTokens:number;webSearches:number;activeSeconds:number};
export type EngineStatus={state:"running"|"done"|"capped"|"failed"|"terminated";usage?:Usage;failure?:string};
export class ResearchResultPending extends Error {}
export class ResearchFanoutExceeded extends Error {}
export class ResearchSessionBusy extends Error {}
export interface ResearchEngine {
  abandon?(runId:string):boolean; pending?(runId:string):boolean; findSession?(runId:string):Promise<string|undefined>;
  verifyBudget?(id:string,capCents:number):Promise<boolean>;
  readonly synthetic:boolean;
  start(request:{runId:string;brief:string;capCents:number;workspace?:string;dealId?:string}):Promise<string>;
  check(id:string):Promise<EngineStatus>;
  readUsage?(id:string):Promise<Usage|undefined>;
  readIdleUsage?(id:string):Promise<Usage|undefined>;
  finalUsage?(runId:string):Usage|undefined;
  collect(id:string):Promise<unknown>;
  cancel(id:string):Promise<void>;
  cleanup(id:string,beforeDelete?:()=>Promise<void>):Promise<void>;
  repair?(id:string,issues:readonly RepairIssue[]):Promise<void>;
  unwrap?(body:string,headers:Record<string,string>):Promise<{eventId:string;sessionId?:string}>;
}
