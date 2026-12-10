// The Ask Kritt panel. Loaded on first use by /nav.js, so it exists only on pages that render the signed-in top bar.
// It sends what the page registered (window.kritt.context) with each question. The model's changes arrive as cards; nothing is written until Apply.
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/** Bold and line breaks only; everything else stays plain text. */
const fmt = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\n/g, "<br>");
const usd = (n) => `$${Number(n).toFixed(Number(n) < 0.1 ? 3 : 2)}`;
const PAGE = { deal: "this deal", deals: "the deal board", triage: "deal triage", board: "this board", boards: "the boards list", prep: "meeting prep", station: "the live station", intake: "meeting intake", account: "your account", admin: "admin" };

let panel;
let dirty = false;
const chat = { history: [], busy: false, proposals: new Map() };

async function api(path, body) {
  const res = await fetch(path, { method: body ? "POST" : "GET", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
  return data;
}

function ensureStyles() {
  if (document.querySelector("link[data-ask-css]")) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "/ask.css";
  link.dataset.askCss = "1";
  document.head.append(link);
}

function build() {
  ensureStyles();
  panel = document.createElement("aside");
  panel.id = "askpanel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Ask Kritt");
  panel.setAttribute("aria-modal", "false");
  panel.hidden = true;
  panel.innerHTML = `
    <header class="ask-h">
      <div class="ask-t"><span class="ask-name">Ask Kritt</span><span class="ask-where" id="askwhere"></span></div>
      <button type="button" class="ask-x" id="askclose" aria-label="Close Ask Kritt">&times;</button>
    </header>
    <div class="ask-meter" id="askmeter" hidden></div>
    <div class="ask-notice" id="asknotice" role="status" hidden></div>
    <div class="ask-list" id="asklist" aria-live="polite">
      <p class="ask-empty">Ask about what is on this page, or tell me what to change. I show every change as a card first. Nothing is written until you press Apply.</p>
    </div>
    <form class="ask-f" id="askform">
      <label class="sr" for="askin">Your question or request</label>
      <textarea id="askin" rows="2" maxlength="2000" placeholder="What is missing on this deal?"></textarea>
      <div class="ask-row">
        <label class="ask-deep"><input type="checkbox" id="askdeep" /> Deeper</label>
        <button type="submit" class="ask-send" id="asksend">Send</button>
      </div>
    </form>`;
  document.body.append(panel);
  panel.querySelector("#askclose").onclick = close;
  panel.querySelector("#askform").onsubmit = (e) => { e.preventDefault(); send(); };
  panel.querySelector("#askin").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } };
  panel.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  panel.querySelector("#asklist").addEventListener("click", onListClick);
  window.addEventListener("kritt:context", where);
  where();
}

function where() {
  const el = panel?.querySelector("#askwhere");
  if (!el) return;
  const c = window.kritt?.context || {};
  el.textContent = `Looking at ${PAGE[c.page] || "this page"}${c.workspace ? ` · ${c.workspace}` : ""}`;
}

function meter(s) {
  const el = panel.querySelector("#askmeter");
  const note = panel.querySelector("#asknotice");
  if (!s) return;
  if (s.monthly_cap_usd === undefined) {
    el.hidden = true;
    note.hidden = !s.message;
    note.textContent = s.message || "";
    note.className = `ask-notice ${s.mode}`;
    panel.querySelector("#asksend").disabled = chat.busy || s.mode === "refused";
    return;
  }
  const pct = Math.min(100, s.percent || 0);
  el.hidden = false;
  el.innerHTML = `<div class="ask-bar" role="img" aria-label="${pct}% of the budget used"><i style="width:${pct}%" class="${s.mode}"></i></div><span class="num">${usd(s.month_usd)} of $${Number(s.monthly_cap_usd).toFixed(0)} this month · ${usd(s.day_usd)} of $${Number(s.daily_cap_usd).toFixed(0)} today</span>`;
  note.hidden = !s.message;
  note.textContent = s.message || "";
  note.className = `ask-notice ${s.mode}`;
  panel.querySelector("#asksend").disabled = chat.busy || s.mode === "refused";
}

async function refreshSpend() {
  try { meter(await api("/api/ask/usage")); } catch { /* the panel still works without the meter */ }
}

export function open() {
  if (!panel) build();
  panel.hidden = false;
  requestAnimationFrame(() => panel.classList.add("open"));
  where();
  refreshSpend();
  panel.querySelector("#askin").focus();
}

export function close() {
  if (!panel) return;
  panel.classList.remove("open");
  panel.hidden = true;
  if (dirty) location.reload();
}

export function toggleAsk() {
  if (!panel || panel.hidden) open();
  else close();
}

function addMessage(role, html) {
  const list = panel.querySelector("#asklist");
  list.querySelector(".ask-empty")?.remove();
  const el = document.createElement("div");
  el.className = `ask-msg ${role}`;
  el.innerHTML = html;
  list.append(el);
  list.scrollTop = list.scrollHeight;
  return el;
}

function cardHtml(c, proposalId, applied) {
  return `<div class="ask-card${applied ? " done" : ""}" data-p="${esc(proposalId)}" data-i="${c.i}" data-editable="${c.editable ? 1 : 0}" data-op="${esc(c.op)}">
    <div class="ac-h"><b>${esc(c.record)}</b><span class="ac-f">${esc(c.field)}</span></div>
    <div class="ac-d"><span class="ac-b">${esc(c.before)}</span><span class="ac-arrow" aria-hidden="true">&rarr;</span><span class="ac-a">${esc(c.after)}</span></div>
    <div class="ac-x">${applied
      ? `<span class="ac-ok">Applied</span><button type="button" class="ghost" data-act="undo" data-change="${esc(applied)}">Undo</button>`
      : `<button type="button" class="ask-apply" data-act="apply">Apply</button>${c.editable ? '<button type="button" class="ghost" data-act="edit">Edit</button>' : ""}<button type="button" class="ghost" data-act="dismiss">Dismiss</button>`}</div>
    <p class="ac-e error" role="alert" hidden></p>
  </div>`;
}

function renderProposal(p) {
  chat.proposals.set(p.id, { bulk: p.needs_bulk_confirm, confirmed: false });
  const many = p.cards.length > 1;
  return `<div class="ask-cards" data-proposal="${esc(p.id)}">${p.cards.map((c) => cardHtml(c, p.id, null)).join("")}${many ? `<div class="ac-all"><button type="button" class="ask-apply" data-act="applyall" data-p="${esc(p.id)}">Apply all ${p.cards.length}</button></div>` : ""}${p.needs_bulk_confirm ? `<p class="hint">This touches more than 10 records. You will be asked to confirm once more.</p>` : ""}</div>`;
}

async function send() {
  const input = panel.querySelector("#askin");
  const message = input.value.trim();
  if (!message || chat.busy) return;
  const deeper = panel.querySelector("#askdeep").checked;
  input.value = "";
  chat.busy = true;
  panel.querySelector("#asksend").disabled = true;
  addMessage("me", `<p>${esc(message)}</p>`);
  const wait = addMessage("bot", `<p class="hint">Thinking…</p>`);
  try {
    const out = await api("/api/ask", { message, context: window.kritt?.context || { page: "unknown" }, history: chat.history, deeper });
    chat.history.push({ role: "user", text: message }, { role: "assistant", text: out.answer });
    chat.history = chat.history.slice(-8);
    wait.innerHTML = `<p>${fmt(out.answer)}</p>${out.note ? `<p class="hint">${esc(out.note)}</p>` : ""}${out.proposal ? renderProposal(out.proposal) : ""}<p class="ask-meta num">${esc(out.escalated ? "Deeper model" : "Quick model")} · ${usd(out.usage.cost_usd)}</p>`;
    meter(out.spend);
  } catch (error) {
    wait.innerHTML = `<p class="error">${esc(error.message)}</p>`;
    refreshSpend();
  } finally {
    chat.busy = false;
    panel.querySelector("#asksend").disabled = false;
    panel.querySelector("#asklist").scrollTop = 1e9;
    input.focus();
  }
}

function mark(card, changeId) {
  const parts = card.querySelector(".ac-x");
  card.classList.add("done");
  parts.innerHTML = `<span class="ac-ok">Applied</span><button type="button" class="ghost" data-act="undo" data-change="${esc(changeId)}">Undo</button>`;
  dirty = true;
}
const fail = (card, text) => { const e = card.querySelector(".ac-e"); e.textContent = text; e.hidden = !text; };

async function applyCards(proposalId, cards, edits, confirmBulk) {
  const out = await api("/api/ask/apply", { proposal_id: proposalId, indexes: cards.map((c) => Number(c.dataset.i)), edits, confirm_bulk: confirmBulk || undefined });
  for (const r of out.results) {
    const card = cards.find((c) => Number(c.dataset.i) === r.i);
    if (!card) continue;
    if (r.ok) mark(card, r.change_id);
    else fail(card, r.error || "Not applied.");
  }
}

async function onListClick(e) {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const act = btn.dataset.act;
  const card = btn.closest(".ask-card");
  try {
    if (act === "dismiss") { card.remove(); return; }
    if (act === "edit") {
      const after = card.querySelector(".ac-a");
      const field = document.createElement("input");
      field.className = "ac-edit";
      field.value = after.textContent;
      field.setAttribute("aria-label", "New value");
      after.replaceWith(field);
      btn.remove();
      field.focus();
      return;
    }
    if (act === "apply" || act === "applyall") {
      const pid = card ? card.dataset.p : btn.dataset.p;
      const cards = act === "applyall" ? [...btn.closest(".ask-cards").querySelectorAll(".ask-card:not(.done)")] : [card];
      const edits = {};
      for (const c of cards) { const f = c.querySelector(".ac-edit"); if (f) edits[c.dataset.i] = f.value; }
      const meta = chat.proposals.get(pid);
      btn.disabled = true;
      try {
        await applyCards(pid, cards, edits, meta?.confirmed);
      } catch (error) {
        if (error.status === 409 && error.data?.needs_confirm) {
          meta.confirmed = true;
          btn.disabled = false;
          btn.textContent = `Confirm: change ${error.data.records} records`;
          return;
        }
        throw error;
      }
      btn.disabled = false;
      return;
    }
    if (act === "undo") {
      const force = btn.dataset.force === "1";
      try {
        await api(`/api/changes/${btn.dataset.change}/undo`, force ? { force: true } : {});
        card.classList.remove("done");
        card.querySelector(".ac-x").innerHTML = `<span class="ac-ok">Undone</span>`;
        dirty = true;
      } catch (error) {
        if (error.status === 409 && !force && !/already undone/i.test(error.message)) {
          btn.dataset.force = "1";
          btn.textContent = "Undo anyway";
          fail(card, error.message);
          return;
        }
        throw error;
      }
    }
  } catch (error) {
    if (card) fail(card, error.message);
    btn.disabled = false;
  }
}
