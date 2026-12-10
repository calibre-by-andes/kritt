// /deals/triage: mark every open deal Live, Won, Lost or Skip in one sitting. Decisions collect in this page (and in localStorage, so a
// reload keeps them); nothing is written to Twenty until "Apply". Kritt only guesses; the owner decides.
import { esc, api, topbar, stageLabel, dayText, WS_LABEL } from "/deals-util.js";

const GUESS = { live: "Live", stale: "Stale", dead: "Likely dead" };
const FILTERS = [["all", "All"], ["live", "Live"], ["stale", "Stale"], ["dead", "Likely dead"]];
const KEYS = { l: "live", w: "won", x: "lost", s: "skip" };
const ACTIONS = ["live", "won", "lost", "skip"];

export async function renderTriage(app, { ws: start, list, viewBar, wireView }) {
  const head = () => (viewBar ? viewBar() : "");
  const st = { ws: start, data: null, dec: {}, sel: 0, filter: "all", error: "", result: null, busy: false };
  const storeKey = () => `kritt.triage.${st.ws}`;
  const loadDec = () => {
    try { return JSON.parse(localStorage.getItem(storeKey()) || "{}") || {}; } catch { return {}; }
  };
  const saveDec = () => {
    try { localStorage.setItem(storeKey(), JSON.stringify(st.dec)); } catch { /* storage can be blocked */ }
  };
  const visible = () => (st.data ? st.data.deals.filter((d) => st.filter === "all" || d.guess === st.filter) : []);
  const byId = (id) => st.data?.deals.find((d) => d.id === id);
  const writes = () => Object.entries(st.dec).filter(([, v]) => v.a === "lost" || v.a === "won" || (v.a === "live" && (v.text?.trim() || v.date)));
  const tally = () => {
    const out = { live: 0, won: 0, lost: 0, skip: 0 };
    for (const v of Object.values(st.dec)) out[v.a]++;
    return out;
  };

  async function load(refresh) {
    app.innerHTML = `${topbar("deals", st.ws, list)}${head()}<p class="hint pad">Loading open deals from Twenty…</p>`;
    wireView?.(app);
    try {
      st.data = await api(`/api/crm/${st.ws}/deals/triage${refresh ? "?refresh=1" : ""}`);
      st.error = "";
      const have = new Set(st.data.deals.map((d) => d.id));
      st.dec = Object.fromEntries(Object.entries(loadDec()).filter(([id, v]) => have.has(id) && ACTIONS.includes(v?.a)));
      st.sel = Math.min(st.sel, Math.max(0, visible().length - 1));
    } catch (error) {
      st.data = null;
      st.error = error.message;
    }
    draw();
  }

  function rowHtml(d, i) {
    const dec = st.dec[d.id];
    const a = dec?.a || "";
    const live = a === "live" ? `<div class="tlive"><label>Next step<input class="ns" maxlength="400" value="${esc(dec.text || "")}" placeholder="${esc(d.next_step?.text || "What happens next")}" /></label><label>Date<input class="nd" type="date" value="${esc(dec.date || "")}" /></label></div>` : "";
    const last = d.last_activity ? `Last meeting or note ${esc(dayText(d.last_activity))} · ${esc(d.ago)}` : "No meetings or notes";
    return `<li class="trow${i === st.sel ? " sel" : ""}${a ? ` dec-${a}` : ""}" id="r-${esc(d.id)}" data-id="${esc(d.id)}" data-i="${i}">
      <div class="thead"><h3><a href="/case/${esc(st.ws)}/${esc(d.id)}" target="_blank" rel="noopener">${esc(d.name)}</a></h3><span class="gchip g-${esc(d.guess)}" title="Kritt's guess">${esc(GUESS[d.guess])}</span></div>
      <p class="co">${esc(d.company || "No company")} <span class="chip">${esc(stageLabel(d.stage))}</span></p>
      <p class="tmeta num">${last}${d.last_activity ? ` · ${d.meetings} meeting${d.meetings === 1 ? "" : "s"}` : ""}</p>
      <p class="where"><span>${esc(d.where[0])}</span><span>${esc(d.where[1])}</span></p>
      <div class="tbtns" role="group" aria-label="Decision for ${esc(d.name)}">
        <button type="button" data-act="live" class="b-live" aria-pressed="${a === "live"}">Live</button>
        <button type="button" data-act="won" class="b-won" aria-pressed="${a === "won"}">Won</button>
        <button type="button" data-act="lost" class="b-lost" aria-pressed="${a === "lost"}">Lost</button>
        <button type="button" data-act="skip" class="b-skip" aria-pressed="${a === "skip"}">Skip</button>
      </div>${live}
    </li>`;
  }

  function barHtml() {
    const t = tally();
    const n = writes().length;
    const decided = Object.keys(st.dec).length;
    return `<span class="num" id="tally">${decided} of ${st.data.deals.length} decided · Live ${t.live} · Won ${t.won} · Lost ${t.lost} · Skipped ${t.skip}</span>
      <span class="spacer"></span>
      <button type="button" id="clear" class="ghost" ${decided ? "" : "disabled"}>Clear</button>
      <button type="button" id="apply" class="btn-p" ${n && !st.busy ? "" : "disabled"}>${st.busy ? "Writing to Twenty…" : `Apply ${n} change${n === 1 ? "" : "s"}`}</button>`;
  }

  function resultHtml() {
    const r = st.result;
    if (!r) return "";
    const lost = r.undo.length
      ? `<h2>Undo list</h2><ul class="undo">${r.undo.map((u) => `<li><span>${esc(u.name)} marked ${u.to === "WON" ? "Won" : "Lost"}, was ${esc(stageLabel(u.from))}</span><button type="button" class="ghost" data-undo="${esc(u.id)}">Undo</button></li>`).join("")}</ul><p><button type="button" class="ghost" id="undoall">Undo all ${r.undo.length}</button></p>`
      : "";
    const fails = r.failed.length ? `<ul class="fails">${r.failed.map((f) => `<li class="error">${esc(f.name || byId(f.id)?.name || f.id)}: ${esc(f.error)}</li>`).join("")}</ul>` : "";
    return `<section class="warnbox tresult" role="status"><p><b>${esc(r.headline)}</b></p>${fails}${lost}</section>`;
  }

  function draw() {
    const d = st.data;
    let body = "";
    if (st.error) body = `<p class="error pad" role="alert">${esc(st.error)}</p>`;
    else if (d) {
      const rows = visible();
      window.kritt?.setContext({ page: "triage", workspace: st.ws, deal_ids: rows.map((r) => r.id) });
      const chips = FILTERS.map(([k, label]) => {
        const n = k === "all" ? d.deals.length : d.counts[k];
        return `<button type="button" class="fchip" data-f="${k}" aria-pressed="${st.filter === k}">${esc(label)} <span class="num">${n}</span></button>`;
      }).join("");
      body = `<div class="pad thead2">
          <h2>Triage <span class="hint">${esc(WS_LABEL[d.workspace] || d.workspace)}</span></h2>
          <p class="hint">${d.deals.length} open deals, oldest activity first. Kritt's guess is only a guess. <span class="keys"><span class="kbd">J</span><span class="kbd">K</span> move, <span class="kbd">L</span> live, <span class="kbd">W</span> won, <span class="kbd">X</span> lost, <span class="kbd">S</span> skip, <span class="kbd">E</span> next step.</span> Nothing is written until you press Apply.</p>
          <div class="fchips" role="group" aria-label="Filter by Kritt's guess">${chips}<button type="button" id="refresh" class="ghost">Refresh</button></div>
        </div>
        <div class="pad" id="result">${resultHtml()}</div>
        <ol class="trows pad" id="rows" aria-label="Open deals">${rows.map(rowHtml).join("") || '<li class="hint">No open deals match.</li>'}</ol>
        <div class="tbar" id="tbar">${barHtml()}</div>`;
    }
    app.innerHTML = topbar("deals", st.ws, list) + head() + body;
    wireView?.(app);
    if (!d) return;
    app.querySelector("#refresh").onclick = () => load(true);
    app.querySelectorAll("[data-f]").forEach((b) => (b.onclick = () => { st.filter = b.dataset.f; st.sel = 0; draw(); }));
    app.querySelector("#rows").onclick = onRowClick;
    app.querySelector("#rows").oninput = onRowInput;
    app.querySelector("#rows").onkeydown = (e) => { if (e.key === "Enter" && e.target.matches("input")) { e.preventDefault(); e.target.blur(); move(1); } };
    wireBar();
    wireResult();
  }

  function wireBar() {
    app.querySelector("#clear").onclick = () => { st.dec = {}; saveDec(); draw(); };
    app.querySelector("#apply").onclick = onApply;
  }
  function wireResult() {
    app.querySelectorAll("[data-undo]").forEach((b) => (b.onclick = () => undo([b.dataset.undo])));
    const all = app.querySelector("#undoall");
    if (all) all.onclick = () => undo(st.result.undo.map((u) => u.id));
  }
  const paintBar = () => { const el = app.querySelector("#tbar"); if (el) { el.innerHTML = barHtml(); wireBar(); } };

  function paintRow(id) {
    const i = visible().findIndex((d) => d.id === id);
    const el = app.querySelector(`#r-${CSS.escape(id)}`);
    if (i < 0 || !el) return;
    el.outerHTML = rowHtml(visible()[i], i);
    paintBar();
  }

  function decide(id, a) {
    if (st.dec[id]?.a === a) delete st.dec[id];
    else st.dec[id] = { a, text: a === "live" ? st.dec[id]?.text || "" : "", date: a === "live" ? st.dec[id]?.date || "" : "" };
    saveDec();
    paintRow(id);
  }

  function select(i, scroll = true) {
    const rows = visible();
    if (!rows.length) return;
    st.sel = Math.max(0, Math.min(rows.length - 1, i));
    app.querySelectorAll(".trow.sel").forEach((el) => el.classList.remove("sel"));
    const el = app.querySelector(`#r-${CSS.escape(rows[st.sel].id)}`);
    el?.classList.add("sel");
    if (scroll) el?.scrollIntoView({ block: "center", behavior: "auto" });
  }
  const move = (delta) => select(st.sel + delta);

  function onRowClick(e) {
    const row = e.target.closest(".trow");
    if (!row) return;
    select(Number(row.dataset.i), false);
    const b = e.target.closest("[data-act]");
    if (b) decide(row.dataset.id, b.dataset.act);
  }
  function onRowInput(e) {
    const row = e.target.closest(".trow");
    const dec = row && st.dec[row.dataset.id];
    if (!dec || dec.a !== "live") return;
    if (e.target.matches(".ns")) dec.text = e.target.value;
    if (e.target.matches(".nd")) dec.date = e.target.value;
    saveDec();
    paintBar();
  }

  document.addEventListener("keydown", (e) => {
    if (!app.querySelector("#rows") || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest?.("input, textarea, select, dialog")) {
      if (e.key === "Escape") e.target.blur();
      return;
    }
    const k = e.key.toLowerCase();
    const rows = visible();
    const cur = rows[st.sel];
    if (k === "j") { e.preventDefault(); move(1); }
    else if (k === "k") { e.preventDefault(); move(-1); }
    else if (cur && KEYS[k]) {
      e.preventDefault();
      decide(cur.id, KEYS[k]);
      if (st.dec[cur.id]) move(1);
    } else if (cur && k === "e") {
      e.preventDefault();
      if (st.dec[cur.id]?.a !== "live") decide(cur.id, "live");
      app.querySelector(`#r-${CSS.escape(cur.id)} .ns`)?.focus();
    }
  });

  /** One confirm for the whole batch, covering every Won and Lost in it. */
  function confirmClosed(won, lost) {
    const dlg = document.createElement("dialog");
    const n = won.length + lost.length;
    const group = (word, names) => (names.length ? `<h3>${word} (${names.length})</h3><ul>${names.slice(0, 8).map((x) => `<li>${esc(x)}</li>`).join("")}${names.length > 8 ? `<li class="hint">and ${names.length - 8} more</li>` : ""}</ul>` : "");
    const title = won.length && lost.length ? `Mark ${won.length} Won and ${lost.length} Lost?` : `Mark ${n} deal${n === 1 ? "" : "s"} ${won.length ? "Won" : "Lost"}?`;
    const stages = [won.length ? "WON" : "", lost.length ? "LOST" : ""].filter(Boolean).join(" and ");
    dlg.innerHTML = `<form method="dialog"><h2>${title}</h2><p>This writes stage ${stages} to Twenty (${esc(WS_LABEL[st.ws] || st.ws)}), once for the whole batch. You can undo it afterwards.</p>${group("Won", won)}${group("Lost", lost)}<menu><button value="no" class="ghost">Cancel</button><button value="yes" class="btn-p">${esc(title.replace(/\?$/, ""))}</button></menu></form>`;
    document.body.append(dlg);
    return new Promise((resolve) => {
      dlg.addEventListener("close", () => { const ok = dlg.returnValue === "yes"; dlg.remove(); resolve(ok); });
      if (typeof dlg.showModal === "function") dlg.showModal();
      else { dlg.remove(); resolve(window.confirm(`${title} Written to Twenty.`)); }
    });
  }

  async function post(changes, confirm) {
    return api(`/api/crm/${st.ws}/deals/triage/apply`, { method: "POST", body: { changes, confirm } });
  }

  async function onApply() {
    const todo = writes();
    if (!todo.length || st.busy) return;
    const lost = todo.filter(([, v]) => v.a === "lost");
    const won = todo.filter(([, v]) => v.a === "won");
    const names = (rows) => rows.map(([id]) => byId(id)?.name || id);
    if ((lost.length || won.length) && !(await confirmClosed(names(won), names(lost)))) return;
    st.busy = true;
    paintBar();
    try {
      const out = await post(todo.map(([id, v]) => ({ id, action: v.a, next_step: v.text?.trim() || undefined, next_step_date: v.date || undefined })), true);
      const ok = out.results.filter((r) => r.ok);
      for (const r of ok) delete st.dec[r.id];
      saveDec();
      st.result = {
        headline: `Wrote ${out.applied} change${out.applied === 1 ? "" : "s"} to Twenty${out.failed ? `, ${out.failed} failed` : ""}.`,
        undo: ok.filter((r) => r.action === "lost" || r.action === "won").map((r) => ({ id: r.id, name: r.name, from: r.from, to: r.action === "won" ? "WON" : "LOST" })),
        failed: out.results.filter((r) => !r.ok),
      };
    } catch (error) {
      st.result = { headline: `Nothing was confirmed: ${error.message}`, undo: [], failed: [] };
    }
    st.busy = false;
    await refreshKeepingResult();
  }

  async function undo(ids) {
    const items = st.result.undo.filter((u) => ids.includes(u.id));
    if (!items.length) return;
    try {
      const out = await post(items.map((u) => ({ id: u.id, action: "restore", stage: u.from })), false);
      const done = new Set(out.results.filter((r) => r.ok).map((r) => r.id));
      st.result = {
        headline: `Restored ${done.size} deal${done.size === 1 ? "" : "s"}.`,
        undo: st.result.undo.filter((u) => !done.has(u.id)),
        failed: out.results.filter((r) => !r.ok),
      };
    } catch (error) {
      st.result = { ...st.result, headline: `Undo failed: ${error.message}` };
    }
    await refreshKeepingResult();
  }

  async function refreshKeepingResult() {
    const keep = st.result;
    const scrollY = window.scrollY;
    await load(false);
    st.result = keep;
    if (st.data) {
      app.querySelector("#result").innerHTML = resultHtml();
      wireResult();
      window.scrollTo(0, scrollY);
    }
  }

  st.dec = loadDec();
  await load(false);
}
