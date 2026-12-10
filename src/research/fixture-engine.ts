import type {ResearchEngine} from "./engine.ts";
export const sampleResearch={
  governing_thought:"Confirm the autumn handover milestones before proposing a wider rollout.",
  situation:"A synthetic grid modernization programme is preparing its next handover.",
  complication:"Three public sources leave the timing and governance assumptions untested.",
  findings:[
    {title:"The public consultation gives the team a near-term timing window.",factor:"plan",evidence:"The synthetic consultation notice gives an autumn review window.",so_what:"Use the next meeting to confirm the application deadline.",confidence:"high",source_ids:[1]},
    {title:"The disclosed programme scope is narrower than the original assumption.",factor:"fit",evidence:"The synthetic filing names two substation packages.",so_what:"Propose a focused scope rather than a fleet-wide pilot.",confidence:"medium",source_ids:[2]},
    {title:"Operational handover needs a named decision role before the next gate.",factor:"power",evidence:"The synthetic operating note separates project and acceptance decisions.",so_what:"Ask the operations lead which role owns acceptance.",confidence:"medium",source_ids:[3]},
  ],
  next_step:{text:"Agree who accepts the handover and by when.",factor:"plan",why:"It resolves the largest assumption before broader planning."},
  gaps:["No public estimate of delivery cost was found."],
  sources:[{id:1,url:"https://filings.example.com/window",title:"Synthetic consultation notice",host:"filings.example.com",published_at:null,quote:"Autumn window"},
    {id:2,url:"https://filings.example.com/scope",title:"Synthetic programme scope",host:"filings.example.com",published_at:null,quote:"Two packages"},
    {id:3,url:"https://reports.example.com/acceptance",title:"Synthetic operating note",host:"reports.example.com",published_at:null,quote:"Separate decisions"}],
};
export function createFixtureEngine(result:unknown=sampleResearch):ResearchEngine {
  return {synthetic:true,async start(r){return "fixture_"+r.runId;},
    async check(){return {state:"done",usage:{costCents:0,inputTokens:0,outputTokens:0,webSearches:0,activeSeconds:0}};},
    async collect(){return structuredClone(result);},
    async cancel(){},async cleanup(){},
  };
}
