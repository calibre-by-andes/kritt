import { CLIENT, RTL, known } from "/i18n-client.js";
import { applyBrand, brandName } from "/present-view.js";

const root = document.querySelector("#client");
const token = location.pathname.split("/").filter(Boolean).pop();
let seen = new Set();

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

function render(view) {
  if (!view) {
    root.innerHTML = `<h1>${CLIENT.en.closed}</h1>`;
    return;
  }
  const lang = known(view.language) ? view.language : "en";
  const t = { ...CLIENT.en, ...CLIENT[lang] };
  document.documentElement.lang = lang;
  document.documentElement.dir = RTL.includes(lang) ? "rtl" : "ltr";
  // A board linked to a deal shows that workspace's branding; an unlinked board keeps today's look.
  applyBrand(document, view);
  const brand = brandName(view);
  const fresh = new Set();
  for (const section of view.sections || []) {
    for (const item of section.items) {
      if (!seen.has(item.id)) fresh.add(item.id);
    }
  }
  root.innerHTML = `
    <header>
      ${brand ? `<p class="wordmark">${esc(brand)}</p>` : ""}
      <p>${esc(t.heard)}</p>
      <h1>${esc(view.title)}</h1>
      ${view.paused ? `<p class="paused">${esc(t.paused)}</p>` : ""}
    </header>
    ${(view.sections || []).map((section) => `
      <section>
        <h2>${esc(section.heading)}</h2>
        ${section.items.map((item) => `
          <article class="${fresh.has(item.id) ? "fresh" : ""}">
            <p>${esc(item.text)}</p>
            ${(item.words || []).map((words) => `<q>${esc(words)}</q>`).join("")}
            <div class="choice">
              <button class="btn primary" data-yes="${esc(item.id)}">${esc(t.yes)}</button>
              <button class="btn" data-no="${esc(item.id)}">${esc(t.no)}</button>
            </div>
          </article>`).join("")}
      </section>`).join("") || `<p>${esc(t.none)}</p>`}
    <footer>${brand ? `<span class="brandname">${esc(brand)}</span> ` : ""}${esc(t.footer)}</footer>`;
  seen = new Set([...(view.sections || []).flatMap((section) => section.items.map((item) => item.id))]);
  for (const button of root.querySelectorAll("[data-yes]")) {
    button.onclick = () => feedback(button.dataset.yes, "yes");
  }
  for (const button of root.querySelectorAll("[data-no]")) {
    button.onclick = () => {
      const note = prompt(t.ask);
      feedback(button.dataset.no, "not_quite", note || "");
    };
  }
}

async function feedback(itemId, verdict, note) {
  const res = await fetch(`/api/share/${token}/feedback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item_id: itemId, verdict, note }),
  });
  if (res.ok) render(await res.json());
}

async function load() {
  const res = await fetch(`/api/share/${token}`);
  if (!res.ok) {
    render(null);
    return;
  }
  render(await res.json());
  const events = new EventSource(`/api/share/${token}/events`);
  events.addEventListener("view", (event) => render(JSON.parse(event.data)));
}

load();
