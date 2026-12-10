/**
 * The business case as it stands while a meeting runs, and what the meeting changed. Nothing here is saved to the case.
 * The meeting's own findings (one cheap Haiku pass over the transcript so far, cached per transcript, metered as kind "case")
 * are merged into the saved business case in memory with the same rules as a build, so an item turns confirmed only on a
 * verified client quote. The end summary and the coach context are plain text from that result. No model call lives here.
 */
import { allItems, emptyBusinessCase, finalize, LEVEL_TITLES, mergeBusinessCases, normalizeBusinessCase, textOf, type Base, type BusinessCase, type Level } from "./business-case-model.ts";
import { meetingEvidence, mockRaw, type BuildCaseInput } from "./business-case.ts";
import { ensureFindings } from "./meeting-findings.ts";
import type { PrepAi } from "./prep-ai.ts";
import type { DealCaseRow } from "./deal-cases-store.ts";
import type { GoalResult } from "./meeting-goal.ts";

/** How a meeting touched an item: the client confirmed it, contradicted it, or hinted at it (a hypothesis with a quote). */
export type Mark = "confirmed" | "contradicted" | "heard";
export type Overlay = { case: BusinessCase; marks: Record<string, Mark>; by: string; cached: boolean };
export type SummaryItem = { level: string; level_title: string; text: string; quote: string; speaker: string };
export type MeetingSummary = {
  practice: boolean;
  /** Items the client confirmed in this meeting that were not confirmed before. */
  confirmed: SummaryItem[];
  /** Items this meeting contradicted or only hinted at. */
  changed: (SummaryItem & { status: string })[];
  next_step: string;
  /** How the meeting did against the goal the seller wrote before it started (src/meeting-goal.ts). Absent when no goal was written. */
  goal?: GoalResult;
  /** What is still open, from the case's tackle-next list. */
  open: { text: string; question: string }[];
  note: string;
};

const savedCase = (store: PrepAi["store"], dc: DealCaseRow): BusinessCase | null => {
  const row = store.dealCases.latest(dc.id);
  return row ? (row.json as BusinessCase) : null;
};

const itemText = (item: Base) => {
  const r = item as unknown as { kpi?: { metric?: string } };
  return [textOf(item), r.kpi?.metric ? `(${r.kpi.metric})` : ""].filter(Boolean).join(" ").slice(0, 160);
};

const add = <T extends { id: string }>(now: T[], was: T[]): T[] => {
  const have = new Set(now.map((x) => x.id));
  return [...now, ...was.filter((x) => !have.has(x.id))];
};

/**
 * A build merges a fresh read of all the evidence, so it may drop a hypothesis the fresh read no longer lists. A live read holds one
 * meeting only, so every earlier item stays: confirmed items are kept by the merge itself, the rest are put back here.
 */
function keepPrior(merged: BusinessCase, prior: BusinessCase): BusinessCase {
  const rows = merged.rows.map((r) => {
    const p = prior.rows.find((x) => x.id === r.id);
    return p ? { ...r, value: { ...r.value, metrics: add(r.value.metrics, p.value.metrics), personal_value: add(r.value.personal_value, p.value.personal_value) } } : r;
  });
  const out: BusinessCase = {
    ...merged,
    mission_critical_priorities: add(merged.mission_critical_priorities, prior.mission_critical_priorities),
    rows: add(rows, prior.rows),
    power: { ...merged.power, influencers: add(merged.power.influencers, prior.power.influencers), blockers: add(merged.power.blockers, prior.power.blockers) },
    plan: { ...merged.plan, mutual_plan: add(merged.plan.mutual_plan, prior.plan.mutual_plan) },
    people: add(merged.people, prior.people),
    // The scores and the open questions start from the saved case, then the confirmed items trim them.
    scores: { ...prior.scores },
    tackle_next: prior.tackle_next.map((t) => ({ ...t })),
  };
  return finalize(out);
}

/** The saved case with this meeting's findings merged in, and a mark on every item the meeting touched. */
export async function liveOverlay(ai: PrepAi, userId: string, dc: DealCaseRow, boardId: string): Promise<Overlay> {
  const prev = savedCase(ai.store, dc);
  const base = prev ?? emptyBusinessCase();
  const found = await ensureFindings(ai, userId, boardId, { ws: dc.workspace });
  const me = meetingEvidence(ai.store, userId, boardId);
  const input: BuildCaseInput = {
    deal: { workspace: dc.workspace, opportunity_id: dc.opportunity_id, title: dc.title, company: "", today: new Date().toISOString().slice(0, 10) },
    meetings: [{ board_id: boardId, name: me.name, date: me.date, findings: found.findings, speaker_split: me.split }],
    notes: [],
    prep: [],
    people: [],
    previous: null,
  };
  const fresh = normalizeBusinessCase(mockRaw(input), { evidence: new Map([[boardId, me.evidence]]) });
  const merged = keepPrior(mergeBusinessCases(base, fresh), base);
  const before = new Map(allItems(base).map((x) => [x.item.id, x.item.status]));
  const marks: Record<string, Mark> = {};
  for (const { item } of allItems(merged)) {
    if (!item.sources.some((s) => s.meeting_board_id === boardId && s.quote)) continue;
    if (item.status === "confirmed" && before.get(item.id) !== "confirmed") marks[item.id] = "confirmed";
    else if (item.status === "contradicted") marks[item.id] = "contradicted";
    else if (item.status === "hypothesis" && before.get(item.id) !== "hypothesis") marks[item.id] = "heard";
  }
  return { case: merged, marks, by: found.by, cached: found.cached };
}

/** What the meeting added, as plain lines, from an overlay. A practice meeting says so and changes nothing. */
export function summarize(o: Overlay, boardId: string, practice: boolean): MeetingSummary {
  const out: MeetingSummary = { practice, confirmed: [], changed: [], next_step: "", open: [], note: "" };
  for (const { level, item } of allItems(o.case)) {
    const mark = o.marks[item.id];
    if (!mark) continue;
    const src = item.sources.find((s) => s.meeting_board_id === boardId && s.quote);
    const row = { level, level_title: level === "people" ? "People" : LEVEL_TITLES[level as Level], text: itemText(item), quote: src?.quote ?? "", speaker: src?.speaker?.name ?? "" };
    if (mark === "confirmed") out.confirmed.push(row);
    else out.changed.push({ ...row, status: mark === "contradicted" ? "contradicted" : "hypothesis" });
  }
  const step = o.case.plan.next_step;
  out.next_step = o.marks[step.id] && step.status !== "unknown" ? [step.text, step.owner && `owner ${step.owner}`, step.date && `by ${step.date}`].filter(Boolean).join(", ") : "";
  out.open = o.case.tackle_next.slice(0, 3).map((t) => ({ text: t.text, question: t.question }));
  if (!out.confirmed.length && !out.changed.length) out.note = "The client said nothing yet that the business case can use.";
  return out;
}

/** The saved business case as text for the coach: what is known and how sure, then the tackle-next items it should steer toward. */
export function coachContext(bc: BusinessCase | null): string {
  if (!bc) return "";
  const lines: string[] = [];
  const say = (label: string, b: Base, text: string) => b.status !== "unknown" && text && lines.push(`${label} [${b.status}]: ${text}`);
  say("Corporate objective", bc.corporate_objective, bc.corporate_objective.text);
  for (const m of bc.mission_critical_priorities) say("Priority", m, `${m.name}${m.owner_lob ? `, owned by ${m.owner_lob}` : ""}`);
  for (const r of bc.rows) {
    say("Challenge", r.challenge, r.challenge.text);
    say("Initiative", r.initiative, r.initiative.name);
    say("Their picture of the fix", r.fix_picture.must_do, r.fix_picture.must_do.text);
    say("Our match", r.fix_picture.our_match, r.fix_picture.our_match.text);
    say("Why us", r.fix_picture.why_us, r.fix_picture.why_us.text);
    say("Value figure", r.value.figure, r.value.figure.text);
  }
  say("Decision maker", bc.power.decision_maker, bc.power.decision_maker.text);
  say("Budget holder", bc.power.budget_holder, bc.power.budget_holder.text);
  say("How they buy", bc.power.how_they_buy, bc.power.how_they_buy.text);
  say("Next step", bc.plan.next_step, bc.plan.next_step.text);
  const tackle = bc.tackle_next.map((t, i) => `${i + 1}. ${t.text} Ask: ${t.question}`);
  return [lines.join("\n"), tackle.length ? `TACKLE NEXT MEETING (the most valuable open questions, in order):\n${tackle.join("\n")}` : ""].filter(Boolean).join("\n");
}
