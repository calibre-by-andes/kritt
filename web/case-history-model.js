// The History tab of the Case page: one timeline of the account, newest first, one line each, filterable by kind. Strings in, strings out: no DOM and
// no imports, so tests import it in Node. `d` is GET /api/crm/:ws/deals/:id/history; `w` is the words (src/i18n-account-work.ts).
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fill = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (whole, key) => (key in vars ? String(vars[key]) : whole));
export const FILTERS = ["all", "meeting", "event", "workstream", "signal","research"];

/** A link only when it leads somewhere that belongs to this app or is https: a case path, an anchor on the page, or an https source. Anything else is plain text. */
export const safeHref = (href) => (typeof href === "string" && (/^\/case\/[\w-]+\/[\w-]+(\/live\?[\w=&-]+)?$/.test(href) || /^#[a-z]+$/.test(href) || /^https:\/\/\S+$/.test(href)) ? href : "");

const day = (at) => (typeof at === "string" && /^\d{4}-\d{2}-\d{2}/.test(at) ? at.slice(0, 10) : "");
const upper = (s) => (s ? `${s[0].toUpperCase()}${s.slice(1)}` : "");

/** Which entries a filter shows. An unknown filter shows all. */
export const filterEntries = (entries, filter) => (FILTERS.includes(filter) && filter !== "all" ? (entries || []).filter((e) => e.kind === filter) : entries || []);

const goalWord = (result, w) => (result === "met" ? w.goalMet : result === "partly" ? w.goalPartly : result === "not_met" ? w.goalNotMet : "");

/** The words of one entry. A meeting and a workstream change are built from their fields so they read in the page's language; a step keeps the words it was logged with. */
export function entryText(e, w) {
  if (e.kind === "meeting") {
    const type = w.histTypes?.[e.label] || String(e.label || "").replace(/_/g, " ");
    const goal = e.goal ? ` ${w.goalShown}: ${e.goal}.` : "";
    const result = goalWord(e.goal_result, w);
    return `${w.histMeeting} (${type}).${goal}${result ? ` ${result}${e.goal_line ? `: ${e.goal_line}` : "."}` : ""}`;
  }
  if (e.kind === "workstream") {
    if (e.label === "created") return `${w.histCreated}: ${e.title || ""}`;
    if (e.label === "status") return fill(w.histStatusMoved, { title: e.title || "", from: w.statuses?.[e.from_status] || e.from_status || "", to: w.statuses?.[e.to_status] || e.to_status || "" });
    return fill(w.histUpdated, { title: e.title || "" });
  }
  return e.text || upper(e.label);
}

const kindLabel = (k, w) => (k === "meeting" ? w.histMeetings : k === "event" ? w.histEvents : k === "workstream" ? w.histWorkstreams : k === "signal" ? (w.signals?.history ?? "Signals") : k === "research" ? (w.research?.history ?? "Research") : w.histAll);

/** One line: the day, what kind it is, the words, who made it, and a link to its source when it has one. */
export function entryHtml(e, w) {
  const href = safeHref(e.href);
  const text = esc(entryText(e, w));
  const body = href ? `<a href="${esc(href)}"${href.startsWith("https://") ? ' target="_blank" rel="noopener noreferrer"' : ""}>${text}</a>` : text;
  const mark = e.kind === "meeting" && e.goal_result ? ` <span class="chip ${e.goal_result === "met" ? "" : e.goal_result === "partly" ? "warn" : "neutral"}">${esc(goalWord(e.goal_result, w))}</span>` : "";
  return `<li class="hist-row" data-kind="${esc(e.kind)}"><span class="when num">${esc(day(e.at))}</span> <span class="chip neutral">${esc(e.kind === "event" ? upper(e.label) : e.kind === "meeting" ? w.histMeeting : kindLabel(e.kind,w))}</span> <span class="hist-text">${body}</span>${mark}${e.by ? ` <span class="hint">${esc(fill(w.histBy, { name: e.by }))}</span>` : ""}</li>`;
}

/** The filter chips: one button each, the chosen one pressed, with how many entries each holds. */
export function filtersHtml(entries, filter, w) {
  const n = (k) => filterEntries(entries, k).length;
  return `<div class="hist-filters" role="group" aria-label="${esc(w.histHeading)}">${FILTERS.map((k) => `<button type="button" class="${k === filter ? "btn-p" : "btn"} tiny" data-hist-filter="${k}" aria-pressed="${k === filter}">${esc(kindLabel(k, w))} <span class="num">${n(k)}</span></button>`).join(" ")}</div>`;
}

/** The whole tab. */
export function historyHtml(d, w, filter = "all") {
  const entries = d?.entries || [];
  const shown = filterEntries(entries, filter);
  const list = shown.length ? `<ol class="hist plain">${shown.map((e) => entryHtml(e, w)).join("")}</ol>` : `<p class="hint">${esc(w.histEmpty)}</p>`;
  return `<section class="msec hist-tab"><div class="sechead"><h2>${esc(w.histHeading)} <span class="hint num">${entries.length || ""}</span></h2></div>${entries.length ? filtersHtml(entries, filter, w) : ""}${list}</section>`;
}
