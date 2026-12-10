// /mandate, Shelf section: what bots use to make deliverables, grouped by deliverable type for one workspace.
// the owner curates: Mark standard, Retire, Restore. Bots add and edit; the page never edits text. Pure string output so tests can import it in Node.
// Everything a bot wrote goes through esc(). A link is shown only when it is an https URL.
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

export const KIND_LABEL = { skill: "Skill", template: "Template", example: "Example", email: "Email pattern", other: "Other" };
const when = (iso) => String(iso || "").slice(0, 10);
const safeLink = (url) => (/^https:\/\//i.test(String(url || "")) ? String(url) : "");

export function entryCard(e) {
  const retired = e.status === "retired";
  const link = safeLink(e.link);
  const buttons = retired
    ? `<button type="button" data-sres="${esc(e.id)}">Restore</button>`
    : `${e.standard ? "" : `<button type="button" class="btn-p" data-sstd="${esc(e.id)}">Mark standard</button>`}<button type="button" class="ghost" data-sret="${esc(e.id)}">Retire</button>`;
  return `<article class="scard shelf-entry${retired ? " retired" : ""}" id="shelf-${esc(e.id)}"><header><b>${esc(e.title)}</b><span class="chip neutral">${esc(KIND_LABEL[e.kind] || e.kind)}</span>${e.standard ? `<span class="chip confirmed">Standard</span>` : ""}${retired ? `<span class="chip unknown">Retired</span>` : ""}<span class="hint num">v${esc(e.version)}</span></header>
    <p class="when"><b>When to use:</b> ${esc(e.when_to_use)}</p>
    <p class="hint">Added by ${esc(e.added_by?.name || "a bot")} on ${esc(when(e.created_at))}${e.updated_at && e.updated_at !== e.created_at ? `, updated ${esc(when(e.updated_at))}` : ""}.${link ? ` <a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Open the linked file</a>` : ""}</p>
    ${e.body_bytes ? `<details class="shelf-body" data-shelf="${esc(e.id)}"><summary class="hint">Show the text (${Math.max(1, Math.round(e.body_bytes / 1024))} KB)</summary><pre class="shelfpre" data-shelf-text="${esc(e.id)}">Loading…</pre></details>` : ""}
    <div class="decide shelfbtns">${buttons}</div></article>`;
}

/** Entries as the list API returns them (already sorted: Standard, active, newest). Grouped by deliverable type, in first-seen order. */
export function shelfHtml(entries, wsLabel) {
  const groups = new Map();
  for (const e of entries) groups.set(e.deliverable_type, [...(groups.get(e.deliverable_type) || []), e]);
  const body = groups.size
    ? [...groups.entries()].map(([type, list]) => `<h3>${esc(type)} <span class="hint num">${list.length}</span></h3>${list.map(entryCard).join("")}`).join("")
    : `<div class="empty-state"><h3>Nothing on the shelf yet</h3><p>Bots add the skills, templates, examples and email patterns they use. They appear here for you to mark Standard.</p></div>`;
  return `<h2 id="shelf">Shelf <span class="chip neutral">${esc(wsLabel)}</span><span class="chip neutral num">${entries.filter((e) => e.status !== "retired").length}</span></h2>
    <p class="hint">What the bots use to make deliverables in this workspace. Bots bring it; you curate. One Standard per deliverable type and kind: marking a new one demotes the old. A bot that edits a Standard takes it off until you mark it again.</p>${body}`;
}
