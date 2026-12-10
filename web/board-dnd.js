// Drag and drop between stage columns with pointer events, so mouse, pen and touch share one path.
// Mouse: drag a card from anywhere on it. Touch: drag from the grip only, so the board still scrolls with a finger (the card menu is the other way).
// Nothing is written here: a drop calls onDrop(dealId, stage) and the board does the optimistic move.
const THRESHOLD = 6;
const EDGE = 56;

/** root: the kanban element. Columns carry data-stage-col, cards carry data-deal. opts: onDrop(id, stage), onStart(), onEnd(). */
export function enableDrag(root, opts) {
  root.addEventListener("dragstart", (e) => e.preventDefault());
  root.addEventListener("contextmenu", (e) => { if (e.target.closest("[data-grip]")) e.preventDefault(); });
  root.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const card = e.target.closest(".deal");
    if (!card || !root.contains(card)) return;
    const grip = e.target.closest("[data-grip]");
    if (e.pointerType !== "mouse" && !grip) return;
    if (!grip && e.target.closest("input, textarea, select, form, button, .postit, a.btn, a.btn-q")) return;
    begin(card, e);
  });

  function begin(card, down) {
    const rect = card.getBoundingClientRect();
    const s = { x: down.clientX, y: down.clientY, px: down.clientX, py: down.clientY, dx: down.clientX - rect.left, dy: down.clientY - rect.top, w: rect.width, started: false, ghost: null, over: null, raf: 0 };
    // A column is as tall as its cards, so a drop below the last card still counts: the column under the pointer, else the nearest one in that vertical strip.
    const stageAt = (x, y) => {
      const cols = [...root.querySelectorAll("[data-stage-col]")];
      const inside = document.elementFromPoint(x, y)?.closest("[data-stage-col]");
      if (inside) return inside;
      const box = root.getBoundingClientRect();
      if (y < box.top - EDGE || y > box.bottom + EDGE) return null;
      let best = null;
      let gap = Infinity;
      for (const c of cols) {
        const r = c.getBoundingClientRect();
        if (x < r.left || x > r.right) continue;
        const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        if (d < gap) { gap = d; best = c; }
      }
      return best;
    };

    const move = (e) => {
      if (e.pointerId !== down.pointerId) return;
      s.px = e.clientX;
      s.py = e.clientY;
      if (!s.started) {
        if (Math.hypot(e.clientX - s.x, e.clientY - s.y) < THRESHOLD) return;
        s.started = true;
        s.ghost = card.cloneNode(true);
        s.ghost.classList.add("ghost");
        s.ghost.removeAttribute("id");
        s.ghost.style.width = `${s.w}px`;
        document.body.append(s.ghost);
        card.classList.add("is-dragging");
        document.body.classList.add("dragging");
        opts.onStart?.();
        s.raf = requestAnimationFrame(scroller);
      }
      e.preventDefault();
      s.ghost.style.transform = `translate(${e.clientX - s.dx}px, ${e.clientY - s.dy}px)`;
      const col = stageAt(e.clientX, e.clientY);
      if (col !== s.over) {
        s.over?.classList.remove("drop-over");
        s.over = col;
        col?.classList.add("drop-over");
      }
    };

    /** Scrolls the board sideways, and the page up or down, while the card is held near an edge. */
    const scroller = () => {
      const box = root.getBoundingClientRect();
      if (s.px < box.left + EDGE) root.scrollLeft -= 14;
      else if (s.px > box.right - EDGE) root.scrollLeft += 14;
      if (s.py < EDGE) window.scrollBy(0, -14);
      else if (s.py > innerHeight - EDGE) window.scrollBy(0, 14);
      s.raf = requestAnimationFrame(scroller);
    };

    const finish = (drop) => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", cancel);
      document.removeEventListener("keydown", key);
      cancelAnimationFrame(s.raf);
      if (!s.started) return;
      const stage = drop ? s.over?.dataset.stageCol || "" : "";
      s.over?.classList.remove("drop-over");
      s.ghost.remove();
      card.classList.remove("is-dragging");
      document.body.classList.remove("dragging");
      // The click that ends a drag must not open the case.
      const swallow = (e) => { e.preventDefault(); e.stopPropagation(); };
      document.addEventListener("click", swallow, true);
      setTimeout(() => document.removeEventListener("click", swallow, true), 60);
      opts.onEnd?.();
      if (stage) opts.onDrop(card.dataset.deal, stage);
    };
    const up = (e) => { if (e.pointerId === down.pointerId) finish(true); };
    const cancel = (e) => { if (e.pointerId === down.pointerId) finish(false); };
    const key = (e) => { if (e.key === "Escape") finish(false); };
    document.addEventListener("pointermove", move, { passive: false });
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", cancel);
    document.addEventListener("keydown", key);
  }
}
