// /mandate: what bots propose for their lanes and, as suggestions, for the floor. Each waiting proposal sits beside what is locked now,
// with a plain diff, and the owner can lock it as it is, edit it and then lock it, or reject it with a note the bot reads.
// Pure string output so tests can import it in Node. Everything a bot wrote goes through esc().
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

const when = (iso) => String(iso || "").slice(0, 16).replace("T", " ");
const WHAT = (p) => (p.kind === "lane" ? "Lane" : `Floor suggestion${p.workspace ? ` · ${p.workspace}` : ""}`);
const STATUS = { pending: "Waiting", locked: "Locked", rejected: "Rejected" };

/** The lines a proposal removes and adds, section by section. */
export function diffHtml(diff) {
  if (!diff?.length) return `<p class="hint">Nothing differs from what is locked.</p>`;
  return `<div class="diff">${diff.map((d) => `<div class="drow"><b>${esc(d.section)}</b><ul>${d.removed.map((x) => `<li class="rm"><span aria-hidden="true">- </span><span class="sr">Removed: </span>${esc(x)}</li>`).join("")}${d.added.map((x) => `<li class="add"><span aria-hidden="true">+ </span><span class="sr">Added: </span>${esc(x)}</li>`).join("")}</ul></div>`).join("")}</div>`;
}

export function pendingCard(p) {
  const base = p.current_version ? `what is locked now (version ${p.current_version})` : p.kind === "lane" ? "an empty lane: nothing is locked yet" : "the floor as it is";
  const stale = p.stale ? `<span class="chip contradicted">Out of date</span>` : "";
  return `<article class="scard prop" id="proposal-${esc(p.id)}"><header><b>${esc(p.proposed_by.bot_name)}</b><span class="chip neutral">${esc(WHAT(p))}</span>${stale}<span class="hint num">${esc(when(p.proposed_at))}</span></header>
    <p class="reason"><b>Why:</b> ${p.reason ? esc(p.reason) : '<span class="hint">No reason given (a first proposal needs none).</span>'}</p>
    <p class="hint">Compared with ${esc(base)}.${p.stale ? ` It was written against version ${p.base_version}, which has changed. Edit it, then lock, or reject it.` : ""}</p>
    ${diffHtml(p.diff)}
    <div class="decide"><button type="button" class="btn-p" data-plock="${esc(p.id)}"${p.stale ? " disabled" : ""}>Lock as it is</button><button type="button" data-pedit="${esc(p.id)}">Edit, then lock</button>
      <label><span>Note for the bot (needed to reject)</span><input type="text" data-rnote="${esc(p.id)}" maxlength="400" /></label><button type="button" class="ghost" data-preject="${esc(p.id)}">Reject</button></div></article>`;
}

export function historyHtml(list) {
  if (!list.length) return "";
  const rows = list.map((p) => `<tr><td class="num">${esc(when(p.proposed_at))}</td><td>${esc(p.proposed_by.bot_name)}</td><td>${esc(WHAT(p))}</td><td class="dec-${p.status === "locked" ? "go" : "no_go"}">${esc(STATUS[p.status] || p.status)}${p.edited ? " (edited)" : ""}</td><td>${esc(p.reason)}</td><td>${esc(p.note)}</td><td class="num">${p.result_version ? `v${p.result_version}` : ""}</td></tr>`).join("");
  return `<details><summary class="hint">History of proposals (${list.length})</summary><table class="checks"><tr><th>When</th><th>Bot</th><th>What</th><th>Status</th><th>Reason</th><th>The owner's note</th><th>Made</th></tr>${rows}</table></details>`;
}

/** The whole section: the count, the waiting proposals and the history. */
export function proposalsHtml(pending, history, editing) {
  const banner = editing ? `<div class="newtoken" role="status"><b>You are editing a proposal.</b> Change it below, then lock it. <button type="button" id="cancel-edit">Cancel the edit</button></div>` : "";
  return `<h2>Proposals from bots <span class="chip neutral num">${pending.length} waiting</span></h2>
    <p class="hint">A bot writes its own lane and may suggest changes to the floor. Nothing takes effect until you lock it. Only the locked version is used.</p>
    ${banner}${pending.length ? pending.map(pendingCard).join("") : `<p class="hint">Nothing is waiting.</p>`}${historyHtml(history)}`;
}
