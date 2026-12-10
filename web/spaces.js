// /spaces: the people and settings of each space. The owner creates, renames, re-brands, archives and unarchives spaces and adds, re-roles and
// removes members (or invites an email that has no account yet), and gives or takes a PARTNER seat on a whole workspace. A member sees their own spaces with their role. Every action is an owner-only
// call to /api/spaces; the server refuses anyone else, so hiding a button here is a courtesy, not the wall.
import { api, esc, requireSeller, topbar } from "/deals-util.js";
import { brandsFor, tr } from "/spaces-text.js";
import { openNewSpace } from "/spaces-menu.js";

const app = document.querySelector("#app");
const WS = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k.charAt(0).toUpperCase() + k.slice(1) : undefined) });
const BRAND = (b) => (b === "neutral" ? tr("brandNeutral") : b.charAt(0).toUpperCase() + b.slice(1));
const ROLE = (r) => tr(r === "owner" ? "roleOwner" : r === "partner" ? "rolePartner" : r === "viewer" ? "roleViewer" : "roleAssociate");
const st = { me: null, owner: false, spaces: [], archived: false, members: new Map(), partners: new Map(), note: new Map() };

const say = (id, text) => { const n = app.querySelector(`[data-note="${id}"]`); if (n) n.textContent = text || ""; };

async function main() {
  st.me = await requireSeller();
  if (!st.me) return;
  await load();
}

async function load() {
  const data = await api(`/api/spaces${st.archived ? "?archived=1" : ""}`);
  st.owner = data.owner;
  st.spaces = data.spaces;
  st.members.clear();
  const readable = st.spaces.filter((s) => st.owner || s.role === "owner");
  await Promise.all(readable.map(async (s) => {
    try { st.members.set(s.id, await api(`/api/spaces/${s.id}/members`)); } catch { /* a member sees the spaces, not every list */ }
  }));
  st.partners.clear();
  if (st.owner) {
    await Promise.all((st.me.adapters.crm || []).map(async (ws) => {
      try { st.partners.set(ws, await api(`/api/workspaces/${ws}/partners`)); } catch { /* the block stays out when the list cannot be read */ }
    }));
  }
  draw();
}

const roleSelect = (name, value) => `<select name="${name}" aria-label="${esc(tr("role"))}">${["owner", "associate", "viewer"].map((r) => `<option value="${r}"${r === value ? " selected" : ""}>${esc(ROLE(r))}</option>`).join("")}</select>`;

function members(s) {
  const m = st.members.get(s.id);
  if (!m) return "";
  const rows = m.members.map((x) => `<div class="sp-row"><span class="who">${esc(x.name)}<small>${esc(x.email)}</small></span>${st.owner ? `${roleSelect("role", x.role).replace("<select", `<select data-role-of="${esc(x.user_id)}" data-space="${esc(s.id)}"`)}<button type="button" class="btn-q" data-remove="${esc(x.user_id)}" data-space="${esc(s.id)}" data-name="${esc(x.name)}">${esc(tr("remove"))}</button>` : `<span class="sp-chip">${esc(ROLE(x.role))}</span>`}</div>`).join("");
  const invites = m.invites.map((i) => `<div class="sp-row"><span class="who">${esc(i.email)}<small>${esc(tr("invited"))} · ${esc(ROLE(i.role))}</small></span>${st.owner ? `<button type="button" class="btn-q" data-revoke="${esc(i.email)}" data-space="${esc(s.id)}">${esc(tr("revoke"))}</button>` : ""}</div>`).join("");
  const add = st.owner && !s.archived
    ? `<form class="sp-add" data-add="${esc(s.id)}"><input type="email" name="email" required autocomplete="off" placeholder="${esc(tr("email"))}" aria-label="${esc(tr("email"))}" />${roleSelect("role", "associate")}<button type="submit" class="btn-p">${esc(tr("add"))}</button></form><small class="hint">${esc(tr("roleHint"))} ${esc(tr("removeKeepsHeld"))}</small>`
    : "";
  return `<div class="sp-members"><h3>${esc(tr("members"))}</h3>${rows || invites ? rows + invites : `<p class="sp-note">${esc(tr("noMembers"))}</p>`}${add}</div>`;
}

/** The Partners block of one workspace: who holds a seat on all of it, and the form that adds one. Owner only; the server refuses anyone else. */
function partnersBlock(ws) {
  const d = st.partners.get(ws);
  if (!d) return "";
  const rows = d.partners.map((p) => `<div class="sp-row"><span class="who">${esc(p.name)}<small>${esc(p.email)}</small></span><button type="button" class="btn-q" data-partner-remove="${esc(p.user_id)}" data-ws="${esc(ws)}" data-name="${esc(p.name)}">${esc(tr("remove"))}</button></div>`).join("");
  const invites = d.invites.map((i) => `<div class="sp-row"><span class="who">${esc(i.email)}<small>${esc(tr("invited"))}</small></span><button type="button" class="btn-q" data-partner-revoke="${esc(i.email)}" data-ws="${esc(ws)}">${esc(tr("revoke"))}</button></div>`).join("");
  return `<section class="sp-card" id="partners-${esc(ws)}" data-ws="${esc(ws)}" aria-labelledby="hp-${esc(ws)}">
    <div class="sp-head"><h2 id="hp-${esc(ws)}">${esc(tr("partners"))}</h2><span class="sp-chip">${esc(WS[ws] || ws)}</span></div>
    <p class="sp-note">${esc(tr("partnerLead"))}</p>
    <div class="sp-members">${rows || invites ? rows + invites : `<p class="sp-note">${esc(tr("noPartners"))}</p>`}
    <form class="sp-add" data-partner-add="${esc(ws)}"><input type="email" name="email" required autocomplete="off" placeholder="${esc(tr("email"))}" aria-label="${esc(tr("email"))}" /><button type="submit" class="btn-p">${esc(tr("addPartner"))}</button></form></div>
    <p class="sp-note" data-note="partners-${esc(ws)}" role="status"></p></section>`;
}

function card(s) {
  const own = st.owner;
  const actions = own
    ? `<div class="sp-actions"><form data-rename="${esc(s.id)}" class="sp-actions"><input name="name" value="${esc(s.name)}" required minlength="2" maxlength="60" aria-label="${esc(tr("name"))}" /><button type="submit" class="btn-q">${esc(tr("rename"))}</button></form>
        <select data-brand-of="${esc(s.id)}" aria-label="${esc(tr("brand"))}">${brandsFor(s.workspace).map((b) => `<option value="${b}"${b === s.brand ? " selected" : ""}>${esc(BRAND(b))}</option>`).join("")}</select>
        ${s.is_default ? "" : s.archived ? `<button type="button" class="btn-q" data-unarchive="${esc(s.id)}">${esc(tr("unarchive"))}</button>` : `<button type="button" class="btn-q" data-archive="${esc(s.id)}">${esc(tr("archive"))}</button>`}</div>`
    : "";
  return `<section class="sp-card${s.archived ? " archived" : ""}" id="${esc(s.id)}" data-ws="${esc(s.workspace)}" aria-labelledby="h-${esc(s.id)}">
    <div class="sp-head"><h2 id="h-${esc(s.id)}">${esc(s.name)}</h2><span class="sp-chip">${esc(WS[s.workspace] || s.workspace)}</span><span class="sp-chip brand-${esc(s.brand)}">${esc(BRAND(s.brand))}</span>${s.is_default ? `<span class="sp-chip">${esc(tr("isDefault"))}</span>` : ""}${s.archived ? `<span class="sp-chip">${esc(tr("archived"))}</span>` : ""}${own ? "" : `<span class="sp-chip">${esc(tr("yourRole"))}: ${esc(ROLE(s.role))}</span>`}</div>
    ${actions}<p class="sp-note" data-note="${esc(s.id)}" role="status"></p>${members(s)}</section>`;
}

function draw() {
  const crm = st.me.adapters.crm;
  const actions = st.owner ? `<div class="ph-actions"><label><input type="checkbox" data-archived ${st.archived ? "checked" : ""} /> ${esc(tr("showArchived"))}</label><button type="button" class="btn-p" data-new>${esc(tr("newSpace"))}</button></div>` : "";
  const head = `<div class="ph"><div class="ph-row"><h1>${esc(tr("pageTitle"))}</h1>${actions}</div><p class="ph-sub">${esc(tr("pageLead"))}</p></div>`;
  const list = st.spaces.length ? st.spaces.map(card).join("") : `<p class="sp-note">${esc(tr("noSpaces"))}</p>`;
  const partners = st.owner ? crm.map(partnersBlock).join("") : "";
  app.innerHTML = `${topbar("spaces", crm[0] || "", crm)}${head}<main class="spaces-page">${list}${partners}</main>`;
  // The switcher is mounted by nav.js; a redraw gives it a fresh bar.
  import("/spaces-menu.js").then((m) => m.mountSpaces(app.querySelector("[data-kritt-nav]")));
}

const call = async (id, work, done) => {
  try {
    await work();
    await load();
    say(id, done || tr("saved"));
  } catch (error) {
    say(id, error.message);
  }
};

app.addEventListener("change", (e) => {
  const t = e.target;
  if (t.matches("[data-archived]")) { st.archived = t.checked; void load(); }
  if (t.matches("[data-brand-of]")) { const id = t.dataset.brandOf; void call(id, () => api(`/api/spaces/${id}`, { method: "PATCH", body: { brand: t.value } })); }
  if (t.matches("[data-role-of]")) { const id = t.dataset.space; void call(id, () => api(`/api/spaces/${id}/members/${t.dataset.roleOf}`, { method: "PATCH", body: { role: t.value } })); }
});

app.addEventListener("click", (e) => {
  const t = e.target instanceof Element ? e.target.closest("button") : null;
  if (!t) return;
  if (t.matches("[data-new]")) void openNewSpace();
  if (t.dataset.archive && confirm(tr("archiveAsk"))) void call(t.dataset.archive, () => api(`/api/spaces/${t.dataset.archive}/archive`, { method: "POST" }));
  if (t.dataset.unarchive) void call(t.dataset.unarchive, () => api(`/api/spaces/${t.dataset.unarchive}/unarchive`, { method: "POST" }));
  if (t.dataset.remove && confirm(tr("removeAsk", { name: t.dataset.name }))) { const id = t.dataset.space; void call(id, () => api(`/api/spaces/${id}/members/${t.dataset.remove}`, { method: "DELETE" })); }
  if (t.dataset.partnerRemove && confirm(tr("partnerRemoveAsk", { name: t.dataset.name }))) { const ws = t.dataset.ws; void call(`partners-${ws}`, () => api(`/api/workspaces/${ws}/partners/${t.dataset.partnerRemove}`, { method: "DELETE" }), tr("partnerRemoved")); }
  if (t.dataset.partnerRevoke) { const ws = t.dataset.ws; void call(`partners-${ws}`, () => api(`/api/workspaces/${ws}/partner-invites/${encodeURIComponent(t.dataset.partnerRevoke)}`, { method: "DELETE" })); }
  if (t.dataset.revoke) { const id = t.dataset.space; void call(id, () => api(`/api/spaces/${id}/invites/${encodeURIComponent(t.dataset.revoke)}`, { method: "DELETE" })); }
});

app.addEventListener("submit", (e) => {
  const f = e.target;
  if (!(f instanceof HTMLFormElement)) return;
  e.preventDefault();
  if (f.dataset.rename) { const id = f.dataset.rename; void call(id, () => api(`/api/spaces/${id}`, { method: "PATCH", body: { name: f.elements.name.value } })); }
  if (f.dataset.partnerAdd) {
    const ws = f.dataset.partnerAdd;
    let invited = false;
    const send = async (confirm) => {
      const r = await fetch(`/api/workspaces/${ws}/partners`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: f.elements.email.value, ...(confirm ? { confirm: true } : {}) }) });
      const b = await r.json().catch(() => ({}));
      // A person who already works elsewhere: the server says what they lose, and the owner confirms before it goes ahead.
      if (r.status === 409 && b.needs_confirm) { if (window.confirm(b.error)) return send(true); throw new Error(b.error); }
      if (!r.ok) throw new Error(b.error || r.statusText);
      invited = r.status === 202;
    };
    void call(`partners-${ws}`, () => send(false), tr("partnerAdded")).then(() => { if (invited) say(`partners-${ws}`, tr("inviteNote")); });
  }
  if (f.dataset.add) {
    const id = f.dataset.add;
    let invited = false;
    const send = async (confirm) => {
      const r = await fetch(`/api/spaces/${id}/members`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: f.elements.email.value, role: f.elements.role.value, ...(confirm ? { confirm: true } : {}) }) });
      const b = await r.json().catch(() => ({}));
      // A person who already works elsewhere: the server says what they lose, and the owner confirms before it goes ahead.
      if (r.status === 409 && b.needs_confirm) { if (window.confirm(b.error)) return send(true); throw new Error(b.error); }
      if (!r.ok) throw new Error(b.error || r.statusText);
      invited = r.status === 202;
    };
    void call(id, () => send(false), tr("added")).then(() => { if (invited) say(id, tr("inviteNote")); });
  }
});

main();
