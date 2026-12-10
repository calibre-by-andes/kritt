// Shared seller-only meeting helpers: strings, timer maths, meeting map strip and the Prep dialog.
// Used by station.js and app.js. Never imported by client.js. Every field read here is optional.
import { STR_RAW, fill, isLang, browserLang } from "/i18n.js";
import { topicState, orderedTopics, fmt, lengthMin, elapsedMs, boundaries, currentTopicIndex, behind, meetingStatus } from "/timer-math.js";
const make = (code) => {
  const raw = { ...STR_RAW.en, ...STR_RAW[code] };
  return { ...raw, covered: (n, m) => fill(raw.covered, { n, m }), checksOne: (n) => fill(raw.checksOne, { n }) };
};
export const STR = Object.fromEntries(Object.keys(STR_RAW).map((code) => [code, make(code)]));

export const langOf = (l) => (isLang(l) ? l : browserLang());
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export { topicState, orderedTopics, fmt, lengthMin, elapsedMs, boundaries, currentTopicIndex, behind, meetingStatus };
/** Remember how far the server clock is from this browser's, taken when a view arrives. */
export function noteServerClock(view) {
  const server = Date.parse(view?.server_now);
  if (view && Number.isFinite(server)) Object.defineProperty(view, "__skew", { value: server - Date.now(), configurable: true, writable: true });
  return view;
}
export const serverNow = (view) => Date.now() + (Number(view?.__skew) || 0);
export function injectStyles() {
  if (document.getElementById("prep-styles")) return;
  const s = document.createElement("style");
  s.id = "prep-styles";
  s.textContent = `
.mm{width:100%;box-sizing:border-box;--c-done:var(--done,oklch(0.72 0.15 150));--c-brass:var(--brass,#b8893a);--c-ink:var(--ink,#222);--c-dim:var(--ink-3,#777);--c-line:var(--line-2,#bbb);display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:8px 0}
.mm-strip{display:flex;gap:6px;flex:1 1 320px;min-width:0;overflow-x:auto}
.mm-seg{flex:1 1 0;min-width:84px;display:flex;flex-direction:column;gap:2px;padding:6px 8px;border-radius:8px;border:1px solid var(--c-line);background:transparent;color:var(--c-ink);text-align:left;cursor:pointer;font:inherit;font-size:12px;line-height:1.25}
.mm-seg b{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;gap:5px;align-items:center}
.mm-seg em{font-style:normal;overflow:hidden;text-overflow:ellipsis}
.mm-seg>span{font-family:var(--font-mono,ui-monospace,monospace);font-size:11px;color:var(--c-dim)}
.mm-seg.open{border-style:dotted;color:var(--c-dim)} .mm-seg.active{border-color:var(--c-brass);box-shadow:inset 0 0 0 1px var(--c-brass)}
.mm-seg.done{background:var(--c-done);border-color:var(--c-done);color:#06210f} .mm-seg.done span{color:#06210f}
.mm-seg:focus-visible{outline:2px solid var(--c-brass);outline-offset:2px}
.mm-count{font-family:var(--font-mono,ui-monospace,monospace);font-size:12px;color:var(--c-dim);white-space:nowrap}
.prepdlg{max-width:min(560px,calc(100vw - 24px));width:100%;background:var(--surface,#fff);color:var(--ink,#222);border:1px solid var(--line-2,#bbb);border-radius:12px;padding:16px}
.prepdlg::backdrop{background:rgba(0,0,0,.5)} .prepdlg h3{margin:0 0 8px;font-size:16px} .prepdlg .pd-row{margin:10px 0;display:grid;gap:6px;font-size:13px}
.prepdlg textarea{width:100%;min-height:110px;font:inherit;color:inherit;background:transparent;border:1px solid var(--line-2,#bbb);border-radius:8px;padding:8px}
.prepdlg .pd-msg{min-height:1.3em;font-size:13px;color:var(--brass,#a77a2a)} .prepdlg .pd-hint{font-size:12px;color:var(--ink-3,#777)}
.prepdlg menu{display:flex;gap:8px;justify-content:flex-end;padding:0;margin:12px 0 0;flex-wrap:wrap}
.prepdlg button{font:inherit;color:inherit;background:transparent;border:1px solid var(--line-2,#bbb);border-radius:8px;padding:6px 12px;cursor:pointer}
.prepdlg button:disabled{opacity:.5;cursor:default}
`;
  document.head.append(s);
}

/** Meeting map strip. Segments carry data-topic so the page can scroll to a card. */
export function mapHTML(view, lang) {
  const t = STR[lang];
  const topics = orderedTopics(view);
  if (!topics.length) return "";
  const doneN = topics.filter((x) => topicState(x) === "done").length;
  return `<div class="mm" role="group" aria-label="${esc(t.map)}"><div class="mm-strip">${topics.map((x) => {
    const st = topicState(x);
    return `<button type="button" class="mm-seg ${st}" data-topic="${esc(x.id)}" aria-label="${esc(x.title)}: ${esc(t[st])}"><b>${st === "done" ? "&#10003;" : ""}<em dir="auto">${esc(x.title)}</em></b><span dir="ltr">${x.have ?? 0}/${x.total ?? 0}</span></button>`;
  }).join("")}</div><span class="mm-count">${esc(t.covered(doneN, topics.length))}</span></div>`;
}

async function sendPrep(board, body, headers) {
  const res = await fetch(`/api/boards/${encodeURIComponent(board)}/prep`, { method: "POST", headers, body, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/** Prep dialog. onView(view) is called with the fresh station view after upload or delete. */
export function openPrepDialog({ board, lang, view, onView }) {
  injectStyles();
  const t = STR[lang];
  document.getElementById("prepDlg")?.remove();
  const dlg = document.createElement("dialog");
  dlg.id = "prepDlg";
  dlg.className = "prepdlg";
  const cur = view?.prep;
  dlg.innerHTML = `<h3>${esc(t.prep)}</h3>
    <div class="pd-row"><span>${esc(t.current)}</span><div id="pdCur">${cur ? `<b>${esc(cur.filename || "text")}</b> <button type="button" id="pdDel">${esc(t.del)}</button>` : esc(t.none)}</div></div>
    <label class="pd-row">${esc(t.file)}<input type="file" id="pdFile" accept=".pdf,.docx,.txt,.md" /></label>
    <label class="pd-row">${esc(t.orText)}<textarea id="pdText"></textarea></label>
    <p class="pd-hint">${esc(t.prepHint)}</p>
    <div class="pd-msg" id="pdMsg" role="status" aria-live="polite"></div>
    <menu><button type="button" id="pdClose">${esc(t.close)}</button><button type="button" id="pdGo">${esc(t.make)}</button></menu>`;
  document.body.append(dlg);
  const q = (id) => dlg.querySelector(id);
  const msg = (m) => { q("#pdMsg").textContent = m; };
  const busy = (on) => { for (const id of ["#pdGo", "#pdDel", "#pdFile", "#pdText"]) { const n = q(id); if (n) n.disabled = on; } };
  q("#pdClose").onclick = () => dlg.close();
  dlg.addEventListener("close", () => dlg.remove());
  q("#pdGo").onclick = async () => {
    const f = q("#pdFile").files[0];
    const text = q("#pdText").value.trim();
    if (!f && !text) return msg(t.pickFirst);
    busy(true);
    msg(t.reading);
    try {
      const data = f
        ? await sendPrep(board, f, { "content-type": "application/octet-stream", "x-filename": encodeURIComponent(f.name) })
        : await sendPrep(board, text, { "content-type": "text/plain; charset=utf-8" });
      if (data.view) onView?.(data.view);
      dlg.close();
    } catch (e) {
      busy(false);
      msg(`${t.failed}: ${e.message}`);
    }
  };
  const del = q("#pdDel");
  if (del) del.onclick = async () => {
    if (!confirm(t.confirmDel)) return;
    busy(true);
    try {
      const res = await fetch(`/api/boards/${encodeURIComponent(board)}/prep`, { method: "DELETE", credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const v = await fetch(`/api/boards/${encodeURIComponent(board)}/station`, { credentials: "same-origin" }).then((r) => r.json());
      onView?.(v);
      dlg.close();
    } catch (e) { busy(false); msg(`${t.failed}: ${e.message}`); }
  };
  dlg.showModal();
}
