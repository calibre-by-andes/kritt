/**
 * Re-projection. A deal stores evidence by intent; a method pack is a view over it. `projectPack` turns the same evidence into the
 * pack's checks, factor scores, "Say next" list and stage gates. Switching packs changes the view and nothing else. The adapters at
 * the end turn the three places evidence lives (board items, the live station, the business case) into the common `Evidence` list.
 */
import { resolveLang, type Lang } from "../i18n.ts";
import { INTENTS, intentsFor, type Intent } from "./intents.ts";
import type { ItemLabel, Localized, MethodPack, PackCheck, ScoringRule } from "./types.ts";

export type Evidence = { intent: Intent; label: ItemLabel; ref: string; text?: string };
export type CheckState = "have" | "ask" | "missing";

const RANK: Record<ItemLabel, number> = { GUESS: 1, MENTIONED: 2, CONFIRMED: 3, EVIDENCED: 4, CO_OWNED: 4 };
const text = (t: Localized, lang: Lang): string => t[lang] ?? t.en;

export type ProjectedCheck = { ref: string; id: string; topic: string; label: string; question: string; state: CheckState; evidence: string[]; note: string };
export type ProjectedFactor = { key: string; label: string; topic: string; score: number; have: number; total: number; checks: { ref: string; label: string; state: CheckState }[] };
export type Projection = {
  pack: { id: string; name: string; version: string };
  language: Lang;
  topics: { id: string; title: string; opener: string; have: number; total: number; checks: ProjectedCheck[] }[];
  factors: ProjectedFactor[];
  weakest: { factor: string; check: string | null; question: string | null } | null;
  say_next: { ref: string; topic: string; label: string; question: string }[];
  stages: { id: string; label: string; open: boolean; blocked_by: string[] }[];
};

function checkState(c: PackCheck, evidence: readonly Evidence[]): { state: CheckState; refs: string[]; note: string } {
  const hits = evidence.filter((e) => c.intents.includes(e.intent));
  if (!hits.length) return { state: "missing", refs: [], note: "" };
  const good = hits.filter((e) => c.evidence.includes(e.label)).sort((a, b) => RANK[b.label] - RANK[a.label]);
  const use = good.length ? good : [...hits].sort((a, b) => RANK[b.label] - RANK[a.label]);
  return { state: good.length ? "have" : "ask", refs: [...new Set(use.map((e) => e.ref))], note: use.find((e) => e.text)?.text ?? "" };
}

/** The 0 to 3 score of one factor from the states of its checks. See `ScoringRule`. */
export function scoreFactor(rule: ScoringRule, checks: readonly { id: string; state: CheckState }[]): number {
  const have = checks.filter((c) => c.state === "have").length;
  const touched = checks.filter((c) => c.state !== "missing").length;
  switch (rule.rule) {
    case "all":
      return have === checks.length ? 3 : touched === checks.length ? 2 : touched > 0 ? 1 : 0;
    case "any":
      return have >= 1 ? 3 : touched >= 1 ? 2 : 0;
    case "count":
      return have >= rule.n ? 3 : touched >= rule.n ? 2 : touched > 0 ? 1 : 0;
    case "weighted": {
      const sum = checks.reduce((n, c) => n + (rule.weights[c.id] ?? 1) * (c.state === "have" ? 1 : c.state === "ask" ? 0.5 : 0), 0);
      return rule.thresholds.filter((t) => sum >= t).length;
    }
  }
}

export function projectPack(pack: MethodPack, evidence: readonly Evidence[], language = "en"): Projection {
  const lang = resolveLang(language);
  const states = new Map<string, ReturnType<typeof checkState>>();
  const topics = pack.topics.map((t) => {
    const checks: ProjectedCheck[] = t.checks.map((c) => {
      const s = checkState(c, evidence);
      states.set(`${t.id}.${c.id}`, s);
      return { ref: `${t.id}.${c.id}`, id: c.id, topic: t.id, label: text(c.label, lang), question: text(c.question, lang), state: s.state, evidence: s.refs, note: s.note };
    });
    return { id: t.id, title: text(t.title, lang), opener: text(t.opener, lang), have: checks.filter((c) => c.state === "have").length, total: checks.length, checks };
  });
  const byTopic = new Map(topics.map((t) => [t.id, t]));

  const factors: ProjectedFactor[] = pack.factors.map((f) => {
    const t = byTopic.get(f.topic)!;
    const score = scoreFactor(f.scoring, t.checks);
    return { key: f.key, label: text(f.label, lang), topic: f.topic, score, have: t.have, total: t.total, checks: t.checks.map((c) => ({ ref: c.ref, label: c.label, state: c.state })) };
  });

  const order = [...pack.factors].sort((a, b) => a.tieRank - b.tieRank);
  const lowest = factors.length ? Math.min(...factors.map((f) => f.score)) : 0;
  const weakKey = factors.length ? (order.find((f) => factors.find((x) => x.key === f.key)!.score === lowest)?.key ?? null) : null;
  const weakFactor = factors.find((f) => f.key === weakKey);
  const firstOpen = weakFactor ? topics.find((t) => t.id === weakFactor.topic)!.checks.find((c) => c.state !== "have") : undefined;
  const weakest = weakFactor ? { factor: weakFactor.key, check: firstOpen?.label ?? null, question: firstOpen?.question ?? null } : null;

  const flat = topics.flatMap((t) => t.checks);
  const sayOrder = pack.say_next.length ? pack.say_next : flat.map((c) => c.ref);
  const say_next = [...sayOrder, ...flat.map((c) => c.ref).filter((r) => !sayOrder.includes(r))]
    .map((ref) => flat.find((c) => c.ref === ref)!)
    .filter((c) => c.state !== "have")
    .slice(0, 3)
    .map((c) => ({ ref: c.ref, topic: c.topic, label: c.label, question: c.question }));

  const stages = pack.stages.map((s) => {
    const blocked_by = s.requires.filter((r) => states.get(r)?.state !== "have");
    return { id: s.id, label: text(s.label, lang), open: blocked_by.length === 0, blocked_by };
  });

  return { pack: { id: pack.id, name: pack.name, version: pack.version }, language: lang, topics, factors, weakest, say_next, stages };
}

/** Per intent: how many pieces of evidence, and the strongest label. The raw layer under every pack. */
export function intentSummary(evidence: readonly Evidence[]): { intent: Intent; count: number; best: ItemLabel | null; refs: string[] }[] {
  return INTENTS.map((intent) => {
    const hits = evidence.filter((e) => e.intent === intent);
    const best = hits.reduce<ItemLabel | null>((b, e) => (!b || RANK[e.label] > RANK[b] ? e.label : b), null);
    return { intent, count: hits.length, best, refs: [...new Set(hits.map((e) => e.ref))] };
  });
}

// ---------- adapters: where evidence lives ----------

type ItemLike = { id: string; field: string; text: string; label: ItemLabel; status: string; intents?: readonly Intent[] };
/** Board items: the active ones, each under the intents stored on it (or, for an item written before intents, its card's default). */
export function itemEvidence(items: readonly ItemLike[]): Evidence[] {
  return items
    .filter((i) => i.status === "active")
    .flatMap((i) => (i.intents ?? intentsFor(i.field, i.text)).map((intent) => ({ intent, label: i.label, ref: `item:${i.id}`, text: i.text })));
}

type StationChecks = Record<string, { status: "have" | "ask" | "missing"; note: string }>;
/**
 * The live station: every check that was heard is evidence under the intents of the check that wrote it. `writer` is the pack the
 * station's check keys belong to. A heard check counts as CONFIRMED; one that is only to be asked counts as MENTIONED.
 */
export function stationEvidence(checks: StationChecks, writer: MethodPack): Evidence[] {
  const out: Evidence[] = [];
  for (const t of writer.topics)
    for (const c of t.checks) {
      const s = checks[`${t.id}.${c.id}`];
      if (!s || s.status === "missing") continue;
      for (const intent of c.intents) out.push({ intent, label: s.status === "have" ? "CONFIRMED" : "MENTIONED", ref: `station:${t.id}.${c.id}`, text: s.note });
    }
  return out;
}

type Node = { id: string; status: string; sources?: { prep_case_id?: string }[]; text?: string; name?: string; value?: string };
const labelOf = (n: Node): ItemLabel | null => {
  if (n.status === "confirmed") return "CONFIRMED";
  if (n.status !== "hypothesis") return null;
  return n.sources?.some((s) => !s.prep_case_id) ? "MENTIONED" : "GUESS";
};
type BcLike = {
  corporate_objective: Node;
  mission_critical_priorities: Node[];
  rows: { challenge: Node & { consequence_of_inaction?: string }; initiative: Node; our_resource_plan: Node; anticipated_roi: Node; fix_picture: { must_do: Node; our_match: Node; why_us: Node }; value: { metrics: Node[]; figure: Node; personal_value: Node[] } }[];
  power: { decision_maker: Node; budget_holder: Node; influencers: Node[]; blockers: Node[]; how_they_buy: Node };
  plan: { next_step: Node; mutual_plan: Node[]; decision_timeline: Node };
};
/** The business case tree: each node under the intents of its place in the tree. A node with no stated text, or contradicted, is not evidence. */
export function businessCaseEvidence(bc: BcLike): Evidence[] {
  const out: Evidence[] = [];
  const put = (n: Node | undefined, ...intents: Intent[]) => {
    if (!n) return;
    const label = labelOf(n);
    const t = n.text ?? n.name ?? n.value ?? "";
    if (!label || !t.trim()) return;
    for (const intent of intents) out.push({ intent, label, ref: `bc:${n.id}`, text: t });
  };
  put(bc.corporate_objective, "situation");
  for (const m of bc.mission_critical_priorities) put(m, "situation");
  for (const r of bc.rows) {
    put(r.challenge, "problem", ...(r.challenge.consequence_of_inaction ? (["impact"] as Intent[]) : []));
    put(r.initiative, "situation");
    put(r.our_resource_plan, "plan");
    put(r.anticipated_roi, "impact");
    put(r.fix_picture.must_do, "solution_fit");
    put(r.fix_picture.our_match, "solution_fit");
    put(r.fix_picture.why_us, "differentiation");
    for (const m of r.value.metrics) put(m, "impact");
    put(r.value.figure, "impact");
    for (const p of r.value.personal_value) put(p, "impact", "champion");
  }
  put(bc.power.decision_maker, "decision_power");
  put(bc.power.budget_holder, "decision_power");
  for (const i of bc.power.influencers) put(i, "champion");
  for (const b of bc.power.blockers) put(b, "risk", "decision_power");
  put(bc.power.how_they_buy, "decision_process");
  put(bc.plan.next_step, "plan");
  for (const m of bc.plan.mutual_plan) put(m, "plan");
  put(bc.plan.decision_timeline, "decision_process");
  return out;
}
