// What the old deal page showed, now parts of the Case: next steps, Twenty notes and the stage control.
// All of it comes from /api/crm/:ws/deals/:id (Twenty). Stage changes ask first and write to Twenty only on confirm.
import { esc, api, stageLabel, dayText } from "/deals-util.js";

export function nextStepsHtml(d) {
  const n = d.next_steps;
  const latest = n.latest ? `<p><b>${esc(n.latest.text)}</b></p><p class="hint">${esc([n.latest.owner && `Owner ${n.latest.owner}`, n.latest.by && `by ${n.latest.by}`, n.latest.date && `from ${dayText(n.latest.date)}`, n.latest.source === "kritt" ? "latest Kritt board" : "Twenty note"].filter(Boolean).join(" · "))}</p>` : '<p class="hint">No next step recorded in a meeting.</p>';
  const crm = n.crm ? `<p><b>${esc(n.crm)}</b> <span class="hint">CRM next step</span></p>` : '<p class="hint">Twenty has no next-step field on this deal.</p>';
  return `<section class="side-sec" id="lv-next"><h2>Next steps</h2>${latest}${crm}</section>`;
}

/** Twenty notes that belong to a meeting of this deal. */
export function noteTimelineHtml(notes) {
  const rows = notes.map((e) => `<li class="tl note"><div class="when num">${esc(dayText(e.date))}</div><div><p><b>Meeting ${e.no}</b> ${esc(e.title)} <span class="chip">Twenty note</span></p>
      ${e.excerpt.map((l) => `<p class="hint">${esc(l)}</p>`).join("")}<p><a href="${esc(e.url)}" target="_blank" rel="noopener">Open in Twenty</a></p></div></li>`).join("");
  return rows ? `<section class="msec"><h2>Notes in Twenty <span class="hint num">${notes.length}</span></h2><ol class="tls">${rows}</ol></section>` : "";
}

export function companyNotesHtml(d) {
  if (!d.company_notes?.length) return "";
  const rows = d.company_notes.map((n) => `<li class="tl note"><div class="when num">${esc(dayText(n.date))}</div><div><p>${esc(n.title)} <span class="chip">Company note</span></p>${n.excerpt.map((l) => `<p class="hint">${esc(l)}</p>`).join("")}<p><a href="${esc(n.url)}" target="_blank" rel="noopener">Open in Twenty</a></p></div></li>`).join("");
  return `<details class="cnotes"><summary>Other notes on ${esc(d.company?.name || "the company")}, not linked to a deal <span class="hint num">${d.company_notes.length}</span></summary><ol class="tls">${rows}</ol></details>`;
}

/** The stage select, or the stage as a chip when Twenty did not answer. */
export function stageHtml(crm, fallback) {
  const dl = crm?.deal;
  if (!dl?.stages) return `<span class="chip">${esc(stageLabel(fallback))}</span>`;
  return `<label class="stage"><span class="sr">Stage</span><select id="stage" aria-label="Stage">${dl.stages.map((s) => `<option value="${esc(s)}" ${s === dl.stage ? "selected" : ""}>${esc(stageLabel(s))}</option>`).join("")}${dl.stage ? "" : `<option value="" selected>No stage</option>`}</select></label>`;
}

export const stageDialogHtml = `<dialog id="confirm"><form method="dialog"><p id="confirmtext"></p><menu><button value="cancel" class="ghost">Cancel</button><button value="ok" class="btn-p" id="confirmgo">Change stage</button></menu></form></dialog>`;

/** Wire the stage select: ask first, write to Twenty on confirm, then call onChanged. */
export function wireStage(root, { ws, id, crm, onChanged }) {
  const sel = root.querySelector("#stage");
  if (!sel) return;
  const current = crm.deal.stage || "";
  sel.onchange = (e) => {
    const to = e.target.value;
    const dlg = root.querySelector("#confirm");
    root.querySelector("#confirmtext").textContent = `Move this deal from ${stageLabel(current)} to ${stageLabel(to)}? This is written to Twenty.`;
    dlg.returnValue = "";
    dlg.onclose = async () => {
      if (dlg.returnValue !== "ok") { e.target.value = current; return; }
      try {
        await api(`/api/crm/${ws}/deals/${id}`, { method: "PATCH", body: { stage: to, confirm: true } });
        onChanged();
      } catch (error) {
        e.target.value = current;
        root.querySelector("#stageerr").textContent = error.message;
      }
    };
    dlg.showModal();
  };
}
