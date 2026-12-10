/**
 * The business case as a tree (docs: DESIGN-meeting-tree-followups, section 1). model_version 2 of the stored document.
 *
 *   objective -> mission-critical priority -> initiative -> challenge -> leaves (stakeholder ref, value, our fit)
 *
 * Every node has a stable id, a parent, text in the client's words, a state (confirmed | heard | contradicted), evidence (quote, speaker,
 * time, source meeting), an optional owner and `placed_by`: "listener" or "seller". A node the seller created, moved, placed or edited
 * is the seller's, and the listener never moves or removes it. Typed links join any two nodes. A parent of UNPLACED is the bucket
 * "heard, not placed". A stakeholder is one person record in `people`; stakeholder leaves point at it with `person_id`.
 *
 * Power, plan, scores and the tackle list do not belong to a branch. They ride along unchanged in the document, in the old shape.
 *
 * Storage stays one JSON document per case version. `ensureTree` reads either shape: an old document converts on read (ids and every
 * confirmed item kept), so no migration script is needed. `toLegacy` gives every reader of the old shape (Present, the coach, the
 * exports, the bots) a compatibility view with the same ids. The old shape pairs one challenge with one initiative per row: the view
 * emits one row per challenge, repeating the initiative, and leaves unplaced nodes out.
 */
import { blankKpi, type Base, type BusinessCase, type Challenge, type Initiative, type Kpi, type Leaf, type Mcp, type Metric, type Objective, type PersonalValue, type Person, type Row, type Source, type Status } from "./business-case-model.ts";
import { nid } from "./ids.ts";
import { HttpError } from "./store.ts";

export const MODEL_VERSION = 2;
export const UNPLACED = "unplaced";

export const NODE_KINDS = ["objective", "priority", "initiative", "challenge", "stakeholder", "value", "fit"] as const;
export type NodeKind = (typeof NODE_KINDS)[number];
export const NODE_STATES = ["confirmed", "heard", "contradicted"] as const;
export type NodeState = (typeof NODE_STATES)[number];
export const LINK_TYPES = ["depends_on", "same_root_cause", "same_owner"] as const;
export type LinkType = (typeof LINK_TYPES)[number];
export const SLOTS = ["our_resource_plan", "must_do", "our_match", "why_us", "anticipated_roi", "figure", "metric", "personal_value"] as const;
export type SlotName = (typeof SLOTS)[number];
export type PlacedBy = "listener" | "seller";

export type Evidence = Source & { /** Milliseconds into the meeting, when the transcript line has a time. */ time_ms?: number };
export type TreeNode = {
  id: string;
  kind: NodeKind;
  /** A node id, UNPLACED (the bucket) or null (a root). */
  parent_id: string | null;
  text: string;
  state: NodeState;
  evidence: Evidence[];
  owner: string;
  placed_by: PlacedBy;
  /** A stakeholder leaf: the person record it points at. */
  person_id?: string;
  /** A value or fit leaf: which question of the old shape it answers. */
  slot?: SlotName;
  /** A value leaf: the number that moves. */
  measure?: { measure: string; from: string; to: string; by_when: string };
  last_confirmed_at?: string | null;
  contradiction?: Base["contradiction"];
  /** What only the old shape knew: kpi, flavour, owner_lob, milestone, timeline, consequence, the old row id. */
  extra?: Record<string, unknown>;
};
export type TreeLink = { id: string; from: string; to: string; type: LinkType; placed_by: PlacedBy };
export type CaseTreeDoc = {
  model_version: typeof MODEL_VERSION;
  nodes: TreeNode[];
  links: TreeLink[];
  people: Person[];
  power: BusinessCase["power"];
  plan: BusinessCase["plan"];
  scores: BusinessCase["scores"];
  tackle_next: BusinessCase["tackle_next"];
  /** Set on a version saved by the seller's own edits: the next edits fold into it. */
  manual?: boolean;
};

// ---------- small helpers ----------

const BRANCH_RANK: Record<NodeKind, number> = { objective: 0, priority: 1, initiative: 2, challenge: 3, stakeholder: 4, value: 4, fit: 4 };
export const isLeafKind = (k: NodeKind) => BRANCH_RANK[k] === 4;
const stateOf = (s: Status): NodeState | null => (s === "confirmed" ? "confirmed" : s === "contradicted" ? "contradicted" : s === "hypothesis" ? "heard" : null);
const statusOf = (s: NodeState): Status => (s === "heard" ? "hypothesis" : s);
const evKey = (e: Source) => `${e.meeting_board_id ?? e.prep_case_id ?? e.twenty_note_id ?? e.case_note_id}|${e.quote}`;
const clipText = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, n) : "");

export const isTreeDoc = (v: unknown): v is CaseTreeDoc => Boolean(v && typeof v === "object" && (v as { model_version?: unknown }).model_version === MODEL_VERSION && Array.isArray((v as { nodes?: unknown }).nodes));

/** May a node of `kind` hang under a parent of `parentKind`? Branches go down the levels (levels may be skipped); a leaf hangs under any branch. */
export function canParent(parentKind: NodeKind | null, kind: NodeKind): boolean {
  if (parentKind === null) return kind !== "stakeholder" && kind !== "value" && kind !== "fit";
  if (isLeafKind(parentKind)) return false;
  return BRANCH_RANK[parentKind] < BRANCH_RANK[kind];
}

export const nodeById = (doc: CaseTreeDoc, id: string) => doc.nodes.find((n) => n.id === id);
export const childrenOf = (doc: CaseTreeDoc, id: string | null) => doc.nodes.filter((n) => n.parent_id === id);

/** True when the node sits in the bucket "heard, not placed", directly or under a node that does. */
export function inBucket(doc: CaseTreeDoc, node: TreeNode): boolean {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  let cur: TreeNode | undefined = node;
  for (let guard = 0; cur && guard < 50; guard++) {
    if (cur.parent_id === UNPLACED) return true;
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return false;
}

/** The nearest ancestor (or the node itself) of a kind. */
function ancestor(byId: Map<string, TreeNode>, node: TreeNode | undefined, kind: NodeKind): TreeNode | undefined {
  let cur = node;
  for (let guard = 0; cur && guard < 50; guard++) {
    if (cur.kind === kind) return cur;
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return undefined;
}

// ---------- old shape to tree ----------

const blankAt = (id: string): Base => ({ id, status: "unknown", sources: [], last_confirmed_at: null });

function node(b: Base, kind: NodeKind, parent: string | null, text: string, extra: Partial<TreeNode> = {}): TreeNode | null {
  const state = stateOf(b.status);
  if (!state) return null;
  const n: TreeNode = { id: b.id, kind, parent_id: parent, text, state, evidence: b.sources.map((s) => ({ ...s })), owner: "", placed_by: "listener", last_confirmed_at: b.last_confirmed_at, ...extra };
  if (b.contradiction) n.contradiction = b.contradiction;
  return n;
}

/** A document of the old shape, as a tree. Ids, states, sources and every confirmed item are kept. */
export function fromLegacy(bc: BusinessCase): CaseTreeDoc {
  const nodes: TreeNode[] = [];
  const seen = new Set<string>();
  const add = (n: TreeNode | null): TreeNode | null => {
    if (!n || seen.has(n.id)) return null;
    seen.add(n.id);
    nodes.push(n);
    return n;
  };
  const ob = bc.corporate_objective;
  const objective = add(node(ob, "objective", null, ob.text, { extra: { flavour: ob.flavour, kpi: ob.kpi } }));
  const objId = objective?.id ?? null;
  const priorities = new Set<string>();
  for (const m of bc.mission_critical_priorities) if (add(node(m, "priority", objId, m.name, { extra: { owner_lob: m.owner_lob, kpi: m.kpi } }))) priorities.add(m.id);
  for (const r of bc.rows) {
    const home = priorities.has(r.mcp_id) ? r.mcp_id : objId;
    const ini = add(node(r.initiative, "initiative", home, r.initiative.name, { owner: r.initiative.owner, extra: { kpi: r.initiative.kpi, milestone: r.initiative.milestone, timeline: r.initiative.timeline, row_id: r.id } }));
    const ch = add(node(r.challenge, "challenge", ini?.id ?? home, r.challenge.text, { extra: { kpi: r.challenge.kpi, consequence_of_inaction: r.challenge.consequence_of_inaction, row_id: r.id } }));
    const under = ch?.id ?? ini?.id ?? home;
    const leaf = (b: Base, kind: "fit" | "value", slot: SlotName, text: string, more: Partial<TreeNode> = {}) => add(node(b, kind, under, text, { slot, ...more }));
    leaf(r.our_resource_plan, "fit", "our_resource_plan", r.our_resource_plan.text);
    leaf(r.anticipated_roi, "value", "anticipated_roi", r.anticipated_roi.text);
    leaf(r.fix_picture.must_do, "fit", "must_do", r.fix_picture.must_do.text);
    leaf(r.fix_picture.our_match, "fit", "our_match", r.fix_picture.our_match.text);
    leaf(r.fix_picture.why_us, "fit", "why_us", r.fix_picture.why_us.text);
    for (const m of r.value.metrics) leaf(m, "value", "metric", m.name, { measure: { measure: m.name, from: m.baseline, to: m.target, by_when: "" } });
    leaf(r.value.figure, "value", "figure", r.value.figure.text);
    for (const p of r.value.personal_value) leaf(p, "value", "personal_value", p.value, { extra: { person: p.person } });
  }
  return { model_version: MODEL_VERSION, nodes, links: [], people: bc.people, power: bc.power, plan: bc.plan, scores: bc.scores, tackle_next: bc.tackle_next };
}

// ---------- tree to old shape ----------

const baseOf = (n: TreeNode): Base => ({ id: n.id, status: statusOf(n.state), sources: n.evidence.map(({ time_ms: _t, ...s }) => s), last_confirmed_at: n.last_confirmed_at ?? null, ...(n.contradiction ? { contradiction: n.contradiction } : {}) });
const leafOf = (n: TreeNode): Leaf => ({ ...baseOf(n), text: n.text });
const kpiOf = (n: TreeNode | undefined): Kpi => ({ ...blankKpi(), ...((n?.extra?.kpi as Kpi | undefined) ?? {}) });
const better = (a: TreeNode, b: TreeNode) => (a.state !== "heard" ? a : b.state !== "heard" ? b : a);

/** The compatibility view: the old shape, derived. Same ids as the tree. Unplaced nodes and links are left out. */
export function toLegacy(doc: CaseTreeDoc): BusinessCase {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const placed = doc.nodes.filter((n) => !inBucket(doc, n));
  const kids = (id: string) => placed.filter((n) => n.parent_id === id);
  const obN = placed.find((n) => n.kind === "objective");
  const corporate_objective: Objective = obN
    ? { ...leafOf(obN), flavour: (obN.extra?.flavour as Objective["flavour"]) ?? "", kpi: kpiOf(obN) }
    : { ...blankAt("bi_objective"), text: "", flavour: "", kpi: blankKpi() };
  const mcps: Mcp[] = placed.filter((n) => n.kind === "priority").map((n) => ({ ...baseOf(n), name: n.text, owner_lob: String(n.extra?.owner_lob ?? ""), kpi: kpiOf(n) }));

  const rows: Row[] = [];
  const mcpOf = (n: TreeNode) => ancestor(byId, n, "priority")?.id ?? "";
  const buildRow = (rowId: string, mcp_id: string, ini: TreeNode | undefined, ch: TreeNode | undefined, leaves: TreeNode[]): Row => {
    const pick = (slot: SlotName) => leaves.filter((l) => l.slot === slot).reduce<TreeNode | undefined>((a, l) => (a ? better(a, l) : l), undefined);
    const single = (slot: SlotName, suffix: string): Leaf => {
      const l = pick(slot);
      return l ? leafOf(l) : { ...blankAt(`${rowId}_${suffix}`), text: "" };
    };
    const metrics: Metric[] = leaves.filter((l) => l.slot === "metric").map((l) => ({ ...baseOf(l), name: l.measure?.measure ?? l.text, baseline: l.measure?.from ?? "", target: l.measure?.to ?? "" }));
    const personal: PersonalValue[] = leaves.filter((l) => l.slot === "personal_value").map((l) => ({ ...baseOf(l), person: String(l.extra?.person ?? ""), value: l.text }));
    const challenge: Challenge = ch ? { ...baseOf(ch), text: ch.text, kpi: kpiOf(ch), consequence_of_inaction: String(ch.extra?.consequence_of_inaction ?? "") } : { ...blankAt(`${rowId}_ch`), text: "", kpi: blankKpi(), consequence_of_inaction: "" };
    const initiative: Initiative = ini
      ? { ...baseOf(ini), name: ini.text, kpi: kpiOf(ini), milestone: (ini.extra?.milestone as Initiative["milestone"]) ?? { text: "", date: "" }, owner: ini.owner, timeline: String(ini.extra?.timeline ?? "") }
      : { ...blankAt(`${rowId}_in`), name: "", kpi: blankKpi(), milestone: { text: "", date: "" }, owner: "", timeline: "" };
    return {
      id: rowId,
      mcp_id,
      challenge,
      initiative,
      our_resource_plan: single("our_resource_plan", "rp"),
      anticipated_roi: single("anticipated_roi", "roi"),
      fix_picture: { must_do: single("must_do", "md"), our_match: single("our_match", "om"), why_us: single("why_us", "wu") },
      value: { metrics, figure: single("figure", "fig"), personal_value: personal },
    };
  };
  const rowIdOf = (...ns: (TreeNode | undefined)[]) => {
    for (const n of ns) if (n && typeof n.extra?.row_id === "string") return n.extra.row_id as string;
    const n = ns.find(Boolean)!;
    return `row_${n.id}`;
  };
  const usedRows = new Set<string>();
  const pushRow = (row: Row) => {
    let id = row.id;
    while (usedRows.has(id)) id = `${id}_x`;
    usedRows.add(id);
    rows.push({ ...row, id });
  };
  const leavesOf = (id: string) => kids(id).filter((l) => isLeafKind(l.kind));
  for (const ini of placed.filter((n) => n.kind === "initiative")) {
    const chs = kids(ini.id).filter((c) => c.kind === "challenge");
    if (!chs.length) pushRow(buildRow(rowIdOf(ini), mcpOf(ini), ini, undefined, leavesOf(ini.id)));
    chs.forEach((ch, i) => pushRow(buildRow(i === 0 ? rowIdOf(ini, ch) : rowIdOf(ch), mcpOf(ini), ini, ch, [...leavesOf(ch.id), ...(i === 0 ? leavesOf(ini.id) : [])])));
  }
  // A challenge with no initiative above it: a row with a blank initiative.
  for (const ch of placed.filter((n) => n.kind === "challenge" && !ancestor(byId, n.parent_id ? byId.get(n.parent_id) : undefined, "initiative"))) pushRow(buildRow(rowIdOf(ch), mcpOf(ch), undefined, ch, leavesOf(ch.id)));
  return { corporate_objective, mission_critical_priorities: mcps, rows, power: doc.power, plan: doc.plan, scores: doc.scores, tackle_next: doc.tackle_next, people: doc.people };
}

// ---------- reading any stored document ----------

/** Whatever was stored, as a tree: a v2 document is repaired and returned, an old one converts. Never throws on a shape it knows. */
export function ensureTree(json: unknown): CaseTreeDoc {
  if (isTreeDoc(json)) {
    // `manual` belongs to the stored version, not to the tree: a copy never carries it forward.
    const { manual: _m, ...rest } = json;
    return repair({ ...rest, nodes: json.nodes.map((n) => ({ ...n })), links: Array.isArray(json.links) ? json.links.map((l) => ({ ...l })) : [] });
  }
  return fromLegacy(json as BusinessCase);
}

/** What readers of the old shape get from a stored document: an old one as it is, a v2 one as its compatibility view. */
export const legacyView = (json: unknown): BusinessCase => (isTreeDoc(json) ? toLegacy(ensureTree(json)) : (json as BusinessCase));

/**
 * Keeps a tree consistent: no duplicate ids, a missing parent goes to the bucket, a parent of the wrong kind goes to the bucket (unless
 * the seller put it there), priorities with no parent adopt the objective, links keep only nodes that exist.
 */
export function repair(doc: CaseTreeDoc): CaseTreeDoc {
  const seen = new Set<string>();
  doc.nodes = doc.nodes.filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true)));
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const objective = doc.nodes.find((n) => n.kind === "objective");
  for (const n of doc.nodes) {
    if (n.parent_id === UNPLACED) continue;
    if (n.parent_id === null) {
      if (n.kind === "priority" && objective) n.parent_id = objective.id;
      else if (n.kind === "stakeholder" || n.kind === "value" || n.kind === "fit") n.parent_id = UNPLACED;
      continue;
    }
    const p = byId.get(n.parent_id);
    if (!p || p.id === n.id || !canParent(p.kind, n.kind)) n.parent_id = n.kind === "priority" && objective ? objective.id : UNPLACED;
  }
  // A cycle (a node that is its own ancestor) goes to the bucket.
  for (const n of doc.nodes) {
    const trail = new Set<string>([n.id]);
    let cur = n.parent_id ? byId.get(n.parent_id) : undefined;
    while (cur) {
      if (trail.has(cur.id)) {
        n.parent_id = UNPLACED;
        break;
      }
      trail.add(cur.id);
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
  }
  const ids = new Set(doc.nodes.map((n) => n.id));
  const linkKeys = new Set<string>();
  doc.links = doc.links.filter((l) => {
    const key = `${l.from}|${l.to}|${l.type}`;
    if (!ids.has(l.from) || !ids.has(l.to) || l.from === l.to || linkKeys.has(key)) return false;
    linkKeys.add(key);
    return true;
  });
  return doc;
}

export const emptyTree = (legacy: BusinessCase): CaseTreeDoc => fromLegacy(legacy);

// ---------- the outline the listener reads ----------

const KIND_LABEL: Record<NodeKind, string> = { objective: "OBJECTIVE", priority: "PRIORITY", initiative: "INITIATIVE", challenge: "CHALLENGE", stakeholder: "WHO", value: "VALUE", fit: "FIT" };

/** The tree as indented text with ids, for a prompt. Long trees are cut: the bucket and the deepest leaves go first. */
export function outline(doc: CaseTreeDoc, maxLines = 160): string {
  const lines: string[] = [];
  const push = (n: TreeNode, depth: number) => {
    const person = n.kind === "stakeholder" ? doc.people.find((p) => p.id === n.person_id)?.name : "";
    lines.push(`${"  ".repeat(depth)}${n.id} ${KIND_LABEL[n.kind]} [${n.state}${n.placed_by === "seller" ? ", placed by seller" : ""}] ${clipText(person || n.text, 90)}${n.owner ? ` (owner ${n.owner})` : ""}`);
    for (const c of childrenOf(doc, n.id)) if (lines.length < maxLines) push(c, depth + 1);
  };
  for (const r of doc.nodes.filter((n) => n.parent_id === null)) push(r, 0);
  const bucket = childrenOf(doc, UNPLACED);
  if (bucket.length) {
    lines.push("HEARD, NOT PLACED:");
    for (const b of bucket) if (lines.length < maxLines) push(b, 1);
  }
  return lines.slice(0, maxLines).join("\n") || "(empty tree)";
}

// ---------- the changes a seller (or the listener) makes ----------

const need = (doc: CaseTreeDoc, id: unknown): TreeNode => {
  const n = typeof id === "string" ? nodeById(doc, id) : undefined;
  if (!n) throw new HttpError(404, "That item is not on the tree.");
  return n;
};

/** Moves a node under a new parent (or into the bucket). The kind rules hold. `by` marks who owns the placement from now on. */
export function moveNode(doc: CaseTreeDoc, id: string, parentId: string | null, by: PlacedBy): TreeNode {
  const n = need(doc, id);
  if (parentId === UNPLACED) {
    n.parent_id = UNPLACED;
    n.placed_by = by;
    return n;
  }
  if (parentId === null) {
    if (!canParent(null, n.kind)) throw new HttpError(400, "That kind of item needs a parent.");
    n.parent_id = null;
    n.placed_by = by;
    return n;
  }
  const p = need(doc, parentId);
  if (!canParent(p.kind, n.kind)) throw new HttpError(400, "That item cannot sit under that parent.");
  for (let cur: TreeNode | undefined = p, guard = 0; cur && guard < 50; guard++) {
    if (cur.id === n.id) throw new HttpError(400, "An item cannot sit under itself.");
    cur = cur.parent_id ? nodeById(doc, cur.parent_id) : undefined;
  }
  n.parent_id = p.id;
  n.placed_by = by;
  return n;
}

/** A link between any two nodes. The same link twice adds nothing. */
export function addLink(doc: CaseTreeDoc, from: string, to: string, type: unknown, by: PlacedBy): TreeLink {
  if (!LINK_TYPES.includes(type as LinkType)) throw new HttpError(400, `A link is one of ${LINK_TYPES.join(", ")}.`);
  need(doc, from);
  need(doc, to);
  if (from === to) throw new HttpError(400, "An item cannot link to itself.");
  const found = doc.links.find((l) => l.from === from && l.to === to && l.type === type);
  if (found) return found;
  const link: TreeLink = { id: nid("lk"), from, to, type: type as LinkType, placed_by: by };
  doc.links.push(link);
  return link;
}

export function removeLink(doc: CaseTreeDoc, linkId: string) {
  const before = doc.links.length;
  doc.links = doc.links.filter((l) => l.id !== linkId);
  if (doc.links.length === before) throw new HttpError(404, "That link is not on the tree.");
}

/** The seller edits the words or the owner of a node. It is theirs from then on. */
export function editNode(doc: CaseTreeDoc, id: string, patch: { text?: unknown; owner?: unknown }): TreeNode {
  const n = need(doc, id);
  if (patch.text !== undefined) {
    const t = clipText(patch.text, 400);
    if (!t) throw new HttpError(400, "The text cannot be empty.");
    n.text = t;
    if (n.measure) n.measure = { ...n.measure, measure: t };
  }
  if (patch.owner !== undefined) n.owner = clipText(patch.owner, 120);
  n.placed_by = "seller";
  return n;
}

/** The seller adds an item of their own. It carries no client quote, so it is only ever "heard": nothing here can confirm. */
export function addNode(doc: CaseTreeDoc, input: { kind: unknown; parent_id: unknown; text: unknown }): TreeNode {
  const kind = NODE_KINDS.find((k) => k === input.kind);
  if (!kind || kind === "stakeholder") throw new HttpError(400, "Pick what kind of item to add.");
  const text = clipText(input.text, 400);
  if (!text) throw new HttpError(400, "Say what it is in a few words.");
  const parentId = input.parent_id === undefined || input.parent_id === "" ? UNPLACED : (input.parent_id as string | null);
  const n: TreeNode = { id: nid("bi"), kind, parent_id: UNPLACED, text, state: "heard", evidence: [], owner: "", placed_by: "seller" };
  if (kind === "value") n.slot = "metric";
  if (kind === "fit") n.slot = "our_match";
  doc.nodes.push(n);
  try {
    moveNode(doc, n.id, parentId, "seller");
  } catch (error) {
    doc.nodes.pop();
    throw error;
  }
  return n;
}

// ---------- what changed ----------

export type ChangeReport = { added: number; moved: number; unplaced: number; removed: number };

/** Counts between two versions of one tree: items new, items under a different parent, items waiting in the bucket now, items gone. */
export function diffTrees(before: CaseTreeDoc | null, after: CaseTreeDoc): ChangeReport {
  const was = new Map((before?.nodes ?? []).map((n) => [n.id, n]));
  const now = new Map(after.nodes.map((n) => [n.id, n]));
  let added = 0;
  let moved = 0;
  for (const n of after.nodes) {
    const w = was.get(n.id);
    if (!w) added++;
    else if (w.parent_id !== n.parent_id) moved++;
  }
  return { added, moved, unplaced: after.nodes.filter((n) => n.parent_id === UNPLACED).length, removed: [...was.keys()].filter((id) => !now.has(id)).length };
}

/** Two trees that say the same thing, for idempotence: the document without ids that were minted fresh is not comparable, so compare the whole. */
export const sameTree = (a: CaseTreeDoc, b: CaseTreeDoc) => JSON.stringify([a.nodes, a.links, a.people, a.power, a.plan]) === JSON.stringify([b.nodes, b.links, b.people, b.power, b.plan]);

export { evKey as evidenceKey };

// ---------- a build over an earlier tree ----------

/**
 * A fresh build (already merged with the earlier case by the old rules, in the old shape) laid over the earlier tree. Structure and
 * authorship come from the earlier tree: a node it already placed keeps its parent, and the seller's nodes keep their words and their
 * place. A build never drops what the old rules protect (confirmed items) nor what the tree alone knows (the seller's nodes, the bucket,
 * stakeholder references, links). The listener's unconfirmed readings the build no longer lists are dropped, as before.
 */
export function overlayBuild(prev: CaseTreeDoc | null, merged: BusinessCase): CaseTreeDoc {
  const doc = fromLegacy(merged);
  if (!prev) return doc;
  const was = new Map(prev.nodes.map((n) => [n.id, n]));
  const now = new Set(doc.nodes.map((n) => n.id));
  for (const n of doc.nodes) {
    const p = was.get(n.id);
    if (!p) continue;
    if (!(p.parent_id === UNPLACED && p.placed_by === "listener")) n.parent_id = p.parent_id;
    n.placed_by = p.placed_by;
    if (p.placed_by === "seller") {
      n.text = p.text;
      n.owner = p.owner;
      if (p.measure) n.measure = p.measure;
    } else if (p.owner && !n.owner) n.owner = p.owner;
  }
  const keep = new Set<string>();
  for (const p of prev.nodes) {
    // What a note put on the case stays through a rebuild: the builder reads meetings, Twenty notes and prep, not these.
    const fromNote = p.evidence.length > 0 && p.evidence.every((e) => e.case_note_id);
    if (now.has(p.id) || !(p.placed_by === "seller" || p.state !== "heard" || p.parent_id === UNPLACED || p.kind === "stakeholder" || fromNote)) continue;
    for (let cur: TreeNode | undefined = p, guard = 0; cur && !now.has(cur.id) && !keep.has(cur.id) && guard < 50; guard++) {
      keep.add(cur.id);
      cur = cur.parent_id ? was.get(cur.parent_id) : undefined;
    }
  }
  for (const p of prev.nodes) if (keep.has(p.id)) doc.nodes.push({ ...p, evidence: p.evidence.map((e) => ({ ...e })) });
  const ids = new Set(doc.nodes.map((n) => n.id));
  doc.links = prev.links.filter((l) => ids.has(l.from) && ids.has(l.to)).map((l) => ({ ...l }));
  return repair(doc);
}
