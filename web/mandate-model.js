// Pure helpers for /mandate: blank rows, the payloads the API expects, and the lines <-> list conversion. No DOM, so tests import it in Node.
export const linesOf = (text) => String(text ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
export const textOf = (list) => (list || []).join("\n");
export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const blankNo = () => ({ kind: "country", value: "", reason: "" });
export const blankRule = () => ({ text: "", reason: "" });
export const blankIntent = () => ({ line: "", example: "" });
export const blankStop = () => ({ name: "", until: "", reason: "" });
export const blankYes = () => ({ kind: "country", values: "" });
export const blankRoutine = () => ({ id: "", kind: "first_touch", label: "", target: 1, period: "day", days: [1, 2, 3, 4], cap: "" });

/** The floor as the page edits it (text fields), from the API's shape. */
export const floorState = (floor) => ({ ...structuredClone(floor),
  needs_owner:floor.allow_research_spend===true?floor.needs_owner:[...new Set([...floor.needs_owner,"research_spend"])],
  do_not_contact: floor.do_not_contact.map((s) => ({ ...s, until: s.until || "" })) });
export const floorPayload = (s) => ({
  intent: s.intent.filter((i) => i.line.trim()),
  no: s.no.filter((r) => r.value.trim()),
  walk_away: s.walk_away.filter((r) => r.text.trim()),
  needs_owner: s.needs_owner,
  ...(!s.needs_owner.includes("research_spend")?{allow_research_spend:true}:{}),
  do_not_contact: s.do_not_contact.filter((r) => r.name.trim()).map((r) => ({ ...r, until: r.until || null })),
});

export const laneState = (lane) => ({
  ...structuredClone(lane),
  yes: lane.yes.map((y) => ({ kind: y.kind, values: y.values.join(", ") })),
  tender: { criteria: lane.tender.criteria, max_value: lane.tender.max_value ?? "" },
  caps: { deals_per_day: lane.caps.deals_per_day ?? "" },
  max_stage: lane.max_stage || "",
  routines: lane.routines.map((r) => ({ ...r, cap: r.cap ?? "" })),
});
const numOrNull = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
export const lanePayload = (s) => ({
  workspaces: s.workspaces || [],
  ...(s.space_id ? { space_id: s.space_id } : {}),
  purpose: s.purpose,
  why: s.why,
  allowed_actions: s.allowed_actions,
  max_stage: s.max_stage || null,
  no: s.no.filter((r) => r.value.trim()),
  yes: s.yes.filter((y) => y.values.trim()).map((y) => ({ kind: y.kind, values: y.values.split(",").map((v) => v.trim()).filter(Boolean) })),
  walk_away: s.walk_away.filter((r) => r.text.trim()),
  needs_owner: s.needs_owner,
  tender: { criteria: s.tender.criteria, max_value: numOrNull(s.tender.max_value) },
  caps: { deals_per_day: numOrNull(s.caps.deals_per_day) },
  routines: s.routines.map((r) => ({ id: r.id, kind: r.kind, label: r.label, target: Number(r.target), period: r.period, days: r.days, cap: numOrNull(r.cap) })),
});

/** "Mon to Thu" for consecutive days, else the list. */
export function daysText(days) {
  const d = [...days].sort((a, b) => a - b);
  if (!d.length) return "";
  if (d.length > 2 && d.every((x, i) => i === 0 || x === d[i - 1] + 1)) return `${DAYS[d[0] - 1]} to ${DAYS[d[d.length - 1] - 1]}`;
  return d.map((x) => DAYS[x - 1]).join(", ");
}
