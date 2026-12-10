// A company and deal picker for the prep case page: the same fields, routes and styles as /intake (company search or new,
// deal pick or new with name, stage, amount, currency and close date). It reads from Twenty through /api/crm/:ws/... and hands
// the chosen records to onSubmit as a request body; it writes nothing itself.
import { esc, api, WS_LABEL, stageLabel } from "/deals-util.js";
import { NEW_DEAL_STAGES, dealSpec, pickerBody } from "/deal-picker-model.js";

/**
 * Draws the picker into root. opts: workspaces, ws, lockWs (the case already belongs to a workspace), query (company search to start with),
 * submitLabel, warn (text shown above the buttons), onSubmit(body, { confirm }) (throws to show an error), onCancel.
 * `bare` leaves out the buttons: the caller reads the choice with the returned value() (a { workspace, company, deal } spec) and gets
 * onChange(workspace, company) when the company or workspace changes. `preset` ({ company: { id, name }, dealId }) starts on a known deal.
 */
export function mountDealPicker(root, opts) {
  const s = { ws: opts.ws, company: null, deals: [], dealId: "", confirm: false };
  const q = (sel) => root.querySelector(sel);
  const say = (msg) => { const el = q("#dp-err"); if (el) el.textContent = msg || ""; };

  root.innerHTML = `<div class="intake dp">
    <div class="grid2">
      <label><span>Workspace</span><select id="dp-ws" ${opts.lockWs ? "disabled" : ""}>${opts.workspaces.map((w) => `<option value="${esc(w)}" ${w === s.ws ? "selected" : ""}>${esc(WS_LABEL[w] || w)}</option>`).join("")}</select></label>
    </div>
    ${opts.lockWs ? `<p class="hint">This case is in ${esc(WS_LABEL[s.ws] || s.ws)}. It can link only to deals there.</p>` : ""}
    <div id="dp-company"></div><div id="dp-deal"></div>
    ${opts.warn ? `<p class="warnbox" role="status">${esc(opts.warn)}</p>` : ""}
    <div id="dp-confirm"></div>
    <p class="error" id="dp-err" role="alert"></p>
    ${opts.bare ? "" : `<p class="row"><button type="button" class="btn-p" id="dp-go">${esc(opts.submitLabel || "Link the deal")}</button> <button type="button" class="ghost" id="dp-cancel">Cancel</button></p>`}</div>`;

  q("#dp-ws").onchange = (e) => { s.ws = e.target.value; s.company = null; s.deals = []; s.dealId = ""; opts.onChange?.(s.ws, null); companyView(); };
  if (!opts.bare) {
    q("#dp-cancel").onclick = () => opts.onCancel?.();
    q("#dp-go").onclick = () => submit(false);
  }

  function companyView() {
    const box = q("#dp-company");
    if (s.company) {
      box.innerHTML = `<p class="picked">Company: <b>${esc(s.company.name)}</b> ${s.company.isNew ? '<span class="chip">New, created with the deal</span>' : ""} <button type="button" class="ghost" id="dp-chg">Change</button></p>`;
      q("#dp-chg").onclick = () => { s.company = null; s.deals = []; s.dealId = ""; opts.onChange?.(s.ws, null); companyView(); };
      dealView();
      return;
    }
    q("#dp-deal").innerHTML = "";
    box.innerHTML = `<label><span>Company in ${esc(WS_LABEL[s.ws] || s.ws)}</span><input id="dp-cq" type="search" placeholder="Search companies" autocomplete="off" value="${esc(opts.query || "")}" /></label>
      <div class="hits" id="dp-hits" role="listbox" aria-label="Companies"></div>
      <details><summary>Not listed? Create a new company</summary>
        <div class="grid2"><label><span>Name</span><input id="dp-cname" maxlength="200" value="${esc(opts.query || "")}" /></label><label><span>Domain (optional)</span><input id="dp-cdomain" placeholder="example.com" /></label></div>
        <button type="button" class="btn" id="dp-cnew">Use a new company</button></details>`;
    let timer = 0;
    const search = async () => {
      const hits = q("#dp-hits");
      if (!hits) return;
      try {
        const { companies } = await api(`/api/crm/${s.ws}/companies?q=${encodeURIComponent(q("#dp-cq").value.trim())}`);
        hits.innerHTML = companies.map((c) => `<button type="button" role="option" data-id="${esc(c.id)}" data-name="${esc(c.name)}">${esc(c.name)}${c.domain ? ` <span class="hint">${esc(c.domain)}</span>` : ""}</button>`).join("") || `<p class="hint">No match in ${esc(WS_LABEL[s.ws] || s.ws)}.</p>`;
        hits.querySelectorAll("button").forEach((b) => (b.onclick = () => setCompany({ id: b.dataset.id, name: b.dataset.name })));
      } catch (error) { say(error.message); }
    };
    q("#dp-cq").oninput = () => { clearTimeout(timer); timer = setTimeout(search, 250); };
    if (opts.query) search();
    q("#dp-cnew").onclick = () => {
      const name = q("#dp-cname").value.trim();
      if (name.length < 2) return say("Give the new company a name.");
      say("");
      s.company = { name, domain: q("#dp-cdomain").value.trim(), isNew: true };
      s.deals = [];
      opts.onChange?.(s.ws, s.company);
      companyView();
    };
  }

  async function setCompany(c, dealId = "") {
    s.company = c;
    s.dealId = dealId;
    s.deals = [];
    say("");
    opts.onChange?.(s.ws, c);
    companyView();
    try { s.deals = (await api(`/api/crm/${s.ws}/companies/${c.id}/opportunities`)).opportunities; } catch (error) { say(error.message); }
    dealView();
  }

  function dealView() {
    const box = q("#dp-deal");
    if (!box || !s.company) return;
    const existing = !s.company.isNew && s.deals.length;
    const value = s.dealId || (existing ? "" : "__new");
    box.innerHTML = `<label><span>Deal</span><select id="dp-pick">${existing ? `<option value="" ${value === "" ? "selected" : ""}>Choose a deal</option>${s.deals.map((d) => `<option value="${esc(d.id)}" ${d.id === value ? "selected" : ""}>${esc(d.name)} (${esc(stageLabel(d.stage))})</option>`).join("")}` : ""}<option value="__new" ${value === "__new" ? "selected" : ""}>New deal</option></select></label>
      <div id="dp-new" ${value === "__new" ? "" : "hidden"}><div class="grid2">
        <label><span>Deal name</span><input id="dp-name" maxlength="200" value="${esc(opts.dealName || s.company.name)}" /></label>
        <label><span>Stage</span><select id="dp-stage">${NEW_DEAL_STAGES.map((st) => `<option value="${st}" ${st === "SCREENING" ? "selected" : ""}>${esc(stageLabel(st))}</option>`).join("")}</select></label>
        <label><span>Amount (optional)</span><input id="dp-amount" inputmode="decimal" placeholder="90000" /></label>
        <label><span>Currency</span><input id="dp-cur" maxlength="3" placeholder="USD" /></label>
        <label><span>Close date (optional)</span><input id="dp-close" type="date" /></label></div></div>`;
    q("#dp-pick").onchange = (e) => { s.dealId = e.target.value === "__new" ? "" : e.target.value; q("#dp-new").hidden = e.target.value !== "__new"; };
  }

  async function submit(confirm) {
    say("");
    let body;
    try {
      body = pickerBody(s, { deal: q("#dp-pick")?.value, name: q("#dp-name")?.value, stage: q("#dp-stage")?.value, amount: q("#dp-amount")?.value.trim(), currency: q("#dp-cur")?.value.trim(), close: q("#dp-close")?.value });
    } catch (error) { return say(error.message); }
    q("#dp-go").disabled = true;
    q("#dp-confirm").innerHTML = "";
    try {
      await opts.onSubmit({ ...body, ...(confirm ? { confirm: true } : {}) });
    } catch (error) {
      q("#dp-go").disabled = false;
      if (error.status === 409 && error.body?.needs_confirm) {
        q("#dp-confirm").innerHTML = `<div class="warnbox" role="alert"><p><b>${esc(error.message)}</b></p><button type="button" class="btn" id="dp-yes">Replace the deal</button></div>`;
        q("#dp-yes").onclick = () => submit(true);
        return;
      }
      say(error.message);
    }
  }

  if (opts.preset?.company) setCompany(opts.preset.company, opts.preset.dealId || "");
  else companyView();

  const form = () => ({ deal: q("#dp-pick")?.value, name: q("#dp-name")?.value, stage: q("#dp-stage")?.value, amount: q("#dp-amount")?.value.trim(), currency: q("#dp-cur")?.value.trim(), close: q("#dp-close")?.value });
  /** The chosen company and deal as a request spec. Throws a plain message when something is missing. */
  return { value: () => dealSpec(s, form()), workspace: () => s.ws, company: () => s.company, deal: () => q("#dp-pick")?.value || "" };
}
