import assert from "node:assert/strict";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { verifyResearchSweep } from "../scripts/research-sweep.ts";

test("the cleanup sweep verifies only recorded scope and emits no provider IDs",async()=>{
 const receipt={id:"rr_fixture",state:"done",charged_cents:30,usage_json:'{"costCents":30}',cleanup:1,session_id:"session_private"};
 const fake=(sessions:Array<{id:string;metadata:{kritt_run?:string}}>,files:unknown[])=>({beta:{
   sessions:{async *list(params:{agent_id:string;include_archived:boolean}){assert.equal(params.agent_id,"lead-fixture");assert.ok(params.include_archived);yield* sessions;}},
   files:{async list(params:{scope_id:string}){assert.equal(params.scope_id,receipt.session_id);return {data:files};}},
 }}) as unknown as Anthropic;
 const verified=await verifyResearchSweep(fake([{id:"different-session",metadata:{}}],[]),"lead-fixture",[receipt]);
 assert.deepEqual(verified,[{attempt:1,state:"done",list_cost_cents:30,usage:{costCents:30}}]);
 await assert.rejects(verifyResearchSweep(fake([{id:"late-orphan",metadata:{kritt_run:receipt.id}}],[]),"lead-fixture",[receipt]),/session still exists/);
 await assert.rejects(verifyResearchSweep(fake([], [{}]),"lead-fixture",[receipt]),/output still exists/);
});
