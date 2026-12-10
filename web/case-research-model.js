const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const link=v=>{try{const u=new URL(v);return u.protocol==="https:"&&!u.username&&!u.password?u.href:"";}catch{return "";}};
const money=n=>"USD "+(Number(n||0)/100).toFixed(2);
const dateText=v=>v&&!Number.isNaN(new Date(v).getTime())?new Date(v).toLocaleString(undefined,{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}):"";
const list=v=>Array.isArray(v)?v.filter(x=>typeof x==="string"&&x.trim()):[];
function briefSummary(text,w) {
  let b;
  try{b=JSON.parse(text);}catch{return "";}
  if(!b||typeof b!=="object"||Array.isArray(b))return "";
  const field=(label,value)=>value?`<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`:"";
  const initiatives=list(b.initiatives);
  const detail=[
    typeof b.objective==="string"&&b.objective?`${w.objective}: ${b.objective}`:"",
    ...[[w.roles,b.roles],[w.priorities,b.priorities],[w.problems,b.problems]].map(([label,values])=>list(values).length?`${label}: ${list(values).join(", ")}`:""),
    ...Object.entries(b.scores??{}).filter(([key,value])=>w.factors?.[key]&&typeof value==="number"&&value>0).map(([key,value])=>`${w.factors[key]}: ${value}`),
  ].filter(Boolean).join("; ");
  return `<dl>${field(w.company,typeof b.company==="string"?b.company:"")}${field(w.question,typeof b.focus==="string"?b.focus:"")}${field(w.competitorsSummary,list(b.competitors).join(", "))}${field(`${w.workstreams} (${initiatives.length})`,initiatives.join(", "))}${field(w.businessCase,detail||w.noneYet)}</dl>`;
}
function failureText(code,w) {
  if(code==="timeout")return w.failureTimeout;
  if(code==="cancelled_by_policy")return w.failurePolicy;
  if(/^upstream:[45]\d{2}$/.test(code??""))return w.failureUpstream.replace("{status}",code.slice(9));
  if(/^format:[a-z0-9_.]+(?:,[a-z0-9_.]+){0,4}$/.test(code??""))return w.failureFormat.replace("{fields}",code.slice(7).split(",").join(", "));
  return w.failureGeneric;
}
export function researchHtml(data,w,preview=null,values={}) {
  if(!data?.available)return `<section class="msec research-panel"><h2>${esc(w.heading)}</h2><p>${esc(w.unavailable)}</p></section>`;
  const r=data.run, result=data.result, state=r?.state??"";
  const form=`<form data-research-preview><label>${esc(w.focus)}<input name="focus" maxlength="200" value="${esc(values.focus)}"></label><label>${esc(w.competitors)}<input name="competitors" maxlength="500" placeholder="${esc(w.competitorsPlaceholder)}" value="${esc(values.competitors)}"></label>${r&&data.synthetic?`<label><input type="checkbox" name="fresh"${values.fresh?" checked":""}>${esc(w.fresh)}</label>`:""}<button type="submit"${preview?"":' class="primary"'}>${esc(state==="failed"?w.retry:w.preview)}</button></form>`;
  const question=preview?`<details class="research-edit"><summary>${esc(w.editQuestion)}</summary>${form}</details>`:form;
  const actions=data.can_write?(
    state==="awaiting_approval"?`<div class="research-actions">${preview?"":`<button type="button" class="primary" data-research-review>${esc(w.review)}</button>`}<button type="button" data-research-action="decline">${esc(w.decline)}</button></div>`:
    ["queued","running"].includes(state)?`<div class="research-actions"><button type="button" data-research-action="cancel">${esc(w.cancel)}</button></div>`:
    result?`<details class="research-again"><summary>${esc(w.again)}</summary>${question}</details>`:question):"";
  const brief=preview&&data.can_write?`<div class="research-brief"><h3>${esc(w.outbound)}</h3>${briefSummary(preview.brief,w)}<p>${esc(w.nothingElse)}</p><details><summary>${esc(w.exactText)}</summary><pre>${esc(preview.brief)}</pre></details>
    <div class="research-actions"><button type="button" class="primary" data-research-start>${esc(state==="awaiting_approval"?w.approve:w.start)} · ${esc(w.upTo)} ${esc(money(preview.cap_cents))}</button></div></div>`:"";
  const resultHtml=result?`<article><p class="research-answer">${esc(result.governing_thought)}</p><p>${esc(result.situation)}</p><p>${esc(result.complication)}</p>
    <ol class="research-findings">${(result.findings??[]).map(f=>`<li><strong class="research-factor">${esc(w.factors?.[f.factor]??f.factor)}</strong> <b>${esc(f.title)}</b>
    <p>${esc(f.evidence)}</p><p><b>${esc(w.soWhat)}:</b> ${esc(f.so_what)}</p>
    <p>${(f.source_ids??[]).map(i=>Number.isSafeInteger(i)?`<a href="#research-source-${i}">[${i}]</a>`:"").join(" ")} · ${esc(w.confidence?.[f.confidence]??f.confidence)}</p>
    ${data.can_write?`<button type="button" aria-pressed="${f.state==="pinned"}" data-finding-action="pin" data-finding="${esc(f.id)}">${esc(f.state==="pinned"?w.pinned:w.pin)}</button> <button type="button" data-finding-action="propose" data-finding="${esc(f.id)}"${f.proposal_id?" disabled":""}>${esc(f.proposal_id?w.proposed:w.propose)}</button>`:""}</li>`).join("")}</ol>
    <h3>${esc(w.next)}</h3><p>${esc(result.next_step?.text)}</p><p>${esc(result.next_step?.why)}</p>
    <h3>${esc(w.gaps)}</h3><ul>${(result.gaps??[]).map(i=>`<li>${esc(i)}</li>`).join("")}</ul>
    <h3>${esc(w.sources)}</h3><p>${esc(w.sourceNote)}</p><ul>${(result.sources??[]).map(s=>{
      const u=link(s.url),id=Number.isSafeInteger(s.id)?s.id:0;
      return `<li id="research-source-${id}">[${id}] ${u?`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${esc(s.title)}</a>`:esc(s.title)} <small>${esc(s.host)}</small></li>`;
    }).join("")}</ul></article>`:"";
  const finished=r&&!["awaiting_approval","queued","running"].includes(state);
  const cost=finished?`${w.cost} ${money(r.cost_cents)} ${w.costOf} ${(Number(r.cap_cents??data.cap_cents??0)/100).toFixed(2)}`:`${w.cap}: ${money(r?.cap_cents??data.cap_cents)}`;
  const when=dateText(r?.finished_at??r?.created_at);
  const stateClass=state==="awaiting_approval"?" warn":["failed","capped","declined"].includes(state)?" error":"";
  return `<section class="msec research-panel"><header><h2>${esc(w.heading)}</h2>${data.synthetic?`<small>${esc(w.demo)}</small>`:""}</header>
    <p>${esc(cost)} ${r?`· <span class="chip${stateClass}">${esc(w.states?.[state]??state)}</span>${when?` · <time datetime="${esc(r.finished_at??r.created_at)}">${esc(when)}</time>`:""}`:""}</p>
    ${state==="failed"?`<p class="error">${esc(failureText(r.error,w))}</p>`:""}
    ${r?.cleanup_pending&&!["queued","running"].includes(state)?`<p>${esc(w.cleanup)}</p>`:""}
    ${["queued","running"].includes(state)?`<p role="status">${esc(w.runningHint)}</p>`:""}
    ${state==="failed"?`<p>${esc(w.failedCharge.replace("{amount}",(Number(r.cost_cents||0)/100).toFixed(2)))}</p>`:""}
    ${resultHtml}${actions}${brief}<p data-research-error role="status"></p></section>`;
}
