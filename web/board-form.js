// The inline "new deal" form: deal name, company (pick one that exists or type a new one), optional amount and close date.
// The caller keeps the form state object `f` so a board redraw cannot lose what was typed. This file writes nothing itself:
// wireForm hands the request body to onSubmit, which throws a plain message to show under the form.
import { esc, api, stageLabel, WS_LABEL } from "/deals-util.js";
import { spaceSelectHtml } from "/space-control-model.js";

const CURRENCIES = ["USD", "EUR", "NOK", "GBP", "SEK", "DKK"];
export const blankForm = (stage, fixed, currency) => ({ stage, fixed, space: "", name: "", companyText: "", company: null, amount: "", currency: currency || "USD", close: "", err: "", busy: false, focused: false });

/** `spaces`: the spaces this deal can start in, passed only for the platform owner (see space-control-model.js); anyone else passes nothing and sees no choice. */
export function formHtml(f, ws, stages, spaces = []) {
  const id = `nd-${f.fixed ? f.stage : "head"}`;
  return `<form class="newdeal" data-newdeal aria-label="New deal in ${esc(WS_LABEL[ws] || ws)}" autocomplete="off">
    ${f.fixed ? "" : `<label>Stage<select name="stage">${stages.map((s) => `<option value="${esc(s)}" ${s === f.stage ? "selected" : ""}>${esc(stageLabel(s))}</option>`).join("")}</select></label>`}
    <label>Deal name<input name="name" maxlength="200" required value="${esc(f.name)}" placeholder="Northwind renewal 2027" /></label>
    <label>Company<input name="company" maxlength="200" role="combobox" aria-expanded="false" aria-controls="${id}-hits" value="${esc(f.companyText)}" placeholder="Search, or type a new company" /></label>
    <div class="nd-hits" id="${id}-hits" role="listbox" aria-label="Companies in ${esc(WS_LABEL[ws] || ws)}"></div>
    <p class="hint nd-co" role="status">${esc(coText(f))}</p>
    <div class="nd-row"><label>Amount, optional<input name="amount" inputmode="decimal" placeholder="90000" value="${esc(f.amount)}" /></label>
      <label>Currency<select name="currency">${CURRENCIES.map((c) => `<option ${c === f.currency ? "selected" : ""}>${c}</option>`).join("")}</select></label></div>
    <label>Close date, optional<input name="close" type="date" value="${esc(f.close)}" /></label>
    ${spaceSelectHtml(spaces, f.space, { id: `${id}-space`, label: "Space", none: "Default for the workspace" })}
    <p class="error" role="alert">${esc(f.err)}</p>
    <span class="nd-btns"><button type="submit" class="btn-p" ${f.busy ? "disabled" : ""}>Create deal</button><button type="button" class="btn" data-cancel>Cancel</button></span>
  </form>`;
}

const coText = (f) => (f.company ? `Company in Twenty: ${f.company.name}` : f.companyText.trim().length >= 2 ? `A company named "${f.companyText.trim()}" is matched in Twenty, or created if none exists.` : "");

/** opts: ws, onSubmit(body), onCancel(). Keeps `f` current as the person types. */
export function wireForm(root, f, opts) {
  const form = root.querySelector("[data-newdeal]");
  if (!form) return;
  const q = (n) => form.elements[n];
  const hits = form.querySelector(".nd-hits");
  const note = form.querySelector(".nd-co");
  for (const [n, k] of [["name", "name"], ["amount", "amount"], ["currency", "currency"], ["close", "close"], ["stage", "stage"], ["space_id", "space"]]) if (q(n)) q(n).oninput = () => { f[k] = q(n).value; };
  let timer = 0;
  const search = async () => {
    const text = q("company").value.trim();
    if (!text) { hits.innerHTML = ""; q("company").setAttribute("aria-expanded", "false"); return; }
    try {
      const { companies } = await api(`/api/crm/${encodeURIComponent(opts.ws)}/companies?q=${encodeURIComponent(text)}`);
      if (q("company").value.trim() !== text) return;
      hits.innerHTML = companies.slice(0, 6).map((c) => `<button type="button" role="option" data-id="${esc(c.id)}" data-name="${esc(c.name)}">${esc(c.name)}${c.domain ? ` <span class="hint">${esc(c.domain)}</span>` : ""}</button>`).join("");
      q("company").setAttribute("aria-expanded", String(companies.length > 0));
      hits.querySelectorAll("button").forEach((b) => (b.onclick = () => {
        f.company = { id: b.dataset.id, name: b.dataset.name };
        f.companyText = b.dataset.name;
        q("company").value = b.dataset.name;
        hits.innerHTML = "";
        note.textContent = coText(f);
      }));
    } catch { hits.innerHTML = ""; }
  };
  q("company").oninput = () => {
    f.companyText = q("company").value;
    f.company = null;
    note.textContent = coText(f);
    clearTimeout(timer);
    timer = setTimeout(search, 220);
  };
  form.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); opts.onCancel(); } });
  form.querySelector("[data-cancel]").onclick = () => opts.onCancel();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const name = f.name.trim();
    const companyText = f.companyText.trim();
    const err = form.querySelector(".error");
    if (name.length < 2) { err.textContent = "Give the deal a name."; q("name").focus(); return; }
    if (!f.company && companyText.length < 2) { err.textContent = "Pick a company or type a name for a new one."; q("company").focus(); return; }
    const body = { name, stage: f.stage, ...(f.company ? { company_id: f.company.id } : { company_name: companyText }), ...(f.amount.trim() ? { amount: f.amount.trim().replace(/\s/g, "").replace(",", "."), currency: f.currency } : {}), ...(f.close ? { close_date: f.close } : {}), ...(f.space ? { space_id: f.space } : {}) };
    f.busy = true;
    form.querySelector("[type=submit]").disabled = true;
    err.textContent = "";
    try {
      await opts.onSubmit(body);
    } catch (error) {
      f.busy = false;
      f.err = error.message;
      form.querySelector("[type=submit]").disabled = false;
      err.textContent = error.message;
    }
  };
  if (!f.focused) {
    f.focused = true;
    (f.name ? q("company") : q("name")).focus();
  }
}
