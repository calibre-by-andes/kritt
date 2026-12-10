// Pure drawing helpers for the live meeting screen (/case/:ws/:deal/live). Strings in, strings out: no DOM, no network, so tests import it in Node.
import { DEAL_LEVELS, itemText, kpiText, nextList, nextListHtml, rowItems, scoreStrip, statusChip, tree } from "./case-view.js";
import { TYPE_LABEL as TYPE } from "./coach-core.js";
import { MEETING_TYPES, TYPE_LABELS } from "./phase-templates.js";
import { whoHtml } from "./live-voices.js";

export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const MARK_WORD = { confirmed: "Confirmed in this meeting", contradicted: "Contradicted", heard: "Heard, not confirmed" };

const chip = statusChip;
const markChip = (marks, id) => (marks[id] ? `<span class="mk ${esc(marks[id])}">${esc(MARK_WORD[marks[id]])}</span>` : "");

/** One known item: its status, its text and, when this meeting touched it, a mark. Unknown items are left out. */
function item(marks, b, text, label = "") {
  if (!b || b.status === "unknown" || !text) return "";
  const kpi = b.kpi && kpiText(b.kpi);
  return `<li class="it ${esc(b.status)}${marks[b.id] ? ` touched ${esc(marks[b.id])}` : ""}" data-id="${esc(b.id)}">${chip(b.status)}<div>${label ? `<span class="lb">${esc(label)}</span> ` : ""}<span class="tx">${esc(text)}</span>${kpi ? ` <span class="kpi">${esc(kpi)}</span>` : ""}${markChip(marks, b.id)}</div></li>`;
}

/** The business case, compact: objective, priorities with their challenge and initiative rows, then power and plan. Items this meeting touched carry a mark. */
export function caseTreeHtml(bc, marks = {}, titles = {}) {
  if (!bc) return `<p class="hint">No business case yet for this deal. Items appear here as the client confirms them.</p>`;
  const ob = bc.corporate_objective;
  const objective = ob.status === "unknown" ? `<p class="open hint">Corporate objective: not known yet.</p>` : `<ul class="its">${item(marks, ob, ob.text, "Objective")}</ul>`;
  const groups = tree(bc)
    .map(({ mcp, rows }) => {
      const head = mcp ? `<ul class="its">${item(marks, mcp, itemText(mcp), "Priority")}</ul>` : `<p class="hint">Rows not tied to a priority yet</p>`;
      const body = rows.map((r) => `<ul class="its">${item(marks, r.challenge, r.challenge.text, "Challenge")}${item(marks, r.initiative, r.initiative.name, "Initiative")}</ul>`).join("");
      return `<section class="grp">${head}${body}</section>`;
    })
    .join("");
  const sides = DEAL_LEVELS.map((lv) => {
    const rows = lv.rows.flatMap((row) => rowItems(bc, row).map((b) => item(marks, b, itemText(b), row.label)));
    const open = lv.rows.filter((row) => !rowItems(bc, row).some((b) => b.status !== "unknown")).length;
    return `<section class="grp"><h4>${esc(titles[lv.key] || lv.key)}</h4>${rows.join("") ? `<ul class="its">${rows.join("")}</ul>` : ""}${open ? `<p class="hint open">${open} still open</p>` : ""}</section>`;
  }).join("");
  return `${scoreStrip(bc.scores)}<section class="grp"><h4>${esc(titles.corporate_objective || "Corporate objective")}</h4>${objective}</section>${groups ? `<section class="grp"><h4>${esc(titles.mission_critical_priorities || "Priorities")}</h4>${groups}</section>` : ""}${sides}`;
}

/** What is still to ask: the case's "Tackle next meeting" list, the one source of open questions. */
export const tackleHtml = (tackle = []) => nextListHtml(nextList(tackle, 5));

/** The Say next card. `s` is a suggestion, `note` a message to show instead (off, throttled, no line yet). */
export function sayHtml(s, { busy = false, note = "", sendable = false, locked = false, phase = "" } = {}) {
  if (!s) return `<p class="hint">${busy ? "Thinking…" : esc(note || "Say next appears after the first lines of the meeting.")}</p>`;
  return `<div class="cl-head"><span class="chip">${esc(TYPE[s.type] || s.type)}</span>${phase ? `<span class="hint">${esc(phase)}</span>` : ""}${busy ? '<span class="hint">updating…</span>' : ""}</div>
    <p class="cl-say" dir="auto">${esc(s.say)}</p>${sendable ? `<p class="row"><button type="button" class="btn-p" id="say-send" ${locked ? "disabled" : ""}>Say this</button></p>` : ""}<p class="cl-why hint">${esc(s.why)}</p>
    ${sendable && s.alternatives.length ? '<p class="hint">Tap a line below to say it instead.</p>' : ""}<div class="cl-alts">${s.alternatives.map((a, i) => `<button type="button" class="ghost cl-alt" data-i="${i}" dir="auto" ${locked ? "disabled" : ""}>${esc(a)}</button>`).join("")}</div>`;
}

/** Today's script segment, when the deal has a script. */
export function segmentHtml(script, index) {
  const segs = script?.segments || [];
  if (!segs.length) return "";
  const s = segs[Math.max(0, Math.min(segs.length - 1, index))];
  const qs = s.questions.length ? `<ul>${s.questions.map((q) => `<li>${esc(q)}</li>`).join("")}</ul>` : s.lines.length ? `<ul>${s.lines.map((q) => `<li>${esc(q)}</li>`).join("")}</ul>` : "";
  return `<div class="seg"><p class="hint">Script, segment ${index + 1} of ${segs.length}${s.minutes ? `, ${esc(s.minutes)} min` : ""}</p><h4>${esc(s.title)}</h4>${s.topic ? `<p class="hint">${esc(s.topic)}</p>` : ""}${qs}
    <p class="row"><button type="button" class="ghost" id="segprev" ${index <= 0 ? "disabled" : ""}>Previous</button><button type="button" class="ghost" id="segnext" ${index >= segs.length - 1 ? "disabled" : ""}>Next</button></p></div>`;
}

export const lineHtml = (t) => `<div class="msg ${t.side === "seller" ? "seller" : "client"}${t.autoplay ? " autoplay" : ""}${t.typed ? " typed" : ""}"${t.typed ? ' data-typed="1"' : ""} dir="auto"><span class="who">${whoHtml(t)}${t.autoplay ? ' <span class="chip auto">autoplay</span>' : ""}</span><p>${esc(t.text)}</p></div>`;
/** A stretch nobody heard, drawn in the transcript where it happened. `text` is already worded in the reader's language. */
export const gapHtml = (g, text) => `<div class="msg gap" role="note" data-gap="${esc(g.id)}" data-reason="${esc(g.reason)}">${esc(text)}</div>`;

/**
 * The transcript, with a "not recorded" marker before the line each gap sits in front of (`before_id`), or at the end when it has none.
 * `gapText(gap)` words the marker.
 */
export function transcriptHtml(lines, gaps = [], gapText = () => "") {
  if (!lines.length && !gaps.length) return `<p class="hint">Nothing said yet.</p>`;
  const ids = new Set(lines.map((l) => l.id));
  const before = new Map();
  for (const g of gaps) {
    const key = g.before_id && ids.has(g.before_id) ? g.before_id : "";
    before.set(key, [...(before.get(key) || []), g]);
  }
  const marks = (key) => (before.get(key) || []).map((g) => gapHtml(g, gapText(g))).join("");
  return `${lines.map((l) => `${marks(l.id)}${lineHtml(l)}`).join("")}${marks("")}`;
}

const sumItem = (c) => `<li><b>${esc(c.level_title)}</b> ${esc(c.text)}${c.quote ? `<br><span class="q">${esc(c.speaker ? `${c.speaker}: ` : "")}${esc(c.quote)}</span>` : ""}</li>`;

const GOAL_WORDS = { goalShown: "Goal", goalMet: "Goal met", goalPartly: "Goal partly met", goalNotMet: "Goal not met", goalMetBy: "The line that met it", goalPartlyBy: "The closest line", goalByRule: "Judged by a plain word match, because the model was not used." };

/** The goal block of the summary: the goal the seller wrote, whether it was met, partly met or not, and the line that met it. Empty when no goal was written. */
export function goalResultHtml(goal, t = GOAL_WORDS) {
  if (!goal || !goal.text) return "";
  const w = { ...GOAL_WORDS, ...t };
  const label = goal.result === "met" ? w.goalMet : goal.result === "partly" ? w.goalPartly : w.goalNotMet;
  const by = goal.line ? `<p class="q"><span class="hint">${esc(goal.result === "met" ? w.goalMetBy : w.goalPartlyBy)}:</span> ${esc(goal.line)}</p>` : "";
  return `<div class="goalres" data-result="${esc(goal.result)}"><p><b>${esc(w.goalShown)}:</b> ${esc(goal.text)}</p><p><span class="chip ${goal.result === "met" ? "" : goal.result === "partly" ? "warn" : "neutral"}">${esc(label)}</span></p>${by}${goal.by === "rule" ? `<p class="hint">${esc(w.goalByRule)}</p>` : ""}</div>`;
}

/** The short end-of-meeting summary: the goal, confirmed, changed, next step, and what is still open. */
export function summaryHtml(sum, t = GOAL_WORDS) {
  if (!sum) return "";
  const open = sum.open.length ? `<h4>Still open</h4>${nextListHtml(sum.open)}` : "";
  return `<section class="sum" aria-label="Meeting summary"><h3>${sum.practice ? "Practice summary" : "Summary"}</h3>${sum.practice ? '<p class="hint">Practice only. Nothing here is saved to the case.</p>' : ""}
    ${sum.note ? `<p class="hint">${esc(sum.note)}</p>` : ""}
    ${goalResultHtml(sum.goal, t)}
    <h4>Confirmed (${sum.confirmed.length})</h4>${sum.confirmed.length ? `<ul>${sum.confirmed.map(sumItem).join("")}</ul>` : '<p class="hint">Nothing new confirmed.</p>'}
    <h4>Changed or hinted (${sum.changed.length})</h4>${sum.changed.length ? `<ul>${sum.changed.map((c) => `${sumItem(c).replace("</li>", ` ${statusChip(c.status)}</li>`)}`).join("")}</ul>` : '<p class="hint">Nothing changed.</p>'}
    <h4>Next step</h4><p>${sum.next_step ? esc(sum.next_step) : '<span class="hint">None agreed in this meeting.</span>'}</p>${open}</section>`;
}

const KIND_WORD = { role: "Role", mandate: "Mandate", priority: "Priority", timing: "Timing", sponsor: "Sponsor" };

/** What people said about themselves in the introductions, per speaker, in their own words. Empty when nothing was harvested. */
export function harvestHtml(items = []) {
  if (!items.length) return "";
  const by = new Map();
  for (const h of items) by.set(h.speaker, [...(by.get(h.speaker) || []), h]);
  const people = [...by.entries()].map(([who, list]) => `<li><b>${esc(who)}</b><ul>${list.map((h) => `<li><span class="lb">${esc(KIND_WORD[h.kind] || h.kind)}</span> ${esc(h.value)} <span class="mk">Confirmed in their words</span><br><span class="q">${esc(h.quote)}</span></li>`).join("")}</ul></li>`).join("");
  return `<section class="grp harvest" aria-label="Said in the introductions"><h4>Said in the introductions</h4><ul class="plain">${people}</ul></section>`;
}

/** The meeting type and slot length: a guess the seller changes in one click. `locked` once the meeting has ended. */
export function pulseControlsHtml({ type, slot, goal = "", locked = false, goalLabel = "Goal" }) {
  const slots = [...new Set([15, 20, 30, 45, 60, 90, slot])].sort((a, b) => a - b);
  return `<label class="f"><span>Meeting type</span> <select id="mtype" ${locked ? "disabled" : ""}>${MEETING_TYPES.map((t) => `<option value="${t}" ${t === type ? "selected" : ""}>${esc(TYPE_LABELS[t])}</option>`).join("")}</select></label>
    <label class="f"><span>Length</span> <select id="mslot" ${locked ? "disabled" : ""}>${slots.map((n) => `<option value="${n}" ${n === slot ? "selected" : ""}>${n} min</option>`).join("")}</select></label>
    <label class="f goalf"><span>${esc(goalLabel)}</span> <input id="mgoal" maxlength="240" value="${esc(goal || "")}" ${locked ? "disabled" : ""} /></label>`;
}
