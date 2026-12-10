// The one top bar for every signed-in Kritt page. Never loaded by client share pages, privacy, sign-in or demo pages.
// Pure string output (no DOM access at call time) so tests can import it in Node.
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
/** The display name of a workspace: its id with a capital letter. */
export const WS_LABEL = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k.charAt(0).toUpperCase() + k.slice(1) : undefined) });

// Who is signed in, remembered once per page so every topbar() call can show the user menu and the owner-only Admin link.
let who = { owner: false, pending: 0, name: "", proposals: 0, scoped: false };
export const setNavUser = (user, pending = 0) => { who = { ...who, owner: Boolean(user?.owner), scoped: Boolean(user?.scoped), pending: Number(pending) || 0, name: String(user?.name || user?.email || "") }; };
/** Bot proposals waiting for this person to lock or reject. Shown as a count on the Mandate link. */
export const setNavProposals = (count = 0) => { who = { ...who, proposals: Math.max(0, Number(count) || 0) }; };

// Every deal page lights Deals. Old names stay valid so callers do not break.
const ACTIVE = { cases: "deals", case: "deals", triage: "deals", live: "deals", prep: "deals", script: "deals", rehearse: "deals", station: "deals", boards: "deals", board: "deals" };

/**
 * @param {string} active  deals | sell | rota | mandate | account | admin (cases, triage, prep, station, boards and the like count as deals; anything else marks nothing)
 * @param {string} ws      current CRM workspace, used in the deal links
 * @param {string[]} workspaces  CRM workspaces switched on for this user. Empty: no deal pages, so no deal links.
 * @param {string} extra   page-specific HTML placed before the Ask button
 * @param {{ owner?: boolean, pending?: number, collapsible?: boolean, sticky?: boolean }} opts
 */
export function topbar(active, ws, workspaces = [], extra = "", opts = {}) {
  const { owner = who.owner, pending = who.pending, collapsible = false, sticky = true } = opts;
  const crm = workspaces.length > 0;
  const q = `?ws=${encodeURIComponent(ws || "")}`;
  const page = crm ? ACTIVE[active] || active : active === "boards" ? "boards" : ACTIVE[active] || active;
  const cur = (name) => (page === name ? ' aria-current="page"' : "");
  const link = (name, href, label) => `<a href="${escape(href)}"${cur(name)}>${label}</a>`;
  // A person who works inside spaces sees Deals only: What we sell, Rota and Mandate are the owner's.
  const links = (crm && who.scoped ? [link("deals", `/deals${q}`, "Deals")] : crm ? [link("deals", `/deals${q}`, "Deals"), link("sell", `/sell${q}`, "What we sell"), link("rota", `/rota${q}`, "Rota"), link("mandate", `/mandate${q}`, `Mandate${who.proposals ? ` <span class="navbadge" aria-label="${who.proposals} proposal${who.proposals === 1 ? "" : "s"} waiting">${who.proposals}</span>` : ""}`)] : [link("boards", "/#/", "Boards")]).join("");
  const primary = crm ? `<button type="button" class="btn-p lnk" data-add-meeting aria-haspopup="dialog">Add a meeting</button>` : "";
  const ask = crm ? `<button type="button" class="askbtn" data-ask aria-haspopup="dialog" aria-keyshortcuts="/" title="Ask Kritt about the records on this page (press /)">Ask <kbd>/</kbd></button>` : "";
  const badge = owner && pending ? ` <span class="navbadge" aria-label="${pending} waiting">${pending}</span>` : "";
  const menuCur = page === "account" || page === "admin";
  const userMenu = `<details class="usermenu" data-menu><summary class="btn-q"${menuCur ? ' aria-current="page"' : ""} aria-label="User menu">${escape(who.name ? who.name.split(/[\s@]/)[0] : "Account")}${badge}</summary>
      <div class="menu" role="menu"><a role="menuitem" href="/#/account"${cur("account")}>Account</a>${owner ? `<a role="menuitem" href="/#/admin"${cur("admin")}>Admin${badge}</a>` : ""}</div></details>`;
  const toggle = collapsible ? `<button type="button" class="navtoggle" aria-expanded="false" aria-controls="mainnav">Menu</button>` : "";
  return `<header class="bar topnav${collapsible ? " collapsible" : ""}${sticky ? "" : " nosticky"}" data-kritt-nav data-current-ws="${escape(ws || "")}">
    <a class="mark" href="/#/">Kritt</a>${toggle}
    <nav class="nav" id="mainnav" aria-label="Main">${links}</nav>
    <span class="spacer"></span>${extra}${ask}${primary}${userMenu}
  </header>`;
}

// One delegated listener covers every page and every re-render: the Menu button on collapsible bars.
if (typeof document !== "undefined" && !globalThis.__krittNavWired) {
  globalThis.__krittNavWired = true;
  document.addEventListener("click", (e) => {
    const t = e.target instanceof Element ? e.target.closest(".navtoggle") : null;
    if (!t) return;
    const bar = t.closest(".bar");
    const open = !bar.classList.contains("open");
    bar.classList.toggle("open", open);
    t.setAttribute("aria-expanded", String(open));
  });
}

// Menus (user menu, page More menus) close on an outside click or Escape.
if (typeof document !== "undefined" && !globalThis.__krittMenuWired) {
  globalThis.__krittMenuWired = true;
  const closeAll = (except) => document.querySelectorAll("details[data-menu][open]").forEach((d) => { if (d !== except) d.open = false; });
  document.addEventListener("click", (e) => closeAll(e.target instanceof Element ? e.target.closest("details[data-menu]") : null));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeAll(null); });
}

// What the page is showing, registered by each page and read by the Ask panel: window.kritt.setContext({ page, workspace, deal_id, ... }).
// The server turns these ids into compact records; nothing here is trusted as data.
if (typeof window !== "undefined" && !window.kritt?.setContext) {
  window.kritt = {
    context: { page: "unknown" },
    setContext(ctx) { this.context = { ...ctx }; window.dispatchEvent(new CustomEvent("kritt:context")); },
  };
}

// The Add a meeting dialog loads on first use, from the top-bar button, a More menu or the /deals?add=1 address. Any element with
// data-add-meeting opens it; data-deal and data-add-ws say which deal to start on, else the page's own deal (window.kritt.context) is used.
if (typeof document !== "undefined" && !globalThis.__krittAddWired) {
  globalThis.__krittAddWired = true;
  document.addEventListener("click", (e) => {
    const t = e.target instanceof Element ? e.target.closest("[data-add-meeting]") : null;
    if (!t) return;
    e.preventDefault();
    const c = window.kritt?.context || {};
    let ws = t.dataset.addWs || c.workspace || "";
    if (!ws) { try { ws = localStorage.getItem("kritt.deals.ws") || ""; } catch { /* storage can be blocked */ } }
    import("/add-meeting.js").then((m) => m.openAddMeeting({ ws, deal: t.dataset.deal ?? c.deal_id ?? "" })).catch(() => {});
  });
}

// The one workspace-and-space switcher in the bar: mounted once per bar for a signed-in page with a CRM workspace (a held person with no space gets no menu).
// The module checks nothing itself; /api/auth/me and /api/spaces answer for the person who is signed in.
if (typeof document !== "undefined" && !globalThis.__krittSpacesWired) {
  globalThis.__krittSpacesWired = true;
  const mount = () => {
    const bar = document.querySelector("[data-kritt-nav]");
    if (!bar || bar.dataset.spacesBusy || bar.querySelector("[data-spaces]")) return;
    bar.dataset.spacesBusy = "1";
    import("/spaces-menu.js").then((m) => m.mountSpaces(bar)).catch(() => {}).finally(() => { delete bar.dataset.spacesBusy; });
  };
  new MutationObserver(mount).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", mount);
}

// The Ask panel loads on first use, on every page that renders this bar (so never on share, privacy, sign-in or demo pages).
if (typeof document !== "undefined" && !globalThis.__krittAskWired) {
  globalThis.__krittAskWired = true;
  const openAsk = () => import("/ask.js").then((m) => m.toggleAsk()).catch(() => {});
  document.addEventListener("click", (e) => {
    if (e.target instanceof Element && e.target.closest("[data-ask]")) openAsk();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    const t = e.target;
    if (t instanceof Element && (t.closest("input, textarea, select, [contenteditable]") || t.closest("dialog[open]"))) return;
    if (!document.querySelector("[data-ask]")) return;
    e.preventDefault();
    openAsk();
  });
}
