import { existsSync,mkdirSync,writeFileSync } from "node:fs";
import { dirname,resolve } from "node:path";
import { createResearchClient,setupResearch } from "../src/research/managed-agents.ts";
const file=resolve("data/research-agents.json");
const key=process.env.KRITT_RESEARCH_API_KEY;
if(process.argv.length!==3||process.argv[2]!=="--confirm-local-synthetic"||!key||existsSync(file)){
  console.error("Setup needs an approved environment credential and a fresh local manifest.");process.exitCode=1;
} else {
  try{
    const manifest=await setupResearch(createResearchClient(key));
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,JSON.stringify(manifest,null,2)+"\n",{mode:0o600,flag:"wx"});
    console.log("Created the local research test manifest.");
  }catch{console.error("Research setup failed; do not retry without checking the provider for partially created resources.");process.exitCode=1;}
}
