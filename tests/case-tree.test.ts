// The case tree (src/case-tree.ts) and its listener (src/case-listener.ts): the converter from the old shape, the placement rules, the
// seller's placements never moved by the listener, re-run idempotence and the compatibility view that Present still reads. Pure: every
// model step is scripted, so no test here calls a model.
import assert from "node:assert/strict";
import test from "node:test";
import { emptyBusinessCase, evidenceSource, normalizeBusinessCase, type BusinessCase, type EvidenceIndex } from "../src/business-case-model.ts";
import { baseForRerun, listenSlice, listenWhole, newSession, normalizePlacements, recheckBucket, type HearInput, type ListenCtx, type ListenerModels, type PlaceInput } from "../src/case-listener.ts";
import { projectCase, assertPresentSafe } from "../src/case-present.ts";
import { addLink, addNode, canParent, diffTrees, editNode, ensureTree, fromLegacy, inBucket, legacyView, moveNode, nodeById, outline, overlayBuild, repair, sameTree, toLegacy, UNPLACED, type CaseTreeDoc } from "../src/case-tree.ts";
import { normalizeFindings, type Finding, type Line } from "../src/meeting-findings.ts";

// ---------- fixtures ----------

const CEO = "We must grow revenue by nine percent this year and hold the profit margin at six percent";
const ERP = "The ERP migration programme is our top priority this year";
const LATE = "The migration is behind schedule and it costs far more than we planned";
const CFO = "Actually the revenue target is now five percent, not nine";

const line = (n: number, text: string, side: Line["side"] = "client", name = "Anna Berg"): Line => ({ n, side, name: side === "seller" ? "" : name, title: "CEO", text, t_ms: n * 1000 });
const lines = [line(1, "Tell me what matters most to you this year.", "seller"), line(2, CEO), line(3, ERP), line(4, LATE), line(5, "It is owned by the CIO and she wants it live by May")];

/** A finding as the hear step returns it after normalizeFindings: verbatim quote on a client line. */
const raw = (kind: string, text: string, quote: string, over: Record<string, unknown> = {}) => ({ kind, line: lines.find((l) => l.text.includes(quote))?.n ?? 2, quote, text, suggested: "confirmed", ...over });
const heard = (items: Record<string, unknown>[], ls: Line[] = lines): Finding[] => normalizeFindings({ findings: items }, ls);

const evidence = (): ListenCtx["evidence"] => evidenceSource("meeting", "Kickoff", "2026-11-01", lines.filter((l) => l.side !== "seller").map((l) => l.text), lines.filter((l) => l.side !== "seller").map((l) => ({ text: l.text, name: l.name, title: l.title })));
const ctx = (over: Partial<ListenCtx> = {}): ListenCtx => ({ board_id: "b1", date: "2026-11-01", label: "Kickoff", speaker_split: true, evidence: evidence(), ...over });
const blank = (): CaseTreeDoc => fromLegacy(emptyBusinessCase());

type Script = { hear?: (i: HearInput) => { findings: Finding[]; summary?: string }; place?: (i: PlaceInput, doc: CaseTreeDoc) => unknown };
/** The two model steps, scripted. The default place step puts every item at the root or in the bucket, as a model with no idea would. */
const models = (s: Script): ListenerModels => ({
  hear: async (i) => {
    const r = s.hear?.(i) ?? { findings: [] };
    return { findings: r.findings, summary: r.summary ?? "" };
  },
  place: async (i, doc) => s.place?.(i, doc) ?? { decisions: [] },
});
const kindOf = (doc: CaseTreeDoc, kind: string) => doc.nodes.filter((n) => n.kind === kind);
const first = (doc: CaseTreeDoc, kind: string) => kindOf(doc, kind)[0];

// ---------- the converter ----------

const EV: EvidenceIndex = new Map([
  ["b1", evidenceSource("meeting", "Kickoff", "2026-10-01", [CEO, LATE], [{ text: CEO, name: "Anna Berg", title: "CEO" }, { text: LATE, name: "Jon Lie", title: "Head of IT" }])],
  ["p1", evidenceSource("prep", "Prep", "2026-09-30", ["Goal: sell more seats"])],
]);
const legacy = (): BusinessCase =>
  normalizeBusinessCase(
    {
      corporate_objective: { text: "Grow revenue by 9%", status: "confirmed", flavour: "revenue", kpi: { metric: "Revenue growth", target: "9%", by_when: "2026" }, sources: [{ meeting_board_id: "b1", quote: CEO }] },
      mission_critical_priorities: [{ id: "m1", name: "ERP Migration", owner_lob: "IT", kpi: { metric: "Go-live", target: "May" }, status: "hypothesis", sources: [{ prep_case_id: "p1", quote: "" }] }],
      rows: [
        {
          id: "r1",
          mcp_id: "m1",
          challenge: { text: "Programme behind schedule", status: "confirmed", consequence_of_inaction: "Penalties", kpi: { metric: "Weeks late", target: "0" }, sources: [{ meeting_board_id: "b1", quote: LATE }] },
          client_initiative: { name: "Migration to S/4 HANA", status: "hypothesis", milestone: { text: "Present", date: "2026-05-28" }, owner: "CIO", timeline: "Q2", sources: [{ prep_case_id: "p1", quote: "" }] },
          our_resource_plan: { text: "Expert inquiry", status: "hypothesis", sources: [{ prep_case_id: "p1", quote: "" }] },
          fix_picture: { must_do: { text: "Cut the delay", status: "hypothesis", sources: [{ prep_case_id: "p1", quote: "" }] }, our_match: { text: "We have run this before", status: "hypothesis", sources: [{ prep_case_id: "p1", quote: "" }] } },
          value: { metrics: [{ name: "Weeks saved", baseline: "0", target: "6", status: "hypothesis", sources: [{ prep_case_id: "p1", quote: "" }] }], personal_value: [{ person: "Maria Hov", value: "Her programme lands", status: "hypothesis", sources: [{ prep_case_id: "p1", quote: "" }] }] },
        },
        { id: "r2", mcp_id: "", challenge: { text: "Nobody owns the data", status: "hypothesis", sources: [{ prep_case_id: "p1", quote: "" }] } },
      ],
      power: { decision_maker: { text: "Anna signs", status: "confirmed", sources: [{ meeting_board_id: "b1", quote: CEO }] } },
      people: [{ name: "Anna Berg", title: "CEO", roles: ["decision maker"], status: "confirmed", sources: [{ meeting_board_id: "b1", quote: CEO }] }],
      scores: { fit: 1, value: 2, power: 3, plan: 1 },
    },
    { evidence: EV },
  );
/** The old shape with the ids of empty slots blanked: they are minted per read and mean nothing. */
const masked = (bc: BusinessCase) => JSON.parse(JSON.stringify(bc), (k, v) => (k === "id" && typeof v === "string" && /^(bi_|row_)?[A-Za-z0-9_-]+$/.test(v) ? v : v));
const blanks = (bc: BusinessCase): BusinessCase => {
  const copy = JSON.parse(JSON.stringify(bc)) as Record<string, unknown>;
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (o.status === "unknown" && typeof o.id === "string") o.id = "blank";
      Object.values(o).forEach(walk);
    }
  };
  walk(copy);
  return copy as unknown as BusinessCase;
};

test("converter: the old shape becomes a tree and comes back unchanged, ids and confirmed items kept", () => {
  const bc = legacy();
  const doc = fromLegacy(bc);
  assert.equal(doc.model_version, 2);
  // Through JSON, as the store does it.
  const back = toLegacy(JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(blanks(back), blanks(masked(bc)));
  const ids = new Set(doc.nodes.map((n) => n.id));
  for (const id of [bc.corporate_objective.id, bc.mission_critical_priorities[0].id, bc.rows[0].challenge.id, bc.rows[0].initiative.id, bc.rows[0].fix_picture.must_do.id, bc.rows[0].value.metrics[0].id, bc.rows[0].value.personal_value[0].id, bc.rows[1].challenge.id]) assert.ok(ids.has(id), `id ${id} is on the tree`);
  assert.equal(nodeById(doc, bc.corporate_objective.id)!.state, "confirmed");
  assert.equal(nodeById(doc, bc.rows[0].challenge.id)!.evidence[0].speaker?.name, "Jon Lie", "the quote, the speaker and the meeting stay");
});

test("converter: the tree has the shape of the design (objective, priority, initiative, challenge, leaves) and a row with no priority hangs under the objective", () => {
  const bc = legacy();
  const doc = fromLegacy(bc);
  const ob = first(doc, "objective");
  const p = first(doc, "priority");
  const i = first(doc, "initiative");
  const c = doc.nodes.find((n) => n.id === bc.rows[0].challenge.id)!;
  assert.equal(p.parent_id, ob.id);
  assert.equal(i.parent_id, p.id);
  assert.equal(c.parent_id, i.id);
  assert.equal(doc.nodes.filter((n) => n.parent_id === c.id).every((n) => n.kind === "value" || n.kind === "fit"), true);
  assert.equal(doc.nodes.find((n) => n.id === bc.rows[1].challenge.id)!.parent_id, ob.id);
  assert.ok(doc.nodes.every((n) => n.placed_by === "listener" && ["confirmed", "heard", "contradicted"].includes(n.state)));
});

test("ensureTree: an old document converts on read, a v2 document passes through, and the stored `manual` flag is not carried forward", () => {
  const bc = legacy();
  const doc = ensureTree(bc);
  assert.equal(doc.model_version, 2);
  assert.deepEqual(ensureTree(JSON.parse(JSON.stringify(doc))).nodes.map((n) => n.id), doc.nodes.map((n) => n.id));
  assert.equal("manual" in ensureTree({ ...doc, manual: true }), false);
  assert.deepEqual(legacyView(bc), bc, "an old document is its own compatibility view");
  assert.equal(legacyView(doc).corporate_objective.id, bc.corporate_objective.id);
  assert.equal(legacyView(doc).rows.length, 2);
});

test("compatibility view: Present reads the tree document exactly as it read the old one, and the bucket never reaches the room", () => {
  const bc = legacy();
  const doc = fromLegacy(bc);
  assert.deepEqual(projectCase(legacyView(doc), { language: "en" }), projectCase(bc, { language: "en" }));
  const stray = addNode(doc, { kind: "challenge", parent_id: UNPLACED, text: "A heard thing nobody placed" });
  const view = projectCase(legacyView(doc), { language: "en", mode: "snapshot" });
  assertPresentSafe(view);
  assert.ok(!JSON.stringify(view).includes("nobody placed"));
  assert.ok(inBucket(doc, stray));
  // More than one challenge under one initiative: one row each, the initiative repeated.
  const i = first(doc, "initiative");
  const second = addNode(doc, { kind: "challenge", parent_id: i.id, text: "The vendor is late too" });
  const rows = legacyView(doc).rows.filter((r) => r.initiative.id === i.id);
  assert.equal(rows.length, 2);
  assert.ok(rows.some((r) => r.challenge.id === second.id));
});

// ---------- the tree's own operations ----------

test("moves obey the kinds: priorities under the objective, leaves under any branch, no cycles, the bucket always", () => {
  const doc = fromLegacy(legacy());
  const ob = first(doc, "objective");
  const p = first(doc, "priority");
  const i = first(doc, "initiative");
  const leaf = doc.nodes.find((n) => n.kind === "fit")!;
  assert.equal(canParent("objective", "priority"), true);
  assert.equal(canParent("challenge", "initiative"), false);
  assert.equal(canParent("value", "fit"), false, "a leaf holds nothing");
  assert.throws(() => moveNode(doc, p.id, i.id, "seller"), /cannot sit/);
  assert.throws(() => moveNode(doc, leaf.id, null, "seller"), /needs a parent/);
  assert.throws(() => moveNode(doc, i.id, "nope", "seller"), /not on the tree/);
  moveNode(doc, leaf.id, ob.id, "seller");
  assert.equal(leaf.parent_id, ob.id);
  assert.equal(leaf.placed_by, "seller");
  moveNode(doc, leaf.id, UNPLACED, "seller");
  assert.ok(inBucket(doc, leaf));
});

test("links join any two nodes, once, with a known type; a link to a node that goes away is dropped by repair", () => {
  const doc = fromLegacy(legacy());
  const [a, b] = [first(doc, "challenge"), doc.nodes.filter((n) => n.kind === "challenge")[1]];
  const l = addLink(doc, a.id, b.id, "same_root_cause", "seller");
  assert.equal(addLink(doc, a.id, b.id, "same_root_cause", "seller").id, l.id);
  assert.equal(doc.links.length, 1);
  assert.throws(() => addLink(doc, a.id, a.id, "depends_on", "seller"), /itself/);
  assert.throws(() => addLink(doc, a.id, b.id, "friends_with", "seller"), /one of/);
  doc.nodes = doc.nodes.filter((n) => n.id !== b.id);
  assert.equal(repair(doc).links.length, 0);
});

test("a seller's own item can never be confirmed: it carries no client quote, and editing a node makes it the seller's", () => {
  const doc = fromLegacy(legacy());
  const mine = addNode(doc, { kind: "challenge", parent_id: first(doc, "initiative").id, text: "  Our own\nnote " });
  assert.equal(mine.state, "heard");
  assert.deepEqual(mine.evidence, []);
  assert.equal(mine.placed_by, "seller");
  assert.equal(mine.text, "Our own note");
  const theirs = first(doc, "priority");
  assert.equal(theirs.placed_by, "listener");
  editNode(doc, theirs.id, { text: "ERP programme", owner: "Maria" });
  assert.equal(theirs.placed_by, "seller");
  assert.throws(() => editNode(doc, theirs.id, { text: "  " }), /empty/);
});

test("the outline shows ids, kinds, states, owners and the bucket, and a seller's placement is marked", () => {
  const doc = fromLegacy(legacy());
  const stray = addNode(doc, { kind: "challenge", parent_id: UNPLACED, text: "Loose item" });
  const text = outline(doc);
  assert.match(text, new RegExp(`${first(doc, "objective").id} OBJECTIVE \\[confirmed\\] Grow revenue by 9%`));
  assert.match(text, /PRIORITY \[heard\] ERP Migration/);
  assert.match(text, /HEARD, NOT PLACED:/);
  assert.match(text, new RegExp(`${stray.id} CHALLENGE \\[heard, placed by seller\\] Loose item`));
});

// ---------- the place step: validation ----------

test("place: low confidence, an unknown parent and a parent of the wrong kind go to the bucket; the objective and priorities need no model", () => {
  const doc = fromLegacy(legacy());
  const ob = first(doc, "objective");
  const p = first(doc, "priority");
  const ch = doc.nodes.find((n) => n.kind === "challenge")!;
  const items = heard([raw("objective", "Grow revenue", CEO), raw("mcp", "ERP", ERP, { name: "ERP Migration" }), raw("challenge", "Behind schedule", LATE), raw("initiative", "Move to S/4", ERP, { name: "Move to S/4" }), raw("challenge", "Second", LATE, { text: "Another one" }), raw("fix_our_match", "We fit", ERP)]).map((f, index) => ({ index, kind: ({ objective: "objective", mcp: "priority", challenge: "challenge", initiative: "initiative", fix_our_match: "fit" } as Record<string, string>)[f.kind] as never, slot: f.kind === "fix_our_match" ? ("our_match" as const) : undefined, text: f.text, owner: "", mcp: "", quote: f.quote, confirmed: true }));
  const d = normalizePlacements(
    {
      decisions: [
        { item: 2, parent_id: p.id, confidence: 0.3 },
        { item: 3, parent_id: "invented", confidence: 0.9 },
        { item: 4, parent_id: ch.id, confidence: 0.9 },
        { item: 5, parent_id: ch.id, parent_item: 99, confidence: 0.9, links: [{ to_id: ob.id, type: "depends_on" }, { to_id: "gone", type: "depends_on" }, { to_id: p.id, type: "enemy" }] },
      ],
    },
    doc,
    items,
  );
  assert.equal(d[0].parent, null, "the objective is the root");
  assert.equal(d[1].parent, ob.id, "a priority hangs under the objective");
  assert.equal(d[2].parent, UNPLACED, "under 0.5 is not placed");
  assert.equal(d[3].parent, UNPLACED, "an unknown id is not placed");
  assert.equal(d[4].parent, UNPLACED, "a challenge cannot hang under a challenge");
  assert.equal(d[5].parent, ch.id, "a leaf hangs under a challenge");
  assert.deepEqual(d[5].links, [{ to: ob.id, type: "depends_on" }], "unknown nodes and unknown types are dropped from links");
  assert.deepEqual(normalizePlacements(null, doc, items.slice(2, 3))[0].parent, UNPLACED, "a model that sent nothing leaves everything in the bucket");
});

test("place: a repeat or a change needs a target of the same kind; otherwise it is new", () => {
  const doc = fromLegacy(legacy());
  const p = first(doc, "priority");
  const ch = doc.nodes.find((n) => n.kind === "challenge")!;
  const item = { index: 0, kind: "challenge" as const, text: "Behind", owner: "", mcp: "", quote: LATE, confirmed: true };
  assert.equal(normalizePlacements({ decisions: [{ item: 0, action: "repeat", target_id: ch.id, parent_id: first(doc, "initiative").id, confidence: 0.9 }] }, doc, [item])[0].action, "repeat");
  assert.equal(normalizePlacements({ decisions: [{ item: 0, action: "repeat", target_id: p.id, parent_id: first(doc, "initiative").id, confidence: 0.9 }] }, doc, [item])[0].action, "new");
});

// ---------- hear, then place ----------

test("the two steps: hear sees the tree outline and the running summary, place puts each finding under its parent with the client's quote as evidence", async () => {
  const seen: HearInput[] = [];
  const m = models({
    hear: (i) => {
      seen.push(i);
      return seen.length === 1
        ? { findings: heard([raw("objective", "Grow revenue by nine percent", CEO), raw("mcp", "ERP Migration", ERP, { name: "ERP Migration", owner: "IT" })]), summary: "They want growth and the ERP programme." }
        : { findings: heard([raw("challenge", "It is behind schedule", LATE)]), summary: "Growth, ERP, and it is late." };
    },
    // The challenge belongs to the priority the first slice made: place finds it in the outline.
    place: (i, doc) => ({ decisions: i.items.map((it) => ({ item: it.index, parent_id: it.kind === "challenge" ? first(doc, "priority").id : undefined, confidence: 0.9 })) }),
  });
  const s = newSession(blank());
  await listenSlice(m, s, lines.slice(0, 3), ctx());
  await listenSlice(m, s, lines.slice(3, 4), ctx());
  assert.equal(seen[0].summary, "", "the first slice starts the summary");
  assert.match(seen[1].outline, /PRIORITY \[confirmed\] ERP Migration/, "the second slice is read with the tree so far");
  assert.equal(seen[1].summary, "They want growth and the ERP programme.", "and the summary of the meeting so far");
  const ob = first(s.doc, "objective");
  const p = first(s.doc, "priority");
  const c = first(s.doc, "challenge");
  assert.equal(p.parent_id, ob.id);
  assert.equal(c.parent_id, p.id);
  assert.equal(c.state, "confirmed");
  assert.equal(c.last_confirmed_at, "2026-11-01");
  assert.deepEqual(c.evidence[0], { meeting_board_id: "b1", quote: LATE, date: "2026-11-01", label: "Kickoff", speaker: { name: "Anna Berg", title: "CEO" }, time_ms: 4000 });
  assert.equal(s.focus, c.id, "the live view opens the branch being discussed");
  assert.equal(s.marks.get(c.id), "confirmed");
  assert.equal(s.through, 4);
});

test("only a client line can confirm: a hedged finding, or a line with no seller/client split, stays heard", async () => {
  const noSplit: Line[] = lines.slice(1).map((l) => ({ ...l, side: "unknown" as const, name: "" }));
  const m = models({
    hear: () => ({ findings: [...heard([raw("challenge", "Behind schedule", LATE, { suggested: "hypothesis" })]), ...normalizeFindings({ findings: [raw("objective", "Grow revenue", CEO)] }, noSplit)] }),
    place: (i) => ({ decisions: i.items.map((it) => ({ item: it.index, parent_id: "root", confidence: 0.9 })) }),
  });
  const s = newSession(blank());
  await listenSlice(m, s, lines, ctx());
  assert.equal(first(s.doc, "challenge").state, "heard");
  assert.equal(first(s.doc, "objective").state, "heard", "no split: a hypothesis at most");
  assert.equal(first(s.doc, "objective").evidence[0].speaker_unknown, true);
});

test("a finding the place step cannot place waits in 'heard, not placed'; a repeat of the same words folds in and adds no node", async () => {
  const m = models({
    hear: () => ({ findings: heard([raw("challenge", "Behind schedule", LATE, { suggested: "hypothesis" })]) }),
    place: (i) => ({ decisions: i.items.map((it) => ({ item: it.index, confidence: 0.2 })) }),
  });
  const s = newSession(blank());
  await listenSlice(m, s, lines, ctx());
  const c = first(s.doc, "challenge");
  assert.ok(inBucket(s.doc, c));
  // Said again, now plainly: the same node, now confirmed, still where it was until a parent is known.
  const again = models({ hear: () => ({ findings: heard([raw("challenge", "Behind schedule", LATE)]) }), place: (i) => ({ decisions: i.items.map((it) => ({ item: it.index, action: "repeat", target_id: c.id, confidence: 0.2 })) }) });
  await listenSlice(again, s, lines, ctx());
  assert.equal(kindOf(s.doc, "challenge").length, 1);
  assert.equal(c.state, "confirmed");
  assert.equal(c.evidence.length, 1, "the same quote is not added twice");
});

test("a later, different client statement contradicts a confirmed item and both quotes stay; the same day, the same speaker does not", async () => {
  const s = newSession(blank());
  const say = (text: string, quote: string, day: string, who = "Anna Berg") =>
    listenSlice(
      models({
        hear: () => ({ findings: heard([raw("objective", text, quote, { speaker: who })]) }),
        place: (i) => ({ decisions: i.items.map((it) => ({ item: it.index, action: "change", target_id: first(s.doc, "objective")?.id, confidence: 0.9 })) }),
      }),
      s,
      lines.slice(1),
      ctx({ date: day }),
    );
  await say("Grow revenue by 9%", CEO, "2026-11-01");
  const o = first(s.doc, "objective");
  assert.equal(o.state, "confirmed");
  await say("Grow revenue by 5%", CEO, "2026-11-01");
  assert.equal(o.state, "confirmed", "restating on the same day is not a contradiction");
  const later: Line[] = [...lines.slice(1), line(9, CFO, "client", "Jon Lie")];
  await listenSlice(
    models({ hear: () => ({ findings: normalizeFindings({ findings: [{ kind: "objective", line: 9, quote: CFO, text: "Revenue growth is 5%", suggested: "confirmed" }] }, later) }), place: (i) => ({ decisions: i.items.map((it) => ({ item: it.index, action: "change", target_id: o.id, confidence: 0.9 })) }) }),
    s,
    later.slice(-1),
    ctx({ date: "2026-11-05", evidence: evidenceSource("meeting", "Follow-up", "2026-11-05", [CFO], [{ text: CFO, name: "Jon Lie", title: "CFO" }]) }),
  );
  assert.equal(o.state, "contradicted");
  assert.equal(o.contradiction?.quote, CFO);
  assert.equal(o.contradiction?.speaker?.name, "Jon Lie");
  assert.ok(o.evidence.some((e) => e.quote === CEO), "the earlier quote stays");
  assert.equal(s.marks.get(o.id), "contradicted");
});

test("power, plan and people ride beside the tree and still need a verified client quote", async () => {
  const m = models({ hear: () => ({ findings: heard([raw("decision_maker", "Anna signs this off", CEO), raw("person", "Anna Berg", CEO, { person: "Anna Berg", title: "CEO", roles: ["decision maker"] })]) }) });
  const s = newSession(blank());
  await listenSlice(m, s, lines, ctx());
  assert.equal(s.doc.power.decision_maker.status, "confirmed");
  assert.equal(s.doc.power.decision_maker.sources[0].speaker?.name, "Anna Berg");
  assert.equal(s.doc.people[0].name, "Anna Berg");
  assert.equal(s.doc.nodes.length, 0, "none of it is a branch of the tree");
});

// ---------- the seller's placements ----------

const seeded = async () => {
  const s = newSession(blank());
  const m = models({
    hear: () => ({ findings: heard([raw("objective", "Grow revenue", CEO), raw("mcp", "ERP Migration", ERP, { name: "ERP Migration" }), raw("mcp", "Data platform", ERP, { name: "Data platform", text: "Data platform" }), raw("initiative", "Move to S/4", LATE, { name: "Move to S/4" })]) }),
    place: (i) => ({ decisions: i.items.map((it) => ({ item: it.index, parent_item: it.kind === "initiative" ? 1 : undefined, confidence: 0.9 })) }),
  });
  await listenSlice(m, s, lines, ctx());
  return s;
};

test("a placement the seller made or corrected is never moved, re-worded or dropped by the listener", async () => {
  const s = await seeded();
  const [erp, data] = kindOf(s.doc, "priority");
  const ini = first(s.doc, "initiative");
  assert.equal(ini.parent_id, erp.id);
  // The seller puts the initiative under the other priority and re-words it.
  moveNode(s.doc, ini.id, data.id, "seller");
  editNode(s.doc, ini.id, { text: "S/4 HANA migration" });
  const loose = addNode(s.doc, { kind: "challenge", parent_id: UNPLACED, text: "My own loose note" });
  const snapshot = JSON.stringify([ini.parent_id, ini.text, ini.placed_by]);
  // Heard again, confidently placed elsewhere, and a changed reading of it.
  for (const action of ["repeat", "change"] as const) {
    await listenSlice(
      models({
        hear: () => ({ findings: heard([raw("initiative", "Move to S/4", LATE, { name: "Move to S/4 now" })]) }),
        place: (i) => ({ decisions: i.items.map((it) => ({ item: it.index, action, target_id: ini.id, parent_id: erp.id, confidence: 1 })) }),
      }),
      s,
      lines.slice(3, 4),
      ctx(),
    );
  }
  assert.equal(JSON.stringify([ini.parent_id, ini.text, ini.placed_by]), snapshot, "parent, words and owner of the placement are untouched");
  assert.ok(ini.evidence.length >= 1);
  // The end-of-meeting pass offers the bucket to the placer: the seller's loose note is not moved.
  await recheckBucket(models({ place: (i) => ({ decisions: i.items.map((it) => ({ item: it.index, parent_id: erp.id, confidence: 1 })) }) }), s);
  assert.ok(inBucket(s.doc, loose), "the seller's bucket item stays in the bucket");
  // A whole pass that hears nothing removes nothing.
  const before = s.doc.nodes.length;
  await listenWhole(models({}), s, lines, ctx());
  assert.equal(s.doc.nodes.length, before);
  assert.ok(nodeById(s.doc, loose.id) && nodeById(s.doc, ini.id));
});

test("the listener's own node may move to a better home, and the end pass re-checks the bucket with the finished tree", async () => {
  const s = newSession(blank());
  await listenSlice(models({ hear: () => ({ findings: heard([raw("mcp", "ERP Migration", ERP, { name: "ERP Migration" }), raw("challenge", "Behind schedule", LATE)]) }), place: (i) => ({ decisions: i.items.map((it) => ({ item: it.index, confidence: 0.1 })) }) }), s, lines, ctx());
  const c = first(s.doc, "challenge");
  assert.ok(inBucket(s.doc, c), "no idea where it goes, so it waits");
  await recheckBucket(models({ place: (i) => ({ decisions: i.items.map((it) => ({ item: it.index, parent_id: first(s.doc, "priority").id, confidence: 0.9 })) }) }), s);
  assert.equal(c.parent_id, first(s.doc, "priority").id);
  assert.equal(c.placed_by, "listener");
});

// ---------- re-run ----------

test("re-run: the base drops the listener's unconfirmed readings of the meeting, keeps the seller's, the confirmed, and what a note or prep case backs", () => {
  const doc = fromLegacy(legacy());
  const stale = addNode(doc, { kind: "challenge", parent_id: UNPLACED, text: "Stale reading" });
  Object.assign(stale, { placed_by: "listener", evidence: [{ meeting_board_id: "b1", quote: "x".repeat(10), date: "2026-11-01" }] });
  const seller = addNode(doc, { kind: "challenge", parent_id: first(doc, "initiative").id, text: "Seller's own" });
  const otherMeeting = addNode(doc, { kind: "challenge", parent_id: UNPLACED, text: "From another meeting" });
  Object.assign(otherMeeting, { placed_by: "listener", evidence: [{ meeting_board_id: "b2", quote: "y".repeat(10), date: "2026-11-02" }] });
  addLink(doc, stale.id, seller.id, "depends_on", "listener");
  const { doc: base, reuse } = baseForRerun(doc, ["b1"]);
  const ids = new Set(base.nodes.map((n) => n.id));
  assert.ok(!ids.has(stale.id) && ids.has(seller.id) && ids.has(otherMeeting.id));
  assert.ok(ids.has(first(doc, "priority").id), "a heard node backed by a prep case stays");
  assert.ok(ids.has(first(doc, "objective").id), "a confirmed one stays");
  assert.equal(base.links.length, 0, "a link to a dropped node goes with it");
  assert.equal([...reuse.values()].includes(stale.id), true, "its id waits to be given back");
  assert.equal(diffTrees(doc, base).removed >= 1, true);
});

test("re-run is idempotent and keeps ids: the same transcript read again from its own result gives the same tree", async () => {
  const script = (): ListenerModels =>
    models({
      hear: () => ({ findings: heard([raw("objective", "Grow revenue by nine percent", CEO), raw("mcp", "ERP Migration", ERP, { name: "ERP Migration" }), raw("challenge", "It is behind schedule", LATE, { suggested: "hypothesis" }), raw("fix_our_match", "We have run this before", LATE, { suggested: "hypothesis" })]), summary: "s" }),
      place: (i, doc) => ({ decisions: i.items.map((it) => ({ item: it.index, parent_item: it.kind === "fit" ? 2 : undefined, parent_id: it.kind === "challenge" ? first(doc, "priority")?.id : undefined, confidence: 0.9 })) }),
    });
  const one = newSession(blank());
  await listenWhole(script(), one, lines, ctx());
  const doc1 = one.doc;
  assert.equal(doc1.nodes.length, 4, "objective, priority, challenge, one fit leaf");
  const start = baseForRerun(JSON.parse(JSON.stringify(doc1)), ["b1"]);
  const two = newSession(start.doc);
  await listenWhole(script(), two, lines, ctx({ reuse: start.reuse }));
  assert.ok(sameTree(doc1, two.doc), "nothing changed");
  assert.deepEqual(diffTrees(doc1, two.doc), { added: 0, moved: 0, unplaced: 0, removed: 0 });
  // And a third time from the second.
  const start3 = baseForRerun(JSON.parse(JSON.stringify(two.doc)), ["b1"]);
  const three = newSession(start3.doc);
  await listenWhole(script(), three, lines, ctx({ reuse: start3.reuse }));
  assert.ok(sameTree(two.doc, three.doc));
});

test("re-run fixes a stale placement: the unconfirmed reading is rebuilt where the new listener puts it", async () => {
  const s = newSession(blank());
  const wrong = models({ hear: () => ({ findings: heard([raw("mcp", "ERP Migration", ERP, { name: "ERP Migration" }), raw("challenge", "Behind schedule", LATE, { suggested: "hypothesis" })]) }), place: (i) => ({ decisions: i.items.map((it) => ({ item: it.index, confidence: 0.1 })) }) });
  await listenWhole(wrong, s, lines, ctx());
  const stale = first(s.doc, "challenge");
  assert.ok(inBucket(s.doc, stale));
  const start = baseForRerun(s.doc, ["b1"]);
  const fixed = newSession(start.doc);
  await listenWhole(models({ hear: () => ({ findings: heard([raw("mcp", "ERP Migration", ERP, { name: "ERP Migration" }), raw("challenge", "Behind schedule", LATE, { suggested: "hypothesis" })]) }), place: (i, doc) => ({ decisions: i.items.map((it) => ({ item: it.index, parent_id: it.kind === "challenge" ? first(doc, "priority")?.id : undefined, confidence: 0.9 })) }) }), fixed, lines, ctx({ reuse: start.reuse }));
  const now = first(fixed.doc, "challenge");
  assert.equal(now.id, stale.id, "same id");
  assert.equal(now.parent_id, first(fixed.doc, "priority").id);
  assert.equal(diffTrees(s.doc, fixed.doc).added, 0);
});

// ---------- a build over the tree ----------

test("a build laid over the tree keeps what only the tree knows: the seller's placement and words, links, the bucket", () => {
  const bc = legacy();
  const prev = fromLegacy(bc);
  const ch = prev.nodes.find((n) => n.id === bc.rows[0].challenge.id)!;
  const other = prev.nodes.find((n) => n.id === bc.rows[1].challenge.id)!;
  moveNode(prev, ch.id, first(prev, "priority").id, "seller");
  editNode(prev, ch.id, { text: "Seller's words" });
  const loose = addNode(prev, { kind: "challenge", parent_id: UNPLACED, text: "Waiting" });
  addLink(prev, ch.id, other.id, "same_root_cause", "seller");
  const heardOnly = addNode(prev, { kind: "challenge", parent_id: first(prev, "initiative").id, text: "Heard by the old listener" });
  Object.assign(heardOnly, { placed_by: "listener" });
  const out = overlayBuild(prev, bc);
  const by = (id: string) => out.nodes.find((n) => n.id === id)!;
  assert.equal(by(ch.id).parent_id, first(prev, "priority").id, "the seller's placement stands");
  assert.equal(by(ch.id).text, "Seller's words");
  assert.ok(by(loose.id) && inBucket(out, by(loose.id)), "the bucket stays");
  assert.equal(out.links.length, 1);
  assert.ok(!out.nodes.some((n) => n.id === heardOnly.id), "an unconfirmed listener reading the build no longer lists is dropped, as before");
  assert.ok(!out.nodes.some((n) => n.parent_id && !out.nodes.some((p) => p.id === n.parent_id) && n.parent_id !== UNPLACED), "no node is left hanging");
});
