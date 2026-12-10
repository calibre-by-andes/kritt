// Prep Studio: pure helpers for the case editor (no DOM). The editor keeps one working copy of the case model;
// these functions read and change it by path, and convert between lists and the lines shown in a textarea.

export const POWERS = [
  ["decision_maker", "Decision maker"],
  ["sponsor", "Sponsor"],
  ["champion", "Champion"],
  ["influencer", "Influencer"],
  ["user", "User"],
  ["blocker", "Blocker"],
];
export const POWER_LABEL = Object.fromEntries(POWERS);
export const ASSET_KINDS = [
  ["demo", "Demo surface"],
  ["file", "File to show"],
  ["explainer", "Explainer"],
];
export const STATUSES = [
  ["have", "Confirmed"],
  ["ask", "Hypothesis"],
  ["missing", "Unknown"],
];
/** The six ValuePrompter boxes in ValueSelling order: [key in vp, label, is a list]. */
export const VP_BOXES = [
  ["business_issue", "Business issue", false],
  ["problems", "Problems", true],
  ["visionmatch", "VisionMatch", false],
  ["value", "Value", false],
  ["power", "Power", false],
  ["plan", "Plan", false],
];

/** The four Qualified Prospect factors in order: [key, label]. Scored 0 to 4. */
export const FACTORS = [
  ["visionmatch", "VisionMatch (fit)"],
  ["value", "Value"],
  ["power", "Power"],
  ["plan", "Plan"],
];
export const SCORE_WORDS = ["Nothing", "Guess", "Mentioned", "Confirmed", "Evidenced"];
const TIE_ORDER = ["power", "plan", "value", "visionmatch"];
/** Mirrors the server: the lowest scored factor; the current pick stands if it is still tied for lowest, else ties go power, plan, value, VisionMatch. */
export function resolveWeakest(scores, hint) {
  const scored = FACTORS.map(([k]) => k).filter((k) => typeof scores?.[k]?.score === "number");
  if (!scored.length) return "";
  const min = Math.min(...scored.map((k) => scores[k].score));
  const tied = scored.filter((k) => scores[k].score === min);
  return tied.find((k) => k === hint) || TIE_ORDER.find((k) => tied.includes(k));
}

export const linesToList = (text) => String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
export const listToLines = (list) => (Array.isArray(list) ? list : []).join("\n");

export function newStakeholder(existing) {
  const used = new Set((existing || []).map((s) => s.id));
  let n = (existing || []).length + 1;
  while (used.has(`s${n}`)) n++;
  return { id: `s${n}`, name: "", role: "", powers: ["influencer"], cares_about: [], visionmatch: "", value_business: [], value_personal: [], objections: [], how_they_talk: "", relationships: [], sources: [], vp: { business_issue: "", problems: [], visionmatch: "", value: "", power: "", plan: "" } };
}

/** Read obj at "stakeholders.0.vp.plan". */
export function getPath(obj, path) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** Set obj at the path. Throws on a path that does not exist, so a typo cannot create stray fields. */
export function setPath(obj, path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  const parent = keys.reduce((o, k) => (o == null ? undefined : o[k]), obj);
  if (parent == null || typeof parent !== "object" || !(last in parent)) throw new Error(`No field at ${path}`);
  parent[last] = value;
  return obj;
}

export const clone = (v) => JSON.parse(JSON.stringify(v));
export const sameModel = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** How many Qualified Prospect checks are open (not "have"). */
export const gapCount = (model) => (model?.checklist || []).filter((c) => c.status !== "have").length;

/** Group the checklist by topic for display: [{topic, rows:[{key,label,index}]}]. `meta` is the server's checklist key list. */
export function groupChecklist(model, meta) {
  const groups = [];
  (model?.checklist || []).forEach((row, index) => {
    const m = meta.find((x) => x.key === row.key);
    if (!m) return;
    let g = groups.find((x) => x.topic === m.topic);
    if (!g) groups.push((g = { topic: m.topic, rows: [] }));
    g.rows.push({ key: row.key, label: m.label, index });
  });
  return groups;
}

export const fmtBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
export const fmtChars = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
export const whenText = (iso) => (iso ? new Date(iso).toLocaleString("en", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
export const WHO = { model: "Model", mock: "Offline build", seller: "You" };
export const whoText = (by) => WHO[by] || (by ? `Model ${by}` : "");

/** A blank model as the server would make one: all Qualified Prospect checks present and "Not heard". `meta` is the server's checklist key list. */
export function emptyModel(meta) {
  return {
    summary: "",
    goal: "",
    slot_min: null,
    our_attendees: [],
    their_attendees: [],
    stakeholders: [],
    checklist: (meta || []).map((m) => ({ key: m.key, status: "missing", note: "", question: "", source: "" })),
    scores: Object.fromEntries(FACTORS.map(([k]) => [k, { score: null, reason: "", source: "" }])),
    weakest: "",
    verdict: "",
    stop_conditions: [],
    verify_flags: [],
    hard_lines: [],
    assets: [],
  };
}
