// CRM (Twenty) on the board: the link dialog, workspace switch and Send to CRM. Seller-only; shown only when the server reports a CRM workspace.
import { app, state, esc, api } from "/app-core.js";

const renderBoard = () => state.rerender();
// ---------- CRM (Twenty): picker, link dialog, workspace switch, Send to CRM ----------
// Seller-only. Shown only when the server reports at least one CRM workspace. Never rendered on client or share views.

export const crmOn = () => (state.adapters?.crm || []).length > 0;
/** The display name of a workspace: its id with a capital letter. */
const WS_LABEL = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k.charAt(0).toUpperCase() + k.slice(1) : undefined) });
export const wsLabel = (ws) => WS_LABEL[ws] || ws;

/** Workspace select, company search (as you type, or create new) and an optional deal. `locked` freezes the workspace. */
export function crmPickerHTML({ workspace = "", locked = false, withDeal = true } = {}) {
  const options = (state.adapters.crm || []).map((ws) => `<option value="${esc(ws)}" ${ws === workspace ? "selected" : ""}>${esc(wsLabel(ws))}</option>`).join("");
  return `<div class="crm-pick" data-crm-pick>
    <label>CRM workspace <select data-ws ${locked ? "disabled" : ""}><option value="">No CRM</option>${options}</select></label>
    <div class="crm-company" data-company hidden>
      <label>Company <input data-q type="search" autocomplete="off" placeholder="Search companies in Twenty" /></label>
      <div class="crm-results" data-results></div>
      <p class="hint crm-chosen" data-chosen></p>
      <details class="crm-new"><summary>Not listed? Create the company</summary>
        <div class="row"><input data-newname placeholder="Company name" /><input data-newdomain placeholder="Domain, for example acme.no" /></div>
        <div class="actions"><button type="button" class="btn tiny" data-create>Create company</button></div>
      </details>
    </div>
    ${withDeal ? `<div class="crm-deal" data-dealbox hidden>
      <label>Deal (optional) <select data-deal><option value="">No deal</option><option value="__new">New deal...</option></select></label>
      <input data-dealname placeholder="Deal name" hidden />
    </div>` : ""}
    <p class="error" data-crmerr></p>
  </div>`;
}

/** Wire a picker. Returns value() with the current choice. */
export function wireCrmPicker(root, { company = null, dealId = "" } = {}) {
  const q = (sel) => root.querySelector(sel);
  const sel = { company, dealId: dealId || "" };
  let timer = null;
  let seq = 0;
  const ws = () => q("[data-ws]").value;
  const err = (message) => { q("[data-crmerr]").textContent = message || ""; };
  const paintChosen = () => {
    q("[data-chosen]").textContent = sel.company ? `Linked company: ${sel.company.name}${sel.company.domain ? ` (${sel.company.domain})` : ""}` : "No company chosen.";
  };
  const loadDeals = async () => {
    const box = q("[data-dealbox]");
    if (!box) return;
    box.hidden = !sel.company;
    if (!sel.company) return;
    const select = q("[data-deal]");
    try {
      const { opportunities } = await api(`/api/crm/${ws()}/companies/${sel.company.id}/opportunities`);
      select.innerHTML = `<option value="">No deal</option>${opportunities.map((o) => `<option value="${esc(o.id)}" ${o.id === sel.dealId ? "selected" : ""}>${esc(o.name)}${o.stage ? ` (${esc(o.stage)})` : ""}</option>`).join("")}<option value="__new">New deal...</option>`;
    } catch (error) {
      err(error.message);
    }
  };
  const choose = (c) => {
    sel.company = c;
    sel.dealId = "";
    q("[data-results]").innerHTML = "";
    q("[data-q]").value = "";
    paintChosen();
    err("");
    void loadDeals();
  };
  const search = async () => {
    const mine = ++seq;
    const text = q("[data-q]").value.trim();
    const box = q("[data-results]");
    if (!ws() || text.length < 2) { box.innerHTML = ""; return; }
    try {
      const { companies } = await api(`/api/crm/${ws()}/companies?q=${encodeURIComponent(text)}`);
      if (mine !== seq) return;
      err("");
      box.innerHTML = companies.map((c) => `<button type="button" class="crm-hit" data-pick="${esc(c.id)}">${esc(c.name)}${c.domain ? ` <span class="hint">${esc(c.domain)}</span>` : ""}</button>`).join("") || `<p class="hint">No match in ${esc(wsLabel(ws()))}. Create it below.</p>`;
      box.querySelectorAll("[data-pick]").forEach((b) => { b.onclick = () => choose(companies.find((c) => c.id === b.dataset.pick)); });
    } catch (error) {
      if (mine === seq) err(error.message);
    }
  };
  q("[data-ws]").onchange = () => {
    sel.company = null;
    sel.dealId = "";
    q("[data-company]").hidden = !ws();
    q("[data-results]").innerHTML = "";
    const box = q("[data-dealbox]");
    if (box) box.hidden = true;
    paintChosen();
    err("");
  };
  q("[data-q]").oninput = () => { clearTimeout(timer); timer = setTimeout(search, 250); };
  q("[data-q]").onkeydown = (event) => { if (event.key === "Enter") event.preventDefault(); };
  q("[data-create]").onclick = async () => {
    const name = q("[data-newname]").value.trim() || q("[data-q]").value.trim();
    if (name.length < 2) return err("Give the company a name.");
    try {
      choose(await api(`/api/crm/${ws()}/companies`, { method: "POST", body: { name, domain: q("[data-newdomain]").value.trim() } }));
      q("[data-newname]").value = "";
      q("[data-newdomain]").value = "";
    } catch (error) {
      err(error.message);
    }
  };
  const deal = q("[data-deal]");
  if (deal) deal.onchange = () => { sel.dealId = deal.value; q("[data-dealname]").hidden = deal.value !== "__new"; };
  q("[data-company]").hidden = !ws();
  paintChosen();
  if (sel.company) void loadDeals();
  return {
    /** The body for POST /api/boards/:id/crm/link, or null when no workspace is chosen. */
    link() {
      if (!ws()) return null;
      const body = { workspace: ws() };
      if (sel.company) body.company_id = sel.company.id;
      if (sel.dealId === "__new") {
        const name = q("[data-dealname]")?.value.trim();
        if (name && name.length >= 2) body.opportunity_name = name;
      } else if (sel.dealId) body.opportunity_id = sel.dealId;
      return body;
    },
    error: err,
  };
}

export async function loadCrm(id) {
  state.crm = null;
  if (!crmOn()) return;
  try {
    state.crm = await api(`/api/boards/${id}/crm`);
  } catch {
    state.crm = null;
  }
  state.deal = null;
  if (state.crm?.opportunity) {
    try {
      state.deal = await api(`/api/boards/${id}/deal`);
    } catch {
      state.deal = null;
    }
  }
}

/** The CRM part of the page header: chips (the link and the deal), the Send to CRM button, and menu items for the link and the workspace switch. Empty when the feature is off. */
export function crmHeader() {
  if (!crmOn()) return { chips: "", send: "", menu: "" };
  const c = state.crm;
  const label = c?.workspace ? `CRM ${wsLabel(c.workspace)}${c.company ? ` · ${c.company.name}` : ""}${c.opportunity ? ` · ${c.opportunity.name}` : ""}` : "No CRM";
  const hasSession = Boolean((state.board.sessions || []).length);
  const dl = state.deal?.linked && state.deal.deal ? `<a class="chip ok" href="${esc(state.deal.deal.page)}" title="Open the deal">Deal: ${esc(state.deal.deal.name || c?.opportunity?.name || "deal")}${state.deal.n ? ` · meeting ${state.deal.n} of ${state.deal.m}` : ""}</a>` : "";
  return {
    chips: `<span class="chip ${c?.company ? "ok" : ""}" title="Twenty CRM link">${esc(label)}</span>${dl}`,
    send: c?.company && hasSession && !state.board.historical ? `<button class="btn-p" id="crmsend">Send to CRM</button>` : "",
    menu: `<button type="button" role="menuitem" id="crm">Link to the CRM…</button>${c?.workspace && (state.adapters.crm || []).length > 1 ? '<button type="button" role="menuitem" id="crmswitch">Change CRM workspace…</button>' : ""}`,
  };
}

export function renderCrmModal(modal) {
  if (modal.type === "crm") {
    const c = state.crm;
    const linked = Boolean(c?.company || c?.opportunity);
    return `<div class="modal-back"><div class="card modal" id="crmmodal">
      <h2>Link to the CRM</h2>
      <p class="lede">Pick the workspace, then the company${linked ? "" : " (the workspace is fixed once a record is linked)"}. Notes you send go to that workspace only.</p>
      ${crmPickerHTML({ workspace: c?.workspace || "", locked: linked })}
      <div class="actions"><button class="btn primary" id="crmsave">Save link</button><button class="btn quiet" id="close">Close</button></div>
    </div></div>`;
  }
  if (modal.type === "crmswitch") {
    const w = modal.would;
    const from = wsLabel(w.from);
    const to = wsLabel(w.to);
    return `<div class="modal-back"><div class="card modal">
      <h2>Change workspace to ${esc(to)}?</h2>
      <p>This board is linked in ${esc(from)}. Changing the workspace clears the company and deal links on this board. Nothing is copied from ${esc(from)} to ${esc(to)}.</p>
      ${w.sent_notes ? `<label class="check"><input type="checkbox" id="swdel" checked /> Delete the ${w.sent_notes} note${w.sent_notes === 1 ? "" : "s"} already sent from this board in ${esc(from)}</label>
      <p class="hint">Deleted through the ${esc(from)} workspace only. If you keep them, they stay in ${esc(from)} and Kritt forgets them.</p>` : `<p class="hint">No notes have been sent from this board.</p>`}
      <p class="error" id="swerr">${esc(modal.error || "")}</p>
      <div class="actions"><button class="btn clay" id="swgo">Change workspace</button><button class="btn quiet" id="close">Cancel</button></div>
    </div></div>`;
  }
  if (modal.type === "crmsend") return renderCrmSend(modal);
  return "";
}

export function crmPersonRow(speaker, roles) {
  const sample = speaker.sample ? `<span class="hint">“${esc(speaker.sample)}”</span>` : "";
  return `<div class="crm-person" data-person data-speaker="${esc(speaker.speaker)}">
    <div class="hint">Voice ${esc(speaker.speaker)}${speaker.lines ? ` · ${speaker.lines} line${speaker.lines === 1 ? "" : "s"}` : ""} ${sample}</div>
    <div class="row"><input data-pname placeholder="Name (leave empty to skip)" value="${esc(speaker.name || "")}" /><input data-prole list="crmroles" placeholder="Role" value="${esc(speaker.role || "")}" /><input data-pemail placeholder="Email (optional)" /></div>
  </div>`;
}

export function renderCrmSend(modal) {
  const d = modal.draft;
  const c = state.crm;
  if (modal.result) {
    const r = modal.result;
    return `<div class="modal-back"><div class="card modal">
      <h2>${r.updated ? "Note updated" : "Note sent"}</h2>
      <p>The meeting is in ${esc(wsLabel(r.workspace))}${r.updated ? " (the earlier note was updated, not duplicated)" : ""}.</p>
      <ul class="plain">
        <li><a href="${esc(r.note_url)}" target="_blank" rel="noopener">Open the note in Twenty</a></li>
        <li><a href="${esc(r.company_url)}" target="_blank" rel="noopener">Open the company</a></li>
        ${r.opportunity_url ? `<li><a href="${esc(r.opportunity_url)}" target="_blank" rel="noopener">Open the deal</a></li>` : ""}
        ${r.people.map((p) => `<li><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.name)}</a> (${p.created ? "created" : "matched"})</li>`).join("")}
      </ul>
      <p class="hint">${r.applied.stage ? "Stage changed. " : "Stage not changed. "}${r.applied.amount ? "Amount set from the meeting. " : ""}${r.applied.close_date ? "Close date set from the meeting." : ""}</p>
      <div class="actions"><button class="btn" id="close">Close</button></div>
    </div></div>`;
  }
  const stageOptions = d.stage.options.map((s) => `<option value="${esc(s)}" ${s === (d.stage.suggested || "MEETING") ? "selected" : ""}>${esc(s)}</option>`).join("");
  const dealFields = [d.amount?.micros ? `amount ${esc(d.amount.text)} (“${esc(d.amount.quote)}”)` : "", d.close_date?.date ? `close date ${esc(d.close_date.date)} (“${esc(d.close_date.quote)}”)` : ""].filter(Boolean);
  return `<div class="modal-back"><div class="card modal" id="crmsendbox">
    <h2>Send to CRM</h2>
    <p class="lede">One note goes to ${esc(c?.company?.name || "the company")} in ${esc(wsLabel(d.workspace))}. ${d.already_sent ? "It was sent before, so sending again updates that note." : ""}</p>
    <h3>Who was there</h3>
    <p class="hint">Name the client voices you want in the CRM. Kritt never makes up names; a voice you leave empty is skipped.</p>
    <datalist id="crmroles">${d.roles.map((r) => `<option value="${esc(r)}"></option>`).join("")}</datalist>
    <div id="crmpeople">${d.speakers.map((s) => crmPersonRow(s, d.roles)).join("") || `<p class="hint">No client voices in this session.</p>`}</div>
    <div class="actions"><button type="button" class="btn tiny" id="crmaddperson">Add a person</button></div>
    <h3>Deal stage</h3>
    ${d.has_deal ? `<p class="hint">Kritt suggests ${esc(d.stage.suggested || "no change")} (${esc(d.stage.kritt)}): ${esc(d.stage.reason)}</p>
      <div class="row"><label class="check"><input type="checkbox" id="crmapply" /> Apply stage</label><select id="crmstage" aria-label="Stage">${stageOptions}</select></div>`
      : `<p class="hint">Link a deal to this board to change its stage. The note still goes to the company.</p>`}
    ${d.has_deal && dealFields.length ? `<p class="hint">Also set on the deal because it was said in the meeting: ${dealFields.join("; ")}.</p>` : ""}
    <label class="check"><input type="checkbox" id="crmtranscript" /> Attach transcript (${d.transcript_lines} lines). Off by default.</label>
    <p class="error" id="crmsenderr">${esc(modal.error || "")}</p>
    <div class="actions"><button class="btn primary" id="crmgo">Send to CRM</button><button class="btn quiet" id="close">Cancel</button></div>
  </div></div>`;
}

/** Open a dialog that has inputs: stop live re-renders from wiping it while it is open. */
export function openCrmModal(modal) {
  state.modal = modal;
  state.editing = true;
  renderBoard();
}

export function bindCrmBoard(id) {
  const on = (selector, fn) => {
    const node = app.querySelector(selector);
    if (node) node.onclick = fn;
  };
  on("#crm", () => openCrmModal({ type: "crm" }));
  on("#crmswitch", async () => {
    const c = state.crm;
    const to = (state.adapters.crm || []).find((w) => w !== c.workspace);
    try {
      await api(`/api/boards/${id}/crm/workspace`, { method: "POST", body: { workspace: to } });
    } catch (error) {
      if (error.body?.would_clear) return openCrmModal({ type: "crmswitch", would: error.body.would_clear });
      state.banner = error.message;
      return renderBoard();
    }
  });
  on("#crmsend", async () => {
    try {
      const draft = await api(`/api/boards/${id}/crm/draft`);
      openCrmModal({ type: "crmsend", draft });
    } catch (error) {
      state.banner = error.message;
      renderBoard();
    }
  });
}

export function bindCrmModal(id) {
  const modal = state.modal;
  if (!modal || !String(modal.type).startsWith("crm")) return;
  const q = (sel) => app.querySelector(sel);
  const done = async () => {
    await loadCrm(id);
    state.modal = null;
    state.editing = false;
    renderBoard();
  };
  if (modal.type === "crm") {
    const c = state.crm;
    const picker = wireCrmPicker(q("#crmmodal"), { company: c?.company ? { id: c.company.id, name: c.company.name, domain: null } : null, dealId: c?.opportunity?.id || "" });
    q("#crmsave").onclick = async () => {
      const body = picker.link();
      if (!body) return picker.error("Pick a workspace, or close to leave the board without a CRM.");
      try {
        state.crm = await api(`/api/boards/${id}/crm/link`, { method: "POST", body });
        state.modal = null;
        state.editing = false;
        renderBoard();
      } catch (error) {
        picker.error(error.message);
      }
    };
  }
  if (modal.type === "crmswitch") {
    q("#swgo").onclick = async () => {
      const del = q("#swdel");
      try {
        state.crm = await api(`/api/boards/${id}/crm/workspace`, { method: "POST", body: { workspace: modal.would.to, confirm: true, delete_notes: del ? del.checked : false } });
        state.banner = `Workspace changed to ${wsLabel(modal.would.to)}. Link a company there.`;
        state.modal = null;
        state.editing = false;
        renderBoard();
      } catch (error) {
        q("#swerr").textContent = error.message;
      }
    };
  }
  if (modal.type === "crmsend" && !modal.result) {
    q("#crmaddperson").onclick = () => {
      q("#crmpeople").insertAdjacentHTML("beforeend", crmPersonRow({ speaker: `extra-${q("#crmpeople").children.length + 1}`, lines: 0, sample: "" }, modal.draft.roles));
    };
    q("#crmgo").onclick = async () => {
      const people = [...app.querySelectorAll("[data-person]")]
        .map((row) => ({ speaker: row.dataset.speaker, name: row.querySelector("[data-pname]").value.trim(), role: row.querySelector("[data-prole]").value.trim(), email: row.querySelector("[data-pemail]").value.trim() }))
        .filter((p) => p.name);
      const apply = q("#crmapply")?.checked;
      const button = q("#crmgo");
      button.disabled = true;
      try {
        const result = await api(`/api/boards/${id}/crm/send`, {
          method: "POST",
          body: { session_id: modal.draft.session_id, people, attach_transcript: Boolean(q("#crmtranscript").checked), ...(apply ? { apply_stage: q("#crmstage").value } : {}) },
        });
        await loadCrm(id);
        modal.result = result;
        renderBoard();
      } catch (error) {
        button.disabled = false;
        q("#crmsenderr").textContent = error.message;
      }
    };
  }
  const close = q("#close");
  if (close) {
    close.onclick = () => (modal.type === "crmsend" && modal.result ? done() : (state.modal = null, state.editing = false, renderBoard()));
  }
}
