// The Boards page rows and filters, as pure string functions (no DOM, no imports) so tests can run them in Node.
// Input rows come from GET /api/boards/summary.
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
/** The display name of a workspace: its id with a capital letter. */
export const WS_NAME = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k.charAt(0).toUpperCase() + k.slice(1) : undefined) });

const STATE_CHIP = {
  live: { cls: "live", text: "Live now" },
  draft: { cls: "", text: "Draft" },
  sent: { cls: "ok", text: "Sent to CRM" },
  not_sent: { cls: "warn", text: "Not sent" },
};

/** "Summit · Northwind · Renewal 2027". When Twenty could not be read: "Summit · deal". Unlinked boards say so only when CRM is on. */
export function linkText(b, crm) {
  if (!b.link) return crm ? "No CRM link" : "";
  const ws = WS_NAME[b.link.workspace] || b.link.workspace;
  if (b.names === "ok") {
    const parts = [ws, b.company, b.deal && b.deal !== b.company ? b.deal : ""].filter(Boolean);
    return parts.length > 1 ? parts.join(" · ") : `${ws} · ${b.link.kind}`;
  }
  return `${ws} · ${b.link.kind}`;
}

export const dayLabel = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");

/** "10 Nov 2026 · 45 min", "10 Nov 2026", or "No meeting yet". */
export function meetingText(b) {
  if (!b.last_meeting) return "No meeting yet";
  return `${dayLabel(b.last_meeting)}${b.length_min ? ` · ${b.length_min} min` : ""}`;
}

/** The chips a row shows. Without CRM there is no Sent or Not sent, only Live now and Draft. */
export function statusChip(b, crm) {
  if (!crm && (b.state === "sent" || b.state === "not_sent")) return null;
  return STATE_CHIP[b.state] || null;
}

export const stateWord = { done: "covered", active: "in progress", open: "open" };

export function rowHtml(b, { crm, lang }) {
  const chip = statusChip(b, crm);
  const link = linkText(b, crm);
  const segs = b.coverage.topics.map((t) => `<i class="mseg ${esc(t.state)}" title="${esc(t.title)}: ${esc(stateWord[t.state] || t.state)}"></i>`).join("");
  const next = b.next_step ? `<p class="br-next"><b>Next</b> ${esc(b.next_step.text || "Date only")}${b.next_step.date ? ` <span class="num">by ${esc(dayLabel(b.next_step.date))}</span>` : ""}</p>` : "";
  const label = `${b.alias}. ${link}. ${meetingText(b)}. ${b.coverage.covered} of ${b.coverage.total} topics covered.${chip ? ` ${chip.text}.` : ""}`;
  return `<a class="board-row" role="listitem" href="#/b/${esc(b.id)}" aria-label="${esc(label)}">
    <div class="br-main"><strong>${esc(b.alias)}</strong>${link ? `<p class="br-link${b.link ? "" : " none"}">${esc(link)}</p>` : ""}</div>
    <div class="br-when"><span class="num">${esc(meetingText(b))}</span><span class="blang">${esc(lang || "")}</span></div>
    <div class="br-bar" role="img" aria-label="ValueSelling coverage, ${b.coverage.covered} of ${b.coverage.total} topics">${segs}</div>
    <div class="br-chips">${chip ? `<span class="pill ${chip.cls}">${esc(chip.text)}</span>` : ""}${b.coverage.gaps && b.held ? '<span class="pill gaps">Gaps</span>' : ""}</div>
    ${next}
  </a>`;
}

/** f: { ws: "" | workspace, q: string, notSent: boolean, gaps: boolean }. Gaps only count on a board that has been held. */
export function filterRows(rows, f) {
  const q = (f.q || "").trim().toLowerCase();
  return rows.filter((b) => {
    if (f.ws && b.link?.workspace !== f.ws) return false;
    if (q && !`${b.alias} ${b.company || ""} ${b.deal || ""}`.toLowerCase().includes(q)) return false;
    if (f.notSent && b.state !== "not_sent") return false;
    if (f.gaps && !(b.coverage.gaps && b.held)) return false;
    return true;
  });
}
