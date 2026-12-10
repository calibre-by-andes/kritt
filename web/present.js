// /case/:ws/:deal/present?m=:meeting (the seller's second screen) and /w/:token (the read-only snapshot).
// Draws the projected case and nothing else. No buttons: the room reads, the seller drives from the live screen.
// The live window follows the server through one event stream; a snapshot is fetched once.
import { presentHtml, closedHtml, applyBrand } from "/present-view.js";

const root = document.querySelector("#present");
const parts = location.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
let lastMarkup = "";

function draw(view) {
  if (!view) {
    root.innerHTML = closedHtml();
    return;
  }
  document.documentElement.lang = view.language || "en";
  applyBrand(document, view);
  document.body.classList.toggle("pr-off", Boolean(view.blank));
  const html = presentHtml(view);
  if (html !== lastMarkup) {
    lastMarkup = html;
    root.innerHTML = html;
  }
}

async function snapshot(token) {
  const res = await fetch(`/api/case-share/${encodeURIComponent(token)}`);
  draw(res.ok ? await res.json() : null);
}

async function live(meeting) {
  const res = await fetch(`/api/live/${encodeURIComponent(meeting)}/present`, { credentials: "same-origin" });
  if (res.status === 401) {
    root.innerHTML = '<h1>Sign in to Kritt in this browser, then reload this window.</h1>';
    return;
  }
  if (!res.ok) return draw(null);
  const first = (await res.json()).view;
  draw(first);
  const events = new EventSource(`/api/live/${encodeURIComponent(meeting)}/present/events`);
  events.addEventListener("present", (e) => draw(JSON.parse(e.data)));
}

if (parts[0] === "w" && parts[1]) snapshot(parts[1]);
else live(new URLSearchParams(location.search).get("m") || "");
