// Shared by the board app (index.html): the one state object, the container, the API helper and the top bar.
import { topbar } from "/nav.js";
import { LANGS, nativeName, isLang } from "/i18n.js";

export const app = document.querySelector("#app");
export const state = {
  me: null,
  adapters: { llm: "mock", stt: "mock" },
  boards: [],
  board: null,
  source: null,
  ws: null,
  banner: "",
  modal: null,
  editing: false,
  glance: false,
  error: "",
  tokenOnce: "",
  station: null,
  /** Set by app.js: redraw the board. The CRM dialogs call it when they close. */
  rerender: () => {},
};

export const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

export async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  let body = opts.body;
  if (body && !(body instanceof ArrayBuffer) && !(body instanceof Blob) && !(body instanceof Uint8Array)) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(body);
  }
  const res = await fetch(path, { method: opts.method || "GET", headers, body, credentials: "same-origin" });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const failure = new Error(json?.error || res.statusText);
    failure.body = json;
    throw failure;
  }
  return json;
}

export function clock(ms) {
  const total = Math.max(0, Math.floor((ms || 0) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function ago(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** boot lives in app.js; the account screens call it after sign-in and sign-out. */
let bootFn = () => {};
export const setBoot = (fn) => { bootFn = fn; };
export const boot = () => bootFn();

/** "Auto (detected: Deutsch)", "Norsk (bokmål) + English", and so on. */
export function langLabel(board) {
  if (board.language === "auto") return board.detected_language ? `Auto (detected: ${nativeName(board.detected_language)})` : "Auto";
  const main = board.language === "mixed" ? "Norsk (bokmål) + English" : nativeName(isLang(board.language) ? board.language : "nb");
  return board.language2 ? `${main} + ${nativeName(board.language2)}` : main;
}
export const langOptions = (selected, extra = "") => extra + LANGS.map((l) => `<option value="${esc(l.code)}" ${l.code === selected ? "selected" : ""}>${esc(l.native)}</option>`).join("");

/** The shared top bar. Boards, Account and Admin do not use the CRM workspace switch, so it stays out of them. */
export function navBar(active) {
  const list = state.adapters?.crm || [];
  let ws = state.crm?.workspace || "";
  if (!ws && list.length) {
    try { ws = localStorage.getItem("kritt.deals.ws") || ""; } catch { /* storage can be blocked */ }
  }
  if (!list.includes(ws)) ws = list[0] || "";
  window.kritt?.setContext({ page: active, workspace: ws || undefined });
  return topbar(active, ws, list);
}

export const footer = () => `<p class="hint foot"><a href="/privacy">Privacy</a> · Questions: hello@example.com</p>`;
