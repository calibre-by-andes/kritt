// The "Steps" list on the deal page: one line per step logged on the deal, newest first. Pure strings, no browser.
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const day = (ts) => {
  const d = typeof ts === "string" ? ts.slice(0, 10) : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";
};

/** A source is a link only when it starts with https://; anything else (a receipt id, a file path, a javascript: address) is plain text. */
export const sourceHtml = (source) => {
  const s = typeof source === "string" ? source : "";
  return s.startsWith("https://") ? `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer">Source</a>` : s ? `<span class="hint">${esc(s)}</span>` : "";
};

/** The section, or an empty string when the deal has no steps. Only decision events are steps: the relay never lets the agent write one, so a call or note that looks like a step stays out. Each line names the bot that wrote it. */
export function stepsHtml(events) {
  const steps = Array.isArray(events) ? events.filter((e) => e && e.kind === "decision") : [];
  if (!steps.length) return "";
  const rows = steps.map((e) => `<li class="step"><span class="when num">${esc(day(e.ts))}</span> <span class="what">${esc(e.summary)}</span>${e.by ? ` <span class="hint">${esc(e.by)}</span>` : ""} ${sourceHtml(e.source)}</li>`).join("");
  return `<h2 class="ds-h" id="steps-h">Steps</h2><ol class="steps" aria-labelledby="steps-h">${rows}</ol>`;
}
