import {test} from "node:test";
import assert from "node:assert/strict";
import { enabledSignalSources } from "../src/signals/fetch-job.ts";
import { model,refreshFeedback,signalsHtml } from "../web/case-signals-model.js";
import { ACCOUNT_UI } from "../src/i18n-account-work.ts";
const signals=[{id:"sample",title:'<img src=x onerror="bad()">',feed:"news",kind:"filing",url:"javascript:bad()",source_host:"example.com",state:"new"}];
test("360 rendering filters the ring and escapes external titles and links",()=>{
  const d={signals,feeds:[{feed:"news",state:"demo"}],demo:true,can_write:false};
  assert.equal(model(d).feeds.length,4);
  assert.equal(model(d).feeds[0]?.count,1);
  assert.equal(model(d,"jobs").rows.length,0);
  const html=signalsHtml(d,ACCOUNT_UI.en.signals,"all","Nordic Grid Co");
  assert.match(html,/Demo · synthetic data/); assert.match(html,/Nordic Grid Co/);
  assert.doesNotMatch(html,/<img|href="javascript|data-signal-pin/);
  assert.match(html,/&lt;img/);
  assert.match(signalsHtml({...d,can_write:true},ACCOUNT_UI.nb.signals),/data-signal-pin/);
});
test("all flag combinations leave the restricted 360 model off; refresh labels stay distinct",()=>{
  const options=["news","register","jobs"];
  for(let mask=0;mask<8;mask++){
    const value=options.filter((_,i)=>mask&(1<<i)).join(",");
    const sources=enabledSignalSources({KRITT_SIGNALS_REAL:value},"summit");
    assert.equal(sources.size,0);
    const data={signals:[],feeds:[],can_write:false,can_refresh:false,can_configure:false};
    assert.ok(model(data).feeds.every(f=>f.state==="off"));
    assert.doesNotMatch(signalsHtml(data,ACCOUNT_UI.en.signals),/data-signal-refresh|data-signal-target|class="signal-demo"/);
  }
  const words=ACCOUNT_UI.en.signals;
  assert.equal(refreshFeedback(words,"busy"),words.refreshBusy);
  assert.equal(refreshFeedback(words,"recent"),words.refreshRecent);
  assert.equal(refreshFeedback(words,"unavailable"),words.refreshNone);
});
