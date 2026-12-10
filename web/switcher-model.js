// The one workspace-and-space switcher in the top bar: what it lists, what it is called, where a pick goes and what a pick remembers.
// Pure functions with no imports and no DOM, so tests run them in Node. The words come in through `t`; the markup is in /spaces-menu.js.
/** The display name of a workspace: its id with a capital letter. */
export const WS_NAME = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k.charAt(0).toUpperCase() + k.slice(1) : undefined) });
export const wsName = (w) => WS_NAME[w] || String(w ?? "");

const WS_KEY = "kritt.deals.ws";
const SPACE_KEY = "kritt.space";
const SPACE_WS_KEY = "kritt.space.ws";

/**
 * The workspaces the person reaches, each with its readable, non-archived spaces. `crm` is /api/auth/me adapters.crm (already narrowed to the
 * person's workspaces by the server); `spaces` is /api/spaces. A workspace with no CRM switched on never shows, and neither does a person with none.
 */
export function groupsFor({ crm = [], spaces = [] } = {}) {
  return crm.map((workspace) => ({ workspace, spaces: spaces.filter((s) => s.workspace === workspace && !s.archived) }));
}

/** A selection always belongs to one workspace. A workspace the person cannot reach falls back to their first; a space outside it becomes "all of it". */
export function resolveSelection(groups, ws, space = "") {
  const group = groups.find((g) => g.workspace === ws) || groups[0];
  if (!group) return { workspace: "", space: "" };
  return { workspace: group.workspace, space: group.spaces.some((s) => s.id === space) ? space : "" };
}

/** What the button says: the workspace alone, or the space with its workspace as a muted suffix. */
export function labelFor(groups, sel) {
  const group = groups.find((g) => g.workspace === sel.workspace);
  const space = group?.spaces.find((s) => s.id === sel.space);
  return space ? { name: space.name, suffix: wsName(sel.workspace) } : { name: wsName(sel.workspace), suffix: "" };
}

const ownPage = (pathname) => pathname.replace(/\/+$/, "") || "/";
const WORKSPACE_PAGES = new Set(["/sell", "/rota", "/mandate"]);

/**
 * Where a pick goes. The deal board keeps its other parameters (view) and takes ?ws= and ?space=. What we sell, Rota and Mandate follow the workspace and
 * ignore the space. Prep pages go to the prep list of the workspace. Every other page (a case, a live meeting, spaces, account, boards) opens the board.
 */
export function destination(pathname, search, ws, space = "") {
  const path = ownPage(pathname);
  const w = encodeURIComponent(ws);
  if (WORKSPACE_PAGES.has(path)) return `${path}?ws=${w}`;
  if (path === "/prep" || path.startsWith("/prep/") || path === "/script" || path.startsWith("/script/") || path === "/rehearse" || path.startsWith("/rehearse/")) return `/prep?ws=${w}`;
  const params = new URLSearchParams(path === "/deals" ? search : "");
  params.set("ws", ws);
  if (space) params.set("space", space);
  else params.delete("space");
  return `/deals?${params}`;
}

/** Remember a pick the way the old controls did: the workspace under kritt.deals.ws, the space under kritt.space (with the workspace it belongs to). */
export function storeChoice(storage, ws, space = "") {
  try {
    storage.setItem(WS_KEY, ws);
    if (space) { storage.setItem(SPACE_KEY, space); storage.setItem(SPACE_WS_KEY, ws); }
    else { storage.removeItem(SPACE_KEY); storage.removeItem(SPACE_WS_KEY); }
  } catch { /* storage can be blocked */ }
}

/** The space filter now: ?space= in the address wins, else the remembered space when it belongs to `ws` (or when no workspace is asked about). */
export function readSpace(storage, search = "", ws = "") {
  const fromUrl = new URLSearchParams(search).get("space");
  if (fromUrl) return fromUrl;
  try {
    const id = storage.getItem(SPACE_KEY) || "";
    return id && (!ws || storage.getItem(SPACE_WS_KEY) === ws) ? id : "";
  } catch { return ""; }
}

/** Arrow keys inside the open menu: the index to focus next, or -1 for a key the menu does not use. */
export function nextIndex(key, index, count) {
  if (count < 1) return -1;
  if (key === "ArrowDown") return index < 0 ? 0 : (index + 1) % count;
  if (key === "ArrowUp") return index < 0 ? count - 1 : (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return -1;
}

/**
 * The markup of the control: one menu button and its menu. Groups by workspace, each opening with "All of <Workspace>" and then its spaces.
 * The owner also gets New space; the owner and anyone in a space get Manage spaces. Nothing here grants access: the server decides.
 * @param {{ groups: ReturnType<typeof groupsFor>, sel: { workspace: string, space: string }, owner: boolean, manage: boolean, t: (key: string, vars?: object) => string, esc: (v: unknown) => string, brand: (b: string) => string, role: (r: string) => string }} o
 */
export function switcherHtml({ groups, sel, owner, manage, t, esc, brand, role }) {
  const label = labelFor(groups, sel);
  const item = (ws, space, text, extra = "") => {
    const here = ws === sel.workspace && space === sel.space;
    return `<button type="button" role="menuitem" tabindex="-1" data-ws-pick="${esc(ws)}" data-space-pick="${esc(space)}"${here ? ' aria-current="true"' : ""}><span class="sp-name">${text}</span>${extra}</button>`;
  };
  const body = groups.map((g) => {
    const gid = `sp-g-${g.workspace}`;
    const rows = g.spaces.map((s) => item(g.workspace, s.id, esc(s.name), `<span class="sp-chip brand-${esc(s.brand)}">${esc(brand(s.brand))}</span>${owner ? "" : `<span class="sp-role">${esc(role(s.role))}</span>`}`)).join("");
    return `<div role="group" aria-labelledby="${esc(gid)}"><span class="sp-group" id="${esc(gid)}">${esc(wsName(g.workspace))}</span>${item(g.workspace, "", esc(t("allOf", { workspace: wsName(g.workspace) })))}${rows}</div>`;
  }).join("");
  const foot = owner || manage
    ? `<div class="sp-foot" role="group" aria-label="${esc(t("manage"))}">${owner ? `<button type="button" role="menuitem" tabindex="-1" data-new-space>${esc(t("newSpace"))}</button>` : ""}<a role="menuitem" tabindex="-1" href="/spaces">${esc(t("manage"))}</a></div>`
    : "";
  return `<button type="button" class="btn-q sp-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="sp-menu" aria-label="${esc(t("switchLabel"))}: ${esc(label.name)}${label.suffix ? `, ${esc(label.suffix)}` : ""}"><span class="sp-cur">${esc(label.name)}</span>${label.suffix ? `<span class="sp-sfx">${esc(label.suffix)}</span>` : ""}</button><div class="menu sp-menu" id="sp-menu" role="menu" aria-label="${esc(t("switchLabel"))}" hidden>${body}${foot}</div>`;
}
