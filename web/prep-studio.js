// /prep (cases list), /prep/new?ws=&deal= (start a case on a deal) and /prep/:caseId (the case editor).
// The editor keeps one working copy of the case model; typing changes the copy only, Save appends a new version.
// mountPrepStudio(container, opts) draws the editor into a container (the Prep tab of a Case) with no top bar and no page chrome;
// the standalone pages above run only where #app carries data-standalone.
import { mountDealPicker } from "/deal-picker.js";
import { NEW_DEAL_STAGES } from "/deal-picker-model.js";
import { esc, api, topbar, pickWorkspace, WS_LABEL, stageLabel } from "/deals-util.js";
import { setNavUser } from "/nav.js";
import { LANGS } from "/i18n.js";
import { clone, emptyModel, fmtBytes, fmtChars, gapCount, getPath, linesToList, newStakeholder, resolveWeakest, sameModel, setPath, whenText, whoText } from "/prep-studio-model.js";
import { renderAssets, renderChecklist, renderHardLines, renderMeeting, renderQualification, renderStakeholders } from "/prep-studio-sections.js";

let app = document.querySelector("#app");
const live = document.querySelector("#live");
const st = { embedded: false, dealId: "", me: null, ws: "", list: [], id: "", data: null, model: null, orig: null, open: new Set(), busy: "", msg: null, dirty: false };

const say = (kind, text) => {
  st.msg = text ? { kind, text } : null;
  const el = app.querySelector("#msg");
  if (el) el.innerHTML = text ? `<p class="banner ${kind}" role="${kind === "err" ? "alert" : "status"}">${esc(text)}</p>` : "";
  if (live) live.textContent = text || "";
};
const langOptions = (cur) => [["auto", "Auto (language of the files)"], ...LANGS.map((l) => [l.code, l.native])].map(([c, n]) => `<option value="${esc(c)}" ${c === cur ? "selected" : ""}>${esc(n)}</option>`).join("");

async function main() {
  let me = null;
  try { me = await api("/api/auth/me"); } catch { /* redirect below */ }
  if (!me?.user || me.user.status !== "active" || me.user.consent_required) return location.replace("/");
  st.me = me;
  setNavUser(me.user, me.pending_count);
  st.list = me.adapters?.crm || [];
  st.ws = st.list.length ? pickWorkspace(st.list) : "";
  const parts = location.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts[1] === "new") return renderNew();
  if (parts[1]) return renderEditor(parts[1]);
  return renderList();
}

const bar = () => {
  if (st.embedded) return "";
  const id = location.pathname.replace(/\/+$/, "").split("/")[2];
  const editing = id && id !== "new";
  window.kritt?.setContext({ page: "prep", workspace: st.ws, case_id: editing ? id : undefined, deal_id: editing ? st.data?.case?.opportunity_id || undefined : undefined });
  return topbar("prep", st.ws, st.list);
};

// ---------- list and new ----------

function caseCard(c) {
  return `<a class="case" href="/prep/${esc(c.id)}"><h3>${esc(c.title)}</h3><p class="hint">${esc(c.company_name || "")}${c.workspace ? ` · ${esc(WS_LABEL[c.workspace] || c.workspace)}` : ""}</p>
    <p class="meta hint"><span class="num">${c.files}</span> file${c.files === 1 ? "" : "s"} · <span class="num">${c.stakeholders}</span> stakeholder${c.stakeholders === 1 ? "" : "s"} · ${c.version ? `v${c.version}` : "no model yet"}${c.gaps ? ` · ${c.gaps} gaps` : ""}</p>
    <p class="hint">Updated ${esc(whenText(c.updated_at))}</p></a>`;
}

function companyForm() {
  const crm = st.list.length > 0;
  return `<form id="cform" class="inline"><label class="grow">Company <input id="cname" maxlength="120" required placeholder="Company name" /></label>
    <label>Language <select id="clang">${langOptions("auto")}</select></label>
    ${crm ? `<label class="check"><input type="checkbox" id="mkdeal" /> Create a deal for this in ${esc(WS_LABEL[st.ws] || st.ws)}</label>
    <span id="mkdealf" class="mkdeal" hidden><label>Deal name <input id="dname" maxlength="200" placeholder="Same as the company" /></label>
      <label>Stage <select id="dstage">${NEW_DEAL_STAGES.map((x) => `<option value="${x}" ${x === "SCREENING" ? "selected" : ""}>${esc(stageLabel(x))}</option>`).join("")}</select></label></span>` : ""}
    <button class="btn-p">Start a case without a deal</button><span class="error" id="cerr" role="alert"></span></form>`;
}

function wireCompanyForm() {
  const f = app.querySelector("#cform");
  if (!f) return;
  const mk = f.querySelector("#mkdeal");
  if (mk) mk.onchange = () => { f.querySelector("#mkdealf").hidden = !mk.checked; f.querySelector("button.btn-p").textContent = mk.checked ? "Start a case and create the deal" : "Start a case without a deal"; };
  f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const body = { company_name: f.querySelector("#cname").value, language: f.querySelector("#clang").value, workspace: st.ws || undefined };
      if (f.querySelector("#mkdeal")?.checked) body.new_deal = { name: f.querySelector("#dname").value.trim() || body.company_name.trim(), stage: f.querySelector("#dstage").value };
      const out = await api("/api/cases", { method: "POST", body });
      location.assign(`/prep/${out.case.id}`);
    } catch (error) { f.querySelector("#cerr").textContent = error.message; }
  };
}

async function renderList() {
  app.innerHTML = `${bar()}<main class="ps"><h1>Meeting prep</h1><p class="hint">One case per important meeting: your files in, a case model out that you can edit. Start from a deal page with Prepare meeting, or without a deal below.</p><div id="out"><p class="hint">Loading cases…</p></div>${companyForm()}</main>`;
  wireCompanyForm();
  try {
    const { cases } = await api("/api/cases");
    // One workspace per screen: a case never shows under another workspace.
    const mine = st.ws ? cases.filter((c) => c.workspace === st.ws) : cases;
    const loose = st.ws ? cases.filter((c) => !c.workspace) : [];
    const label = esc(WS_LABEL[st.ws] || st.ws || "");
    app.querySelector("#out").innerHTML =
      (mine.length ? `<div class="cases">${mine.map(caseCard).join("")}</div>` : `<p class="hint">No ${label} cases yet.</p>`) +
      (loose.length ? `<h2>Not in a workspace yet</h2><p class="hint">Open one and use Link or create deal to place it in a workspace.</p><div class="cases">${loose.map(caseCard).join("")}</div>` : "");
  } catch (error) { app.querySelector("#out").innerHTML = `<p class="banner err">${esc(error.message)}</p>`; }
}

async function renderNew() {
  const q = new URLSearchParams(location.search);
  const ws = q.get("ws") || st.ws;
  const deal = q.get("deal") || "";
  if (!deal) return renderList();
  app.innerHTML = `${bar()}<main class="ps"><h1>Prepare meeting</h1><p class="hint"><span class="spin"></span>Opening…</p></main>`;
  try {
    const { cases } = await api(`/api/cases?ws=${encodeURIComponent(ws)}&deal=${encodeURIComponent(deal)}`);
    if (!cases.length) return await startOnDeal(ws, deal);
    app.innerHTML = `${bar()}<main class="ps"><h1>Prepare meeting</h1><p class="hint">This deal already has ${cases.length} case${cases.length === 1 ? "" : "s"}.</p><div class="cases">${cases.map(caseCard).join("")}</div>
      <p><button class="btn-p" id="newc">New case on this deal</button> <a class="btn" href="/deals/${esc(ws)}/${esc(deal)}">Back to the deal</a> <span class="error" id="cerr" role="alert"></span></p></main>`;
    app.querySelector("#newc").onclick = () => startOnDeal(ws, deal).catch((e) => { app.querySelector("#cerr").textContent = e.message; });
  } catch (error) { app.innerHTML = `${bar()}<main class="ps"><h1>Prepare meeting</h1><p class="banner err">${esc(error.message)}</p><p><a class="btn" href="/deals?ws=${esc(ws)}">Back to deals</a></p></main>`; }
}

async function startOnDeal(ws, deal) {
  const out = await api("/api/cases", { method: "POST", body: { workspace: ws, opportunity_id: deal } });
  location.replace(`/prep/${out.case.id}`);
}

// ---------- editor ----------

function adopt(data, resetModel) {
  st.data = data;
  if (resetModel || !st.model) {
    st.model = data.model ? clone(data.model.model) : emptyModel(data.meta.checklist);
    st.orig = clone(st.model);
    st.dirty = false;
  }
}

/** The editor frame: a <main> on its own page, a plain block inside a Case tab. */
const shell = (inner) => (st.embedded ? `<div class="ps-embed">${inner}</div>` : `${bar()}<main class="ps">${inner}</main>`);

/** Tell the Case page the model changed, so its Script and Practice sections can reload. */
const modelChanged = () => { if (st.embedded) document.dispatchEvent(new CustomEvent("kritt:prep-model")); };

/** Mount the editor for one prep case into a container. opts: { id, ws, list, me, dealId }. */
export function mountPrepStudio(container, opts) {
  app = container;
  Object.assign(st, { embedded: true, next: opts.next || [], dealId: opts.dealId || "", me: opts.me || null, ws: opts.ws, list: opts.list || [], model: null, orig: null, data: null, dirty: false, msg: null, busy: "" });
  return renderEditor(opts.id);
}

async function renderEditor(id) {
  st.id = id;
  app.innerHTML = shell(`<p class="hint"><span class="spin"></span>Loading case…</p>`);
  try { adopt(await api(`/api/cases/${id}`), true); } catch (error) {
    app.innerHTML = shell(`<h1>Case not found</h1><p class="banner err">${esc(error.message)}</p>${st.embedded ? "" : '<p><a class="btn" href="/prep">All cases</a></p>'}`);
    return;
  }
  drawEditor();
}

function headSection() {
  const { case: c, model, files } = st.data;
  const canLink = st.list.length > 0;
  const link = c.deal_page
    ? `${st.embedded ? "" : `<a href="${esc(c.deal_page)}">Open deal</a>`}${c.deal_url ? `${st.embedded ? "" : " · "}<a href="${esc(c.deal_url)}" target="_blank" rel="noopener">Open in Twenty</a>` : ""}${canLink ? ` · <button type="button" class="linkbtn" id="linkdeal">Change</button>` : ""}`
    : canLink ? `<button type="button" class="btn" id="linkdeal">Link or create deal</button>` : "No deal linked";
  const crmOn = Boolean(c.opportunity_id);
  return `<section class="sec case-head">${st.embedded ? "" : `<p class="crumb"><a href="/prep">&larr; All cases</a> ${c.workspace ? `<span class="tag">${esc(WS_LABEL[c.workspace] || c.workspace)}</span>` : ""}</p>`}
    <label class="f"><span>Case title</span><input id="title" value="${esc(c.title)}" maxlength="120" dir="auto" /></label>
    ${st.embedded ? "" : `<p class="row" id="prepact"><a class="btn" href="/rehearse/${esc(c.id)}">Rehearse</a><a class="btn" href="/prep/${esc(c.id)}/script">Script</a></p>`}
    <p class="meta"><span>${esc(c.company_name || "No company")}</span><span>${link}</span><span>${model ? `Version ${model.version}, ${esc(whoText(model.created_by))}, ${esc(whenText(model.created_at))}` : "No model yet"}</span></p>
    <div id="linkpanel"></div>
    <div class="row"><label class="f grow" style="margin:0"><span>Language of the generated content</span><select id="lang">${langOptions(c.language)}</select></label>
      <span class="grow"><label class="check"><input type="checkbox" id="usecrm" ${c.use_crm ? "checked" : ""} ${crmOn ? "" : "disabled"} /> Use the deal's Twenty notes and people</label>
      <label class="check"><input type="checkbox" id="useboards" ${c.use_boards ? "checked" : ""} ${crmOn ? "" : "disabled"} /> Use earlier Kritt boards on the deal</label></span></div></section>`;
}

function filesSection() {
  const { files, usage, limits, model } = st.data;
  const pct = (a, b) => Math.min(100, Math.round((a / b) * 100));
  const meter = (label, a, b, txt) => `<div><span>${label}: ${txt}</span><div class="meter ${pct(a, b) > 85 ? "hot" : ""}"><i style="width:${pct(a, b)}%"></i></div></div>`;
  const rows = files.map((f) => `<li><span class="name">${esc(f.filename)}</span><button type="button" class="ghost mini danger" data-rmfile="${esc(f.id)}" aria-label="Remove ${esc(f.filename)}">Remove</button><span class="sub"><span class="chip">${esc(f.type)}</span> ${esc(fmtBytes(f.size))} · ${esc(fmtChars(f.chars))} characters</span></li>`).join("");
  const busy = st.busy;
  return `<section class="sec" id="files"><header><h2>Files <span class="hint num">${files.length}</span></h2></header>
    <ul class="files">${rows || '<li><span class="name hint">No files yet.</span></li>'}</ul>
    <div class="usage">${meter("Files", usage.files, limits.files, `${usage.files} of ${limits.files}`)}${meter("Size", usage.bytes, limits.bytes, `${fmtBytes(usage.bytes)} of ${fmtBytes(limits.bytes)}`)}${meter("Text", usage.chars, limits.chars, `${fmtChars(usage.chars)} of ${fmtChars(limits.chars)} characters`)}</div>
    <div class="drop" id="drop"><p style="margin:0 0 8px">Drop files here: .docx, .pdf, .pptx (slides and speaker notes), .md, .txt</p><input type="file" id="pick" multiple accept=".docx,.pdf,.pptx,.md,.txt" aria-label="Add files" /></div>
    <label class="f" style="margin-top:10px"><span>Or paste notes</span><textarea id="paste" rows="3" placeholder="Meeting notes, an email, an org chart in words" dir="auto"></textarea></label>
    <div class="row"><button type="button" class="ghost" id="addnote">Add pasted notes</button><span class="grow"></span>
      <button type="button" class="btn-p" id="build" ${files.length && !busy ? "" : "disabled"}>${busy === "build" ? '<span class="spin"></span>Building…' : model ? "Rebuild model" : "Build case model"}</button></div>
    <p class="hint" id="busy">${busy && busy !== "build" ? `<span class="spin"></span>${esc(busy)}` : busy === "build" ? "The model reads every file. This can take a minute." : ""}</p>
    <p class="hint">The text of your files is sent to the Anthropic API (US) to build the case. Rebuilding adds a new version and keeps the old ones.</p></section>`;
}

const modelHtml = () => `${renderMeeting(st.model)}${renderStakeholders(st.model, st.open)}${renderChecklist(st.model, st.data.meta.checklist, st.next || [])}${renderQualification(st.model)}${renderHardLines(st.model)}${renderAssets(st.model)}`;

function versionsSection() {
  const v = st.data.versions;
  if (!v.length) return "";
  return `<section class="sec" id="versions"><header><h2>Version history</h2></header><ul class="vers">${v.map((x, i) => `<li class="${i === 0 ? "cur" : ""}"><b class="num">v${x.version}</b><span class="grow">${esc(whoText(x.created_by))} · ${esc(whenText(x.created_at))}${i === 0 ? " · newest" : ""}</span><button type="button" class="ghost mini" data-load="${x.version}">${i === 0 ? "Reload" : "Load into editor"}</button></li>`).join("")}</ul></section>`;
}

function saveBar() {
  const next = (st.data.model?.version ?? 0) + 1;
  return `<div class="savebar" id="savebar"><span class="state ${st.dirty ? "dirty" : ""}" id="state">${st.dirty ? "Unsaved changes" : "All changes saved"} <span class="hint">${gapCount(st.model)} gaps open</span></span><span><button type="button" class="ghost" id="discard" ${st.dirty ? "" : "disabled"}>Discard changes</button> <button type="button" class="btn-p" id="save" ${st.dirty && !st.busy ? "" : "disabled"}>Save as version ${next}</button></span></div>`;
}

function drawEditor() {
  const y = scrollY;
  app.innerHTML = shell(`<div id="msg">${st.msg ? `<p class="banner ${st.msg.kind}">${esc(st.msg.text)}</p>` : ""}</div>
    <div id="head">${headSection()}</div><div id="filesw">${filesSection()}</div>
    ${st.data.model ? "" : '<p class="banner">No case model yet. Add your files and build it, or fill the form by hand and save.</p>'}
    <div id="modelw">${modelHtml()}</div><div id="versw">${versionsSection()}</div>${saveBar()}`);
  wireEditor();
  scrollTo(0, y);
}

const drawModel = () => { const y = scrollY; app.querySelector("#modelw").innerHTML = modelHtml(); refreshState(); scrollTo(0, y); };
const drawFiles = () => { app.querySelector("#filesw").innerHTML = filesSection(); wireFiles(); };
function refreshState() {
  st.dirty = !sameModel(st.model, st.orig);
  const s = app.querySelector("#savebar");
  if (s) s.outerHTML = saveBar();
  wireSave();
  const g = app.querySelector("#gapcount");
  if (g) { const n = gapCount(st.model); g.textContent = `${n} gap${n === 1 ? "" : "s"} to close`; }
}

async function patchCase(body) {
  try { adopt(await api(`/api/cases/${st.id}`, { method: "PATCH", body }), false); say("", ""); app.querySelector("#head").innerHTML = headSection(); wireHead(); }
  catch (error) { say("err", error.message); }
}

function wireHead() {
  const q = (s) => app.querySelector(s);
  q("#title").onchange = (e) => patchCase({ title: e.target.value });
  q("#lang").onchange = (e) => patchCase({ language: e.target.value });
  q("#usecrm").onchange = (e) => patchCase({ use_crm: e.target.checked });
  q("#useboards").onchange = (e) => patchCase({ use_boards: e.target.checked });
  const lb = q("#linkdeal");
  if (lb) lb.onclick = openLinkPanel;
}

function openLinkPanel() {
  const panel = app.querySelector("#linkpanel");
  if (panel.firstChild) { panel.innerHTML = ""; return; }
  const c = st.data.case;
  mountDealPicker(panel, {
    workspaces: st.list,
    ws: c.workspace || st.ws,
    lockWs: Boolean(c.workspace),
    query: c.company_name || "",
    dealName: c.title || "",
    submitLabel: "Link the deal",
    onCancel: () => { panel.innerHTML = ""; },
    onSubmit: async (body) => {
      const out = await api(`/api/cases/${st.id}/deal`, { method: "POST", body });
      adopt(out, false);
      app.querySelector("#head").innerHTML = headSection();
      wireHead();
      bar();
      say("ok", out.change_ids?.length > 1 ? "Deal created in Twenty and linked." : "Deal linked.");
      const m = app.querySelector("#msg");
      const other = st.embedded && out.case?.opportunity_id && out.case.workspace && out.case.opportunity_id !== st.dealId;
      if (other) {
        const go = document.createElement("a");
        go.href = `/case/${encodeURIComponent(out.case.workspace)}/${encodeURIComponent(out.case.opportunity_id)}#prep`;
        go.textContent = "Open the Case of that deal";
        m.querySelector(".banner")?.append(" ", go);
      }
      const undo = document.createElement("button");
      undo.type = "button"; undo.className = "ghost mini"; undo.textContent = "Undo";
      undo.onclick = async () => {
        try {
          for (const id of [...out.change_ids].reverse()) await api(`/api/changes/${id}/undo`, { method: "POST", body: {} });
          adopt(await api(`/api/cases/${st.id}`), false);
          app.querySelector("#head").innerHTML = headSection();
          wireHead();
          bar();
          say("ok", "Undone.");
        } catch (error) { say("err", error.message); }
      };
      m.querySelector(".banner")?.append(" ", undo);
    },
  });
}

async function uploadAll(files) {
  const list = [...files];
  let ok = 0;
  for (let i = 0; i < list.length; i++) {
    st.busy = `Adding file ${i + 1} of ${list.length}: ${list[i].name}`;
    drawFiles();
    try {
      const data = await api(`/api/cases/${st.id}/files`, { method: "POST", headers: { "x-filename": encodeURIComponent(list[i].name), "content-type": "application/octet-stream" }, body: new Uint8Array(await list[i].arrayBuffer()) });
      adopt(data, false);
      ok++;
    } catch (error) { say("err", `${list[i].name}: ${error.message}`); }
  }
  st.busy = "";
  if (ok && !st.msg) say("ok", `Added ${ok} file${ok === 1 ? "" : "s"}.`);
  drawFiles();
}

async function build() {
  if (st.dirty && !confirm("You have unsaved edits. Rebuilding makes a new version from your files; the edits stay in the version history only if you save them first. Rebuild anyway?")) return;
  st.busy = "build";
  say("", "");
  drawFiles();
  try {
    const data = await api(`/api/cases/${st.id}/build`, { method: "POST", body: {} });
    adopt(data, true);
    st.open = new Set(data.model.model.stakeholders.slice(0, 1).map((s) => s.id));
    const c = data.context || {};
    st.busy = "";
    drawEditor();
    modelChanged();
    say("ok", `Built version ${data.model.version} from ${data.files.length} file${data.files.length === 1 ? "" : "s"}. Twenty context: ${c.crm || "not used"}. Earlier boards: ${c.boards ?? 0}.`);
  } catch (error) { st.busy = ""; drawFiles(); say("err", error.message); }
}

async function save() {
  st.busy = "save";
  refreshState();
  try {
    const data = await api(`/api/cases/${st.id}/model`, { method: "PUT", body: { base_version: st.data.model?.version ?? 0, model: st.model } });
    st.busy = "";
    adopt(data, true);
    drawEditor();
    say("ok", `Saved as version ${data.model.version}.`);
    modelChanged();
  } catch (error) {
    st.busy = "";
    refreshState();
    say("err", error.status === 409 ? `${error.message} Use Reload in the version history, then redo your edits.` : error.message);
  }
}

function wireSave() {
  const s = app.querySelector("#save");
  if (s) s.onclick = save;
  const d = app.querySelector("#discard");
  if (d) d.onclick = () => { st.model = clone(st.orig); drawModel(); say("", ""); };
}

function wireFiles() {
  const q = (s) => app.querySelector(s);
  q("#pick").onchange = (e) => { if (e.target.files.length) uploadAll(e.target.files); };
  const drop = q("#drop");
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); if (e.dataTransfer.files.length) uploadAll(e.dataTransfer.files); };
  q("#addnote").onclick = async () => {
    try { adopt(await api(`/api/cases/${st.id}/notes`, { method: "POST", body: { text: q("#paste").value } }), false); say("ok", "Notes added."); drawFiles(); }
    catch (error) { say("err", error.message); }
  };
  q("#build").onclick = build;
  app.querySelectorAll("[data-rmfile]").forEach((b) => (b.onclick = async () => {
    try { adopt(await api(`/api/cases/${st.id}/files/${b.dataset.rmfile}`, { method: "DELETE" }), false); say("", ""); drawFiles(); }
    catch (error) { say("err", error.message); }
  }));
}

const ADD = {
  our_attendees: (m) => m.our_attendees.push({ name: "", role: "", source: "" }),
  their_attendees: (m) => m.their_attendees.push({ name: "", role: "", source: "" }),
  stakeholders: (m) => { const s = newStakeholder(m.stakeholders); m.stakeholders.push(s); st.open.add(s.id); },
  hard_lines: (m) => m.hard_lines.push({ text: "", source: "" }),
  stop_conditions: (m) => m.stop_conditions.push({ text: "", source: "" }),
  verify_flags: (m) => m.verify_flags.push({ text: "", conflict: "", source: "" }),
  assets: (m) => m.assets.push({ kind: "file", name: "", note: "", source: "" }),
};

function wireEditor() {
  wireHead();
  wireFiles();
  wireSave();
  const root = app.querySelector("#modelw");
  const set = (path, value) => { try { setPath(st.model, path, value); } catch { /* stale field after a re-render */ } };
  const onEdit = (e) => {
    const t = e.target;
    if (t.dataset.f) set(t.dataset.f, t.dataset.f === "slot_min" ? (t.value === "" ? null : Number(t.value)) : t.value);
    else if (t.dataset.l) set(t.dataset.l, linesToList(t.value));
    else return;
    refreshState();
  };
  root.addEventListener("input", onEdit);
  root.addEventListener("change", onEdit);
  root.addEventListener("toggle", (e) => { const d = e.target; if (d.dataset?.id) d.open ? st.open.add(d.dataset.id) : st.open.delete(d.dataset.id); }, true);
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.pick) {
      set(b.dataset.pick, b.dataset.num ? (b.dataset.v === "" ? null : Number(b.dataset.v)) : b.dataset.v);
      if (b.dataset.pick.startsWith("scores.")) st.model.weakest = resolveWeakest(st.model.scores, st.model.weakest);
      drawModel();
    } else if (b.dataset.toggle) {
      const roles = getPath(st.model, b.dataset.toggle) || [];
      const v = b.dataset.v;
      if (!roles.includes(v)) set(b.dataset.toggle, [...roles, v]);
      else if (roles.length > 1) set(b.dataset.toggle, roles.filter((r) => r !== v)); // at least one role stays
      drawModel();
    }
    else if (b.dataset.add && ADD[b.dataset.add]) { ADD[b.dataset.add](st.model); drawModel(); }
    else if (b.dataset.del) {
      const [kind, i] = b.dataset.del.split(":");
      const gone = st.model[kind].splice(Number(i), 1);
      if (kind === "stakeholders") st.open.delete(gone[0]?.id);
      drawModel();
    }
  });
  app.querySelector("#versw").onclick = async (e) => {
    const b = e.target.closest("[data-load]");
    if (!b) return;
    try {
      const v = await api(`/api/cases/${st.id}/model/${b.dataset.load}`);
      if (Number(b.dataset.load) === st.data.model?.version) { adopt(await api(`/api/cases/${st.id}`), true); drawEditor(); say("ok", "Reloaded the newest version."); return; }
      st.model = clone(v.model);
      st.dirty = true;
      drawModel();
      say("ok", `Loaded version ${v.version} into the editor. Save to make it the newest version.`);
    } catch (error) { say("err", error.message); }
  };
}

addEventListener("beforeunload", (e) => { if (st.dirty) { e.preventDefault(); e.returnValue = ""; } });
if (document.querySelector("#app[data-standalone]")) main().catch((error) => { app.innerHTML = `<p class="banner err pad">${esc(error.message)}</p>`; });
