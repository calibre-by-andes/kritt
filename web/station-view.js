// Station drawing, shared by the live station (station.js) and the guided demo player (demo.js).
// Every function takes the state object `st` and a view object and does no network calls.
// st fields: lang, langSet, view, prev, expanded, ptsOpen, openingUser, lastLineAt, plus optional
//   $ (id -> element; defaults to document.getElementById), dirTarget (element that gets lang and dir; defaults to <html>),
//   root (element searched for flashing cards) and clock (() => elapsed ms override; the demo passes media time).
import { STR, langOf, esc, topicState, orderedTopics, fmt, lengthMin, elapsedMs, boundaries, behind, meetingStatus, noteServerClock, mapHTML } from "/prep.js";
import { UI_RAW, fill, LANGS } from "/i18n.js";

const makeUi = (code) => {
  const raw = { ...UI_RAW.en, ...UI_RAW[code] };
  return { ...raw, talked: (p, sec) => fill(raw.talked, { p, s: sec }) };
};
export const UI = Object.fromEntries(Object.keys(UI_RAW).map((code) => [code, makeUi(code)]));
export const RTL = new Set(LANGS.filter((l) => l.rtl).map((l) => l.code));

const stubs = new Map();
/** The element for an id. A page without that element gets a detached stand-in, so shared drawing never throws. */
export function el(st, id) {
  const found = st.$ ? st.$(id) : document.getElementById(id);
  if (found) return found;
  let stub = stubs.get(id);
  if (!stub) stubs.set(id, (stub = document.createElement("span")));
  return stub;
}

/** Set the page language and direction once per language. True when it changed. Timer, counts and figures carry dir="ltr". */
export function setLang(st, lang) {
  if (st.lang === lang && st.langSet) return false;
  st.lang = lang;
  st.langSet = true;
  const target = st.dirTarget || document.documentElement;
  target.lang = lang;
  target.dir = RTL.has(lang) ? "rtl" : "ltr";
  return true;
}

export const openingShown = (st) => {
  if (st.openingUser != null) return st.openingUser;
  const talked = (st.view?.talk?.seller_ms || 0) + (st.view?.talk?.client_ms || 0) > 0;
  const elapsed = st.clock ? st.clock() : elapsedMs(st.view);
  return !(st.lastLineAt > 0 || talked || elapsed > 3 * 60000);
};

export function renderOpening(st) {
  const view = st.view, box = el(st, "opening"), t = STR[st.lang];
  const intro = Array.isArray(view?.intro) ? view.intro.filter(Boolean) : [];
  box.hidden = !intro.length;
  if (!intro.length) return;
  const show = openingShown(st);
  const seq = orderedTopics(view).map((x, i) => `<span class="step"><b>${i + 1}</b> ${esc(x.title)}</span>`).join(`<span class="arr" aria-hidden="true"> &rarr; </span>`);
  box.innerHTML = `<h2><span>${esc(t.opening)}</span><button class="otog ghost" type="button" aria-expanded="${show}">${esc(show ? t.hide : t.showOpening)}</button></h2>` + (show
    ? `<div><b>${esc(t.openingQs)}</b><ul>${intro.map((q) => `<li>${esc(q)}</li>`).join("")}</ul></div><p class="seqline"><b>${esc(t.sequence)}</b> ${seq}</p>` : "");
}

export function renderTimer(st) {
  const view = st.view;
  if (!view) return;
  const t = STR[st.lang];
  const status = meetingStatus(view), ms = st.clock ? st.clock() : elapsedMs(view), total = lengthMin(view) * 60000;
  el(st, "clock").textContent = `${fmt(status === "idle" ? 0 : ms)} / ${fmt(total)}`;
  const len = el(st, "meetlen");
  len.hidden = status !== "idle";
  if (len.options && len.value !== String(lengthMin(view))) len.value = String(lengthMin(view));
  el(st, "tstart").hidden = status !== "idle";
  const pause = el(st, "tpause");
  pause.hidden = status === "idle";
  pause.textContent = status === "paused" ? t.resume : t.pause;
  el(st, "treset").hidden = status === "idle";
  const late = status === "running" && behind(view, ms);
  el(st, "clock").classList.toggle("late", late);
  el(st, "tbar").hidden = status === "idle";
  el(st, "tbar").classList.toggle("late", late);
  el(st, "tfill").style.width = `${Math.min(100, (ms / total) * 100)}%`;
  const b = boundaries(view);
  const sig = b ? `${b.join(",")}|${total}` : "";
  const ticks = el(st, "tticks");
  if (ticks.dataset.sig !== sig) {
    ticks.dataset.sig = sig;
    ticks.innerHTML = b ? b.slice(0, -1).filter((x) => x < total).map((x) => `<u style="left:${(x / total) * 100}%"></u>`).join("") : "";
  }
  const left = total - ms;
  const banner = el(st, "banner5");
  banner.hidden = !(status !== "idle" && left > 0 && left <= 5 * 60000);
  banner.textContent = t.banner;
}

/** Draw a station view. keepFlash skips the card flash (a re-render, or a seek in the demo). */
export function drawView(st, view, keepFlash) {
  if (!view?.topics) return;
  st.view = noteServerClock(view);
  st.lastViewAt = performance.now();
  setLang(st, langOf(view.language));
  st.prev ||= {};
  st.expanded ||= new Set();
  st.ptsOpen ||= new Set();
  const u = UI[st.lang], t = STR[st.lang];
  const pct = view.talk?.seller_pct;
  el(st, "you").style.width = `${pct ?? 0}%`;
  el(st, "youPct").textContent = pct == null ? "–" : `${pct}%`;
  el(st, "themPct").textContent = pct == null ? "–" : `${100 - pct}%`;
  el(st, "talkYou").textContent = u.you;
  el(st, "talkThem").textContent = u.them;
  const lp = view.last_pass;
  el(st, "lat").textContent = lp ? `${(lp.ms / 1000).toFixed(1)} s · ${view.passes}${lp.error ? " · error" : ""}` : u.wait;
  const len = String(lengthMin(view));
  const meetlen = el(st, "meetlen");
  if (meetlen.options) {
    if (![...meetlen.options].some((o) => o.value === len)) meetlen.insertAdjacentHTML("beforeend", `<option value="${len}">${len}</option>`);
    meetlen.value = len;
  }
  el(st, "mapwrap").innerHTML = mapHTML(view, st.lang);
  const running = meetingStatus(view) !== "idle";
  el(st, "grid").innerHTML = orderedTopics(view).map((x) => {
    const sig = JSON.stringify(x.checks);
    const changed = !keepFlash && st.prev[x.id] != null && st.prev[x.id] !== sig;
    st.prev[x.id] = sig;
    const done = topicState(x) === "done";
    const folded = done && !st.expanded.has(x.id);
    const planned = typeof x.minutes === "number" ? x.minutes : null;
    const used = Math.floor((x.talk?.ms || 0) / 60000);
    const planTxt = planned == null ? "" : running ? `${used}/${planned} ${t.minutes}` : `${planned} ${t.minutes}`;
    const pts = Array.isArray(x.points) ? x.points : [];
    const checks = (x.checks || []).map((c) => `<li><button type="button" class="ck" data-key="${esc(x.id)}.${esc(c.id)}" data-status="${esc(c.status)}" title="${esc(t.cycle)}"><i class="dot ${esc(c.status)}"></i><span>${esc(c.label)}${c.note ? `<span class="note">${esc(c.note)}</span>` : ""}</span></button></li>`).join("");
    return `<section class="box ${done ? "done" : ""} ${changed ? "flash" : ""}" data-topic="${esc(x.id)}" id="card-${esc(x.id)}">
      <h2><span class="tt">${done ? `<span class="tick" aria-hidden="true">&#10003;</span>` : ""}${esc(x.title)} ${done ? `<span class="cov">${esc(t.coveredLabel)}</span>` : ""}</span>
        <span>${planTxt ? `<span class="plan" dir="ltr" title="${esc(u.plan)}">${esc(planTxt)}</span> ` : ""}<small dir="ltr">${x.have}/${x.total}</small></span></h2>
      <div class="meter"><i style="width:${Number(x.completion) || 0}%"></i></div>
      ${folded ? `<button type="button" class="fold" data-topic="${esc(x.id)}" aria-expanded="false">&#10003; ${esc(t.checksOne(x.total))}</button>` : `<ul class="checks">${checks}</ul>${done ? `<button type="button" class="fold" data-topic="${esc(x.id)}" aria-expanded="true">${esc(t.hide)}</button>` : ""}`}
      ${pts.length ? `<details class="pts" data-topic="${esc(x.id)}" ${st.ptsOpen.has(x.id) ? "open" : ""}><summary>${esc(t.points)}</summary><ul>${pts.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></details>` : ""}
      ${x.talk?.ms ? `<div class="tshare">${esc(u.talked(x.talk.seller_pct, Math.round(x.talk.ms / 1000)))}</div>` : done ? "" : `<div class="tshare">${esc(u.idle)}</div>`}
    </section>`;
  }).join("");
  renderOpening(st);
  renderTimer(st);
  setTimeout(() => (st.root || document).querySelectorAll(".box.flash").forEach((b) => b.classList.remove("flash")), 1200);
}
