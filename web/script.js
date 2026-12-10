// /prep/:caseId/script: generate, edit and export the karaoke script of a case. One working copy; Save appends a version.
// mountScript(container, opts) draws it into a container (the Prep tab of a Case); the standalone page runs only where #app has data-standalone.
import { esc, api, topbar, pickWorkspace } from "/deals-util.js";
import { setNavUser } from "/nav.js";

let app = document.querySelector("#app");
const st = { embedded: false, id: "", ws: "", list: [], data: null, script: null, dirty: false, busy: false, msg: "", err: false, caseTitle: "", hasModel: false };
const KINDS = ["opening", "discovery", "demo", "objection", "close"];
const TOPICS = [["", "None"], ["objective", "Objective"], ["problems", "Problems"], ["visionmatch", "VisionMatch"], ["value", "Value"], ["power", "Power"], ["plan", "Plan"]];
const lines = (t) => String(t).split("\n").map((x) => x.trim()).filter(Boolean);
const clone = (x) => JSON.parse(JSON.stringify(x));
const bar = () => (st.embedded ? "" : topbar("prep", st.ws, st.list));
/** The frame: a <main> on its own page, a plain block inside a Case tab. */
const shell = (inner) => (st.embedded ? `<div class="ps-embed">${inner}</div>` : `${bar()}<main class="ps">${inner}</main>`);

async function main() {
  let me = null;
  try { me = await api("/api/auth/me"); } catch { /* below */ }
  if (!me?.user || me.user.status !== "active" || me.user.consent_required) return location.replace("/");
  setNavUser(me.user, me.pending_count);
  st.list = me.adapters?.crm || [];
  st.ws = st.list.length ? pickWorkspace(st.list) : "";
  st.id = location.pathname.split("/")[2];
  window.kritt?.setContext({ page: "prep", workspace: st.ws, case_id: st.id });
  return open();
}

async function open() {
  try {
    const c = await api(`/api/cases/${st.id}`);
    st.caseTitle = c.case.title;
    st.hasModel = Boolean(c.model);
    await load();
  } catch (error) { app.innerHTML = shell(`<h1>Case not found</h1><p class="banner err">${esc(error.message)}</p>`); }
}

/** Reload after the case model changed, unless there are unsaved edits or a script is being written. */
export function refreshScript() { return !st.embedded || st.dirty || st.busy ? undefined : open(); }

/** Mount the script editor for one prep case into a container. opts: { id, ws, list }. */
export function mountScript(container, opts) {
  app = container;
  Object.assign(st, { embedded: true, id: opts.id, ws: opts.ws, list: opts.list || [], data: null, script: null, dirty: false, busy: false, msg: "", err: false });
  return open();
}

async function load() {
  st.data = await api(`/api/cases/${st.id}/script`);
  st.script = st.data.script ? clone(st.data.script.script) : null;
  st.dirty = false;
  draw();
}

const field = (label, html) => `<label class="f"><span>${label}</span>${html}</label>`;
const opts = (list, cur) => list.map(([v, n]) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(n)}</option>`).join("");

function segCard(s, i) {
  const who = [["", "Anyone"], ...st.data.stakeholders.map((x) => [x.id, x.name || x.id])];
  const checks = st.data.checklist.map((c) => `<label class="check"><input type="checkbox" data-f="check" data-i="${i}" value="${esc(c.key)}" ${s.checks.includes(c.key) ? "checked" : ""}/> ${esc(c.label)}</label>`).join("");
  return `<details class="sgm sec" ${i < 2 ? "open" : ""}><summary><b>${i + 1}. ${esc(s.title)}</b> <span class="hint">${esc(s.kind)} · ${s.minutes} min</span></summary>
    <div class="cols">${field("Title", `<input data-f="title" data-i="${i}" value="${esc(s.title)}" maxlength="120"/>`)}
      ${field("Minutes", `<input data-f="minutes" data-i="${i}" type="number" min="1" max="120" value="${s.minutes}"/>`)}
      ${field("Kind", `<select data-f="kind" data-i="${i}">${opts(KINDS.map((k) => [k, k]), s.kind)}</select>`)}
      ${field("Topic", `<select data-f="topic" data-i="${i}">${opts(TOPICS, s.topic)}</select>`)}
      ${field("Aimed at", `<select data-f="stakeholder" data-i="${i}">${opts(who, s.stakeholder)}</select>`)}</div>
    ${field("Lines to say (one per line)", `<textarea data-f="lines" data-i="${i}" rows="3" dir="auto">${esc(s.lines.join("\n"))}</textarea>`)}
    ${field("Questions (primary | follow up, one per line)", `<textarea data-f="questions" data-i="${i}" rows="2" dir="auto">${esc(s.questions.map((q) => (q.follow_up ? `${q.primary} | ${q.follow_up}` : q.primary)).join("\n"))}</textarea>`)}
    ${s.kind === "demo" ? field("Steps (on-screen action | line | point | expected reaction, one per line)", `<textarea data-f="steps" data-i="${i}" rows="4" dir="auto">${esc(s.steps.map((x) => [x.action, x.line, x.point, x.reaction].join(" | ")).join("\n"))}</textarea>`) : ""}
    ${field("Cue cards (if they say | then you, one per line)", `<textarea data-f="cues" data-i="${i}" rows="2" dir="auto">${esc(s.cue_cards.map((c) => `${c.if_they_say} | ${c.then_you}`).join("\n"))}</textarea>`)}
    <details><summary class="hint">Board checks this segment should fill (${s.checks.length})</summary><div class="checks18">${checks}</div></details>
    <p class="row"><button type="button" class="ghost mini" data-act="up" data-i="${i}" ${i ? "" : "disabled"}>Move up</button><button type="button" class="ghost mini" data-act="down" data-i="${i}" ${i < st.script.segments.length - 1 ? "" : "disabled"}>Move down</button><button type="button" class="ghost mini danger" data-act="del" data-i="${i}">Remove</button></p></details>`;
}

function draw() {
  const d = st.data;
  const sc = st.script;
  const total = sc ? sc.segments.reduce((a, s) => a + s.minutes, 0) : 0;
  const ver = d.script;
  app.innerHTML = shell(`${st.embedded ? "<h2>Script</h2>" : `<p class="crumb"><a href="/prep/${esc(st.id)}">&larr; ${esc(st.caseTitle)}</a></p><h1>Karaoke script</h1>`}
    <p class="hint">The meeting as timed segments, written from your case model. On the station, a board on this deal shows the current segment and moves on as its checks turn green.</p>
    <div id="sc-msg" role="${st.err ? "alert" : "status"}">${st.msg ? `<p class="banner ${st.err ? "err" : "ok"}">${esc(st.msg)}</p>` : ""}</div>
    ${d.stale ? `<p class="banner">The case model changed after this script was written. Regenerate, or keep editing this version.</p>` : ""}
    <section class="sec"><div class="row"><label class="f" style="margin:0"><span>Slot (minutes)</span><input id="sc-slot" type="number" min="5" max="480" value="${sc?.slot_min || 40}" style="width:90px"/></label>
      <button type="button" class="btn-p" id="sc-gen" ${st.busy || !st.hasModel ? "disabled" : ""}>${st.busy ? '<span class="spin"></span>Writing…' : ver ? "Regenerate" : "Generate script"}</button>
      ${ver ? `<a class="btn" href="/api/cases/${esc(st.id)}/script.md?version=${ver.version}" download>Export markdown</a><button type="button" class="btn" id="sc-print">Print</button>` : ""}
      ${st.hasModel && !st.embedded ? `<a class="btn" href="/rehearse/${esc(st.id)}">Rehearse</a>` : ""}</div>
      <p class="hint">${ver ? `Version ${ver.version}, ${ver.created_by === "seller" ? "edited by you" : "written by the model"}, ${esc(new Date(ver.created_at).toLocaleString("en"))}. ` : ""}Generating sends the case model to the Anthropic API (US) once and costs a few cents. The same model, slot and language is answered from the store.</p></section>
    ${sc ? `<p class="hint"><b>${sc.segments.length}</b> segments, <b>${total}</b> of ${sc.slot_min} minutes planned.</p><div id="sc-segs">${sc.segments.map(segCard).join("")}</div>
      <p><button type="button" class="ghost" id="sc-addseg">Add a segment</button></p>
      <div class="savebar"><span class="state ${st.dirty ? "dirty" : ""}">${st.dirty ? "Unsaved changes" : "All changes saved"}</span><span><button type="button" class="ghost" id="sc-discard" ${st.dirty ? "" : "disabled"}>Discard</button> <button type="button" class="btn-p" id="sc-save" ${st.dirty && !st.busy ? "" : "disabled"}>Save as version ${(ver?.version || 0) + 1}</button></span></div>` : `<p class="banner">${st.hasModel ? "No script yet. Generate one." : st.embedded ? "Build the case model first, in the case model above." : `Build the case model first, on the <a href="/prep/${esc(st.id)}">case page</a>.`}</p>`}
    ${d.versions.length ? `<section class="sec"><h2>Versions</h2><ul class="vers">${d.versions.map((v, i) => `<li><b>v${v.version}</b> <span class="hint">${v.created_by === "seller" ? "you" : "model"} · ${esc(new Date(v.created_at).toLocaleString("en"))}${i ? "" : " · newest"}</span> <button type="button" class="ghost mini" data-load="${v.version}">Load</button></li>`).join("")}</ul></section>` : ""}`);
  wire();
}

function say(text, err = false) {
  st.msg = text; st.err = err;
  const m = app.querySelector("#sc-msg");
  if (m) m.innerHTML = text ? `<p class="banner ${err ? "err" : "ok"}">${esc(text)}</p>` : "";
}
const mark = () => {
  st.dirty = true;
  const s = app.querySelector(".state");
  if (s) { s.textContent = "Unsaved changes"; s.classList.add("dirty"); }
  app.querySelector("#sc-save")?.removeAttribute("disabled");
  app.querySelector("#sc-discard")?.removeAttribute("disabled");
};

function apply(el) {
  const s = st.script.segments[Number(el.dataset.i)];
  const v = el.value;
  const parts = (l) => l.split("|").map((x) => x.trim());
  switch (el.dataset.f) {
    case "title": s.title = v; break;
    case "minutes": s.minutes = Math.max(1, Math.min(120, Number(v) || 1)); break;
    case "kind": s.kind = v; mark(); return draw();
    case "topic": s.topic = v; break;
    case "stakeholder": s.stakeholder = v; break;
    case "lines": s.lines = lines(v); break;
    case "questions": s.questions = lines(v).map((l) => { const [p, f] = parts(l); return { primary: p, follow_up: f || "" }; }); break;
    case "cues": s.cue_cards = lines(v).map((l) => { const [a, b] = parts(l); return { if_they_say: a, then_you: b || "" }; }); break;
    case "steps": s.steps = lines(v).map((l) => { const [a, b, c, d] = parts(l); return { action: a, line: b || "", point: c || "", reaction: d || "" }; }); break;
    case "check": s.checks = el.checked ? [...new Set([...s.checks, v])] : s.checks.filter((x) => x !== v); break;
  }
  mark();
}

function wire() {
  app.querySelectorAll("[data-f]").forEach((el) => {
    el.onchange = () => apply(el);
    if (el.tagName === "TEXTAREA" || el.type === "text") el.oninput = () => apply(el);
  });
  app.querySelectorAll("[data-act]").forEach((b) => (b.onclick = () => {
    const i = Number(b.dataset.i), segs = st.script.segments;
    if (b.dataset.act === "del") segs.splice(i, 1);
    else { const j = b.dataset.act === "up" ? i - 1 : i + 1; [segs[i], segs[j]] = [segs[j], segs[i]]; }
    mark(); draw();
  }));
  app.querySelector("#sc-addseg")?.addEventListener("click", () => {
    st.script.segments.push({ id: `n${Date.now() % 100000}`, kind: "discovery", title: "New segment", minutes: 3, topic: "", stakeholder: "", lines: [], questions: [], checks: [], cue_cards: [], steps: [] });
    mark(); draw();
  });
  app.querySelector("#sc-print")?.addEventListener("click", () => window.print());
  app.querySelector("#sc-discard")?.addEventListener("click", () => load());
  app.querySelectorAll("[data-load]").forEach((b) => (b.onclick = async () => {
    try { const v = await api(`/api/cases/${st.id}/script/${b.dataset.load}`); st.script = clone(v.script); mark(); draw(); say(`Version ${v.version} loaded into the editor. Save to make it the newest.`); } catch (e) { say(e.message, true); }
  }));
  app.querySelector("#sc-save")?.addEventListener("click", async () => {
    st.busy = true;
    try {
      st.data = await api(`/api/cases/${st.id}/script`, { method: "PUT", body: { base_version: st.data.script?.version ?? 0, script: st.script } });
      st.script = clone(st.data.script.script); st.dirty = false; st.busy = false; draw(); say("Saved.");
    } catch (e) { st.busy = false; say(e.message, true); }
  });
  app.querySelector("#sc-gen")?.addEventListener("click", async () => {
    if (st.dirty && !confirm("Unsaved edits are replaced in the editor by the new script. Go on?")) return;
    const slot = Number(app.querySelector("#sc-slot")?.value) || undefined;
    st.busy = true; draw();
    try {
      const out = await api(`/api/cases/${st.id}/script/generate`, { method: "POST", body: { slot_min: slot } });
      st.data = out; st.script = clone(out.script.script); st.dirty = false; st.busy = false; draw();
      say(out.cached ? "This script is already current for the case model and slot." : `Script written. Cost $${Number(out.cost_usd).toFixed(3)}.`);
    } catch (e) { st.busy = false; draw(); say(e.message, true); }
  });
}
if (document.querySelector("#app[data-standalone]")) main();
