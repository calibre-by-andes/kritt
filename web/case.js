// /case/:workspace/:dealId is the one page for a deal: a header (breadcrumb, title, stage, status chips, Start meeting, More) and six tabs
// in four groups, kept in the URL hash: Prepare (#prep, #people), Meet (#meetings), Deliver (#workstreams, #history), Close (#business). Seller-only, never a client page.
// The business case is read-only except Rebuild, which is for the owner and spends model budget. /cases and /deals/:ws/:id redirect here.
import { esc, api, requireSeller, pickWorkspace, topbar, dayText, amountText, closeClass, WS_LABEL } from "/deals-util.js";
import { startHtml, wireStart } from "/case-start.js";
import { wirePicker } from "/offerings-picker.js";
import { syncText } from "/deals-sync.js";
import { TABS, TAB_GROUPS, tabFromHash, researchNeedsAttention } from "/case-tabs.js";
import { businessHtml } from "/case-business.js";
import { meetingsHtml, wireMeetings } from "/case-meetings.js";
import { peopleTabHtml, wireAddPeople } from "/case-people.js";
import { mountPrepTab, prepStakeholders } from "/case-prep.js";
import { stageDialogHtml, stageHtml, wireStage } from "/case-deal.js";
import { mountPostits, postitHistoryHtml } from "/postit.js";
import { mountTree, treeWords, wireRerun } from "/case-tree.js";
import { noteBoxHtml, noteWords, resultText, wireNoteBox, wirePeople } from "/case-notes.js";
import { mountContracts } from "/case-contracts.js";
import { mountShare } from "/case-share.js";
import { mountSteps } from "/case-steps.js";
import { mountSpace } from "/case-space.js";
import { accountWords } from "/account-words.js";
import { loadWorkstreams, mountWorkstreams } from "/case-workstreams.js";
import { loadHistory, mountHistory } from "/case-history.js";
import { mountSignals } from "/case-signals.js";
import { openCountText } from "/case-workstreams-model.js";
import { nextDueOf, nextMeeting, toplineHtml } from "/case-topline-model.js";

const app = document.querySelector("#app");
/** The page now: set by renderCase, read by the tab switcher. `shown` holds the tabs already drawn. */
const view = { ws: "", id: "", list: [], me: null, d: null, crm: null, prefer: "", shown: new Set(), listening: false, postit: null, work: null, research: null, seenResearch: new Set() };

async function main() {
  const me = await requireSeller();
  if (!me) return;
  view.me = me;
  const list = me.adapters.crm;
  const parts = location.pathname.replace(/\/+$/, "").split("/").filter(Boolean); // ["case", ws, id]
  if (parts[0] === "case" && parts[1] && parts[2]) return renderCase(list.includes(parts[1]) ? parts[1] : list[0], parts[2], list);
  location.replace(`/deals?ws=${pickWorkspace(list)}`);
}

const shell = (ws, list, inner) => `${topbar("deals", ws, list)}${inner}`;
const loading = (text) => `<p class="hint pad">${text}</p>`;
const dateText = (iso) => (iso ? dayText(iso.slice(0, 10)) : "");

function headerHtml(d, crm, ws, id) {
  const name = d.deal?.name || d.deal_case?.title || "Deal";
  const co = d.deal?.company;
  const dl = crm?.deal;
  const bc = d.business_case;
  const chips = [
    dl?.amount ? `<span class="chip neutral num">${esc(amountText(dl.amount))}</span>` : "",
    dl?.close_date ? `<span class="chip ${closeClass(dl.close_date, crm.today) ? "warn" : "neutral"}">Close ${esc(dayText(dl.close_date))}</span>` : "",
    crm?.point_of_contact ? `<span class="chip neutral">Contact ${esc(crm.point_of_contact.name)}</span>` : "",
    `<a class="chip warn" id="research-approval-chip" href="#signals" hidden>${esc(accountWords().research.needsApproval)}</a>`,
  ].join("");
  const sub = [crm ? syncText(crm.meetings) : "", bc ? `Business case v${bc.version}, built ${dateText(bc.created_at)} by ${bc.created_by}` : "No business case yet"].filter(Boolean).join(" · ");
  const more = `<details data-menu class="more"><summary class="btn-q">More</summary><div class="menu" role="menu">
      <button type="button" role="menuitem" data-add-meeting data-add-ws="${esc(ws)}" data-deal="${esc(id)}">Add a meeting</button><a role="menuitem" href="#prep">Prepare meeting</a>
      ${d.deal ? `<a role="menuitem" href="${esc(d.deal.url)}" target="_blank" rel="noopener">Open in Twenty</a>` : ""}
      ${d.can_rebuild ? `<hr /><button type="button" role="menuitem" id="rebuild">${bc ? "Rebuild business case" : "Build business case"}</button>` : ""}${d.can_rerun ? `<button type="button" role="menuitem" data-rerun title="${esc(treeWords().rerunNote)}">${esc(treeWords().rerun)}</button>` : ""}</div></details>`;
  return `<header class="ph"><p class="crumb"><a href="/deals?ws=${esc(ws)}">Deals</a> &rsaquo; ${co ? `<a href="${esc(co.url)}" target="_blank" rel="noopener">${esc(co.name || "Company")}</a> &rsaquo; ` : ""}<span>${esc(name)}</span> <span class="tag">${esc(WS_LABEL[ws] || ws)}</span></p>
    <div class="ph-row"><h1>${esc(name)}</h1><div class="chips">${stageHtml(crm, d.deal?.stage)}${chips}<a class="chip neutral" id="ws-chip" href="#workstreams" hidden></a></div><div class="ph-actions">${startHtml()}${more}</div></div>
    <p class="ph-sub hint">${esc(sub)}</p>
    <p class="topline" id="case-topline" aria-label="Next">${toplineHtml({ next: nextMeeting(d, crm), due: null }, accountWords(), new Date().toISOString().slice(0, 10))}</p>
    <div class="pi-slot big" id="case-postit" aria-label="Next step"></div>
    <section class="ds" id="case-share" aria-labelledby="ds-h" hidden></section>
    <div class="ds" id="case-space" hidden></div>
    <section class="ds" id="case-steps" hidden></section>
    <p class="hint" id="rbnote" role="status"></p><p class="error" id="rberr" role="alert"></p><p class="error" id="stageerr" role="alert"></p></header>
    ${stageDialogHtml}`;
}

/** The words of the tabs that have an i18n entry; the older tabs keep their plain labels. */
const tabLabel = (k, label) => (k === "workstreams" ? accountWords().tabWorkstreams : k === "history" ? accountWords().tabHistory : label);

function tabsHtml(d) {
  const count = { meetings: d.meetings.length };
  const label = Object.fromEntries(TABS);
  const groupWords = accountWords().tabGroups || {};
  const tab = (k) => `<a role="tab" id="tab-${k}" href="#${k}" aria-controls="panel-${k}" aria-selected="false" tabindex="-1">${esc(tabLabel(k, label[k]))}${count[k] ? ` <span class="hint num">${count[k]}</span>` : ""}${k === "workstreams" ? ' <span class="hint num" data-ws-count></span>' : ""}${k === "signals" ? ' <span class="chip warn" data-research-notice hidden></span>' : ""}</a>`;
  // Groups follow the work on an account: Prepare, Meet, Deliver, Close. The group name is a label above its tabs, not a tab itself.
  const groups = TAB_GROUPS.map(([g, fallback, keys]) => `<div class="tgroup" role="presentation" data-group="${g}"><span class="tg-label" aria-hidden="true">${esc(groupWords[g] || fallback)}</span><div class="tg-tabs" role="presentation">${keys.map(tab).join("")}</div></div>`).join("");
  return `<div class="tabs"><nav role="tablist" aria-label="Case sections">${groups}</nav></div>
    <div class="panels">${TABS.map(([k]) => `<section class="tabpanel" role="tabpanel" id="panel-${k}" aria-labelledby="tab-${k}" hidden></section>`).join("")}</div>`;
}

const emptyBusiness = (d, ws, id) => `<section class="empty-state"><h2>${d.building ? "Building the business case…" : "No business case yet"}</h2><p>${d.can_rebuild ? "Kritt builds it from the meetings, notes and prep on this deal." : "It is built from the meetings on this deal. Add one, or ask the owner to build it."}</p><div class="actions">${d.can_rebuild ? '<button type="button" class="btn-p" id="rebuild2">Build business case</button>' : ""}<button type="button" class="btn${d.can_rebuild ? "" : "-p"}" data-add-meeting data-add-ws="${esc(ws)}" data-deal="${esc(id)}">Add a meeting</button></div></section>`;

/** Draw a tab the first time it opens. People redraws each time, so edits in Prep show up. */
async function drawTab(tab) {
  const root = app.querySelector(`#panel-${tab}`);
  const { d, crm, ws, id } = view;
  if (tab === "signals") {
    root.innerHTML = loading(".");
    try { await mountSignals(root,{ws,id,company:d.deal?.company?.name || d.deal_case?.title || d.deal?.name,onResearchChange:data=>updateResearchStatus(data,ws,id)}); }
    catch { root.textContent=accountWords().signals.error; }
    return;
  }
  if (tab === "people") {
    root.innerHTML = loading("Loading people…");
    root.innerHTML = peopleTabHtml(d.level_titles, { bc: d.business_case?.case, prep: await prepStakeholders(d), crm, ws, id, attendees: d.attendees, canEdit: d.can_credit_client, canCredit: d.can_credit_client, company: d.deal?.company });
    if (d.can_credit_client && d.deal?.company?.id) wireAddPeople(root, { ws, companyId: d.deal.company.id, done: () => refreshCrmPeople(ws, id) });
    if (d.can_credit_client) wirePeople(root, { act: (method, tail, body) => api(`/api/deal-cases/${ws}/${id}/attendees${tail}`, { method, ...(body ? { body } : {}) }), done: () => refreshPeople(ws, id) });
    const contractsHost = document.createElement("div");
    root.append(contractsHost);
    if (view.me?.adapters?.contracts) void mountContracts(contractsHost, { ws, id });
    return;
  }
  if (tab === "workstreams") {
    // Redrawn from the server each time it opens: a proposal may have arrived since.
    root.innerHTML = loading("…");
    await refreshWork();
    return;
  }
  if (tab === "history") {
    // Read-only and always fresh: a meeting may have ended, or a proposal been confirmed, since it was last open.
    root.innerHTML = loading("…");
    try {
      mountHistory(root, { data: await loadHistory(ws, id) });
    } catch (error) {
      root.innerHTML = `<p class="error" role="alert">${esc(error.message)}</p>`;
    }
    return;
  }
  if (view.shown.has(tab)) return;
  view.shown.add(tab);
  if (tab === "business") {
    const classic = businessHtml(d, crm, emptyBusiness(d, ws, id));
    const hasTree = Boolean(d.tree && d.tree.nodes && d.tree.nodes.length);
    root.innerHTML = hasTree ? treeShell(classic) : classic;
    if (hasTree) wireTreeTab(root, d, ws, id);
    const histHost = document.createElement("div");
    histHost.id = "postit-history";
    (root.querySelector("#lv-next") || root).append(histHost);
    renderPostitHistory();
    wirePicker(root, ws, id);
    if (d.can_note) wireCaseNote(root, ws, id);
    app.querySelector("#rebuild2")?.addEventListener("click", () => app.querySelector("#rebuild")?.click());
  } else if (tab === "meetings") {
    root.innerHTML = meetingsHtml(d, crm, ws, id);
    wireMeetings(root, { ws, id, api, onDone: (r, board) => afterNote(ws, id, r, board) });
    wireRerun(root, { ws, id, api, note: () => app.querySelector("#rbnote"), error: () => app.querySelector("#rberr"), onDone: () => renderCase(ws, id, view.list) });
  } else if (tab === "prep") {
    root.innerHTML = loading("Loading prep…");
    const refresh = (preferId) => { if (preferId) view.prefer = preferId; renderCase(ws, id, view.list); };
    await mountPrepTab(root, { ws, id, list: view.list, me: view.me, d, run: new URLSearchParams(location.search).get("r") || "", refresh, prefer: (c) => { view.prefer = c; } });
  }
}

/**
 * After a note the page redraws from the server and the reader is put back where they were. The answer is written beside the box that was used (its own
 * line, `.nb-out`), not in the header: the redraw would wipe it, so it is set after.
 */
async function afterNote(ws, id, result, board = "") {
  const y = window.scrollY;
  await renderCase(ws, id, view.list);
  window.scrollTo(0, y);
  if (!result) return;
  const out = app.querySelector(`.tabpanel:not([hidden]) form[data-nb][data-board="${board}"] .nb-out`);
  if (out) out.textContent = resultText(noteWords(), result);
}

/** Reads the account's workstreams, updates the open count in the header and on the tab, and redraws the tab when it is the one showing. */
async function refreshWork() {
  const { ws, id } = view;
  let data = null;
  try {
    data = await loadWorkstreams(ws, id);
  } catch {
    /* the count and the tab stay as they were */
  }
  if (view.ws !== ws || view.id !== id) return;
  view.work = data;
  const open = data ? data.open_count : 0;
  const w = accountWords();
  const chip = app.querySelector("#ws-chip");
  if (chip) { chip.textContent = openCountText(open, w) ? `${w.tabWorkstreams}: ${openCountText(open, w)}` : ""; chip.hidden = !open; }
  const badge = app.querySelector("[data-ws-count]");
  if (badge) badge.textContent = data && data.proposals?.length ? `${open || ""}+${data.proposals.length}` : open ? String(open) : "";
  const top = app.querySelector("#case-topline");
  if (top) top.innerHTML = toplineHtml({ next: nextMeeting(view.d, view.crm), due: nextDueOf(data) }, w, new Date().toISOString().slice(0, 10));
  const root = app.querySelector("#panel-workstreams");
  if (root && !root.hidden && data) mountWorkstreams(root, { ws, id, data, onChange: refreshWork });
  else if (root && !root.hidden) root.innerHTML = `<p class="error" role="alert">${esc(w.err)}</p>`;
}

/** A change to the people of the case: fetch them again and redraw the People tab only, so nothing else on the page moves. */
async function refreshPeople(ws, id) {
  const fresh = await api(`/api/deal-cases/${ws}/${id}/notes`);
  Object.assign(view.d, { attendees: fresh.attendees, notes: fresh.notes });
  view.shown.delete("meetings");
  await drawTab("people");
}

/** People were added in Twenty: read the deal page again and redraw the People tab. */
async function refreshCrmPeople(ws, id) {
  view.crm = await api(`/api/crm/${ws}/deals/${id}`).catch(() => view.crm);
  await drawTab("people");
}

/** One note box near the tree. A note typed here belongs to the case as a whole. */
function wireCaseNote(root, ws, id) {
  const host = document.createElement("section");
  host.className = "nb-wrap";
  host.dataset.nbHost = "1";
  host.innerHTML = noteBoxHtml(noteWords());
  (root.querySelector(".ct-wrap") || root).append(host);
  const base = `/api/deal-cases/${ws}/${id}`;
  wireNoteBox(host, { send: (body) => api(`${base}/notes`, { method: "POST", body }), attach: (ids, board_id) => api(`${base}/attendees/move`, { method: "POST", body: { ids, board_id } }), onResult: (r, form) => afterNote(ws, id, r, form?.dataset.board || "") });
}

/** The Business case tab as a tree, with the old board of notes one tap away. */
function treeShell(classic) {
  const t = treeWords();
  return `<section class="ct-wrap"><div class="ct-views" role="group" aria-label="${esc(t.views)}"><button type="button" class="btn-p" data-view="tree" aria-pressed="true">${esc(t.tree)}</button><button type="button" class="btn" data-view="notes" aria-pressed="false">${esc(t.allNotes)}</button></div>
    <div id="ct-tree"><div id="ct-host"></div><div id="ct-add"></div></div></section><div id="ct-notes" hidden>${classic}</div>`;
}

function wireTreeTab(root, d, ws, id) {
  const ctl = mountTree(root.querySelector("#ct-host"), { tree: d.tree, version: d.business_case?.version, editable: true, urls: { ...(d.urls || {}) }, act: (body) => api(`/api/deal-cases/${ws}/${id}/tree`, { method: "POST", body }) });
  const add = root.querySelector("#ct-add");
  add.innerHTML = ctl.addFormHtml();
  ctl.wireAdd(add);
  const show = (which) => {
    root.querySelector("#ct-tree").hidden = which !== "tree";
    root.querySelector("#ct-notes").hidden = which !== "notes";
    root.querySelectorAll("[data-view]").forEach((b) => { const on = b.dataset.view === which; b.setAttribute("aria-pressed", String(on)); b.className = on ? "btn-p" : "btn"; });
  };
  root.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => show(b.dataset.view)));
  // A level link (#lv-power) from the tackle list opens the notes.
  if (/^#lv-/.test(location.hash)) show("notes");
}

/** The done post-its of this deal, under the next steps on the Business case tab. */
function renderPostitHistory() {
  const box = app.querySelector("#postit-history");
  if (box && view.postit) box.innerHTML = postitHistoryHtml(view.postit.history);
}

/** The deal's post-its in the header, and its history for the Business case tab. Kritt keeps it, Twenty does not. */
async function loadPostit(ws, id) {
  const slot = app.querySelector("#case-postit");
  if (!slot) return;
  const url = `/api/crm/${encodeURIComponent(ws)}/deals/${encodeURIComponent(id)}/postits`;
  try {
    view.postit = await api(url);
  } catch {
    slot.remove();
    return;
  }
  if (view.ws !== ws || view.id !== id) return;
  mountPostits(slot, {
    ws, id, big: true, posts: view.postit.live, ui: {},
    onChange: () => api(url).then((r) => { view.postit = r; renderPostitHistory(); }).catch(() => {}),
    onError: (m) => { const e = app.querySelector("#rberr"); if (e) e.textContent = m; },
  });
  renderPostitHistory();
}

function updateResearchStatus(data,ws,id) {
  if(view.ws!==ws||view.id!==id)return;
  view.research=data;
  const run=data?.available?data.run:null;
  if(run?.state==="done"&&tabFromHash(location.hash)==="signals")view.seenResearch.add(run.id);
  const chip=app.querySelector("#research-approval-chip");
  if(chip)chip.hidden=run?.state!=="awaiting_approval";
  const notice=app.querySelector("[data-research-notice]");
  if(notice){
    notice.hidden=!researchNeedsAttention(run,view.seenResearch.has(run?.id)?run.id:"");
    notice.textContent="1";
    notice.setAttribute("aria-label",accountWords().research.states?.[run?.state]??"");
  }
}

function activate() {
  const tab = tabFromHash(location.hash);
  for (const [k] of TABS) {
    const on = k === tab;
    const t = app.querySelector(`#tab-${k}`);
    t?.setAttribute("aria-selected", String(on));
    t?.setAttribute("tabindex", on ? "0" : "-1");
    // On a phone the tab row scrolls sideways: keep the open tab in view (Business case sits at the far right).
    if (on) t?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
    const p = app.querySelector(`#panel-${k}`);
    if (p) p.hidden = !on;
  }
  updateResearchStatus(view.research,view.ws,view.id);
  // An answer shown beside a note box belongs to that note: moving to another tab, or doing anything else on the page, clears it.
  app.querySelectorAll(".nb-out").forEach((o) => (o.textContent = ""));
  return drawTab(tab).then(() => {
    const anchor = location.hash.slice(1);
    if (anchor && !TABS.some(([k]) => k === anchor)) document.getElementById(anchor)?.scrollIntoView();
  });
}

async function renderCase(ws, id, list) {
  Object.assign(view, { ws, id, list, d: null, crm: null, shown: new Set(), research: null });
  app.innerHTML = shell(ws, list, loading("Loading the case…"));
  let d;
  let crm = null;
  try {
    [d, crm] = await Promise.all([api(`/api/deal-cases/${ws}/${id}`), api(`/api/crm/${ws}/deals/${id}`).catch(() => null)]);
  } catch (error) {
    app.innerHTML = shell(ws, list, `<section class="pad"><p class="error" role="alert">${esc(error.message)}</p><p><a href="/deals?ws=${esc(ws)}">&larr; Back to deals</a></p></section>`);
    return;
  }
  if (view.prefer) d.prep_cases.sort((a, b) => (a.id === view.prefer ? -1 : b.id === view.prefer ? 1 : 0));
  Object.assign(view, { d, crm });
  document.title = `Kritt · ${d.deal?.name || d.deal_case?.title || "Case"}`;
  window.kritt?.setContext({ page: "deal", workspace: ws, deal_id: id });
  app.innerHTML = shell(ws, list, `${headerHtml(d, crm, ws, id)}${tabsHtml(d)}`);
  void api(`/api/crm/${encodeURIComponent(ws)}/deals/${encodeURIComponent(id)}/research`).then(data=>updateResearchStatus(data,ws,id)).catch(()=>{});
  wireStart(app, ws, id);
  view.postit = null;
  view.work = null;
  loadPostit(ws, id);
  void refreshWork();
  mountShare(app.querySelector("#case-share"), { ws, id });
  mountSteps(app.querySelector("#case-steps"), crm?.events);
  if (crm && crm.space_id !== undefined) void mountSpace(app.querySelector("#case-space"), { ws, id, current: crm.space_id, onMoved: () => renderCase(ws, id, list) });
  if (crm) wireStage(app, { ws, id, crm, onChanged: () => renderCase(ws, id, list) });
  wireRebuild(d, ws, id, list);
  wireRerun(app.querySelector(".more") || app, { ws, id, api, note: () => app.querySelector("#rbnote"), error: () => app.querySelector("#rberr"), onDone: () => renderCase(ws, id, list) });
  app.querySelector(".more .menu")?.addEventListener("click", () => { app.querySelector(".more").open = false; });
  if (!view.listening) {
    view.listening = true;
    addEventListener("hashchange", () => view.d && activate());
    app.addEventListener("click", (e) => { if (!e.target.closest?.(".nb")) app.querySelectorAll(".nb-out").forEach((o) => (o.textContent = "")); });
  }
  await activate();
}

function wireRebuild(d, ws, id, list) {
  const bc = d.business_case?.case;
  const btn = app.querySelector("#rebuild");
  const label = bc ? "Rebuild business case" : "Build business case";
  const rebuilding = () => {
    if (btn) { btn.disabled = true; btn.textContent = "Rebuilding…"; }
    app.querySelector("#rbnote").textContent = "Rebuilding the business case from the meetings. This can take a few minutes. The page refreshes when it is done.";
  };
  /** Polls the job (or, after a reload, the case itself) until the build ends, then redraws. */
  const watch = async (jobId) => {
    rebuilding();
    for (;;) {
      await new Promise((r) => setTimeout(r, 4000));
      try {
        if (jobId) {
          const { job } = await api(`/api/case-jobs/${jobId}`);
          if (job.status === "error") throw new Error(job.error || "The build failed.");
          if (job.status === "done") return renderCase(ws, id, list);
        } else {
          const again = await api(`/api/deal-cases/${ws}/${id}`);
          if (!again.building) return renderCase(ws, id, list);
        }
      } catch (error) {
        app.querySelector("#rbnote").textContent = "";
        app.querySelector("#rberr").textContent = error.message;
        if (btn) { btn.disabled = false; btn.textContent = label; }
        return;
      }
    }
  };
  if (d.building) watch(d.building.job_id);
  else if (d.build_error) app.querySelector("#rberr").textContent = `The last business case build failed: ${d.build_error.error || "unknown error"}${d.can_rebuild ? " Press Rebuild to try again." : " Ask the owner to rebuild it."}`;
  if (btn) {
    btn.onclick = async () => {
      // The budget warning lives here, on the action, not in the header.
      if (!confirm(treeWords().rebuildConfirm)) return;
      app.querySelector("#rberr").textContent = "";
      try {
        const out = await api(`/api/deal-cases/${ws}/${id}/rebuild`, { method: "POST", body: {} });
        watch(out.job.id);
      } catch (error) {
        app.querySelector("#rberr").textContent = error.message;
      }
    };
  }
}

main();
