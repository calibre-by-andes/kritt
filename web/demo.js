// Guided demo player: /demo (list) and /demo/<id>. Public and read-only. It replays a recorded timeline on the live
// screen and the Present window. Audio, when the file is there, is a plain <audio> element. No sign-in, no AI, no speech calls.
import { caseTreeHtml, lineHtml, sayHtml, tackleHtml } from "/live-view.js";
import { presentHtml } from "/present-view.js";
import { pulseHtml } from "/pulse.js";
import { scalePhases, TYPE_LABELS } from "/phase-templates.js";
import { captionAt, isRtl, momentAfter, momentBefore, Replayer } from "/demo-core.js";

const $ = (id) => document.getElementById(id);
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const HOLD_MS = 6000;
const TITLES = { corporate_objective: "Corporate objective", mission_critical_priorities: "Mission-critical priorities", power: "Power", plan: "Plan" };
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } },
};

const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const getJson = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r.json(); };

async function boot() {
  const m = location.pathname.replace(/\/+$/, "").match(/^\/demo\/([a-z0-9-]+)$/);
  if (!m) return list();
  try {
    await player(m[1]);
  } catch (e) {
    $("dtitle").textContent = "Demo not found";
    $("listview").hidden = false;
    $("listview").innerHTML = `<h2>This demo is not available</h2><p class="lead">${esc(e.message)}</p><p><a href="/demo">See all demos</a></p>`;
  }
}

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function list() {
  $("dtitle").textContent = "Guided demos";
  $("listview").hidden = false;
  const { demos } = await getJson("/api/demo");
  $("demolist").innerHTML = demos.length
    ? demos.map((d) => `<li><a href="/demo/${esc(d.id)}"><b>${esc(d.title)}</b><span>${esc(d.industry)}</span><span>${esc(d.lang)} · ${esc(mmss(d.duration_s * 1000))}${d.audio ? "" : ` · <em class="pending">Audio pending</em>`}</span></a></li>`).join("")
    : `<li><span>No demos are published yet.</span></li>`;
}

async function player(id) {
  const base = `/demo/${encodeURIComponent(id)}`;
  const [tl, captions] = await Promise.all([getJson(`${base}/timeline.json`), getJson(`${base}/captions.json`).catch(() => [])]);
  captions.sort((a, b) => a.t_ms - b.t_ms);
  const duration = tl.duration_ms;
  const replay = new Replayer(tl);
  const audio = $("audio");
  const hasAudio = tl.audio !== false;
  if (hasAudio) audio.src = `${base}/audio.mp3`;
  const nb = tl.display_lang === "nb";
  document.title = `${tl.title} · Kritt guided demo`;
  $("dtitle").textContent = tl.title;
  $("dlang").textContent = tl.lang_label || tl.lang || "";
  $("player").hidden = false;
  $("controls").hidden = false;
  $("scrub").max = String(duration);
  $("sTitle").textContent = tl.title;
  $("sMeta").textContent = `${mmss(duration)} · ${tl.lang_label || ""} · fictional, recorded replay${hasAudio ? "" : " · audio pending"}`;
  if (!hasAudio) $("sHear").textContent = "Audio is not included yet. Play still runs the screen on a silent clock, in time with the script.";
  $("start").hidden = false;
  $("dealtitle").textContent = tl.meeting?.company || tl.title;
  $("company").textContent = tl.industry || "";
  $("mtype").textContent = TYPE_LABELS[tl.meeting?.type] || tl.meeting?.type || "";
  if (nb) {
    $("sayh").textContent = "Si det neste";
    $("stillh").textContent = "Fortsatt å spørre om";
    $("caseh").textContent = "Saken";
    $("hTr").textContent = "Samtale";
    $("presentkicker").textContent = "Presentasjon";
    $("say").setAttribute("aria-label", "Si det neste");
    $("casepane").setAttribute("aria-label", "Saken");
  }

  let rate = 1;
  let clock = 0;
  let playing = false;
  let raf = 0;
  let lastTs = 0;
  let capsOn = store.get("kritt-demo-captions") !== "off";
  let shownCase = undefined;
  let shownCoach = undefined;
  let shownPresent = undefined;
  let lastT = -1;
  let linesShown = 0;
  let dismissed = -1;
  let litEl = null;
  let scrolledFor = -2;

  const nowMs = () => {
    if (hasAudio && audio.src && !audio.error && audio.readyState >= 1) return Math.min(duration, Math.round((audio.currentTime || 0) * 1000));
    return Math.min(duration, Math.round(clock));
  };
  const note = (text) => { $("msg").textContent = text; $("msg").hidden = !text; };

  const resolve = (target) => {
    if (!target) return null;
    try { return document.querySelector(target); } catch { return null; }
  };
  function unlight() { if (litEl) litEl.classList.remove("lit"); litEl = null; }
  function ensureVisible(el) {
    const head = document.querySelector(".dbar").offsetHeight + 8;
    const callout = $("callout");
    const mobile = innerWidth <= 700;
    const bottom = innerHeight - $("controls").offsetHeight - (mobile && !callout.hidden ? callout.offsetHeight + 16 : 8);
    const r = el.getBoundingClientRect();
    if (r.top >= head && r.bottom <= bottom) return;
    const visible = Math.min(r.bottom, bottom) - Math.max(r.top, head);
    if (visible > Math.min(r.height, bottom - head) * 0.6) return;
    window.scrollTo({ top: Math.max(0, r.top + scrollY - head - 12), behavior: reduceMotion() ? "auto" : "smooth" });
  }
  function placeCallout(target) {
    const c = $("callout");
    if (innerWidth <= 700 || !target) {
      c.style.left = c.style.top = "";
      c.style.bottom = `${$("controls").offsetHeight + 10}px`;
      return;
    }
    const r = target.getBoundingClientRect();
    const h = c.offsetHeight;
    const w = c.offsetWidth;
    const room = innerHeight - $("controls").offsetHeight - 10;
    let top = r.bottom + 12;
    if (top + h > room) top = r.top - h - 12;
    if (top < document.querySelector(".dbar").offsetHeight + 6) top = Math.min(room - h, Math.max(r.top + 12, document.querySelector(".dbar").offsetHeight + 6));
    let left = isRtl(tl.display_lang) ? r.right - w : r.left;
    left = Math.max(12, Math.min(innerWidth - w - 12, left));
    c.style.left = `${left}px`;
    c.style.top = `${top}px`;
    c.style.bottom = "auto";
  }
  function renderCaption(t) {
    const cap = capsOn ? captionAt(captions, t, HOLD_MS) : null;
    const c = $("callout");
    if (!cap || cap.t_ms === dismissed) { c.hidden = true; unlight(); return; }
    if (c.dataset.at !== String(cap.t_ms)) {
      c.dataset.at = String(cap.t_ms);
      c.lang = tl.display_lang || "en";
      c.dir = isRtl(tl.display_lang) ? "rtl" : "ltr";
      $("cTitle").textContent = cap.title;
      $("cBody").textContent = cap.body;
      $("cEn").hidden = !cap.en;
      if (cap.en) { $("cEn").querySelector("b").textContent = cap.en.title; $("cEn").querySelector("p").textContent = cap.en.body; }
    }
    c.hidden = false;
    const target = resolve(cap.target);
    if (target !== litEl) { unlight(); if (target) { target.classList.add("lit"); litEl = target; } }
    if (target && scrolledFor !== cap.t_ms) { scrolledFor = cap.t_ms; ensureVisible(target); }
    placeCallout(target);
  }

  function renderLines(segments) {
    const box = $("log");
    if (segments.length < linesShown) { box.innerHTML = ""; linesShown = 0; }
    if (segments.length === linesShown) return;
    const frag = [];
    for (let i = linesShown; i < segments.length; i++) frag.push(lineHtml(segments[i]));
    box.insertAdjacentHTML("beforeend", frag.join(""));
    linesShown = segments.length;
    box.scrollTop = box.scrollHeight;
  }

  function drawPulse(t) {
    const slot = Number(tl.meeting?.slot_min) || Number(tl.meeting_min) || 30;
    const elapsed = tl.meeting?.compressed ? (t / Math.max(1, duration)) * slot * 60000 : Math.min(t, slot * 60000);
    const phases = scalePhases(tl.meeting?.type || "first", slot);
    $("pulsebar").innerHTML = pulseHtml({ phases, elapsedMs: elapsed, detected: null, running: t < duration });
    $("clock").textContent = `${mmss(elapsed)} / ${mmss(slot * 60000)}`;
  }

  function update(force) {
    const t = nowMs();
    const back = t < lastT || force;
    const s = replay.advance(t);
    if (s.case !== shownCase || back) {
      shownCase = s.case;
      const bc = s.case?.bc || null;
      $("casebox").innerHTML = caseTreeHtml(bc, s.case?.marks || {}, s.case?.titles || TITLES);
      $("tackle").innerHTML = tackleHtml(s.case?.tackle || bc?.tackle_next || []);
    }
    if (s.coach !== shownCoach || back) {
      shownCoach = s.coach;
      const c = s.coach;
      $("saybox").innerHTML = sayHtml(c?.say ? c : null, { note: nb ? "Si det neste kommer etter de første linjene." : "Say next appears after the first lines.", phase: c?.phase || "" });
    }
    if (s.present !== shownPresent || back) {
      shownPresent = s.present;
      const frame = $("present");
      frame.dataset.brand = s.present?.brand || "harbor";
      frame.innerHTML = s.present ? presentHtml(s.present) : "";
    }
    drawPulse(t);
    renderLines(s.segments);
    lastT = t;
    $("scrub").value = String(t);
    $("time").textContent = `${mmss(t)} / ${mmss(duration)}`;
    renderCaption(t);
  }

  const setPlayUi = () => {
    $("play").innerHTML = `${playing ? "&#10074;&#10074;" : "&#9654;"}<span>${playing ? "Pause" : clock >= duration - 250 || (hasAudio && audio.ended) ? "Replay" : "Play"}</span>`;
    $("play").setAttribute("aria-label", playing ? "Pause" : "Play");
  };
  const loop = (ts) => {
    if (!playing) return;
    if (!lastTs) lastTs = ts;
    const dt = ts - lastTs;
    lastTs = ts;
    const audioRuns = hasAudio && audio.src && !audio.paused && !audio.ended && !audio.error;
    if (!audioRuns) {
      clock = Math.min(duration, clock + dt * rate);
      if (clock >= duration) { playing = false; setPlayUi(); update(); return; }
    }
    update();
    raf = requestAnimationFrame(loop);
  };
  const play = () => {
    $("start").hidden = true;
    if (nowMs() >= duration - 250) { clock = 0; if (hasAudio && audio.src) audio.currentTime = 0; }
    playing = true;
    lastTs = 0;
    setPlayUi();
    if (hasAudio && audio.src) {
      audio.playbackRate = rate;
      audio.play().catch(() => note(nb ? "Lyden mangler. Skjermen spilles av uten lyd." : "Audio is pending. The screen plays on a silent clock."));
    }
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(loop);
  };
  const pause = () => { playing = false; audio.pause(); setPlayUi(); };
  const toggle = () => { if (playing) pause(); else play(); };
  const seekTo = (ms) => {
    clock = Math.max(0, Math.min(duration, ms));
    if (hasAudio && audio.src) { try { audio.currentTime = clock / 1000; } catch { /* not seekable yet */ } }
    dismissed = -1;
    scrolledFor = -2;
    update(true);
  };
  const prev = () => seekTo(momentBefore(captions, nowMs()));
  const next = () => seekTo(Math.min(momentAfter(captions, nowMs(), duration), Math.max(0, duration - 500)));

  $("sGo").onclick = toggle;
  $("play").onclick = toggle;
  $("prev").onclick = prev;
  $("next").onclick = next;
  $("speed").onclick = () => {
    rate = rate === 1.5 ? 1 : 1.5;
    if (hasAudio) audio.playbackRate = rate;
    $("speed").innerHTML = rate === 1.5 ? "1.5&times;" : "1&times;";
  };
  const setCaps = (on) => {
    capsOn = on;
    store.set("kritt-demo-captions", on ? "on" : "off");
    $("capt").setAttribute("aria-pressed", String(on));
    $("capt").textContent = `Captions: ${on ? "on" : "off"}`;
    renderCaption(nowMs());
  };
  $("capt").onclick = () => setCaps(!capsOn);
  setCaps(capsOn);
  $("cx").onclick = () => { dismissed = Number($("callout").dataset.at); renderCaption(nowMs()); };
  $("scrub").addEventListener("input", () => seekTo(Number($("scrub").value)));
  audio.addEventListener("ended", () => { playing = false; setPlayUi(); update(); });
  audio.addEventListener("error", () => note(nb ? "Lyden mangler. Skjermen spilles av uten lyd." : "Audio is pending. The screen plays on a silent clock."));

  addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === " " || e.code === "Space") {
      if (e.target.closest?.("button, a, summary, input")) return;
      e.preventDefault();
      toggle();
    } else if (e.key === "ArrowRight") { e.preventDefault(); next(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); prev(); }
  });
  addEventListener("resize", () => renderCaption(nowMs()));
  addEventListener("scroll", () => { if (!$("callout").hidden) renderCaption(nowMs()); }, { passive: true });

  window.__demo = { seek: seekTo, get t() { return nowMs(); }, toggle, state: () => replay.state, duration };
  setPlayUi();
  update(true);
}

boot();
