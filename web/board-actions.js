// What the board does with a deal: move it, rename it, create it, delete it. Every change shows on the card first, is written to Twenty
// through the Kritt routes, and is rolled back with a calm message if Twenty refuses. Move and delete offer a 10-second Undo.
// A delete waits out its Undo before the request goes to Twenty (Twenty soft-deletes, so the deal then sits in Twenty's trash).
import { api, stageLabel } from "/deals-util.js";
import { toast, confirmDelete, openDealMenu } from "/board-ui.js";

const root = (ws) => `/api/crm/${encodeURIComponent(ws)}/deals`;
const EMPTY_MEETINGS = { total: 0, kritt: 0, notes: 0, held: 0, sent: 0, unsent: 0, unheld: 0 };

/** st: the board state ({ ws, data, hidden, renaming }). draw() redraws, refresh() re-reads the board without a loading flash. */
export function makeBoardOps({ st, draw, refresh, stagesFor }) {
  const find = (id) => st.data?.deals.find((d) => d.id === id);
  const pending = new Map();

  /** Optimistic: the card moves now. If Twenty refuses it goes back. quiet skips the Undo toast (used by Undo itself). */
  async function move(id, stage, quiet = false) {
    const d = find(id);
    if (!d || d.stage === stage) return;
    const ws = st.ws;
    const from = d.stage;
    d.stage = stage;
    draw();
    try {
      await api(`${root(ws)}/${id}`, { method: "PATCH", body: { stage, confirm: true } });
    } catch (error) {
      d.stage = from;
      draw();
      toast(`Twenty did not accept that move, so "${d.name}" is back in ${stageLabel(from)}. ${error.message}`, { tone: "warn", ms: 9000 });
      return;
    }
    if (quiet) toast(`Moved "${d.name}" back to ${stageLabel(stage)}.`, { ms: 4000 });
    else toast(`Moved "${d.name}" to ${stageLabel(stage)}.`, { undo: () => move(id, from, true) });
  }

  function startRename(id) {
    st.renaming = id;
    draw();
  }

  /** Enter or blur in the title box. An empty or unchanged name is not written. */
  async function commitRename(id, value) {
    st.renaming = null;
    const d = find(id);
    const name = String(value || "").replace(/\s+/g, " ").trim();
    if (!d || !name || name === d.name) return draw();
    if (name.length < 2) { draw(); return toast("A deal name needs at least two characters.", { tone: "warn" }); }
    const was = d.name;
    d.name = name;
    draw();
    try {
      await api(`${root(st.ws)}/${id}/name`, { method: "PATCH", body: { name } });
    } catch (error) {
      d.name = was;
      draw();
      toast(`Twenty did not accept the new name, so the deal is still "${was}". ${error.message}`, { tone: "warn", ms: 9000 });
    }
  }

  function cancelRename() {
    st.renaming = null;
    draw();
  }

  /** The new-deal form submit. Throws on refusal so the form shows the message. */
  async function create(body) {
    const out = await api(root(st.ws), { method: "POST", body });
    const amount = body.amount ? Number(body.amount) : null;
    st.data.deals.push({
      id: out.id, name: out.name, stage: out.stage, company: out.company, amount: amount ? { micros: amount * 1e6, amount, currency: body.currency } : null, close_date: body.close_date || null,
      owner: null, crm_next: null, next_step: null, last_meeting: null, days_since_meeting: null, stale: false, meetings: { ...EMPTY_MEETINGS }, coverage: { topics: [], covered: 0, total: 0, gaps: false }, url: "",
    });
    st.form = null;
    draw();
    toast(`Created "${out.name}" in ${stageLabel(out.stage)}.${out.company_created ? ` ${out.company.name} is a new company in Twenty.` : ""}`, { ms: 5000 });
    refresh();
  }

  async function remove(id) {
    const d = find(id);
    if (!d || !(await confirmDelete(d.name))) return;
    const ws = st.ws;
    st.hidden.add(id);
    draw();
    const t = toast(`"${d.name}" is deleted. You can restore it in Twenty's trash.`, { undo: () => { pending.delete(id); st.hidden.delete(id); draw(); }, onExpire: () => commitDelete(id, d, ws) });
    pending.set(id, { ws, t });
  }

  async function commitDelete(id, d, ws) {
    pending.delete(id);
    try {
      await api(`${root(ws)}/${id}`, { method: "DELETE" });
      st.hidden.delete(id);
      if (st.ws === ws && st.data) st.data.deals = st.data.deals.filter((x) => x.id !== id);
      draw();
      refresh();
    } catch (error) {
      st.hidden.delete(id);
      draw();
      toast(`Twenty did not delete "${d.name}", so it is back on the board. ${error.message}`, { tone: "warn", ms: 9000 });
    }
  }

  /** The tab is closing or the page is leaving: send the deletes that are still in their Undo window, as the person asked. */
  function flushPending() {
    for (const [id, { ws, t }] of pending) {
      t.dismiss();
      fetch(`${root(ws)}/${id}`, { method: "DELETE", credentials: "same-origin", keepalive: true }).catch(() => {});
    }
    pending.clear();
  }

  function openMenu(id) {
    const d = find(id);
    if (!d) return;
    openDealMenu(d.name, {
      stages: stagesFor(d).map((s) => [s, stageLabel(s)]),
      current: d.stage,
      caseHref: `/case/${encodeURIComponent(st.ws)}/${encodeURIComponent(id)}`,
      twentyUrl: d.url,
      onMove: (stage) => move(id, stage),
      onRename: () => startRename(id),
      onDelete: () => remove(id),
    });
  }

  return { move, startRename, commitRename, cancelRename, create, remove, openMenu, flushPending };
}
