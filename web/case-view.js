// Pure helpers for the Business case page: the tree, the engagement plan rows and how an item reads. No DOM, so tests import it in Node.
/** The one vocabulary for how sure we are of something. */
export const STATUS_WORD = { confirmed: "Confirmed", hypothesis: "Hypothesis", unknown: "Unknown", contradicted: "Contradicted" };
export const FACTORS = [["fit", "Fit"], ["value", "Value"], ["power", "Power"], ["plan", "Plan"]];
export const FLAVOUR_WORD = { revenue: "Revenue", profit: "Profit", quality_reliability: "Quality and reliability", regulation_compliance: "Regulation and compliance" };

/** The two levels that sit once for the deal, beside the tree. Each row is one place a level can hold an item; `list` rows hold several. */
export const DEAL_LEVELS = [
  { key: "power", rows: [
    { path: "power.decision_maker", label: "Decision maker" },
    { path: "power.budget_holder", label: "Budget holder" },
    { path: "power.influencers", label: "Influencers", list: true },
    { path: "power.blockers", label: "Blockers", list: true },
    { path: "power.how_they_buy", label: "How they buy" },
  ] },
  { key: "plan", rows: [
    { path: "plan.next_step", label: "Next step" },
    { path: "plan.mutual_plan", label: "Mutual plan", list: true },
    { path: "plan.decision_timeline", label: "Timeline to decision" },
  ] },
];
/** What a row of the tree holds besides its challenge and initiative: the fix picture and the value it serves. */
export const ROW_DETAIL = [
  { path: "fix_picture.must_do", label: "What a fix must do" },
  { path: "fix_picture.our_match", label: "How we match" },
  { path: "fix_picture.why_us", label: "Why us" },
  { path: "value.metrics", label: "Metrics, baseline to target", list: true },
  { path: "value.figure", label: "The figure" },
  { path: "value.personal_value", label: "Personal value", list: true },
];

export const pathGet = (obj, path) => path.split(".").reduce((o, k) => (o == null ? o : o[k]), obj);

/** A KPI as one line: metric, baseline to target, by when. Empty when nothing is set. */
export function kpiText(k) {
  if (!k || (!k.metric && !k.target)) return "";
  return [k.metric, k.baseline && k.target ? `${k.baseline} to ${k.target}` : k.target, k.by_when && `by ${k.by_when}`].filter(Boolean).join(", ");
}

/** One item as a line of text: metrics read name, baseline to target; personal value reads person, value; the next step adds owner and date. */
export function itemText(item) {
  if (!item) return "";
  if ("baseline" in item) return [item.name, item.baseline || item.target ? `${item.baseline || "?"} to ${item.target || "?"}` : ""].filter(Boolean).join(": ");
  if ("person" in item) return item.person ? `${item.person}: ${item.value}` : item.value;
  if ("owner" in item && "date" in item && item.text) return [item.text, item.owner && `owner ${item.owner}`, item.date && `by ${item.date}`].filter(Boolean).join(", ");
  if ("owner_lob" in item) return [item.name, item.owner_lob && `owned by ${item.owner_lob}`].filter(Boolean).join(", ");
  if ("milestone" in item) return item.name;
  return item.text || item.name || "";
}

/** The items a row holds. A list row with no items, or a single that is unknown, reads as one open row. */
export const rowItems = (bc, row) => {
  const v = pathGet(bc, row.path);
  return row.list ? (Array.isArray(v) ? v : []) : v ? [v] : [];
};

/** How many items a level holds per status, for a section header. */
export function levelCounts(bc, level) {
  const out = { confirmed: 0, hypothesis: 0, contradicted: 0, open: 0 };
  for (const row of level.rows) {
    const items = rowItems(bc, row).filter((i) => i.status !== "unknown");
    if (!items.length) out.open += 1;
    for (const i of items) out[i.status] += 1;
  }
  return out;
}

/** Priorities with the rows under each. Rows whose priority is not known sit last under a null priority. */
export function tree(bc) {
  const groups = bc.mission_critical_priorities.map((mcp) => ({ mcp, rows: bc.rows.filter((r) => r.mcp_id === mcp.id) }));
  const loose = bc.rows.filter((r) => !bc.mission_critical_priorities.some((m) => m.id === r.mcp_id));
  return loose.length ? [...groups, { mcp: null, rows: loose }] : groups;
}

/** One line of the engagement plan: the slide's four columns. */
export function engagementRows(bc) {
  const out = [];
  for (const g of tree(bc)) {
    for (const r of g.rows) {
      out.push({
        mcp: g.mcp,
        row: r,
        initiative: r.initiative,
        challenge: r.challenge,
        milestone: r.initiative.milestone && (r.initiative.milestone.text || r.initiative.milestone.date) ? r.initiative.milestone : null,
        plan: r.our_resource_plan,
        roi: r.anticipated_roi,
      });
    }
  }
  return out;
}

export const sourceKind = (s) => (s.case_note_id ? "Note" : s.meeting_board_id ? "Meeting" : s.prep_case_id ? "Prep" : "Twenty note");
export const sourceId = (s) => s.case_note_id || s.meeting_board_id || s.prep_case_id || s.twenty_note_id;
/** "Name, Title" of who said it, or "". */
export const speakerText = (s) => (s.speaker?.name ? `${s.speaker.name}${s.speaker.title ? `, ${s.speaker.title}` : ""}` : "");

// ---------- the one qualification component and the one "next" list ----------
const escape = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** The status chip: confirmed, hypothesis, unknown (or contradicted), in the s3 chip. */
export const statusChip = (status) => `<span class="chip ${escape(status)}">${escape(STATUS_WORD[status] || status)}</span>`;

/** Prep and rehearsal checklists say have, ask, missing. This is the same thing in the one vocabulary. */
export const CHECK_STATUS = { have: "confirmed", ask: "hypothesis", missing: "unknown" };

/** Four pips for a 0 to 4 value. */
export const pipsHtml = (v) => `<i class="pips" aria-hidden="true">${[1, 2, 3, 4].map((p) => `<u class="${v !== null && p <= v ? "on" : ""}"></u>`).join("")}</i>`;

/** A count of what is known out of what could be, as the shared status plus a 0 to 4 reading: all known confirmed, some a hypothesis, none unknown. */
export function coverageState(have, total) {
  const status = total > 0 && have >= total ? "confirmed" : have > 0 ? "hypothesis" : "unknown";
  return { status, value: total ? Math.round((have / total) * 4) : 0 };
}

/**
 * The score strip: fit, value, power, plan, each 0 to 4, the weakest marked. `scores` is { fit, value, power, plan, weakest } as the business case holds it
 * (a factor may be null for "not scored"). Without scores it says so, so a card never goes blank.
 */
export function scoreStrip(scores, { compact = false } = {}) {
  if (!scores) return `<div class="qstrip none" role="img" aria-label="No business case yet"><span class="hint">No business case yet</span></div>`;
  const cells = FACTORS.map(([k, name]) => {
    const v = typeof scores[k] === "number" ? Math.max(0, Math.min(4, Math.round(scores[k]))) : null;
    const weak = scores.weakest === k;
    return `<span class="qs${weak ? " weak" : ""}" title="${escape(name)}${v === null ? " not scored" : ` ${v} of 4`}${weak ? ", weakest" : ""}"><span class="qn">${escape(name)}</span><b class="num">${v === null ? "–" : v}</b>${pipsHtml(v)}${weak && !compact ? '<span class="chip warn">Weakest</span>' : ""}</span>`;
  }).join("");
  const label = FACTORS.map(([k, n]) => `${n} ${typeof scores[k] === "number" ? scores[k] : "not scored"}`).join(", ");
  return `<div class="qstrip${compact ? " compact" : ""}" role="img" aria-label="Qualification, 0 to 4: ${escape(label)}${scores.weakest ? `. Weakest: ${escape(FACTORS.find(([k]) => k === scores.weakest)?.[1] || scores.weakest)}` : ""}">${cells}</div>`;
}

/**
 * Tackle next meeting: the one list of open questions. The Business case tab, the live screen's "Still to ask", the practice coach and the
 * prep checklist all read it through here. Takes the business case (or its tackle_next list) and returns { level, text, question, item_id }.
 */
export function nextList(source, n = 5) {
  const list = Array.isArray(source) ? source : source?.tackle_next || [];
  return list.slice(0, n).map((t) => ({ level: t.level || "", text: t.text || "", question: t.question || "", item_id: t.item_id || "" }));
}

/** The questions as a plain ordered list, for every place that shows "what to ask next". */
export function nextListHtml(items, empty = "Nothing open that the case can name.") {
  if (!items.length) return `<p class="hint">${escape(empty)}</p>`;
  return `<ol class="tk">${items.map((t) => `<li><span class="tx">${escape(t.text)}</span><span class="q">${escape(t.question)}</span></li>`).join("")}</ol>`;
}
