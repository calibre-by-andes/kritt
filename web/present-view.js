// The Present window and the snapshot page draw the same view: the room's projection of the case (src/case-present.ts).
// Pure, no DOM, so the tests can read the markup. The view carries its own words (labels, headings), already in the client's language.
// Nothing here has a button: the room reads, the seller drives, and only the recording confirms an item.

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const fill = (t, vars) => String(t || "").replace(/\{(\w+)\}/g, (w, k) => (k in vars ? vars[k] : w));

/** The brand of a view: a workspace id or "neutral", both set by the server. The wordmark is text, never an image and never client-supplied markup. */
const BRAND_ID = /^[a-z][a-z0-9-]{1,31}$/;
export const brandOf = (view) => (view && typeof view.brand === "string" && BRAND_ID.test(view.brand) ? view.brand : "");
const nameOf = (brand) => (brand && brand !== "neutral" ? brand.charAt(0).toUpperCase() + brand.slice(1) : "");

/** Sets `data-brand` on the page's <html>. Colours for a brand live in present.css; no web font and no third-party request. */
export function applyBrand(doc, view) {
  const brand = brandOf(view);
  const root = doc.documentElement;
  if (brand) root.dataset.brand = brand;
  else delete root.dataset.brand;
}

/** The brand name for a view, or "" when the view carries none (an unlinked board). */
export const brandName = (view) => nameOf(brandOf(view));

const wordmark = (view) => { const name = nameOf(brandOf(view)); return name ? `<span class="pr-wordmark">${esc(name)}</span>` : ""; };

function itemHtml(item, labels) {
  const facts = (item.facts || []).map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(f.value)}</dd></div>`).join("");
  const draft = item.state === "draft";
  return `<article class="pr-item ${draft ? "draft" : "confirmed"}" data-id="${esc(item.id)}"><p class="pr-text">${esc(item.text)}</p>${facts ? `<dl class="pr-facts">${facts}</dl>` : ""}${draft ? `<p class="pr-draft">${esc(labels.draft)}</p>` : ""}</article>`;
}

/** `n` numbers the section in the whole-case view (1 to 5, in phase order); a gap there reads "Not heard yet", never a blank. */
function sectionHtml(section, labels, withHeading, n = 0) {
  const groups = section.groups
    .map((g) => `<div class="pr-group">${g.title ? `<h3>${esc(g.title)}</h3>` : ""}${g.items.map((i) => itemHtml(i, labels)).join("")}</div>`)
    .join("");
  const empty = n ? `<p class="pr-gap" data-gap="1"><span class="pr-gap-mark" aria-hidden="true"></span>${esc(labels.gap || labels.nothing)}</p>` : `<p class="pr-empty">${esc(labels.nothing)}</p>`;
  const num = n ? `<span class="pr-num" aria-hidden="true">${n}</span>` : "";
  return `<section class="pr-section${n && !groups ? " is-gap" : ""}" data-phase="${esc(section.id)}">${withHeading ? `<h2>${num}${esc(section.heading)}</h2>` : ""}${groups || empty}</section>`;
}

/** The page body for a view. A blank view is a clean brand-coloured screen with only the wordmark. */
export function presentHtml(view) {
  if (!view) return "";
  const labels = view.labels || {};
  if (view.blank) return `<div class="pr-blank" aria-hidden="true">${wordmark(view)}</div>`;
  const step = view.phase ? `<span class="pr-step">${esc(fill(labels.phase, { n: view.phase.index + 1, m: view.phase.total }))}</span>` : "";
  const paused = view.paused ? `<span class="pr-paused" role="status">${esc(labels.paused)}</span>` : "";
  const live = view.mode === "live";
  const whole = Boolean(view.whole);
  const body = (view.sections || []).map((s, i) => sectionHtml(s, labels, true, whole ? i + 1 : 0)).join("") || `<p class="pr-empty">${esc(labels.nothing)}</p>`;
  const name = nameOf(brandOf(view));
  const foot = `<footer class="pr-foot">${name ? `<span class="pr-brandname">${esc(name)}</span>` : ""}${live ? "" : `<span>${esc(labels.footer)}</span>`}</footer>`;
  return `<div class="pr-top">${wordmark(view)}</div><header class="pr-head"><h1 class="pr-heard">${esc(labels.heard)}</h1>${step}${paused}</header><div class="pr-body${whole ? " pr-whole" : ""}">${body}</div>${foot}`;
}

/** The closed-link message, in the page's own words when there is a view, else English. */
export const closedHtml = (labels) => `<h1>${esc((labels && labels.closed) || "This link is closed")}</h1>`;
