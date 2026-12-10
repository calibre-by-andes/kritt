// The History tab of the Case page, wired: it reads the account's timeline from the server and draws it, and the filter chips narrow it in the page.
// The markup and the words are in case-history-model.js; the data is GET /api/crm/:ws/deals/:id/history. Read-only: nothing here writes.
import { api } from "/deals-util.js";
import { accountWords } from "/account-words.js";
import { historyHtml } from "/case-history-model.js";

export const loadHistory = (ws, id) => api(`/api/crm/${encodeURIComponent(ws)}/deals/${encodeURIComponent(id)}/history`);

/** Draws the tab into `root` from `data`; a filter chip redraws it from the same data. */
export function mountHistory(root, { data, filter = "all" }) {
  const w = accountWords();
  root.innerHTML = historyHtml(data, w, filter);
  root.querySelectorAll("[data-hist-filter]").forEach((b) => (b.onclick = () => mountHistory(root, { data, filter: b.dataset.histFilter })));
}
