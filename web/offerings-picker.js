// The "What we sell" picker on the Case view: which offerings are in play on this deal. None ticked means all of them.
import { esc, api } from "/deals-util.js";

/** The picker, or an empty string when the workspace has no profile with offerings yet. */
export function pickerHtml(d) {
  if (!d.offerings?.length) return "";
  const on = new Set(d.offering_ids || []);
  return `<section class="picker" id="offerPicker"><h2>What we sell on this deal</h2>
    <p class="hint">Tick the offerings in play. None ticked means all of them. The coach and the business case use only these.</p>
    <div class="picks">${d.offerings.map((o) => `<label class="check"><input type="checkbox" value="${esc(o.id)}"${on.has(o.id) ? " checked" : ""} /> ${esc(o.name || o.id)}</label>`).join("")}</div>
    <p class="hint" id="offerNote" role="status"></p></section>`;
}

export function wirePicker(root, ws, dealId) {
  const box = root.querySelector("#offerPicker");
  if (!box) return;
  box.addEventListener("change", async () => {
    const ids = [...box.querySelectorAll("input:checked")].map((i) => i.value);
    const note = box.querySelector("#offerNote");
    try {
      await api(`/api/deal-cases/${ws}/${dealId}/offerings`, { method: "PUT", body: { offering_ids: ids } });
      note.textContent = ids.length ? `${ids.length} in play.` : "All offerings in play.";
    } catch (error) {
      note.textContent = error.message;
    }
  });
}
