// The Workstreams tab of the Case page, wired to the page: one click to confirm or dismiss a proposal, a status change in place, and one form to add
// or edit. The markup is in case-workstreams-model.js; the words are in src/i18n-account-work.ts. Every change reloads the list from the server.
import { api } from "/deals-util.js";
import { accountWords } from "/account-words.js";
import { workstreamsHtml, formHtml } from "/case-workstreams-model.js";

const base = (ws, id) => `/api/crm/${encodeURIComponent(ws)}/deals/${encodeURIComponent(id)}`;
export const loadWorkstreams = (ws, id) => api(`${base(ws, id)}/workstreams`);
const todayText = () => new Date().toISOString().slice(0, 10);

/** Draws the tab into `root` from `data` and wires it. `onChange` runs after a change, once the server has it. */
export function mountWorkstreams(root, { ws, id, data, onChange }) {
  const w = accountWords();
  root.innerHTML = workstreamsHtml(data, w, todayText());
  const fail = (m) => alert(m || w.err);
  const act = async (fn) => { try { await fn(); await onChange(); } catch (error) { fail(error.message); } };
  const host = root.querySelector("#ws-form-host");
  const openForm = (target, values, wid) => {
    target.innerHTML = formHtml(w, values, wid);
    const form = target.querySelector("form");
    form.querySelector("[data-ws-cancel]").onclick = () => { target.innerHTML = ""; };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form).entries());
      const err = form.querySelector("[data-ws-err]");
      err.textContent = "";
      try {
        await api(wid ? `${base(ws, id)}/workstreams/${encodeURIComponent(wid)}` : `${base(ws, id)}/workstreams`, { method: wid ? "PATCH" : "POST", body });
        await onChange();
      } catch (error) { err.textContent = error.message; }
    };
    form.querySelector("input")?.focus();
  };
  root.querySelector("[data-ws-add]")?.addEventListener("click", () => openForm(host, {}, ""));
  root.querySelectorAll("[data-ws-edit]").forEach((b) => (b.onclick = () => {
    const r = data.workstreams.find((x) => x.id === b.dataset.wsEdit);
    const li = b.closest("li");
    let slot = li.querySelector(".ws-edit");
    if (!slot) { slot = document.createElement("div"); slot.className = "ws-edit"; li.append(slot); }
    openForm(slot, r, r.id);
  }));
  root.querySelectorAll("[data-ws-status]").forEach((s) => (s.onchange = () => act(() => api(`${base(ws, id)}/workstreams/${encodeURIComponent(s.dataset.id)}`, { method: "PATCH", body: { status: s.value } }))));
  root.querySelectorAll("[data-prop-confirm]").forEach((b) => (b.onclick = () => { b.disabled = true; return act(() => api(`${base(ws, id)}/workstream-proposals/${encodeURIComponent(b.dataset.propConfirm)}/confirm`, { method: "POST", body: {} })); }));
  root.querySelectorAll("[data-prop-dismiss]").forEach((b) => (b.onclick = () => { b.disabled = true; return act(() => api(`${base(ws, id)}/workstream-proposals/${encodeURIComponent(b.dataset.propDismiss)}/dismiss`, { method: "POST", body: {} })); }));
}
