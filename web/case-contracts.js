// The Contracts block on the deal page (under People). It asks the server for the contracts of this deal; a 404 means the feature is switched off, and then
// nothing is drawn. Words come from /i18n-contracts.js. Values are always escaped; a contract is a record, never markup.
import { esc, api } from "/deals-util.js";
import { CONTRACTS_RAW } from "/i18n-contracts.js";
import { browserLang, fill } from "/i18n.js";

const words = () => ({ ...CONTRACTS_RAW.en, ...(CONTRACTS_RAW[browserLang()] || {}) });
const day = (iso) => (iso ? iso.slice(0, 10) : "");
const STATUS_CLASS = { signed: "ok", declined: "contradicted", expired: "warn", voided: "neutral", draft: "neutral", sent: "neutral", viewed: "neutral" };

export async function mountContracts(host, { ws, id }) {
  const base = `/api/deal-cases/${ws}/${id}/contracts`;
  const t = words();
  let data;
  try {
    data = await api(base);
  } catch {
    host.innerHTML = "";
    return; // 404 when switched off, or no access: no block
  }
  const state = { form: false, err: "" };
  const row = "display:flex;flex-wrap:wrap;gap:8px;align-items:center";
  const field = "width:100%;min-height:40px;box-sizing:border-box";

  const signerRow = (s, def) => `<div class="ct-signer" style="${row}"><input data-s="name" style="flex:1 1 140px;min-height:40px" placeholder="${esc(t.name)}" aria-label="${esc(t.name)}" value="${esc(s?.name || "")}" />
    <input data-s="email" type="email" style="flex:1 1 180px;min-height:40px" placeholder="${esc(t.email)}" aria-label="${esc(t.email)}" value="${esc(s?.email || "")}" />
    <select data-s="role" aria-label="${esc(t.role)}" style="min-height:40px">${def.roles.map((r) => `<option ${r === s?.role ? "selected" : ""}>${esc(r)}</option>`).join("")}</select></div>`;

  function formHtml() {
    const first = data.templates.find((x) => x.configured) || data.templates[0];
    return `<form class="ct-form" style="display:grid;gap:10px;margin:10px 0" novalidate>
      <label>${esc(t.template)}<select name="template" style="${field}">${data.templates.map((x) => `<option value="${esc(x.key)}" ${x.configured ? "" : "disabled"}>${esc(x.label)}${x.configured ? "" : ` (${esc(t.notSetUp)})`}</option>`).join("")}</select></label>
      <fieldset style="border:0;padding:0;margin:0;display:grid;gap:8px"><legend>${esc(t.person)}</legend>
        <input name="pname" style="${field}" placeholder="${esc(t.personName)}" aria-label="${esc(t.personName)}" maxlength="120" />
        <input name="pemail" type="email" style="${field}" placeholder="${esc(t.personEmail)}" aria-label="${esc(t.personEmail)}" maxlength="254" />
        <div style="${row}"><input name="ptier" style="flex:1 1 120px;min-height:40px" placeholder="${esc(t.tier)}" aria-label="${esc(t.tier)}" maxlength="60" /><input name="ptitle" style="flex:1 1 160px;min-height:40px" placeholder="${esc(t.jobTitle)}" aria-label="${esc(t.jobTitle)}" maxlength="120" /></div></fieldset>
      <div class="ct-sg"><strong>${esc(t.signers)}</strong><div class="ct-signers" style="display:grid;gap:8px;margin-top:6px">${signerRow(null, first)}</div></div>
      <div style="${row}"><button type="submit" class="btn-p" style="min-height:40px">${esc(t.create)}</button><button type="button" class="btn" data-cancel style="min-height:40px">${esc(t.cancel)}</button></div></form>`;
  }

  function fieldsHtml(c) {
    const def = data.templates.find((x) => x.key === c.template_key);
    if (!def || c.status !== "draft") return "";
    return `<form class="ct-edit" data-id="${esc(c.id)}" style="display:grid;gap:8px;margin:8px 0" novalidate><strong>${esc(t.checkFields)}</strong>
      ${def.fields.map((f) => `<label style="display:grid;gap:2px">${esc(f.label)}<input data-f="${esc(f.name)}" style="${field}" maxlength="2000" value="${esc(c.fields[f.name] || "")}" /></label>`).join("")}
      <strong>${esc(t.signers)}</strong><div class="ct-signers" style="display:grid;gap:8px">${(c.signers.length ? c.signers : [null]).map((s) => signerRow(s, def)).join("")}</div>
      <div style="${row}"><button type="button" class="btn" data-addsigner style="min-height:40px">${esc(t.addSigner)}</button><button type="submit" class="btn" style="min-height:40px">${esc(t.save)}</button></div></form>`;
  }

  function itemHtml(c) {
    const miss = (data.templates.find((x) => x.key === c.template_key)?.fields || []).filter((f) => !c.fields[f.name]).map((f) => f.label);
    const when = c.status === "signed" ? fill(t.signedOn, { date: day(c.completed_at) }) : c.sent_at ? fill(t.sentOn, { date: day(c.sent_at) }) : "";
    const files = c.files ? `<a class="btn" style="min-height:40px" href="${base}/${esc(c.id)}/pdf">${esc(t.downloadSigned)}</a>${c.files.has_audit ? `<a class="btn" style="min-height:40px" href="${base}/${esc(c.id)}/audit">${esc(t.downloadAudit)}</a>` : ""}` : "";
    const canAct = data.can_send && ["draft", "sent", "viewed"].includes(c.status);
    const send = c.status === "draft" ? (data.can_send ? `<button type="button" class="btn-p" data-send="${esc(c.id)}" style="min-height:40px">${esc(t.send)}</button>` : `<span class="hint">${esc(t.onlyOwner)}</span>`) : "";
    const check = data.can_send && ["sent", "viewed"].includes(c.status) ? `<button type="button" class="btn" data-check="${esc(c.id)}" style="min-height:40px">${esc(t.checkStatus)}</button>` : "";
    const note = c.remote_note ? `<p class="error" role="status">${esc(c.remote_note.kind === "unknown_status" ? fill(t.remoteUnknown, { raw: c.remote_note.raw }) : fill(t.remoteCompletion, { reason: c.remote_note.reason }))}</p>` : "";
    const hash = c.files ? `<p class="hint" style="word-break:break-all">${esc(fill(t.hashLine, { hash: c.files.signed_sha256 }))}</p>` : "";
    return `<li class="ct-item" data-id="${esc(c.id)}" style="border:1px solid var(--line-2,#ccc);border-radius:8px;padding:10px;display:grid;gap:6px">
      <div style="${row}"><strong style="flex:1 1 160px;overflow-wrap:anywhere">${esc(c.title)}</strong><span class="chip ${STATUS_CLASS[c.status] || "neutral"}">${esc(t["st_" + c.status] || c.status)}</span></div>
      <p class="hint">${esc(c.template_label)}${when ? ` · ${esc(when)}` : ""}${c.signers.length ? ` · ${esc(c.signers.map((s) => s.name + (s.signed_at ? " ✓" : "")).join(", "))}` : ""}</p>
      ${c.status === "draft" && miss.length ? `<p class="hint">${esc(fill(t.missingFields, { list: miss.join(", ") }))}</p>` : ""}
      ${c.preview && c.preview.originator && c.preview.originator !== "confirmed" ? `<p class="hint">${esc(t.originatorNotConfirmed)}</p>` : ""}${note}${fieldsHtml(c)}${hash}
      <div style="${row}">${send}${check}${files}${canAct ? `<button type="button" class="btn-q" data-void="${esc(c.id)}" style="min-height:40px">${esc(t.void)}</button>` : ""}</div></li>`;
  }

  function draw() {
    host.innerHTML = `<section class="ct-block" aria-label="${esc(t.title)}" style="margin-top:20px"><div style="${row};justify-content:space-between"><h2 style="margin:0">${esc(t.title)}</h2>${state.form ? "" : `<button type="button" class="btn" data-new style="min-height:40px">${esc(t.newContract)}</button>`}</div>
      ${state.form ? formHtml() : ""}<p class="error" role="alert">${esc(state.err)}</p>
      ${data.contracts.length ? `<ul style="list-style:none;padding:0;margin:10px 0;display:grid;gap:10px">${data.contracts.map(itemHtml).join("")}</ul>` : `<p class="hint">${esc(t.none)}</p>`}</section>`;
    wire();
  }

  const readSigners = (root) => [...root.querySelectorAll(".ct-signer")].map((r) => ({ name: r.querySelector('[data-s="name"]').value.trim(), email: r.querySelector('[data-s="email"]').value.trim(), role: r.querySelector('[data-s="role"]').value })).filter((s) => s.name || s.email);
  async function act(work) {
    state.err = "";
    try {
      await work();
      state.form = false;
      data = await api(base);
    } catch (e) {
      state.err = fill(t.failed, { why: e.message || "" });
      try { data = await api(base); } catch { /* keep what is shown */ }
    }
    draw();
  }

  function wire() {
    host.querySelector("[data-new]")?.addEventListener("click", () => { state.form = true; draw(); });
    host.querySelector("[data-cancel]")?.addEventListener("click", () => { state.form = false; draw(); });
    host.querySelector(".ct-form")?.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const f = ev.currentTarget;
      const body = { template_key: f.template.value, signers: readSigners(f), person: { name: f.pname.value.trim(), email: f.pemail.value.trim(), tier: f.ptier.value.trim(), title: f.ptitle.value.trim() } };
      if (!body.signers.length) delete body.signers;
      act(() => api(base, { method: "POST", body }));
    });
    for (const f of host.querySelectorAll(".ct-edit")) {
      f.querySelector("[data-addsigner]").addEventListener("click", () => {
        const def = data.templates.find((x) => x.key === data.contracts.find((c) => c.id === f.dataset.id)?.template_key);
        f.querySelector(".ct-signers").insertAdjacentHTML("beforeend", signerRow(null, def || { roles: [] }));
      });
      f.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const fields = {};
        for (const i of f.querySelectorAll("[data-f]")) fields[i.dataset.f] = i.value;
        act(() => api(`${base}/${f.dataset.id}`, { method: "PATCH", body: { fields, signers: readSigners(f) } }));
      });
    }
    for (const b of host.querySelectorAll("[data-send]")) b.addEventListener("click", () => {
      const c = data.contracts.find((x) => x.id === b.dataset.send);
      const p = c.preview;
      if (!c.signers.length) { state.err = t.noSigners; draw(); return; }
      if (!p || p.missing_roles.length) { state.err = fill(t.missingRoles, { list: (p ? p.missing_roles : []).join(", ") }); draw(); return; }
      // The owner is shown exactly what goes out: the template, every signer and every value. The same version and hash go back with the send.
      const lines = [t.sendSummary, "", `${c.title}  (${fill(t.version, { n: c.rev })}, ${fill(t.sendTemplate, { id: p.template_id })})`, ""];
      lines.push(fill(t.sendExpires, { date: p.expire_at }));
      if (p.originator && p.originator !== "confirmed") lines.push(t.originatorNotConfirmed);
      lines.push("");
      for (const s of p.submitters) {
        lines.push(`${s.role}: ${s.name} <${s.email}>`);
        for (const [k, v] of Object.entries(s.values)) lines.push(`   ${k}: ${v}`);
      }
      if (!confirm(lines.join("\n"))) return;
      b.disabled = true;
      act(() => api(`${base}/${c.id}/send`, { method: "POST", body: { version: c.rev, payload_hash: p.payload_hash } }));
    });
    for (const b of host.querySelectorAll("[data-check]")) b.addEventListener("click", () => act(() => api(`${base}/${b.dataset.check}/check`, { method: "POST", body: {} })));
    for (const b of host.querySelectorAll("[data-void]")) b.addEventListener("click", () => {
      if (!confirm(t.voidConfirm)) return;
      act(() => api(`${base}/${b.dataset.void}/void`, { method: "POST", body: {} }));
    });
  }
  draw();
}
