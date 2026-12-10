// Shared by the deal board, the Case pages and the Add a meeting dialog. Seller-only pages: if the session is not a signed-in, approved,
// consented seller with a CRM workspace, they send the person back to the Kritt home page, which owns sign-in.
export const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
import { WS_LABEL, topbar, setNavUser, setNavProposals } from "/nav.js";
export { WS_LABEL, topbar };
export const STAGE_LABEL = { NEW: "New", SCREENING: "Screening", MEETING: "Meeting", PROPOSAL: "Proposal", CUSTOMER: "Customer", LOST: "Lost", WON: "Won" };
export const stageLabel = (s) => STAGE_LABEL[s] || String(s || "No stage").replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());

export async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  let body = opts.body;
  if (body !== undefined && !(body instanceof ArrayBuffer) && !(body instanceof Uint8Array)) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(body);
  }
  const res = await fetch(path, { method: opts.method || "GET", headers, body, credentials: "same-origin" });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const failure = new Error(json?.error || res.statusText);
    failure.status = res.status;
    failure.body = json;
    throw failure;
  }
  return json;
}

/** The signed-in seller and the workspaces switched on, or a redirect to the home page. */
export async function requireSeller() {
  let me = null;
  try {
    me = await api("/api/auth/me");
  } catch {
    /* fall through to the redirect */
  }
  const ok = me?.user && me.user.status === "active" && !me.user.consent_required && (me.adapters?.crm || []).length > 0;
  // A person held to the space wall who is in no space yet is not sent to the sign-in page: they are told why there is nothing to show.
  if (!ok && me?.user && me.user.status === "active" && !me.user.consent_required && me.user.scoped) {
    const { tr } = await import("/spaces-text.js");
    document.body.innerHTML = `<main style="max-width:560px;margin:15vh auto;padding:16px"><h1>Kritt</h1><p role="status">${esc(tr("notAddedYet"))}</p></main>`;
    return null;
  }
  if (!ok) {
    location.replace("/");
    return null;
  }
  setNavUser(me.user, me.pending_count);
  setNavProposals(me.proposal_count);
  // The share-target worker (web/sw.js) only receives a shared file; it answers no other request. Where there is no worker support nothing changes.
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  return me;
}

export function pickWorkspace(list) {
  const want = new URLSearchParams(location.search).get("ws");
  let saved = "";
  try {
    saved = localStorage.getItem("kritt.deals.ws") || "";
  } catch {
    /* storage can be blocked */
  }
  const ws = [want, saved].find((w) => w && list.includes(w)) || list[0];
  try {
    localStorage.setItem("kritt.deals.ws", ws);
  } catch {
    /* ignore */
  }
  return ws;
}

export function amountText(a) {
  if (!a) return "";
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: a.currency, maximumFractionDigits: 0 }).format(a.amount);
  } catch {
    return `${a.currency} ${Math.round(a.amount).toLocaleString("en")}`;
  }
}

export const dayText = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
export const daysTo = (iso, today) => (iso ? Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000) : null);
/** "late" when the close date is past, "soon" within 14 days, else "". */
export const closeClass = (iso, today) => {
  const d = daysTo(iso, today);
  return d === null ? "" : d < 0 ? "late" : d <= 14 ? "soon" : "";
};

