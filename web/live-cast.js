// "Who are you meeting?" on the live screen: a strip of character tiles above the brief. Each tile is a person we know about (the invite, the
// voices heard in this meeting, the business case, Twenty): a round avatar with initials, a name, a role, and a dot when they spoke. The owner clicks
// to choose up to 3; the brief follows the choice. Others see the strip read-only. The view is pure (it takes the words as an argument) so Node tests can import it.
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** A hue from the name, so one person keeps one colour. */
export const hueOf = (name) => {
  let h = 0;
  for (const ch of String(name ?? "")) h = (h * 31 + ch.codePointAt(0)) % 360;
  return h;
};

export function tileHtml(c, w, canEdit) {
  const spoke = c.talk > 0 ? `<i class="cs-dot" title="${esc(w.castSpoke)}" aria-hidden="true"></i><span class="sr-only"> ${esc(w.castSpoke)}</span>` : "";
  return `<button type="button" class="cs-tile${c.picked ? " on" : ""}" data-ref="${esc(c.ref)}" aria-pressed="${c.picked ? "true" : "false"}"${canEdit ? "" : " disabled"}>
    <span class="cs-av" style="--h:${hueOf(c.name)}" aria-hidden="true">${esc(c.initials)}${c.picked ? '<b class="cs-ck">&#10003;</b>' : ""}</span>
    <span class="cs-nm">${esc(c.name)}${spoke}</span><span class="cs-rl">${esc(c.role || c.org)}</span></button>`;
}

export function castHtml(d, w) {
  // One suggestion at a time, in a row of fixed height that is there with or without it, so the controls below never move.
  const s = (d.suggest || [])[0];
  const chip = s ? `<p class="cs-sug"><span>${esc(String(w.castSuggest).replace("{voice}", () => s.voice).replace("{name}", () => s.name))}</span> <button type="button" class="btn-p cs-add" data-ref="${esc(s.ref)}">${esc(w.castAdd)}</button></p>` : "";
  const strip = d.cast.length ? `<div class="cs-strip" role="group" aria-label="${esc(w.castHeading)}">${d.cast.map((c) => tileHtml(c, w, d.owner)).join("")}</div>` : `<p class="hint">${esc(w.castEmpty)}</p>`;
  return `<h2 class="cs-h">${esc(w.castHeading)} <span class="hint">${esc(d.owner ? w.castHint : w.castReadOnly)}</span></h2>${d.owner ? `<div class="cs-sugbox">${chip}</div>` : ""}${strip}<p class="error" role="alert" data-cs-err></p>`;
}

/** How often a running meeting asks again who is talking, so a new voice can be suggested. */
export const CAST_POLL_MS = 30_000;
/** After the last save, how long before the page is told to make the brief again: a burst of picks costs one build. */
export const CAST_SETTLE_MS = 1_500;

/** What a redraw is decided by: who is picked, who is suggested, and the set of people. Talk counts alone never redraw the strip. */
export const castSig = (d) => JSON.stringify([d.owner, d.ended, d.cast.filter((c) => c.picked).map((c) => c.ref), (d.suggest || []).map((s) => s.ref), d.cast.map((c) => c.ref).sort()]);

/**
 * The strip: loads at once, toggles a person on click, and calls `changed()` (the page makes the brief again) once the picks have settled. While a save is
 * in flight the tiles are disabled (aria-busy), so no pick is lost. While the meeting runs it asks again every 30 seconds and when the tab comes back;
 * it redraws only when the picks, the suggestions or the people changed, never under the pointer or a focused tile, and never with an answer older than a
 * save. It stops when the meeting has ended or the strip left the page.
 */
export function mountCast({ box, api, id, words, changed }) {
  const w = words();
  let data = null;
  let shown = "";
  let busy = false;
  let gen = 0;
  let timer = null;
  let settle = null;
  const draw = () => {
    // Keep the scroll position and the focused tile through a redraw.
    const had = box.querySelector(".cs-strip");
    const left = had ? had.scrollLeft : 0;
    const f = document.activeElement && box.contains(document.activeElement) ? document.activeElement.dataset?.ref : null;
    box.innerHTML = castHtml(data, w);
    shown = castSig(data);
    const strip = box.querySelector(".cs-strip");
    if (strip) strip.scrollLeft = left;
    if (f) [...box.querySelectorAll(".cs-tile")].find((t) => t.dataset.ref === f)?.focus({ preventScroll: true });
    box.querySelectorAll(".cs-tile").forEach((b) => (b.onclick = () => toggle(b.dataset.ref)));
    box.querySelectorAll(".cs-add").forEach((b) => (b.onclick = () => save([...picked(), b.dataset.ref])));
  };
  const picked = () => data.cast.filter((c) => c.picked).map((c) => c.ref);
  const say = (m) => { const e = box.querySelector("[data-cs-err]"); if (e) e.textContent = m || ""; };
  const lock = (on) => {
    busy = on;
    if (on) box.setAttribute("aria-busy", "true"); else box.removeAttribute("aria-busy");
    box.querySelectorAll("button").forEach((b) => (b.disabled = on || (b.classList.contains("cs-tile") && !data.owner)));
  };
  const save = async (refs) => {
    if (busy) return;
    if (refs.length > data.max) return say(w.castMax);
    lock(true);
    gen++;
    let err = "";
    try {
      data = await api(`/api/live/${id}/counterparts`, { method: "PUT", body: { refs } });
    } catch (e) { err = e.message || w.err; }
    gen++;
    lock(false);
    draw();
    say(err);
    if (!err) { clearTimeout(settle); settle = setTimeout(() => changed?.(), CAST_SETTLE_MS); }
  };
  const toggle = (ref) => {
    if (!data.owner || busy) return;
    const now = picked();
    save(now.includes(ref) ? now.filter((r) => r !== ref) : [...now, ref]);
  };
  const stop = () => { clearInterval(timer); timer = null; document.removeEventListener?.("visibilitychange", onVisible); };
  const poll = async () => {
    if (!box.isConnected || data.ended) return stop();
    if (busy || document.hidden) return;
    const mine = gen;
    try {
      const next = await api(`/api/live/${id}/cast`);
      if (busy || mine !== gen) return; // an answer older than a save is dropped
      data = next;
      if (castSig(next) !== shown) {
        // Not under the pointer or the focus: the redraw waits for the next tick.
        if (box.matches(":hover") || box.contains(document.activeElement)) return;
        draw();
      }
      if (data.ended) stop();
    } catch { /* the next tick tries again */ }
  };
  function onVisible() { if (document.visibilityState === "visible") poll(); }
  return api(`/api/live/${id}/cast`).then((d) => {
    data = d;
    draw();
    if (!data.ended) {
      timer = setInterval(poll, CAST_POLL_MS);
      document.addEventListener?.("visibilitychange", onVisible);
    }
  }).catch(() => { box.hidden = true; });
}
