/**
 * Takes one note back out of a case tree. Pure: no database, no model. Used when a note is deleted and when a meeting that carried notes is deleted.
 *
 *  - A node that came only from the note goes (with the branches above it only when something else still hangs on them).
 *  - A node the note only backed up loses that source, and its state is worked out again from what is left: a confirmation that rested on
 *    the note alone falls back to "heard", the date of it is cleared, and a contradiction whose quote came from the note is dropped.
 *  - Power, plan and people leaves lose the source the same way. A leaf that never named this note is not touched, so nothing written by hand is blanked.
 *  - A rebuild may have read a line the seller typed as plain meeting evidence (the builder does not know notes). Evidence of the note's own meeting that
 *    is marked "speaker unknown" and quotes the note's own typed text counts as the note's, so a delete after a rebuild still takes the facts back.
 */
import { normQuote } from "./business-case-model.ts";
import { repair, UNPLACED, type CaseTreeDoc, type Evidence, type TreeNode } from "./case-tree.ts";

export type DropOpts = { /** The meeting the note was typed into. */ boardId?: string | null; /** What the note put into that meeting's transcript. */ texts?: string[] };

type Src = { case_note_id?: string; meeting_board_id?: string; quote?: string; speaker_unknown?: boolean; attendee_id?: string };
/** Evidence that can confirm: a client line of a meeting that tells our side from theirs. */
const confirms = (e: Src) => Boolean(e.meeting_board_id && e.quote && !e.speaker_unknown);

export function dropNote(doc: CaseTreeDoc, noteId: string, opts: DropOpts = {}): CaseTreeDoc {
  const texts = (opts.texts ?? []).map(normQuote).filter((t) => t.length >= 8);
  const fromNote = (e: Src) => e.case_note_id === noteId || Boolean(opts.boardId && e.meeting_board_id === opts.boardId && !e.case_note_id && e.speaker_unknown === true && e.quote && texts.some((t) => t.includes(normQuote(e.quote!))));
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const only = (n: TreeNode) => n.placed_by === "listener" && n.evidence.length > 0 && n.evidence.every(fromNote);
  const keep = new Set<string>();
  for (const n of doc.nodes) {
    if (only(n)) continue;
    for (let cur: TreeNode | undefined = n, guard = 0; cur && !keep.has(cur.id) && guard < 50; guard++) {
      keep.add(cur.id);
      cur = cur.parent_id && cur.parent_id !== UNPLACED ? byId.get(cur.parent_id) : undefined;
    }
  }
  doc.nodes = doc.nodes.filter((n) => keep.has(n.id)).map((n) => {
    const left = n.evidence.filter((e) => !fromNote(e));
    if (left.length === n.evidence.length) return n;
    const gone = n.evidence.filter(fromNote);
    const next: TreeNode = { ...n, evidence: left as Evidence[] };
    if (next.contradiction && gone.some((e) => e.quote && normQuote(e.quote) === normQuote(next.contradiction!.quote))) {
      delete next.contradiction;
      if (next.state === "contradicted") next.state = "confirmed";
    }
    if (next.state !== "heard" && !left.some(confirms)) {
      next.state = "heard";
      next.last_confirmed_at = null;
      delete next.contradiction;
    }
    return next;
  });

  const strip = (v: unknown): boolean => {
    const o = v as { sources?: Src[]; status?: string; last_confirmed_at?: string | null; contradiction?: { quote: string } };
    if (!Array.isArray(o?.sources)) return false;
    const gone = o.sources.filter(fromNote);
    if (!gone.length) return false;
    o.sources = o.sources.filter((s) => !fromNote(s));
    if (o.contradiction && gone.some((s) => s.quote && normQuote(s.quote) === normQuote(o.contradiction!.quote))) {
      delete o.contradiction;
      if (o.status === "contradicted") o.status = "confirmed";
    }
    if ((o.status === "confirmed" || o.status === "contradicted") && o.sources.length && !o.sources.some(confirms)) {
      o.status = "hypothesis";
      o.last_confirmed_at = null;
      delete o.contradiction;
    }
    return true;
  };
  const blank = (b: Record<string, unknown>) => ({ ...b, status: "unknown", sources: [], last_confirmed_at: null, text: "", ...(b.name !== undefined ? { name: "" } : {}) });
  const single = (holder: Record<string, unknown>, key: string) => {
    const b = holder[key] as Record<string, unknown> | undefined;
    if (b && strip(b) && !(b.sources as unknown[]).length) holder[key] = blank(b);
  };
  const list = (holder: Record<string, unknown>, key: string) => {
    holder[key] = (holder[key] as Record<string, unknown>[]).filter((b) => !(strip(b) && !(b.sources as unknown[]).length));
  };
  const power = doc.power as unknown as Record<string, unknown>;
  const plan = doc.plan as unknown as Record<string, unknown>;
  for (const k of ["decision_maker", "budget_holder", "how_they_buy"]) single(power, k);
  for (const k of ["influencers", "blockers"]) list(power, k);
  single(plan, "next_step");
  single(plan, "decision_timeline");
  list(plan, "mutual_plan");
  doc.people = doc.people.filter((p) => !(strip(p) && !p.sources.length));
  return repair(doc);
}

type Spoken = { attendee_id?: string; speaker?: { name: string }; speaker_unknown?: boolean; meeting_board_id?: string };

/**
 * Marks the evidence that `hers` picks as "cannot confirm" (speaker unknown) and works the state out again: a node, leaf or person with no confirming evidence
 * left falls back to heard, and a contradiction said by a marked speaker goes. The evidence stays. The mark is what Re-run and Rebuild respect
 * (src/business-case-model.ts keeps it when an earlier version is read again).
 */
function unconfirm(doc: CaseTreeDoc, hers: (e: Spoken) => boolean): CaseTreeDoc {
  const mark = <T extends Spoken>(list: T[]) => list.map((e) => (hers(e) ? { ...e, speaker_unknown: true } : e));
  doc.nodes = doc.nodes.map((n) => {
    if (!n.evidence.some(hers)) return n;
    const marked = new Set(n.evidence.filter(hers).flatMap((e) => (e.speaker ? [e.speaker.name] : [])));
    const evidence = mark(n.evidence) as Evidence[];
    const next: TreeNode = { ...n, evidence };
    if (next.contradiction?.speaker && marked.has(next.contradiction.speaker.name)) {
      delete next.contradiction;
      if (next.state === "contradicted") next.state = "confirmed";
    }
    if (next.state !== "heard" && !evidence.some(confirms)) {
      next.state = "heard";
      next.last_confirmed_at = null;
      delete next.contradiction;
    }
    return next;
  });
  const leaf = (v: unknown) => {
    const o = v as { sources?: (Src & Spoken)[]; status?: string; last_confirmed_at?: string | null; contradiction?: unknown };
    if (!Array.isArray(o?.sources) || !o.sources.some(hers)) return;
    o.sources = mark(o.sources);
    if ((o.status === "confirmed" || o.status === "contradicted") && !o.sources.some(confirms)) {
      o.status = "hypothesis";
      o.last_confirmed_at = null;
      delete o.contradiction;
    }
  };
  const power = doc.power as unknown as Record<string, unknown>;
  const plan = doc.plan as unknown as Record<string, unknown>;
  for (const k of ["decision_maker", "budget_holder", "how_they_buy"]) leaf(power[k]);
  for (const k of ["influencers", "blockers"]) (power[k] as unknown[]).forEach(leaf);
  leaf(plan.next_step);
  leaf(plan.decision_timeline);
  (plan.mutual_plan as unknown[]).forEach(leaf);
  doc.people.forEach(leaf);
  return repair(doc);
}

/**
 * An attendee stops being on the client's side (their side changed away from client, they were removed, or the note that created them was deleted).
 * What a note was credited to them (it carries their id) loses its confirmation. Matched by id only, and only on the meeting they left when `boardId` is given.
 * What was said aloud by a person who is now on our side is revokeOurSide's.
 */
export function revokeAttendee(doc: CaseTreeDoc, att: { id: string }, opts: { /** Only what was said in this meeting (a person who left it). */ boardId?: string | null } = {}): CaseTreeDoc {
  return unconfirm(doc, (e) => e.attendee_id === att.id && (!opts.boardId || e.meeting_board_id === opts.boardId));
}

/**
 * Whatever a speaker said aloud on a meeting where that speaker now resolves to someone on our side cannot confirm. `ours(board, speaker)` is the meeting's own
 * matcher over its roster as it is now, so this holds however the person got there: a side changed, a person deleted and added again as ours, a twin that says us,
 * a speaker nobody had listed.
 */
export function revokeOurSide(doc: CaseTreeDoc, ours: (boardId: string, speaker: string) => boolean): CaseTreeDoc {
  return unconfirm(doc, (e) => Boolean(e.meeting_board_id && !e.speaker_unknown && e.speaker && ours(e.meeting_board_id, e.speaker.name)));
}
