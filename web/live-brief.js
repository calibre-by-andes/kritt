// "Who you're meeting" on the live screen: a collapsed panel, one card per attendee. Fetched when first opened; Refresh makes it again.
// Every line shows its sources as links; a fact we do not hold reads "unknown". The hypothesis line and a person's role, organisation and
// how-we-met can be edited in place: the hypothesis becomes the meeting goal, a person's fact is kept as the owner's correction (never sent to Twenty).
// The view is pure (it takes the words as an argument) so Node tests can import it.
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const safeHref = (h) => (typeof h === "string" && /^\/[^/\\]/.test(h) ? h : "");

const srcHtml = (sources, w) =>
  (sources || []).map((s) => {
    const label = s.kind === "owner" ? w.briefOwner : s.kind;
    const href = safeHref(s.href);
    return href ? `<a class="br-src" href="${esc(href)}">${esc(label)}</a>` : `<span class="br-src">${esc(label)}</span>`;
  }).join(" ");

const itemHtml = (it, w) => `<span class="${it.text === "unknown" ? "br-unk" : ""}">${esc(it.text === "unknown" ? w.briefUnknown : it.text)}</span> ${srcHtml(it.sources, w)}`;
const listHtml = (items, w) => `<ul>${(items || []).map((i) => `<li>${itemHtml(i, w)}</li>`).join("")}</ul>`;
const section = (title, body) => `<section class="br-sec"><h4>${esc(title)}</h4>${body}</section>`;

/** One editable fact: its words and sources, with an Edit button that the page wires. */
const factHtml = (label, field, it, w) => `<div class="br-fact" data-field="${esc(field)}"><span class="br-k">${esc(label)}</span> <span class="br-v">${itemHtml(it, w)}</span> <button type="button" class="ghost br-edit" data-field="${esc(field)}" aria-label="${esc(w.briefEdit)}: ${esc(label)}">${esc(w.briefEdit)}</button></div>`;

export function personHtml(p, w) {
  const li = p.who.linkedin.text !== "unknown" && /^https?:\/\//i.test(p.who.linkedin.text) ? `<div class="br-fact"><span class="br-k">${esc(w.briefLinkedin)}</span> <a href="${esc(p.who.linkedin.text)}" rel="noopener noreferrer" target="_blank">${esc(p.who.linkedin.text)}</a> ${srcHtml(p.who.linkedin.sources, w)}</div>` : "";
  return `<article class="br-card" data-ref="${esc(p.ref)}"><h3>${esc(p.name)}</h3>
    <p class="br-hyp" data-by="${esc(p.hypothesis.by)}"><span class="br-v">${esc(p.hypothesis.text)}</span> ${srcHtml(p.hypothesis.sources, w)} <button type="button" class="ghost br-edit-goal" aria-label="${esc(w.briefEdit)}">${esc(w.briefEdit)}</button></p>
    ${section(w.briefWho, `${factHtml(w.briefRole, "role", p.who.role, w)}${factHtml(w.briefOrg, "org", p.who.org, w)}${li}`)}
    ${section(w.briefHow, `${factHtml(w.briefSource, "first_touch", p.how_met.source, w)}${factHtml(w.briefIntro, "introduced_by", p.how_met.introduced_by, w)}${factHtml(w.briefDate, "met_on", p.how_met.date, w)}`)}
    ${section(w.briefKnow, `<h5>${esc(w.briefCommit)}</h5>${listHtml(p.know.commitments, w)}<h5>${esc(w.briefPriorities)}</h5>${listHtml(p.know.priorities, w)}<h5>${esc(w.briefRisks)}</h5>${listHtml(p.know.risks, w)}`)}
    ${section(w.briefRapport, listHtml(p.rapport, w))}
    ${section(w.briefLast, listHtml(p.last, w))}
    ${section(w.briefAsks, listHtml(p.asks, w))}
    ${section(w.briefAvoid, listHtml(p.avoid, w))}
  </article>`;
}

export const briefHtml = (b, w) => `<p class="br-acct"><strong>${esc(w.briefAccount)}:</strong> ${esc(b.account.line)}</p>${b.people.length ? b.people.map((p) => personHtml(p, w)).join("") : `<p class="hint">${esc(w.briefNoOne)}</p>`}`;

/** The panel: loads on first open, redraws after Refresh and after an edit. `api(path, {method, body})` is the page's fetch helper. */
export function mountBrief({ details, box, api, id, words }) {
  const w = words();
  let brief = null;
  const path = (tail) => `/api/live/${id}/brief${tail}`;
  const draw = () => {
    const hold = brief.fresh_in ? ` <span class="hint">${esc(String(w.briefFreshIn).replace("{n}", brief.fresh_in))}</span>` : "";
    box.innerHTML = `<p class="br-bar"><button type="button" class="ghost br-refresh">${esc(w.briefRefresh)}</button>${hold}</p>${briefHtml(brief, w)}`;
    box.querySelector(".br-refresh").onclick = () => load(true);
    box.querySelectorAll(".br-edit-goal").forEach((b) => (b.onclick = () => editGoal(b.closest(".br-hyp"))));
    box.querySelectorAll(".br-edit").forEach((b) => (b.onclick = () => editFact(b.closest(".br-card").dataset.ref, b.dataset.field, b.closest(".br-fact"))));
  };
  const run = async (fn) => {
    try { brief = await fn(); draw(); } catch (e) { box.innerHTML = `<p class="error" role="alert">${esc(e.message || w.err)}</p>`; }
  };
  const form = (host, value, hint, save) => {
    host.innerHTML = `<input class="br-in" type="text" maxlength="240" value="${esc(value)}" aria-label="${esc(w.briefEdit)}" /> <button type="button" class="btn-p br-save">${esc(w.briefSave)}</button> <button type="button" class="ghost br-cancel">${esc(w.briefCancel)}</button>${hint ? ` <span class="hint">${esc(hint)}</span>` : ""}`;
    const input = host.querySelector("input");
    input.focus();
    host.querySelector(".br-cancel").onclick = draw;
    host.querySelector(".br-save").onclick = () => save(input.value);
    input.onkeydown = (e) => { if (e.key === "Enter") save(input.value); if (e.key === "Escape") draw(); };
  };
  const editGoal = (host) => form(host, brief.goal.text || "", w.briefGoalHint, (v) => run(() => api(path("/goal"), { method: "PUT", body: { goal: v } })));
  const editFact = (ref, field, host) => {
    const p = brief.people.find((x) => x.ref === ref);
    const cur = { role: p.who.role, org: p.who.org, first_touch: p.how_met.source, introduced_by: p.how_met.introduced_by, met_on: p.how_met.date }[field];
    form(host, cur.text === "unknown" ? "" : cur.text, "", (v) => run(() => api(path("/person"), { method: "PUT", body: { person_ref: ref, field, value: v } })));
  };
  const load = (force) => { box.innerHTML = `<p class="hint">${esc(w.briefLoading)}</p>`; return run(() => api(path(force ? "/refresh" : ""), force ? { method: "POST" } : {})); };
  details.ontoggle = () => { if (details.open && !brief) load(false); };
  // After the counterparts change: make the open brief again at once (past the rebuild gap); a closed one loads fresh on its next opening.
  return { reload: () => { if (!details.open) { brief = null; return Promise.resolve(); } return load(false); } };
}
