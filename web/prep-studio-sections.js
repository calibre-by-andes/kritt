// Prep Studio: the HTML of the editable sections of a case model. Every field carries a data attribute the editor listens for:
//   data-f="path"   one value (text, number or select)      data-l="path"  a list, one entry per line
//   data-pick="path" data-v="value"   a button group         data-add="kind", data-del="kind:index"  structure changes
import { esc } from "/deals-util.js";
import { CHECK_STATUS, STATUS_WORD, nextListHtml, scoreStrip } from "/case-view.js";
import { ASSET_KINDS, FACTORS, POWERS, SCORE_WORDS, STATUSES, VP_BOXES, listToLines, groupChecklist } from "/prep-studio-model.js";

const chips = (sources) => (sources && sources.length ? sources.map((s) => `<span class="src" title="Source">${esc(s)}</span>`).join("") : '<span class="src none">No source</span>');
const field = (label, path, value, attrs = "") => `<label class="f"><span>${esc(label)}</span><input data-f="${esc(path)}" value="${esc(value)}" dir="auto" ${attrs} /></label>`;
const area = (label, path, value, rows = 3) => `<label class="f"><span>${esc(label)}</span><textarea data-f="${esc(path)}" rows="${rows}" dir="auto">${esc(value)}</textarea></label>`;
const lines = (label, path, list, rows = 3) => `<label class="f"><span>${esc(label)} <small>one per line</small></span><textarea data-l="${esc(path)}" rows="${rows}" dir="auto">${esc(listToLines(list))}</textarea></label>`;
const del = (kind, i, label) => `<button type="button" class="ghost mini danger" data-del="${kind}:${i}" aria-label="Remove ${esc(label)}">Remove</button>`;

function attendees(kind, list, title) {
  const rows = list.map((a, i) => `<div class="pair"><input data-f="${kind}.${i}.name" value="${esc(a.name)}" placeholder="Name" aria-label="${esc(title)} name ${i + 1}" dir="auto" /><input data-f="${kind}.${i}.role" value="${esc(a.role)}" placeholder="Role" aria-label="${esc(title)} role ${i + 1}" dir="auto" />${del(kind, i, a.name || title)}</div>`).join("");
  return `<div><p class="lbl">${esc(title)}</p><div class="pairs">${rows || '<p class="hint">Nobody listed.</p>'}</div><button type="button" class="ghost mini" data-add="${kind}">Add person</button></div>`;
}

export function renderMeeting(m) {
  return `<section class="sec" id="meeting"><header><h2>Meeting</h2></header>
    <div class="cols">${area("Goal of the meeting", "goal", m.goal, 3)}${field("Slot length (minutes)", "slot_min", m.slot_min ?? "", 'type="number" min="5" max="480" inputmode="numeric"')}</div>
    <div class="cols">${attendees("our_attendees", m.our_attendees, "Our side")}${attendees("their_attendees", m.their_attendees, "Their side")}</div>
    ${m.summary ? `<p class="hint"><b>Summary.</b> ${esc(m.summary)}</p>` : ""}
  </section>`;
}

function stakeholder(s, i, open) {
  const power = `<div class="sg" role="group" aria-label="Roles of ${esc(s.name || "this stakeholder")}">${POWERS.map(([v, l]) => `<button type="button" data-toggle="stakeholders.${i}.powers" data-v="${v}" aria-pressed="${s.powers.includes(v)}">${esc(l)}</button>`).join("")}</div>`;
  const vp = `<div class="vp"><h3>ValuePrompter</h3><div class="vpg">${VP_BOXES.map(([k, label, isList]) =>
    isList ? lines(label, `stakeholders.${i}.vp.${k}`, s.vp[k], 3) : area(label, `stakeholders.${i}.vp.${k}`, s.vp[k], 3)).join("")}</div></div>`;
  return `<details class="sh" data-id="${esc(s.id)}" data-power="${esc(s.powers[0] || "")}" ${open ? "open" : ""}>
    <summary><b>${esc(s.name || "New stakeholder")}</b><span class="role">${esc(s.role)}</span>${s.powers.map((p) => `<span class="chip">${esc(POWERS.find((x) => x[0] === p)?.[1] || p)}</span>`).join("")}</summary>
    <div class="body">
      <div class="cols">${field("Name", `stakeholders.${i}.name`, s.name)}${field("Role", `stakeholders.${i}.role`, s.role)}</div>
      <p class="lbl">Roles <small>pick all that apply</small></p>${power}
      <div class="cols" style="margin-top:10px">
        ${lines("Cares about", `stakeholders.${i}.cares_about`, s.cares_about)}${area("Likely VisionMatch", `stakeholders.${i}.visionmatch`, s.visionmatch)}
        ${lines("Value drivers: business", `stakeholders.${i}.value_business`, s.value_business)}${lines("Value drivers: personal", `stakeholders.${i}.value_personal`, s.value_personal)}
        ${lines("Likely objections", `stakeholders.${i}.objections`, s.objections)}${area("How they talk (tone, technical depth)", `stakeholders.${i}.how_they_talk`, s.how_they_talk)}
        ${lines("Relationships to others", `stakeholders.${i}.relationships`, s.relationships)}
      </div>
      ${vp}
      <div class="row" style="margin-top:10px"><span class="lbl">Sources</span><span class="grow">${chips(s.sources)}</span>${del("stakeholders", i, s.name || "stakeholder")}</div>
    </div></details>`;
}

export function renderStakeholders(m, openIds) {
  const cards = m.stakeholders.map((s, i) => stakeholder(s, i, openIds.has(s.id))).join("");
  return `<section class="sec" id="stakeholders"><header><h2>Stakeholders <span class="hint num">${m.stakeholders.length}</span></h2><button type="button" class="ghost" data-add="stakeholders">Add stakeholder</button></header>
    ${cards || '<p class="hint">No stakeholders yet. Build the model from your files, or add one.</p>'}</section>`;
}

export function renderChecklist(m, meta, next = []) {
  const open = m.checklist.filter((c) => c.status !== "have").length;
  const counts = Object.entries(CHECK_STATUS).map(([k, v]) => `<span class="chip ${v}">${m.checklist.filter((c) => c.status === k).length} ${esc(STATUS_WORD[v])}</span>`).join(" ");
  const tackle = next.length ? `<div class="tackle-mini"><h3>Tackle next meeting</h3>${nextListHtml(next)}<p class="hint">From the business case. The questions below that are still open come from the model.</p></div>` : "";
  const groups = groupChecklist(m, meta).map((g) => `<div class="topic"><h3>${esc(g.topic)}</h3>${g.rows.map((r) => {
    const c = m.checklist[r.index];
    const seg = `<div class="sg" role="group" aria-label="${esc(r.label)}">${STATUSES.map(([v, l]) => `<button type="button" data-st="${v}" data-pick="checklist.${r.index}.status" data-v="${v}" aria-pressed="${c.status === v}">${esc(l)}</button>`).join("")}</div>`;
    return `<div class="qc" data-i="${r.index}"><div class="lab">${esc(r.label)}</div>${seg}
      <div class="detail"><input data-f="checklist.${r.index}.note" value="${esc(c.note)}" placeholder="What we know" aria-label="Note for ${esc(r.label)}" dir="auto" />
      <input class="q" data-f="checklist.${r.index}.question" value="${esc(c.question)}" placeholder="Question to close the gap" aria-label="Question for ${esc(r.label)}" dir="auto" ${c.status === "have" ? "hidden" : ""} />
      <div>${c.source ? chips([c.source]) : c.note ? chips([]) : ""}</div></div></div>`;
  }).join("")}</div>`).join("");
  return `<section class="sec" id="checklist"><header><h2>Qualified Prospect checklist</h2><span class="hint" id="gapcount">${open} gap${open === 1 ? "" : "s"} to close</span></header><p class="row">${counts}</p>${tackle}${groups}</section>`;
}

export function renderHardLines(m) {
  const rows = m.hard_lines.map((h, i) => `<div class="pair line"><div><input data-f="hard_lines.${i}.text" value="${esc(h.text)}" aria-label="Hard line ${i + 1}" dir="auto" />${chips(h.source ? [h.source] : [])}</div>${del("hard_lines", i, "hard line")}</div>`).join("");
  return `<section class="sec" id="hardlines"><header><h2>Hard lines <small class="hint">things never to say or do</small></h2><button type="button" class="ghost" data-add="hard_lines">Add hard line</button></header>
    <div class="pairs">${rows || '<p class="hint">None yet. Add what must never be said, such as names, prices or claims.</p>'}</div></section>`;
}

export function renderAssets(m) {
  const rows = m.assets.map((a, i) => `<div class="pair asset"><select data-f="assets.${i}.kind" aria-label="Asset type ${i + 1}">${ASSET_KINDS.map(([v, l]) => `<option value="${v}" ${a.kind === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
    <input data-f="assets.${i}.name" value="${esc(a.name)}" placeholder="Name" aria-label="Asset name ${i + 1}" dir="auto" /><div><input data-f="assets.${i}.note" value="${esc(a.note)}" placeholder="How to use it" aria-label="Asset note ${i + 1}" dir="auto" />${chips(a.source ? [a.source] : [])}</div>${del("assets", i, a.name || "asset")}</div>`).join("");
  return `<section class="sec" id="assets"><header><h2>Assets <small class="hint">demo surfaces, files to show, explainers</small></h2><button type="button" class="ghost" data-add="assets">Add asset</button></header>
    <div class="pairs assets">${rows || '<p class="hint">None yet.</p>'}</div></section>`;
}

/** The shared score strip, read from the model's scores (VisionMatch is the fit score). */
const stripOf = (m) => scoreStrip({ fit: m.scores.visionmatch.score, value: m.scores.value.score, power: m.scores.power.score, plan: m.scores.plan.score, weakest: m.weakest === "visionmatch" ? "fit" : m.weakest || "" });

/** The four Qualified Prospect factors scored 0 to 4, the weakest factor, the verdict, stop conditions and "verify before quoting" flags. */
export function renderQualification(m) {
  const weakest = FACTORS.find(([k]) => k === m.weakest);
  const rows = FACTORS.map(([k, label]) => {
    const f = m.scores[k];
    const seg = `<div class="sg" role="group" aria-label="${esc(label)} score">${SCORE_WORDS.map((w, n) => `<button type="button" data-num="1" data-pick="scores.${k}.score" data-v="${n}" aria-pressed="${f.score === n}" title="${esc(w)}">${n}</button>`).join("")}<button type="button" data-num="1" data-pick="scores.${k}.score" data-v="" aria-pressed="${f.score === null}" title="Not scored">&ndash;</button></div>`;
    return `<div class="qc fac${m.weakest === k ? " weakest" : ""}"><div class="lab">${esc(label)}${m.weakest === k ? ' <span class="chip warn">Weakest</span>' : ""}<div class="hint">${f.score === null ? "Not scored" : esc(SCORE_WORDS[f.score])}</div></div>${seg}
      <div class="detail"><textarea data-f="scores.${k}.reason" rows="2" placeholder="One line of reason" aria-label="Reason for ${esc(label)}" dir="auto">${esc(f.reason)}</textarea><div>${chips(f.source ? [f.source] : f.reason ? [] : [])}</div></div></div>`;
  }).join("");
  const stops = m.stop_conditions.map((h, i) => `<div class="pair line"><div><input data-f="stop_conditions.${i}.text" value="${esc(h.text)}" aria-label="Stop condition ${i + 1}" dir="auto" />${chips(h.source ? [h.source] : [])}</div>${del("stop_conditions", i, "stop condition")}</div>`).join("");
  const flags = m.verify_flags.map((h, i) => `<div class="pair line"><div class="stackf"><input data-f="verify_flags.${i}.text" value="${esc(h.text)}" placeholder="What to verify" aria-label="Verify ${i + 1}" dir="auto" /><input data-f="verify_flags.${i}.conflict" value="${esc(h.conflict)}" placeholder="What conflicts, and where" aria-label="Conflict ${i + 1}" dir="auto" />${chips(h.source ? [h.source] : [])}</div>${del("verify_flags", i, "flag")}</div>`).join("");
  return `<section class="sec" id="qualification"><header><h2>Qualification <small class="hint">0 nothing, 1 guess, 2 mentioned, 3 confirmed, 4 evidenced. Any factor at 0 sinks the deal.</small></h2></header>${stripOf(m)}${rows}
    <p class="verdict"><b>Weakest factor:</b> ${weakest ? `${esc(weakest[1])}, score ${m.scores[weakest[0]].score}` : "none scored yet"}</p>
    ${area("Verdict", "verdict", m.verdict, 2)}
    <h3 class="sub">Stop conditions <small class="hint">walk-away criteria, such as no sponsor by a date</small></h3>
    <div class="pairs">${stops || '<p class="hint">None yet.</p>'}</div><button type="button" class="ghost mini" data-add="stop_conditions">Add stop condition</button>
    <h3 class="sub">Verify before quoting <small class="hint">facts the sources disagree on or that are not confirmed</small></h3>
    <div class="pairs">${flags || '<p class="hint">Nothing flagged.</p>'}</div><button type="button" class="ghost mini" data-add="verify_flags">Add flag</button></section>`;
}
