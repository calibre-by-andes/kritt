// /mandate: the floor every bot inherits (one per workspace, versioned) and, per bot, its lane, its tokens and its recent checks.
// Any approved seller reads the floor; only the owner edits it. Bots and lanes belong to the person signed in. A bot token never reaches this page.
import { esc, api, requireSeller, pickWorkspace, topbar, WS_LABEL } from "/deals-util.js";
import { setNavProposals } from "/nav.js";
import { proposalsHtml } from "/mandate-proposals.js";
import { shelfHtml } from "/mandate-shelf.js";
import { DAYS, blankIntent, blankNo, blankRoutine, blankRule, blankStop, blankYes, floorPayload, floorState, lanePayload, laneState, linesOf, textOf } from "/mandate-model.js";

const app = document.querySelector("#app");
const st = { list: [], ws: "", floor: null, fs: null, fVersions: [], bots: [], open: "", lane: null, ls: null, lVersions: [], checks: [], shelf: [], pending: [], history: [], editing: null, token: null, msg: "", err: "", dirty: false };

// The one switcher in the bar asks before it leaves a page with unsaved changes.
window.addEventListener("kritt:switch", (e) => { if (st.dirty && !confirm("You have unsaved changes. Switch workspace and lose them?")) e.preventDefault(); });
const BLANK = { no: blankNo, rule: blankRule, intent: blankIntent, stop: blankStop, yes: blankYes, routine: blankRoutine };
const NO_LABEL = { country: "Country", sector: "Sector", buyer_type: "Buyer type", organisation: "Organisation", offering: "Offering", size_band: "Size band" };
const ROUTINE_LABEL = { deals_created: "Deals created (Kritt counts)", stage_moves: "Stage moves (Kritt counts)", postits_added: "Post-its added (Kritt counts)", prep_uploaded: "Prep uploaded (Kritt counts)", first_touch: "First touch (reported)", follow_up: "Follow-up (reported)", tender_scan: "Tender scan (reported)", research: "Research (reported)", other: "Other (reported)" };
const DEC = { refused: "Refused", go: "Go", no_go: "No go", prepare_only: "Prepare only", needs_owner: "Needs the owner" };

async function main() {
  const me = await requireSeller();
  if (!me) return;
  st.list = me.adapters.crm;
  st.ws = pickWorkspace(st.list);
  await load();
}

async function load(keepOpen = true) {
  shell(`<p class="hint pad">Loading the mandate…</p>`);
  try {
    const [f, v, b, pr] = await Promise.all([api(`/api/mandate/${st.ws}`), api(`/api/mandate/${st.ws}/versions`), api("/api/bots"), api("/api/lane-proposals")]);
    st.pending = pr.proposals.filter((p) => p.status === "pending");
    st.history = pr.proposals.filter((p) => p.status !== "pending");
    setNavProposals(st.pending.length);
    st.floor = f;
    st.fs = floorState(f.floor);
    st.fVersions = v.versions;
    st.bots = b.bots;
    st.shelf = await loadShelf();
    st.dirty = false;
    if (!keepOpen || !st.bots.some((x) => x.id === st.open)) st.open = "";
    if (st.open) await loadLane(st.open);
  } catch (error) {
    shell(`<p class="error pad" role="alert">${esc(error.message)}</p>`);
    return;
  }
  document.title = `Kritt · Mandate · ${WS_LABEL[st.ws] || st.ws}`;
  window.kritt?.setContext({ page: "mandate", workspace: st.ws });
  draw();
}

// One workspace at a time: a Summit entry is never fetched, so never drawn, on the Harbor list.
async function loadShelf() {
  return (await api(`/api/shelf?ws=${st.ws}&all=1`)).entries;
}

async function loadLane(id) {
  const [l, v, c] = await Promise.all([api(`/api/bots/${id}/lane`), api(`/api/bots/${id}/lane/versions`), api(`/api/bots/${id}/checks`)]);
  st.lane = l;
  st.ls = laneState(l.lane);
  st.lVersions = v.versions;
  st.checks = c.checks;
}

function shell(inner) {
  app.innerHTML = `${topbar("mandate", st.ws, st.list)}${inner}`;
}

// ---------- drawing ----------

const canFloor = () => st.floor.can_edit;
const dis = (on) => (on ? "" : " disabled");
const at = (path) => path.split(".").reduce((o, k) => o?.[k], st);
const input = (path, label, o = {}) => `<label><span>${esc(label)}</span><input type="${o.type || "text"}" data-path="${path}" value="${esc(at(path) ?? "")}"${o.max ? ` maxlength="${o.max}"` : ""}${o.min !== undefined ? ` min="${o.min}"` : ""}${dis(o.on !== false)} /></label>`;
const kindSel = (path, v, on) => `<label><span>Kind</span><select data-path="${path}"${dis(on)}>${Object.entries(NO_LABEL).map(([k, l]) => `<option value="${k}"${v === k ? " selected" : ""}>${l}</option>`).join("")}</select></label>`;
const delBtn = (path, on) => (on ? `<button type="button" class="ghost" data-del="${path}" aria-label="Remove this row">Remove</button>` : "");
const addBtn = (path, blank, label, on) => (on ? `<div><button type="button" data-add="${path}" data-blank="${blank}">${label}</button></div>` : "");
const checks = (path, options, on, num) => `<div class="picks">${options.map(([v, l, locked]) => `<label class="check"><input type="checkbox" data-toggle="${path}" data-val="${v}"${num ? " data-num=\"1\"" : ""}${at(path).includes(num ? Number(v) : v) ? " checked" : ""}${dis(on && !locked)} /> ${esc(l)}</label>`).join("")}</div>`;

const noRows = (path, on) => `<div class="mrows">${at(path).map((r, i) => `<div class="mrow">${kindSel(`${path}.${i}.kind`, r.kind, on)}${input(`${path}.${i}.value`, "Value", { on })}${input(`${path}.${i}.reason`, "Why", { on })}${delBtn(`${path}.${i}`, on)}</div>`).join("")}</div>${addBtn(path, "no", "Add a no rule", on)}`;
const ruleRows = (path, on, what) => `<div class="mrows">${at(path).map((r, i) => `<div class="mrow two">${input(`${path}.${i}.text`, what, { on })}${input(`${path}.${i}.reason`, "Why", { on })}${delBtn(`${path}.${i}`, on)}</div>`).join("")}</div>${addBtn(path, "rule", `Add a line`, on)}`;

function versionsHtml(list, cur, restoreAttr, on) {
  return `<ul class="vers">${list.map((v) => `<li class="${v.version === cur ? "cur" : ""}"><b class="num">v${v.version}</b><span class="when">${esc(v.created_at.slice(0, 16).replace("T", " "))}</span><span class="note">${esc(v.note)}${v.version === cur ? " (current)" : ""}</span>${on && v.version !== cur ? `<button type="button" ${restoreAttr}="${v.version}">Restore</button>` : ""}</li>`).join("") || '<li class="hint">No version saved yet.</li>'}</ul>`;
}

function floorHtml() {
  const on = canFloor();
  const f = st.fs;
  const needs = st.floor.vocab.needs_kinds.map((k) => [k.id, k.label, k.id === "tender_submission"]);
  return `<h2>Floor <span class="chip neutral">${esc(WS_LABEL[st.ws] || st.ws)}</span><span class="chip neutral num">Version ${st.floor.version}</span></h2>
    <p class="hint">What every bot inherits. A lane can narrow it, never loosen it.${on ? "" : " Only the owner can edit it."}</p>
    <h3>Intent <span class="hint">up to five lines, each with a ranking example</span></h3>
    <div class="mrows">${f.intent.map((r, i) => `<div class="mrow two">${input(`fs.intent.${i}.line`, "What the owner wants", { on })}${input(`fs.intent.${i}.example`, "Ranking example", { on })}${delBtn(`fs.intent.${i}`, on)}</div>`).join("")}</div>${f.intent.length < 5 ? addBtn("fs.intent", "intent", "Add an intent line", on) : ""}
    <h3>No <span class="hint">out, with a reason</span></h3>${noRows("fs.no", on)}
    <h3>Walk away <span class="hint">lines that end a deal. The coach and rehearsal read these as the hard lines.</span></h3>${ruleRows("fs.walk_away", on, "Line")}
    <h3>Needs the owner <span class="hint">a bot asks first. Submitting a tender is always on.</span></h3>${checks("fs.needs_owner", needs, on)}
    <h3>Do not contact</h3>
    <div class="mrows">${f.do_not_contact.map((r, i) => `<div class="mrow stop">${input(`fs.do_not_contact.${i}.name`, "Name", { on })}${input(`fs.do_not_contact.${i}.until`, "Until (empty: no end)", { on, type: "date" })}${input(`fs.do_not_contact.${i}.reason`, "Why", { on })}${delBtn(`fs.do_not_contact.${i}`, on)}</div>`).join("")}</div>${addBtn("fs.do_not_contact", "stop", "Add a stop", on)}
    ${on ? `<div class="savebar inline">${st.editing?.kind === "floor" && st.editing.workspace === st.ws ? `<button type="button" class="btn-p" id="lock-edited">Lock this edited suggestion</button>` : `<button type="button" class="btn-p" id="save-floor">Save the floor as a new version</button>`}<input type="text" id="fnote" placeholder="What changed (optional)" maxlength="200" aria-label="What changed" /></div>` : ""}
    <details><summary class="hint">Versions of the floor</summary>${versionsHtml(st.fVersions, st.floor.version, "data-frestore", on)}</details>`;
}

function laneHtml(bot) {
  const l = st.ls;
  const v = st.floor.vocab;
  const actions = v.lane_actions.map((a) => [a, a.replace("_", " ")]);
  const needs = v.needs_kinds.filter((k) => k.id !== "tender_submission").map((k) => [k.id, k.label]);
  const routines = l.routines.map((r, i) => `<div class="mrow routine"><label><span>Kind</span><select data-path="ls.routines.${i}.kind">${Object.entries(ROUTINE_LABEL).map(([k, t]) => `<option value="${k}"${r.kind === k ? " selected" : ""}>${t}</option>`).join("")}</select></label>${input(`ls.routines.${i}.label`, "Label (for example: first-touch emails)")}${input(`ls.routines.${i}.target`, "Target", { type: "number", min: 1 })}<label><span>Per</span><select data-path="ls.routines.${i}.period"><option value="day"${r.period === "day" ? " selected" : ""}>day</option><option value="week"${r.period === "week" ? " selected" : ""}>week</option></select></label>${input(`ls.routines.${i}.cap`, "Cap per day", { type: "number", min: 1 })}${delBtn(`ls.routines.${i}`, true)}<div class="days">${checks(`ls.routines.${i}.days`, DAYS.map((d, n) => [n + 1, d]), true, true)}</div></div>`).join("");
  return `<div class="scard"><header><b>Lane of ${esc(bot.name)}</b><span class="chip neutral num">Version ${st.lane.version}</span></header>
    <div class="grid2">${input("ls.purpose", "Purpose (one line)", { max: 200 })}${input("ls.why", "Why: what it serves in the intent", { max: 400 })}</div>
    <h3>Allowed actions</h3>${checks("ls.allowed_actions", actions, true)}
    <h3>Workspaces <span class="hint">where this bot works. None ticked means every workspace that is switched on.</span></h3>${checks("ls.workspaces", st.list.map((w) => [w, WS_LABEL[w]]), true)}
    <label><span>Moves deals up to (needs the move stage action; won and lost always go to the owner)</span><select data-path="ls.max_stage"><option value="">Any stage except won or lost</option>${v.stages.map((s) => `<option value="${s}"${l.max_stage === s ? " selected" : ""}>${s.charAt(0) + s.slice(1).toLowerCase()}</option>`).join("")}</select></label>
    <h3>Its own no rules</h3>${noRows("ls.no", true)}
    <h3>Its own yes rules <span class="hint">only these values, comma separated</span></h3>
    <div class="mrows">${l.yes.map((y, i) => `<div class="mrow two">${kindSel(`ls.yes.${i}.kind`, y.kind, true)}${input(`ls.yes.${i}.values`, "Values")}${delBtn(`ls.yes.${i}`, true)}</div>`).join("")}</div>${addBtn("ls.yes", "yes", "Add a yes rule", true)}
    <h3>Its own walk-away lines</h3>${ruleRows("ls.walk_away", true, "Line")}
    <h3>Also needs the owner</h3>${checks("ls.needs_owner", needs, true)}
    <h3>Tenders and caps</h3>
    <label><span>Tender criteria (one per line)</span><textarea rows="3" data-lines="ls.tender.criteria">${esc(textOf(l.tender.criteria))}</textarea></label>
    <div class="grid2">${input("ls.tender.max_value", "Tender value limit", { type: "number", min: 0 })}${input("ls.caps.deals_per_day", "New deals per day, at most", { type: "number", min: 0 })}</div>
    <h3>Routines <span class="hint">what the rota plans, by weekday</span></h3><div class="mrows">${routines}</div>${addBtn("ls.routines", "routine", "Add a routine", true)}
    <div class="savebar inline">${st.editing?.kind === "lane" && st.editing.bot === bot.id ? `<button type="button" class="btn-p" id="lock-edited">Lock this edited lane</button>` : `<button type="button" class="btn-p" id="save-lane">Save the lane as a new version</button>`}<input type="text" id="lnote" placeholder="What changed (optional)" maxlength="200" aria-label="What changed" /></div>
    <details><summary class="hint">Versions of the lane</summary>${versionsHtml(st.lVersions, st.lane.version, "data-lrestore", true)}</details>
    <details><summary class="hint">Recent checks (${st.checks.length})</summary>${st.checks.length ? `<table class="checks"><tr><th>When</th><th>Action</th><th>Decision</th><th>Why</th></tr>${st.checks.map((c) => `<tr><td class="num">${esc(c.at.slice(0, 16).replace("T", " "))}</td><td>${esc(c.action)} <span class="hint">${esc(c.workspace)}</span></td><td class="dec-${esc(c.decision)}">${esc(DEC[c.decision] || c.decision)}</td><td>${esc(c.reasons.map((r) => r.text).join("; "))} <span class="hint">floor v${c.floor_version}, lane v${c.lane_version}</span></td></tr>`).join("")}</table>` : '<p class="hint">None yet.</p>'}</details></div>`;
}

function botsHtml() {
  const cards = st.bots.map((b) => `<article class="scard botcard"><header><b>${esc(b.name)}</b>${b.external_id ? ` <span class="hint">from directory: ${esc(b.external_id)}</span>` : ""}<span class="tools"><button type="button" data-lane="${esc(b.id)}" aria-expanded="${st.open === b.id}">${st.open === b.id ? "Close the lane" : "Edit the lane"}</button><button type="button" data-token="${esc(b.id)}">New token</button><button type="button" class="ghost" data-retire="${esc(b.id)}">Retire</button></span></header>
    <div class="tok">${b.tokens.length ? b.tokens.map((t) => `<span>${esc(t.label)} <span class="hint num">${esc(t.created_at.slice(0, 10))}</span> <button type="button" class="ghost" data-revoke="${esc(b.id)}:${esc(t.id)}">Revoke</button></span>`).join("") : '<span class="hint">No token yet. A bot cannot sign in without one.</span>'}</div>
    ${st.token && st.token.bot === b.id ? `<div class="newtoken" role="status"><b>Copy this token now. It is shown once.</b><code>${esc(st.token.token)}</code><button type="button" id="dismiss-token">I have copied it</button></div>` : ""}
    ${st.open === b.id && st.ls ? laneHtml(b) : ""}</article>`).join("");
  return `<h2>Bots <span class="hint num">${st.bots.length}</span></h2>
    <p class="hint">A bot is a named identity you own. It acts only inside your data, and its lane says what it does and why.</p>
    ${cards || '<div class="empty-state"><h3>No bot yet</h3><p>Name the first one, for example Grok · Outreach.</p></div>'}
    <form id="newbot" class="mrow two"><label><span>New bot</span><input type="text" id="botname" maxlength="60" placeholder="Grok · Tenders" /></label><button type="submit" class="btn-p">Add a bot</button></form>`;
}

function draw() {
  shell(`<header class="ph"><div class="ph-row"><h1>Mandate and bots</h1></div><p class="ph-sub hint">One floor for every bot, one lane for each. Every check a bot asks for is logged with its reasons.</p></header>
    <main class="mandate">${proposalsHtml(st.pending, st.history, st.editing)}${floorHtml()}${botsHtml()}${shelfHtml(st.shelf, WS_LABEL[st.ws] || st.ws)}<p class="hint" id="msg" role="status">${esc(st.msg)}</p><p class="error" id="err" role="alert">${esc(st.err)}</p></main>`);
  const root = app.querySelector(".mandate");
  root.addEventListener("input", onInput);
  root.addEventListener("change", onInput);
  root.addEventListener("click", onClick);
  root.addEventListener("toggle", onShelfToggle, true);
  root.querySelector("#newbot").addEventListener("submit", addBot);
  if (location.hash.startsWith("#proposal-")) document.getElementById(location.hash.slice(1))?.scrollIntoView?.({ block: "start" });
}

// ---------- state from the page ----------

function setAt(path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((o, k) => o[k], st)[last] = value;
}
function onInput(e) {
  const t = e.target;
  if (t.dataset.path) {
    setAt(t.dataset.path, t.type === "number" && t.value !== "" ? Number(t.value) : t.value);
    st.dirty = true;
  } else if (t.dataset.lines) {
    setAt(t.dataset.lines, linesOf(t.value));
    st.dirty = true;
  } else if (t.dataset.toggle) {
    const list = at(t.dataset.toggle);
    const v = t.dataset.num ? Number(t.dataset.val) : t.dataset.val;
    setAt(t.dataset.toggle, t.checked ? [...new Set([...list, v])].sort() : list.filter((x) => x !== v));
    st.dirty = true;
  }
}

const run = async (work, ok) => {
  st.msg = "";
  st.err = "";
  try {
    await work();
    st.msg = typeof ok === "function" ? ok() : ok || "";
  } catch (error) {
    st.err = error.message;
  }
  draw();
};

async function onClick(e) {
  const b = e.target.closest("button");
  if (!b) return;
  const d = b.dataset;
  if (d.add) {
    at(d.add).push(BLANK[d.blank]());
    st.dirty = true;
    return draw();
  }
  if (d.del) {
    const keys = d.del.split(".");
    const i = Number(keys.pop());
    at(keys.join(".")).splice(i, 1);
    st.dirty = true;
    return draw();
  }
  if (d.plock) return run(async () => { await api(`/api/lane-proposals/${d.plock}/lock`, { method: "POST", body: {} }); await reload(); }, "Locked.");
  if (d.preject) {
    const note = app.querySelector(`[data-rnote="${d.preject}"]`)?.value || "";
    if (note.trim().length < 3) { st.err = "Write a note first: the bot reads it and writes the next proposal from it."; return draw(); }
    return run(async () => { await api(`/api/lane-proposals/${d.preject}/reject`, { method: "POST", body: { note } }); await reload(); }, "Rejected. The bot can read your note.");
  }
  if (d.sstd || d.sret || d.sres) {
    const op = d.sstd ? "standard" : d.sret ? "retire" : "restore";
    const id = d.sstd || d.sret || d.sres;
    if (op === "retire" && !confirm("Retire this entry? Bots stop seeing it. You can restore it.")) return;
    return run(async () => { await api(`/api/shelf/${id}/${op}`, { method: "POST", body: {} }); st.shelf = await loadShelf(); }, op === "standard" ? "Marked standard." : op === "retire" ? "Retired." : "Restored.");
  }
  if (d.pedit) return editProposal(d.pedit);
  if (b.id === "cancel-edit") { st.editing = null; return run(reload); }
  if (b.id === "lock-edited") {
    const e = st.editing;
    const body = e.kind === "lane" ? { base_version: e.base, lane: lanePayload(st.ls), note: app.querySelector("#lnote")?.value || "" } : { base_version: e.base, floor: floorPayload(st.fs), note: app.querySelector("#fnote")?.value || "" };
    return run(async () => { await api(`/api/lane-proposals/${e.id}/lock`, { method: "POST", body }); st.editing = null; await reload(); }, "Locked with your edit.");
  }
  if (b.id === "save-floor") return run(async () => { st.floor = await api(`/api/mandate/${st.ws}`, { method: "PUT", body: { floor: floorPayload(st.fs), note: app.querySelector("#fnote")?.value || "" } }); st.fs = floorState(st.floor.floor); st.fVersions = (await api(`/api/mandate/${st.ws}/versions`)).versions; st.dirty = false; }, () => `Floor saved as version ${st.floor.version}.`);
  if (d.frestore) return run(async () => { st.floor = await api(`/api/mandate/${st.ws}/restore/${d.frestore}`, { method: "POST", body: {} }); st.fs = floorState(st.floor.floor); st.fVersions = (await api(`/api/mandate/${st.ws}/versions`)).versions; }, () => `Restored as version ${st.floor.version}.`);
  if (d.lane) { st.open = st.open === d.lane ? "" : d.lane; return run(async () => { if (st.open) await loadLane(st.open); }); }
  if (b.id === "save-lane") return run(async () => { st.lane = await api(`/api/bots/${st.open}/lane`, { method: "PUT", body: { lane: lanePayload(st.ls), note: app.querySelector("#lnote")?.value || "" } }); st.ls = laneState(st.lane.lane); st.lVersions = (await api(`/api/bots/${st.open}/lane/versions`)).versions; st.dirty = false; }, () => `Lane saved as version ${st.lane.version}.`);
  if (d.lrestore) return run(async () => { st.lane = await api(`/api/bots/${st.open}/lane/restore/${d.lrestore}`, { method: "POST", body: {} }); st.ls = laneState(st.lane.lane); st.lVersions = (await api(`/api/bots/${st.open}/lane/versions`)).versions; }, () => `Restored as version ${st.lane.version}.`);
  if (d.token) return run(async () => { const t = await api(`/api/bots/${d.token}/tokens`, { method: "POST", body: {} }); st.token = { bot: d.token, token: t.token }; st.bots = (await api("/api/bots")).bots; });
  if (d.revoke) {
    const [bot, tok] = d.revoke.split(":");
    if (!confirm("Revoke this token? The bot stops working with it at once.")) return;
    return run(async () => { await api(`/api/bots/${bot}/tokens/${tok}`, { method: "DELETE" }); st.bots = (await api("/api/bots")).bots; }, "Token revoked.");
  }
  if (d.retire) {
    if (!confirm("Retire this bot? Its tokens stop working. Its history stays.")) return;
    return run(async () => { await api(`/api/bots/${d.retire}`, { method: "DELETE" }); st.bots = (await api("/api/bots")).bots; if (st.open === d.retire) st.open = ""; }, "Bot retired.");
  }
  if (b.id === "dismiss-token") { st.token = null; draw(); }
}

/** The text of a shelf entry loads when its details open, so the list stays light. */
async function onShelfToggle(e) {
  const el = e.target;
  const id = el?.dataset?.shelf;
  if (!id || !el.open) return;
  const pre = el.querySelector("pre");
  if (!pre || pre.dataset.loaded) return;
  try {
    pre.textContent = (await api(`/api/shelf/${id}`)).body || "(no text: see the link)";
    pre.dataset.loaded = "1";
  } catch (error) {
    pre.textContent = error.message;
  }
}

/** Reload the lists after a decision without leaving the page. */
async function reload() {
  const keep = st.open;
  await load(true);
  st.open = keep && st.bots.some((x) => x.id === keep) ? keep : st.open;
}

/** Edit then lock: the proposed text opens in the editor of its lane (or the floor), and the save button becomes a lock. */
async function editProposal(id) {
  if (!st.pending.some((x) => x.id === id)) return;
  st.msg = "";
  st.err = "";
  let p;
  try {
    // Open from the server's merge onto the version locked now, never from the text the bot first wrote.
    p = await api(`/api/lane-proposals/${id}`);
    if (p.conflict) throw new Error(`This proposal no longer fits: ${p.conflict} Reject it, or ask the bot to propose again.`);
    if (p.kind === "lane") {
      st.open = p.proposed_by.bot_id;
      await loadLane(st.open);
      st.ls = laneState(p.proposed);
      st.editing = { id, kind: "lane", bot: st.open, base: p.current_version };
    } else {
      if (p.workspace !== st.ws) { st.ws = p.workspace; history.replaceState(null, "", `/mandate?ws=${st.ws}`); await load(true); }
      st.fs = floorState(p.proposed);
      st.editing = { id, kind: "floor", workspace: p.workspace, base: p.current_version };
    }
    st.dirty = true;
  } catch (error) {
    st.err = error.message;
  }
  draw();
  document.getElementById(p.kind === "lane" ? "save-lane" : "save-floor")?.scrollIntoView?.({ block: "center" });
}

async function addBot(e) {
  e.preventDefault();
  const name = app.querySelector("#botname").value;
  await run(async () => { await api("/api/bots", { method: "POST", body: { name } }); st.bots = (await api("/api/bots")).bots; }, "Bot added. Make a token for it.");
}

window.addEventListener("beforeunload", (e) => {
  if (st.dirty) e.preventDefault();
});

main();
