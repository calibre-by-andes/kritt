export const FEEDS = ["news","hires","jobs","data"] as const;
export type Feed = (typeof FEEDS)[number];
export type SignalTarget = { workspace:string; opportunity_id:string; space_id:string; company_id:string; company_name:string;
  news_query:string; org_number:string; careers_url:string; updated_by:string; updated_at:string };
export type RawSignal = { sourceId:string; kind:string; title:string; snippet:string; url:string; publishedAt:string|null };
export type SafeFetch = (url:string, headers?:Readonly<Record<string,string>>) => Promise<{status:number;type:string;body:string;etag?:string;lastModified?:string}>;
export interface SignalAdapter {
  id:string; feed:Feed; real:boolean;
  fetch(target:SignalTarget,ctx:{http:SafeFetch;now:()=>number}):Promise<RawSignal[]>;
}
export class SignalSourceError extends Error {
  constructor(readonly reason:"bad_response"|"unavailable"|"disallowed"|"limited") {super(reason); }
}
