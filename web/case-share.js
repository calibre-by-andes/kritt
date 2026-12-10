// The "Deal share" block on the Case page: who originated the deal and the lines that say how its sale is shared (src/deal-share-routes.ts).
// Everyone who reads the deal sees it. The owner and the partners of the workspace add, edit and void lines; the owner alone changes the originator.
// Words come from SHARE_RAW in i18n.js. The server checks every rule; this file only draws and sends.
import { esc, api, dayText } from "/deals-util.js";
import { SHARE_RAW, browserLang, fill } from "/i18n.js";

export const shareWords = () => ({ ...SHARE_RAW.en, ...(SHARE_RAW[browserLang()] || {}) });

const money = (value, currency) => {
  try {
    return new Intl.NumberFormat(browserLang(), { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
  } catch {
    return `${value} ${currency}`;
  }
};
const pc = (n) => (n === null || n === undefined ? "" : String(n));
const day = (iso) => (iso ? dayText(iso.slice(0, 10)) : "");
const rest100 = (n) => String(Math.round((100 - n) * 100) / 100);

/** The parts of a line's one-line split, in the reader's words: the shares, the tail, and the amount each side gets when the line has an amount. */
export function splitText(t, l) {
  const how = l.kind === "listing" ? fill(t.splitListing, { o: l.originator_pct, x: l.other_pct }) : l.kind === "systems" ? fill(t.splitSystems, { o: l.originator_pct, x: l.other_pct }) : fill(t.splitServices, { f: l.fee_pct, k: rest100(l.fee_pct) });
  const parts = [how, fill(t.tailText, { n: l.tail_months })];
  if (l.split) {
    const m = (v) => money(v, l.split.currency);
    if (l.kind === "services") parts.push(fill(t.toPartner, { amount: m(l.split.originator) }), fill(t.feeToCompany, { amount: m(l.split.other) }));
    else parts.push(fill(t.toOriginator, { amount: m(l.split.originator) }), fill(l.kind === "systems" ? t.toCompany : t.toOtherSide, { amount: m(l.split.other) }));
  }
  return parts;
}

function lineHtml(t, l, canWrite) {
  const parts = splitText(t, l).map((p) => `<span>${esc(p)}</span>`).join("");
  const amount = l.amount === null ? "" : `<span class="chip neutral num">${esc(money(l.amount, l.currency))}</span>`;
  const act = canWrite && !l.voided_at ? `<span class="ds-act"><button type="button" class="btn tiny" data-edit="${esc(l.id)}">${esc(t.editLine)}</button> <button type="button" class="btn tiny" data-void="${esc(l.id)}">${esc(t.voidLine)}</button></span>` : "";
  const voided = l.voided_at ? `<p class="hint ds-void">${esc(t.voidedTag)}. ${esc(fill(t.voidedNote, { date: day(l.voided_at), reason: l.void_reason || "" }))}</p>` : "";
  return `<li class="ds-line${l.voided_at ? " is-void" : ""}" data-line="${esc(l.id)}">
    <div class="ds-top"><span class="chip">${esc(t[l.kind])}</span><strong class="ds-label">${esc(l.label)}</strong>${amount}${act}</div>
    <p class="ds-split hint">${parts}</p>${l.note ? `<p class="ds-note">${esc(l.note)}</p>` : ""}${voided}</li>`;
}

/** The fields that fit a kind. Listing has two shares that add to 100, systems has the originator's share (the company's follows), services has the fee. */
function fieldsHtml(t, kind, l) {
  const v = l || {};
  const f = (label, input) => `<label class="f"><span>${esc(label)}</span>${input}</label>`;
  const num = (name, val, extra = "") => `<input name="${name}" type="number" inputmode="decimal" min="0" max="100" step="0.01" value="${esc(pc(val))}" ${extra} />`;
  const pcts =
    kind === "listing" ? `${f(t.originatorPct, num("originator_pct", v.originator_pct ?? 60, "required"))}${f(t.otherSidePct, num("other_pct", v.other_pct ?? 40, "required"))}`
    : kind === "systems" ? `${f(t.originatorPct, num("originator_pct", v.originator_pct ?? 20, "required"))}${f(t.companyPct, num("other_pct", v.other_pct ?? 80, "readonly"))}`
    : f(t.feePct, num("fee_pct", v.fee_pct ?? 10, "required"));
  return `${f(t.label, `<input name="label" maxlength="120" required value="${esc(v.label || "")}" />`)}
    ${f(t.amount, `<input name="amount" type="number" inputmode="decimal" min="0" step="0.01" value="${esc(v.amount === null || v.amount === undefined ? "" : String(v.amount))}" />`)}
    ${f(t.currency, `<input name="currency" maxlength="3" size="4" autocapitalize="characters" placeholder="NOK" value="${esc(v.currency || "")}" />`)}
    ${pcts}${f(t.tail, `<input name="tail_months" type="number" inputmode="numeric" min="0" max="120" step="1" value="${esc(String(v.tail_months ?? 24))}" required />`)}
    ${f(t.note, `<input name="note" maxlength="1000" value="${esc(v.note || "")}" />`)}`;
}

function formHtml(t, l, withOrigin = false) {
  const kind = l ? l.kind : "listing";
  const pick = l
    ? `<label class="f"><span>${esc(t.kind)}</span><input value="${esc(t[kind])}" readonly /></label>`
    : `<label class="f"><span>${esc(t.kind)}</span><select name="kind">${["listing", "systems", "services"].map((k) => `<option value="${k}"${k === kind ? " selected" : ""}>${esc(t[k])}</option>`).join("")}</select></label>`;
  return `<form class="ds-form" data-kind="${esc(kind)}"><p class="hint ds-kindhint">${esc(t[`${kind}Hint`])}${l ? "" : ` ${esc(t.startHint)}`}</p>
    <div class="ds-fields">${pick}<span class="ds-rest">${fieldsHtml(t, kind, l)}</span></div>
    ${withOrigin ? `<div class="ds-fields ds-orig"><p class="hint">${esc(t.originOptional)}</p><label class="f"><span>${esc(t.originEmail)}</span><input name="o_email" type="email" autocomplete="off" /></label><label class="f"><span>${esc(t.originDate)}</span><input name="o_date" type="date" /></label></div>` : ""}
    <p class="hint ds-round">${esc(t.roundingHint)}</p><p class="error ds-err" role="alert"></p><div class="ds-btns"><button type="submit" class="btn-p">${esc(t.save)}</button> <button type="button" class="btn" data-cancel>${esc(t.cancel)}</button></div></form>`;
}

function originHtml(t, d) {
  const o = d.origin;
  let line;
  if (!o) line = `<span class="hint">${esc(t.notRecorded)}</span>`;
  else if (o.status === "claimed") line = `<strong>${esc(o.label)}</strong> <span class="chip warn">${esc(t.waitingForOwner)}</span> <span class="hint">${esc(fill(t.claimedBy, { name: o.claimed_by || "", date: day(o.claimed_at) }))}</span>`;
  else line = `<strong>${esc(fill(t.originated, { name: o.label }))}</strong> <span class="hint">${esc(fill(t.recordedOn, { date: day(o.recorded_at) }))}</span> <span class="chip">${esc(t.confirmedTag)}</span>`;
  const changed = o && o.changed_at ? `<p class="hint ds-changed">${esc(fill(t.changedNote, { date: day(o.changed_at), reason: o.change_reason || "" }))}</p>` : "";
  const rejected = d.rejected_claim ? `<p class="hint ds-changed">${esc(fill(t.rejectedNote, { name: d.rejected_claim.label, reason: d.rejected_claim.reason || "" }))}</p>` : "";
  let btn = "";
  if (d.can_confirm_origin) btn = ` <button type="button" class="btn tiny" data-confirm-origin>${esc(t.confirmOrigin)}</button> <button type="button" class="btn tiny" data-reject-origin>${esc(t.rejectOrigin)}</button>`;
  else if (d.can_change_origin && o) btn = ` <button type="button" class="btn tiny" data-origin>${esc(t.changeOrigin)}</button>`;
  else if (d.can_record_origin) btn = ` <button type="button" class="btn tiny" data-record-origin>${esc(t.recordOrigin)}</button>`;
  return `<p class="ds-origin">${line}${btn}</p>${changed}${rejected}<div class="ds-slot" data-origin-slot></div>`;
}

const recordForm = (t) => `<form class="ds-form"><div class="ds-fields">
    <label class="f"><span>${esc(t.originEmail)}</span><input name="originator_email" type="email" required autocomplete="off" /></label>
    <label class="f"><span>${esc(t.originDate)}</span><input name="recorded_at" type="date" required /></label></div>
    <p class="hint">${esc(t.originEmailHint)}</p><p class="error ds-err" role="alert"></p><div class="ds-btns"><button type="submit" class="btn-p">${esc(t.recordOriginSave)}</button> <button type="button" class="btn" data-cancel>${esc(t.cancel)}</button></div></form>`;

const originForm = (t) => `<form class="ds-form"><div class="ds-fields">
    <label class="f"><span>${esc(t.originEmail)}</span><input name="originator_email" type="email" required autocomplete="off" /></label>
    <label class="f"><span>${esc(t.originReason)}</span><input name="reason" minlength="3" maxlength="500" required /></label>
    <label class="f"><span>${esc(t.originDate)}</span><input name="recorded_at" type="date" /></label></div>
    <p class="hint">${esc(t.originEmailHint)}</p><p class="error ds-err" role="alert"></p><div class="ds-btns"><button type="submit" class="btn-p">${esc(t.originSave)}</button> <button type="button" class="btn" data-cancel>${esc(t.cancel)}</button></div></form>`;

/** The body of one block, from the server's answer. */
export function shareHtml(t, d) {
  const lines = d.lines.length ? `<ul class="plain ds-lines">${d.lines.map((l) => lineHtml(t, l, d.can_write)).join("")}</ul>` : `<p class="hint">${esc(t.noLines)}</p>`;
  const add = d.can_write ? `<p><button type="button" class="btn" data-add>${esc(t.addLine)}</button></p><div class="ds-slot" data-add-slot></div>` : `<p class="hint">${esc(t.readOnly)}</p>`;
  return `<h2 class="ds-h" id="ds-h">${esc(t.title)}</h2>${originHtml(t, d)}${lines}<p class="hint ds-keeps">${esc(t.originKeeps)}</p>${add}`;
}

/** What a form sends. Blank money means no amount; the server checks everything else. */
function bodyOf(form) {
  const o = {};
  for (const el of form.elements) if (el.name && !el.disabled && !el.readOnly) o[el.name] = el.value;
  // The originator named with a new line is carried as one explicit object; never filled in for the person.
  if ("o_email" in o) {
    if (o.o_email) o.originator = { originator_email: o.o_email, recorded_at: o.o_date };
    delete o.o_email;
    delete o.o_date;
  }
  if (o.amount === "") { o.amount = null; o.currency = null; }
  if (o.currency === "") o.currency = null;
  return o;
}

/** Draws the block into `host` and wires it. A deal the reader cannot read draws nothing. */
export async function mountShare(host, { ws, id }) {
  const base = `/api/deal-cases/${encodeURIComponent(ws)}/${encodeURIComponent(id)}/share`;
  const t = shareWords();
  let d;
  try {
    d = await api(base);
  } catch {
    host.remove();
    return;
  }
  host.hidden = false;
  const redraw = async () => {
    d = await api(base);
    host.innerHTML = shareHtml(t, d);
    wire();
  };
  const slotOf = (li) => {
    let slot = li.querySelector(".ds-slot");
    if (!slot) { slot = document.createElement("div"); slot.className = "ds-slot"; li.append(slot); }
    return slot;
  };
  const wireForm = (form, send) => {
    form.querySelector("[data-cancel]").onclick = () => { form.parentElement.innerHTML = ""; };
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector("[type=submit]");
      btn.disabled = true;
      try {
        await send(bodyOf(form));
        await redraw();
      } catch (error) {
        btn.disabled = false;
        form.querySelector(".ds-err").textContent = (error && error.message) || t.errorGeneric;
      }
    });
  };
  /** A listing keeps its two shares adding to 100: type one and the other follows. A systems line's company part follows the originator's. */
  const linkShares = (form) => {
    const o = form.querySelector("[name=originator_pct]");
    const x = form.querySelector("[name=other_pct]");
    if (!o || !x) return;
    o.addEventListener("input", () => { const n = Number(o.value); if (o.value !== "" && Number.isFinite(n)) x.value = rest100(n); });
    if (form.dataset.kind === "listing") x.addEventListener("input", () => { const n = Number(x.value); if (x.value !== "" && Number.isFinite(n)) o.value = rest100(n); });
  };
  const wireAdd = (slot) => {
    slot.innerHTML = formHtml(t, null, !d.origin);
    const form = slot.querySelector("form");
    linkShares(form);
    const sel = form.querySelector("select[name=kind]");
    sel.onchange = () => {
      form.dataset.kind = sel.value;
      form.querySelector(".ds-kindhint").textContent = `${t[`${sel.value}Hint`]} ${t.startHint}`;
      form.querySelector(".ds-rest").innerHTML = fieldsHtml(t, sel.value, null);
      linkShares(form);
    };
    wireForm(form, (b) => api(`${base}/lines`, { method: "POST", body: b }));
    form.querySelector("[name=label]").focus();
  };
  function wire() {
    host.querySelector("[data-add]")?.addEventListener("click", () => wireAdd(host.querySelector("[data-add-slot]")));
    host.querySelectorAll("[data-edit]").forEach((btn) => (btn.onclick = () => {
      const l = d.lines.find((x) => x.id === btn.dataset.edit);
      const slot = slotOf(btn.closest("li"));
      slot.innerHTML = formHtml(t, l);
      const form = slot.querySelector("form");
      linkShares(form);
      wireForm(form, (b) => api(`${base}/lines/${encodeURIComponent(l.id)}`, { method: "PATCH", body: b }));
    }));
    host.querySelectorAll("[data-void]").forEach((btn) => (btn.onclick = () => {
      const slot = slotOf(btn.closest("li"));
      slot.innerHTML = `<form class="ds-form"><label class="f"><span>${esc(t.voidReason)}</span><input name="reason" minlength="3" maxlength="500" required /></label><p class="error ds-err" role="alert"></p><div class="ds-btns"><button type="submit" class="btn-p">${esc(t.voidConfirm)}</button> <button type="button" class="btn" data-cancel>${esc(t.cancel)}</button></div></form>`;
      const form = slot.querySelector("form");
      wireForm(form, (b) => api(`${base}/lines/${encodeURIComponent(btn.dataset.void)}/void`, { method: "POST", body: b }));
      form.querySelector("[name=reason]").focus();
    }));
    host.querySelector("[data-record-origin]")?.addEventListener("click", () => {
      const slot = host.querySelector("[data-origin-slot]");
      slot.innerHTML = recordForm(t);
      wireForm(slot.querySelector("form"), (b) => api(`${base}/origin/record`, { method: "POST", body: b }));
    });
    host.querySelector("[data-confirm-origin]")?.addEventListener("click", async () => {
      try { await api(`${base}/origin/confirm`, { method: "POST", body: {} }); await redraw(); } catch (error) { host.querySelector("[data-origin-slot]").innerHTML = `<p class="error" role="alert">${esc((error && error.message) || t.errorGeneric)}</p>`; }
    });
    host.querySelector("[data-reject-origin]")?.addEventListener("click", () => {
      const slot = host.querySelector("[data-origin-slot]");
      slot.innerHTML = `<form class="ds-form"><label class="f"><span>${esc(t.rejectReason)}</span><input name="reason" minlength="3" maxlength="500" required /></label><p class="error ds-err" role="alert"></p><div class="ds-btns"><button type="submit" class="btn-p">${esc(t.rejectOrigin)}</button> <button type="button" class="btn" data-cancel>${esc(t.cancel)}</button></div></form>`;
      wireForm(slot.querySelector("form"), (b) => api(`${base}/origin/reject`, { method: "POST", body: b }));
    });
    host.querySelector("[data-origin]")?.addEventListener("click", () => {
      const slot = host.querySelector("[data-origin-slot]");
      slot.innerHTML = originForm(t);
      wireForm(slot.querySelector("form"), (b) => { if (!b.recorded_at) delete b.recorded_at; return api(`${base}/origin`, { method: "POST", body: b }); });
    });
  }
  host.innerHTML = shareHtml(t, d);
  wire();
}
