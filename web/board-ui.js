// Small pieces the board operations share: the toast with an Undo, the card actions dialog (stage menu for keyboard and phone)
// and the delete confirm. Everything lives on document.body, so a board redraw never wipes a toast or a dialog.
import { esc } from "/deals-util.js";

let host = null;
const toastHost = () => {
  if (host && host.isConnected) return host;
  host = document.createElement("div");
  host.className = "toasts";
  host.setAttribute("role", "region");
  host.setAttribute("aria-label", "Notices");
  document.body.append(host);
  return host;
};

/**
 * A calm notice. With `undo`, it stays `ms` (10 seconds) with an Undo button; when the time runs out `onExpire` runs.
 * Returns { flush, dismiss }: flush ends it now as if it had expired, dismiss removes it and runs nothing.
 */
export function toast(message, opts = {}) {
  const ms = opts.ms ?? (opts.undo ? 10000 : 6000);
  const el = document.createElement("div");
  el.className = `toast${opts.tone ? ` ${opts.tone}` : ""}`;
  el.setAttribute("role", opts.tone === "warn" ? "alert" : "status");
  el.innerHTML = `<span class="tt">${esc(message)}</span>${opts.undo ? `<button type="button" class="btn tiny" data-undo>Undo</button>` : ""}<button type="button" class="btn-q tiny" data-x aria-label="Dismiss">&#10005;</button><i class="tprog" style="animation-duration:${ms}ms"></i>`;
  toastHost().append(el);
  let over = false;
  const end = (fire) => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    el.remove();
    if (fire) opts.onExpire?.();
  };
  const timer = setTimeout(() => end(true), ms);
  el.querySelector("[data-x]").onclick = () => end(true);
  const undo = el.querySelector("[data-undo]");
  if (undo) undo.onclick = () => { end(false); opts.undo(); };
  return { flush: () => end(true), dismiss: () => end(false) };
}

function modal(html) {
  const dlg = document.createElement("dialog");
  dlg.className = "bops-dlg";
  dlg.innerHTML = html;
  document.body.append(dlg);
  dlg.addEventListener("close", () => dlg.remove());
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  dlg.showModal();
  return dlg;
}

/** The delete confirm. Resolves true only on the Delete button. */
export function confirmDelete(name) {
  return new Promise((resolve) => {
    const dlg = modal(`<form method="dialog"><h2>Delete this deal?</h2><p><b>${esc(name)}</b> moves to Twenty's trash. You can restore it in Twenty's trash.</p>
      <p class="hint">Kritt meetings on it are kept. They become unlinked from the deal. You can undo for 10 seconds.</p>
      <menu><button type="button" class="btn" data-no value="cancel" autofocus>Cancel</button><button type="button" class="btn clay" data-yes>Delete deal</button></menu></form>`);
    let yes = false;
    dlg.querySelector("[data-no]").onclick = () => dlg.close();
    dlg.querySelector("[data-yes]").onclick = () => { yes = true; dlg.close(); };
    dlg.addEventListener("close", () => resolve(yes));
  });
}

/**
 * The card actions: move to a stage, rename, open, delete. This is the keyboard and phone way to do what dragging does.
 * opts: stages [[value, label]], current, caseHref, twentyUrl, onMove(stage), onRename(), onDelete().
 */
export function openDealMenu(name, opts) {
  const dlg = modal(`<div class="dm"><h2>${esc(name)}</h2>
    <p class="hint" id="dm-l">Move to stage</p>
    <div class="dm-stages" role="group" aria-labelledby="dm-l">${opts.stages.map(([v, l]) => `<button type="button" class="btn${v === opts.current ? " on" : ""}" data-stage="${esc(v)}" ${v === opts.current ? 'aria-current="true" disabled' : ""}>${esc(l)}</button>`).join("")}</div>
    <div class="dm-list"><button type="button" class="btn-q" data-rename>Rename</button><a class="btn-q" href="${esc(opts.caseHref)}">Open the case</a>
      ${opts.twentyUrl ? `<a class="btn-q" href="${esc(opts.twentyUrl)}" target="_blank" rel="noopener">Open in Twenty</a>` : ""}
      <button type="button" class="btn-q danger" data-delete>Delete deal&hellip;</button></div>
    <menu><button type="button" class="btn" data-close>Close</button></menu></div>`);
  dlg.querySelector("[data-close]").onclick = () => dlg.close();
  dlg.querySelectorAll("[data-stage]").forEach((b) => (b.onclick = () => { dlg.close(); opts.onMove(b.dataset.stage); }));
  dlg.querySelector("[data-rename]").onclick = () => { dlg.close(); opts.onRename(); };
  dlg.querySelector("[data-delete]").onclick = () => { dlg.close(); opts.onDelete(); };
  return dlg;
}
