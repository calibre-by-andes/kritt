// /rehearse/:caseId: practice a meeting against a synthetic prospect built from the case model (text).
// Setup, live chat with the station panel beside it, then a scorecard. Past rehearsals replay read-only.
// mountRehearse(container, opts) draws it into a container (the Practice section of a Case's Prep tab); the standalone page runs only
// where #app has data-standalone.
import { esc, api, topbar, pickWorkspace } from "/deals-util.js";
import { setNavUser } from "/nav.js";
import { LANGS } from "/i18n.js";
import { injectStyles } from "/prep.js";
import { drawView } from "/station-view.js";
import { clampTurns, hintTarget, isDuplicateSend, MAX_AUTOPLAY, runAutoplay, TYPE_LABEL, CLOSED_NOTE } from "/coach-core.js";
import { scorecard } from "/scorecard.js";
import { nextListHtml } from "/case-view.js";

let app = document.querySelector("#app");
const st = { embedded: false, dealId: "", lastSent: { text: "", at: 0 }, id: "", ws: "", list: [], me: null, c: null, model: null, script: null, past: [], run: null, turns: [], card: null, busy: false, err: "", cost: 0, source: null, replay: false,
  coachOn: store("kritt.coach") !== "off", coach: { sug: null, busy: false, note: "" }, segment: "", auto: { mode: "step", n: 6, played: 0, running: false, paused: false, note: "", release: null, inflight: false } };
function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* private mode */ } return null; }
const money = (n) => `$${Number(n).toFixed(Number(n) < 0.1 ? 3 : 2)}`;
const bar = () => (st.embedded ? "" : topbar("prep", st.ws, st.list));
const wrapOpen = () => (st.embedded ? '<div class="ps-embed rh">' : `${bar()}<main class="ps rh">`);
const wrapClose = () => (st.embedded ? "</div>" : "</main>");
const when = (iso) => new Date(iso).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
const DIFF = { friendly: "Friendly: open and helpful", realistic: "Realistic: busy and polite", tough: "Tough: sceptical, holds back" };

async function main() {
  let me = null;
  try { me = await api("/api/auth/me"); } catch { /* below */ }
  if (!me?.user || me.user.status !== "active" || me.user.consent_required) return location.replace("/");
  st.me = me;
  setNavUser(me.user, me.pending_count);
  st.list = me.adapters?.crm || [];
  st.ws = st.list.length ? pickWorkspace(st.list) : "";
  st.id = location.pathname.split("/")[2];
  window.kritt?.setContext({ page: "prep", workspace: st.ws, case_id: st.id });
  return open(new URLSearchParams(location.search).get("r"));
}

async function open(runId) {
  injectStyles();
  try {
    st.c = await api(`/api/cases/${st.id}`);
    st.model = st.c.model?.model || null;
    st.script = (await api(`/api/cases/${st.id}/script`).catch(() => ({}))).script?.script || null;
    await loadPast();
    if (runId) return await openRun(runId);
    drawSetup();
  } catch (e) { app.innerHTML = `${wrapOpen()}<h1>Case not found</h1><p class="banner err">${esc(e.message)}</p>${wrapClose()}`; }
}

/** Reload the setup after the case model changed, unless a rehearsal is open. */
export function refreshRehearse() { return !st.embedded || st.run ? undefined : open(""); }

/** Mount practice for one prep case into a container. opts: { id, ws, list, me, run, dealId } where run opens a past rehearsal and dealId sends a new practice to the live screen. */
export function mountRehearse(container, opts) {
  closeSource();
  app = container;
  Object.assign(st, { embedded: true, next: opts.next || [], dealId: opts.dealId || "", id: opts.id, ws: opts.ws, list: opts.list || [], me: opts.me || null, run: null, turns: [], card: null, busy: false, err: "", cost: 0, replay: false });
  return open(opts.run || "");
}

async function loadPast() { st.past = (await api(`/api/cases/${st.id}/rehearsals`)).rehearsals; }
const head = (sub) => `${wrapOpen()}${st.embedded ? "<h2>Practice</h2>" : `<p class="crumb"><a href="/prep/${esc(st.id)}">&larr; ${esc(st.c.case.title)}</a></p><h1>Rehearse</h1>`}${sub}`;

// ---------- setup ----------

function drawSetup() {
  closeSource();
  const people = st.model?.stakeholders || [];
  if (!st.model || !people.length) {
    app.innerHTML = `${head(`<p class="banner">Build the case model first. The prospect is played from its stakeholders.</p>${st.embedded ? "" : `<p><a class="btn-p" href="/prep/${esc(st.id)}">Open the case</a></p>`}`)}${wrapClose()}`;
    return;
  }
  const lang = st.c.case.language;
  const segs = st.script?.segments || [];
  app.innerHTML = `${head(`<p class="hint">A synthetic prospect, built only from your case model, answers in character. It says "I don't know" where the case is silent. Everything goes on a practice board that never reaches the CRM.</p>
    <section class="sec"><h2>Who plays the prospect</h2><p class="hint">Pick one to three. With more than one, the prospect says who speaks each turn.</p>
      <div class="picks">${people.map((p) => `<label class="pick"><input type="checkbox" name="who" value="${esc(p.id)}"/> <span><b>${esc(p.name || p.id)}</b><br><span class="hint">${esc(p.role || "")}${p.objections?.length ? ` · ${p.objections.length} objection${p.objections.length === 1 ? "" : "s"}` : ""}</span></span></label>`).join("")}</div>
      <div class="cols"><label class="f"><span>Difficulty</span><select id="diff">${Object.entries(DIFF).map(([k, v]) => `<option value="${k}" ${k === "realistic" ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></label>
        <label class="f"><span>Meeting language</span><select id="rh-lang"><option value="" >Case language (${esc(lang === "auto" ? "auto" : lang)})</option>${LANGS.map((l) => `<option value="${esc(l.code)}">${esc(l.native)}</option>`).join("")}</select></label>
        <label class="f"><span>Start from</span><select id="seg"><option value="">The beginning</option>${segs.map((s, i) => `<option value="${esc(s.id)}">${i + 1}. ${esc(s.title)}</option>`).join("")}</select></label></div>
      <p class="row"><button type="button" class="btn-p" id="start">Start rehearsal</button><span class="error" id="err" role="alert"></span></p>
      <p class="hint">The prospect uses Sonnet at low effort, typically a cent or two per turn. It counts toward the same monthly cap as Ask Kritt and shows separately on your Account page. ${st.script ? "" : st.embedded ? "Write a script above to start from a segment." : `Write a <a href="/prep/${esc(st.id)}/script">script</a> to start from a segment.`}</p></section>
    ${st.past.length ? `<section class="sec"><h2>Past rehearsals</h2><ul class="past">${st.past.map((r) => `<li><a href="${st.embedded ? "#prep" : `/rehearse/${esc(st.id)}?r=${esc(r.id)}`}" data-run="${esc(r.id)}"><b>${esc(when(r.created_at))}</b></a> <span class="hint">${esc(r.stakeholders.join(", "))} · ${esc(r.difficulty)} · ${r.turns} turns${r.autoplay_only ? " · autoplay, not scored" : ""}${r.score ? ` · ${r.score.checks_filled}/${r.score.checks_total} checks · ${r.score.objections_handled}/${r.score.objections_raised} objections handled` : r.status === "running" ? " · not ended" : ""} · ${money(r.cost_usd)}</span></li>`).join("")}</ul></section>` : ""}`)}${wrapClose()}`;
  app.querySelectorAll("[data-run]").forEach((a) => { if (st.embedded) a.onclick = (e) => { e.preventDefault(); openRun(a.dataset.run); }; });
  app.querySelectorAll('input[name="who"]').forEach((b) => (b.onchange = () => {
    const on = [...app.querySelectorAll('input[name="who"]:checked')];
    if (on.length > 3) { b.checked = false; app.querySelector("#err").textContent = "Three at most."; }
  }));
  app.querySelector("#start").onclick = async () => {
    const ids = [...app.querySelectorAll('input[name="who"]:checked')].map((b) => b.value);
    if (!ids.length) return void (app.querySelector("#err").textContent = "Pick who plays the prospect.");
    try {
      const options = { stakeholder_ids: ids, difficulty: app.querySelector("#diff").value, language: app.querySelector("#rh-lang").value || undefined, start_segment: app.querySelector("#seg").value || undefined };
      // On a deal's Case, practice runs on the live screen (one engine, one layout). A prep case with no deal keeps this page.
      if (st.dealId) return location.assign((await api(`/api/deal-cases/${st.ws}/${st.dealId}/live`, { method: "POST", body: { mode: "sim", case_id: st.id, ...options } })).meeting.url);
      const out = await api(`/api/cases/${st.id}/rehearsals`, { method: "POST", body: options });
      if (!st.embedded) history.replaceState(null, "", `/rehearse/${st.id}?r=${out.rehearsal.id}`);
      adopt(out);
    } catch (e) { app.querySelector("#err").textContent = e.message; }
  };
}

// ---------- run and replay ----------

async function openRun(id) { adopt(await api(`/api/rehearsals/${id}`)); }

function adopt(out) {
  st.run = out.rehearsal;
  st.turns = out.turns;
  st.card = out.scorecard;
  st.replay = out.rehearsal.status === "ended";
  st.cost = out.rehearsal.cost_usd;
  st.err = "";
  panel.st = { lang: "en", expanded: new Set(), ptsOpen: new Set(), prev: {} };
  st.coach = { sug: null, busy: false, note: "" };
  st.segment = out.rehearsal.start_segment || st.script?.segments?.[0]?.id || "";
  st.auto = { ...st.auto, played: 0, running: false, paused: false, note: "", release: null, inflight: false };
  drawRun();
  panelDraw(out.station, true);
  if (!st.replay) { openSource(); refreshCoach(); }
}

const who = (t) => (t.role === "seller" ? (t.autoplay ? "Kritt playing you" : "You") : t.speaker);
const bubble = (t, showObj) => `<div class="msg ${t.role}${t.autoplay ? " autoplay" : ""}" dir="auto"><span class="who">${esc(who(t))}${t.autoplay ? ' <span class="chip auto">autoplay</span>' : ""}</span><p>${esc(t.text)}</p>${showObj && t.objections?.length ? `<span class="obj">Objection raised: ${t.objections.map(esc).join(", ")}</span>` : ""}</div>`;

function drawRun() {
  const r = st.run;
  app.innerHTML = `${head(`<p class="hint">${esc(r.stakeholders.join(", "))} · ${esc(r.difficulty)}${st.replay ? ` · ${esc(when(r.created_at))} · replay` : ""} · <span id="cost">${money(st.cost)}</span> so far</p>
    <div class="rh-grid"><section class="rh-chat sec"><div id="log" class="log" role="log" aria-live="polite">${st.turns.map((t) => bubble(t, st.replay)).join("") || '<p class="hint">You speak first. Say your opening.</p>'}</div>
      ${st.replay ? `<p class="row"><a class="btn" id="newrun" href="/rehearse/${esc(st.id)}">New rehearsal</a><button type="button" class="ghost danger" id="del">Delete this rehearsal</button></p>` : `${st.next?.length ? `<details class="stillask" open><summary>Still to ask</summary>${nextListHtml(st.next)}</details>` : ""}<div id="coachbox" class="coachbox"></div><div id="autobox" class="autobox"></div><div class="compose"><textarea id="say" rows="2" maxlength="1500" placeholder="What do you say? Ctrl+Enter sends." dir="auto" ${st.busy ? "disabled" : ""}></textarea>
        <p class="row"><button type="button" class="btn-p" id="send" ${st.busy ? "disabled" : ""}>${st.busy ? '<span class="spin"></span>Answering…' : "Send"}</button><button type="button" class="ghost" id="end" ${st.busy ? "disabled" : ""}>End and score</button><span class="error" id="err" role="alert">${esc(st.err)}</span></p></div>`}
      ${st.card ? scorecard(st.card) : ""}</section>
      <aside class="rh-panel" aria-label="Station"><p class="hint">Station: what the board has captured${st.replay ? "" : ", live"}.</p>
        <div class="talk"><div class="talkbar"><i id="you"></i></div><div class="talklabel"><b id="youPct" dir="ltr">–</b> <span id="talkYou">you</span> · <b id="themPct" dir="ltr">–</b> <span id="talkThem">them</span></div></div>
        <section class="mapwrap" id="mapwrap"></section><main id="grid" class="grid"></main></aside></div>`)}${wrapClose()}`;
  const log = app.querySelector("#log");
  log.scrollTop = log.scrollHeight;
  app.querySelector("#send")?.addEventListener("click", send);
  app.querySelector("#say")?.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
  app.querySelector("#end")?.addEventListener("click", end);
  app.querySelector("#del")?.addEventListener("click", async () => {
    if (!confirm("Delete this rehearsal and its practice board?")) return;
    await api(`/api/rehearsals/${st.run.id}`, { method: "DELETE" });
    if (st.embedded) { closeSource(); await loadPast(); drawSetup(); } else location.assign(`/rehearse/${st.id}`);
  });
  const again = app.querySelector("#newrun");
  if (again && st.embedded) again.onclick = async (e) => { e.preventDefault(); closeSource(); await loadPast(); drawSetup(); };
  app.querySelector("#say")?.focus();
  drawCoach();
  drawAuto();
  panel.root = app.querySelector(".rh-panel");
  panel.st.$ = (id) => panel.root.querySelector(`#${id}`);
  panel.st.dirTarget = panel.root;
}

const panel = { root: null, st: { lang: "en", expanded: new Set(), ptsOpen: new Set(), prev: {} } };
function panelDraw(view, keep) {
  if (!panel.root || !view?.topics) return;
  drawView(panel.st, view, keep);
}

function openSource() {
  closeSource();
  st.source = new EventSource(`/api/boards/${st.run.board_id}/events`);
  st.source.addEventListener("station", (e) => panelDraw(JSON.parse(e.data)));
}
function closeSource() { st.source?.close(); st.source = null; }

async function send() {
  const box = app.querySelector("#say");
  const text = box.value.trim();
  if (!text || st.busy) return;
  // The same line sent twice inside ten seconds is a double tap: drop it.
  if (isDuplicateSend({ text, lastText: st.lastSent.text, lastAt: st.lastSent.at, now: Date.now() })) { box.value = ""; st.err = "That line was just sent."; drawRunKeep(); return; }
  st.lastSent = { text, at: Date.now() };
  st.busy = true;
  st.coach.sug = null;
  st.turns.push({ role: "seller", speaker: "seller", text, objections: [] });
  const typed = text;
  drawRunKeep();
  try {
    const out = await api(`/api/rehearsals/${st.run.id}/turn`, { method: "POST", body: { text } });
    st.turns.pop();
    st.turns.push(...out.turns);
    st.cost += out.usage.cost_usd;
    st.err = "";
    st.busy = false;
    drawRunKeep();
    app.querySelector("#cost").textContent = `${money(st.cost)} (${money(out.usage.cost_usd)} this turn)`;
    refreshCoach();
  } catch (e) {
    st.turns.pop();
    st.busy = false;
    st.err = e.message;
    st.lastSent = { text: "", at: 0 }; // a failed send may be tried again at once
    drawRunKeep();
    app.querySelector("#say").value = typed;
  }
}

/** Redraw the chat without losing the station panel. */
function drawRunKeep() {
  const view = panel.st.view;
  drawRun();
  if (view) panelDraw(view, true);
}

async function end() {
  if (!confirm("End the rehearsal and score it? This uses one more model call.")) return;
  st.busy = true;
  drawRunKeep();
  try {
    const out = await api(`/api/rehearsals/${st.run.id}/end`, { method: "POST" });
    closeSource();
    st.busy = false;
    adopt(out);
    app.querySelector(".rh-chat")?.scrollIntoView({ block: "end" });
  } catch (e) { st.busy = false; st.err = e.message; drawRunKeep(); }
}

// ---------- coach and autoplay ----------

const segIndex = () => Math.max(0, (st.script?.segments || []).findIndex((x) => x.id === st.segment));

function followHint(hint) {
  const segs = st.script?.segments || [];
  const to = hintTarget(hint, segs, segIndex());
  if (to >= 0 && segs[to]) st.segment = segs[to].id;
}

/** Ask the coach for the next line. Only the card is redrawn, so a half-typed answer stays. */
async function refreshCoach() {
  if (!st.coachOn || st.replay || !st.run) return drawCoach();
  st.coach = { sug: null, busy: true, note: "" };
  drawCoach();
  const id = st.run.id;
  try {
    const out = await api(`/api/rehearsals/${id}/coach`, { method: "POST", body: { segment_id: st.segment || undefined } });
    if (!st.run || st.run.id !== id) return;
    st.coach = out.off ? { sug: null, busy: false, note: out.note } : out.closed ? { sug: null, busy: false, note: out.note || CLOSED_NOTE } : { sug: out.suggestion, busy: false, note: out.suggestion ? "" : out.note || "The coach had no line. It tries again after the next turn." };
    if (!out.off) { st.cost += out.cost_usd || 0; const c = app.querySelector("#cost"); if (c) c.textContent = money(st.cost); }
  } catch (e) { st.coach = { sug: null, busy: false, note: e.message }; }
  drawCoach();
}

function useLine(text, hint) {
  const box = app.querySelector("#say");
  if (box) { box.value = text; box.focus(); }
  followHint(hint);
}

function drawCoach() {
  const box = app.querySelector("#coachbox");
  if (!box) return;
  const c = st.coach, sug = c.sug;
  const toggle = `<label class="coachtog"><input type="checkbox" id="coachon" ${st.coachOn ? "checked" : ""}/> Coach</label>`;
  if (!st.coachOn) box.innerHTML = `<div class="coach off"><span class="hint">Say next coach is off.</span>${toggle}</div>`;
  else if (c.busy) box.innerHTML = `<div class="coach off" aria-busy="true"><span class="hint"><span class="spin"></span>Finding the best next line…</span>${toggle}</div>`;
  else if (!sug) box.innerHTML = `<div class="coach off"><span class="hint">${esc(c.note || "Say next appears after each answer.")}</span>${toggle}</div>`;
  else box.innerHTML = `<div class="coach" role="region" aria-label="Say next"><div class="chead"><b>Say next</b><span class="chip">${esc(TYPE_LABEL[sug.type] || sug.type)}</span>${toggle}</div>
      <p class="csay" dir="auto" id="csay">${esc(sug.say)}</p><p class="cwhy hint">${esc(sug.why)}</p>
      <p class="row"><button type="button" class="btn-p" id="cuse">Use</button>${sug.alternatives.map((a, i) => `<button type="button" class="ghost calt" data-i="${i}" dir="auto">${esc(a)}</button>`).join("")}</p></div>`;
  box.querySelector("#coachon")?.addEventListener("change", (e) => {
    st.coachOn = e.target.checked;
    store("kritt.coach", st.coachOn ? "on" : "off");
    if (st.coachOn) refreshCoach(); else { st.coach = { sug: null, busy: false, note: "" }; drawCoach(); }
  });
  box.querySelector("#cuse")?.addEventListener("click", () => useLine(sug.say, sug.segment_hint));
  box.querySelectorAll(".calt").forEach((b) => b.addEventListener("click", () => useLine(sug.alternatives[Number(b.dataset.i)], "stay")));
}

function drawAuto() {
  const box = app.querySelector("#autobox");
  if (!box) return;
  const a = st.auto, left = Math.max(0, MAX_AUTOPLAY - st.turns.filter((t) => t.autoplay).length);
  box.innerHTML = `<details class="auto" ${a.running || a.played ? "open" : ""}><summary>Autoplay: let Kritt play your side</summary>
    <p class="hint">Kritt uses the coach's line as your turn and the prospect answers. Autoplay turns are marked, and the scorecard does not score them as yours. ${left} turn${left === 1 ? "" : "s"} left in this rehearsal.</p>
    <p class="row"><label class="f"><span>Turns</span><select id="an" ${a.running ? "disabled" : ""}>${[2, 4, 6, 8, 12, 16, 20, 24].map((n) => `<option ${n === a.n ? "selected" : ""}>${n}</option>`).join("")}</select></label>
      <label class="f"><span>Pace</span><select id="am" ${a.running ? "disabled" : ""}><option value="step" ${a.mode === "step" ? "selected" : ""}>Step by step</option><option value="auto" ${a.mode === "auto" ? "selected" : ""}>Continuous</option></select></label>
      ${a.running ? `${a.mode === "step" && a.release ? `<button type="button" class="btn-p" id="anext">Next turn</button>` : ""}${a.mode === "auto" ? `<button type="button" id="apause">${a.paused ? "Resume" : "Pause"}</button>` : ""}<button type="button" class="ghost" id="astop">Stop</button>` : `<button type="button" class="btn-p" id="astart" ${left ? "" : "disabled"}>Start autoplay</button>`}
      <span class="hint" role="status">${a.running ? `${a.played} of ${a.n} played${a.paused ? " · paused" : ""}` : a.played ? `${a.played} played` : ""}</span></p>
    ${a.closed ? `<p class="hint" role="status">${esc(CLOSED_NOTE)}</p>` : ""}${a.note ? `<p class="error" role="alert">${esc(a.note)}</p>` : ""}</details>`;
  box.querySelector("#an")?.addEventListener("change", (e) => { a.n = clampTurns(e.target.value); });
  box.querySelector("#am")?.addEventListener("change", (e) => { a.mode = e.target.value === "auto" ? "auto" : "step"; });
  box.querySelector("#astart")?.addEventListener("click", startAuto);
  box.querySelector("#anext")?.addEventListener("click", () => { const r = a.release; a.release = null; drawAuto(); r?.(true); });
  box.querySelector("#apause")?.addEventListener("click", () => { a.paused = !a.paused; if (!a.paused && !a.looping) loopAuto(a.n - a.played); drawAuto(); });
  box.querySelector("#astop")?.addEventListener("click", () => { a.running = false; a.paused = false; const r = a.release; a.release = null; r?.(false); drawAuto(); });
}

function startAuto() {
  const a = st.auto;
  if (a.running || st.busy) return;
  Object.assign(a, { played: 0, paused: false, note: "", closed: false, running: true });
  st.coach = { sug: null, busy: false, note: "" };
  drawCoach();
  loopAuto(a.n);
}

/** The autoplay loop. Pausing lets the turn in flight finish, then stops; resuming starts the loop again for the turns left. */
async function loopAuto(n) {
  const a = st.auto;
  a.looping = true;
  drawAuto();
  const res = await runAutoplay({
    n,
    isPaused: () => a.paused || !a.running,
    beforeStep: a.mode === "step" ? () => new Promise((go) => { a.release = go; drawAuto(); }) : undefined,
    step: async () => {
      st.busy = true;
      drawRunKeep();
      app.querySelector("#say")?.setAttribute("disabled", "");
      try {
        const out = await api(`/api/rehearsals/${st.run.id}/autoplay`, { method: "POST", body: { segment_id: st.segment || undefined } });
        if (out.off) { a.note = out.note; return { stop: "off" }; }
        // The next step is agreed and the closing line is said: the meeting is over, so autoplay stops.
        if (out.closed) { a.closed = true; st.cost += out.cost_usd || 0; return { stop: "closed" }; }
        st.turns.push(...out.turns);
        st.cost += out.usage.cost_usd + (out.coach?.cost_usd || 0);
        if (out.coach?.suggestion) followHint(out.coach.suggestion.segment_hint);
        a.played++;
        return {};
      } catch (e) {
        a.note = e.message;
        return { stop: "error" };
      } finally {
        st.busy = false;
        drawRunKeep();
      }
    },
  });
  a.looping = false;
  if (res.reason !== "paused") a.running = false;
  drawAuto();
  if (!a.running && !st.replay) refreshCoach();
}

if (document.querySelector("#app[data-standalone]")) main();
