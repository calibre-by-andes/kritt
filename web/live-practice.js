// Practice on the live screen: you type or speak, the synthetic prospect answers (the rehearsal engine). The seller can also let
// Kritt play their side (autoplay, as the rehearsal had it): the coach's line is the seller's turn and the prospect answers.
// Autoplay turns are marked, and the scorecard does not score them as the seller's. Calls go out only when the page asks.
import { clampTurns, isDuplicateSend, MAX_AUTOPLAY, runAutoplay, CLOSED_NOTE } from "/coach-core.js";
import { esc } from "/deals-util.js";

const $ = (id) => document.getElementById(id);
const line = (t, n) => ({ id: `${n}`, side: t.role === "seller" ? "seller" : "client", speaker: t.role === "seller" ? (t.autoplay ? "Kritt playing you" : "You") : t.speaker, text: t.text, autoplay: Boolean(t.autoplay) });

/**
 * hooks: { api, id: () => string, lines: () => array, segment: () => string | undefined, follow: (hint) => void,
 *          changed: () => void (lines changed: redraw the log, case and coach), refreshSay: () => void, fail: (m) => void, ended: () => boolean }
 */
export function createPractice(h) {
  const turn = { busy: false, lastSent: { text: "", at: 0 } };
  const auto = { mode: "step", n: 6, played: 0, running: false, paused: false, note: "", release: null, closed: false, looping: false };

  const left = () => Math.max(0, MAX_AUTOPLAY - h.lines().filter((t) => t.autoplay).length);

  function composeHtml() {
    const speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    return `<textarea id="say-in" rows="2" maxlength="1500" placeholder="What do you say? Ctrl+Enter sends." dir="auto"></textarea>
      <p class="row"><button type="button" class="btn-p" id="send">Send</button>${speech ? '<button type="button" id="speak">Speak</button>' : ""}</p><div id="autobox"></div>`;
  }

  function wire() {
    const speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    $("send").onclick = send;
    $("say-in").onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } };
    if (speech) $("speak").onclick = () => dictate(speech);
    drawAuto();
  }

  const locked = () => turn.busy || auto.running;

  function sayLine(text) {
    const box = $("say-in");
    if (!box || box.disabled || !text) return;
    box.value = text;
    send();
  }

  async function send() {
    const box = $("say-in");
    const text = box.value.trim();
    if (!text || turn.busy || auto.running) return;
    // The same line sent twice inside ten seconds is a double tap: drop it.
    if (isDuplicateSend({ text, lastText: turn.lastSent.text, lastAt: turn.lastSent.at, now: Date.now() })) { box.value = ""; h.fail("That line was just sent."); return; }
    turn.busy = true;
    turn.lastSent = { text, at: Date.now() };
    $("send").disabled = true;
    box.disabled = true;
    h.fail("");
    h.refreshSay();
    try {
      const out = await h.api(`/api/live/${h.id()}/turn`, { method: "POST", body: { text } });
      for (const t of out.turns) h.lines().push(line(t, h.lines().length));
      box.value = "";
      h.changed();
    } catch (e) {
      turn.lastSent = { text: "", at: 0 }; // a failed send may be tried again at once
      h.fail(e);
    }
    turn.busy = false;
    if (!h.ended()) h.refreshSay();
    box.disabled = false;
    $("send").disabled = false;
    box.focus();
  }

  function dictate(Speech) {
    const r = new Speech();
    r.interimResults = false;
    r.onresult = (e) => { $("say-in").value = `${$("say-in").value} ${[...e.results].map((x) => x[0].transcript).join(" ")}`.trim(); };
    r.onerror = () => h.fail("The browser could not hear you. Type instead.");
    r.start();
  }

  // ---------- autoplay ----------

  function drawAuto() {
    const box = $("autobox");
    if (!box) return;
    const n = left();
    box.innerHTML = `<details class="auto" ${auto.running || auto.played ? "open" : ""}><summary>Autoplay: let Kritt play your side</summary>
      <p class="hint">Kritt uses the coach's line as your turn and the prospect answers. Autoplay turns are marked and are not scored as yours. ${n} turn${n === 1 ? "" : "s"} left in this practice.</p>
      <p class="row"><label class="f"><span>Turns</span> <select id="an" ${auto.running ? "disabled" : ""}>${[2, 4, 6, 8, 12, 16, 20, 24].map((k) => `<option ${k === auto.n ? "selected" : ""}>${k}</option>`).join("")}</select></label>
        <label class="f"><span>Pace</span> <select id="am" ${auto.running ? "disabled" : ""}><option value="step" ${auto.mode === "step" ? "selected" : ""}>Step by step</option><option value="auto" ${auto.mode === "auto" ? "selected" : ""}>Continuous</option></select></label>
        ${auto.running ? `${auto.mode === "step" && auto.release ? '<button type="button" class="btn-p" id="anext">Next turn</button>' : ""}${auto.mode === "auto" ? `<button type="button" id="apause">${auto.paused ? "Resume" : "Pause"}</button>` : ""}<button type="button" class="ghost" id="astop">Stop</button>` : `<button type="button" class="btn-p" id="astart" ${n ? "" : "disabled"}>Start autoplay</button>`}
        <span class="hint" role="status">${auto.running ? `${auto.played} of ${auto.n} played${auto.paused ? ", paused" : ""}` : auto.played ? `${auto.played} played` : ""}</span></p>
      ${auto.closed ? `<p class="hint" role="status">${esc(CLOSED_NOTE)}</p>` : ""}${auto.note ? `<p class="error" role="alert">${esc(auto.note)}</p>` : ""}</details>`;
    $("an")?.addEventListener("change", (e) => { auto.n = clampTurns(e.target.value); });
    $("am")?.addEventListener("change", (e) => { auto.mode = e.target.value === "auto" ? "auto" : "step"; });
    $("astart")?.addEventListener("click", start);
    $("anext")?.addEventListener("click", () => { const r = auto.release; auto.release = null; drawAuto(); r?.(true); });
    $("apause")?.addEventListener("click", () => { auto.paused = !auto.paused; if (!auto.paused && !auto.looping) loop(auto.n - auto.played); drawAuto(); });
    $("astop")?.addEventListener("click", () => { auto.running = false; auto.paused = false; const r = auto.release; auto.release = null; r?.(false); drawAuto(); });
  }

  function start() {
    if (auto.running || turn.busy || h.ended()) return;
    Object.assign(auto, { played: 0, paused: false, note: "", closed: false, running: true });
    loop(auto.n);
  }

  /** Pausing lets the turn in flight finish, then stops; resuming starts the loop again for the turns left. */
  async function loop(n) {
    auto.looping = true;
    drawAuto();
    const res = await runAutoplay({
      n,
      isPaused: () => auto.paused || !auto.running,
      beforeStep: auto.mode === "step" ? () => new Promise((go) => { auto.release = go; drawAuto(); }) : undefined,
      step: async () => {
        turn.busy = true;
        $("say-in")?.setAttribute("disabled", "");
        h.refreshSay();
        try {
          const out = await h.api(`/api/live/${h.id()}/autoplay`, { method: "POST", body: { segment_id: h.segment() } });
          if (out.off) { auto.note = out.note; return { stop: "off" }; }
          // The next step is agreed and the closing line is said: the meeting is over, so autoplay stops.
          if (out.closed) { auto.closed = true; return { stop: "closed" }; }
          for (const t of out.turns) h.lines().push(line(t, h.lines().length));
          if (out.coach?.suggestion) h.follow(out.coach.suggestion.segment_hint);
          auto.played += 1;
          h.changed();
          return {};
        } catch (e) {
          auto.note = e.message;
          return { stop: "error" };
        } finally {
          turn.busy = false;
          $("say-in")?.removeAttribute("disabled");
          if (!h.ended()) h.refreshSay();
        }
      },
    });
    auto.looping = false;
    if (res.reason !== "paused") auto.running = false;
    drawAuto();
  }

  return { composeHtml, wire, sayLine, locked, drawAuto, stop: () => { auto.running = false; auto.paused = false; auto.release?.(false); auto.release = null; } };
}
