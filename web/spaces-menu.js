// The one switcher in the top bar (workspace and space together), and the New space dialog. Loaded by nav.js once a signed-in page shows its bar.
// What it lists comes from /api/auth/me (the workspaces the person reaches) and /api/spaces (the spaces they can read); the model is in
// /switcher-model.js. Nothing here decides access: the server does (src/space-gate.ts). The words are in /spaces-text.js.
import { brandsFor, tr } from "/spaces-text.js";
import { destination, groupsFor, nextIndex, readSpace, resolveSelection, storeChoice, switcherHtml, wsName } from "/switcher-model.js";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const BRAND = (b) => (b === "neutral" ? tr("brandNeutral") : b.charAt(0).toUpperCase() + b.slice(1));
const ROLE = (r) => tr(r === "owner" ? "roleOwner" : r === "partner" ? "rolePartner" : r === "viewer" ? "roleViewer" : "roleAssociate");

/** The space the person last picked, kept in this browser only (a ?space= in the address wins). Pass the workspace to ignore a space of another one. */
export const currentSpace = (ws = "") => { try { return readSpace(localStorage, location.search, ws); } catch { return ""; } };

let loaded = null;
export const loadSpaces = (force = false) => {
  if (!loaded || force) loaded = fetch("/api/spaces", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return loaded;
};
let who = null;
const loadMe = () => (who ||= fetch("/api/auth/me", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).catch(() => null));

function ensureCss() {
  if (document.querySelector('link[href="/spaces.css"]')) return;
  const l = document.createElement("link");
  l.rel = "stylesheet";
  l.href = "/spaces.css";
  document.head.append(l);
}

/** Puts the control into one top bar, once. Safe to call again after the bar is drawn again. */
export async function mountSpaces(bar) {
  if (!bar || bar.querySelector("[data-spaces]")) return;
  const [me, data] = await Promise.all([loadMe(), loadSpaces()]);
  if (!bar.isConnected || bar.querySelector("[data-spaces]")) return;
  const groups = groupsFor({ crm: me?.adapters?.crm || [], spaces: data?.spaces || [] });
  if (!groups.length) return;
  const owner = Boolean(data?.owner);
  const ws = bar.dataset.currentWs || (() => { try { return localStorage.getItem("kritt.deals.ws") || ""; } catch { return ""; } })();
  const sel = resolveSelection(groups, ws, currentSpace(ws));
  ensureCss();
  const box = document.createElement("div");
  box.className = "spaces";
  box.dataset.spaces = "";
  box.innerHTML = switcherHtml({ groups, sel, owner, manage: owner || (data?.spaces || []).length > 0, t: tr, esc, brand: BRAND, role: ROLE });
  (bar.querySelector(".spacer") || bar.lastElementChild)?.before(box);
  wireMenu(box, sel);
}

function wireMenu(box, sel) {
  const btn = box.querySelector(".sp-btn");
  const menu = box.querySelector(".sp-menu");
  const items = () => [...menu.querySelectorAll('[role="menuitem"]')];
  const close = (back) => {
    if (menu.hidden) return;
    menu.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    if (back) btn.focus();
  };
  const open = (focusLast) => {
    menu.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    const list = items();
    const here = list.findIndex((el) => el.getAttribute("aria-current") === "true");
    (list[focusLast ? list.length - 1 : Math.max(here, 0)] || list[0])?.focus();
  };
  btn.addEventListener("click", () => (menu.hidden ? open(false) : close(true)));
  btn.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); open(e.key === "ArrowUp"); }
  });
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === "Tab") { close(false); return; }
    const list = items();
    const next = nextIndex(e.key, list.indexOf(document.activeElement), list.length);
    if (next >= 0) { e.preventDefault(); list[next].focus(); }
  });
  document.addEventListener("click", (e) => { if (!box.contains(e.target)) close(false); });
  box.addEventListener("focusout", (e) => { if (!menu.hidden && e.relatedTarget && !box.contains(e.relatedTarget)) close(false); });
  menu.addEventListener("click", (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (t?.closest("[data-new-space]")) { close(false); void openNewSpace(); return; }
    const pick = t?.closest("[data-ws-pick]");
    if (!pick) return;
    choose(pick.dataset.wsPick, pick.dataset.spacePick || "", sel);
    close(true);
  });
}

/** Sets the workspace and the space together, remembers both, and goes where the page's own rule says (see destination in /switcher-model.js). */
function choose(ws, space, sel) {
  storeChoice(localStorage, ws, space);
  const go = destination(location.pathname, location.search, ws, space);
  if (go === location.pathname + location.search) return;
  const stay = new CustomEvent("kritt:switch", { cancelable: true, detail: { workspace: ws, space } });
  if (!window.dispatchEvent(stay)) { storeChoice(localStorage, sel.workspace, sel.space); return; }
  location.assign(go);
}

/** The New space dialog: a name, a workspace and a brand the workspace allows. Owner only; the server refuses anyone else. */
export async function openNewSpace() {
  ensureCss();
  let crm = [];
  try { crm = (await (await fetch("/api/auth/me", { credentials: "same-origin" })).json()).adapters.crm || crm; } catch { /* the default stays */ }
  document.querySelector("#spaceDlg")?.remove();
  const dlg = document.createElement("dialog");
  dlg.id = "spaceDlg";
  dlg.setAttribute("aria-labelledby", "spaceDlgTitle");
  const brandOptions = (ws) => brandsFor(ws).map((b) => `<option value="${b}">${esc(BRAND(b))}</option>`).join("");
  dlg.innerHTML = `<form method="dialog" class="sp-form"><h2 id="spaceDlgTitle">${esc(tr("newSpace"))}</h2>
    <label><span>${esc(tr("name"))}</span><input name="name" required minlength="2" maxlength="60" autocomplete="off" /></label>
    <label><span>${esc(tr("workspace"))}</span><select name="workspace">${crm.map((w) => `<option value="${esc(w)}">${esc(wsName(w))}</option>`).join("")}</select></label>
    <label><span>${esc(tr("brand"))}</span><select name="brand">${brandOptions(crm[0])}</select><small>${esc(tr("brandHint"))}</small></label>
    <p class="error" role="alert" data-err></p>
    <div class="dlgfoot"><button type="button" class="btn-q" data-cancel>${esc(tr("cancel"))}</button><button type="submit" class="btn-p">${esc(tr("create"))}</button></div></form>`;
  document.body.append(dlg);
  const form = dlg.querySelector("form");
  const ws = form.elements.workspace;
  ws.addEventListener("change", () => { form.elements.brand.innerHTML = brandOptions(ws.value); });
  dlg.querySelector("[data-cancel]").onclick = () => dlg.close();
  dlg.addEventListener("close", () => dlg.remove());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = dlg.querySelector("[data-err]");
    err.textContent = "";
    try {
      const res = await fetch("/api/spaces", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: form.elements.name.value, workspace: ws.value, brand: form.elements.brand.value }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { err.textContent = body.error || res.statusText; return; }
      loaded = null;
      dlg.close();
      // On the spaces page only the hash changes, so the page is read again; from any other page it opens the new space.
      const onPage = location.pathname === "/spaces";
      location.assign(`/spaces#${body.id}`);
      if (onPage) location.reload();
    } catch { err.textContent = "Could not reach the server."; }
  });
  dlg.showModal();
  form.elements.name.focus();
}
