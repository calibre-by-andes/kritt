// The Business case tab: scores, Tackle next meeting, the executive summary, the engagement plan, fix picture and value, power and plan,
// next steps and the What we sell picker. Everything here is read-only except the offering picker (wired in case.js).
import { esc, dayText } from "/deals-util.js";
import { pickerHtml } from "/offerings-picker.js";
import { nextStepsHtml } from "/case-deal.js";
import { DEAL_LEVELS, FLAVOUR_WORD, ROW_DETAIL, engagementRows, itemText, kpiText, levelCounts, nextList, rowItems, scoreStrip, sourceId, sourceKind, speakerText, statusChip, tree } from "/case-view.js";

const dateText = (iso) => (iso ? dayText(iso.slice(0, 10)) : "");
const chip = statusChip;

// ---------- items: status, who said it, quote, source ----------

function sourceHtml(d, s) {
  const url = d.urls[sourceId(s)];
  const who = s.speaker_unknown ? "Speaker unknown" : speakerText(s);
  const label = `${sourceKind(s)}${s.label ? `: ${s.label}` : ""}${s.date ? `, ${dateText(s.date)}` : ""}`;
  const link = url ? `<a href="${esc(url)}"${url.startsWith("http") ? ' target="_blank" rel="noopener"' : ""}>${esc(label)}</a>` : esc(label);
  return `<li>${who ? `<span class="who">${esc(who)}${s.date ? `, ${esc(dateText(s.date))}` : ""}:</span> ` : ""}${s.quote ? `<blockquote>${esc(s.quote)}</blockquote>` : ""}<span class="src">${link}</span></li>`;
}

function evidenceHtml(d, item) {
  const when = item.last_confirmed_at ? `<span class="hint">Last confirmed ${esc(dateText(item.last_confirmed_at))}</span>` : "";
  const c = item.contradiction;
  const contra = c
    ? `<p class="contra"><b>${c.speaker?.name ? `${esc(c.speaker.name)} disagrees` : "Newer"}:</b> ${esc(c.text)}</p><ul class="srcs">${sourceHtml(d, { meeting_board_id: c.meeting_board_id, quote: c.quote, date: c.date, speaker: c.speaker, label: (d.meetings.find((m) => m.board_id === c.meeting_board_id) || {}).name })}</ul>`
    : "";
  return `${contra}${item.sources.length ? `<ul class="srcs">${item.sources.map((s) => sourceHtml(d, s)).join("")}</ul>` : ""}${when}`;
}

function itemHtml(d, item, text = itemText(item)) {
  return `<li class="it ${esc(item.status)}">${chip(item.status)}<div><p class="tx">${esc(text)}</p>${evidenceHtml(d, item)}</div></li>`;
}

function rowHtml(d, bc, row) {
  const items = rowItems(bc, row).filter((i) => i.status !== "unknown");
  const body = items.length ? `<ul class="its">${items.map((i) => itemHtml(d, i)).join("")}</ul>` : `<p class="open">${chip("unknown")} <span class="hint">Nothing known yet</span></p>`;
  return `<div class="brow"><h4>${esc(row.label)}</h4>${body}</div>`;
}

const countsText = (c) => [c.confirmed && `${c.confirmed} confirmed`, c.hypothesis && `${c.hypothesis} hypothesis`, c.contradicted && `${c.contradicted} contradicted`, c.open && `${c.open} open`].filter(Boolean).join(" · ");

// ---------- executive summary: the tree ----------

function kpiLine(k) {
  const t = kpiText(k);
  return t ? `<span class="kpi">KPI ${esc(t)}</span>` : "";
}

function summaryRow(d, r) {
  const ch = r.challenge;
  const ini = r.initiative;
  const ms = ini.milestone && (ini.milestone.text || ini.milestone.date) ? `${ini.milestone.text}${ini.milestone.date ? ` (${dateText(ini.milestone.date)})` : ""}` : "";
  const meta = [ini.owner && `Owner ${ini.owner}`, ini.timeline && `Timeline ${ini.timeline}`].filter(Boolean).join(" · ");
  const challenge = ch.status !== "unknown"
    ? `<div class="side"><h5>Challenge ${chip(ch.status)}</h5><p class="tx">${esc(ch.text)}</p>${kpiLine(ch.kpi)}${ch.consequence_of_inaction ? `<p class="hint">If nothing changes: ${esc(ch.consequence_of_inaction)}</p>` : ""}${evidenceHtml(d, ch)}</div>`
    : `<div class="side"><h5>Challenge ${chip("unknown")}</h5><p class="hint">Unknown so far. No challenge, no initiative.</p></div>`;
  const initiative = ini.status !== "unknown"
    ? `<div class="side"><h5>Client initiative ${chip(ini.status)}</h5><p class="tx">${esc(ini.name)}</p>${kpiLine(ini.kpi)}${ms ? `<p class="hint">Milestone: ${esc(ms)}</p>` : ""}${meta ? `<p class="hint">${esc(meta)}</p>` : ""}${evidenceHtml(d, ini)}</div>`
    : `<div class="side"><h5>Client initiative ${chip("unknown")}</h5><p class="hint">Unknown so far. No initiative, no challenge.</p></div>`;
  return `<li class="coin">${challenge}${initiative}</li>`;
}

function summaryHtml(d, bc) {
  const ob = bc.corporate_objective;
  const objective = ob.status !== "unknown"
    ? `<div class="obj ${esc(ob.status)}">${chip(ob.status)}<div><p class="tx">${esc(ob.text)}</p><p class="hint">Owned by the CEO${ob.flavour ? ` · ${esc(FLAVOUR_WORD[ob.flavour])}` : ""} ${kpiLine(ob.kpi)}</p>${evidenceHtml(d, ob)}</div></div>`
    : `<div class="obj unknown">${chip("unknown")}<p class="hint">The corporate objective is not known yet: the top metric the company reports to investors.</p></div>`;
  const groups = tree(bc)
    .map(({ mcp, rows }) => {
      const head = mcp
        ? `<h3>${esc(mcp.name)} ${chip(mcp.status)}</h3><p class="hint">${mcp.owner_lob ? `Owned by ${esc(mcp.owner_lob)} ` : ""}${kpiLine(mcp.kpi)}</p>${evidenceHtml(d, mcp)}`
        : '<h3>Priority not known yet</h3><p class="hint">These rows are not tied to a priority yet.</p>';
      return `<li class="mcp">${head}${rows.length ? `<ul class="coins">${rows.map((r) => summaryRow(d, r)).join("")}</ul>` : '<p class="hint">No challenge or initiative yet under this priority.</p>'}</li>`;
    })
    .join("");
  return `<section class="level" id="lv-summary"><h2>Executive summary</h2>${objective}${groups ? `<ul class="mcps">${groups}</ul>` : '<p class="open">No mission-critical priority is known yet.</p>'}</section>`;
}

// ---------- engagement plan: the slide ----------

function cell(d, item, text) {
  return item.status === "unknown" ? `<span class="hint">Unknown so far</span>` : `<p class="tx">${esc(text)}</p>${chip(item.status)}${evidenceHtml(d, item)}`;
}

function engagementHtml(d, bc) {
  const rows = engagementRows(bc)
    .map((e) => {
      const ini = e.initiative;
      const ch = e.challenge;
      const mid = `${ini.status !== "unknown" ? `<p class="tx"><b>${esc(ini.name)}</b></p>${chip(ini.status)}` : '<p class="hint">Initiative not known yet</p>'}
        ${ch.status !== "unknown" ? `<p class="tx">${esc(ch.text)}</p>${chip(ch.status)}` : '<p class="hint">Challenge not known yet</p>'}
        ${e.milestone ? `<p class="hint">Milestone: ${esc(e.milestone.text)}${e.milestone.date ? ` (${esc(dateText(e.milestone.date))})` : ""}</p>` : ""}`;
      return `<tr><td data-h="Most critical priority">${e.mcp ? `<b>${esc(e.mcp.name)}</b>${chip(e.mcp.status)}` : '<span class="hint">Unknown so far</span>'}</td>
        <td data-h="Client initiative and challenge">${mid}</td><td data-h="Our resource plan">${cell(d, e.plan, e.plan.text)}</td><td data-h="Anticipated ROI">${cell(d, e.roi, e.roi.text)}</td></tr>`;
    })
    .join("");
  return `<section class="level" id="lv-engagement"><h2>Engagement plan</h2>${rows
    ? `<div class="tablewrap"><table class="plan"><thead><tr><th>Most critical priority</th><th>Client initiative and challenge</th><th>Our resource plan</th><th>Anticipated ROI</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<p class="open">No challenge and initiative is known yet, so there is nothing to plan against.</p>'}</section>`;
}

// ---------- fix picture and value per row, then power and plan ----------

function detailHtml(d, bc) {
  const blocks = tree(bc).flatMap((g) => g.rows).map((r) => {
    const name = r.initiative.name || r.challenge.text || "Row";
    return `<div class="rowdetail"><h3>${esc(name)}</h3>${ROW_DETAIL.map((x) => rowHtml(d, r, x)).join("")}</div>`;
  });
  return `<section class="level" id="lv-fix"><h2>Fix picture and value <span class="hint">per initiative</span></h2>${blocks.join("") || '<p class="open">No initiative yet, so no fix picture or value.</p>'}</section>`;
}

function dealLevelHtml(d, bc, level) {
  return `<section class="level" id="lv-${esc(level.key)}"><h2>${esc(d.level_titles[level.key])} <span class="hint">${esc(countsText(levelCounts(bc, level)))}</span></h2>${level.rows.map((r) => rowHtml(d, bc, r)).join("")}</section>`;
}

function scoresHtml(bc) {
  return `<section class="qualif" aria-label="Qualification">${scoreStrip(bc.scores)}</section>`;
}

export function tackleHtml(d, bc) {
  const items = nextList(bc).map((t) => `<li><a class="lvlink" href="#${t.level === "power" || t.level === "plan" ? `lv-${esc(t.level)}` : t.level === "fix_picture" || t.level === "value" ? "lv-fix" : t.level === "engagement_plan" ? "lv-engagement" : "lv-summary"}">${esc(d.level_titles[t.level])}</a><p class="tx">${esc(t.text)}</p><p class="q">${esc(t.question)}</p></li>`).join("");
  return `<section class="tackle"><h2>Tackle next meeting</h2><ol>${items}</ol></section>`;
}


/** The whole tab. crm is the deal page data from Twenty (next steps, coverage), or null when Twenty did not answer. */
export function businessHtml(d, crm, emptyHtml) {
  const bc = d.business_case?.case;
  const picker = pickerHtml(d);
  if (!bc) return `${emptyHtml}${picker}${crm ? `<aside class="pad">${nextStepsHtml(crm)}</aside>` : ""}`;
  const levels = `${detailHtml(d, bc)}${DEAL_LEVELS.map((l) => dealLevelHtml(d, bc, l)).join("")}`;
  const side = crm ? `<aside>${nextStepsHtml(crm)}</aside>` : "";
  return `${scoresHtml(bc)}${tackleHtml(d, bc)}${picker}${summaryHtml(d, bc)}${engagementHtml(d, bc)}<div class="two"><div>${levels}</div>${side}</div>`;
}
