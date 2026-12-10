/**
 * Deterministic readings of the buyer for the "Say next" coach, so the guards do not depend on the model noticing.
 * Pure functions over the turns. No network, and text is never logged.
 *
 * - Deferrals: a question the buyer put off ("can't pick a date yet"). It is settled for now and is not asked again unless the buyer reopens it.
 * - Objections: recurring objections (build in house, price, incumbent) stay open until a seller line addresses them.
 *   The list is data: add an entry to OBJECTION_KINDS to track another one.
 * - Power: the buyer says the decision is not theirs while Power is still open.
 * - Timing: reworded asks about one commitment (a date, timing, a reply-by day) are one question. One put-off, then one alternative, then let go.
 */
import { similarity, type Turn } from "./meeting-memory.ts";

const clip = (t: string, n: number) => t.replace(/\s+/g, " ").trim().slice(0, n);

/** The buyer's lines after seller turn `i`, up to the next seller turn. */
function replyAfter(turns: Turn[], i: number): { text: string; end: number } {
  let text = "";
  let j = i + 1;
  for (; j < turns.length && turns[j].who === "them"; j++) text += ` ${turns[j].text}`;
  return { text: text.trim(), end: j };
}

// ---------- deferrals ----------

/** The buyer puts a question off: cannot say yet, needs to check, will come back, not theirs to decide. */
export const DEFERRAL = /\b(can(?:'|’)?t|cannot|can not|unable to|not able to) (?:\w+ ){0,2}(pick|choose|decide|commit|confirm|say|name|promise|give)\b|\bnot (?:really )?sure (?:yet|just yet|right now)\b|\b(don(?:'|’)?t|do not) know (?:yet|just yet)\b|\bnot (?:yet )?decided\b|\b(haven(?:'|’)?t|have not) decided\b|\bneed(?:s)? to (check|ask|confirm|clear|talk|look)\b|\b(have|has) to (check|ask|clear)\b|\b(let|have) me (come|get) back\b|\bcome back to (you|that|this)\b|\bget back to you\b|\b(?:it(?:'|’)?s |that(?:'|’)?s |this is )?not (?:really )?(?:my|mine) (?:call|decision|to (?:decide|say|commit))\b|\btoo early (to|for)\b|\bnot something i can\b|\bcan(?:'|’)?t say yet\b/i;
/** The buyer says the decision, or the budget, is not theirs. */
export const NOT_DECIDER = /\b(?:it(?:'|’)?s|that(?:'|’)?s|this is|is|isn(?:'|’)?t|not) (?:not )?(?:really )?(?:my|mine) (?:call|decision|budget|to decide|to sign|to approve)\b|\b(?:decision|call|budget) (?:isn(?:'|’)?t|is not|wasn(?:'|’)?t|is never) (?:really )?(?:mine|with me|my)\b|\bnot (?:really )?(?:my|mine) (?:call|decision|budget)\b|\b(?:i(?:'|’)?m|i am) not the (?:decision|decider|one who (?:decides|signs|approves)|budget|one deciding)\b|\b(?:not|isn(?:'|’)?t) (?:up to|for) me\b|\b(?:someone|somebody|others?|the (?:board|committee|cio|cto|cfo|ceo|steering group|leadership|management)|my (?:boss|manager|director|vp)) (?:else |above me |higher up )?(?:decides?|signs?|approves?|owns? the budget|holds? the budget|has to (?:sign|approve|decide))\b|\babove my (?:level|pay ?grade)\b|\bdecision (?:is )?(?:made )?(?:higher|above|elsewhere)\b/i;
/** A seller question about who decides, who funds, or how such a purchase is approved. */
export const POWER_Q = /\b(who (?:else )?(?:decides?|signs?|approves?|holds?|owns?|funds?|pays|would decide|makes the decision|has the final say|signs off)|decision[- ]?makers?|who(?:'|’)?s? (?:the )?(?:budget|funding)|(?:who|which team|which function) .{0,40}(?:budget|fund)|budget (?:holder|owner)|how (?:do|does|would|did|will) .{0,50}(?:approve|approved|approval|buy|buys|purchase|purchased|procure|sign off|get signed)|(?:approval|buying|purchasing|procurement|sign[- ]?off) (?:process|path|route|steps?)|goes through (?:approval|procurement))\b/i;
/** A line that offers a way around a put-off question instead of asking it again. */
const WAY_AROUND = /\b(hold|holding|reserve|reserving|pencil|penciled|pencilled|tentative|tentatively|placeholder|block|blocking|both|either way|in the meantime)\b/i;

/** A seller question about when: a date, timing, a reply-by day, a hold or a slot. Reworded asks about one commitment all match. */
export const TIMING_ASK = /\b(when|what (?:day|date|time|month|week|quarter)|which (?:day|date|quarter|month|week)|by when|how soon|dates?|deadline|timing|time ?frame|reply[- ]by|get back to (?:us|me)|hear (?:back )?from|(?:next|this|early|mid|late) (?:week|month|year|quarter)|end of (?:the |this )?(?:week|month|quarter|year)|year[- ]end|q[1-4]|january|february|march|april|may|june|july|august|september|october|november|december|hold|holding|slot|calendar|book(?:ing)?|schedule|window)\b/i;

export type Deferral = { question: string; reason: string; /** "timing": every reworded ask about the same commitment. */ kind?: "timing"; /** Timing only: the one alternative (a releasable hold) was already offered. */ altUsed?: boolean };

/** The question sentence of a line: the last one with a question mark, else the whole line. */
export function questionOf(text: string): string {
  const parts = text.split(/(?<=[.!?؟])\s+/).filter(Boolean);
  return [...parts].reverse().find((p) => /[?؟]/.test(p)) ?? text;
}

/** Questions the buyer put off and has not reopened. A power question answered with "that is not my call" is a redirect, not a deferral. */
export function deferrals(turns: Turn[]): Deferral[] {
  const out: Deferral[] = [];
  turns.forEach((t, i) => {
    if (t.who !== "seller" || !/[?؟]/.test(t.text)) return;
    const reply = replyAfter(turns, i);
    if (!reply.text || !DEFERRAL.test(reply.text)) return;
    const q = questionOf(t.text);
    if (POWER_Q.test(q) && NOT_DECIDER.test(reply.text)) return;
    // Reopened: the buyer comes back to the question after the next seller line.
    const reopened = turns.slice(reply.end + 1).some((x) => x.who === "them" && similarity(x.text, q) >= 0.25);
    if (!reopened) out.push({ question: q, reason: clip(reply.text, 140) });
  });
  return mergeTiming(turns, out);
}

/**
 * Reworded asks about the same commitment are one question. When the last timing ask of the meeting was put off, the timing entries
 * become one: after the first put-off the seller may offer one alternative (a hold), then must let it go.
 */
function mergeTiming(turns: Turn[], out: Deferral[]): Deferral[] {
  const timing = (q: string) => TIMING_ASK.test(q);
  const rest = out.filter((d) => !timing(d.question));
  const asks = turns.map((t, i) => (t.who === "seller" && /[?؟]/.test(t.text) && timing(questionOf(t.text)) ? i : -1)).filter((i) => i >= 0);
  const mine = out.filter((d) => timing(d.question));
  if (!asks.length || !mine.length) return rest;
  const lastQ = questionOf(turns[asks[asks.length - 1]].text);
  const last = mine[mine.length - 1];
  if (last.question !== lastQ) return rest; // a later timing ask got an answer: the commitment is not put off
  const firstDeferred = asks.find((i) => mine.some((d) => d.question === questionOf(turns[i].text)));
  const altUsed = firstDeferred !== undefined && asks.some((i) => i > firstDeferred && WAY_AROUND.test(turns[i].text));
  return [...rest, { question: last.question, reason: last.reason, kind: "timing", altUsed }];
}

/** The deferred question a line asks again, if any. A line that offers a way around it (hold both dates) passes once; a timing ask passes once as an alternative, then never. */
export function reasks(say: string, deferred: Deferral[]): Deferral | null {
  const q = questionOf(say);
  const sameTiming = deferred.find((d) => d.kind === "timing");
  if (sameTiming && TIMING_ASK.test(q) && (!WAY_AROUND.test(say) || sameTiming.altUsed)) return sameTiming;
  if (!deferred.length || WAY_AROUND.test(say)) return null;
  return deferred.filter((d) => d.kind !== "timing").find((d) => similarity(d.question, q) >= 0.5) ?? null;
}

// ---------- objections ----------

export type ObjectionKind = {
  id: string;
  label: string;
  /** The buyer raises it. */
  raised: RegExp;
  /** A seller line that takes it on. */
  addressed: RegExp;
  /** How to answer it, ValueSelling style: acknowledge, probe, then contrast with value. */
  how: string;
  /** When set, a probe is not the end: the buyer's answer that reveals a cost needs one more seller line that contrasts it with value. */
  cost?: RegExp;
  contrast?: RegExp;
};
export const OBJECTION_KINDS: ObjectionKind[] = [
  {
    id: "build",
    label: "We would build it ourselves",
    raised: /\b(?:build|building|develop|developing|make|write|do)(?: it| this| that| one| something| our own| a (?:tool|solution|version))?\s*(?:ourselves|ourself|ourselves|themselves|in[- ]?house|internally)\b|\bin[- ]?house\b|\bour own (?:team|developers|engineers|devs|solution|tool|version|build)\b|\b(?:we|we(?:'|’)?d|we would|we could|we can|we(?:'|’)?ll) (?:probably |just |likely |simply |maybe )?(?:build|develop|make) (?:it|this|that|our own|something)\b/i,
    addressed: /(?=.*\b(?:build|building|built|in[- ]?house|develop|yourselves|your own)\b)(?=.*\b(?:people|team|engineers?|developers?|time|months?|years?|upkeep|maintain|maintenance|maintaining|run(?:ning)? it|keep(?:ing)? it|else|instead|cost)\b)/i,
    how: "acknowledge that building is a fair option in a few words, then ask ONE probe question about what building it would take: the people, the time, the upkeep, and what else that team would not do. Save the contrast with value for after they answer. Do not argue and do not pitch yet.",
    cost: /\b(same people|those people|would not|wouldn(?:'|’)?t|won(?:'|’)?t|couldn(?:'|’)?t|can(?:'|’)?t|no (?:capacity|bandwidth|time)|capacity|bandwidth|stretched|busy|months?|years?|weeks?|fte|engineers?|developers?|maintain|maintenance|upkeep|expensive|costs?|else|other (?:work|projects?|patterns?|priorit\w+)|next (?:pattern|project|one))\b/i,
    contrast: /\b(instead|rather than|otherwise|opportunity|free(?:s|d|ing)? (?:up|them|that|those)|what else|next (?:pattern|project|priority|one)|worth|value|payback|return|spend (?:their|that|those|your)|would (?:not )?get done)\b/i,
  },
  {
    id: "price",
    label: "It is too expensive or out of budget",
    raised: /\b(?:too (?:expensive|pricey|costly)|(?:out of|over|beyond|not in) (?:our |the )?budget|can(?:'|’)?t afford|(?:sounds|seems|looks|feels) (?:expensive|pricey|costly))\b/i,
    addressed: /(?=.*\b(?:cost|price|pricing|budget|invest|investment|afford|expensive)\b)(?=.*\b(?:value|return|payback|worth|saving|savings|gain|compare|compared|against|versus|today|currently|waiting)\b)/i,
    how: "acknowledge the concern in a few words, ask ONE probe question about what the problem costs them today (money, time, risk), then contrast that figure with the value. Never discount.",
  },
  {
    id: "incumbent",
    label: "We already have a system for this",
    raised: /\bwe already (?:have|use|run|own)\b|\balready (?:have|using|run(?:ning)?) (?:a|an|something|one)\b|\bour (?:current|existing) (?:system|vendor|tool|supplier|platform|setup)\b/i,
    addressed: /(?=.*\b(?:already|current|currently|existing|today|use|using|have)\b)(?=.*\b(?:gap|missing|miss|work|works|working|well|doesn(?:'|’)?t|not|where|what|how|instead|alongside|on top|beyond)\b)/i,
    how: "acknowledge what they have in a few words, ask ONE probe question about where it falls short today (what it does not cover, what people work around), then contrast with what only we bring.",
  },
];
const kindOf = (id: string) => OBJECTION_KINDS.find((k) => k.id === id)!;

/** open: not taken on yet. probed: a seller line asked about it. answered: the buyer revealed a cost and nobody contrasted it yet. contrasted: done. */
export type ObjectionStage = "open" | "probed" | "answered" | "contrasted";
export type DetectedObjection = { kind: string; label: string; how: string; raised: number; handled: boolean; stage: ObjectionStage; /** The buyer's own words about what it costs, when the stage is answered. */ reply: string };

/** The recurring objections in the buyer's lines. Open until a seller line after the last time it was raised takes it on. Kinds with a cost and a contrast stay open until the buyer's revealed cost is contrasted with value. */
export function detectObjections(turns: Turn[]): DetectedObjection[] {
  const out: DetectedObjection[] = [];
  const prevSeller = (i: number) => {
    for (let j = i - 1; j >= 0; j--) if (turns[j].who === "seller") return j;
    return -1;
  };
  for (const k of OBJECTION_KINDS) {
    let last = -1;
    let count = 0;
    turns.forEach((t, i) => {
      if (t.who !== "them" || !k.raised.test(t.text)) return;
      // The buyer's answer to our probe may use the same words ("our own team would not..."): it is an answer, not a new objection.
      const p = prevSeller(i);
      if (k.cost && last >= 0 && p > last && k.addressed.test(turns[p].text) && k.cost.test(t.text)) return;
      last = i;
      count++;
    });
    if (!count) continue;
    const probedAt = turns.findIndex((t, i) => i > last && t.who === "seller" && k.addressed.test(t.text));
    let stage: ObjectionStage = probedAt < 0 ? "open" : "probed";
    let reply = "";
    if (probedAt >= 0 && k.cost && k.contrast) {
      const r = replyAfter(turns, probedAt);
      if (r.text && k.cost.test(r.text)) {
        reply = clip(r.text, 200);
        stage = turns.some((t, i) => i >= r.end && t.who === "seller" && k.contrast!.test(t.text)) ? "contrasted" : "answered";
      }
    } else if (probedAt >= 0) stage = "contrasted";
    out.push({ kind: k.id, label: k.label, how: k.how, raised: count, handled: stage === "probed" || stage === "contrasted", stage, reply });
  }
  return out;
}
/** Which listed objection a free-text objection is, so the model's report and the detector do not list it twice. */
export const objectionKindOf = (text: string): string | null => OBJECTION_KINDS.find((k) => k.raised.test(text))?.id ?? null;
/** Whether a suggested line takes on the objection. */
export const addressesObjection = (kind: string, say: string, stage?: ObjectionStage): boolean => {
  const k = kindOf(kind);
  return stage === "answered" && k.contrast ? k.contrast.test(say) : k.addressed.test(say);
};

// ---------- power ----------

export type PowerState = { signalled: boolean; answered: boolean; open: boolean; /** Power questions asked since the buyer said the decision is not theirs. Two are enough: then the coach lets it go. */ asks: number };
/** Power is open when the buyer says the decision is not theirs and nobody has told us who decides, who funds and how it is approved. */
export function powerState(turns: Turn[], caseSettles: { decider?: boolean; funding?: boolean }): PowerState {
  const signalled = turns.some((t) => t.who === "them" && NOT_DECIDER.test(t.text));
  const asked = turns.some((t, i) => {
    if (t.who !== "seller" || !POWER_Q.test(t.text)) return false;
    const r = replyAfter(turns, i).text;
    return Boolean(r) && !NOT_DECIDER.test(r) && !DEFERRAL.test(r);
  });
  const answered = asked || Boolean(caseSettles.decider && caseSettles.funding);
  const from = turns.findIndex((t) => t.who === "them" && NOT_DECIDER.test(t.text));
  const asks = from < 0 ? 0 : turns.filter((t, i) => i > from && t.who === "seller" && POWER_Q.test(t.text)).length;
  // "Who should join the next session" is not a Power question (POWER_Q needs decide, fund or approve), so it never settles Power.
  return { signalled, answered, open: signalled && !answered && asks < 2, asks };
}
