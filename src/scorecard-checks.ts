/**
 * Which of the case's checks a rehearsal filled, from one place. The scorecard's "filled" count, its per-topic bars and its "missed" list
 * all come from the set this returns, so they cannot contradict each other.
 *
 * Sources, in the order they are read:
 * - the practice board (the station read the transcript),
 * - the case model (already established before the meeting),
 * - the meeting memory from the coach (ledger of confirmed topics, an agreed next step), rebuilt from the transcript when the memory is gone,
 * - the scorer's own list of covered questions,
 * - two plain transcript readings: other people named (power.others) and a dated next step the buyer accepted (plan.next_step).
 * Text is never logged.
 */
import type { CaseModel } from "./case-model.ts";
import { buildLedger, CHECK_TOPIC, newMemory, type Memory, type Turn } from "./meeting-memory.ts";

type BoardView = { topics: { id: string; checks: { id: string; status: string }[] }[] };

const DATE_WORDS = /\b(\d{1,2}(?::\d{2})?\s?(?:am|pm)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|next (?:week|month|monday|tuesday|wednesday|thursday|friday)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}|\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|\d{4}-\d{2}-\d{2})\b/i;
const ACCEPTS = /\b(works|work for me|sounds good|sounds great|agreed|let(?:'|’)?s do|see you|confirmed|perfect|fine by me|go ahead|yes please|that(?:'|’)?s fine|good for me)\b/i;
const OTHERS = /\b(my (?:team|boss|manager|director|colleagues?)|our (?:team|legal|procurement|security|finance|it|compliance|quality)|(?:legal|procurement|security|finance|compliance|the board|the committee|steering group)\b.{0,30}\b(?:review|sign|approve|involved|join|look))\b/i;

const sellerOnly = (t: { role: string }) => t.role === "seller";

/** A dated next step that the buyer accepted: a seller line with a date, answered with a yes. */
function acceptedDate(turns: Turn[]): boolean {
  return turns.some((t, i) => {
    if (t.who !== "seller" || !DATE_WORDS.test(t.text)) return false;
    let reply = "";
    for (let j = i + 1; j < turns.length && turns[j].who === "them"; j++) reply += ` ${turns[j].text}`;
    return ACCEPTS.test(reply);
  });
}

export type ChecksIn = {
  view: BoardView;
  model: CaseModel;
  turns: { role: string; speaker: string; text: string }[];
  /** The coach's meeting memory for this rehearsal, if it is still around. */
  memory?: Memory | null;
  /** Check keys the scorer said the seller covered. */
  scored?: Iterable<string>;
  /** Names of the stakeholders the prospect plays, so they do not count as "others". */
  playedNames?: string[];
};

/** The keys of every check that the rehearsal filled. */
export function settledChecks(i: ChecksIn): Set<string> {
  const out = new Set<string>();
  for (const t of i.view.topics) for (const c of t.checks) if (c.status === "have") out.add(`${t.id}.${c.id}`);
  for (const c of i.model.checklist) if (c.status === "have") out.add(c.key);
  for (const k of i.scored ?? []) out.add(k);

  const turns: Turn[] = i.turns.map((t) => ({ who: sellerOnly(t) ? "seller" : "them", speaker: t.speaker, text: t.text }));
  const mem = i.memory ?? newMemory();
  const ledger = buildLedger(mem, turns);
  for (const [key, topic] of Object.entries(CHECK_TOPIC)) if (ledger[topic].outcome === "confirmed") out.add(key);
  if (mem.nextStep.state === "agreed" || acceptedDate(turns)) out.add("plan.next_step");

  const played = new Set((i.playedNames ?? []).map((n) => n.toLowerCase()));
  const others = i.model.stakeholders.map((s) => s.name).filter((n) => n && !played.has(n.toLowerCase()));
  const said = turns.map((t) => t.text.toLowerCase());
  if (said.some((t) => OTHERS.test(t) || others.some((n) => t.includes(n.toLowerCase())))) out.add("power.others");
  return out;
}
