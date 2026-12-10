// /case/:workspace/:deal/live?mode=real|sim&m=:meeting: the one meeting screen, for a real meeting and for practice.
// Top: the pulse bar (the plan against the clock, and what the talk sounds like) with the clock and talk share.
// Left: Say next (seeded with the case's open questions) and the script segment. Middle: the business case, items turning confirmed,
// and what people said about themselves in the introductions. Right: the transcript. Below: the checklist of topics.
// Real: mic + call (both sides, the normal way), mic only (one room) or (owner) a recording replay, with consent. Practice: the rehearsal engine (you type or speak, or Kritt plays your side).
// Seller-only. Nothing here is a client page. Calls go out only when the page asks; the only timer is the half-second clock redraw.
import { api, requireSeller, topbar, esc } from "/deals-util.js";
import { shouldFire, sideOf, hintTarget } from "/coach-core.js";
import { scorecard } from "/scorecard.js";
import { createCapture } from "/live-capture.js";
import { clockText, durationText } from "/capture-outbox.js";
import { gapReasonKey, statusText } from "/capture-status.js";
import { openAddMeeting } from "/add-meeting.js";
import { REC_RAW, browserLang, fill } from "/i18n.js";
import { classifyFile } from "/upload-kinds.js";
import { mountTree } from "/case-tree.js";
import { scoreStrip } from "/case-view.js";
import { accountWords } from "/account-words.js";
import { mountCast } from "/live-cast.js";
import { mountBrief } from "/live-brief.js";
import { caseTreeHtml, gapHtml, harvestHtml, lineHtml, pulseControlsHtml, sayHtml, segmentHtml, summaryHtml, tackleHtml, transcriptHtml } from "/live-view.js";
import { checklistHtml, createStation, talkHtml, timerHtml } from "/live-station.js";
import { createPractice } from "/live-practice.js";
import { createPresentPanel } from "/live-present.js";
import { liveLine, withVoice, wireVoices } from "/live-voices.js";
import { noteBoxHtml, noteWords, wireNoteBox } from "/case-notes.js";
import { readTxOpen, writeTxOpen } from "/live-tx-model.js";
import { detectPhase } from "/phase-detect.js";
import { scalePhases } from "/phase-templates.js";
import { pulseHtml, simulatedElapsedMs } from "/pulse.js";
import { fmt } from "/timer-math.js";

const app = document.querySelector("#app");
const $ = (id) => document.getElementById(id);
const CASE_GAP_MS = 15000;
const COACH_DEBOUNCE_MS = 1200;
const st = {
  me: null, list: [], ws: "", deal: "", id: "", s: null, source: null, capture: null, station: null, practice: null,
  bc: null, marks: {}, harvest: [], tackle: [], titles: {}, sug: null, coachNote: "", coachBusy: false, segment: 0,
  lastCoachAt: 0, sellerSpokeAt: 0, coachTimer: 0, caseAt: 0, caseTimer: 0, caseDirty: false, caseBusy: false, caseNote: "", err: "", sending: false, sentUrl: "",
  /** The coach said the meeting is over (next step agreed, closing line said); the last pulse bar markup, and the clock redraw. */
  closed: false, phase: "", pulseMarkup: "", ticker: 0,
  /** The voices heard on the call, with the side each counts as (the seller's naming, else the guess). */
  voices: [],
  /** The recording status from the capture: the last status, the stretches not captured, and why the connection was given up (if it was). */
  rec: null, lost: [], giveUp: null, recMarkup: "",
};
/** The recording words in the reader's language (English where a language has none yet). */
const recWords = () => ({ ...REC_RAW.en, ...(REC_RAW[browserLang()] || {}) });
const gapText = (g) => { const w = recWords(); return fill(w.gapMarker, { from: clockText(g.start_ms), to: clockText(g.end_ms), t: durationText(g.end_ms - g.start_ms) }); };
const ended = () => st.s?.meeting.status === "ended";
const sim = () => st.s?.meeting.mode === "sim";

async function main() {
  const me = await requireSeller();
  if (!me) return;
  st.me = me;
  st.list = me.adapters.crm;
  const parts = location.pathname.replace(/\/+$/, "").split("/").filter(Boolean); // ["case", ws, id, "live"]
  st.ws = st.list.includes(parts[1]) ? parts[1] : st.list[0];
  st.deal = parts[2];
  st.id = new URLSearchParams(location.search).get("m") || "";
  try {
    if (!st.id) {
      // No meeting named: resume the one running on this deal, or send the seller to Start meeting on the Case.
      const opt = await api(`/api/deal-cases/${st.ws}/${st.deal}/live/options`);
      if (!opt.running) return void location.replace(`/case/${st.ws}/${st.deal}?start=1`);
      st.id = opt.running.id;
      history.replaceState(null, "", `/case/${st.ws}/${st.deal}/live?mode=${opt.running.mode}&m=${st.id}`);
    }
    await load();
  } catch (e) {
    app.innerHTML = `${topbar("cases", st.ws, st.list)}<section class="pad"><p class="error" role="alert">${esc(e.message)}</p><p><a href="/case/${esc(st.ws)}/${esc(st.deal)}">&larr; Back to the case</a></p></section>`;
  }
}

async function load() {
  st.s = await api(`/api/live/${st.id}`);
  st.bc = st.s.business_case;
  st.tree = st.s.tree || null;
  st.voices = st.s.voices || [];
  st.harvest = st.s.harvest || [];
  st.tackle = st.s.tackle_next;
  st.titles = st.s.level_titles;
  st.marks = {};
  document.title = `Kritt · ${st.s.deal.title}`;
  window.kritt?.setContext({ page: "live", workspace: st.ws, deal_id: st.deal });
  draw();
  await startStation();
  if (ended()) return void showFinalCase();
  openEvents();
  say(true);
}

/** The checklist, clock and talk share come from the meeting's board: the same view the old station drew. */
async function startStation() {
  st.station = createStation({ api, boardId: st.s.meeting.board_id, practice: sim(), onChange: drawPulse, onError: fail });
  st.station.wire();
  try {
    await st.station.load();
    // The meeting's slot is the clock's length.
    if (!sim() && st.station.view && Number(st.station.view.meeting?.length_min) !== st.s.meeting.slot_min && !ended()) await st.station.meeting({ length_min: st.s.meeting.slot_min });
  } catch (e) { fail(e); }
  clearInterval(st.ticker);
  st.ticker = setInterval(() => { st.station?.tick(); drawPulse(); }, 500);
}

/** An ended meeting opens with the case as it stood at the end: the findings are cached, so this costs no model call. */
async function showFinalCase() {
  try {
    const out = await api(`/api/live/${st.id}/case`, { method: "POST", body: {} });
    st.bc = out.case;
    st.marks = out.marks;
    if (out.tree) { st.tree = out.tree; st.treeMarks = out.tree_marks || {}; st.treeFocus = out.tree_focus ?? null; }
    st.tackle = out.tackle_next;
    st.harvest = out.harvest || st.harvest;
    drawCase();
    $("tackle").innerHTML = tackleHtml(st.tackle);
  } catch {
    /* the saved case stays on screen */
  }
}

// ---------- layout ----------

const wide = () => matchMedia("(min-width: 900px)").matches;

/** Is the transcript panel showing? The person's own choice, kept in this browser, else open on a wide screen. Read once, then held in st. */
function txOpen() {
  st.tx ??= readTxOpen(localStorage, st.me?.user?.id, wide());
  return st.tx;
}

/** The edge tab hides the panel to the tab and shows it again. Nothing is redrawn: recording, listening, the tree and the note box carry on. */
function wireTx() {
  const tab = $("txtab");
  tab.onclick = () => {
    st.tx = !st.tx;
    writeTxOpen(localStorage, st.me?.user?.id, st.tx);
    tab.setAttribute("aria-expanded", String(st.tx));
    $("txbody").hidden = !st.tx;
    $("lvgrid").classList.toggle("tx-off", !st.tx);
    if (st.tx) $("log").scrollTop = $("log").scrollHeight;
  };
}

function draw() {
  const s = st.s;
  const practice = sim();
  app.innerHTML = `${topbar("cases", st.ws, st.list)}
    <section class="lv-head pad"><p class="crumb"><a href="${esc(s.deal.case_url)}">&larr; Case</a> <span class="chip ${practice ? "warn" : ""}">${practice ? "Practice" : "Real meeting"}</span></p>
      <h1>${esc(s.deal.title)}</h1>
      <div class="lv-set" id="pulsectl"></div>
      <div class="lv-cast" id="castbox" role="group" aria-label="${esc(accountWords().castHeading)}"></div>
      <details class="pane lv-check" id="brpane"><summary><h2>${esc(accountWords().briefHeading)}</h2></summary><div id="brbox"></div></details>
      <div class="actions" id="actions"></div>
      <div class="recbar" id="recbar"></div>
      <p class="hint" id="note" role="status">${esc(s.practice_note)}</p><p class="error" id="err" role="alert"></p></section>
    <section class="pulse pad" id="pulse" aria-label="Meeting pulse">
      <div class="pv-top"><div class="timer">${timerHtml(practice)}</div><div class="talk lv-talk">${talkHtml()}</div></div>
      <div id="pulsebar"></div></section>
    ${practice ? "" : `<section class="pad lv-note" id="lvnote" aria-label="${esc(noteWords().box)}">${noteBoxHtml(noteWords(), { board: s.meeting.board_id, people: s.attendees || [], canClient: s.can_credit_client })}</section>`}
    <div class="lv-grid${txOpen() ? "" : " tx-off"}" id="lvgrid">
      <section class="pane" id="say" aria-label="Say next"><h2>Say next</h2><div id="saybox" class="saybox"></div><div id="segbox"></div><h3 class="sub">Still to ask</h3><div id="tackle"></div></section>
      <section class="pane" id="casepane" aria-label="Business case"><h2>Business case <span class="hint" id="casenote"></span></h2><div id="casebox"></div></section>
      <section class="pane tx" id="txpane" aria-label="Transcript"><button type="button" class="tx-tab" id="txtab" aria-controls="txbody" aria-expanded="${txOpen()}"><span class="tx-ic" aria-hidden="true"></span><span class="tx-lbl">Transcript</span></button><div class="tx-body" id="txbody"${txOpen() ? "" : " hidden"}><h2>Transcript</h2><div id="log" class="log" role="log"></div><div id="ticker" class="hint"></div><div id="compose"></div></div></section>
    </div>
    <details class="pane lv-check" id="stpane"><summary><h2>Checklist</h2> <span class="hint">topics the meeting should cover</span></summary>${checklistHtml()}</details>
    <details class="pane lv-check" id="prpane" ${s.meeting.type === "workshop" ? "open" : ""}><summary><h2>Present to the client</h2> <span class="hint">a second screen that plays back what was heard</span></summary><div id="prbox"></div></details>
    <section class="pad" id="after"></section>`;
  wireTx();
  drawActions();
  drawSay();
  drawCase();
  drawLog();
  if (!sim()) mountNote();
  if (!sim()) wireVoices({ people: () => st.s.attendees || [], log: $("log"), voices: () => st.voices, post: async (body) => (await api(`/api/live/${st.id}/voices`, { method: "POST", body })).voices, changed: (voices) => { st.voices = voices; drawLog(false); st.caseDirty = true; kickCase(); }, fail });
  drawCompose();
  drawAfter();
  drawControls();
  st.recMarkup = "";
  drawRec();
  st.pulseMarkup = "";
  drawPulse();
  const brief = mountBrief({ details: $("brpane"), box: $("brbox"), api, id: st.id, words: accountWords });
  mountCast({ box: $("castbox"), api, id: st.id, words: accountWords, changed: () => brief.reload() });
  st.present = createPresentPanel({ api, id: st.id, box: $("prbox"), sim: practice });
  $("prpane").ontoggle = () => $("prpane").open && st.present.refresh();
  if ($("prpane").open) st.present.refresh();
}

// ---------- the pulse ----------

function drawControls() {
  const m = st.s.meeting;
  $("pulsectl").innerHTML = pulseControlsHtml({ type: m.type, slot: m.slot_min, goal: m.goal, locked: ended(), goalLabel: accountWords().goalLabel });
  const set = async (body, apply) => {
    try {
      st.s = { ...st.s, ...(await api(`/api/live/${st.id}/pulse`, { method: "POST", body })), transcript: st.s.transcript };
      apply?.();
      drawControls();
      st.pulseMarkup = "";
      drawPulse();
    } catch (e) { fail(e); }
  };
  $("mtype").onchange = () => set({ meeting_type: $("mtype").value });
  $("mgoal").onchange = () => set({ goal: $("mgoal").value });
  $("mslot").onchange = () => set({ slot_min: Number($("mslot").value) }, () => { if (!sim()) st.station?.meeting({ length_min: Number($("mslot").value) }); });
}

/** The plan against the clock. A real meeting reads the station clock; a practice runs on simulated time (20 seconds a line). */
function drawPulse() {
  const bar = $("pulsebar");
  if (!bar || !st.s) return;
  const m = st.s.meeting;
  const real = !sim();
  const running = !ended() && (real ? st.station?.status() === "running" : true);
  const elapsed = real ? st.station?.elapsed() || 0 : simulatedElapsedMs(st.s.transcript.length);
  const detected = detectPhase(st.s.transcript.map((t) => ({ side: t.side, text: t.text }))).family;
  if (!real && $("clock")) $("clock").textContent = `${fmt(elapsed)} / ${fmt(m.slot_min * 60000)}`;
  const html = pulseHtml({ phases: scalePhases(m.type, m.slot_min), elapsedMs: elapsed, detected, running });
  if (html !== st.pulseMarkup) { st.pulseMarkup = html; bar.innerHTML = html; }
}

function drawActions() {
  const box = $("actions");
  if (ended()) return void (box.innerHTML = `<a class="btn" href="${esc(st.s.deal.case_url)}">Back to the case</a>`);
  const real = !sim();
  const replay = real && st.me.user?.owner ? '<button type="button" id="replay" title="Play a recording of your own into this meeting">Replay a recording</button>' : "";
  box.innerHTML = `${real ? `${navigator.mediaDevices?.getDisplayMedia ? '<button type="button" class="btn-p" id="both" title="Your mic is you, the shared call audio is the client. Use this for Teams, Meet or Zoom.">Mic + call</button>' : ""}<button type="button" class="${navigator.mediaDevices?.getDisplayMedia ? "" : "btn-p"}" id="mic" title="Only your mic: one room, everyone in it">Mic only</button>${replay}<button type="button" id="stopcap" hidden>Stop audio</button>` : ""}<button type="button" class="${real ? "ghost" : "btn-p"}" id="end">End meeting</button>`;
  $("end").onclick = endMeeting;
  if (!real) return;
  $("mic").onclick = () => consent("mic");
  if ($("both")) $("both").onclick = () => consent("both");
  if ($("replay")) $("replay").onclick = () => consent("replay");
  $("stopcap").onclick = () => st.capture?.stop();
}

function drawSay() {
  $("saybox").innerHTML = ended() ? '<p class="hint">The meeting has ended.</p>' : sayHtml(st.sug, { busy: st.coachBusy, note: st.coachNote, sendable: sim() && !st.closed, locked: Boolean(st.practice?.locked()), phase: st.phase });
  // Practice: one tap says the line to the synthetic client. Real: an alternative swaps into the main line.
  if ($("say-send")) $("say-send").onclick = () => { if (!st.practice.locked()) st.practice.sayLine(st.sug.say); };
  $("saybox").querySelectorAll(".cl-alt").forEach((b) => (b.onclick = () => {
    const i = Number(b.dataset.i), cur = st.sug;
    if (st.practice?.locked()) return;
    if (sim()) return st.practice.sayLine(cur.alternatives[i]);
    st.sug = { ...cur, say: cur.alternatives[i], alternatives: cur.alternatives.map((x, j) => (j === i ? cur.say : x)) };
    drawSay();
  }));
  $("segbox").innerHTML = ended() ? "" : segmentHtml(st.s.script, st.segment);
  if ($("segprev")) $("segprev").onclick = () => { st.segment -= 1; drawSay(); };
  if ($("segnext")) $("segnext").onclick = () => { st.segment += 1; drawSay(); };
  $("tackle").innerHTML = tackleHtml(st.tackle);
}

function drawCase() {
  if (st.tree && st.tree.nodes?.length) {
    // A detail panel the reader has open is not torn down by a refresh; the next one redraws.
    if (document.querySelector(".ct-dlg[open]")) return;
    $("casebox").innerHTML = `${st.bc ? scoreStrip(st.bc.scores) : ""}<div id="treehost"></div>${harvestHtml(st.harvest)}`;
    // The open branches live in st.treeState, so a refresh keeps what the reader opened and opens the branch now in discussion.
    st.treeState = st.treeState || { open: null };
    mountTree($("treehost"), { tree: st.tree, marks: st.treeMarks || {}, focus: st.treeFocus || null, editable: false, urls: {}, state: st.treeState });
  } else $("casebox").innerHTML = caseTreeHtml(st.bc, st.marks, st.titles) + harvestHtml(st.harvest);
  $("casenote").textContent = st.caseNote;
}

/** The note box, wired. Drawn again when a note adds people, so the "Said by" choice lists them. */
function mountNote() {
  const box = $("lvnote");
  box.innerHTML = noteBoxHtml(noteWords(), { board: st.s.meeting.board_id, people: st.s.attendees || [], canClient: st.s.can_credit_client });
  wireNoteBox(box, {
    send: (body) => api(`/api/live/${st.id}/notes`, { method: "POST", body: { text: body.text, filename: body.filename, said_by: body.said_by } }),
    onResult: (r) => {
      st.s.transcript = r.transcript || st.s.transcript;
      if (r.tree) st.tree = r.tree;
      const had = st.s.attendees || [];
      const fresh = (r.attendees || []).filter((a) => !had.some((x) => x.id === a.id));
      st.s.attendees = [...had, ...fresh];
      drawLog(); drawCase(); st.caseDirty = true; kickCase();
      if (fresh.length) { const msg = box.querySelector(".nb-out").textContent; mountNote(); box.querySelector(".nb-out").textContent = msg; }
    },
  });
}

function drawLog(stick = true) {
  const log = $("log");
  const was = log.scrollTop;
  log.innerHTML = transcriptHtml(st.s.transcript.map((t) => withVoice(t, st.voices)), st.s.gaps || [], gapText);
  log.scrollTop = stick ? log.scrollHeight : was;
  drawPulse();
}

function drawCompose() {
  const box = $("compose");
  if (ended()) return void (box.innerHTML = "");
  if (!sim()) return void (box.innerHTML = '<p class="hint">Press Mic + call and share the call audio. Lines appear here as people speak.</p>');
  st.practice ||= createPractice({
    api,
    id: () => st.id,
    lines: () => st.s.transcript,
    segment: () => st.s.script?.segments[st.segment]?.id,
    follow: (hint) => { const at = hintTarget(hint, st.s.script?.segments || [], st.segment); if (at >= 0) st.segment = at; },
    changed: () => { drawLog(); st.caseDirty = true; kickCase(); say(); },
    refreshSay: drawSay,
    fail,
    ended,
  });
  box.innerHTML = st.practice.composeHtml();
  st.practice.wire();
}

function drawAfter() {
  const s = st.s;
  const box = $("after");
  if (!ended()) return void (box.innerHTML = "");
  const sent = s.sent.length || st.sentUrl;
  const send = s.can_send
    ? `<p class="row"><button type="button" class="btn-p" id="tw" ${st.sending || sent ? "disabled" : ""}>${sent ? "Sent to Twenty" : st.sending ? "Sending…" : "Send the summary to Twenty"}</button>${st.sentUrl ? `<a href="${esc(st.sentUrl)}" target="_blank" rel="noopener">Open the note</a>` : ""}</p><p class="hint">The note holds this meeting's notes and next step. It does not change the deal.</p>`
    : "";
  box.innerHTML = `<div class="lv-end">${summaryHtml(s.summary, accountWords())}${s.scorecard ? scorecard(s.scorecard) : ""}${send}<p><a class="btn" href="${esc(s.deal.case_url)}">Back to the case</a>${s.can_send ? " Rebuild the business case there to fold this meeting in." : ""}</p></div>`;
  if ($("tw")) $("tw").onclick = sendToTwenty;
}

const fail = (e) => { const el = $("err"); if (el) el.textContent = typeof e === "string" ? e : e.message; };

// ---------- real: consent, capture, lines ----------

function consent(kind) {
  const stt = st.me.adapters?.stt === "azure" ? "Microsoft Azure AI Speech (Sweden)" : "ElevenLabs Scribe";
  const replay = kind === "replay";
  $("replayOpts").hidden = !replay;
  $("consentText").textContent = replay
    ? `Replay plays your own recording into this meeting at normal speed, as if it were live. The audio goes to ${stt} and the text to Anthropic.`
    : `Live audio goes to ${stt} and the text to Anthropic. Only start once the client has said yes to notes.${kind === "both" ? ' Next your browser asks what to share. Teams in a browser: pick its tab and turn on "Share tab audio". Teams app: pick "Entire screen" and turn on "Share system audio". Wear headphones.' : ""}`;
  $("consentLabel").textContent = replay ? "This is my own recording and I may process it." : "The client said yes.";
  $("consentBox").checked = false;
  $("consentGo").onclick = (e) => {
    if (!$("consentBox").checked) { e.preventDefault(); fail("Tick the box first."); return; }
    const file = $("rfile").files[0];
    if (replay && !file) { e.preventDefault(); fail("Pick a recording."); return; }
    if (replay && classifyFile(file) !== "audio") { e.preventDefault(); fail("That file is not a recording. Pick an audio or video file (m4a, mp3, wav, mp4, mov and similar)."); return; }
    setTimeout(() => (replay ? capture().replay({ file, from: Number($("rfrom").value) || 0, len: Number($("rlen").value) || 0, hear: $("rhear").checked }) : capture().start(kind)), 0);
  };
  $("consentDlg").showModal();
}

function capture() {
  st.capture ||= createCapture({
    api,
    boardId: st.s.meeting.board_id,
    t: (key, vars) => fill(recWords()[key] ?? key, vars || {}),
    onStatus: (s) => { st.rec = s; drawRec(); },
    onGap: (g) => { st.lost = [...st.lost, g].slice(-5); drawRec(); },
    onGiveUp: (info) => { st.giveUp = info; drawRec(); void finishMeeting(); },
    onError: (m) => fail(m),
    onState: (on, kind) => {
      if ($("mic")) { $("mic").disabled = on; if ($("both")) $("both").disabled = on; if ($("replay")) $("replay").disabled = on; $("stopcap").hidden = !on; }
      $("note").textContent = on ? (kind === "replay" ? "Playing the recording." : kind === "both" ? "Listening to both sides. Your mic is you, the call is the client." : "Listening on the mic only.") : st.s.practice_note;
      // The clock starts with the audio, as it did on the station.
      if (on && kind !== "replay" && st.station?.status() !== "running") st.station?.meeting({ action: st.station.status() === "paused" ? "resume" : "start" });
    },
  });
  return st.capture;
}

function openEvents() {
  st.source?.close();
  st.source = new EventSource(`/api/boards/${st.s.meeting.board_id}/events`);
  st.source.addEventListener("station", (e) => {
    const view = JSON.parse(e.data);
    st.station?.draw(view);
    // A voice named or moved (or heard for the first time) relabels the transcript at once.
    const voices = view.voices || [];
    if (JSON.stringify(voices) !== JSON.stringify(st.voices)) { st.voices = voices; if (!$("log")?.querySelector(".voice-edit")) drawLog(false); }
  });
  if (sim()) return;
  st.source.addEventListener("line", (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "gap" && m.gap) {
      // A stretch nobody heard: shown in the transcript where it happened, and kept for later readers.
      if (!(st.s.gaps || []).some((g) => g.id === m.gap.id)) {
        st.s.gaps = [...(st.s.gaps || []), { ...m.gap, before_id: null }];
        $("log").insertAdjacentHTML("beforeend", gapHtml(m.gap, gapText(m.gap)));
      }
      return;
    }
    if (m.type === "partial") {
      $("ticker").textContent = m.text;
      if (m.channel === "mic") st.sellerSpokeAt = Date.now();
      return;
    }
    if (m.type !== "segment" || !m.segment) return;
    $("ticker").textContent = "";
    st.station?.lineSeen();
    const side = sideOf(m.segment, st.voices);
    if (st.s.transcript.some((t) => t.id === m.segment.id)) return;
    st.s.transcript.push(liveLine(m.segment, st.voices));
    const log = $("log");
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    log.insertAdjacentHTML("beforeend", lineHtml(withVoice(st.s.transcript.at(-1), st.voices)));
    if (stick) log.scrollTop = log.scrollHeight;
    if (side === "seller") st.sellerSpokeAt = Date.now();
    else clientTurn();
  });
}

/** A finished client turn: the coach and the case pane each refresh, debounced and held to their own gaps. */
function clientTurn() {
  st.caseDirty = true;
  kickCase();
  clearTimeout(st.coachTimer);
  st.coachTimer = setTimeout(() => say(), COACH_DEBOUNCE_MS);
}

// ---------- say next ----------

async function say(first = false) {
  st.coachTimer = 0;
  if (ended() || st.coachBusy || st.closed) return;
  if (!sim()) {
    const v = shouldFire({ now: Date.now(), lastCallAt: st.lastCoachAt, sellerSpokeAt: st.sellerSpokeAt });
    if (!v.fire) return void (st.coachTimer = setTimeout(() => say(first), v.wait + 50));
  }
  st.lastCoachAt = Date.now();
  st.coachBusy = true;
  drawSay();
  try {
    const out = await api(`/api/live/${st.id}/coach`, { method: "POST", body: { segment_id: st.s.script?.segments[st.segment]?.id } });
    if (out.phase) st.phase = out.phase;
    if (out.off) { st.sug = null; st.coachNote = out.note; }
    else if (out.closed) { st.closed = true; st.sug = null; st.coachNote = out.note || "Meeting closed: end it"; }
    else if (!out.suggestion) { st.sug = null; st.coachNote = out.note || ""; }
    else if (out.suggestion) {
      st.sug = out.suggestion;
      st.coachNote = "";
      const at = hintTarget(out.suggestion.segment_hint, st.s.script?.segments || [], st.segment);
      if (at >= 0) st.segment = at;
    }
  } catch (e) { st.coachNote = e.message; }
  st.coachBusy = false;
  if (!ended()) drawSay();
}

// ---------- the business case while the meeting runs ----------

function kickCase() {
  if (ended() || !st.caseDirty || st.caseBusy || st.caseTimer) return;
  const wait = st.caseAt + CASE_GAP_MS - Date.now();
  if (wait > 0) return void (st.caseTimer = setTimeout(() => { st.caseTimer = 0; kickCase(); }, wait));
  refreshCase();
}

async function refreshCase() {
  st.caseDirty = false;
  st.caseBusy = true;
  st.caseNote = "reading…";
  $("casenote").textContent = st.caseNote;
  try {
    const out = await api(`/api/live/${st.id}/case`, { method: "POST", body: {} });
    st.bc = out.case;
    st.marks = out.marks;
    if (out.tree) { st.tree = out.tree; st.treeMarks = out.tree_marks || {}; st.treeFocus = out.tree_focus ?? null; }
    st.tackle = out.tackle_next;
    st.harvest = out.harvest || [];
    st.caseNote = "";
  } catch (e) { st.caseNote = e.message; }
  st.caseAt = Date.now();
  st.caseBusy = false;
  if (!ended()) { drawCase(); $("tackle").innerHTML = tackleHtml(st.tackle); }
  if ($("prpane")?.open) st.present?.refresh();
  if (st.caseDirty) kickCase();
}

// ---------- end and send ----------

async function endMeeting() {
  if (!confirm(sim() ? "End the practice and see the scorecard?" : "End the meeting?")) return;
  await finishMeeting();
}

/** End the meeting and show how it ended. Also what runs when the connection is given up: what was captured is kept, the meeting ends cleanly. */
async function finishMeeting() {
  if ($("end")) $("end").disabled = true;
  $("note").textContent = sim() ? "Scoring the practice…" : "Reading the meeting…";
  try {
    st.capture?.stop();
    st.practice?.stop();
    st.source?.close();
    clearTimeout(st.coachTimer);
    clearTimeout(st.caseTimer);
    st.s = await api(`/api/live/${st.id}/end`, { method: "POST", body: {} });
    draw();
    await startStation();
    await showFinalCase();
    $("after").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) {
    if ($("end")) $("end").disabled = false;
    $("note").textContent = "";
    fail(e);
  }
}

// ---------- the recording status ----------

/**
 * The persistent status line of a real meeting: Recording, Reconnecting (with seconds), Paused by the phone or Stopped. Under it, what the phone
 * could not do (keep the screen on, keep the microphone), how long was not captured, and the Voice Memos fallback. Redrawn only when it changes.
 */
function drawRec() {
  const box = $("recbar");
  if (!box) return;
  if (sim()) return void (box.innerHTML = "");
  const w = recWords();
  const s = st.rec || { kind: "stopped", seconds: null };
  const kind = ended() || st.giveUp ? "stopped" : s.kind;
  const live = !ended() && !st.giveUp && s.kind !== "stopped";
  const touch = /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.maxTouchPoints > 1;
  const notes = [];
  if (live && s.kind === "paused") notes.push(s.micDead ? w.micLost : w.pausedHint);
  if (live && s.wakeSupported === false) notes.push(w.wakeHint);
  else if (live && s.wakeHeld) notes.push(w.wakeOn);
  if (live && touch) notes.push(w.backgroundNote);
  const lost = st.lost.map((g) => fill(w.lost, { t: durationText(g.endMs - g.startMs), why: w[gapReasonKey(g.reason)] }));
  const give = st.giveUp ? `<div class="warnbox" role="alert"><p>${esc(st.giveUp.why)}${st.giveUp.unsentMs > 1000 ? ` ${esc(fill(w.unsent, { t: durationText(st.giveUp.unsentMs) }))}` : ""}</p><button type="button" class="btn-p" id="vmadd">${esc(w.backupAdd)}</button></div>` : "";
  const html = `<p><span class="rec-chip ${esc(kind)}" id="recstatus" role="status">${esc(statusText({ ...s, kind }, w, fill))}</span>${live && s.kind === "reconnecting" ? ` <button type="button" class="ghost" id="recretry">${esc(w.retry)}</button>` : ""}${live && s.micDead ? ` <button type="button" class="btn-p" id="resumemic">${esc(w.resumeMic)}</button>` : ""}</p>
    ${notes.map((n) => `<p class="hint">${esc(n)}</p>`).join("")}${lost.length ? `<ul class="hint">${lost.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}${give}
    ${ended() && !st.giveUp ? "" : `<details id="vmhelp"><summary>${esc(w.helpTitle)}</summary><p>${esc(w.helpIntro)}</p><p>${esc(w.helpRouteA)}</p><p>${esc(w.helpRouteB)}</p><p class="hint">${esc(w.helpLimit)}</p><p><button type="button" class="btn" id="vmadd2">${esc(w.backupAdd)}</button></p></details>`}`;
  if (html === st.recMarkup) return;
  const open = $("vmhelp")?.open;
  st.recMarkup = html;
  box.innerHTML = html;
  if (open && $("vmhelp")) $("vmhelp").open = true;
  const backup = () => openAddMeeting({ ws: st.ws, deal: st.deal, mode: "upload" });
  if ($("vmadd")) $("vmadd").onclick = backup;
  if ($("vmadd2")) $("vmadd2").onclick = backup;
  if ($("recretry")) $("recretry").onclick = () => st.capture?.retryNow();
  if ($("resumemic")) $("resumemic").onclick = () => st.capture?.resumeMic();
}

async function sendToTwenty() {
  st.sending = true;
  drawAfter();
  try {
    const out = await api(`/api/live/${st.id}/send`, { method: "POST", body: {} });
    st.sentUrl = out.note_url || "";
    st.s.sent = [{ workspace: out.workspace, sent_at: new Date().toISOString() }];
  } catch (e) { fail(e); }
  st.sending = false;
  drawAfter();
}

main();
