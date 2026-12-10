// What the old station gave a meeting, now inside the live screen: the meeting clock (start, pause, reset, length), talk share,
// and the checklist of topics with its opening questions. It draws with the same code the guided demo and the old station used
// (station-view.js) into elements of the live page. Nothing here is a client page: seller only.
// In a practice meeting the clock is simulated by the pulse bar, so the timer elements are left out and only talk share and the
// checklist are drawn.
import { STR, langOf, openPrepDialog, injectStyles, elapsedMs, meetingStatus } from "/prep.js";
import { UI, drawView, openingShown, renderOpening, renderTimer } from "/station-view.js";

const NEXT = { missing: "ask", ask: "have", have: "missing" };
const TIMER_IDS = new Set(["clock", "meetlen", "tstart", "tpause", "treset", "tbar", "tfill", "tticks", "banner5"]);
const $ = (id) => document.getElementById(id);

/** The HTML of the clock row (real meeting only) and the checklist pane. Both are drawn once by the live page. */
export const timerHtml = (practice) => (practice
  ? `<span id="clock" class="clock" dir="ltr" aria-live="off">00:00</span><span class="hint">simulated time</span>`
  : `<span id="clock" class="clock" dir="ltr" aria-live="off">00:00</span><button type="button" id="tstart" class="btn-p">Start clock</button><button type="button" id="tpause" hidden>Pause</button><button type="button" id="treset" class="ghost" hidden>Reset clock</button>`);
export const talkHtml = () => `<div class="talkbar"><i id="you"></i></div><div class="talklabel"><b id="youPct" dir="ltr">&ndash;</b> <span id="talkYou">you</span> &middot; <b id="themPct" dir="ltr">&ndash;</b> <span id="talkThem">them</span></div>`;
export const checklistHtml = () => `<div class="row"><button type="button" id="stprep">Prep for this meeting</button><button type="button" id="streset" class="ghost" title="Clear the checklist for this meeting">Reset checklist</button></div>
  <section id="opening" class="opening" hidden></section><section class="mapwrap" id="mapwrap"></section><main id="grid" class="grid"></main>`;

/**
 * @param {{ api: Function, boardId: string, practice: boolean, onChange: () => void, onError: (m: string) => void }} o
 */
export function createStation({ api, boardId, practice, onChange, onError }) {
  const ss = { lang: "en", expanded: new Set(), ptsOpen: new Set(), openingUser: null, view: null, prev: {}, lastLineAt: 0, lastViewAt: 0 };
  ss.$ = (id) => (practice && TIMER_IDS.has(id) ? null : $(id));
  const draw = (view, keep) => {
    if (!view?.topics) return;
    ss.dirTarget = $("stpane") || undefined;
    drawView(ss, view, keep);
    onChange();
  };
  const meeting = async (body) => {
    try { draw(await api(`/api/boards/${boardId}/station/meeting`, { method: "POST", body })); } catch (e) { onError(e.message); }
  };
  const setCheck = async (key, status) => {
    try { draw(await api(`/api/boards/${boardId}/station/check`, { method: "POST", body: { key, status } })); } catch (e) { onError(e.message); }
  };

  function wire() {
    injectStyles();
    if ($("tstart")) $("tstart").onclick = () => meeting({ action: "start" });
    if ($("tpause")) $("tpause").onclick = () => meeting({ action: meetingStatus(ss.view) === "paused" ? "resume" : "pause" });
    if ($("treset")) $("treset").onclick = () => meeting({ action: "reset" });
    $("stprep").onclick = () => openPrepDialog({ board: boardId, lang: ss.lang, view: ss.view, onView: draw });
    $("streset").onclick = async () => {
      if (confirm(UI[ss.lang].resetAsk)) draw(await api(`/api/boards/${boardId}/station/reset`, { method: "POST" }));
    };
    $("mapwrap").onclick = (e) => {
      const seg = e.target.closest("[data-topic]");
      const card = seg && [...document.querySelectorAll(".box")].find((b) => b.dataset.topic === seg.dataset.topic);
      card?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    };
    $("grid").onclick = (e) => {
      const ck = e.target.closest("button.ck");
      if (ck) return void setCheck(ck.dataset.key, NEXT[ck.dataset.status] || "ask");
      const fold = e.target.closest("button.fold");
      if (fold) { const id = fold.dataset.topic; ss.expanded.has(id) ? ss.expanded.delete(id) : ss.expanded.add(id); draw(ss.view, true); }
    };
    $("grid").addEventListener("toggle", (e) => {
      const d = e.target.closest?.("details.pts");
      if (d) d.open ? ss.ptsOpen.add(d.dataset.topic) : ss.ptsOpen.delete(d.dataset.topic);
    }, true);
    $("opening").onclick = (e) => {
      if (e.target.closest("button.otog")) { ss.openingUser = !openingShown(ss); renderOpening(ss); }
    };
  }

  return {
    wire,
    draw,
    meeting,
    get view() { return ss.view; },
    lang: () => langOf(ss.view?.language),
    /** Elapsed milliseconds on the meeting clock (real meetings), or null when the clock has not started. */
    elapsed: () => (ss.view && meetingStatus(ss.view) !== "idle" ? elapsedMs(ss.view) : 0),
    status: () => (ss.view ? meetingStatus(ss.view) : "idle"),
    lineSeen: () => { ss.lastLineAt = performance.now(); },
    /** Every half second: the clock text and the opening card follow the time. */
    tick() {
      if (!ss.view) return;
      if (!practice) renderTimer(ss);
      if (ss.openingUser == null && !$("opening").hidden && !openingShown(ss)) renderOpening(ss);
    },
    async load() {
      draw(await api(`/api/boards/${boardId}/station`));
    },
    strings: () => STR[ss.lang],
  };
}
