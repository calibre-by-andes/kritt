// The owner-only "Space" select on the deal page. Shown only when /api/spaces says the viewer is the platform owner; a change calls
// POST /api/crm/:ws/deals/:id/space, which the server allows for the owner's own browser session only.
import { api } from "/deals-util.js";
import { loadSpaces } from "/spaces-menu.js";
import { spaceChoices, spaceSelectHtml } from "/space-control-model.js";

export async function mountSpace(host, { ws, id, current, onMoved }) {
  if (!host) return;
  const choices = spaceChoices(await loadSpaces(), ws);
  if (!choices.length || !host.isConnected) return;
  // A deal in an archived space, or one with no space, matches no option: show a prompt instead of the first space.
  const known = choices.some((c) => c.id === current);
  host.innerHTML = `${spaceSelectHtml(choices, known ? current : "", { id: "deal-space", label: "Space", ...(known ? {} : { none: "Choose a space" }) })} <span class="hint" id="deal-space-note" role="status"></span>`;
  host.hidden = false;
  const sel = host.querySelector("#deal-space");
  const note = host.querySelector("#deal-space-note");
  sel.onchange = async () => {
    if (!sel.value) return;
    sel.disabled = true;
    note.textContent = "Moving the deal with its meetings and cases…";
    try {
      await api(`/api/crm/${encodeURIComponent(ws)}/deals/${encodeURIComponent(id)}/space`, { method: "POST", body: { space_id: sel.value } });
      onMoved?.();
    } catch (error) {
      sel.value = known ? current : "";
      sel.disabled = false;
      note.textContent = error.message;
    }
  };
}
