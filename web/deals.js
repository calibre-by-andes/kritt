// /deals: the kanban board, with a Board / Triage toggle (/deals?view=triage) and an "Unlinked meetings" filter. Deal cards open the Case
// (/case/:workspace/:id). The old deal page is gone: /deals/:workspace/:id redirects to the Case, which carries its content.
// Twenty stays the record. The board is also where the owner works: new deal, rename, drag between stages, delete and a post-it per deal.
// Each of those writes through to Twenty (board-actions.js); the post-it is Kritt's own (postit.js, several per deal).
import { esc, api, requireSeller, pickWorkspace, topbar, stageLabel, amountText, dayText, closeClass, WS_LABEL } from "/deals-util.js";
import { renderTriage } from "/deals-triage.js";
import { syncText } from "/deals-sync.js";
import { linkText, meetingText, statusChip } from "/boards-list.js";
import { FACTORS, scoreStrip } from "/case-view.js";
import { makeBoardOps } from "/board-actions.js";
import { enableDrag } from "/board-dnd.js";
import { currentSpace, loadSpaces } from "/spaces-menu.js";
import { spaceChoices } from "/space-control-model.js";
import { blankForm, formHtml, wireForm } from "/board-form.js";
import { mountPostits } from "/postit.js";
import { toast } from "/board-ui.js";

const app = document.querySelector("#app");
const CORE = ["NEW", "SCREENING", "MEETING", "PROPOSAL", "CUSTOMER"];
const CLOSED = ["WON", "LOST"];
const st = {
  me: null, ws: "", view: "board", data: null, boards: null, scores: null, postits: null, unlinked: false, q: "", gaps: false, stale: false, noNext: false, owner: "", ownerEdit: "", error: "", open: { WON: false, LOST: false },
  hidden: new Set(), renaming: null, form: null, editingPostit: null, piUi: new Map(), dragging: false, dirty: false,
};
const stagesFor = (d) => [...CORE, ...CLOSED, ...(d.stage && ![...CORE, ...CLOSED].includes(d.stage) ? [d.stage] : [])];
const ops = makeBoardOps({ st, draw: () => draw(), refresh: () => quietRefresh(), stagesFor });
addEventListener("pagehide", () => ops.flushPending());

async function main() {
  st.me = await requireSeller();
  if (!st.me) return;
  const list = st.me.adapters.crm;
  const parts = location.pathname.replace(/\/+$/, "").split("/").filter(Boolean); // ["deals", ws, id]
  const params = new URLSearchParams(location.search);
  if (parts[1] === "triage" && !parts[2]) { st.ws = pickWorkspace(list); return showTriage(); }
  if (parts[1] && parts[2]) return location.replace(`/case/${list.includes(parts[1]) ? parts[1] : list[0]}/${parts[2]}`);
  st.ws = pickWorkspace(list);
  // /intake redirects to /deals?add=1 (and &deal= from a Case): open the Add a meeting dialog over the board, then drop the parameters.
  if (params.get("add") === "1") {
    const deal = params.get("deal") || "";
    history.replaceState(null, "", `/deals?ws=${st.ws}`);
    import("/add-meeting.js").then((m) => m.openAddMeeting({ ws: st.ws, deal, shared: params.get("shared") === "1" })).catch(() => {});
  }
  if (params.get("view") === "triage") return showTriage();
  await load(false);
}

const toggleHtml = (view) => `<div class="seg2" role="group" aria-label="View"><button type="button" data-view="board" aria-pressed="${view === "board"}">Board</button><button type="button" data-view="triage" aria-pressed="${view === "triage"}">Triage</button></div>`;
/** The page header shared by both views: the title and the Board / Triage toggle, plus page actions (board view only). */
const headHtml = (view, actions = "") => `<div class="ph"><div class="ph-row"><h1>Deals</h1>${toggleHtml(view)}<div class="ph-actions">${actions}</div></div></div>`;

function wireView(root) {
  root.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => setView(b.dataset.view)));
}

function setView(view) {
  if (view === st.view) return;
  st.view = view;
  history.replaceState(null, "", view === "triage" ? `/deals?view=triage&ws=${st.ws}` : `/deals?ws=${st.ws}`);
  if (view === "triage") showTriage();
  else load(false);
}

function showTriage() {
  st.view = "triage";
  return renderTriage(app, { ws: st.ws, list: st.me.adapters.crm, viewBar: () => headHtml("triage"), wireView });
}

async function load(refresh) {
  st.view = "board";
  Object.assign(st, { postits: null, form: null, renaming: null, editingPostit: null, piUi: new Map(), dirty: false });
  app.innerHTML = `${topbar("deals", st.ws, st.me.adapters.crm)}${headHtml("board")}<p class="hint pad">Loading deals from Twenty…</p>`;
  wireView(app);
  loadBoards();
  loadScores();
  loadPostits();
  try {
    const dealsQuery = new URLSearchParams();
    if (refresh) dealsQuery.set("refresh", "1");
    if (currentSpace(st.ws)) dealsQuery.set("space", currentSpace(st.ws));
    st.data = await api(`/api/crm/${st.ws}/deals${dealsQuery.size ? `?${dealsQuery}` : ""}`);
    st.error = "";
  } catch (error) {
    st.data = null;
    st.error = error.message;
  }
  draw();
}

/** The business case scores of each deal, for the qualification strip on the cards. The cards work without them. */
async function loadScores() {
  try {
    const { cases } = await api(`/api/deal-cases?ws=${encodeURIComponent(st.ws)}`);
    st.scores = new Map(cases.map((c) => [c.opportunity_id, c.scores]));
  } catch {
    st.scores = null;
  }
  if (st.view === "board" && st.data) redraw();
}

/** The live post-its of each deal in the workspace. Until they load, cards show no post-it slot (so none flashes as empty). */
async function loadPostits() {
  const ws = st.ws;
  try {
    const { postits } = await api(`/api/crm/${encodeURIComponent(ws)}/postits`);
    if (ws !== st.ws) return;
    st.postits = new Map();
    for (const p of postits) st.postits.set(p.deal_id, [...(st.postits.get(p.deal_id) || []), p]);
  } catch {
    st.postits = null;
  }
  if (st.view === "board" && st.data) redraw();
}

/** Re-reads the board after a write, without the loading screen. */
async function quietRefresh() {
  const ws = st.ws;
  try {
    const data = await api(`/api/crm/${encodeURIComponent(ws)}/deals?refresh=1`);
    if (ws !== st.ws || st.view !== "board") return;
    st.data = data;
    redraw();
  } catch { /* the board already shows the change */ }
  loadBoards();
}

/** Loaders redraw through here: a form, a rename, a post-it edit or a drag in progress is never wiped, the redraw waits. */
function redraw() {
  if (st.renaming || st.form || st.editingPostit || st.dragging) st.dirty = true;
  else draw();
}

/** Boards with no deal, for the Unlinked meetings filter. Read in the background; the page works without it. */
async function loadBoards() {
  try {
    st.boards = (await api("/api/boards/summary")).boards;
  } catch {
    st.boards = null;
  }
  if (st.view === "board" && st.data) redraw();
}
const unlinkedRows = () => (st.boards || []).filter((b) => (!b.link || (b.link.kind !== "deal" && b.link.workspace === st.ws)) && (!st.q || `${b.alias} ${b.company || ""}`.toLowerCase().includes(st.q.toLowerCase())));

const emptyHtml = (title, text, actions) => `<section class="empty-state"><h2>${esc(title)}</h2><p>${esc(text)}</p><div class="actions">${actions}</div></section>`;

function unlinkedHtml() {
  const rows = unlinkedRows();
  if (st.boards === null) return `<p class="hint pad">Loading meetings…</p>`;
  if (!rows.length) return emptyHtml("Every meeting is linked to a deal", "Meetings you add without a deal show up here, so you can link them.", `<button type="button" class="btn-p" data-add-meeting data-add-ws="${esc(st.ws)}">Add a meeting</button><button type="button" class="btn" data-clear>Back to the board</button>`);
  return `<ul class="urows pad" aria-label="Meetings with no deal">${rows.map((b) => {
    const chip = statusChip(b, true);
    return `<li><a class="urow" href="/#/b/${esc(b.id)}"><span class="un"><strong>${esc(b.alias)}</strong><span class="hint">${esc(linkText(b, true) || "No CRM link")}</span></span><span class="num hint">${esc(meetingText(b))}</span>${chip ? `<span class="pill ${chip.cls}">${esc(chip.text)}</span>` : ""}</a></li>`;
  }).join("")}</ul>`;
}

const hasPostit = (d) => Boolean(st.postits?.get(d.id)?.length);
/** A deal still in play with no post-it. Won and Lost need no next step. */
const noNextStep = (d) => !CLOSED.includes(d.stage) && !hasPostit(d);
/** Who owns a deal: "me", one of the viewer's bot ids, or "other" for another seller's bot. */
const ownerKey = (d) => (d.owner_bot ? d.owner_bot.id || "other" : "me");
const matches = (d) => {
  if (st.owner && ownerKey(d) !== st.owner) return false;
  if (st.noNext && st.postits && !noNextStep(d)) return false;
  if (st.q && !`${d.company?.name || ""} ${d.name}`.toLowerCase().includes(st.q.toLowerCase())) return false;
  if (st.gaps && !weakSpot(d)) return false;
  if (st.stale && !d.stale) return false;
  return true;
};

/** A weak spot: no business case yet, or a factor scored under 2. Unknown until the scores load. */
const weakSpot = (d) => {
  if (!st.scores) return false;
  const s = st.scores.get(d.id);
  return !s || FACTORS.some(([k]) => (s[k] ?? 0) < 2);
};

const byClose = (a, b) => (a.close_date && b.close_date ? (a.close_date < b.close_date ? -1 : a.close_date > b.close_date ? 1 : 0) : a.close_date ? -1 : b.close_date ? 1 : 0);

function sums(deals) {
  const by = {};
  for (const d of deals) if (d.amount) by[d.amount.currency] = (by[d.amount.currency] || 0) + d.amount.amount;
  const out = Object.entries(by).map(([currency, amount]) => amountText({ currency, amount }));
  return out.length ? out.join(" + ") : "No amounts";
}

/** The owner chip: a bot's name, or "Me". Shown once the seller has a bot. Click to hand the deal to someone else. */
function ownerChip(d) {
  const bots = st.data?.bots || [];
  if (!bots.length && !d.owner_bot) return "";
  const mine = !d.owner_bot || d.owner_bot.mine;
  if (st.ownerEdit === d.id && mine) {
    const cur = d.owner_bot?.id || "me";
    return `<p class="ownerrow"><label class="sr" for="own-${esc(d.id)}">Owner</label><select class="ownersel" id="own-${esc(d.id)}" data-owner-sel="${esc(d.id)}"><option value="me"${cur === "me" ? " selected" : ""}>Me</option>${bots.map((b) => `<option value="${esc(b.id)}"${cur === b.id ? " selected" : ""}>${esc(b.name)}</option>`).join("")}</select></p>`;
  }
  const name = d.owner_bot ? d.owner_bot.name : "Me";
  return `<p class="ownerrow"><button type="button" class="chip ownerchip${d.owner_bot ? " bot" : " neutral"}" data-owner-chip="${esc(d.id)}"${mine ? "" : " disabled"} title="Owner: ${esc(name)}">${esc(name)}</button></p>`;
}

function card(d, today) {
  const crm = d.crm_next;
  const late = crm?.date && crm.date < today;
  const next = crm
    ? `<p class="next${late ? " late" : ""}"><b>Next</b> ${esc(crm.text || "Date only")}${crm.date ? ` <span class="num nd">${late ? "was due " : "by "}${esc(dayText(crm.date))}</span>` : ""}</p>`
    : d.next_step
    ? `<p class="next"><b>Next</b> ${esc(d.next_step.text)}${d.next_step.owner || d.next_step.by ? ` <span class="hint">${esc([d.next_step.owner, d.next_step.by].filter(Boolean).join(" · "))}</span>` : ""}</p>`
    : "";
  const meet = syncText(d.meetings);
  const last = d.last_meeting ? `Last ${dayText(d.last_meeting)}` : "";
  const label = `${d.name}. ${d.company?.name || ""}.`;
  const title = st.renaming === d.id
    ? `<h3 class="dt"><input class="rename" maxlength="200" value="${esc(d.name)}" aria-label="Deal name. Enter saves, Escape cancels." /></h3>`
    : `<h3 class="dt"><span data-rename="${esc(d.id)}" role="button" tabindex="0" title="Rename">${esc(d.name)}</span></h3>`;
  return `<article class="deal" data-deal="${esc(d.id)}" data-stage="${esc(d.stage || "")}" aria-label="${esc(label)}">
    <a class="dl" draggable="false" href="/case/${esc(st.ws)}/${esc(d.id)}" aria-label="Open the case: ${esc(label)}"></a>
    <div class="dh">${title}<span class="dtools"><button type="button" class="icon" data-rename-btn="${esc(d.id)}" aria-label="Rename ${esc(d.name)}" title="Rename">&#9998;</button><button type="button" class="icon" data-menu="${esc(d.id)}" aria-label="Actions for ${esc(d.name)}: move, rename, delete" title="Actions">&#8943;</button><span class="grip" data-grip aria-hidden="true" title="Drag to another stage">&#10303;</span></span></div>
    <p class="co">${esc(d.company?.name || "No company")}</p>
    <div class="row2"><span class="amt num">${d.amount ? esc(amountText(d.amount)) : '<span class="hint">No amount</span>'}</span>
      <span class="close num ${closeClass(d.close_date, today)}">${d.close_date ? `Close ${esc(dayText(d.close_date))}` : '<span class="hint">No close date</span>'}</span></div>
    ${next}
    ${st.postits ? `<div class="pi-slot" data-postit="${esc(d.id)}"></div>` : ""}
    ${st.scores ? scoreStrip(st.scores.get(d.id) ?? null, { compact: true }) : ""}
    ${ownerChip(d)}
    <p class="meta"><span>${esc(meet)}</span>${last ? `<span>${esc(last)}</span>` : ""}${d.stale && d.meetings.total ? '<span class="chip warn">Stale</span>' : ""}</p>
  </article>`;
}

const formAt = (stage) => (st.form && st.form.fixed && st.form.stage === stage ? `<div class="colform">${formHtml(st.form, st.ws, CORE, spaceChoices(st.spaceData, st.ws))}</div>` : "");
const plusBtn = (stage) => `<button type="button" class="icon plus" data-new="${esc(stage)}" aria-label="New deal in ${esc(stageLabel(stage))}" title="New deal in ${esc(stageLabel(stage))}">+</button>`;

function column(stage, deals, today) {
  const sorted = [...deals].sort(byClose);
  return `<section class="col" id="col-${esc(stage)}" data-stage-col="${esc(stage)}" aria-label="${esc(stageLabel(stage))}">
    <header><h2>${esc(stageLabel(stage))}</h2><span class="hcount"><span class="num">${deals.length}</span>${plusBtn(stage)}</span></header>
    ${formAt(stage)}<p class="sum num">${esc(sums(deals))}</p>
    <div class="cards">${sorted.map((d) => card(d, today)).join("") || '<p class="hint empty">No deals</p>'}</div>
  </section>`;
}

/** Won and Lost: collapsed until opened, with the count and the sum of amounts in the header. */
function closedColumn(stage, deals, today) {
  const sorted = [...deals].sort(byClose);
  const word = stageLabel(stage);
  return `<details class="col lostcol closed-${stage.toLowerCase()}" id="col-${stage}" data-stage-col="${stage}" ${st.open[stage] ? "open" : ""}>
    <summary><h2>${esc(word)}</h2><span class="num">${deals.length}</span><span class="sum num">${esc(sums(deals))}</span></summary>
    <div class="cards">${sorted.map((d) => card(d, today)).join("") || `<p class="hint empty">No ${esc(word.toLowerCase())} deals</p>`}</div>
  </details>`;
}

function draw() {
  const d = st.data && { ...st.data, deals: st.data.deals.filter((x) => !st.hidden.has(x.id)) };
  st.dirty = false;
  const stamp = `<button type="button" class="btn-p" data-new-head>+ New deal</button>` + (d ? `<span class="tag upd" title="Twenty is read about once a minute">Updated ${new Date(d.fetched_at).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" })}</span><button type="button" id="refresh" class="btn-q">Refresh</button>` : "");
  let body = "";
  if (st.error) body = emptyHtml("Deals did not load", st.error, `<button type="button" id="refresh" class="btn-p">Try again</button>`);
  else if (d && !d.deals.length) {
    window.kritt?.setContext({ page: "deals", workspace: st.ws, deal_ids: [] });
    body = emptyHtml(`No deals in ${WS_LABEL[st.ws] || st.ws} yet`, "Deals come from Twenty. Add a meeting and Kritt links it to a deal, or creates one.", `<button type="button" class="btn-p" data-add-meeting data-add-ws="${esc(st.ws)}">Add a meeting</button><button type="button" id="refresh" class="btn">Refresh</button>`);
  } else if (d) {
    const shown = d.deals.filter(matches);
    window.kritt?.setContext({ page: "deals", workspace: st.ws, deal_ids: shown.map((x) => x.id) });
    const extra = [...new Set(d.deals.map((x) => x.stage).filter((s) => !CORE.includes(s) && !CLOSED.includes(s)))];
    const closed = shown.filter((x) => !CORE.includes(x.stage) && !CLOSED.includes(x.stage));
    const chips = [...CORE, ...CLOSED].map((s) => `<a href="#col-${s}" class="chipnav">${esc(stageLabel(s))} <span class="num">${shown.filter((x) => x.stage === s).length}</span></a>`).join("");
    const un = st.boards ? unlinkedRows().length : null;
    const filters = `<div class="filters pad">
        <label class="grow"><span class="sr">Search company or deal</span><input id="q" type="search" placeholder="Search company or deal" value="${esc(st.q)}" /></label>
        <label class="check"><input type="checkbox" id="gaps" ${st.gaps ? "checked" : ""} /> Weak spots</label>
        <label class="check"><input type="checkbox" id="stale" ${st.stale ? "checked" : ""} /> Stale, no meeting in 30 days</label>
        <label class="check" title="A deal without a post-it is barely an opportunity"><input type="checkbox" id="nonext" ${st.noNext ? "checked" : ""} /> No next step${st.postits ? ` <span class="num">${d.deals.filter(noNextStep).length}</span>` : ""}</label>
        ${(d.bots || []).length ? `<label class="check"><span class="sr">Owned by</span><select id="owner" aria-label="Owned by"><option value="">Owned by: anyone</option><option value="me"${st.owner === "me" ? " selected" : ""}>Owned by me</option>${d.bots.map((b) => `<option value="${esc(b.id)}"${st.owner === b.id ? " selected" : ""}>${esc(b.name)}</option>`).join("")}</select></label>` : ""}
        <button type="button" class="fchip" id="unlinked" aria-pressed="${st.unlinked}">Unlinked meetings${un === null ? "" : ` <span class="num">${un}</span>`}</button>
        <span class="hint num">${shown.length} of ${d.deals.length} deals</span>
      </div>`;
    if (st.unlinked) body = `${filters}${unlinkedHtml()}`;
    else body = `${filters}
      <nav class="chipnavs" aria-label="Jump to stage">${chips}</nav>
      ${shown.length ? "" : emptyHtml("No deals match", "Clear the filters to see every deal.", `<button type="button" class="btn-p" data-clear>Clear filters</button>`)}
      <main class="kanban" tabindex="0" aria-label="Deals by stage"${shown.length ? "" : " hidden"}>
        ${CORE.map((s) => column(s, shown.filter((x) => x.stage === s), d.today)).join("")}
        <div class="closedstack">${CLOSED.map((s) => closedColumn(s, shown.filter((x) => x.stage === s), d.today)).join("")}</div>
      </main>
      ${extra.length ? `<details class="lost pad"><summary>Other stages <span class="num">${closed.length}</span></summary><div class="cards wide">${closed.map((x) => card(x, d.today)).join("") || '<p class="hint">None match.</p>'}</div></details>` : ""}`;
  }
  app.innerHTML = topbar("deals", st.ws, st.me.adapters.crm) + headHtml("board", stamp) + (st.form && !st.form.fixed ? `<div class="headform pad">${formHtml(st.form, st.ws, CORE, spaceChoices(st.spaceData, st.ws))}</div>` : "") + body;
  wireView(app);
  wireOps();
  app.querySelectorAll("#refresh").forEach((b) => b.addEventListener("click", () => load(true)));
  app.querySelectorAll("[data-clear]").forEach((b) => b.addEventListener("click", () => { st.q = ""; st.gaps = false; st.stale = false; st.noNext = false; st.unlinked = false; draw(); }));
  for (const s of CLOSED) app.querySelector(`#col-${s}`)?.addEventListener("toggle", (e) => { st.open[s] = e.target.open; });
  const q = app.querySelector("#q");
  if (q) {
    q.oninput = () => {
      st.q = q.value;
      const pos = q.selectionStart;
      draw();
      const again = app.querySelector("#q");
      again.focus();
      again.setSelectionRange(pos, pos);
    };
    app.querySelector("#gaps").onchange = (e) => { st.gaps = e.target.checked; draw(); };
    app.querySelector("#stale").onchange = (e) => { st.stale = e.target.checked; draw(); };
    app.querySelector("#nonext").onchange = (e) => { st.noNext = e.target.checked; draw(); };
    const ow = app.querySelector("#owner");
    if (ow) ow.onchange = () => { st.owner = ow.value; draw(); };
    app.querySelector("#unlinked").onclick = () => { st.unlinked = !st.unlinked; draw(); };
  }
}

/** Hooks the board operations onto the freshly drawn page: new deal, rename, menu, post-its and drag and drop. */
function wireOps() {
  const openForm = (stage, fixed) => {
    const seen = (st.data?.deals || []).filter((x) => x.amount).map((x) => x.amount.currency);
    const top = [...seen].sort((a, b) => seen.filter((c) => c === b).length - seen.filter((c) => c === a).length)[0];
    st.form = blankForm(stage, fixed, top);
    draw();
    // Only the platform owner gets a space choice on the form; /api/spaces says who that is. Everyone else sees the form as before.
    if (!st.spaceData) void loadSpaces().then((data) => { if (data?.owner) { st.spaceData = data; if (st.form) draw(); } });
  };
  const closeForm = () => { st.form = null; draw(); };
  app.querySelectorAll("[data-owner-chip]").forEach((b) => b.addEventListener("click", () => { st.ownerEdit = b.dataset.ownerChip; draw(); app.querySelector(`[data-owner-sel="${CSS.escape(st.ownerEdit)}"]`)?.focus(); }));
  app.querySelectorAll("[data-owner-sel]").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const id = sel.dataset.ownerSel;
      try {
        const out = await api(`/api/crm/${st.ws}/deals/${id}/owner`, { method: "PUT", body: { bot_id: sel.value === "me" ? null : sel.value } });
        const d = st.data.deals.find((x) => x.id === id);
        if (d) d.owner_bot = out.owner_bot;
      } catch (error) {
        toast(error.message);
      }
      st.ownerEdit = "";
      draw();
    });
    sel.addEventListener("blur", () => { if (st.ownerEdit) { st.ownerEdit = ""; draw(); } });
  });
  app.querySelector("[data-new-head]")?.addEventListener("click", () => (st.form && !st.form.fixed ? closeForm() : openForm("SCREENING", false)));
  app.querySelectorAll("[data-new]").forEach((b) => b.addEventListener("click", () => openForm(b.dataset.new, true)));
  if (st.form) wireForm(app, st.form, { ws: st.ws, onCancel: closeForm, onSubmit: (body) => ops.create(body) });
  app.querySelectorAll("[data-rename]").forEach((el) => {
    el.addEventListener("click", () => ops.startRename(el.dataset.rename));
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ops.startRename(el.dataset.rename); } });
  });
  app.querySelectorAll("[data-rename-btn]").forEach((b) => b.addEventListener("click", () => ops.startRename(b.dataset.renameBtn)));
  app.querySelectorAll("[data-menu]").forEach((b) => b.addEventListener("click", () => ops.openMenu(b.dataset.menu)));
  const input = app.querySelector("input.rename");
  if (input) {
    const id = input.closest(".deal").dataset.deal;
    let over = false;
    input.focus();
    input.select();
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); over = true; ops.commitRename(id, input.value); }
      else if (e.key === "Escape") { e.preventDefault(); over = true; ops.cancelRename(); }
    });
    input.addEventListener("blur", () => { if (!over) { over = true; ops.commitRename(id, input.value); } });
  }
  app.querySelectorAll("[data-postit]").forEach((el) => {
    const id = el.dataset.postit;
    if (!st.piUi.has(id)) st.piUi.set(id, { expanded: false, editing: null });
    const ui = st.piUi.get(id);
    st.editingPostit = ui.editing ? id : st.editingPostit;
    mountPostits(el, {
      ws: st.ws, id, limit: 3, ui, posts: st.postits.get(id) || [],
      onChange: (list) => { if (list.length) st.postits.set(id, list); else st.postits.delete(id); draw(); },
      onEditing: (on) => { st.editingPostit = on ? id : null; if (!on && st.dirty) draw(); },
      onError: (m) => toast(m, { tone: "warn" }),
    });
  });
  const kanban = app.querySelector(".kanban");
  if (kanban) enableDrag(kanban, { onStart: () => { st.dragging = true; }, onEnd: () => { st.dragging = false; if (st.dirty) setTimeout(draw, 0); }, onDrop: (id, stage) => ops.move(id, stage) });
}

main().catch((error) => { app.innerHTML = `<p class="error pad" role="alert">${esc(error.message)}</p>`; });
