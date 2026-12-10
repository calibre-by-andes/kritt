// Pure helpers for the case tree on the Case page and the live screen. No DOM, no imports, so tests import it in Node.
// The document shape is src/case-tree.ts: nodes with parent_id (a node id, "unplaced" or null), people, links.
export const UNPLACED = "unplaced";
export const KINDS = ["objective", "priority", "initiative", "challenge", "stakeholder", "value", "fit"];
/** Keys of the TREE_RAW words (src/i18n-ui.ts): the plain name of each kind of item. */
export const KIND_KEY = { objective: "objective", priority: "priority", initiative: "initiative", challenge: "challenge", stakeholder: "who", value: "value", fit: "offer" };
/** Singular names for the detail panel and the Add form, as keys too. */
export const KIND_ONE = { objective: "objective", priority: "priority", initiative: "initiative", challenge: "challenge", stakeholder: "who", value: "value", fit: "offer" };
export const STATE_KEY = { confirmed: "confirmed", heard: "heard", contradicted: "changed" };
export const MARK_KEY = { confirmed: "markConfirmed", heard: "markHeard", contradicted: "markChanged" };
export const STATE_GLYPH = { confirmed: "✓", heard: "○", contradicted: "!" };
export const LINK_KEY = { depends_on: "dependsOn", same_root_cause: "sameRoot", same_owner: "sameOwner" };
export const LINK_KEY_BY = { depends_on: "dependsOnBy", same_root_cause: "sameRootBy", same_owner: "sameOwnerBy" };
export const LINK_TYPES = ["depends_on", "same_root_cause", "same_owner"];

const RANK = { objective: 0, priority: 1, initiative: 2, challenge: 3, stakeholder: 4, value: 4, fit: 4 };
export const isLeaf = (kind) => RANK[kind] === 4;

/** Mirrors canParent in src/case-tree.ts: branches go down the levels (levels may be skipped), leaves hang under any branch. */
export function canParent(parentKind, kind) {
  if (parentKind === null) return !isLeaf(kind);
  if (isLeaf(parentKind)) return false;
  return RANK[parentKind] < RANK[kind];
}

/** The words a box shows: a stakeholder shows the person's name, anything else its own text. */
export function nodeText(node, people = []) {
  if (node.kind === "stakeholder") return people.find((p) => p.id === node.person_id)?.name || node.text || "";
  return node.text || "";
}

/** The tree as nested views: roots, the bucket, and a map by id. Every view has children and the text to show. */
export function buildTree(tree) {
  const nodes = tree?.nodes || [];
  const people = tree?.people || [];
  const byId = new Map(nodes.map((n) => [n.id, { ...n, label: nodeText(n, people), children: [], depth: 0 }]));
  const roots = [];
  const bucket = [];
  for (const v of byId.values()) {
    if (v.parent_id === UNPLACED) bucket.push(v);
    else if (v.parent_id && byId.has(v.parent_id)) byId.get(v.parent_id).children.push(v);
    else roots.push(v);
  }
  const depth = (list, d) => list.forEach((v) => { v.depth = d; depth(v.children, d + 1); });
  depth(roots, 0);
  depth(bucket, 0);
  return { roots, bucket, byId, links: tree?.links || [], people };
}

/** Ids from a node up to the top, the node first. */
export function ancestorIds(model, id) {
  const out = [];
  let cur = model.byId.get(id);
  for (let guard = 0; cur && guard < 50; guard++) {
    out.push(cur.id);
    cur = cur.parent_id ? model.byId.get(cur.parent_id) : undefined;
  }
  return out;
}

/** Which branches start open. Case page: the top two levels. Live: the path to the branch being discussed, and the objective. */
export function openIds(model, { focus = null, depth = 2 } = {}) {
  const open = new Set();
  const fromFocus = focus && model.byId.has(focus);
  if (fromFocus) {
    for (const id of ancestorIds(model, focus)) open.add(id);
    for (const r of model.roots) if (r.kind === "objective") open.add(r.id);
    return open;
  }
  const walk = (list) => list.forEach((v) => { if (v.depth < depth && v.children.length) open.add(v.id); walk(v.children); });
  walk(model.roots);
  return open;
}

/** The nodes a reader can see, in order, given which branches are open: the order the arrow keys walk. */
export function visibleNodes(model, open) {
  const out = [];
  const walk = (list) => list.forEach((v) => { out.push(v); if (v.children.length && open.has(v.id)) walk(v.children); });
  walk(model.roots);
  if (model.bucket.length) walk(model.bucket);
  return out;
}

/** Where a node may go: the top (a branch kind), the bucket, or any node that may parent its kind and is not under it. */
export function validParents(model, id) {
  const node = model.byId.get(id);
  if (!node) return [];
  const under = new Set();
  const mark = (v) => { under.add(v.id); v.children.forEach(mark); };
  mark(node);
  const out = [];
  if (canParent(null, node.kind)) out.push({ id: null, kind: null, label: "" });
  for (const v of model.byId.values()) if (!under.has(v.id) && canParent(v.kind, node.kind) && v.parent_id !== UNPLACED) out.push({ id: v.id, kind: v.kind, label: v.label });
  out.push({ id: UNPLACED, kind: null, label: "" });
  return out;
}

/** Parents offered for a new item of a kind (nothing under the bucket, and the bucket itself last). */
export function parentsForKind(model, kind) {
  const out = [];
  if (canParent(null, kind)) out.push({ id: null, kind: null, label: "" });
  for (const v of model.byId.values()) if (canParent(v.kind, kind) && v.parent_id !== UNPLACED) out.push({ id: v.id, kind: v.kind, label: v.label });
  out.push({ id: UNPLACED, kind: null, label: "" });
  return out;
}

/** The links of one node, each seen from that node: the other end, and whether this node is the one pointing. */
export function linksOf(model, id) {
  return model.links.flatMap((l) => {
    const out = l.from === id;
    const other = model.byId.get(out ? l.to : l.from);
    return out || l.to === id ? [{ id: l.id, type: l.type, outgoing: out, other_id: other?.id || "", other_label: other?.label || "" }] : [];
  });
}

/** A time in ms as m:ss (h:mm:ss past an hour). Empty when there is none. */
export function timeText(ms) {
  if (typeof ms !== "number" || !(ms >= 0)) return "";
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const pad = (n) => String(n).padStart(2, "0");
  return m >= 60 ? `${Math.floor(m / 60)}:${pad(m % 60)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** Fills {name} placeholders, the way fill() in i18n.js does. */
export const fillText = (tpl, vars = {}) => String(tpl).replace(/\{(\w+)\}/g, (whole, key) => (key in vars ? String(vars[key]) : whole));

/** The report of a finished re-run in plain words. */
export function rerunText(t, result) {
  if (result && result.unchanged && !result.version) {
    const why = { no_meeting: t.whyNoMeeting, no_transcript: t.whyNoTranscript, no_client_lines: t.whyNoClient }[result.reason] || t.whyNothing;
    return fillText(t.rerunEmpty, { why });
  }
  if (!result || result.unchanged) return t.rerunNone;
  const r = result.report || {};
  if (!r.added && !r.moved && !r.removed) return t.rerunNone;
  return fillText(t.rerunDone, { added: r.added || 0, moved: r.moved || 0, unplaced: r.unplaced || 0 });
}

/** Evidence of one node as rows for the detail panel: who, when in the meeting, the quote, the meeting it came from. */
export function evidenceRows(node) {
  return (node.evidence || []).map((e) => ({
    quote: e.quote || "",
    speaker: e.speaker_unknown ? "" : e.speaker?.name || "",
    time: timeText(e.time_ms),
    // A note names itself in full ("Note · name · date"), so the date is not added again.
    date: e.case_note_id ? "" : e.date || "",
    label: e.label || "",
    source_id: e.meeting_board_id || e.prep_case_id || e.twenty_note_id || "",
    is_meeting: Boolean(e.meeting_board_id),
  }));
}
