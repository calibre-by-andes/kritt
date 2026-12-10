import { ZodError } from "zod";
import { ResearchFanoutExceeded } from "./engine.ts";

const safePath=/^(?:result|json|governing_thought|situation|complication|next_step(?:\.(?:text|factor|why))?|gaps(?:\.\d{1,2})?|findings(?:\.\d{1,2}(?:\.(?:title|factor|evidence|so_what|confidence|source_ids(?:\.\d{1,2})?))?)?|sources(?:\.\d{1,2}(?:\.(?:id|url|title|host|published_at|quote))?)?)$/;
const safeIssue=new Set(["invalid_type","too_big","too_small","invalid_value","invalid_format","invalid_union","invalid_key","invalid_element","not_multiple_of","unrecognized_keys","custom","invalid_json"]);
const errorNames=new Set(["Error","TypeError","RangeError","SyntaxError","AbortError","APIConnectionError","ResearchResultPending","ResearchSessionBusy","ResearchFanoutExceeded"]);
export type RepairIssue={path:string;code:string};

export function safeIssues(issues:readonly RepairIssue[]):RepairIssue[]{
  const seen=new Set<string>();
  return issues.filter(({path,code})=>{
    if(!safePath.test(path)||!safeIssue.has(code)||seen.has(path))return false;
    seen.add(path);return true;
  }).slice(0,5);
}
export function formatIssues(error:unknown):RepairIssue[]|null{
  if(error instanceof SyntaxError)return [{path:"json",code:"invalid_json"}];
  if(!(error instanceof ZodError))return null;
  const issues=safeIssues(error.issues.map(i=>({path:i.path.length?i.path.map(String).join("."):"result",code:i.code})));
  return issues.length?issues:[{path:"result",code:"custom"}];
}
export function failureReason(error:unknown):string{
  const issues=formatIssues(error);
  if(issues)return "format:"+issues.map(i=>i.path).join(",");
  if(error instanceof ResearchFanoutExceeded)return "cancelled_by_policy";
  const name=error instanceof Error?error.name:"Error";
  if(name==="TimeoutError"||name==="APIConnectionTimeoutError")return "timeout";
  const status=error&&typeof error==="object"&&"status" in error?error.status:undefined;
  if(typeof status==="number"&&Number.isInteger(status)&&status>=400&&status<=599)return "upstream:"+status;
  return "collect:"+(errorNames.has(name)?name:"Error");
}
export function safeFailureReason(value:string|null|undefined):string|null{
  if(value==="timeout"||value==="cancelled_by_policy"||/^upstream:[45]\d{2}$/.test(value??""))return value!;
  if(value?.startsWith("collect:")&&errorNames.has(value.slice(8)))return value;
  if(value?.startsWith("format:")){
    const paths=value.slice(7).split(",");
    if(paths.length<=5&&paths.every(x=>safePath.test(x)))return value;
  }
  return null;
}
export function storedFailure(value:string|null){
  const stuck=value==="cleanup_stuck"||Boolean(value?.startsWith("cleanup_stuck|"));
  return {stuck,reason:safeFailureReason(stuck?value?.slice("cleanup_stuck|".length):value)};
}
