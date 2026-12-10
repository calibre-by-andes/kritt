// The People tab: one list of the people on this deal. The business case, the prep case's stakeholder model and the company's people
// in Twenty are merged by name, and each person shows where it was seen.
import { esc } from "/deals-util.js";
import { mergePeople } from "/case-tabs.js";
import { statusChip } from "/case-view.js";
import { noteWords, peopleLineHtml } from "/case-notes.js";
import { parsePeopleLine, parsePeopleLines, peopleLines } from "/case-people-model.js";

export { parsePeopleLines };

function personHtml(p, levelTitles) {
  const given = p.layers.length ? `Has given: ${esc(p.layers.map((l) => levelTitles[l] || l).join(", "))}` : "";
  const name = p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.name)}</a>` : esc(p.name);
  return `<li class="${esc(p.status || "")}"><div class="phead"><b>${name}</b>${p.title ? `<span class="hint">${esc(p.title)}</span>` : ""}${p.point_of_contact ? '<span class="chip">Point of contact</span>' : ""}${p.side ? `<span class="chip neutral">${p.side === "client" ? "Client side" : "Our side"}</span>` : ""}
    ${p.status ? statusChip(p.status) : ""}</div>
    ${p.roles.length ? `<span class="roles">${p.roles.map((r) => `<span class="chip">${esc(r)}</span>`).join("")}</span>` : ""}
    ${p.cares.length ? `<p class="care"><span class="hint">Cares about</span> ${esc(p.cares.join("; "))}</p>` : ""}
    ${p.objections.length ? `<p class="care"><span class="hint">Likely objections</span> ${esc(p.objections.join("; "))}</p>` : ""}
    ${p.notes.map((n) => `<p class="care"><b>${esc(n.topic)}</b> ${esc(n.note)}</p>`).join("")}
    ${given ? `<p class="hint">${given}</p>` : ""}
    <p class="srcline hint">Seen in: ${p.sources.map((s) => `<span class="chip neutral">${esc(s)}</span>`).join(" ")}${p.meetings ? ` <span class="num">${p.meetings} meeting${p.meetings === 1 ? "" : "s"}</span>` : p.sources.includes("Twenty") ? " not in a meeting note" : ""}</p></li>`;
}

const addPeopleHtml = (company) => `<details class="add-people"><summary class="btn">Add people to ${esc(company.name)}</summary>
  <form data-add-people><label for="add-people-text">One person per line: name, job title, email, LinkedIn, phone, city. Only the name is needed.</label>
  <textarea id="add-people-text" rows="4" placeholder="Andrea, AI partner, , , , Barcelona&#10;Ben Hall, &quot;VP, Sales&quot;, ben@example.com&#10;Cy Lee | CTO | cy@example.com&#10;Separate fields with commas (quote a field that holds a comma), tabs or |."></textarea>
  <p class="actions"><button type="submit" class="btn-p">Add to Twenty</button></p><p class="hint" role="status" data-add-people-status></p></form></details>`;

/** Send each line of the Add people box to Twenty, one after the other, and say what happened. */
export function wireAddPeople(root, { ws, companyId, done }) {
  const form = root.querySelector("[data-add-people]");
  if (!form) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const status = form.querySelector("[data-add-people-status]");
    const lines = peopleLines(form.querySelector("textarea").value);
    if (!lines.length) return void (status.textContent = "Write at least one name.");
    const button = form.querySelector("button");
    button.disabled = true;
    const said = [];
    const failed = [];
    for (const line of lines) {
      const p = parsePeopleLine(line);
      const name = `${p.first_name} ${p.last_name}`.trim();
      try {
        const r = await fetch(`/api/crm/${encodeURIComponent(ws)}/companies/${encodeURIComponent(companyId)}/people`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
        const body = await r.json().catch(() => ({}));
        said.push(r.ok ? `${name}: ${body.created ? "added" : "already there"}${body.warnings?.length ? ` (${body.warnings.join("; ")})` : ""}` : `${name}: ${body.error || "not added"}`);
        if (!r.ok) failed.push(line);
      } catch {
        said.push(`${name}: not added, try again`);
        failed.push(line);
      }
    }
    button.disabled = false;
    // The redraw replaces this form, so the status and the lines that failed are put on the new one.
    if (said.some((s) => /: added/.test(s))) await done();
    const now = root.querySelector("[data-add-people]") || form;
    if (failed.length) now.querySelector("textarea").value = failed.join("\n");
    now.querySelector("[data-add-people-status]").textContent = said.join(". ");
    if (failed.length) now.closest("details")?.setAttribute("open", "");
  });
}

/** sources: { bc: business case or null, prep: prep stakeholders or [], crm: deal page data or null }. company: the deal's Twenty company, for Add people. */
export function peopleTabHtml(levelTitles, { bc, prep, crm, ws = "", id = "", attendees = [], canEdit = false, canCredit = false, company = null }) {
  const people = mergePeople({ bcPeople: bc?.people || [], prepPeople: prep || [], crmPeople: crm?.people || [], attendees });
  const extra = (crm?.power_plan_notes || []).map((n) => `<li><b>${esc(n.topic)}</b> ${esc(n.label)}: ${esc(n.note)}</li>`).join("");
  const empty = `<div class="empty-state"><h3>No one named yet</h3><p>People appear here from the business case, the prep stakeholder model and the company in Twenty.</p><p class="actions"><button type="button" class="btn-p" data-add-meeting data-add-ws="${esc(ws)}" data-deal="${esc(id)}">Add a meeting</button><a class="btn" href="#prep">Add stakeholders in Prep</a></p></div>`;
  return `<section class="psec"><h2>People <span class="hint num">${people.length}</span></h2>
    ${people.length ? `<ul class="strip people2">${people.map((p) => personHtml(p, levelTitles)).join("")}</ul>` : empty}
    ${canEdit && company?.id ? addPeopleHtml(company) : ""}
    ${attendees.length || canEdit ? `${peopleLineHtml(noteWords(), attendees, "", { open: true, canEdit, canCredit })}` : ""}
    ${extra ? `<h3 class="sub">Power and plan notes</h3><ul class="plain">${extra}</ul>` : ""}</section>`;
}
