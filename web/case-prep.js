// The Prep tab: this deal's prep case, mounted from the same code the standalone prep pages use. Prep studio (files, stakeholder model,
// hard lines, assets, versions), then Script, then Practice. A deal with no prep case gets an empty state with Create prep.
// The three modules load the first time the tab opens, so the Case page stays light.
import { esc, api } from "/deals-util.js";
import { dossierHtml, wireDossier } from "/prep-dossier.js";
import { nextList } from "/case-view.js";

let onModel = null;

function emptyHtml() {
  return `<div class="empty-state"><h3>No prep for this deal yet</h3><p>Prep holds your files, the stakeholder model, hard lines and assets. Script and Practice build on it.</p>
    <p class="actions"><button type="button" class="btn-p" id="mkprep">Create prep</button></p><p class="error" id="mkerr" role="alert"></p></div>
    <section class="prepbox"><h3>Or start from what you have</h3>${dossierHtml("caseDossier")}</section>`;
}

/** ctx: { ws, id (deal), list, me, d (deal case data), run (rehearsal to replay), refresh(preferCaseId), prefer(caseId) }. */
export async function mountPrepTab(root, ctx) {
  const cases = ctx.d.prep_cases;
  if (!cases.length) {
    root.innerHTML = emptyHtml();
    root.querySelector("#mkprep").onclick = async () => {
      try {
        ctx.refresh((await api("/api/cases", { method: "POST", body: { workspace: ctx.ws, opportunity_id: ctx.id } })).case.id);
      } catch (error) {
        root.querySelector("#mkerr").textContent = error.message;
      }
    };
    wireDossier(root.querySelector("#caseDossier"), { ws: ctx.ws, deal: ctx.id, onDone: () => ctx.refresh() });
    return;
  }
  const pick = cases.length > 1
    ? `<label class="check">Prep case <select id="prepPick">${cases.map((c) => `<option value="${esc(c.id)}">${esc(c.title)}</option>`).join("")}</select></label>`
    : "";
  root.innerHTML = `<div class="prepbar">${pick}<button type="button" class="btn-q" id="newprep">New prep case</button><span class="error" id="mkerr" role="alert"></span></div>
    <section class="prephost ps" id="prepStudio" aria-label="Prep studio"></section>
    <section class="prephost ps" id="prepScript" aria-label="Script"></section>
    <section class="prephost ps" id="prepPractice" aria-label="Practice"></section>`;
  const q = (s) => root.querySelector(s);
  const [studio, script, rehearse] = await Promise.all([import("/prep-studio.js"), import("/script.js"), import("/rehearse.js")]);
  const base = { ws: ctx.ws, list: ctx.list, me: ctx.me, next: nextList(ctx.d.business_case?.case) };
  const show = (id, run) => {
    studio.mountPrepStudio(q("#prepStudio"), { ...base, id, dealId: ctx.id });
    script.mountScript(q("#prepScript"), { ...base, id });
    rehearse.mountRehearse(q("#prepPractice"), { ...base, id, run, dealId: ctx.id });
    if (onModel) document.removeEventListener("kritt:prep-model", onModel);
    onModel = () => { script.refreshScript(); rehearse.refreshRehearse(); };
    document.addEventListener("kritt:prep-model", onModel);
  };
  show(cases[0].id, ctx.run);
  const sel = q("#prepPick");
  if (sel) sel.onchange = () => { ctx.prefer(sel.value); show(sel.value); };
  q("#newprep").onclick = async () => {
    try {
      ctx.refresh((await api("/api/cases", { method: "POST", body: { workspace: ctx.ws, opportunity_id: ctx.id } })).case.id);
    } catch (error) {
      q("#mkerr").textContent = error.message;
    }
  };
}

/** The stakeholders of this deal's prep case (the newest), or [] when there is none or it has no model yet. */
export async function prepStakeholders(d) {
  const c = d.prep_cases[0];
  if (!c) return [];
  try {
    return (await api(`/api/cases/${c.id}`)).model?.model?.stakeholders || [];
  } catch {
    return [];
  }
}
