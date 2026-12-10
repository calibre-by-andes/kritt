/**
 * What the "Say next" coach remembers about one meeting, so it runs the whole conversation and not only the next question.
 * Pure functions plus a small in-memory store. No network, no database, and text is never logged.
 *
 * Three things live here:
 * - The ledger: for each ValueSelling topic, how often it was asked and what came back (confirmed, deflected, will check).
 *   Outcomes come from the model's own report each turn, with a plain heuristic filling in until it reports.
 * - The arc: opening, discovery, VisionMatch, value, power, plan, closed. The phase follows what is covered, the weakest area of
 *   the case and the time left, not the order of the script.
 * - The guards: no repeated line, no re-asked topic, a Share when the buyer asks for our view, and a hard stop once the
 *   next step is agreed and the closing line is said.
 */
import type { BusinessCase } from "./business-case-model.ts";
import { addressesObjection, DEFERRAL, deferrals, detectObjections, objectionKindOf, powerState, POWER_Q, reasks, type Deferral, type DetectedObjection, type PowerState } from "./meeting-signals.ts";

export const TOPICS = ["objective", "issue", "cause", "impact", "attempts", "fix_vision", "visionmatch", "value_figure", "personal_value", "decider", "budget", "buying_process", "next_step", "other"] as const;
export type Topic = (typeof TOPICS)[number];
export const TOPIC_LABEL: Record<Topic, string> = {
  objective: "Objective and timing",
  issue: "Business issue",
  cause: "Cause of the problems",
  impact: "Impact and cost",
  attempts: "What they tried",
  fix_vision: "Their picture of the fix",
  visionmatch: "Our fit (VisionMatch)",
  value_figure: "Value figure",
  personal_value: "Personal value",
  decider: "Decision maker",
  budget: "Budget",
  buying_process: "How they buy",
  next_step: "Next step",
  other: "Other",
};
export const PHASES = ["opening", "discovery", "visionmatch", "value", "power", "plan", "delivery", "closed"] as const;
export type Phase = (typeof PHASES)[number];
/** The topics of the discovery arc. A delivery meeting skips them: its meeting is the work between meetings, not what the buyer needs. */
export const DISCOVERY_TOPICS: readonly Topic[] = ["objective", "issue", "cause", "impact", "attempts"];
export const OUTCOMES = ["confirmed", "deflected", "will_check"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const CLOSED_NOTE = "Meeting closed: end it";

type Group = Exclude<Phase, "opening" | "closed" | "delivery">;
const GROUPS: Record<Group, Topic[]> = {
  discovery: ["objective", "issue", "cause", "impact", "attempts"],
  visionmatch: ["fix_vision", "visionmatch"],
  value: ["value_figure", "personal_value"],
  power: ["decider", "budget", "buying_process"],
  plan: ["next_step"],
};
const GROUP_ORDER: Group[] = ["discovery", "visionmatch", "value", "power", "plan"];
/** The case's factor names (and ours) to the phase that strengthens them. */
const FACTOR_GROUP: Record<string, Group> = { fit: "visionmatch", visionmatch: "visionmatch", value: "value", power: "power", plan: "plan" };

export type Reported = { gist: string; outcome: Outcome };
export type Objection = { text: string; handled: boolean };
export type NextStep = { state: "none" | "proposed" | "agreed"; who: boolean; when: boolean; why: boolean; action: boolean; text: string };
export type MeetingPlan = { goal: string; arc: string[]; pov: string; target_next_step: string; watch: string[] };
export type Issued = { say: string; alts: string[]; topic: Topic; type: string; /** A close line issued in close mode (not the one polite push). */ closing?: boolean };
export type Memory = {
  plan: MeetingPlan | null;
  planTried: boolean;
  reported: Partial<Record<Topic, Reported>>;
  objections: Objection[];
  nextStep: NextStep;
  issued: Issued[];
  /** How many close-type pushes for a stronger next step went out, and after which seller line (a refresh must not count twice). */
  pushes: number;
  pushAfter: string | null;
  /** The closing line was issued after this seller line (a key). Once the seller says anything later, the meeting is closed. */
  closeAfter: string | null;
  closed: boolean;
  touched: number;
  /** Delivery meetings: per workstream id, whether the buyer named an owner and a date for it. Monotonic, like the next step. */
  workstreams: Record<string, { owner: boolean; date: boolean }>;
  /** Delivery meetings: the model says the goal of the meeting is met. Monotonic. */
  goalMet: boolean;
};
export type Turn = { who: "seller" | "them"; speaker?: string; text: string };

const emptyNext = (): NextStep => ({ state: "none", who: false, when: false, why: false, action: false, text: "" });
export const newMemory = (now = 0): Memory => ({ plan: null, planTried: false, reported: {}, objections: [], nextStep: emptyNext(), issued: [], pushes: 0, pushAfter: null, closeAfter: null, closed: false, touched: now, workstreams: {}, goalMet: false });

// ---------- text similarity ----------

const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "is", "are", "was", "were", "be", "it", "that", "this", "with", "you", "your", "we", "our", "do", "does", "did", "what", "where", "how", "when", "who", "which", "would", "could", "can", "will", "have", "has", "at", "as", "by", "from", "so", "if", "than", "then", "about", "me", "my", "i", "us", "them", "they", "their"]);
/** Content words, crudely stemmed so "register" and "registered" match. */
export function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (w.length < 3 || STOP.has(w)) continue;
    out.add(w.length > 5 ? w.slice(0, 5) : w);
  }
  return out;
}
/** Cosine similarity of two lines over their content words, 0 to 1. */
export function similarity(a: string, b: string): number {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / Math.sqrt(x.size * y.size);
}
const REPEAT_AT = 0.6;
const ATTRIBUTE_AT = 0.4;

// ---------- reading the buyer ----------

const FAREWELL = /\b(thanks?|thank you|cheers)\b[^.?!]*\b(speak|talk|see you|catch up|chat)\b|\b(talk|speak) (to you )?(soon|after|then|later)\b|\b(goodbye|bye|take care)\b|\b(we('| a)re|i('m| am)) (about |almost )?(out of|at) time\b|\bat time\b|\bout of time\b|\b(have|need) to (go|run|jump|drop)\b/i;
const ASKS_VIEW = /\bwhere (do|would) you see\b|\bwhat('s| is| are) (your|the) (view|take|read|gap)\b|\bwhat do you think\b|\bhow do you see\b|\bwhat are you seeing\b|\bwhat would you (recommend|suggest|do)\b|\bso where\b|\bdo you see (a|any) (gap|fit)\b|\bwhere('s| is) the gap\b|\byour (view|take|read) on\b/i;
const CHECK_LATER = /\b(have to check|would (have to|need to) check|need to check|i('ll| will) check|check with|ask (the|my) team|get back to you|come back to you)\b/i;
const DEFLECT = /\b(i can'?t (say|give|name|commit|promise|add)|i don'?t (know|have)|no firm (view|picture)|not sure|i'?d rather not|not something i|isn'?t (my call|something)|can'?t say yet|don'?t have (a|an|the) )/i;

export const isFarewell = (text: string) => FAREWELL.test(text);
export const asksForView = (text: string) => ASKS_VIEW.test(text);
const heuristicOutcome = (reply: string): Outcome => (CHECK_LATER.test(reply) ? "will_check" : DEFLECT.test(reply) || DEFERRAL.test(reply) ? "deflected" : "confirmed");

const key = (t: Turn | undefined) => (t ? `${t.who}:${t.text}` : "");
const lastOf = (turns: Turn[], who: Turn["who"]) => [...turns].reverse().find((t) => t.who === who);

// ---------- the ledger ----------

export type LedgerEntry = { topic: Topic; asks: number; outcome: "open" | Outcome; gist: string; asked: string[]; from_case: boolean };

/** Which topic each seller line served, by matching it to a suggestion the coach issued. Idempotent: it reads the whole window each time. */
function attribute(mem: Memory, turns: Turn[]): { line: string; topic: Topic; type: string; reply: string }[] {
  const out: { line: string; topic: Topic; type: string; reply: string }[] = [];
  turns.forEach((t, i) => {
    if (t.who !== "seller") return;
    let best: Issued | null = null, score = 0;
    for (const s of mem.issued) {
      const v = Math.max(similarity(t.text, s.say), ...s.alts.map((a) => similarity(t.text, a)));
      if (v >= ATTRIBUTE_AT && v >= score) { best = s; score = v; }
    }
    if (!best) return;
    let reply = "";
    for (let j = i + 1; j < turns.length && turns[j].who === "them"; j++) reply += ` ${turns[j].text}`;
    out.push({ line: t.text, topic: best.topic, type: best.type, reply: reply.trim() });
  });
  return out;
}

/** The ledger of the meeting so far. The model's report wins; the plain heuristic covers an exchange it has not reported yet. */
export function buildLedger(mem: Memory, turns: Turn[], covered: Partial<Record<Topic, string>> = {}): Record<Topic, LedgerEntry> {
  const led = Object.fromEntries(TOPICS.map((t) => [t, { topic: t, asks: 0, outcome: "open", gist: "", asked: [], from_case: false } as LedgerEntry])) as Record<Topic, LedgerEntry>;
  for (const a of attribute(mem, turns)) {
    const e = led[a.topic];
    e.asks++;
    e.asked.push(a.line);
    if ((a.type === "open" || a.type === "probe") && a.reply) {
      const outcome = heuristicOutcome(a.reply);
      // An answer later in the meeting settles a topic that was only deflected before.
      if (e.outcome !== "confirmed") Object.assign(e, { outcome, gist: a.reply.slice(0, 140) });
    }
  }
  for (const [topic, r] of Object.entries(mem.reported) as [Topic, Reported][]) {
    const e = led[topic];
    if (!e) continue;
    if (e.outcome !== "confirmed" || r.outcome === "confirmed") Object.assign(e, { outcome: r.outcome, gist: r.gist || e.gist });
  }
  for (const [topic, gist] of Object.entries(covered) as [Topic, string][]) {
    const e = led[topic];
    if (e && e.outcome !== "confirmed") Object.assign(e, { outcome: "confirmed", gist: e.gist || gist, from_case: true });
  }
  return led;
}
const isCovered = (e: LedgerEntry) => e.outcome !== "open" && e.topic !== "other";

// ---------- what the case already settles ----------

type CheckView = { topics?: { id: string; checks: { id: string; status: string }[] }[] } | null;
export const CHECK_TOPIC: Record<string, Topic> = {
  "objective.goal": "objective", "objective.issue": "issue", "problems.cause": "cause", "problems.impact": "impact", "problems.tried": "attempts",
  "visionmatch.fix_view": "fix_vision", "visionmatch.match": "visionmatch", "value.metric": "value_figure", "value.cost_of_waiting": "impact", "value.personal": "personal_value",
  "power.decider": "decider", "power.others": "buying_process", "power.process": "buying_process", "plan.next_step": "next_step",
};
/** Topics the case, the prep checklist or the live board already hold as established. Hypotheses never count. */
export function coveredByCase(o: { bc?: BusinessCase | null; checklist?: { key: string; status: string; note: string }[]; view?: CheckView }): Partial<Record<Topic, string>> {
  const out: Partial<Record<Topic, string>> = {};
  const put = (t: Topic, gist: string) => { if (gist && !out[t]) out[t] = gist.slice(0, 140); };
  for (const c of o.checklist ?? []) if (c.status === "have" && CHECK_TOPIC[c.key]) put(CHECK_TOPIC[c.key], c.note || "established in prep");
  for (const t of o.view?.topics ?? []) for (const c of t.checks) if (c.status === "have" && CHECK_TOPIC[`${t.id}.${c.id}`]) put(CHECK_TOPIC[`${t.id}.${c.id}`], "on the board");
  const bc = o.bc;
  if (bc) {
    const ok = (b: { status: string }) => b.status === "confirmed";
    if (ok(bc.corporate_objective)) put("objective", bc.corporate_objective.text);
    for (const r of bc.rows) {
      if (ok(r.challenge)) put("issue", r.challenge.text);
      if (ok(r.fix_picture.must_do)) put("fix_vision", r.fix_picture.must_do.text);
      if (ok(r.fix_picture.our_match)) put("visionmatch", r.fix_picture.our_match.text);
      if (ok(r.value.figure)) put("value_figure", r.value.figure.text);
    }
    if (ok(bc.power.decision_maker)) put("decider", bc.power.decision_maker.text);
    if (ok(bc.power.budget_holder)) put("budget", bc.power.budget_holder.text);
    if (ok(bc.power.how_they_buy)) put("buying_process", bc.power.how_they_buy.text);
    if (ok(bc.plan.next_step)) put("next_step", bc.plan.next_step.text);
  }
  return out;
}

// ---------- time ----------

export type Clock = { mode: "real"; startedAt: number; slotMin: number } | { mode: "turns"; slotMin: number };
/** Share of the meeting left, 0 to 1. A real meeting runs on the clock; a practice runs on seller turns (its clock means nothing). */
export function timeLeft(clock: Clock, now: number, sellerTurns: number): number {
  const slot = Math.max(5, clock.slotMin || 30);
  const left = clock.mode === "real" ? 1 - (now - clock.startedAt) / (slot * 60_000) : 1 - sellerTurns / Math.min(28, Math.max(12, Math.round(slot * 0.5)));
  return Math.min(1, Math.max(0, left));
}

// ---------- the arc and the guards ----------

export type Mode = "normal" | "push" | "close" | "closed";
export type Analysis = {
  phase: Phase;
  mode: Mode;
  timeLeft: number;
  focus: Topic[];
  ledger: LedgerEntry[];
  mustShare: boolean;
  farewell: boolean;
  sellerLines: string[];
  /** Questions the buyer put off and has not reopened: settled for now, never asked again as they stand. */
  deferred: Deferral[];
  /** Recurring objections the buyer raised that no seller line has taken on yet. */
  openObjections: DetectedObjection[];
  power: PowerState;
  /** A delivery meeting: no discovery arc. `walk` is what is left to settle, in the order to take it; `goalMet` closes the meeting. */
  delivery: boolean;
  walk: DeliveryWork[];
  goalMet: boolean;
  text: string;
};
/** One workstream the delivery meeting walks: what the coach needs to name it and order it. */
export type DeliveryWork = { id: string; title: string; due?: string | null; /** Who on their side owns it, as the case already holds it. With a due day, the workstream is already settled. */ owner_them?: string };
export type AnalyseIn = { turns: Turn[]; now: number; clock: Clock; covered?: Partial<Record<Topic, string>>; weakest?: string; hasHypothesis?: boolean; /** Lines from the workspace profile for an open objection (its playbook entry, its alternatives entry). */ hints?: (kind: string, label: string, text?: string) => string[]; /** What the seller must leave this meeting with: the next-step target, whatever the meeting type. */ goal?: string; /** Present for a delivery meeting: its goal and the open workstreams to walk, those due soonest first. */ delivery?: { goal: string; work: DeliveryWork[] } };

const groupDone = (g: Group, led: Record<Topic, LedgerEntry>) => {
  const n = GROUPS[g].filter((t) => isCovered(led[t])).length;
  if (g === "discovery") return n >= 3 && (isCovered(led.issue) || isCovered(led.cause));
  if (g === "power") return isCovered(led.decider) && (isCovered(led.budget) || isCovered(led.buying_process));
  if (g === "value") return isCovered(led.value_figure);
  if (g === "visionmatch") return isCovered(led.visionmatch);
  return isCovered(led.next_step);
};

/** The next groups to work, weighing the weakest area and the time left. Power and the next step are never left for the last minute. */
function arcOrder(led: Record<Topic, LedgerEntry>, left: number, weakest?: string): Group[] {
  let order = [...GROUP_ORDER];
  const open = (g: Group) => !groupDone(g, led);
  const discoveryEnough = GROUPS.discovery.filter((t) => isCovered(led[t])).length >= 2;
  const weak = weakest ? FACTOR_GROUP[weakest] : undefined;
  if (weak && open(weak) && discoveryEnough && left > 0.45) order = [weak, ...order.filter((g) => g !== weak)];
  if (left <= 0.45) order = [...order.filter((g) => g === "power" || g === "plan"), ...order.filter((g) => g !== "power" && g !== "plan")];
  if (left <= 0.25) order = ["plan", ...order.filter((g) => g !== "plan")];
  return order;
}

/** The buyer said goodbye and a seller line after it closed (a goodbye of its own, or a close line the coach issued): the meeting is over for good. */
function sellerClosedAfterFarewell(mem: Memory, turns: Turn[]): boolean {
  const bye = turns.findIndex((t) => t.who === "them" && isFarewell(t.text));
  if (bye < 0) return false;
  return turns.some((t, j) => {
    if (j <= bye || t.who !== "seller") return false;
    if (isFarewell(t.text)) return true;
    return mem.issued.some((s) => s.closing && Math.max(similarity(t.text, s.say), ...s.alts.map((a) => similarity(t.text, a))) >= ATTRIBUTE_AT);
  });
}

/**
 * Where a delivery meeting stands: the workstreams still without an owner and a date (the buyer's own words, as the model reports them),
 * and whether the goal is met. With no goal written, the meeting is done once every workstream is settled. With a goal, only the model's report meets it.
 */
export function deliveryState(mem: Memory, d: { goal: string; work: DeliveryWork[] }): { walk: DeliveryWork[]; goalMet: boolean } {
  // A workstream that already holds their owner and a day was settled before this meeting: it is not walked again.
  for (const w of d.work) if (w.owner_them && w.due) mem.workstreams[w.id] = { owner: true, date: true };
  const walk = d.work.filter((w) => !(mem.workstreams[w.id]?.owner && mem.workstreams[w.id]?.date));
  return { walk, goalMet: mem.goalMet || (!d.goal && d.work.length > 0 && walk.length === 0) };
}

export function analyse(mem: Memory, i: AnalyseIn): Analysis {
  const led = buildLedger(mem, i.turns, i.covered);
  const deferred = deferrals(i.turns);
  const detected = detectObjections(i.turns);
  const openObjections = detected.filter((o) => !o.handled);
  const power = powerState(i.turns, { decider: Boolean(i.covered?.decider), funding: Boolean(i.covered?.budget || i.covered?.buying_process) });
  // The buyer says the decision is not theirs and nobody has named who decides: a deflected "who decides" does not settle Power.
  if (power.open) for (const t of GROUPS.power) if (!led[t].from_case) Object.assign(led[t], { outcome: "open", gist: "" });
  const sellerTurns = i.turns.filter((t) => t.who === "seller").length;
  const left = timeLeft(i.clock, i.now, sellerTurns);
  const lastSeller = key(lastOf(i.turns, "seller"));
  const buyerTail: Turn[] = [];
  for (let j = i.turns.length - 1; j >= 0 && i.turns[j].who === "them" && buyerTail.length < 3; j--) buyerTail.unshift(i.turns[j]);
  const farewell = buyerTail.some((t) => isFarewell(t.text));
  const mustShare = Boolean(i.hasHypothesis) && buyerTail.some((t) => asksForView(t.text));

  // Closing: an agreed next step (or a goodbye, or no time left) moves the meeting to its end. One polite push for a stronger step, then close.
  if (mem.closeAfter !== null && lastSeller !== mem.closeAfter) mem.closed = true;
  if (!mem.closed && sellerClosedAfterFarewell(mem, i.turns)) mem.closed = true;
  const ns = mem.nextStep;
  const timingDeferred = deferred.find((d) => d.kind === "timing");
  // A delivery meeting runs on its goal and its workstreams, not on the discovery arc: it closes once the goal is met, with no push for a stronger next step.
  // With no workstream to walk and no goal, there is nothing to deliver: the meeting runs the ordinary arc.
  const dv = i.delivery && (i.delivery.work.length || i.delivery.goal) ? deliveryState(mem, i.delivery) : null;
  const ending = dv ? dv.goalMet || farewell || left <= 0.05 : (ns.state === "agreed" && !power.open) || farewell || left <= 0.05;
  // A date the buyer already put off is not pushed for again: names alone make a step strong enough once the alternative was offered.
  const weak = !(ns.who && (ns.when || timingDeferred?.altUsed));
  const mode: Mode = mem.closed ? "closed" : ending ? (!dv && weak && mem.pushes < 1 ? "push" : "close") : "normal";

  let phase: Phase;
  if (mem.closed) phase = "closed";
  else if (mode !== "normal") phase = "plan";
  else if (dv) phase = "delivery";
  else if (power.open) phase = "power";
  else if (sellerTurns <= 1 && !Object.values(led).some((e) => isCovered(e) && !e.from_case)) phase = "opening";
  else phase = arcOrder(led, left, i.weakest).find((g) => !groupDone(g, led)) ?? "plan";

  const groups = arcOrder(led, left, i.weakest).filter((g) => !groupDone(g, led));
  const focus: Topic[] = dv ? [] : (power.open && mode === "normal" ? ["power" as Group, ...groups.filter((g) => g !== "power")] : groups).flatMap((g) => GROUPS[g].filter((t) => !isCovered(led[t]))).slice(0, 2);

  const blocked = TOPICS.filter((t) => t !== "other" && (led[t].outcome === "confirmed" || led[t].outcome === "will_check" || (led[t].outcome === "deflected" && led[t].asks >= 2)));
  const sellerQuestions = i.turns.slice(0, -8).filter((t) => t.who === "seller" && t.text.includes("?")).map((t) => t.text.slice(0, 90)).slice(-10);

  const lines: string[] = ["MEETING STATE", `PHASE: ${phase}. TIME LEFT: about ${Math.round(left * 100)}% (${i.clock.mode === "real" ? "clock" : "seller turns"}).`];
  const goal = i.delivery?.goal || i.goal || "";
  if (goal) lines.push(`GOAL OF THIS MEETING (what the seller must leave with): ${goal}.${dv ? ` Met: ${dv.goalMet ? "yes" : "no"}.` : ""}`);
  if (dv) {
    const total = i.delivery!.work.length;
    lines.push(total ? `WORKSTREAMS TO WALK (${dv.walk.length} of ${total} still need an owner and a date; due soonest first):` : "WORKSTREAMS TO WALK: none are open on this account.");
    for (const w of dv.walk.slice(0, 12)) lines.push(`- [${w.id}] ${w.title}${w.due ? ` (due ${w.due})` : ""}`);
  }
  if (mode === "normal" && focus.length) lines.push(`FOCUS NOW: ${focus.map((t) => TOPIC_LABEL[t]).join("; ")}.`);
  if (i.weakest && FACTOR_GROUP[i.weakest]) lines.push(`WEAKEST AREA IN THE CASE: ${i.weakest}.`);
  const touched = TOPICS.filter((t) => led[t].asks || led[t].outcome !== "open");
  lines.push(touched.length ? "LEDGER (asked and learned in this meeting; a covered topic is never asked again, only confirmed or built on):" : "LEDGER: nothing covered yet.");
  for (const t of touched) lines.push(`- ${TOPIC_LABEL[t]} [${t}]: ${led[t].outcome}${led[t].from_case ? " (already in the case)" : ""}, asked ${led[t].asks}x${led[t].gist ? `. Gist: ${led[t].gist}` : ""}`);
  const uncovered = TOPICS.filter((t) => t !== "other" && !isCovered(led[t]));
  if (uncovered.length) lines.push(`NOT YET COVERED: ${uncovered.map((t) => `${TOPIC_LABEL[t]} [${t}]`).join("; ")}.`);
  const reportedOnly = mem.objections.filter((o) => { const k = objectionKindOf(o.text); return !k || !detected.some((d) => d.kind === k); });
  const objectionList = [...detected.map((o) => `"${o.label}" (raised ${o.raised}x, ${o.handled ? "handled" : "OPEN"})`), ...reportedOnly.map((o) => `"${o.text}" (${o.handled ? "handled" : "OPEN"})`)];
  if (objectionList.length) lines.push(`OBJECTIONS: ${objectionList.join("; ")}.`);
  if (deferred.length) lines.push(`DEFERRED BY THE BUYER (settled for now; do not ask again unless they reopen it): ${deferred.map((d) => `"${d.question}" because "${d.reason}"`).join("; ")}.`);
  lines.push(`NEXT STEP: ${ns.state}${ns.text ? `, "${ns.text}"` : ""}. Named people: ${ns.who ? "yes" : "no"}. Date: ${ns.when ? "yes" : "no"}. Reason: ${ns.why ? "yes" : "no"}. Buyer's own action: ${ns.action ? "yes" : "no"}.${mem.plan?.target_next_step ? ` Target: ${goal || mem.plan.target_next_step}` : goal ? ` Target: ${goal}` : ""}`);

  const dir: string[] = [];
  if (mustShare) dir.push("THE BUYER JUST ASKED FOR OUR VIEW. The type must be share. Give a short, concrete point of view from the VISIONMATCH HYPOTHESIS in the case, in at most two short sentences, as how you read it so far. Then end with one confirm question in their words. Never say you have no view.");
  else if (phase === "visionmatch" && !mem.issued.some((s) => s.type === "share")) dir.push("The problem is clear enough. Offer our point of view now (type share) from the VISIONMATCH HYPOTHESIS, then confirm it with them.");
  if (mode === "normal" && !mustShare && openObjections.length) {
    const o = [...openObjections].sort((a, b) => b.raised - a.raised)[0];
    const hint = (i.hints?.(o.kind, o.label, o.reply) ?? []).join(" ");
    if (o.stage === "answered") dir.push(`THE BUYER JUST REVEALED WHAT IT COSTS ("${o.reply}"), on the objection "${o.label}". Your next line must handle it (type handle): use their answer to contrast with the value, as opportunity cost, in their words: what that time, those people or that money would not do instead. Do not move on, do not ask another question about the cost, and do not pitch features. ${hint}`.trim());
    else dir.push(`OBJECTION OPEN: "${o.label}", raised ${o.raised}x${o.raised > 1 ? ", so it was ignored once already. Do not let it go again" : ""}. Your next line must handle it (type handle), before any other topic: ${o.how} ${hint}`.trim());
  } else if (mode === "normal" && !mustShare && !dv && power.open) {
    dir.push("POWER IS OPEN AND THE BUYER SAYS THE DECISION IS NOT THEIRS. Your next line must ask directly but conversationally who decides and who holds the budget, and how a purchase like this gets approved. First acknowledge their position in a few words, then one question that covers who decides and funds and how it is approved. Do not propose the next step until this is answered.");
  }
  if (deferred.length) dir.push("Never ask a deferred question again as it stands. Propose a way around it instead, for example offer to hold both options, give a dated nudge, or ask what would let them decide.");
  if (timingDeferred) dir.push(timingDeferred.altUsed ? "THE BUYER PUT OFF TIMING AND YOU ALREADY OFFERED ONE ALTERNATIVE. Do not ask about a date, a day, a window, a reply-by or a hold again, in any words. Let it go and move on." : "THE BUYER PUT OFF TIMING. A reworded ask about the same date is the same question. You may offer ONE alternative that costs them nothing, such as a hold you can release. After that, never ask about timing again.");
  if (mode === "push" && power.open) dir.push("THE MEETING IS ENDING AND THE BUYER SAYS THE DECISION IS NOT THEIRS. Do not ask who should join. Politely, in type close: thank them, then ask who decides and who funds a purchase like this and how it gets approved. One question, last.");
  else if (mode === "push") dir.push(`A NEXT STEP IS AGREED OR THE MEETING IS ENDING, but it is weak (no named people${timingDeferred ? "" : " or no date"}). Politely push back once, in type close: thank them, then ask who should be part of it${timingDeferred ? "" : " and for a date or a window"}, with the reason it matters. Do not accept a vague wait or no names without offering one concrete option${timingDeferred ? "" : ", such as a short slot you hold, a date you propose, or a dated nudge"}. One question, last.`);
  if (dv && mode === "normal") {
    const [now, next] = dv.walk;
    dir.push(now
      ? `DELIVERY MEETING. Skip discovery: no questions about their business issue, causes, impact or what they tried. Take the workstream "${now.title}" [${now.id}] now. Say in a few words where it stands from the case, then ask one question that gets a named owner on their side and a date. One workstream at a time${next ? `; when it has an owner and a date, move to "${next.title}"` : ""}. Report each workstream the buyer settles in the workstreams field.`
      : "DELIVERY MEETING. Skip discovery. Every workstream has an owner and a date, or none is open: check the goal of the meeting is met in their words, then close.");
  }
  if (mode === "close" && dv) dir.push(`CLOSE NOW. Type close. ${dv.goalMet ? "The goal of the meeting is met." : "Time is up or the buyer is leaving."} Say back in their words what was agreed, with the owner and the date of each workstream, name any that is still open, thank them, and end. No new question about the case. Two or three short sentences.`);
  else if (mode === "close") dir.push("CLOSE NOW. Type close. Confirm the next step in their words (who, what, when and what they will do), thank them, and end. No new question about the case. Two or three short sentences.");
  if (mode === "normal" && !dv && ns.state === "proposed") dir.push("A next step is only proposed. Tighten it: named people, a date, a reason and the buyer's own action.");
  if (left <= 0.45 && mode === "normal" && !dv) dir.push("Time is short. Fill Power and the next step before going deeper on anything else.");
  if (blocked.length) dir.push(`Do not ask about these topics again: ${blocked.map((t) => `${t} (${led[t].outcome})`).join(", ")}. If one was only deflected, change the angle once (offer a range or an example to react to) or move on.`);
  if (dir.length) lines.push("DIRECTIVES:", ...dir.map((d) => `- ${d}`));
  if (sellerQuestions.length) lines.push("EARLIER SELLER QUESTIONS (never reuse or paraphrase):", ...sellerQuestions.map((q) => `- ${q}`));

  return { phase, mode, timeLeft: left, focus, ledger: touched.map((t) => led[t]), mustShare, farewell, sellerLines: i.turns.filter((t) => t.who === "seller").map((t) => t.text), deferred, openObjections, power, delivery: Boolean(dv), walk: dv?.walk ?? [], goalMet: dv?.goalMet ?? false, text: lines.join("\n") };
}

// ---------- what people said about themselves in the introductions ----------

/** What each introduction item sounds like when it is asked for. A line that asks for one the person already gave is a re-ask. */
const HARVEST_ASK: Record<string, RegExp> = {
  role: /\b(what(?:'s| is| are) your (?:role|title|position)|what do you do|what does your role|how long have you been (?:in|with|at)|tell me about your role)\b/i,
  mandate: /\b(what(?:'s| is) your (?:mandate|remit)|what are you (?:responsible|accountable) for|what does your team (?:own|do|cover|look after)|what do you own|what is in your remit)\b/i,
  priority: /\b(what(?:'s| is) your (?:top |main |first )?priorit|what are you (?:most )?focused on|what matters (?:most )?to you|what is most important (?:to|for) you)/i,
  timing: /\b(when do you need|by when|what(?:'s| is) (?:the|your) (?:timeline|deadline|timeframe)|when (?:does|would) this need|how soon)\b/i,
  sponsor: /\b(who(?:'s| is) the (?:executive )?sponsor|who sponsors|who (?:owns|holds) the budget|are you the (?:sponsor|budget))\b/i,
};
/** The harvested kind this line asks for again, or null. Only questions count; a statement that repeats the item is fine. */
export function asksHarvested(say: string, harvested: { kind: string }[] = []): string | null {
  if (!/[?\u061f]/.test(say)) return null;
  for (const h of harvested) if (HARVEST_ASK[h.kind]?.test(say)) return h.kind;
  return null;
}

// ---------- checking a suggestion ----------

export type Verdict = { ok: true } | { ok: false; reason: string; hard: boolean };
/** Whether a suggested line may go to the seller. Close lines are exempt from the repeat rules; a confirm, share or handle may revisit a covered topic. */
export function verdictOf(s: { say: string; type: string; topic: Topic }, a: Analysis, mem: Memory, turns: Turn[], covered: Partial<Record<Topic, string>> = {}, harvested: { kind: string }[] = []): Verdict {
  // A delivery meeting never runs the discovery arc: an open or probe line on a discovery topic is refused, whatever the ledger says.
  if (a.delivery && (s.type === "open" || s.type === "probe") && DISCOVERY_TOPICS.includes(s.topic)) return { ok: false, reason: "this is a delivery meeting: skip discovery and walk the workstreams, getting an owner and a date for each", hard: true };
  if (s.type !== "close") {
    const again = asksHarvested(s.say, harvested);
    if (again) return { ok: false, reason: `the person already said their ${again} in the introductions (confirmed in their words); use it instead of asking again`, hard: true };
  }
  if (s.type !== "close") {
    const worst = Math.max(0, ...a.sellerLines.map((l) => similarity(l, s.say)));
    if (worst >= REPEAT_AT) return { ok: false, reason: "it repeats a line the seller already used", hard: true };
    const e = buildLedger(mem, turns, covered)[s.topic];
    if (s.topic !== "other" && (s.type === "open" || s.type === "probe")) {
      if (e.outcome === "confirmed" || e.outcome === "will_check") return { ok: false, reason: `the topic ${s.topic} is already covered (${e.outcome})`, hard: true };
      if (e.outcome === "deflected" && (e.asks >= 2 || e.asked.some((q) => similarity(q, s.say) >= 0.5))) return { ok: false, reason: `the topic ${s.topic} was deflected${e.asks >= 2 ? " twice" : ""}; change the angle or move on`, hard: true };
    }
  }
  if (s.type !== "share" && !(s.type === "close" && a.mode === "close")) {
    const again = reasks(s.say, a.deferred);
    if (again) return { ok: false, reason: `the buyer already put off "${again.question}" (${again.reason}); do not ask it again, propose a way around it such as holding both options`, hard: true };
  }
  if (a.mode === "normal" && !a.mustShare) {
    const o = [...a.openObjections].sort((x, y) => y.raised - x.raised)[0];
    if (o && (s.type !== "handle" || !addressesObjection(o.kind, s.say, o.stage))) return { ok: false, reason: o.stage === "answered" ? `the buyer just said what "${o.label}" would cost ("${o.reply}"), so this must use it to contrast with the value (opportunity cost), not move on` : `the buyer's objection "${o.label}" is still open, so this must handle it: ${o.how}`, hard: false };
    if (!o && a.power.open && !POWER_Q.test(s.say)) return { ok: false, reason: "the buyer said the decision is not theirs, so ask who decides, who funds it and how it gets approved before anything else", hard: false };
  }
  if (a.mustShare && s.type !== "share") return { ok: false, reason: "the buyer asked for our view, so this must be a share from the VisionMatch hypothesis", hard: false };
  if (a.mode === "push" && s.type === "close" && a.power.open && !POWER_Q.test(s.say)) return { ok: false, reason: "the buyer said the decision is not theirs, so the push must ask who decides, who funds a purchase like this and how it gets approved, not who should join", hard: false };
  if ((a.mode === "push" || a.mode === "close") && s.type !== "close") return { ok: false, reason: a.mode === "push" ? "the next step is weak, so push once politely (type close)" : "the next step is agreed, so close (type close)", hard: false };
  return { ok: true };
}

// ---------- the model's report ----------

const clip = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, n) : "");
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const asList = (v: unknown): unknown[] => {
  if (typeof v === "string") { try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; } }
  return Array.isArray(v) ? v : [];
};
export const isTopic = (v: unknown): v is Topic => TOPICS.includes(v as Topic);

/** Fold what the model reported about the exchange so far into the memory. Unknown topics and outcomes are ignored. */
export function applyReport(mem: Memory, raw: Record<string, unknown> | null): void {
  if (!raw) return;
  for (const l of asList(raw.learned)) {
    const o = asObj(l);
    if (!isTopic(o.topic) || o.topic === "other" || !OUTCOMES.includes(o.outcome as Outcome)) continue;
    const prev = mem.reported[o.topic];
    if (prev?.outcome === "confirmed" && o.outcome !== "confirmed") continue;
    mem.reported[o.topic] = { gist: clip(o.gist, 160), outcome: o.outcome as Outcome };
  }
  for (const x of asList(raw.objections)) {
    const o = asObj(x);
    const text = clip(o.text, 120);
    if (!text) continue;
    const at = mem.objections.find((m) => similarity(m.text, text) >= 0.6);
    if (at) at.handled = o.handled === true || at.handled;
    else if (mem.objections.length < 12) mem.objections.push({ text, handled: o.handled === true });
  }
  // Delivery meetings: the workstreams the buyer settled (an owner, a date) and whether the goal is met. Monotonic: a later report never un-settles one.
  for (const x of asList(raw.workstreams)) {
    const o = asObj(x);
    const id = clip(o.id, 64);
    if (!id) continue;
    const prev = mem.workstreams[id] ?? { owner: false, date: false };
    if (Object.keys(mem.workstreams).length < 60 || mem.workstreams[id]) mem.workstreams[id] = { owner: prev.owner || o.owner === true, date: prev.date || o.date === true };
  }
  if (raw.goal_met === true) mem.goalMet = true;
  const ns = asObj(raw.next_step);
  const state = ns.state === "agreed" || ns.state === "proposed" ? ns.state : null;
  if (state) {
    // Monotonic: a model that forgets to repeat an agreed step does not reopen the meeting.
    const rank = { none: 0, proposed: 1, agreed: 2 };
    if (rank[state] >= rank[mem.nextStep.state]) mem.nextStep = { state, who: ns.who === true, when: ns.when === true, why: ns.why === true, action: ns.action === true, text: clip(ns.text, 160) || mem.nextStep.text };
  }
}

// ---------- the store ----------

/** Meeting memories, in process. A restart forgets them; the ledger then rebuilds from the transcript and the plan is written again. */
export function createMemoryStore(max = 300) {
  const map = new Map<string, Memory>();
  return {
    get(k: string, now: number): Memory {
      let m = map.get(k);
      if (!m) {
        if (map.size >= max) {
          const oldest = [...map.entries()].sort((a, b) => a[1].touched - b[1].touched)[0];
          if (oldest) map.delete(oldest[0]);
        }
        m = newMemory(now);
        map.set(k, m);
      }
      m.touched = now;
      return m;
    },
    peek: (k: string) => map.get(k),
    forget: (k: string) => void map.delete(k),
    size: () => map.size,
  };
}
export type MemoryStore = ReturnType<typeof createMemoryStore>;
