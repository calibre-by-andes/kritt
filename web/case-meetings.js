// The Meetings tab: every meeting of the deal as a collapsible, read-only record. A record loads its board when it is first opened:
// who spoke, what it added to the case, the transcript (collapsed), notes and share links. Edit opens the board editor, and Send to
// CRM opens the same editor with its Send to CRM dialog already open. Twenty notes and company notes follow.
import { esc, api, dayText } from "/deals-util.js";
import { treeWords } from "/case-tree.js";
import { attendeesOf, crmNotes, liveShares, meetingRecords, notesOf } from "/case-tabs.js";
import { companyNotesHtml, noteTimelineHtml } from "/case-deal.js";
import { statusChip } from "/case-view.js";
import { meetingStatus, openedText } from "/case-start-model.js";
import { noteBoxHtml, noteWords, notesListHtml, peopleLineHtml, wireNoteBox, wireNotesList, wirePeople } from "/case-notes.js";

const MAX_LINES = 600;
const chip = statusChip;

function recordHtml(m, rerun, t, people, canNote, canClient = false, peopleFor = () => []) {
  const len = m.length_min ? `${m.length_min} min` : m.planned_min ? `${m.planned_min} min planned` : "";
  const added = m.added.length
    ? `<h4>What it added to the case <span class="hint num">${m.added.length}</span></h4><ul class="added">${m.added.map((a) => `<li>${chip(a.status)} <b>${esc(a.level_title)}</b> ${esc(a.text)}</li>`).join("")}</ul>`
    : '<h4>What it added to the case</h4><p class="hint">Nothing in the case rests on this meeting yet.</p>';
  const st = meetingStatus(m.live);
  const time = m.live ? openedText(m.live.started_at).text.replace(/^today /, "") : "";
  const liveAct = st ? `<a class="btn" href="${esc(m.live.url)}">${st.open ? "Resume" : "Open"} live screen</a> ${st.open ? `<button type="button" class="btn" data-end-live="${esc(m.live.id)}">End meeting</button>` : ""}` : "";
  return `<details class="rec" data-board="${esc(m.board_id)}"><summary><span class="num when">${esc(dayText(m.date))}${time ? ` ${esc(time.slice(-5))}` : ""}</span> <b>Meeting ${m.no}</b> <span class="rname">${esc(m.name)}</span>
    ${st ? `<span class="chip ${st.open ? "" : "neutral"}">${esc(st.label)}</span>` : ""}${m.held || st ? "" : '<span class="chip">Not held yet</span>'}${len ? `<span class="hint">${esc(len)}</span>` : ""}${m.added.length ? `<span class="hint">Added ${m.added.length}</span>` : ""}</summary>
    <div class="recbody">${m.topics.length ? `<p class="hint">Covered: ${esc(m.topics.join(", "))}</p>` : ""}${added}${peopleLineHtml(t, people, m.board_id, { canEdit: canClient, canCredit: canClient })}${canNote ? `<details class="rec-nb"><summary>${esc(t.box)}</summary>${noteBoxHtml(t, { board: m.board_id, people: peopleFor(m.board_id), canClient })}</details>` : ""}<div class="recload"><p class="hint">Loading the meeting…</p></div>
    <p class="recact">${liveAct}<a class="btn" href="/#/b/${esc(m.board_id)}">Edit</a> <a class="btn" href="/#/b/${esc(m.board_id)}?send=1">Send to CRM</a>${rerun ? ` <button type="button" class="btn" data-rerun data-board="${esc(m.board_id)}" title="${esc(rerun.note)}">${esc(rerun.label)}</button>` : ""}</p></div></details>`;
}

/** The part of a record that needs the board: speakers, notes, transcript and share links. */
export function boardBodyHtml(b, origin = "", nowMs = Date.now()) {
  const who = attendeesOf(b);
  const notes = notesOf(b);
  const lines = (b.segments || []).slice(0, MAX_LINES);
  const more = (b.segments || []).length - lines.length;
  const shares = liveShares(b.shares, origin, nowMs);
  return `<h4>Attendees</h4><p>${who.length ? who.map((w) => `<span class="chip neutral">${esc(w)}</span>`).join(" ") : '<span class="hint">No speakers recorded.</span>'}</p>
    <h4>Notes</h4>${notes.length ? notes.map((n) => `<p class="hint">${esc(n.title)}</p><ul class="plain">${n.items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>`).join("") : '<p class="hint">No notes on this board.</p>'}
    <h4>Share link</h4>${shares.length ? `<ul class="plain">${shares.map((s) => `<li><input class="sharein" readonly value="${esc(s.url)}" aria-label="Share link" /> <button type="button" class="btn tiny" data-copy="${esc(s.url)}">Copy</button> <span class="hint">${esc(s.mode)}</span></li>`).join("")}</ul>` : '<p class="hint">Not shared. Share lines from the editor.</p>'}
    <details class="trans"><summary>Transcript <span class="hint num">${(b.segments || []).length} lines</span></summary>${lines.length ? `<ol class="tlines">${lines.map((g) => `<li><b>${esc(/^note:/.test(g.speaker) ? "Note" : g.speaker)}</b> ${esc(g.text)}</li>`).join("")}</ol>${more > 0 ? `<p class="hint">${more} more lines in the editor.</p>` : ""}` : '<p class="hint">No transcript.</p>'}</details>`;
}

export function meetingsHtml(d, crm, ws, id) {
  const w = treeWords();
  const rerun = d.can_rerun ? { label: w.rerun, note: w.rerunNote } : null;
  const recs = meetingRecords(d.meetings, crm);
  const nt = noteWords();
  const people = (board) => (d.attendees || []).filter((a) => (a.board_id || "") === board);
  const add = (cls) => `<button type="button" class="${cls}" data-add-meeting data-add-ws="${esc(ws)}" data-deal="${esc(id)}">Add a meeting</button>`;
  const list = recs.length
    ? `<ol class="recs">${recs.map((m) => `<li>${recordHtml(m, rerun, nt, people(m.board_id), d.can_note, d.can_credit_client, (b) => [...people(b), ...people("")])}</li>`).join("")}</ol>`
    : `<div class="empty-state"><h3>No meeting on this deal yet</h3><p>Start a meeting from the top of this page, or add one you already held.</p><p class="actions">${add("btn-p")}</p></div>`;
  const caseWide = `${d.can_note ? noteBoxHtml(nt) : ""}${(d.attendees || []).some((a) => !a.board_id) ? peopleLineHtml(nt, people(""), "", { canEdit: d.can_credit_client, canCredit: d.can_credit_client }) : ""}${notesListHtml(nt, d.notes || [])}`;
  return `<section class="msec"><div class="sechead"><h2>Meetings <span class="hint num">${recs.length}</span></h2>${add("btn")}</div>${list}</section><section class="msec">${caseWide}</section>${noteTimelineHtml(crmNotes(crm))}${crm ? companyNotesHtml(crm) : ""}${crm ? "" : '<p class="hint">Twenty did not answer, so its notes are not shown.</p>'}`;
}

/** `ctx`: { ws, id, api, onDone(message) } redraws the case page after a note or a change of people. */
export function wireMeetings(root, ctx) {
  if (ctx) {
    const base = `/api/deal-cases/${ctx.ws}/${ctx.id}`;
    wireNoteBox(root, { send: (body) => ctx.api(`${base}/notes`, { method: "POST", body }), attach: (ids, board_id) => ctx.api(`${base}/attendees/move`, { method: "POST", body: { ids, board_id } }), onResult: (r, form) => ctx.onDone(r, form?.dataset.board || "") });
    wireNotesList(root, { remove: (nid) => ctx.api(`${base}/notes/${nid}`, { method: "DELETE" }), done: () => ctx.onDone(null) });
    wirePeople(root, { act: (method, tail, body) => ctx.api(`${base}/attendees${tail}`, { method, ...(body ? { body } : {}) }), done: () => ctx.onDone(null) });
  }
  root.querySelectorAll("[data-end-live]").forEach((b) => (b.onclick = async () => {
    if (!confirm("End this meeting? It becomes a read-only record on the case.")) return;
    b.disabled = true;
    try {
      await api(`/api/live/${b.dataset.endLive}/end`, { method: "POST", body: {} });
      location.reload();
    } catch (error) {
      b.disabled = false;
      alert(error.message);
    }
  }));
  root.querySelectorAll("details.rec").forEach((det) => {
    let loaded = false;
    det.addEventListener("toggle", async () => {
      if (!det.open || loaded) return;
      loaded = true;
      const slot = det.querySelector(".recload");
      try {
        slot.innerHTML = boardBodyHtml(await api(`/api/boards/${det.dataset.board}`), location.origin);
        slot.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = async () => {
          try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = "Copied"; } catch { slot.querySelector(".sharein")?.select(); }
        }));
      } catch (error) {
        loaded = false;
        slot.innerHTML = `<p class="error" role="alert">${esc(error.message)}</p>`;
      }
    });
  });
}
