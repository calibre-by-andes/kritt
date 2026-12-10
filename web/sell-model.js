// Pure helpers for the "What we sell" page: blank entries, list fields as one item per line, reorder, and the shape sent to the server.
// No DOM access, so tests can import it in Node.
export const LIMITS = { offerings: 20, alternatives: 15, objections: 30 };
export const OFFERING_LISTS = [
  ["problems_solved", "Problems it solves"],
  ["value", "Value"],
  ["why_us", "Why us: what only we bring"],
  ["proof_points", "Proof points"],
  ["discovery_questions", "Discovery questions"],
];

export const blankOffering = () => ({ id: "", name: "", what_it_is: "", for_whom: "", problems_solved: [], value: [], why_us: [], proof_points: [], discovery_questions: [] });
export const blankAlternative = () => ({ name: "", how_we_differ: "", when_they_win: "" });
export const blankObjection = () => ({ id: "", objection: "", behind_it: "", probe: "", answer: "", proof: [], offering_ids: [] });

/** A textarea's text as a list: one item per line, blanks dropped. */
export const linesOf = (text) => String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
/** A list as textarea text. */
export const textOf = (list) => (Array.isArray(list) ? list.join("\n") : "");

/** A copy of the list with item `i` moved by `d` places (-1 up, 1 down). Out of range leaves it as it is. */
export function move(list, i, d) {
  const j = i + d;
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return [...list];
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** An id for a new offering that no other offering uses. */
export function freshId(list, name, prefix = "item") {
  const base = String(name || prefix).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || prefix;
  const used = new Set(list.map((x) => x.id));
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** The profile as the server wants it: new offerings and objections get ids, and offering ids that no longer exist are dropped from objections. */
export function toPayload(state) {
  const offerings = [];
  for (const o of state.offerings) offerings.push({ ...o, id: o.id || freshId(offerings, o.name, "offering") });
  const have = new Set(offerings.map((o) => o.id));
  const objections = [];
  for (const o of state.objections) objections.push({ ...o, id: o.id || freshId(objections, o.objection, "objection"), offering_ids: o.offering_ids.filter((i) => have.has(i)) });
  return { company: state.company, one_liner: state.one_liner, offerings, alternatives: state.alternatives, objections, hard_lines: state.hard_lines };
}
