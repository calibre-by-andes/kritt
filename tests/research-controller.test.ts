import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {researchHtml} from "../web/case-research-model.js";
import {ACCOUNT_UI} from "../src/i18n-account-work.ts";

type Button={disabled:boolean;dataset:Record<string,string>;onclick?:()=>Promise<unknown>};
type Form={values:Map<string,string>;onsubmit?:(event:{preventDefault:()=>void})=>void};
class Root {
  isConnected=true;
  draws=0;
  html="";
  button:Button={disabled:false,dataset:{researchAction:"cancel"}};
  form:Form={values:new Map()};
  status={textContent:""};
  set innerHTML(value:string){this.html=value;this.draws++;this.button={disabled:false,dataset:{researchAction:"cancel"}};this.form={values:new Map()};}
  querySelector(selector:string){
    if(selector==="[data-research-error]")return this.status;
    if(selector==="[data-research-preview]")return this.html.includes("data-research-preview")?this.form:null;
    if(selector==="[data-research-start]")return this.html.includes("data-research-start")?this.button:null;
    if(selector==="[data-research-review]")return this.html.includes("data-research-review")?this.button:null;
    return null;
  }
  querySelectorAll(selector:string){return selector==="[data-research-action]"&&this.html.includes('data-research-action="cancel"')?[this.button]:[];}
}
const base={available:true,can_write:true,synthetic:true,cap_cents:300,run:null};
function harness(initial:unknown){
  const root=new Root(),calls:{url:string;options?:{method?:string;body?:unknown}}[]=[];
  let response=initial,poll:(()=>Promise<void>)|null=null;
  const preview={brief:'{ "company": "Grid", "focus": "Keep the exact spacing" }',preview_hash:"server-bound-hash",cap_cents:300};
  const api=async(url:string,options?:{method?:string;body?:unknown})=>{calls.push({url,options});if(response instanceof Error)throw response;return url.includes("/brief?")?preview:response;};
  const source=readFileSync(new URL("../web/case-research.js",import.meta.url),"utf8").replace(/^import .*;\r?\n/gm,"").replace("export async function mountResearch","async function mountResearch");
  const mount=new Function("api","accountWords","researchHtml","setTimeout","clearTimeout","FormData","URLSearchParams",source+"\nreturn mountResearch;")(
    api,()=>ACCOUNT_UI.en,researchHtml,(fn:()=>Promise<void>)=>{poll=fn;return 1;},()=>{poll=null;},class{constructor(private form:Form){}get(key:string){return this.form.values.get(key)??null;}},URLSearchParams,
  ) as (root:Root,options:{ws:string;id:string})=>Promise<void>;
  return {root,calls,preview,mount:()=>mount(root,{ws:"harbor",id:"fixture"}),respond:(value:unknown)=>{response=value;},tick:async()=>{assert.ok(poll,"a poll is scheduled");const fn=poll;poll=null;await fn();},hasPoll:()=>poll!==null};
}

test("unchanged research polls retain the Cancel element and redraw only on transition",async()=>{
  const running={...base,run:{id:"r1",state:"running",cost_cents:0}};
  const h=harness(running);
  await h.mount();
  const focused=h.root.button;
  h.respond({...running,run:{...running.run,cost_cents:12}});
  await h.tick();
  assert.equal(h.root.draws,1);
  assert.equal(h.root.button,focused,"polling preserves the focused DOM element");
  h.respond({...running,run:{...running.run,state:"done",cost_cents:42}});
  await h.tick();
  assert.equal(h.root.draws,2);
  assert.notEqual(h.root.button,focused);
  assert.equal(h.hasPoll(),false);
  assert.match(h.root.html,/Cost USD 0.42 of 3.00/);
  assert.ok(h.calls.every(call=>call.options===undefined),"polls only read fixture data");
});

test("polling retries a read failure and removes writer controls when access changes",async()=>{
  const running={...base,run:{id:"r1",state:"running"}};
  const h=harness(running);
  await h.mount();
  h.respond(new Error("mock read failure"));
  await h.tick();
  assert.equal(h.root.draws,1);
  assert.equal(h.root.status.textContent,ACCOUNT_UI.en.research.error);
  h.respond({...running,can_write:false});
  await h.tick();
  assert.equal(h.root.draws,2);
  assert.doesNotMatch(h.root.html,/<button|<form/);
  h.root.isConnected=false;
  const count=h.calls.length;
  await h.tick();
  assert.equal(h.calls.length,count,"unmounted panels stop polling");
});

test("preview redraw preserves inputs and a mocked start posts the server hash unchanged",async()=>{
  const h=harness(base);
  await h.mount();
  h.root.form.values.set("focus",'Keep "my question"');
  h.root.form.values.set("competitors","Gridline, Voltic");
  h.root.form.onsubmit?.({preventDefault(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(h.root.html,/value="Keep &quot;my question&quot;"/);
  assert.match(h.root.html,/value="Gridline, Voltic"/);
  assert.match(h.root.html,/<details class="research-edit">/);
  const request=h.calls.find(call=>call.url.includes("/brief?"));
  const url=new URL(request!.url,"http://fixture.invalid");
  assert.equal(url.searchParams.get("focus"),'Keep "my question"');
  assert.deepEqual(url.searchParams.getAll("competitor"),["Gridline","Voltic"]);
  await h.root.button.onclick?.();
  assert.deepEqual(h.calls.find(call=>call.options?.method==="POST")?.options?.body,{preview_hash:h.preview.preview_hash,fresh:false});
  assert.equal(h.preview.brief,'{ "company": "Grid", "focus": "Keep the exact spacing" }');
});

test("reviewing a fixture request posts approval with its exact server hash",async()=>{
  const h=harness({...base,run:{id:"request-1",state:"awaiting_approval"}});
  await h.mount();
  await h.root.button.onclick?.();
  assert.ok(h.calls.some(call=>call.url.endsWith("/brief?request=request-1")));
  assert.doesNotMatch(h.root.html,/data-research-review/);
  await h.root.button.onclick?.();
  const approval=h.calls.find(call=>call.options?.method==="POST");
  assert.ok(approval?.url.endsWith("/request-1/approve"));
  assert.deepEqual(approval?.options?.body,{preview_hash:h.preview.preview_hash});
});
