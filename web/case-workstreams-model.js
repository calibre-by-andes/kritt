// The Workstreams tab of the Case page: strings in, strings out. No DOM and no imports, so tests import it in Node.
// `d` is GET /api/crm/:ws/deals/:id/workstreams; `w` is the words (web/account-words.js, from src/i18n-account-work.ts); `today` is YYYY-MM-DD.
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fill = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (whole, key) => (key in vars ? String(vars[key]) : whole));
export const KINDS = ["event", "peer_group", "kickoff", "introduction", "research", "advisory", "other"];
export const STATUSES = ["idea", "proposed", "agreed", "scheduled", "done", "dropped"];
const OPEN = new Set(["idea", "proposed", "agreed", "scheduled"]);
export const isOpen = (status) => OPEN.has(status);

const day = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || "") ? iso : "");

/** "3 open", "1 open"; empty when none. */
export const openCountText = (n, w) => (n > 0 ? (n === 1 ? w.wsOpenOne : fill(w.wsOpenCount, { n })) : "");

const statusChip = (s, w) => `<span class="chip ${s === "done" ? "" : s === "dropped" ? "neutral" : s === "agreed" || s === "scheduled" ? "" : "warn"}">${esc(w.statuses?.[s] || s)}</span>`;

const options = (list, labels, current) => list.map((v) => `<option value="${esc(v)}" ${v === current ? "selected" : ""}>${esc(labels?.[v] || v)}</option>`).join("");

/** The add and edit form: the same fields for both. `v` holds the values of the workstream being edited. */
export function formHtml(w, v = {}, id = "") {
  const f = (name, label, input) => `<label class="f"><span>${esc(label)}</span> ${input}</label>`;
  return `<form class="ws-form" data-ws-form ${id ? `data-id="${esc(id)}"` : ""}>
    ${f("title", w.wsTitle, `<input name="title" maxlength="160" required value="${esc(v.title || "")}" />`)}
    ${f("kind", w.wsKind, `<select name="kind">${options(KINDS, w.kinds, v.kind || "other")}</select>`)}
    ${f("status", w.wsStatus, `<select name="status">${options(STATUSES, w.statuses, v.status || "idea")}</select>`)}
    ${f("owner_us", w.wsOwnerUs, `<input name="owner_us" maxlength="80" value="${esc(v.owner_us || "")}" />`)}
    ${f("owner_them", w.wsOwnerThem, `<input name="owner_them" maxlength="80" value="${esc(v.owner_them || "")}" />`)}
    ${f("next_step", w.wsNextStep, `<input name="next_step" maxlength="200" value="${esc(v.next_step || "")}" />`)}
    ${f("due", w.wsDue, `<input name="due" type="date" value="${esc(v.due || "")}" />`)}
    ${f("proof_ref", w.wsProof, `<input name="proof_ref" maxlength="200" value="${esc(v.proof_ref || "")}" />`)}
    <p class="row"><button type="submit" class="btn-p">${esc(w.wsSave)}</button> <button type="button" class="ghost" data-ws-cancel>${esc(w.wsCancel)}</button></p>
    <p class="error" role="alert" data-ws-err></p></form>`;
}

/** One workstream as a list row. A person who may write sees a status select and Edit; a reader sees the status chip. */
export function rowHtml(r, w, canWrite, today) {
  const overdue = isOpen(r.status) && r.due && r.due < today;
  const owners = `${esc(w.wsOwnerUs)}: ${r.owner_us ? esc(r.owner_us) : `<span class="hint">${esc(w.wsNoOwner)}</span>`} · ${esc(w.wsOwnerThem)}: ${r.owner_them ? esc(r.owner_them) : `<span class="hint">${esc(w.wsNoOwner)}</span>`}`;
  const when = r.due ? `<span class="num ${overdue ? "warn" : ""}">${esc(day(r.due))}${overdue ? ` (${esc(w.wsOverdue)})` : ""}</span>` : `<span class="hint">${esc(w.wsNoDate)}</span>`;
  const status = canWrite ? `<select data-ws-status data-id="${esc(r.id)}" aria-label="${esc(w.wsStatus)}">${options(STATUSES, w.statuses, r.status)}</select>` : statusChip(r.status, w);
  return `<li class="ws-row" data-id="${esc(r.id)}"><div class="ws-main"><b class="ws-title">${esc(r.title)}</b> <span class="chip neutral">${esc(w.kinds?.[r.kind] || r.kind)}</span> ${canWrite ? "" : status}</div>
    <div class="ws-meta">${when} · ${owners}</div>${r.next_step ? `<div class="ws-next">${esc(r.next_step)}</div>` : ""}${r.proof_ref ? `<div class="hint">${esc(w.wsProof)}: ${esc(r.proof_ref)}</div>` : ""}
    ${canWrite ? `<div class="ws-act">${status} <button type="button" class="btn tiny" data-ws-edit="${esc(r.id)}">${esc(w.wsEdit)}</button></div>` : ""}</li>`;
}

/** One proposal: what it would add or change, the words that grounded it, and one click each way. */
export function proposalHtml(p, w, canWrite) {
  const f = p.payload || {};
  const bits = [f.status && (w.statuses?.[f.status] || f.status), f.kind && (w.kinds?.[f.kind] || f.kind), f.owner_us && `${w.wsOwnerUs}: ${f.owner_us}`, f.owner_them && `${w.wsOwnerThem}: ${f.owner_them}`, f.due && day(f.due), f.next_step].filter(Boolean);
  const title = p.kind === "update" ? p.workstream_title || "" : f.title || "";
  const from = p.proposed_by === "bot" ? fill(w.propFromBot, { name: p.bot || "bot" }) : w.propFromMeeting;
  return `<li class="ws-prop" data-pid="${esc(p.id)}"><div><span class="chip ${p.kind === "update" ? "warn" : ""}">${esc(p.kind === "update" ? w.propChange : w.propNew)}</span> <b>${esc(title)}</b> <span class="hint">${esc(from)}</span></div>
    ${bits.length ? `<div class="ws-meta">${bits.map(esc).join(" · ")}</div>` : ""}${p.quote ? `<div class="q"><span class="hint">${esc(p.proposed_by === "bot" ? w.propReason : w.propSaid)}:</span> ${esc(p.quote)}</div>` : ""}
    ${canWrite ? `<p class="row"><button type="button" class="btn-p" data-prop-confirm="${esc(p.id)}">${esc(w.propConfirm)}</button> <button type="button" class="ghost" data-prop-dismiss="${esc(p.id)}">${esc(w.propDismiss)}</button></p>` : ""}</li>`;
}

/** The whole tab. */
export function workstreamsHtml(d, w, today) {
  const rows = d?.workstreams || [];
  const open = rows.filter((r) => isOpen(r.status));
  const closed = rows.filter((r) => !isOpen(r.status));
  const canWrite = Boolean(d?.can_write);
  const props = d?.proposals || [];
  const head = `<div class="sechead"><h2>${esc(w.wsHeading)} <span class="hint num">${esc(openCountText(open.length, w))}</span></h2>${canWrite ? `<button type="button" class="btn" data-ws-add>${esc(w.wsAdd)}</button>` : ""}</div>`;
  const proposals = props.length ? `<section class="ws-props" aria-label="${esc(w.propHeading)}"><h3>${esc(w.propHeading)}</h3><ul class="plain">${props.map((p) => proposalHtml(p, w, canWrite)).join("")}</ul></section>` : "";
  const list = open.length ? `<ul class="ws-list plain">${open.map((r) => rowHtml(r, w, canWrite, today)).join("")}</ul>` : rows.length ? "" : `<div class="empty-state"><p>${esc(w.wsEmpty)}</p></div>`;
  const done = closed.length ? `<details class="ws-closed"><summary>${esc(w.wsClosed)} <span class="hint num">${closed.length}</span></summary><ul class="ws-list plain">${closed.map((r) => rowHtml(r, w, canWrite, today)).join("")}</ul></details>` : "";
  return `<section class="msec ws-tab">${head}${canWrite ? "" : `<p class="hint">${esc(w.wsReadOnly)}</p>`}<div id="ws-form-host"></div>${proposals}${list}${done}</section>`;
}
