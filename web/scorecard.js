// The rehearsal scorecard as HTML. Shared by the rehearsal page and the live screen. Takes the scorecard the server stored.
import { esc } from "./live-view.js";
import { coverageState, pipsHtml, statusChip } from "./case-view.js";

/** One topic of the board, read in the shared vocabulary: a status chip and a 0 to 4 strip. */
const topicRow = (t) => {
  const { status, value } = coverageState(t.have, t.total);
  return `<li><span>${esc(t.title)}</span><span class="tk-r">${statusChip(status)} <span class="hint num">${t.have}/${t.total}</span></span>${pipsHtml(value)}</li>`;
};

export function scorecard(c) {
  if (c.autoplay_only) {
    return `<section class="score" aria-label="Scorecard"><h2>Scorecard <span class="chip auto">autoplay</span></h2><p>${esc(c.summary)}</p>
      <div class="tiles"><div><b>${c.autoplay_turns}</b><span>turns Kritt played</span></div><div><b>${c.checks_filled}/${c.checks_total}</b><span>checks filled on the board</span></div><div><b>${c.objections_raised}</b><span>objections the prospect raised</span></div></div>
      <h3>Qualification by topic</h3><ul class="tops">${c.topics.map(topicRow).join("")}</ul></section>`;
  }
  return `<section class="score" aria-label="Scorecard"><h2>Scorecard</h2>${c.autoplay ? `<p class="hint">${c.autoplay_turns} autoplay turn${c.autoplay_turns === 1 ? "" : "s"} are not scored as yours. The numbers below come from your own turns.</p>` : ""}${c.summary ? `<p>${esc(c.summary)}</p>` : ""}
    <div class="tiles"><div><b>${c.checks_filled}/${c.checks_total}</b><span>checks filled, ${c.checks_missed ?? c.checks_total - c.checks_filled} missed</span></div><div><b>${c.questions.asked}</b><span>questions asked (${c.questions.covered.length} of ${c.questions.recommended} recommended covered)</span></div>
      <div><b>${c.talk.seller_pct == null ? "–" : `${c.talk.seller_pct}%`}</b><span>you talked</span></div><div><b>${c.objections_handled}/${c.objections_raised}</b><span>objections handled</span></div><div><b>${c.hard_line_slips.length}</b><span>hard line slips</span></div></div>
    <h3>Qualification by topic</h3><ul class="tops">${c.topics.map(topicRow).join("")}</ul>
    ${c.objections.length ? `<h3>Objections</h3><ul>${c.objections.map((o) => `<li><b>${esc(o.stakeholder)}</b>: ${esc(o.text)} <span class="chip ${o.handled ? "ok" : "no"}">${o.handled === null ? "not judged" : o.handled ? "handled" : "not handled"}</span>${o.note ? ` <span class="hint">${esc(o.note)}</span>` : ""}</li>`).join("")}</ul>` : ""}
    ${c.hard_line_slips.length ? `<h3>Hard line slips</h3><ul>${c.hard_line_slips.map((s) => `<li>${esc(s.line)}<br><span class="hint">You said: ${esc(s.quote)}</span></li>`).join("")}</ul>` : ""}
    ${c.questions.missed.length ? `<details><summary class="hint">Recommended questions you did not ask (${c.questions.missed.length})</summary><ul>${c.questions.missed.map((m) => `<li>${esc(m.question)}</li>`).join("")}</ul></details>` : ""}
    <h3>Do differently next time</h3><ol>${c.do_differently.map((x) => `<li>${esc(x)}</li>`).join("")}</ol></section>`;
}
