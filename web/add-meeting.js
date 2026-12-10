// The one Add a meeting dialog. Opened from the top-bar button, the Case More menu and /deals?add=1 (the old /intake address).
// Three ways in: paste a transcript, upload a file (a transcript, or a recording that is transcribed), or start live. Every way picks a deal first,
// defaulting to the Case you are on; a meeting with no deal picks or creates one. Start live opens the Case live screen of that deal.
import { esc, api } from "/deals-util.js";
import { mountDealPicker } from "/deal-picker.js";
import { mountTranscript } from "/add-meeting-text.js";
import { classifyFile, fileProblem, sizeText } from "/upload-kinds.js";

const MODES = [["paste", "Paste a transcript"], ["upload", "Upload a file"], ["live", "Start live"]];
const GO = { paste: "Create the meeting", upload: "Create the meeting", live: "Start live" };
const SAMPLES = [["atelier.wav", "Atelier"], ["verksted.wav", "Verksted"], ["studio.wav", "Studio"]];
const isAudio = (f) => classifyFile(f) === "audio";
const ensureStyles = () => {
  for (const href of ["/add-meeting.css"]) if (!document.querySelector(`link[href="${href}"]`)) document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href }));
};

/** ctx: { ws (workspace to start in), deal (a deal id to start on), mode ("upload" opens on the file picker) }. Resolves when the dialog is shown. */
export async function openAddMeeting(ctx = {}) {
  ensureStyles();
  const me = await api("/api/auth/me");
  const list = me.adapters?.crm || [];
  if (!list.length) return;
  let ws = list.includes(ctx.ws) ? ctx.ws : list[0];
  let preset = null;
  if (ctx.deal) {
    try {
      const d = await api(`/api/crm/${ws}/deals/${ctx.deal}`);
      if (d.company) preset = { company: { id: d.company.id, name: d.company.name }, dealId: d.deal.id };
    } catch { /* no preset: the picker starts empty */ }
  }
  document.querySelector("#addDlg")?.remove();
  const dlg = document.createElement("dialog");
  dlg.id = "addDlg";
  dlg.setAttribute("aria-label", "Add a meeting");
  document.body.append(dlg);
  const st = { mode: "paste", people: [], file: null, busy: false };
  dlg.innerHTML = `<h2>Add a meeting</h2><p class="hint">Paste a transcript, upload a file, or start live. Every meeting belongs to a deal.</p>
    <div class="seg2" role="group" aria-label="How to add it">${MODES.map(([k, l]) => `<button type="button" data-mode="${k}" aria-pressed="${k === "paste"}">${l}</button>`).join("")}</div>
    <fieldset><legend>Deal</legend><div id="am-deal"></div></fieldset>
    <div class="intake"><div id="am-upload" hidden><label><span>Transcript (.txt, .md, .vtt, .srt, .docx) or a recording (m4a, mp3, wav, mp4), up to 30 MB</span><input id="am-file" type="file" /></label>
      <p class="hint" id="am-picked"></p><div class="samples" id="am-samples" hidden><span class="hint">No speech key is set, so a sample stands in for a recording:</span>${SAMPLES.map(([f, l]) => `<button type="button" class="btn tiny" data-sample="${f}">${l}</button>`).join("")}</div>
      <label class="check" id="am-consentbox" hidden><input type="checkbox" id="am-consent" /> I told the client the call is recorded and turned into text, and they said yes.</label></div>
      <div id="am-livenote" hidden><p>Start live opens the live screen of the deal: the meeting pulse, Say next, the business case and the transcript. Pick the meeting type there.</p></div>
      <div id="am-textwrap"></div></div>
    <p class="error" id="am-err" role="alert"></p><div id="am-dup"></div>
    <div id="am-progress" class="progress" hidden role="status"><p id="am-step">Starting…</p><div class="tbar"><i></i></div></div>
    <div class="dlgfoot"><button type="button" class="btn-q" id="am-cancel">Cancel</button><button type="button" class="btn-p" id="am-go">${GO.paste}</button></div>`;
  const q = (s) => dlg.querySelector(s);
  const say = (m) => { q("#am-err").textContent = m || ""; };
  const text = mountTranscript(q("#am-textwrap"), { me, showText: true, people: () => st.people });
  const picker = mountDealPicker(q("#am-deal"), {
    workspaces: list, ws, bare: true, preset,
    onChange: async (w, company) => {
      ws = w;
      st.people = [];
      if (company?.id) {
        try { st.people = (await api(`/api/crm/${w}/companies/${company.id}/people`)).people; } catch { /* naming voices is optional */ }
      }
      text.redrawSpeakers();
    },
  });

  const setMode = (mode) => {
    st.mode = mode;
    dlg.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
    q("#am-upload").hidden = mode !== "upload";
    q("#am-livenote").hidden = mode !== "live";
    q("#am-textlabel").hidden = mode !== "paste";
    q("#am-textwrap").hidden = mode === "live";
    q("#am-go").textContent = mode === "upload" && st.file && isAudio(st.file) ? "Transcribe the recording" : GO[mode];
    say("");
  };
  dlg.querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  q("#am-cancel").onclick = () => dlg.close();
  dlg.addEventListener("close", () => dlg.remove());

  /** A picked file is a transcript (its text fills the same fields as a paste) or a recording (transcribed after consent). */
  const take = async (file) => {
    const problem = file ? fileProblem(file) : "";
    if (problem) file = null;
    st.file = file;
    q("#am-picked").textContent = file ? `${file.name}, ${sizeText(file.size)}` : "";
    q("#am-consentbox").hidden = !(file && isAudio(file));
    if (file && !isAudio(file)) await text.readFile(file);
    setMode("upload");
    say(problem);
  };
  q("#am-file").onchange = (e) => take(e.target.files[0] || null);
  if (me.adapters?.stt === "mock") q("#am-samples").hidden = false;
  dlg.querySelectorAll("[data-sample]").forEach((b) => (b.onclick = async () => {
    const res = await fetch(`/samples/${b.dataset.sample}`);
    take(new File([await res.arrayBuffer()], b.dataset.sample, { type: "audio/wav" }));
  }));

  /** The deal for a recording or a live meeting: the chosen one, or a new one made now (company first when it is new). */
  async function ensureDeal(spec) {
    if (spec.deal.id) return spec.deal.id;
    const companyId = spec.company.id || (await api(`/api/crm/${spec.workspace}/companies`, { method: "POST", body: { name: spec.company.name, domain: spec.company.domain } })).id;
    const made = await api(`/api/crm/${spec.workspace}/companies/${companyId}/opportunities`, { method: "POST", body: { name: spec.deal.name } });
    if (spec.deal.stage && spec.deal.stage !== "NEW") {
      try { await api(`/api/crm/${spec.workspace}/deals/${made.id}`, { method: "PATCH", body: { stage: spec.deal.stage, confirm: true } }); } catch { /* the deal exists; the stage can be set on the Case */ }
    }
    return made.id;
  }

  const poll = async (jobId) => {
    try {
      const j = await api(`/api/intake/jobs/${jobId}`);
      q("#am-step").textContent = `${j.step}…`;
      if (j.status === "done") { q("#am-step").textContent = "Done. Opening the meeting…"; return location.assign(`/#/b/${j.board_id}?send=1`); }
      if (j.status === "error") {
        fail(j.error);
        // A meeting that was saved but not read is still there to open.
        if (j.board_id) q("#am-dup").innerHTML = `<div class="warnbox" role="alert"><p><a href="/#/b/${esc(j.board_id)}">Open the meeting</a></p></div>`;
        return;
      }
    } catch (error) { return fail(error.message); }
    setTimeout(() => poll(jobId), 1200);
  };
  const fail = (m) => { q("#am-progress").hidden = true; q("#am-go").disabled = false; st.busy = false; say(m); };

  async function submitTranscript(spec, force) {
    const out = text.body(spec, force);
    if (out.error) return fail(out.error);
    try {
      const made = await api("/api/intake/boards", { method: "POST", body: out.body });
      q("#am-progress").hidden = false;
      poll(made.job_id);
    } catch (error) {
      fail("");
      if (error.status === 409 && error.body?.duplicate) {
        const dup = error.body.duplicate;
        q("#am-dup").innerHTML = `<div class="warnbox" role="alert"><p><b>This transcript is already on that deal</b> as the meeting <a href="/#/b/${esc(dup.board_id)}">${esc(dup.name)}</a>.</p><button type="button" class="btn" id="am-force">Create a second meeting anyway</button></div>`;
        q("#am-force").onclick = () => { q("#am-dup").innerHTML = ""; go(true); };
        return;
      }
      say(error.message);
    }
  }

  async function submitRecording(spec) {
    if (!q("#am-consent").checked) return fail("Tick the box to say the client agreed to the recording.");
    const dealId = await ensureDeal(spec);
    const when = new Date().toISOString().slice(0, 10);
    const lang = text.language();
    const board = await api(`/api/crm/${spec.workspace}/deals/${dealId}/boards`, { method: "POST", body: { name: q("#am-title").value.trim() || undefined, language: lang === "auto" ? undefined : lang } });
    const session = await api(`/api/boards/${board.board_id}/sessions`, { method: "POST", body: { kind: "upload" } });
    await api(`/api/sessions/${session.id}/consent`, { method: "POST", body: { checkbox: true, declined: false, audio_retention: "none" } });
    q("#am-progress").hidden = false;
    q("#am-step").textContent = `Sending the recording (${when})…`;
    const res = await fetch(`/api/sessions/${session.id}/audio?filename=${encodeURIComponent(st.file.name)}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: st.file, credentials: "same-origin" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || "The upload failed.");
    location.assign(`/#/b/${board.board_id}`);
  }

  async function go(force = false) {
    if (st.busy) return;
    say("");
    let spec;
    try { spec = picker.value(); } catch (error) { return say(error.message); }
    st.busy = true;
    q("#am-go").disabled = true;
    try {
      if (st.mode === "live") return location.assign(`/case/${spec.workspace}/${await ensureDeal(spec)}/live`);
      if (st.mode === "upload" && st.file && isAudio(st.file)) return await submitRecording(spec);
      await submitTranscript(spec, force);
    } catch (error) {
      fail(error.message);
    }
  }
  q("#am-go").onclick = () => go(false);
  dlg.showModal();
  if (ctx.shared) {
    // A file shared to Kritt from another app (web/sw.js): pick it up from the cache, then clear it.
    try {
      const cache = await caches.open("kritt-shared-file");
      const hit = await cache.match("/shared-file");
      if (hit) {
        const blob = await hit.blob();
        await cache.delete("/shared-file");
        await take(new File([blob], decodeURIComponent(hit.headers.get("x-filename") || "shared"), { type: hit.headers.get("content-type") || "" }));
      }
    } catch { /* nothing to pick up */ }
  } else if (ctx.mode === "upload") setMode("upload");
  else q("#am-textwrap textarea")?.focus();
  return dlg;
}

