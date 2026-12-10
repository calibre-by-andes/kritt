// /rota: one block per bot with its purpose, its routines by weekday (planned / completed), results totals for the week and the month that
// link to the deals and prep behind them, and the proposals, escalations and overdue post-its that need a person. The page is the seller's;
// a bot token reads the rota API for the workspaces it is bound to, without the proposals.
import { esc, api, requireSeller, pickWorkspace, topbar, WS_LABEL } from "/deals-util.js";
import { REPORTED_ROWS, RESULT_ROWS, STATE_LABEL, WEEKDAYS, addDaysIso, cellText, dayLabel, linkLabel, marks } from "/rota-model.js";

const app = document.querySelector("#app");
const st = { list: [], ws: "", week: "", data: null, names: new Map(), error: "" };

async function main() {
  const me = await requireSeller();
  if (!me) return;
  st.list = me.adapters.crm;
  st.ws = pickWorkspace(st.list);
  await load();
}

function shell(inner) {
  app.innerHTML = `${topbar("rota", st.ws, st.list)}${inner}`;
}

async function load() {
  try {
    st.data = await api(`/api/rota${st.week ? `?week=${st.week}` : ""}`);
    st.error = "";
  } catch (error) {
    st.error = error.message;
  }
  window.kritt?.setContext({ page: "rota", workspace: st.ws });
  draw();
  if (!st.error) loadNames();
}

/** Deal names for the links, read from the boards Kritt already caches. The page works without them. */
async function loadNames() {
  const used = new Set();
  for (const b of st.data.bots) for (const w of ["week", "month"]) for (const [k] of RESULT_ROWS) for (const l of b.results[w][k].links) if (l.ws) used.add(l.ws);
  let got = false;
  for (const ws of used) {
    try {
      for (const d of (await api(`/api/crm/${ws}/deals`)).deals) st.names.set(d.id, d.name);
      got = true;
    } catch { /* a workspace that is off or slow just shows ids */ }
  }
  if (got) draw();
}

const links = (list) => (list.length ? `<details><summary>Show the ${list.length === 1 ? "link" : `${list.length} links`}</summary><div class="links">${list.map((l) => `<a href="${esc(l.href)}">${esc(linkLabel(l, st.names))}</a>`).join("")}</div></details>` : "");

function cell(c, today) {
  if (!c) return `<td class="cell empty" aria-label="Not planned"></td>`;
  const m = marks(c).map((x) => `<span class="${x.kind}">${x.n} ${x.label}</span>`).join(" · ");
  return `<td class="cell st-${c.state}"><b>${esc(cellText(c))}</b><span class="cstate">${esc(STATE_LABEL[c.state])}</span>${m ? `<span class="marks">${m}</span>` : ""}</td>`;
}

function routineRows(bot, d) {
  if (!bot.routines.length) return `<div class="empty-state"><h3>No routines in this lane</h3><p>Add routines to the lane to plan the week.</p><p class="actions"><a class="btn-p" href="/mandate?ws=${esc(st.ws)}">Edit the lane</a></p></div>`;
  const head = d.week.days.map((x) => `<th scope="col"${x.date === d.today ? ' class="today" aria-current="date"' : ""}>${WEEKDAYS[x.weekday - 1]}<small>${esc(dayLabel(x.date))}</small></th>`).join("");
  const rows = bot.routines.map((r) => `<tr><th scope="row">${esc(r.label || r.kind.replace("_", " "))}<span class="src">${esc(r.kind.replace("_", " "))} · ${r.source === "observed" ? "observed by Kritt" : "reported by the bot"} · ${r.target} per ${r.period}${r.cap ? `, cap ${r.cap}` : ""}</span></th>${r.cells.map((c) => cell(c, d.today)).join("")}<td class="cell${r.week.over_cap ? " st-over_cap" : ""}"><b>${r.week.done} / ${r.week.planned}</b>${r.week.over_cap ? '<span class="cstate">over weekly cap</span>' : ""}${r.week.unverified ? `<span class="marks"><span class="unverified">${r.week.unverified} unverified</span></span>` : ""}</td></tr>`).join("");
  return `<div class="rtable-wrap"><table class="rtable"><thead><tr><th scope="col">Routine</th>${head}<th scope="col">Week</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function resultsBlock(title, r) {
  const rows = RESULT_ROWS.map(([k, label]) => `<div><dt>${label}</dt><dd>${r[k].count}</dd>${links(r[k].links)}</div>`).join("");
  const rep = REPORTED_ROWS.map(([k, label]) => `<div><dt>${label} <span class="hint">reported</span></dt><dd>${r[k].reported}${r[k].unverified ? ` <span class="hint">+ ${r[k].unverified} unverified</span>` : ""}</dd>${links(r[k].links)}</div>`).join("");
  return `<div><h3>${title} <span class="hint">${esc(dayLabel(r.from))} to ${esc(dayLabel(r.to))}</span></h3><dl>${rows}${rep}</dl></div>`;
}

function botBlock(bot, d) {
  return `<section class="rbot" aria-label="${esc(bot.bot.name)}"><header><h2>${esc(bot.bot.name)} <span class="chip neutral num">Lane v${bot.lane.version}</span></h2>
    <p>${bot.lane.purpose ? esc(bot.lane.purpose) : `<span class="hint">No purpose written yet. <a href="/mandate?ws=${esc(st.ws)}">Write the lane</a>.</span>`}</p></header>
    ${routineRows(bot, d)}
    <div class="rres">${resultsBlock("This week", bot.results.week)}${resultsBlock("This month", bot.results.month)}</div></section>`;
}

function attention(d) {
  const groups = d.bots.filter((b) => b.escalations.length || b.overdue.length);
  const props = d.proposals || [];
  const research = d.research_requests || [];
  const item = (e) => `<li><span class="t">${esc(e.text)}</span>${e.due ? `<span class="chip ${e.overdue ? "contradicted" : "neutral"} num">${e.overdue ? "overdue " : "due "}${esc(dayLabel(e.due))}</span>` : ""}<a href="${esc(e.href)}">Open the deal</a></li>`;
  if (!groups.length && !props.length && !research.length) return `<section class="attn"><h2>Needs a person</h2><p class="hint">No proposals waiting, no open [Owner] escalations and no overdue post-its.</p></section>`;
  const waiting = props.length ? `<div><h3>Proposals waiting for you <span class="chip neutral num">${props.length}</span></h3><ul>${props.map((p) => `<li><span class="t">${esc(p.bot.name)}: ${p.kind === "lane" ? "lane" : `floor suggestion${p.workspace ? ` for ${esc(p.workspace)}` : ""}`}${p.reason ? ` · ${esc(p.reason)}` : ""}</span><a href="${esc(p.href)}">Review and lock</a></li>`).join("")}</ul></div>` : "";
  const pendingResearch=research.length?`<div><h3>Research requests</h3><ul>${research.map(r=>`<li><span class="t">A research request awaits approval</span><a href="/case/${encodeURIComponent(r.workspace)}/${encodeURIComponent(r.deal_id)}#signals">Review the request</a></li>`).join("")}</ul></div>`:"";
  return `<section class="attn"><h2>Needs a person</h2>${waiting}${pendingResearch}${groups.map((b) => `<div><h3>${esc(b.bot.name)}</h3>${b.escalations.length ? `<p class="hint">Open [Owner] escalations</p><ul>${b.escalations.map(item).join("")}</ul>` : ""}${b.overdue.length ? `<p class="hint">Overdue post-its</p><ul>${b.overdue.map(item).join("")}</ul>` : ""}</div>`).join("")}</section>`;
}

function draw() {
  if (st.error) return shell(`<p class="error pad" role="alert">${esc(st.error)}</p>`);
  const d = st.data;
  const nav = `<div class="weeknav"><button type="button" class="btn" id="prev">Previous week</button><button type="button" class="btn" id="now"${st.week ? "" : " disabled"}>This week</button><button type="button" class="btn" id="next">Next week</button><span class="hint num">${esc(dayLabel(d.week.start))} to ${esc(dayLabel(d.week.end))}</span></div>`;
  const body = d.bots.length
    ? d.bots.map((b) => botBlock(b, d)).join("")
    : `<div class="empty-state"><h2>No bot yet</h2><p>A bot is a named identity with a lane and a token. Make one to plan its week here.</p><p class="actions"><a class="btn-p" href="/mandate?ws=${esc(st.ws)}">Make a bot</a></p></div>`;
  shell(`<header class="ph"><div class="ph-row"><h1>Rota</h1><div class="chips"><span class="chip neutral">${esc(WS_LABEL[st.ws] || st.ws)}</span></div><div class="ph-actions"><a class="btn" href="/mandate?ws=${esc(st.ws)}">Mandate and bots</a></div></div>
    <p class="ph-sub hint">Planned against completed, by weekday. Completed work is observed by Kritt or reported by the bot with references; a report without references is unverified and does not count toward a target.</p></header>
    <main class="rota">${nav}<p class="legend"><span>on target</span><span>short</span><span>missed</span><span>over cap</span><span>today: not finished</span></p>${body}${attention(d)}</main>`);
  app.querySelector("#prev")?.addEventListener("click", () => go(-7));
  app.querySelector("#next")?.addEventListener("click", () => go(7));
  app.querySelector("#now")?.addEventListener("click", () => { st.week = ""; load(); });
}

function go(days) {
  st.week = addDaysIso(st.data.week.start, days);
  load();
}

main();
