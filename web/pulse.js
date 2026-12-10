// The pulse bar on the live screen: where the meeting is against its plan, in a calm tone. Pure helpers (model and HTML strings),
// no DOM and no network, so Node tests import it. No warnings and no red: the bar is a quiet note, never an alarm.
// The planned phase is the one the clock is in. The detected phase is what the last few turns sound like (phase-detect.js).
import { FAMILY_LABELS } from "./phase-templates.js";

export const SIM_LINE_MS = 20000; // a practice meeting runs on simulated time: every line said moves the clock 20 seconds
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Simulated elapsed time of a practice meeting from the lines said so far. */
export const simulatedElapsedMs = (lines) => Math.max(0, Number(lines) || 0) * SIM_LINE_MS;

/**
 * Where the clock stands in the plan.
 * @param {{ id: string, label: string, family: string, minutes: number }[]} phases scaled phases
 * @param {number} elapsedMs
 * @returns {{ index: number, left_min: number, marker_pct: number, total_min: number, over: boolean }}
 */
export function pulseModel(phases, elapsedMs) {
  const total = phases.reduce((a, p) => a + p.minutes, 0) * 60000;
  const at = Math.max(0, Number(elapsedMs) || 0);
  let end = 0;
  let index = phases.length - 1;
  let leftMs = 0;
  for (let i = 0; i < phases.length; i += 1) {
    end += phases[i].minutes * 60000;
    if (at < end) {
      index = i;
      leftMs = end - at;
      break;
    }
  }
  const over = total > 0 && at >= total;
  return { index: phases.length ? index : -1, left_min: over ? 0 : Math.max(0, Math.ceil(leftMs / 60000)), marker_pct: total > 0 ? Math.min(100, (at / total) * 100) : 0, total_min: total / 60000, over };
}

/** The one calm line: minutes left in the planned phase, shown while the meeting runs and the phase has a minute or more to go. */
export function pulseNote(phases, model, running) {
  if (!running || !phases.length || model.over || model.index < 0 || model.left_min < 1) return "";
  return `${model.left_min} min left in ${phases[model.index].label.toLowerCase()}`;
}

/**
 * The bar. `detected` is a family or null. `running` false draws the plan with no note.
 * @param {{ phases: any[], elapsedMs: number, detected?: string | null, running?: boolean }} o
 */
export function pulseHtml({ phases, elapsedMs, detected = null, running = true }) {
  if (!phases.length) return "";
  const m = pulseModel(phases, elapsedMs);
  const total = phases.reduce((a, p) => a + p.minutes, 0);
  const segs = phases
    .map((p, i) => `<li class="pv-seg ${i === m.index ? "now" : i < m.index ? "past" : ""}" data-phase="${esc(p.id)}" style="flex:${p.minutes} 1 0" title="${esc(p.label)}, ${p.minutes} min"${i === m.index ? ' aria-current="step"' : ""}><span class="pv-name">${esc(p.label)}</span><span class="pv-min">${p.minutes}</span></li>`)
    .join("");
  const planned = phases[m.index];
  const sounds = detected ? `Sounds like ${FAMILY_LABELS[detected] || detected}` : "";
  const note = pulseNote(phases, m, running);
  const parts = [planned ? `<span class="pv-plan">Plan: <b>${esc(planned.label)}</b></span>` : "", sounds ? `<span class="pv-heard">${esc(sounds)}</span>` : "", note ? `<span class="pv-note">${esc(note)}</span>` : ""].filter(Boolean);
  return `<ol class="pv-bar" aria-label="Meeting plan, ${total} minutes">${segs}</ol><div class="pv-track" aria-hidden="true"><i style="left:${m.marker_pct.toFixed(1)}%"></i></div><p class="pv-line" role="status">${parts.join(" ")}</p>`;
}
