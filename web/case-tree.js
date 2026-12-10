// The case tree on screen: minimal boxes (one line, one small mark, the owner), branches that collapse, and a detail panel for everything
// else. Used by the Case page (editable) and the live screen (read only, marks for this meeting, the branch in discussion open).
// The pure parts live in case-tree-model.js. Words come from TREE_RAW in i18n.js; nothing here is shown in a fixed language.
import { esc } from "/deals-util.js";
import { TREE_RAW, browserLang } from "/i18n.js";
import { KIND_KEY, KINDS, LINK_KEY, LINK_KEY_BY, LINK_TYPES, MARK_KEY, STATE_GLYPH, STATE_KEY, UNPLACED, buildTree, evidenceRows, fillText, linksOf, openIds, parentsForKind, rerunText, validParents, visibleNodes } from "/case-tree-model.js";

/** The words in the page's language (the browser's), English for any word not written yet. */
export const treeWords = () => ({ ...TREE_RAW.en, ...(TREE_RAW[browserLang()] || {}) });

const kindOpts = (t) => KINDS.filter((k) => k !== "stakeholder").map((k) => [k, t[KIND_KEY[k]]]);

function boxHtml(v, ctx) {
  const { t, marks, open } = ctx;
  const branch = v.children.length > 0;
  const expanded = open.has(v.id);
  const mk = marks[v.id];
  const state = v.state in STATE_KEY ? v.state : "heard";
  const stateWord = t[STATE_KEY[state]];
  const own = v.owner ? `<span class="ct-own">${esc(fillText(t.owner, { name: v.owner }))}</span>` : "";
  // Only the top two levels carry a level word, numbered in order: "Objective", "Priority 1", "Priority 2".
  const level = v.parent_id === UNPLACED ? "" : v.kind === "objective" ? t.objective : v.kind === "priority" ? `${t.priority} ${(ctx.prio = (ctx.prio || 0) + 1)}` : "";
  const lv = level ? `<span class="ct-lv" aria-hidden="true">${esc(level)}</span>` : "";
  const mark = mk ? `<span class="ct-new ct-${esc(mk)}">${esc(t[MARK_KEY[mk]])}</span>` : "";
  const kids = branch && expanded ? `<ul role="group" class="ct-group">${v.children.map((c) => boxHtml(c, ctx)).join("")}</ul>` : "";
  return `<li role="treeitem" class="ct-item" data-id="${esc(v.id)}" aria-level="${v.depth + 1}"${branch ? ` aria-expanded="${expanded}"` : ""} aria-selected="false" tabindex="${ctx.tab === v.id ? 0 : -1}">
    <div class="ct-box ct-${esc(state)}${mk ? " ct-touched" : ""}${v.id === ctx.focus ? " ct-focus" : ""}">
      ${branch ? `<button type="button" class="ct-tw" tabindex="-1" data-toggle="${esc(v.id)}" aria-label="${esc(expanded ? t.collapse : t.expand)}"><span aria-hidden="true">${expanded ? "▾" : "▸"}</span></button>` : '<span class="ct-tw ct-nokids" aria-hidden="true"></span>'}
      <span class="ct-mk ct-m-${esc(state)}" role="img" aria-label="${esc(stateWord)}" title="${esc(stateWord)}">${STATE_GLYPH[state]}</span>
      <span class="ct-tx">${lv}<span class="ct-sr">${esc(t[KIND_KEY[v.kind]] || "")}: </span>${esc(v.label)}${own}</span>${mark}
    </div>${kids}</li>`;
}

function treeHtml(model, ctx) {
  const t = ctx.t;
  ctx.prio = 0;
  const roots = model.roots.length ? `<ul role="tree" class="ct" aria-label="${esc(t.tree)}">${model.roots.map((v) => boxHtml(v, ctx)).join("")}</ul>` : "";
  const bucket = model.bucket.length
    ? `<section class="ct-bucket"><h3>${esc(t.unplaced)} <span class="hint num">${model.bucket.length}</span></h3><p class="hint">${esc(t.unplacedHint)}</p><ul role="tree" class="ct" aria-label="${esc(t.unplaced)}">${model.bucket.map((v) => boxHtml(v, ctx)).join("")}</ul></section>`
    : "";
  return `${roots || (model.bucket.length ? "" : `<p class="hint">${esc(t.empty)}</p>`)}${bucket}`;
}

const optionsHtml = (list, t, model, selected) =>
  list.map((p) => `<option value="${esc(p.id === null ? "" : p.id)}"${(p.id ?? "") === (selected ?? "") ? " selected" : ""}>${esc(p.id === null ? t.top : p.id === UNPLACED ? t.unplaced : `${t[KIND_KEY[p.kind]]}: ${p.label}`.slice(0, 90))}</option>`).join("");

function detailHtml(v, model, ctx) {
  const { t, urls, version, editable } = ctx;
  const ev = evidenceRows(v)
    .map((e) => {
      const url = urls[e.source_id] || (e.is_meeting ? `/#/b/${e.source_id}` : "");
      const label = [e.label, e.date].filter(Boolean).join(", ");
      const who = [e.speaker && fillText(t.saidBy, { name: e.speaker }), e.time && fillText(t.atTime, { t: e.time })].filter(Boolean).join(" · ");
      return `<li>${who ? `<span class="who">${esc(who)}</span>` : ""}${e.quote ? `<blockquote>${esc(e.quote)}</blockquote>` : ""}${label ? `<span class="src">${url ? `<a href="${esc(url)}">${esc(label)}</a>` : esc(label)}</span>` : ""}</li>`;
    })
    .join("");
  const c = v.contradiction;
  const contra = c ? `<p class="contra"><b>${esc(t.contradicts)}:</b> ${esc(c.text)}${c.quote ? `<br /><i>${esc(c.quote)}</i>` : ""}</p>` : "";
  const links = linksOf(model, v.id)
    .map((l) => `<li>${esc(l.outgoing ? t[LINK_KEY[l.type]] : t[LINK_KEY_BY[l.type]])} <a href="#" data-goto="${esc(l.other_id)}">${esc(l.other_label)}</a>${editable ? ` <button type="button" class="btn tiny" data-unlink="${esc(l.id)}">${esc(t.removeLink)}</button>` : ""}</li>`)
    .join("");
  const others = [...model.byId.values()].filter((o) => o.id !== v.id);
  const inBucket = v.parent_id === UNPLACED;
  const parents = validParents(model, v.id);
  const actions = editable
    ? `${v.placed_by === "seller" ? `<p class="hint">${esc(t.sellerNote)}</p>` : ""}
      <form data-form="move"><label>${esc(inBucket ? t.place : t.moveTo)} <select name="parent">${optionsHtml(parents, t, model, v.parent_id)}</select></label> <button class="btn" type="submit">${esc(inBucket ? t.place : t.move)}</button></form>
      <form data-form="edit"><label>${esc(t.textLabel)} <input name="text" value="${esc(v.kind === "stakeholder" ? "" : v.text)}" maxlength="400" ${v.kind === "stakeholder" ? "disabled" : ""} /></label> <label>${esc(t.ownerLabel)} <input name="owner" value="${esc(v.owner || "")}" maxlength="120" /></label> <button class="btn" type="submit">${esc(t.save)}</button></form>
      <form data-form="link"><label>${esc(t.linkTo)} <select name="to">${others.map((o) => `<option value="${esc(o.id)}">${esc(o.label.slice(0, 80))}</option>`).join("")}</select></label> <label>${esc(t.linkKind)} <select name="type">${LINK_TYPES.map((k) => `<option value="${k}">${esc(t[LINK_KEY[k]])}</option>`).join("")}</select></label> <button class="btn" type="submit">${esc(t.addLink)}</button></form>
      <p class="error" role="alert" data-err></p>`
    : "";
  return `<header class="ct-dh"><h3 id="ct-dt">${esc(v.label)}</h3><button type="button" class="btn" data-close>${esc(t.closeBtn)}</button></header>
    <p class="hint">${esc(t[KIND_KEY[v.kind]] || "")} · ${esc(t[STATE_KEY[v.state] || "heard"])}${v.owner ? ` · ${esc(fillText(t.owner, { name: v.owner }))}` : ""}${version ? ` · ${esc(fillText(t.version, { n: version }))}` : ""}</p>
    ${contra}<ul class="srcs">${ev || `<li class="hint">${esc(t.noQuote)}</li>`}</ul>
    <h4>${esc(t.links)}</h4>${links ? `<ul class="plain">${links}</ul>` : `<p class="hint">${esc(t.noLinks)}</p>`}${actions}`;
}

/**
 * Draws the tree into `host` and keeps it. opts: { tree, version, editable, marks, focus, urls, act(body) -> { tree, version }, depth }.
 * Returns { set({ tree, version, marks, focus }), openNode(id) }. Open branches survive a redraw; a new `focus` opens its path.
 */
export function mountTree(host, opts) {
  const t = treeWords();
  const st = { tree: opts.tree, version: opts.version || 0, marks: opts.marks || {}, focus: opts.focus || null, open: opts.state?.open || null, tab: null, seen: opts.state?.seen || new Set() };
  const body = document.createElement("div");
  const dlg = document.createElement("dialog");
  dlg.className = "ct-dlg";
  dlg.setAttribute("aria-labelledby", "ct-dt");
  host.replaceChildren(body, dlg);
  let model = buildTree(st.tree);
  let current = null;

  const ctx = () => ({ t, marks: st.marks, open: st.open, focus: st.focus, tab: st.tab, urls: opts.urls || {}, version: st.version, editable: Boolean(opts.editable) });
  const prime = () => {
    if (!st.open) st.open = openIds(model, { focus: st.focus, depth: opts.depth ?? 2 });
    else {
      // Branches that appeared since the last draw open by their own rule; ones the reader closed stay closed.
      for (const id of openIds(model, { focus: st.focus, depth: opts.depth ?? 2 })) if (!st.seen.has(id)) st.open.add(id);
    }
    for (const id of model.byId.keys()) st.seen.add(id);
    if (opts.state) Object.assign(opts.state, { open: st.open, seen: st.seen });
  };
  const draw = () => {
    prime();
    const vis = visibleNodes(model, st.open);
    if (!st.tab || !vis.some((v) => v.id === st.tab)) st.tab = vis[0]?.id || null;
    body.innerHTML = treeHtml(model, ctx());
  };
  const itemEl = (id) => body.querySelector(`[role=treeitem][data-id="${CSS.escape(id)}"]`);
  const focusItem = (id) => {
    if (!id) return;
    st.tab = id;
    body.querySelectorAll("[role=treeitem]").forEach((el) => el.setAttribute("tabindex", el.dataset.id === id ? "0" : "-1"));
    itemEl(id)?.focus();
  };
  const toggle = (id, force) => {
    const want = force ?? !st.open.has(id);
    if (want) st.open.add(id);
    else st.open.delete(id);
    draw();
    focusItem(id);
  };

  function showDetail(id) {
    const v = model.byId.get(id);
    if (!v) return;
    current = id;
    dlg.innerHTML = detailHtml(v, model, ctx());
    if (!dlg.open) dlg.showModal();
    dlg.querySelector("[data-close]")?.focus();
  }
  const closeDetail = () => {
    if (dlg.open) dlg.close();
  };
  dlg.addEventListener("close", () => {
    const id = current;
    current = null;
    if (id) focusItem(id);
  });
  dlg.addEventListener("click", (e) => {
    const el = e.target;
    if (el === dlg || el.closest?.("[data-close]")) return closeDetail();
    const go = el.closest?.("[data-goto]");
    if (go) {
      e.preventDefault();
      showDetail(go.dataset.goto);
      return;
    }
    const un = el.closest?.("[data-unlink]");
    if (un) send({ op: "unlink", link_id: un.dataset.unlink });
  });
  dlg.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    const d = new FormData(f);
    const id = current;
    if (f.dataset.form === "move") send({ op: "move", id, parent_id: d.get("parent") === "" ? null : d.get("parent") });
    else if (f.dataset.form === "edit") send({ op: "edit", id, ...(f.elements.text.disabled ? {} : { text: d.get("text") }), owner: d.get("owner") });
    else if (f.dataset.form === "link") send({ op: "link", from: id, to: d.get("to"), type: d.get("type") });
  });

  async function send(payload) {
    const err = dlg.querySelector("[data-err]");
    if (err) err.textContent = "";
    try {
      const out = await opts.act(payload);
      api_set({ tree: out.tree, version: out.version });
      if (current && model.byId.has(current)) showDetail(current);
      else closeDetail();
    } catch (error) {
      const e = dlg.querySelector("[data-err]");
      if (e) e.textContent = error?.message || t.errorGeneric;
    }
  }

  // Keyboard: arrows walk the visible items, Right opens or enters, Left closes or goes to the parent, Home and End, Enter and Space open the detail.
  body.addEventListener("keydown", (e) => {
    const li = e.target.closest?.("[role=treeitem]");
    if (!li || (e.target.closest?.("button") && e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
    const vis = visibleNodes(model, st.open);
    const i = vis.findIndex((v) => v.id === li.dataset.id);
    const v = vis[i];
    if (!v) return;
    let handled = true;
    if (e.key === "ArrowDown") focusItem(vis[Math.min(vis.length - 1, i + 1)].id);
    else if (e.key === "ArrowUp") focusItem(vis[Math.max(0, i - 1)].id);
    else if (e.key === "Home") focusItem(vis[0].id);
    else if (e.key === "End") focusItem(vis[vis.length - 1].id);
    else if (e.key === "ArrowRight") {
      if (v.children.length && !st.open.has(v.id)) toggle(v.id, true);
      else if (v.children.length) focusItem(v.children[0].id);
    } else if (e.key === "ArrowLeft") {
      if (v.children.length && st.open.has(v.id)) toggle(v.id, false);
      else if (v.parent_id && model.byId.has(v.parent_id)) focusItem(v.parent_id);
    } else if (e.key === "Enter" || e.key === " ") showDetail(v.id);
    else handled = false;
    if (handled) e.preventDefault();
  });
  body.addEventListener("click", (e) => {
    const tw = e.target.closest?.("[data-toggle]");
    if (tw) return toggle(tw.dataset.toggle);
    const box = e.target.closest?.(".ct-box");
    const item = box?.parentElement;
    if (item?.dataset.id) {
      focusItem(item.dataset.id);
      showDetail(item.dataset.id);
    }
  });

  function api_set(next) {
    if (next.tree) {
      st.tree = next.tree;
      model = buildTree(st.tree);
    }
    if (next.version !== undefined) st.version = next.version;
    if (next.marks) st.marks = next.marks;
    if (next.focus !== undefined) st.focus = next.focus;
    const had = st.tab;
    draw();
    if (document.activeElement === document.body || body.contains(document.activeElement)) if (had && itemEl(had)) itemEl(had).setAttribute("tabindex", "0");
  }
  draw();

  /** The Add an item form, for the Case page toolbar. Returns the HTML; call wireAdd with the element. */
  return {
    set: api_set,
    openNode: showDetail,
    model: () => model,
    addFormHtml: () => addFormHtml(t, model),
    wireAdd(root) {
      const form = root.querySelector("[data-add-form]");
      if (!form) return;
      const refill = () => {
        form.elements.parent.innerHTML = optionsHtml(parentsForKind(model, form.elements.kind.value), t, model, UNPLACED);
      };
      form.elements.kind.onchange = refill;
      refill();
      form.onsubmit = async (e) => {
        e.preventDefault();
        const err = root.querySelector("[data-add-err]");
        err.textContent = "";
        try {
          const out = await opts.act({ op: "add", kind: form.elements.kind.value, parent_id: form.elements.parent.value === "" ? null : form.elements.parent.value, text: form.elements.text.value });
          api_set({ tree: out.tree, version: out.version });
          form.elements.text.value = "";
          refill();
        } catch (error) {
          err.textContent = error?.message || t.errorGeneric;
        }
      };
    },
  };
}

export function addFormHtml(t, _model) {
  return `<details class="ct-add"><summary class="btn">${esc(t.addItem)}</summary>
    <form data-add-form><label>${esc(t.addWhat)}<input name="text" required maxlength="400" /></label>
    <label><select name="kind" aria-label="${esc(t.addWhat)}">${kindOpts(t).map(([k, w]) => `<option value="${k}">${esc(w)}</option>`).join("")}</select></label>
    <label>${esc(t.addUnder)} <select name="parent"></select></label><button class="btn-p" type="submit">${esc(t.add)}</button></form><p class="error" role="alert" data-add-err></p></details>`;
}

/**
 * Wires every [data-rerun] button under `root` (the More menu item and the buttons on meeting rows). A click starts the re-run,
 * polls the job, and says what changed in plain words. `api` is the page's fetch helper. `note` is an element for the message.
 */
export function wireRerun(root, { ws, id, api, note, error, onDone }) {
  const t = treeWords();
  const noteEl = () => (typeof note === "function" ? note() : note);
  const errEl = () => (typeof error === "function" ? error() : error);
  root.querySelectorAll("[data-rerun]").forEach((btn) => {
    btn.onclick = async () => {
      if (errEl()) errEl().textContent = "";
      const buttons = root.querySelectorAll("[data-rerun]");
      buttons.forEach((b) => (b.disabled = true));
      const began = Date.now();
      const busy = () => noteEl() && (noteEl().textContent = `${t.rerunBusy} ${Math.round((Date.now() - began) / 1000)} s`);
      busy();
      try {
        const body = btn.dataset.board ? { board_id: btn.dataset.board } : {};
        const { job } = await api(`/api/deal-cases/${ws}/${id}/rerun-ingestion`, { method: "POST", body });
        for (;;) {
          await new Promise((r) => setTimeout(r, 1500));
          const { job: j } = await api(`/api/case-jobs/${job.id}`);
          if (j.status === "error") throw new Error(j.error || t.errorGeneric);
          if (j.status === "done") {
            // The page redraws from the new version, then says in one line what the run did. The redraw would wipe the line, so it is set after.
            await onDone?.(j.result);
            if (noteEl()) noteEl().textContent = rerunText(t, j.result);
            buttons.forEach((b) => (b.disabled = false));
            return;
          }
          busy();
        }
      } catch (e) {
        if (noteEl()) noteEl().textContent = "";
        if (errEl()) errEl().textContent = /already being/i.test(e.message || "") ? t.rerunAlready : e.message || t.errorGeneric;
        buttons.forEach((b) => (b.disabled = false));
      }
    };
  });
}
