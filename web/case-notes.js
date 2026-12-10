// The note box ("Add to case"), the notes list and the people line of a meeting. Used on the Case page and on the live screen.
// One input: text, a pasted invite or attendee list, or a dropped .txt, .md, .ics or .eml file. Enter sends. The answer is always shown:
// what was added, what was not placed, who was put on the meeting, or that there was nothing new. The server does the reading.
import { esc } from "/deals-util.js";
import { NOTES_RAW, browserLang, fill } from "/i18n.js";

export const noteWords = () => ({ ...NOTES_RAW.en, ...(NOTES_RAW[browserLang()] || {}) });
const FILE_RE = /\.(txt|md|ics|eml)$/i;
const SIDES = ["client", "us", "unknown"];

/** The compact control: one line that grows when it has focus. `board` is set on a meeting row and on the live screen. */
export function noteBoxHtml(t, { board = "", people = [], canClient = false } = {}) {
  // One compact row on a phone: the short words, and the file button as a plus.
  const narrow = typeof matchMedia === "function" && matchMedia("(max-width: 600px)").matches;
  return `<form class="nb" data-nb data-board="${esc(board)}" aria-label="${esc(t.box)}">
    <div class="nb-row"><textarea name="text" rows="1" maxlength="60000" placeholder="${esc(narrow ? t.placeholderShort : t.placeholder)}" aria-label="${esc(t.box)}"></textarea>
      <label class="btn tiny nb-file" title="${esc(t.fileHint)}" aria-label="${esc(t.attach)}"><span class="nb-fl">${esc(t.attach)}</span><input type="file" accept=".txt,.md,.ics,.eml,text/plain,text/calendar,message/rfc822" hidden /></label>
      <button type="submit" class="btn-p">${esc(t.addNote)}</button></div>
    ${saidByHtml(t, board, people, canClient)}
    <p class="hint nb-chip" hidden></p><p class="hint nb-out" role="status"></p><div class="nb-choice"></div></form>`;
}

/**
 * "Said by": who the note is from. Default is us. The choice is the person's own; nothing in the text is read for it. Shown only on a meeting that has people, on a
 * second compact row. A client's name is for the owner or a partner and is disabled, with a reason, for anyone else.
 */
function saidByHtml(t, board, people, canClient) {
  // Who a note is from is the owner's or a partner's choice: for anyone else the select is not drawn at all.
  if (!board || !people.length || !canClient) return "";
  const side = (s) => ({ client: t.client, us: t.us }[s] || t.unknown);
  const opts = people.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(side(p.side))})</option>`).join("");
  return `<div class="nb-said"><label><span class="hint">${esc(t.saidBy)}</span> <select name="said_by"><option value="">${esc(t.saidMe)}</option>${opts}</select></label> <span class="hint">${esc(t.saidHint)}</span></div>`;
}

/** What the answer says, in the reader's words. Never empty. */
export function resultText(t, r) {
  const items = (r.added || []).filter((a) => a.what !== "attendee");
  const parts = [];
  if (items.length) {
    const list = items.slice(0, 3).map((a) => `“${a.text.slice(0, 60)}”`).join("; ");
    parts.push(fill(t.addedList, { list: items.length > 3 ? `${list}, ${fill(t.addedMore, { n: items.length - 3 })}` : list }));
    const unplaced = items.filter((a) => a.what === "unplaced").length;
    if (unplaced) parts.push(fill(t.notPlaced, { n: unplaced }));
  }
  const n = (r.attendees || []).length;
  if (n) parts.push(n === 1 ? t.peopleOne : fill(t.people, { n }));
  // What the server asks the person to look at (a hand-set client an invite shows on our own domain) is shown beside the box, in the server's words.
  const checks = (r.side_checks || []).filter((x) => typeof x === "string");
  return [parts.length ? parts.join(". ") : t.nothing, ...checks].join(" ");
}

/**
 * Wires every note box under `root`. `send(body)` posts to the right route and returns the answer; `onResult(answer, form)` redraws what the
 * page shows. `attach(ids, board)` moves the people of an invite onto the meeting the seller picks.
 */
export function wireNoteBox(root, { send, onResult, attach }) {
  const t = noteWords();
  root.querySelectorAll("form[data-nb]").forEach((form) => {
    const ta = form.querySelector("textarea");
    const out = form.querySelector(".nb-out");
    const chip = form.querySelector(".nb-chip");
    let file = null;
    const setFile = (f) => {
      file = f;
      chip.hidden = !f;
      chip.innerHTML = f ? `${esc(f.name)} <button type="button" class="btn tiny" aria-label="${esc(t.remove)}">×</button>` : "";
      chip.querySelector("button")?.addEventListener("click", () => setFile(null));
    };
    const take = async (f) => {
      if (!f) return;
      if (!FILE_RE.test(f.name)) { out.textContent = t.badFile; return; }
      out.textContent = "";
      setFile({ name: f.name, text: await f.text() });
    };
    form.querySelector("input[type=file]").addEventListener("change", (e) => { take(e.target.files[0]); e.target.value = ""; });
    form.addEventListener("dragover", (e) => { e.preventDefault(); form.classList.add("drop"); });
    form.addEventListener("dragleave", () => form.classList.remove("drop"));
    form.addEventListener("drop", (e) => { e.preventDefault(); form.classList.remove("drop"); take(e.dataTransfer?.files?.[0]); });
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = file ? `${file.text}${ta.value.trim() ? `\n${ta.value.trim()}` : ""}` : ta.value.trim();
      if (!text) return;
      const buttons = form.querySelectorAll("button[type=submit]");
      buttons.forEach((b) => (b.disabled = true));
      out.textContent = t.adding;
      form.querySelector(".nb-choice").innerHTML = "";
      try {
        const said = form.querySelector("select[name=said_by]")?.value;
        const body = { text, ...(file ? { filename: file.name } : {}), ...(form.dataset.board ? { board_id: form.dataset.board } : {}), ...(said && !file ? { said_by: said } : {}) };
        const r = await send(body);
        ta.value = "";
        ta.blur?.();
        setFile(null);
        out.textContent = resultText(t, r);
        const mc = r.meeting_choice;
        if (mc && attach) {
          const box = form.querySelector(".nb-choice");
          box.innerHTML = `<button type="button" class="btn tiny">${esc(fill(t.attachTo, { meeting: mc.name }))}</button>`;
          box.querySelector("button").onclick = async () => { await attach(r.attendees.map((a) => a.id), mc.board_id); box.textContent = t.attached; onResult?.(r, form); };
        }
        await onResult?.(r, form);
      } catch (error) {
        out.textContent = error.message || t.errorGeneric;
      } finally {
        buttons.forEach((b) => (b.disabled = false));
      }
    });
  });
}

// ---------- the notes of a case ----------

/** "Note · name · date" is the one way a note is named, here and on the facts it placed. */
export const noteName = (t, n) => fill(t.byWho, { name: n.author_name, date: String(n.created_at).slice(0, 10) });

export function notesListHtml(t, notes = []) {
  const li = (n) => `<li data-note="${esc(n.id)}"><b>${esc(noteName(t, n))}</b>${n.filename ? ` <span class="chip neutral">${esc(n.filename)}</span>` : ""}
    <span class="hint">${n.added.length ? esc(fill(t.adds, { n: n.added.length })) : esc(t.addsNothing)}</span>${n.can_delete ? ` <button type="button" class="btn tiny" data-del-note="${esc(n.id)}">${esc(t.deleteNote)}</button>` : ""}
    <p class="nb-text">${esc(n.text.slice(0, 280))}${n.text.length > 280 ? "…" : ""}</p>${n.added.length ? `<ul class="plain">${n.added.slice(0, 8).map((a) => `<li>${esc(a.text)}</li>`).join("")}</ul>` : ""}</li>`;
  return `<section class="nb-list"><h3 class="sub">${esc(t.notes)} <span class="hint num">${notes.length}</span></h3>${notes.length ? `<ul class="plain">${notes.map(li).join("")}</ul>` : `<p class="hint">${esc(t.noNotes)}</p>`}</section>`;
}

export function wireNotesList(root, { remove, done }) {
  const t = noteWords();
  root.querySelectorAll("[data-del-note]").forEach((b) => (b.onclick = async () => {
    if (!confirm(t.deleteConfirm)) return;
    b.disabled = true;
    try { await remove(b.dataset.delNote); await done?.(); } catch (e) { b.disabled = false; alert(e.message || t.errorGeneric); }
  }));
}

// ---------- who was there ----------

const sideWord = (t, s) => ({ client: t.client, us: t.us }[s] || t.unknown);
const originWord = (t, o) => ({ invite: t.fromInvite, note: t.fromNote }[o] || t.fromHand);

/** The people line of a meeting: a count and the names, opening to a small editor. `list` holds this meeting's people (board_id of the meeting). */
/**
 * `canEdit` may add people; `canCredit` (the owner or a partner) may also change who is on which side and edit or remove the people there. For anyone else
 * the people are listed, read-only, and the add form has a name and a role and no side.
 */
export function peopleLineHtml(t, list = [], board = "", { open = false, canEdit = true, canCredit = true } = {}) {
  const editable = canEdit && canCredit;
  const row = (a) => !editable ? `<li data-att="${esc(a.id)}"><b>${esc(a.name)}</b>${a.email ? ` <span class="hint">${esc(a.email)}</span>` : ""} <span class="hint">${esc(a.role)}</span> <span class="chip neutral">${esc(sideWord(t, a.side))}</span></li>` : `<li data-att="${esc(a.id)}"><b>${esc(a.name)}</b>${a.email ? ` <span class="hint">${esc(a.email)}</span>` : ""} <span class="hint">${esc(originWord(t, a.origin))}</span>
    <label class="f"><span class="hint">${esc(t.role)}</span><input name="role" value="${esc(a.role)}" maxlength="160" /></label>
    <label class="f"><span class="hint">${esc(t.side)}</span><select name="side">${SIDES.map((s) => `<option value="${s}"${a.side === s ? " selected" : ""}>${esc(sideWord(t, s))}</option>`).join("")}</select><span class="hint">${esc(t.sideHint)}</span></label>
    <button type="button" class="btn tiny" data-save-att="${esc(a.id)}">${esc(t.save)}</button> <button type="button" class="btn tiny" data-del-att="${esc(a.id)}">${esc(t.remove)}</button></li>`;
  const chips = list.slice(0, 8).map((a) => `<span class="chip ${a.side === "client" ? "" : "neutral"}">${esc(a.name)}${a.role ? `, ${esc(a.role)}` : ""}</span>`).join(" ");
  return `<details class="np" data-people-of="${esc(board)}"${open ? " open" : ""}><summary><b>${esc(t.who)}</b> <span class="hint num">${list.length}</span> ${chips}</summary>
    ${list.length ? `<ul class="plain">${list.map(row).join("")}</ul>` : `<p class="hint">${esc(t.noPeople)}</p>`}
    ${canEdit ? `<form class="np-add" data-add-att><label class="f"><span class="hint">${esc(t.name)}</span><input name="name" maxlength="120" required /></label>
      <label class="f"><span class="hint">${esc(t.role)}</span><input name="role" maxlength="160" /></label>
      ${canCredit ? `<label class="f"><span class="hint">${esc(t.side)}</span><select name="side">${SIDES.map((s) => `<option value="${s}">${esc(sideWord(t, s))}</option>`).join("")}</select></label>` : ""}
      <button type="submit" class="btn tiny">${esc(t.addPerson)}</button> <span class="error" role="alert" data-np-err></span></form>` : ""}</details>`;
}

/** `act(method, path-tail, body)` calls the attendees routes of this case; `done()` redraws. */
export function wirePeople(root, { act, done }) {
  const t = noteWords();
  root.querySelectorAll("details.np").forEach((det) => {
    const err = det.querySelector("[data-np-err]");
    const fail = (e) => { err.textContent = e.message || t.errorGeneric; };
    det.querySelectorAll("[data-save-att]").forEach((b) => (b.onclick = async () => {
      const li = b.closest("li");
      try { await act("PATCH", `/${b.dataset.saveAtt}`, { role: li.querySelector("[name=role]").value, side: li.querySelector("[name=side]").value }); await done?.(); } catch (e) { fail(e); }
    }));
    det.querySelectorAll("[data-del-att]").forEach((b) => (b.onclick = async () => { try { await act("DELETE", `/${b.dataset.delAtt}`); await done?.(); } catch (e) { fail(e); } }));
    det.querySelector("[data-add-att]")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target.elements;
      try { await act("POST", "", { name: f.name.value, role: f.role.value, ...(f.side ? { side: f.side.value } : {}), board_id: det.dataset.peopleOf || null }); await done?.(); } catch (x) { fail(x); }
    });
  });
}
