import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import type { Store } from "../src/store.ts";
import { createTwentyClient,isRecordId } from "../src/crm-twenty.ts";
import { stubSignals } from "../src/signals/stubs.ts";
import type { SignalTarget } from "../src/signals/adapter.ts";
type DemoClient=Pick<ReturnType<typeof createTwentyClient>,"getDeal"|"companyNames">;
export async function seed360(store:Store,owner:string,ws:string,deal:string,client:DemoClient,now=()=>Date.now()) {
  const dc=ws==="harbor"?store.dealCases.byDeal(ws,deal):null;
  if(!dc||dc.owner_id!==owner||!dc.company_id)throw Error("Only the local Nordic Grid Co demo can be seeded.");
  const record=await client.getDeal(deal);
  const name=record.companyId===dc.company_id?(await client.companyNames([dc.company_id])).get(dc.company_id)?.name:null;
  if(name!=="Nordic Grid Co")throw Error("Only the local Nordic Grid Co demo can be seeded.");
  const target:SignalTarget={workspace:ws,opportunity_id:deal,space_id:store.spaces.dealSpaceId(ws,deal)??"",
    company_id:dc.company_id,company_name:name,news_query:"",org_number:"",careers_url:"",updated_by:owner,updated_at:new Date(now()).toISOString()};
  let count=0;
  for(const adapter of stubSignals) {
    const rows=await adapter.fetch(target,{now,http:async()=>{throw Error("No network in the local demo");}});
    count+=store.signals.ingest(owner,ws,deal,adapter.feed,adapter.id,rows,true);
  }
  return count;
}
// Developer checkout only (uses tests/bot-fixture.ts). This command always creates an isolated Kritt dev store and loopback Twenty stub.
export async function local360Fixture(deal:string,overrides?:Record<string,unknown>) {
  if(!isRecordId(deal))throw Error("Use a synthetic deal UUID.");
  const { setup }=await import("../tests/bot-fixture.ts");
  const f=await setup({mcp:true,localOnly:true,overrides});
  try {
    const owner=await f.signUp("owner@example.com"), who=f.store.userByEmail("owner@example.com")!;
    const company=randomUUID();
    f.harbor.data.companies.push({id:company,name:"Nordic Grid Co",domainName:{primaryLinkUrl:"https://grid.example.com"}});
    f.harbor.data.opportunities.push({id:deal,name:"Nordic Grid Co",companyId:company,stage:"NEW",amount:{amountMicros:null,currencyCode:null},closeDate:null,pointOfContactId:null,ownerId:null});
    f.store.dealCases.ensure(who.id,{workspace:"harbor",opportunity_id:deal,company_id:company,title:"Grid operations pilot"});
    const client=createTwentyClient("harbor",f.harbor);
    const count=await seed360(f.store,who.id,"harbor",deal,client);
    return {...f,owner,ownerId:who.id,deal,count,client};
  } catch(e){await f.close();throw e;}
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const argv=process.argv.slice(2),i=argv.indexOf("--ws"),j=argv.indexOf("--deal");
  if(argv.length!==4||i<0||j<0||argv[i+1]!=="harbor"||!argv[j+1])throw Error("Use --ws harbor --deal <synthetic UUID>.");
  const fixture=await local360Fixture(argv[j+1]);
  console.log(fixture.count+" synthetic signals in the running local dev store. Open "+fixture.base+"/case/harbor/"+fixture.deal+"#signals");
  console.log("Sign in to the isolated app as owner@example.com / long-password. Ctrl+C closes the local demo.");
  process.once("SIGINT",()=>{void fixture.close();});
}
