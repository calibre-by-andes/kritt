// Workshop controls on the live screen: open the Present window, Pause (freeze), Blank, choose the phase, Hide an item, and share
// a snapshot link after the workshop. The seller drives; the window plays back and never edits. State lives on the server in memory.
import { esc } from "/deals-util.js";
import { scalePhases } from "/phase-templates.js";

const PHASE_LABEL = { ...Object.fromEntries(scalePhases("workshop", 75).map((p) => [p.id, p.label])), all: "Whole case" };

/** The panel's markup from the server's panel payload. Pure. */
export function panelHtml(p, { error = "", sim = false } = {}) {
  if (!p) return "";
  const phaseOpts = [`<option value="clock" ${p.phase ? "" : "selected"}>Follow the clock (${esc(PHASE_LABEL[p.clock_phase] || p.clock_phase)})</option>`, ...p.phases.map((id) => `<option value="${esc(id)}" ${p.phase === id ? "selected" : ""}>${esc(PHASE_LABEL[id] || id)}</option>`), `<option value="all" ${p.phase === "all" ? "selected" : ""}>Whole case (all phases, gaps marked)</option>`].join("");
  const byPhase = p.phases.map((id) => ({ id, items: p.items.filter((i) => i.phase === id) })).filter((g) => g.items.length);
  const list = byPhase.length
    ? byPhase.map((g) => `<h4>${esc(PHASE_LABEL[g.id] || g.id)}</h4><ul class="pn-items">${g.items.map((i) => `<li class="${i.hidden ? "off" : ""}"><span>${esc(i.text)} <em class="hint">${i.state === "draft" ? "draft" : "confirmed"}</em></span><button type="button" class="ghost" data-${i.hidden ? "show" : "hide"}="${esc(i.id)}">${i.hidden ? "Show" : "Hide"}</button></li>`).join("")}</ul>`).join("")
    : '<p class="hint">Nothing to show yet. Items appear as the client confirms them or the case holds a draft.</p>';
  const snaps = (p.snapshots || []).map((x) => `<li><a href="${esc(x.path)}" target="_blank" rel="noopener">${esc(location.origin + x.path)}</a> <span class="hint">open until ${esc(String(x.expires_at).slice(0, 10))}</span> <button type="button" class="ghost" data-revoke="${esc(x.id)}">Revoke</button></li>`).join("");
  const share = sim ? "" : `<button type="button" id="pn-snap">Share a snapshot</button>`;
  const links = sim || !snaps ? "" : `<h4>Snapshot links</h4><ul class="pn-items">${snaps}</ul>`;
  const pausedNote = p.paused && p.paused_on
    ? `<p class="hint" role="status">The screen is paused on ${esc(PHASE_LABEL[p.paused_on] || p.paused_on)}.${p.phase_pending ? ` ${esc(PHASE_LABEL[p.phase_pending] || p.phase_pending)} shows when you resume.` : ""}</p>`
    : "";
  return `<div class="actions"><a class="btn-p btn" href="${esc(p.present_url)}" target="kritt-present" id="pn-open">Present</a>
      <button type="button" id="pn-pause" aria-pressed="${p.paused}">${p.paused ? "Resume" : "Pause"}</button>
      <button type="button" id="pn-blank" aria-pressed="${p.blank}">${p.blank ? "Show screen" : "Blank"}</button>
      <label class="f"><span>On screen</span> <select id="pn-phase">${phaseOpts}</select></label>${share}</div>
    ${pausedNote}${error ? `<p class="error" role="alert">${esc(error)}</p>` : ""}${links}${list}`;
}

/** Mounts the panel into `box` (a details body). `api` is the page's fetch helper. */
export function createPresentPanel({ api, id, box, sim }) {
  let panel = null, error = "";
  const draw = () => {
    box.innerHTML = panelHtml(panel, { error, sim });
    const act = (body) => async () => { try { error = ""; panel = await api(`/api/live/${id}/present/controls`, { method: "POST", body }); } catch (e) { error = e.message; } draw(); };
    box.querySelector("#pn-pause")?.addEventListener("click", () => act({ paused: !panel.paused })());
    box.querySelector("#pn-blank")?.addEventListener("click", () => act({ blank: !panel.blank })());
    box.querySelector("#pn-phase")?.addEventListener("change", (e) => act({ phase: e.target.value })());
    box.querySelectorAll("[data-hide]").forEach((b) => (b.onclick = act({ hide: b.dataset.hide })));
    box.querySelectorAll("[data-show]").forEach((b) => (b.onclick = act({ show: b.dataset.show })));
    box.querySelector("#pn-snap")?.addEventListener("click", async () => {
      try { await api(`/api/live/${id}/present/snapshot`, { method: "POST", body: {} }); await refresh(); return; } catch (e) { error = e.message; }
      draw();
    });
    box.querySelectorAll("[data-revoke]").forEach((b) => (b.onclick = async () => {
      try { await api(`/api/shares/${b.dataset.revoke}/revoke`, { method: "POST", body: {} }); await refresh(); return; } catch (e) { error = e.message; }
      draw();
    }));
  };
  const refresh = async () => { try { panel = await api(`/api/live/${id}/present/panel`); error = ""; } catch (e) { error = e.message; } draw(); };
  return { refresh };
}
