// /sell is "What we sell": the profile of one CRM workspace that the coach and the business case read. Cards for each offering,
// alternative and objection; list fields are one item per line; Save makes a new version; the versions list can restore an old one.
// Any approved seller reads. Only the owner edits. Never a client page.
import { esc, api, requireSeller, pickWorkspace, topbar, WS_LABEL } from "/deals-util.js";
import { LIMITS, OFFERING_LISTS, blankAlternative, blankObjection, blankOffering, linesOf, move, textOf, toPayload } from "/sell-model.js";

const app = document.querySelector("#app");
const st = { ws: "", list: [], d: null, profile: null, versions: [], dirty: false, msg: "", err: "" };

// The one switcher in the bar asks before it leaves a page with unsaved changes.
window.addEventListener("kritt:switch", (e) => { if (st.dirty && !confirm("You have unsaved changes. Switch workspace and lose them?")) e.preventDefault(); });

async function main() {
  const me = await requireSeller();
  if (!me) return;
  st.list = me.adapters.crm;
  st.ws = pickWorkspace(st.list);
  await load();
}

async function load() {
  shell(`<p class="hint pad">Loading what we sell…</p>`);
  try {
    const [d, v] = await Promise.all([api(`/api/sell-profile/${st.ws}`), api(`/api/sell-profile/${st.ws}/versions`)]);
    st.d = d;
    st.profile = structuredClone(d.profile);
    st.versions = v.versions;
    st.dirty = false;
  } catch (error) {
    shell(`<p class="error pad" role="alert">${esc(error.message)}</p>`);
    return;
  }
  document.title = `Kritt · What we sell · ${WS_LABEL[st.ws] || st.ws}`;
  window.kritt?.setContext({ page: "sell", workspace: st.ws });
  draw();
}

function shell(inner) {
  app.innerHTML = `${topbar("sell", st.ws, st.list)}${inner}`;
}

// ---------- drawing ----------

const dis = () => (st.d.can_edit ? "" : " disabled");
const field = (sec, i, f, label, v, o = {}) =>
  `<label><span>${esc(label)}</span>${o.area ? `<textarea rows="${o.rows ?? 3}" data-sec="${sec}" data-i="${i}" data-f="${f}"${o.list ? ' data-list="1"' : ""}${dis()}>${esc(o.list ? textOf(v) : v)}</textarea>` : `<input type="text" data-sec="${sec}" data-i="${i}" data-f="${f}" value="${esc(v)}"${dis()} />`}</label>`;
const tools = (sec, i, n) =>
  st.d.can_edit
    ? `<span class="tools"><button type="button" class="ghost" data-act="up" data-sec="${sec}" data-i="${i}" aria-label="Move up"${i === 0 ? " disabled" : ""}>Up</button><button type="button" class="ghost" data-act="down" data-sec="${sec}" data-i="${i}" aria-label="Move down"${i === n - 1 ? " disabled" : ""}>Down</button><button type="button" class="ghost" data-act="remove" data-sec="${sec}" data-i="${i}">Remove</button></span>`
    : "";

function offeringCard(o, i, n) {
  return `<article class="scard"><header><b>${esc(o.name || `Offering ${i + 1}`)}</b>${tools("offerings", i, n)}</header>
    <div class="grid2">${field("offerings", i, "name", "Name", o.name)}${field("offerings", i, "for_whom", "For whom", o.for_whom)}</div>
    ${field("offerings", i, "what_it_is", "What it is", o.what_it_is, { area: true })}
    <div class="grid2">${OFFERING_LISTS.map(([f, label]) => field("offerings", i, f, `${label} (one per line)`, o[f], { area: true, list: true })).join("")}</div></article>`;
}
function alternativeCard(a, i, n) {
  return `<article class="scard alt"><header><b>${esc(a.name || `Alternative ${i + 1}`)}</b>${tools("alternatives", i, n)}</header>
    ${field("alternatives", i, "name", "Name (for example: build it ourselves, a consultancy, a named competitor)", a.name)}
    ${field("alternatives", i, "how_we_differ", "How we differ", a.how_we_differ, { area: true })}
    ${field("alternatives", i, "when_they_win", "When they win", a.when_they_win, { area: true, rows: 2 })}</article>`;
}
function objectionCard(o, i, n) {
  const picks = st.profile.offerings.length
    ? `<div><span class="hint">Applies to (none ticked means all offerings)</span><div class="picks">${st.profile.offerings.map((x) => `<label class="check"><input type="checkbox" data-pick="${i}" value="${esc(x.id)}"${o.offering_ids.includes(x.id) ? " checked" : ""}${dis()} /> ${esc(x.name || x.id)}</label>`).join("")}</div></div>`
    : "";
  return `<article class="scard obj"><header><b>${esc(o.objection || `Objection ${i + 1}`)}</b>${tools("objections", i, n)}</header>
    ${field("objections", i, "objection", "How buyers say it", o.objection)}
    ${field("objections", i, "behind_it", "The usual real concern behind it", o.behind_it, { area: true, rows: 2 })}
    ${field("objections", i, "probe", "Open question to understand it", o.probe, { area: true, rows: 2 })}
    ${field("objections", i, "answer", "Short speakable response", o.answer, { area: true, rows: 3 })}
    ${field("objections", i, "proof", "Proof (one per line)", o.proof, { area: true, list: true, rows: 2 })}${picks}</article>`;
}
/** An empty section says what it is for and, for someone who can edit, offers the first card as a button. */
const emptySec = (sec, title, text, label) => `<div class="empty-state"><h3>${title}</h3><p>${text}</p>${st.d.can_edit ? `<p class="actions"><button type="button" class="btn-p" data-act="add" data-sec="${sec}">${label}</button></p>` : ""}</div>`;
const addBtn = (sec, label, n, max) => (st.d.can_edit ? `<button type="button" data-act="add" data-sec="${sec}"${n >= max ? " disabled" : ""}>${label}</button>${n >= max ? ` <span class="hint">At most ${max}.</span>` : ""}` : "");

function versionsHtml() {
  const cur = st.d.version;
  return `<ul class="vers">${st.versions.map((v) => `<li class="${v.version === cur ? "cur" : ""}"><b class="num">v${v.version}</b><span class="when">${esc(v.created_at.slice(0, 16).replace("T", " "))}</span><span class="note">${esc(v.note)}${v.version === cur ? " (current)" : ""}</span>${st.d.can_edit && v.version !== cur ? `<button type="button" data-restore="${v.version}">Restore</button>` : ""}</li>`).join("") || '<li class="hint">No version saved yet.</li>'}</ul>`;
}

function draw() {
  const p = st.profile;
  const edit = st.d.can_edit;
  shell(`<header class="ph"><div class="ph-row"><h1>What we sell</h1><div class="chips"><span class="chip neutral">${esc(WS_LABEL[st.ws] || st.ws)}</span><span class="chip neutral num">Version ${st.d.version}</span></div></div>
    <p class="ph-sub hint">The coach and the business case read this. It is our own description, offered to a buyer as a hypothesis. Never put a price here.${edit ? "" : " Only the owner can edit."}</p></header>
  <main class="sell">
    <div class="grid2"><label><span>Company</span><input type="text" id="company" value="${esc(p.company)}"${dis()} /></label><label><span>In one line</span><input type="text" id="one_liner" value="${esc(p.one_liner)}"${dis()} /></label></div>
    <h2>Offerings <span class="hint num">${p.offerings.length}/${LIMITS.offerings}</span></h2>
    ${p.offerings.map((o, i) => offeringCard(o, i, p.offerings.length)).join("") || emptySec("offerings", "No offering yet", "What you sell, in your words. The coach and the business case match it to what buyers say.", "Add an offering")}
    ${p.offerings.length ? `<div>${addBtn("offerings", "Add an offering", p.offerings.length, LIMITS.offerings)}</div>` : ""}
    <h2>Alternatives <span class="hint num">${p.alternatives.length}/${LIMITS.alternatives}</span></h2>
    ${p.alternatives.map((a, i) => alternativeCard(a, i, p.alternatives.length)).join("") || emptySec("alternatives", "No alternative yet", "What a buyer does instead of buying from us: build it themselves, a consultancy, a named competitor.", "Add an alternative")}
    ${p.alternatives.length ? `<div>${addBtn("alternatives", "Add an alternative", p.alternatives.length, LIMITS.alternatives)}</div>` : ""}
    <h2>Objection playbook <span class="hint num">${p.objections.length}/${LIMITS.objections}</span></h2>
    ${p.objections.map((o, i) => objectionCard(o, i, p.objections.length)).join("") || emptySec("objections", "No objection yet", "How buyers push back, the concern behind it and a short answer you can say out loud.", "Add an objection")}
    ${p.objections.length ? `<div>${addBtn("objections", "Add an objection", p.objections.length, LIMITS.objections)}</div>` : ""}
    <h2>Hard lines</h2>
    <label><span>Lines we never cross (one per line)</span><textarea rows="3" id="hard_lines"${dis()}>${esc(textOf(p.hard_lines))}</textarea></label>
    <h2>Versions</h2>${versionsHtml()}
  </main>
  ${edit ? `<div class="savebar"><button type="button" class="btn-p" id="save">Save as a new version</button><input type="text" id="note" placeholder="What changed (optional)" maxlength="200" aria-label="What changed" /><span class="hint" id="msg" role="status">${esc(st.msg)}</span><span class="error" id="err" role="alert">${esc(st.err)}</span></div>` : ""}`);
  wire();
}

// ---------- state from the page ----------

const holder = (sec) => (sec ? st.profile[sec] : st.profile);
function onInput(e) {
  const t = e.target;
  if (t.matches("[data-f]")) {
    const row = holder(t.dataset.sec)[Number(t.dataset.i)];
    row[t.dataset.f] = t.dataset.list ? linesOf(t.value) : t.value;
  } else if (t.id === "company" || t.id === "one_liner") st.profile[t.id] = t.value;
  else if (t.id === "hard_lines") st.profile.hard_lines = linesOf(t.value);
  else if (t.matches("[data-pick]")) {
    const o = st.profile.objections[Number(t.dataset.pick)];
    o.offering_ids = t.checked ? [...new Set([...o.offering_ids, t.value])] : o.offering_ids.filter((x) => x !== t.value);
  } else return;
  st.dirty = true;
}
const BLANK = { offerings: blankOffering, alternatives: blankAlternative, objections: blankObjection };
const MAX = { offerings: LIMITS.offerings, alternatives: LIMITS.alternatives, objections: LIMITS.objections };

async function onClick(e) {
  const b = e.target.closest("button");
  if (!b) return;
  const { act, sec } = b.dataset;
  const i = Number(b.dataset.i);
  if (act && sec) {
    const list = st.profile[sec];
    if (act === "add" && list.length < MAX[sec]) list.push(BLANK[sec]());
    else if (act === "remove") {
      if (!confirm("Remove this card? It is only removed from the saved profile when you save.")) return;
      list.splice(i, 1);
    } else if (act === "up") st.profile[sec] = move(list, i, -1);
    else if (act === "down") st.profile[sec] = move(list, i, 1);
    else return;
    st.dirty = true;
    return draw();
  }
  if (b.id === "save") return save();
  if (b.dataset.restore) return restore(Number(b.dataset.restore));
}

async function save() {
  st.msg = "";
  st.err = "";
  try {
    const note = app.querySelector("#note")?.value || "";
    st.d = await api(`/api/sell-profile/${st.ws}`, { method: "PUT", body: { profile: toPayload(st.profile), note, mandate_version: st.d.mandate_version } });
    st.profile = structuredClone(st.d.profile);
    st.versions = (await api(`/api/sell-profile/${st.ws}/versions`)).versions;
    st.dirty = false;
    st.msg = `Saved as version ${st.d.version}.`;
  } catch (error) {
    st.err = error.message;
  }
  draw();
}

async function restore(version) {
  if (st.dirty && !confirm("You have unsaved changes. Restoring replaces them.")) return;
  st.msg = "";
  st.err = "";
  try {
    st.d = await api(`/api/sell-profile/${st.ws}/restore/${version}`, { method: "POST", body: {} });
    st.profile = structuredClone(st.d.profile);
    st.versions = (await api(`/api/sell-profile/${st.ws}/versions`)).versions;
    st.dirty = false;
    st.msg = `Version ${version} restored as version ${st.d.version}.`;
  } catch (error) {
    st.err = error.message;
  }
  draw();
}

function wire() {
  const root = app.querySelector(".sell");
  if (!root) return;
  const bar = app.querySelector(".savebar");
  for (const el of [root, bar].filter(Boolean)) {
    el.addEventListener("input", onInput);
    el.addEventListener("change", onInput);
    el.addEventListener("click", onClick);
  }
}

window.addEventListener("beforeunload", (e) => {
  if (st.dirty) e.preventDefault();
});

main();
