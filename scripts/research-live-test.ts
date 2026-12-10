import type { ResearchEngine } from "../src/research/engine.ts";
import { TEST_CAP_CENTS,testLedger } from "../src/research/ledger.ts";
import { validatedResult } from "../src/research/schema.ts";

type Clock={now:()=>number;sleep:(ms:number)=>Promise<void>};
/**
 * Offline rehearsal of the guarded flow. Real engines cannot be passed to this script
 * until a reviewed provider-side ceiling and owner authorization exist.
 */
export async function rehearseOne(args:{ledger:ReturnType<typeof testLedger>;engine:ResearchEngine;id:string;ws:string;company:string;brief:string;clock:Clock}) {
  const {ledger,engine,id,ws,company,brief,clock}=args;
  if(!engine.synthetic)throw Error("Paid testing is disabled pending approval and a verified hard ceiling.");
  if(JSON.parse(brief).company!==company)throw Error("The brief does not match the test deal.");
  const clean=async (runId:string,sessionId:string,interrupt:boolean)=>{
    if(interrupt)await engine.cancel(sessionId);
    for(let n=0;n<5;n++){
      const latest=await engine.check(sessionId);
      ledger.usage(runId,latest.usage);
      if(latest.state!=="running"){
        await engine.cleanup(sessionId);ledger.clean(runId);return;
      }
      await clock.sleep(2000);
    }
    throw Error("Unresolved provider cleanup.");
  };
  // Resolve outstanding work first; a missing ID is not proof a timed-out create never happened.
  for(const item of ledger.rows().filter(row=>!row.cleanup)){
    const existing=item.session_id??await engine.findSession?.(item.id);
    if(!existing)throw Error("Unresolved provider cleanup.");
    ledger.session(item.id,existing);ledger.finish(item.id,"failed",clock.now());await clean(item.id,existing,true);
  }
  ledger.reserve(id,ws,company,clock.now());
  const begun=clock.now();
  let session:string|undefined,state="failed",failure:unknown;
  try {
    session=await engine.start({runId:id,brief,capCents:TEST_CAP_CENTS});
    ledger.session(id,session);
    if(!await engine.verifyBudget?.(session,TEST_CAP_CENTS))throw Error("The session budget could not be verified.");
    for(;;){
      const latest=await engine.check(session);
      if(ledger.usage(id,latest.usage)){state="capped";break;}
      if(latest.state==="done"||latest.state==="terminated"){
        validatedResult(await engine.collect(session));state="done";break;
      }
      if(latest.state!=="running"){state=latest.state;break;}
      if(clock.now()-begun>=20*60_000)break;
      await clock.sleep(5000);
    }
  }catch(e) {
    failure=e;
    if(!session)session=await engine.findSession?.(id);
    if(session)ledger.session(id,session);
  }finally {
    ledger.finish(id,state,clock.now());
    if(session)await clean(id,session,state!=="done");
  }
  if(failure)throw failure;
  return ledger.get(id);
}
if(process.argv[1]?.replaceAll("\\","/").endsWith("/research-live-test.ts")){
  console.error("Paid test not enabled. Run the offline ledger tests instead.");
  process.exitCode=1;
}
