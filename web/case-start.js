// The "Start meeting" control on the Case page: Real or Practice, the meeting type (guessed from the case, one click to change) and
// its length, then the live screen. Practice uses the rehearsal engine: pick who plays the client, how hard, the language and where
// in the script to start; Kritt can play your side once it runs. A meeting that is still open asks: resume it, or end it and start a new one.
import { esc, api } from "/deals-util.js";
import { openChoice, startState } from "/case-start-model.js";
import { dossierHtml, wireDossier } from "/prep-dossier.js";
import { LANGS } from "/i18n.js";
import { MEETING_TYPES, TYPE_DEFAULT_SLOT, TYPE_LABELS } from "/phase-templates.js";
import { accountWords } from "/account-words.js";

export const startHtml = () => `<button type="button" class="btn-p" id="startmeet">Start meeting</button><a class="btn" id="resumemeet" hidden>Resume meeting</a><button type="button" class="ghost" id="endmeet" hidden>End meeting</button>
  <dialog id="startDlg"><form method="dialog" id="startForm"><h3>Start meeting</h3>
    <div id="openpick" hidden></div>
    <div class="modes" role="radiogroup" aria-label="Meeting mode">
      <label><input type="radio" name="mode" value="real" checked /> <b>Real</b> <span class="hint">A meeting with the client. Mic or call tab.</span></label>
      <label><input type="radio" name="mode" value="sim" /> <b>Practice</b> <span class="hint">Rehearse against a synthetic client. Nothing is saved to the case.</span></label></div>
    <div class="pulsepick" id="pulsepick"></div>
    <p class="hint" id="simMsg" role="status" hidden></p><div id="simopts" hidden></div><p class="error" id="startErr" role="alert"></p>
    <menu><button value="cancel">Cancel</button> <button id="startGo" value="ok">Start</button></menu></form></dialog>`;

const DIFF = { friendly: "Friendly: open and helpful", realistic: "Realistic: busy and polite", tough: "Tough: sceptical, holds back" };

/** The type guess and the slot: the guess comes with its reason, and one select changes it. */
function pulseHtml(p) {
  if (!p) return "";
  const slots = [...new Set([15, 20, 30, 45, 60, 75, 90, 120, p.slot_min])].sort((a, b) => a - b);
  const w = accountWords();
  return `<label class="f goalf"><span>${esc(w.goalLabel)}</span> <input id="mgoal" maxlength="240" placeholder="${esc(w.goalPlaceholder)}" autocomplete="off" /></label><p class="hint">${esc(w.goalHint)}</p>
    <label class="f"><span>Meeting type</span> <select id="mtype">${MEETING_TYPES.map((t) => `<option value="${t}" ${t === p.type ? "selected" : ""}>${esc(TYPE_LABELS[t])}${t === p.type ? " (guess)" : ""}</option>`).join("")}</select></label>
    <label class="f"><span>Length</span> <select id="mslot">${slots.map((n) => `<option value="${n}" ${n === p.slot_min ? "selected" : ""}>${n} min</option>`).join("")}</select></label>
    <p class="hint">${esc(p.reason || "")}${p.calendar_min ? "" : " Length is 30 minutes unless the case says otherwise."}</p>`;
}

function simHtml(sim, segments) {
  if (!sim.ready) return sim.needs_dossier ? `<p class="hint">Add what you have on this deal and Kritt builds the client from it.</p>${dossierHtml("startDossier")}` : "";
  const seg = segments.length ? `<label class="f"><span>Start from</span> <select id="startseg"><option value="">The beginning</option>${segments.map((s, i) => `<option value="${esc(s.id)}">${i + 1}. ${esc(s.title)}</option>`).join("")}</select></label>` : "";
  return `<p class="hint">Played from ${sim.source === "prep" ? "the prep case" : "the business case"}: ${esc(sim.source_title)}. Pick one to ${sim.max_panel} people.</p>
    <div class="picks">${sim.stakeholders.map((p) => `<label class="pick"><input type="checkbox" name="who" value="${esc(p.id)}" /> <span><b>${esc(p.name || p.id)}</b> <span class="hint">${esc(p.role || "")}${p.objections ? `, ${p.objections} objection${p.objections === 1 ? "" : "s"}` : ""}</span></span></label>`).join("")}</div>
    <label class="f"><span>Difficulty</span> <select id="diff">${sim.difficulties.map((d) => `<option value="${esc(d)}" ${d === "realistic" ? "selected" : ""}>${esc(DIFF[d] || d)}</option>`).join("")}</select></label>
    <label class="f"><span>Meeting language</span> <select id="startlang"><option value="">Case language</option>${LANGS.map((l) => `<option value="${esc(l.code)}">${esc(l.native)}</option>`).join("")}</select></label>${seg}`;
}

export function wireStart(app, ws, id) {
  const dlg = app.querySelector("#startDlg");
  const btn = app.querySelector("#startmeet");
  if (!dlg || !btn) return;
  const err = (m) => { app.querySelector("#startErr").textContent = m || ""; };
  let opts = null;
  const live = (mode, m) => `/case/${ws}/${id}/live?mode=${mode}${m ? `&m=${m}` : ""}`;
  const reload = () => api(`/api/deal-cases/${ws}/${id}/live/options`).then((o) => {
    opts = o;
    const a = app.querySelector("#resumemeet");
    const end = app.querySelector("#endmeet");
    a.hidden = end.hidden = !o.running;
    if (o.running) a.href = o.running.url;
  }).catch((e) => err(e.message));
  let load = reload();
  const mode = () => dlg.querySelector('input[name="mode"]:checked').value;
  const picked = () => dlg.querySelectorAll('input[name="who"]:checked').length;
  /** The one message, and Start on or off. The message shows once, here, never again as an error. */
  const refresh = () => {
    const state = startState(opts, resuming() ? "real" : mode(), picked());
    dlg.querySelector("#simMsg").textContent = state.message;
    dlg.querySelector("#simMsg").hidden = !state.message;
    dlg.querySelector("#startGo").disabled = !state.canStart && !resuming();
  };
  const resuming = () => Boolean(opts?.running) && dlg.querySelector('input[name="openpick"]:checked')?.value !== "new";
  const sync = () => {
    const pick = openChoice(opts?.running);
    const box0 = dlg.querySelector("#openpick");
    if (pick && !box0.innerHTML) {
      box0.innerHTML = `<p class="hint">${esc(pick.text)}</p><label style="display:block"><input type="radio" name="openpick" value="resume" checked /> ${esc(pick.resume)}</label><label style="display:block"><input type="radio" name="openpick" value="new" /> ${esc(pick.fresh)}</label>`;
      box0.querySelectorAll("input").forEach((r) => (r.onchange = sync));
    }
    box0.hidden = !pick;
    const resume = resuming();
    dlg.querySelector(".modes").hidden = resume;
    dlg.querySelector("#pulsepick").hidden = resume;
    dlg.querySelector("#startGo").textContent = resume ? "Resume" : pick ? "End it and start" : "Start";
    const sim = mode() === "sim" && !resume;
    const box = dlg.querySelector("#simopts");
    box.hidden = !sim;
    if (opts && !dlg.querySelector("#mtype")) {
      dlg.querySelector("#pulsepick").innerHTML = pulseHtml(opts.pulse);
      // A workshop is a long session: picking it offers 75 minutes. The seller can still change the length.
      dlg.querySelector("#mtype").onchange = (e) => { dlg.querySelector("#mslot").value = String(TYPE_DEFAULT_SLOT[e.target.value] || opts.pulse.slot_min); };
    }
    if (sim && opts) {
      box.innerHTML = simHtml(opts.sim, opts.script_segments || []);
      const d = box.querySelector("#startDossier");
      if (d) wireDossier(d, { ws, deal: id, onDone: async () => { await reload(); sync(); } });
    }
    dlg.querySelectorAll('input[name="who"]').forEach((b) => (b.onchange = () => {
      if (picked() > opts.sim.max_panel) { b.checked = false; err(`${opts.sim.max_panel} at most.`); } else err("");
      refresh();
    }));
    refresh();
  };
  dlg.querySelectorAll('input[name="mode"]').forEach((r) => (r.onchange = sync));
  btn.onclick = async () => { load = reload(); await load; err(""); dlg.querySelector("#pulsepick").innerHTML = ""; dlg.querySelector("#openpick").innerHTML = ""; sync(); dlg.showModal(); };
  app.querySelector("#endmeet").onclick = async (e) => {
    if (!opts?.running || !confirm("End this meeting? It becomes a read-only record on the case.")) return;
    e.target.disabled = true;
    try {
      await api(`/api/live/${opts.running.id}/end`, { method: "POST", body: {} });
      location.reload();
    } catch (error) {
      e.target.disabled = false;
      alert(error.message);
    }
  };
  dlg.querySelector("#startGo").onclick = async (e) => {
    e.preventDefault();
    if (resuming()) return void location.assign(opts.running.url);
    const mode = dlg.querySelector('input[name="mode"]:checked').value;
    const body = { mode, meeting_type: dlg.querySelector("#mtype")?.value, slot_min: Number(dlg.querySelector("#mslot")?.value) || undefined, goal: dlg.querySelector("#mgoal")?.value.trim() || undefined };
    if (opts?.running) Object.assign(body, { new: true, replace: opts.running.id });
    if (mode === "sim") {
      body.stakeholder_ids = [...dlg.querySelectorAll('input[name="who"]:checked')].map((b) => b.value);
      body.difficulty = dlg.querySelector("#diff")?.value;
      body.language = dlg.querySelector("#startlang")?.value || undefined;
      body.start_segment = dlg.querySelector("#startseg")?.value || undefined;
      if (!startState(opts, "sim", body.stakeholder_ids.length).canStart) return;
    }
    err("");
    dlg.querySelector("#startGo").disabled = true;
    try {
      const out = await api(`/api/deal-cases/${ws}/${id}/live`, { method: "POST", body });
      location.assign(live(mode, out.meeting.id));
    } catch (error) {
      err(error.message);
      refresh();
    }
  };
  // A bare link to the live screen with no meeting running (an old station link) opens this dialog.
  if (new URLSearchParams(location.search).get("start") === "1" && !btn.hidden) load.then(() => btn.click());
}
