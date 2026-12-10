// The board app (index.html): the meetings list and the board, which is the read-only record of one meeting (transcript, notes, share links,
// CRM send). The sign-in, account and admin screens are in app-account.js and the CRM dialogs in app-crm.js. Seller-facing only.
import { STR, openPrepDialog, injectStyles } from "/prep.js";
import { setNavUser } from "/nav.js";
import { filterRows, rowHtml as boardRowHtml, WS_NAME } from "/boards-list.js";
import { displayLang, isRtl } from "/i18n.js";
import { app, state, esc, api, clock, ago, boot, setBoot, navBar, footer, langLabel, langOptions } from "/app-core.js";
import { renderAuth, renderRequest, renderRequestSignIn, renderConsent, renderAccount, renderAdmin } from "/app-account.js";
import { bindCrmBoard, bindCrmModal, crmHeader, crmOn, loadCrm, openCrmModal, renderCrmModal } from "/app-crm.js";

async function bootApp() {
  const me = await api("/api/auth/me");
  state.me = me.user;
  state.pending = me.pending_count || 0;
  state.adapters = me.adapters || state.adapters;
  setNavUser(state.me, state.pending);
  if (!state.me) return location.pathname === "/request" ? renderRequestSignIn() : renderAuth();
  if (state.me.status !== "active") return renderRequest();
  if (state.me.consent_required) return renderConsent();
  if (location.pathname === "/request") history.replaceState(null, "", "/");
  if (location.hash === "#/admin" && state.me.owner) return renderAdmin();
  if (location.hash === "#/account") return renderAccount();
  const id = location.hash.startsWith("#/b/") ? location.hash.slice(4).split("?")[0] : "";
  if (id) return openBoard(id);
  return renderList();
}
setBoot(bootApp);

async function renderList() {
  state.source?.close();
  const summary = await api("/api/boards/summary");
  state.boards = summary.boards;
  const crm = summary.crm;
  const filters = state.boardFilters || (state.boardFilters = { ws: "", q: "", notSent: false, gaps: false });
  const rowsHtml = () => {
    const shown = filterRows(summary.boards, filters);
    window.kritt?.setContext({ page: "boards", workspace: filters.ws || undefined, board_ids: shown.map((b) => b.id), filters: [filters.q && `search "${filters.q}"`, filters.notSent && "not sent to CRM", filters.gaps && "has gaps"].filter(Boolean).join(", ") });
    const count = app.querySelector("#bcount");
    if (count) count.textContent = `${shown.length} of ${summary.boards.length} meetings`;
    return shown.map((b) => boardRowHtml(b, { crm, lang: langLabel(b) })).join("") || `${summary.boards.length ? '<p class="hint">No meetings match these filters.</p>' : `<div class="empty-state"><h3>No meetings yet</h3><p>${crmOn() ? "Paste a transcript, upload a file or start a live meeting. Each one belongs to a deal." : "Kritt needs a CRM workspace to add meetings. Ask the owner to switch one on."}</p>${crmOn() ? '<p class="actions"><button type="button" class="btn-p" data-add-meeting>Add a meeting</button></p>' : ""}</div>`}`;
  };
  app.innerHTML = `
    ${navBar("boards")}
    <div class="list">
      ${state.me.owner && state.pending ? `<div class="banner">${state.pending} access request${state.pending === 1 ? "" : "s"} waiting. <a href="#/admin">Review</a></div>` : ""}
      <header class="ph"><div class="ph-row"><h1>Meetings</h1><div class="ph-actions">${crmOn() ? '<button type="button" class="btn-p" data-add-meeting>Add a meeting</button>' : ""}</div></div>
        <p class="ph-sub hint">Every meeting is a record: transcript, notes, share links and the CRM note. Start and prepare meetings from a deal.</p></header>
            ${state.boards.length ? `<div class="bfilters">
        <label class="grow"><span class="sr">Search alias, company or deal</span><input id="bq" type="search" placeholder="Search alias, company or deal" value="${esc(filters.q)}" /></label>
        ${summary.workspaces.length > 1 ? `<label><span class="sr">Workspace</span><select id="bws"><option value="">All workspaces</option>${summary.workspaces.map((w) => `<option value="${esc(w)}" ${filters.ws === w ? "selected" : ""}>${esc(WS_NAME[w] || w)}</option>`).join("")}</select></label>` : ""}
        ${crm ? `<label class="check"><input type="checkbox" id="bsent" ${filters.notSent ? "checked" : ""} /> Not sent to CRM</label>` : ""}
        <label class="check"><input type="checkbox" id="bgaps" ${filters.gaps ? "checked" : ""} /> Has gaps</label>
        <span class="hint num" id="bcount" aria-live="polite"></span>
      </div>` : ""}
      <div class="board-list" id="blist" role="list"></div>
      ${footer()}
    </div>`;
  const paintRows = () => { app.querySelector("#blist").innerHTML = rowsHtml(); };
  paintRows();
  const on = (sel, ev, fn) => { const el = app.querySelector(sel); if (el) el[ev] = fn; };
  on("#bq", "oninput", (e) => { filters.q = e.target.value; paintRows(); });
  on("#bws", "onchange", (e) => { filters.ws = e.target.value; paintRows(); });
  on("#bsent", "onchange", (e) => { filters.notSent = e.target.checked; paintRows(); });
  on("#bgaps", "onchange", (e) => { filters.gaps = e.target.checked; paintRows(); });
}


async function openBoard(id) {
  state.board = await api(`/api/boards/${id}`);
  state.adapters = state.board.adapters || state.adapters;
  state.station = null;
  await loadCrm(id);
  listen(id);
  renderBoard();
  loadStation(id);
  offerSend(id);
}

/** After transcript intake the hash ends in ?send=1: open the Send to CRM dialog once, with the people already filled in. */
async function offerSend(id) {
  if (!location.hash.includes("?send=1")) return;
  history.replaceState(null, "", `#/b/${id}`);
  if (!state.crm?.company || !(state.board.sessions || []).length) return;
  try {
    openCrmModal({ type: "crmsend", draft: await api(`/api/boards/${id}/crm/draft`) });
  } catch {
    /* the Send to CRM button is still in the header */
  }
}

async function loadStation(id) {
  try {
    const view = await api(`/api/boards/${id}/station`);
    if (state.board?.board.id !== id) return;
    state.station = view;
  } catch {}
}

function listen(id) {
  state.source?.close();
  state.source = new EventSource(`/api/boards/${id}/events`);
  state.source.addEventListener("transcription", (event) => {
    let data = {};
    try {
      data = JSON.parse(event.data || "{}");
    } catch {}
    if (data.status === "processing") {
      state.transcribing = true;
      state.banner = "Transcribing…";
      renderBoard();
    } else if (data.status === "done") {
      state.transcribing = false;
      state.banner = data.extract_error || "Transcribed.";
      refresh();
    } else if (data.status === "error") {
      state.transcribing = false;
      state.banner = data.error || "Transcription failed. Try the upload again.";
      refresh();
    }
  });
  state.source.addEventListener("board", (event) => {
    const data = JSON.parse(event.data || "{}");
    if (data.phase === "error" && data.detail) state.banner = data.detail;
    else if (data.phase === "extracting") state.banner = state.transcribing ? "Transcribing…" : "Updating the board…";
    else if (data.phase === "idle" && state.banner === "Updating the board…") state.banner = "";
    if (!state.editing) refresh();
  });
  state.source.addEventListener("station", (event) => {
    try {
      const view = JSON.parse(event.data || "{}");
      if (view?.topics) state.station = view;
    } catch {}
  });
}

async function refresh() {
  if (!state.board || state.editing) return;
  const id = state.board.board.id;
  const historical = state.board.historical ? state.board.at_seq : null;
  state.board = historical != null ? await api(`/api/boards/${id}/at/${historical}`) : await api(`/api/boards/${id}`);
  // A page opened mid-upload still shows the state: the session carries it.
  const running = latestSession();
  if (running?.transcribe_status === "processing") {
    state.transcribing = true;
    state.banner = "Transcribing…";
  } else if (state.transcribing) {
    state.transcribing = false;
    if (running?.transcribe_status === "error") state.banner = running.transcribe_error || "Transcription failed. Try the upload again.";
  }
  renderBoard();
}

function latestSession() {
  const sessions = state.board?.sessions || [];
  return sessions[sessions.length - 1] || null;
}

function renderBoard() {
  const board = state.board;
  const b = board.board;
  const session = latestSession();
  const shared = board.items.filter((item) => item.shared && item.status === "active").length;
  const quoteIds = new Set(board.items.flatMap((item) => item.quote_ids || []));
  const content = displayLang(b);
  // The page chrome (card titles, empty states, headings, labels) is English and stays left to right. Only text in the
  // board's language (item text, check lines, questions) gets the board language's direction.
  window.kritt?.setContext({ page: "board", board_id: b.id, workspace: state.crm?.workspace || undefined });
  const cdir = `dir="ltr"`;
  const cont = `lang="${esc(content)}" dir="${isRtl(content) ? "rtl" : "ltr"}"`;
  const consent = !session
    ? "No session"
    : session.consent_declined
      ? "Typing only"
      : session.consent_segment_id
        ? "Consent logged"
        : session.consent_checkbox
          ? "Checkbox on, waiting for the spoken yes"
          : "Consent needed";
  const crmBits = crmHeader();
  const deal = state.deal?.linked && state.deal.deal ? state.deal.deal : null;
  const crumb = deal ? `<a href="/deals?ws=${esc(state.crm?.workspace || "")}">Deals</a> &rsaquo; <a href="${esc(deal.page)}#meetings">${esc(deal.name || state.crm?.opportunity?.name || "Deal")}</a> &rsaquo; <span>Meeting</span>` : `<a href="/#/">Meetings</a> &rsaquo; <span>${esc(b.opportunity_name)}</span>`;
  const langs = `<div class="menulangs"><label>Board language <select id="blang" title="Notes, questions and labels are written in it"><option value="auto" ${b.language === "auto" ? "selected" : ""}>${esc(b.language === "auto" ? langLabel(b) : "Auto (detect)")}</option>${langOptions(b.language)}</select></label>
      ${b.language === "auto" ? `<label>Detected <select id="bdetected" aria-label="Change detected language"><option value="" ${b.detected_language ? "" : "selected"}>Change…</option>${langOptions(b.detected_language || "")}</select></label>` : ""}
      <label>Second language <select id="blang2" ${b.language === "auto" ? "disabled" : ""}><option value="">None</option>${langOptions(b.language2 || "")}</select></label></div>`;
  app.innerHTML = `
    ${navBar("boards")}
    <header class="ph"><p class="crumb">${crumb}</p>
      <div class="ph-row"><h1>${esc(b.opportunity_name)}</h1>
        <div class="chips"><span class="chip ${session?.consent_segment_id ? "ok" : ""}">${esc(consent)}</span>
          <span class="chip ${shared && !b.sharing_paused ? "ok" : ""}">${b.sharing_paused ? "Sharing paused" : shared ? `Client sees ${shared}` : "Not shared"}</span>${crmBits.chips}</div>
        <div class="ph-actions">${crmBits.send}<button class="btn" id="share">Share</button>
          <details data-menu class="more"><summary class="btn-q">More</summary><div class="menu" role="menu">
            <button type="button" role="menuitem" id="prep">${esc(STR.en.prep)}</button><button type="button" role="menuitem" id="preview">Preview as client</button>
            ${crmBits.menu}${session && session.status !== "ended" ? '<button type="button" role="menuitem" id="end">End the session</button>' : ""}<hr />${langs}<hr />
            <button type="button" role="menuitem" id="delboard" title="Delete this meeting and its transcripts and audio">Delete…</button></div></details></div></div></header>
    <div class="shell">
      ${state.banner ? `<div class="banner ${state.banner.includes("Mock") || state.banner.includes("error") || state.banner.includes("Claude") ? "warn" : ""}">${esc(state.banner)}</div>` : ""}
      ${board.historical ? `<div class="banner">Showing the board as it was at this mark. <button class="btn tiny" id="now">Back to now</button></div>` : ""}
    <div class="panes">
        <aside class="transcript" ${cdir}>
          <div class="col-title">Transcript</div>
          ${board.segments.map((segment) => `
            <div class="line ${segment.speaker === "seller" ? "seller" : ""} ${segment.stt_confidence < 0.75 ? "dim" : ""} ${quoteIds.has(segment.id) ? "used" : ""}" lang="${esc(segment.lang || content)}" dir="auto">
              <div class="who" dir="ltr">${segment.channel === "typed" ? `Note · ${esc(segment.typist || "")}` : esc(segment.speaker)} · <bdi class="ltr">${clock(segment.start_ms)}</bdi></div>
              ${segment.channel === "typed" ? `<p class="note-line" lang="${esc(segment.lang || content)}" dir="auto">${esc(segment.text)}</p>` : `<button class="linkish" data-jump="${esc(segment.id)}" lang="${esc(segment.lang || content)}" dir="auto">${esc(segment.text)}</button>`}
            </div>`).join("") || `<p class="hint">Nothing heard yet.</p>`}
        </aside>
        <main class="board" ${cdir}>
          <div class="grid">
            ${board.field_meta.map((meta) => renderField(meta, board)).join("")}
          </div>
          <form id="type" class="actions">
            <select name="field">${board.field_meta.map((meta) => `<option value="${esc(meta.field)}">${esc(meta.title)}</option>`).join("")}</select>
            <input name="text" placeholder="Type a line yourself. It is locked from the model." required />
            <button class="btn" type="submit">Add</button>
          </form>
        </main>
      </div>
      <footer class="timeline">
        ${board.events.slice(-40).map((event) => `<button class="tick ${esc(event.actor)}" data-seq="${event.seq}" title="${esc(event.reason || event.op)}">${clock(event.session_time_ms)} ${esc(event.op)}</button>`).join("")}
      </footer>
    </div>
    ${state.modal ? renderModal() : ""}`;
  bindBoard();
}

/** lang and dir for text written in the board's language. "auto" is for text that may be in any language (typed items, quotes). */
function contAttr(auto) {
  const code = displayLang(state.board.board);
  return `lang="${esc(code)}" dir="${auto ? "auto" : isRtl(code) ? "rtl" : "ltr"}"`;
}

function renderField(meta, board) {
  const items = board.items.filter((item) => item.field === meta.field && item.status !== "retracted");
  return `<section class="field" id="f-${esc(meta.field)}">
    <header><h3>${esc(meta.title)}</h3>
      ${items.length ? `<button class="btn tiny" data-share-field="${esc(meta.field)}">Share field</button>` : ""}
    </header>
    ${items.length ? "" : `<p class="empty">${esc(meta.empty)}</p>`}
    ${items.map((item) => renderItem(item, board)).join("")}
  </section>`;
}

function renderItem(item, board) {
  const fresh = Date.now() - new Date(item.updated_at).getTime() < 8000;
  const proposals = (board.proposals || []).filter((proposal) => proposal.item_id === item.id);
  const quote = (item.quotes || [])[0];
  return `<article class="item ${fresh ? "fresh" : ""}" id="item-${esc(item.id)}">
    ${item.previous_text ? `<p ${contAttr(true)}><s>${esc(item.previous_text)}</s></p>` : ""}
    <p ${contAttr(true)}>${esc(item.text)}</p>
    ${quote ? `<blockquote dir="ltr"><b>${esc(quote.speaker)}</b> · ${clock(quote.start_ms)} — <q dir="auto" lang="${esc(quote.lang || displayLang(state.board.board))}">${esc(quote.text)}</q></blockquote>` : `<p class="hint">Typed by you. No transcript quote.</p>`}
    <div class="meta">
      <span class="chip ${esc(item.label)}">${esc(item.label)}</span>
      <span class="conf" title="Model confidence ${Math.round(item.confidence * 100)}%"><span style="width:${Math.round(item.confidence * 100)}%"></span></span>
      <button class="btn tiny ${item.shared ? "on" : ""}" data-share="${esc(item.id)}" data-on="${item.shared ? "1" : "0"}">${item.shared ? "Shared" : "Share"}</button>
      <button class="btn tiny" data-quotes="${esc(item.id)}" data-on="${item.share_quotes ? "1" : "0"}">${item.share_quotes ? "Quotes on" : "Quotes off"}</button>
      ${item.locked_by_owner ? `<button class="btn tiny" data-unlock="${esc(item.id)}">Locked</button>` : ""}
      <button class="btn tiny" data-edit="${esc(item.id)}">Edit</button>
    </div>
    ${(item.history || []).slice(-1).map((event) => `<div class="history-note">${esc(ago(event.at))} · ${esc(event.reason || event.op)}</div>`).join("")}
    ${proposals.map((proposal) => `<div class="proposal">Suggested change is waiting. <button class="btn tiny" data-accept="${esc(proposal.id)}">Accept</button> <button class="btn tiny" data-reject="${esc(proposal.id)}">Reject</button></div>`).join("")}
  </article>`;
}

function renderModal() {
  const modal = state.modal;
  if (String(modal.type).startsWith("crm")) return renderCrmModal(modal);
  if (modal.type === "share") {
    const links = state.board.shares || [];
    return `<div class="modal-back"><div class="card modal">
      <h2>Client link</h2>
      <p class="lede">Nothing is shared until you turn a line on. The client page is built on the server from those lines only.</p>
      <div class="actions">
        <button class="btn primary" id="case">Share the case</button>
        <button class="btn" id="live-link">Live link</button>
        <button class="btn" id="snap">Snapshot</button>
        <button class="btn" id="pause">${state.board.board.sharing_paused ? "Resume" : "Pause sharing"}</button>
        <button class="btn quiet" id="close">Close</button>
      </div>
      ${links.map((link) => `<p>${esc(link.mode)} ${link.revoked ? "(revoked)" : ""} <a href="${esc(link.path)}" target="_blank">${esc(location.origin + link.path)}</a> <button class="btn tiny" data-revoke="${esc(link.id)}">Revoke</button></p>`).join("")}
    </div></div>`;
  }
  if (modal.type === "preview") {
    const view = modal.view;
    return `<div class="modal-back"><div class="card modal">
      <h2>Preview as client</h2>
      ${(view.sections || []).map((section) => `<h3>${esc(section.heading)}</h3>${section.items.map((item) => `<p>${esc(item.text)}</p>`).join("")}`).join("") || `<p class="hint">Nothing shared yet.</p>`}
      ${(modal.blocked || []).length ? `<p class="hint">${modal.blocked.length} line(s) withheld by the filter.</p>` : ""}
      <button class="btn" id="close">Close</button>
    </div></div>`;
  }
  if (modal.type === "edit") {
    return `<div class="modal-back"><form class="card modal" id="edit">
      <h2>Edit line</h2>
      <p class="hint">Saving locks it. The model can suggest a change, and you accept it.</p>
      <textarea name="text">${esc(modal.text)}</textarea>
      <div class="actions"><button class="btn primary" type="submit">Save and lock</button><button class="btn quiet" type="button" id="close">Cancel</button></div>
    </form></div>`;
  }
  return "";
}

function bindBoard() {
  const id = state.board.board.id;
  const on = (selector, fn) => {
    const node = app.querySelector(selector);
    if (node) node.onclick = fn;
  };
  const changeLang = async (body) => {
    try {
      state.board = await api(`/api/boards/${id}`, { method: "PATCH", body });
      renderBoard();
    } catch (error) {
      state.banner = error.message;
      renderBoard();
    }
  };
  const blang = app.querySelector("#blang");
  if (blang) blang.onchange = () => changeLang({ language: blang.value, language2: blang.value === "auto" ? null : app.querySelector("#blang2").value || null });
  const bdetected = app.querySelector("#bdetected");
  if (bdetected) bdetected.onchange = () => bdetected.value && changeLang({ detected_language: bdetected.value });
  const blang2 = app.querySelector("#blang2");
  if (blang2) blang2.onchange = () => changeLang({ language2: blang2.value || null });
  injectStyles();
  on("#prep", () => openPrepDialog({ board: id, lang: "en", view: state.station, onView: (view) => { if (view?.topics) state.station = view; } }));
  on("#share", () => {
    state.modal = { type: "share" };
    renderBoard();
  });
  on("#preview", async () => {
    const preview = await api(`/api/boards/${id}/preview`);
    state.modal = { type: "preview", view: preview.view, blocked: preview.blocked };
    renderBoard();
  });
  on("#end", async () => {
    const session = latestSession();
    if (!session) return;
    state.board = await api(`/api/sessions/${session.id}/end`, { method: "POST", body: {} });
    state.banner = "Session ended. The board was reconciled.";
    renderBoard();
  });
  on("#now", async () => {
    state.board = await api(`/api/boards/${id}`);
    renderBoard();
  });
  const form = app.querySelector("#type");
  if (form) {
    form.onsubmit = async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      state.board = await api("/api/items", { method: "POST", body: { board_id: id, field: data.get("field"), text: data.get("text"), label: "GUESS" } });
      renderBoard();
    };
  }
  app.querySelectorAll("[data-jump]").forEach((button) => {
    button.onclick = () => {
      const item = state.board.items.find((candidate) => (candidate.quote_ids || []).includes(button.dataset.jump));
      if (item) document.getElementById(`item-${item.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    };
  });
  app.querySelectorAll("[data-share]").forEach((button) => {
    button.onclick = () => patchItem(button.dataset.share, { shared: button.dataset.on !== "1" });
  });
  app.querySelectorAll("[data-quotes]").forEach((button) => {
    button.onclick = () => patchItem(button.dataset.quotes, { share_quotes: button.dataset.on !== "1", shared: true });
  });
  app.querySelectorAll("[data-unlock]").forEach((button) => {
    button.onclick = () => patchItem(button.dataset.unlock, { locked: false });
  });
  app.querySelectorAll("[data-edit]").forEach((button) => {
    button.onclick = () => {
      const item = state.board.items.find((candidate) => candidate.id === button.dataset.edit);
      state.modal = { type: "edit", id: item.id, text: item.text };
      state.editing = true;
      renderBoard();
    };
  });
  app.querySelectorAll("[data-share-field]").forEach((button) => {
    button.onclick = async () => {
      state.board = await api(`/api/boards/${id}/share-field`, { method: "POST", body: { field: button.dataset.shareField, shared: true } });
      renderBoard();
    };
  });
  app.querySelectorAll("[data-accept]").forEach((button) => {
    button.onclick = async () => {
      await api(`/api/proposals/${button.dataset.accept}/accept`, { method: "POST", body: {} });
      refresh();
    };
  });
  app.querySelectorAll("[data-reject]").forEach((button) => {
    button.onclick = async () => {
      await api(`/api/proposals/${button.dataset.reject}/reject`, { method: "POST", body: {} });
      refresh();
    };
  });
  app.querySelectorAll("[data-seq]").forEach((button) => {
    button.onclick = async () => {
      state.board = await api(`/api/boards/${id}/at/${button.dataset.seq}`);
      renderBoard();
    };
  });
  bindModal(id);
  bindCrmBoard(id);
  bindCrmModal(id);
}

async function patchItem(itemId, body) {
  state.board = await api(`/api/items/${itemId}`, { method: "PATCH", body: { board_id: state.board.board.id, ...body } });
  renderBoard();
}

function bindModal(boardId) {
  const delBoard = app.querySelector("#delboard");
  if (delBoard) {
    delBoard.onclick = async () => {
      if (!window.confirm("Delete this board, its notes, transcripts and any kept audio? This cannot be undone.")) return;
      state.source?.close();
      await api(`/api/boards/${boardId}`, { method: "DELETE" });
      state.board = null;
      location.hash = "#/";
    };
  }
  const close = app.querySelector("#close");
  if (close) {
    close.onclick = () => {
      state.modal = null;
      state.editing = false;
      renderBoard();
    };
  }
  const shareCase = app.querySelector("#case");
  if (shareCase) {
    shareCase.onclick = async () => {
      for (const field of ["objective", "business_issue", "problems", "fix_view", "visionmatch", "business_value", "plan", "objections", "next_advance"]) {
        await api(`/api/boards/${boardId}/share-field`, { method: "POST", body: { field, shared: true } });
      }
      state.board = await api(`/api/boards/${boardId}`);
      state.modal = { type: "share" };
      renderBoard();
    };
  }
  const liveLink = app.querySelector("#live-link");
  if (liveLink) liveLink.onclick = () => makeShare("live");
  const snap = app.querySelector("#snap");
  if (snap) snap.onclick = () => makeShare("snapshot");
  const pause = app.querySelector("#pause");
  if (pause) {
    pause.onclick = async () => {
      state.board = await api(`/api/boards/${boardId}/sharing`, { method: "POST", body: { paused: !state.board.board.sharing_paused } });
      state.modal = { type: "share" };
      renderBoard();
    };
  }
  app.querySelectorAll("[data-revoke]").forEach((button) => {
    button.onclick = async () => {
      await api(`/api/shares/${button.dataset.revoke}/revoke`, { method: "POST", body: {} });
      state.board = await api(`/api/boards/${boardId}`);
      state.modal = { type: "share" };
      renderBoard();
    };
  });
  const edit = app.querySelector("#edit");
  if (edit) {
    edit.onsubmit = async (event) => {
      event.preventDefault();
      const itemId = state.modal.id;
      const text = new FormData(edit).get("text");
      state.editing = false;
      state.modal = null;
      await patchItem(itemId, { text });
    };
  }
}

async function makeShare(mode) {
  const share = await api(`/api/boards/${state.board.board.id}/shares`, { method: "POST", body: { mode } });
  state.board = await api(`/api/boards/${state.board.board.id}`);
  state.banner = `Link ready: ${location.origin}${share.path}`;
  state.modal = { type: "share" };
  try { await navigator.clipboard.writeText(`${location.origin}${share.path}`); } catch { /* clipboard may be blocked */ }
  renderBoard();
}

window.addEventListener("hashchange", bootApp);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.modal) {
    state.modal = null;
    state.editing = false;
    renderBoard();
  }
});
state.rerender = () => renderBoard();
bootApp();
