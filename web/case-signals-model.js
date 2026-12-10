const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
export const refreshFeedback=(w,code)=>({busy:w.refreshBusy,recent:w.refreshRecent,unavailable:w.refreshNone})[code]??w.error;
export const keys=["news","hires","jobs","data"];
const safe=v=>{try {const u=new URL(v);return ["http:","https:"].includes(u.protocol)&&!u.username&&!u.password?u.href:"";}catch{return "";}};
export function model(data,filter="all") {
  const rows=Array.isArray(data?.signals)?data.signals:[];
  const feed=keys.includes(filter)?filter:"all";
  return {feed,rows:rows.filter(r=>feed==="all"||r.feed===feed),demo:data?.demo===true,
    feeds:keys.map(key=>({key,count:rows.filter(x=>x.feed===key).length,state:data?.feeds?.find(f=>f.feed===key)?.state??"off"}))};
}
export function signalsHtml(d,w,filter="all",name="") {
  const m=model(d,filter);
  const nodes=m.feeds.map(f=>`<button class="signal-node ${esc(f.state)}" type="button" data-signal-filter="${f.key}" aria-pressed="${m.feed===f.key}"><span>${esc(w.feedLabels[f.key])}</span><b>${f.count}</b><small>${esc(w.feedStates[f.state]??w.feedStates.off)}</small></button>`).join("");
  const rows=m.rows.map(s=>{
    const link=safe(s.url), date=String(s.published_at??s.fetched_at??"").slice(0,10);
    return `<li class="signal-row"><time datetime="${esc(date)}">${esc(date)}</time><span class="signal-kind">${esc(w.signalKinds?.[s.kind] ?? w.feedLabels[s.feed])}</span>
        <span class="signal-item"><strong>${esc(s.title)}</strong>${link?` <a href="${esc(link)}" target="_blank" rel="noopener noreferrer nofollow">${esc(s.source_host)}</a>`:""}</span>
        ${d.can_write?`<span class="signal-actions">${s.state==="pinned"?`<small>${esc(w.pinned)}</small>`:`<button type="button" data-signal-pin="${esc(s.id)}">${esc(w.pin)}</button>`}
          <button type="button" data-signal-dismiss="${esc(s.id)}">${esc(w.dismiss)}</button></span>`:""}</li>`;
  }).join("");
  const target=d.target??{};
  return `<section class="signal-panel">
    <header><small>${esc(w.eyebrow)}</small><h2>${esc(w.heading)}</h2>${m.demo?`<span class="signal-demo">${esc(w.demo)}</span>`:""}</header>
    <div class="signal-orbit"><svg viewBox="0 0 300 140" preserveAspectRatio="none" aria-hidden="true"><ellipse class="outer" cx="150" cy="70" rx="126" ry="54"/><ellipse class="inner" cx="150" cy="70" rx="103" ry="43"/>
      <circle cx="24" cy="70" r="3"/><circle cx="150" cy="16" r="3"/><circle cx="150" cy="124" r="3"/><circle cx="276" cy="70" r="3"/></svg>
      <div class="signal-company">${esc(name||target.company_name||w.heading)}</div>${nodes}</div>
    <div class="signal-list-bar"><button type="button" data-signal-filter="all" aria-pressed="${m.feed==="all"}">${esc(w.all)}</button>
      ${d.can_refresh?`<button type="button" data-signal-refresh>${esc(w.refresh)}</button>`:""}</div>
    <ul class="signal-list">${rows||`<li class="signal-empty">${esc(w.empty)}</li>`}</ul>
    ${d.can_configure?`<details class="signal-target"><summary>${esc(w.configure)}</summary><form data-signal-target><label>${esc(w.query)}<input name="news_query" maxlength="120" value="${esc(target.news_query)}"></label>
    <label>${esc(w.org)}<input name="org_number" maxlength="9" inputmode="numeric" value="${esc(target.org_number)}"></label>
    <label>${esc(w.careers)}<input name="careers_url" type="url" maxlength="500" value="${esc(target.careers_url)}"></label><button type="submit">${esc(w.save)}</button></form></details>`:""}
    <p data-signal-error role="status"></p>
  </section>`;
}
