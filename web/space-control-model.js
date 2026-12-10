// The owner-only space control on a deal: which spaces it lists and the select it draws. Pure strings, no browser.
// The server decides who may move a deal (the owner's own session only); this file only hides the control from everyone else.
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

/** The spaces a deal of this workspace can be put in: not archived, same workspace. Empty unless /api/spaces says the viewer is the platform owner. */
export function spaceChoices(data, ws) {
  if (!data || data.owner !== true || !Array.isArray(data.spaces)) return [];
  return data.spaces.filter((s) => s.workspace === ws && !s.archived).map((s) => ({ id: s.id, name: s.name }));
}

/** The select. `current` is the deal's space id; `none` adds an empty first option for a form that has not chosen yet. */
export function spaceSelectHtml(choices, current, { id, label, none }) {
  if (!choices.length) return "";
  const opts = (none ? `<option value=""${current ? "" : " selected"}>${esc(none)}</option>` : "") + choices.map((c) => `<option value="${esc(c.id)}"${c.id === current ? " selected" : ""}>${esc(c.name)}</option>`).join("");
  return `<label class="spacepick"><span>${esc(label)}</span><select id="${esc(id)}" name="space_id" aria-label="${esc(label)}">${opts}</select></label>`;
}
