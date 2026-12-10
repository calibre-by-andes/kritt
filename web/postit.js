// Post-its: the next things to do on a deal. Kritt keeps them (not Twenty). Used on the deal cards and in the Case header.
// mountPostits(el, opts) draws the stack of small stickies into el and handles the writes: click to edit, Enter to save,
// Esc to cancel, the tick to discard one, "+" to add another.
import { esc, api, dayText } from "/deals-util.js";
import { splitPostits } from "/postit-sort.js";

const today = () => new Date().toISOString().slice(0, 10);

/** "by 5 Dec 2026", flagged late when the day has passed. */
export function dueHtml(due) {
  if (!due) return "";
  const late = due < today();
  return `<span class="pi-due num${late ? " late" : ""}">${late ? "was due " : "by "}${esc(dayText(due))}</span>`;
}

/**
 * opts: ws, id (deal id), posts (live post-its), limit (show this many, then "+N more"; default all), big (Case header size),
 * ui ({expanded, editing} kept by the owner so a redraw of the page keeps it; editing is a post-it id, "new" or null),
 * onChange(posts) after a write, onEditing(bool) when an editor opens or closes, onError(message).
 * Returns { set(posts) } so the owner can swap the list without redrawing the page.
 */
export function mountPostits(el, opts) {
  let posts = opts.posts || [];
  const ui = opts.ui || {};
  let busy = false;
  const base = `/api/crm/${encodeURIComponent(opts.ws)}/deals/${encodeURIComponent(opts.id)}/postits`;
  const limit = opts.limit ?? Infinity;
  const fail = (error) => { busy = false; draw(); (opts.onError || (() => {}))(error.message); };
  const setEditing = (v) => { ui.editing = v; opts.onEditing?.(Boolean(v)); draw(); };
  const changed = () => opts.onChange?.(posts);

  function editorHtml(post) {
    const key = esc(post?.id || "new");
    return `<form class="postit edit" autocomplete="off" data-form="${key}"><label class="sr" for="pi-t-${esc(opts.id)}-${key}">Next step</label>
      <textarea id="pi-t-${esc(opts.id)}-${key}" maxlength="200" rows="2" placeholder="The next thing to do">${esc(post?.text || "")}</textarea>
      <label class="pi-dl"><span>Due</span><input type="date" value="${esc(post?.due || "")}" aria-label="Due date, optional" /></label>
      <span class="pi-btns"><button type="submit" class="btn-p tiny">Save</button><button type="button" class="btn tiny" data-cancel>Cancel</button></span></form>`;
  }

  function stickyHtml(p) {
    return `<div class="postit" data-pi="${esc(p.id)}"><button type="button" class="pi-text" data-edit="${esc(p.id)}" title="Edit this next step"><span>${esc(p.text)}</span>${dueHtml(p.due)}</button>
      <button type="button" class="pi-done" data-done="${esc(p.id)}" aria-label="Done: discard this next step" title="Done, discard">&#10003;</button></div>`;
  }

  function wireForm(form, post) {
    const text = form.querySelector("textarea");
    text.focus();
    text.setSelectionRange(text.value.length, text.value.length);
    const cancel = () => setEditing(null);
    form.querySelector("[data-cancel]").onclick = cancel;
    text.onkeydown = (e) => {
      if (e.key === "Escape") { e.preventDefault(); cancel(); }
      else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const value = text.value.replace(/\s+/g, " ").trim();
      if (!value) { text.focus(); return; }
      if (busy) return;
      busy = true;
      form.querySelector("[type=submit]").disabled = true;
      const body = { text: value, due: form.querySelector("input[type=date]").value };
      try {
        if (post) {
          const { postit } = await api(`${base}/${encodeURIComponent(post.id)}`, { method: "PUT", body });
          posts = posts.map((x) => (x.id === post.id ? postit : x));
        } else {
          posts = [...posts, (await api(base, { method: "POST", body })).postit];
        }
        busy = false;
        ui.editing = null;
        opts.onEditing?.(false);
        changed();
        draw();
      } catch (error) { fail(error); }
    };
  }

  function draw() {
    el.classList.toggle("big", Boolean(opts.big));
    const { shown, hidden } = splitPostits(posts, limit, ui.expanded);
    const editing = ui.editing && (ui.editing === "new" || posts.some((p) => p.id === ui.editing)) ? ui.editing : null;
    if (!posts.length && editing !== "new") {
      el.innerHTML = `<button type="button" class="postit none" data-new>Add next step</button>`;
    } else {
      const rows = shown.map((p) => (editing === p.id ? editorHtml(p) : stickyHtml(p)));
      // The post-it being edited stays visible even when it would sit behind "+N more".
      const hiddenEdit = editing && editing !== "new" && !shown.some((p) => p.id === editing);
      if (hiddenEdit) rows.push(editorHtml(posts.find((p) => p.id === editing)));
      if (editing === "new") rows.push(editorHtml(null));
      const more = hidden && !hiddenEdit ? `<button type="button" class="pi-more" data-more aria-expanded="false">+${hidden} more</button>` : "";
      const less = ui.expanded && posts.length > limit ? `<button type="button" class="pi-more" data-less aria-expanded="true">Show fewer</button>` : "";
      const add = editing === "new" ? "" : `<button type="button" class="pi-add" data-new aria-label="Add another next step" title="Add another next step">+</button>`;
      el.innerHTML = `<div class="pi-stack">${rows.join("")}</div><div class="pi-foot">${more}${less}${add}</div>`;
    }
    el.querySelectorAll("form[data-form]").forEach((form) => wireForm(form, posts.find((p) => p.id === form.dataset.form) || null));
    el.querySelectorAll("[data-edit]").forEach((b) => { b.onclick = () => setEditing(b.dataset.edit); });
    el.querySelectorAll("[data-new]").forEach((b) => { b.onclick = () => setEditing("new"); });
    el.querySelector("[data-more]")?.addEventListener("click", () => { ui.expanded = true; draw(); });
    el.querySelector("[data-less]")?.addEventListener("click", () => { ui.expanded = false; draw(); });
    el.querySelectorAll("[data-done]").forEach((done) => {
      done.onclick = async () => {
        if (busy) return;
        busy = true;
        done.disabled = true;
        try {
          await api(`${base}/${encodeURIComponent(done.dataset.done)}`, { method: "DELETE" });
          posts = posts.filter((p) => p.id !== done.dataset.done);
          busy = false;
          changed();
          draw();
        } catch (error) { fail(error); }
      };
    });
  }

  draw();
  return { set: (next) => { posts = next || []; if (!ui.editing) draw(); } };
}

/** Discarded post-its of a deal, newest first, for the Business case tab. */
export function postitHistoryHtml(history) {
  if (!history?.length) return `<h3 class="sub">Done next steps</h3><p class="hint">None yet. A tick on a post-it moves it here.</p>`;
  return `<h3 class="sub">Done next steps <span class="hint num">${history.length}</span></h3><ul class="plain pi-hist">${history.map((p) => `<li><span class="pi-ht">${esc(p.text)}</span> <span class="hint num">${p.due ? `due ${esc(dayText(p.due))} · ` : ""}done ${esc(dayText((p.done_at || "").slice(0, 10)))}</span></li>`).join("")}</ul>`;
}
