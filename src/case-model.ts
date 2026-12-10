/**
 * The case model of a meeting prep case: goal, attendees, stakeholders (with a ValueSelling ValuePrompter each), the
 * Qualified Prospect checklist, hard lines and assets. Pure functions: normalise whatever the model or the editor sends
 * into a valid, size-capped model. No network, no database, no logging of text.
 */
import { TOPICS, type CheckStatus } from "./station.ts";

export const POWERS = ["decision_maker", "sponsor", "champion", "influencer", "user", "blocker"] as const;
export type Power = (typeof POWERS)[number];
export const ASSET_KINDS = ["demo", "file", "explainer"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
/** Names the model may cite besides uploaded files. */
export const CONTEXT_SOURCES = ["Twenty notes", "Twenty people", "Earlier boards"] as const;

export type Attendee = { name: string; role: string; source: string };
export type ValuePrompter = { business_issue: string; problems: string[]; visionmatch: string; value: string; power: string; plan: string };
/** The four ValueSelling factors of the Qualified Prospect formula, in order. Each is scored 0 to 4 (0 nothing, 1 guess, 2 mentioned, 3 confirmed, 4 evidenced or co-owned). */
export const FACTORS = [
  { key: "visionmatch", label: "VisionMatch (fit)" },
  { key: "value", label: "Value" },
  { key: "power", label: "Power" },
  { key: "plan", label: "Plan" },
] as const;
export type FactorKey = (typeof FACTORS)[number]["key"];
export type FactorScore = { score: number | null; reason: string; source: string };
/** Order that breaks a tie for "weakest": the factor that is hardest to repair first. */
const TIE_ORDER: FactorKey[] = ["power", "plan", "value", "visionmatch"];
export type Stakeholder = {
  id: string;
  name: string;
  role: string;
  /** One or more roles, e.g. sponsor and influencer. */
  powers: Power[];
  cares_about: string[];
  visionmatch: string;
  value_business: string[];
  value_personal: string[];
  objections: string[];
  how_they_talk: string;
  relationships: string[];
  sources: string[];
  vp: ValuePrompter;
};
export type QCheck = { key: string; status: CheckStatus; note: string; question: string; source: string };
export type HardLine = { text: string; source: string };
export type Asset = { kind: AssetKind; name: string; note: string; source: string };
export type StopCondition = { text: string; source: string };
/** A fact the files disagree on, or that is not confirmed: check it before saying it. */
export type VerifyFlag = { text: string; conflict: string; source: string };
export type CaseModel = {
  summary: string;
  goal: string;
  slot_min: number | null;
  our_attendees: Attendee[];
  their_attendees: Attendee[];
  stakeholders: Stakeholder[];
  checklist: QCheck[];
  scores: Record<FactorKey, FactorScore>;
  weakest: FactorKey | "";
  verdict: string;
  stop_conditions: StopCondition[];
  verify_flags: VerifyFlag[];
  hard_lines: HardLine[];
  assets: Asset[];
};

/** The 18 Qualified Prospect checks, in station order, as "topic.check" keys with their English labels. */
export const CHECKLIST_KEYS: { key: string; topic: string; label: string }[] = TOPICS.flatMap((t) => t.checks.map((c) => ({ key: `${t.id}.${c.id}`, topic: t.title.en, label: c.label.en })));

export const LIMITS = { stakeholders: 12, attendees: 12, list: 8, assets: 20, hardLines: 20, short: 160, text: 600, long: 1200 };

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, max) : "");
const list = (v: unknown, max: number, len: number): string[] => (Array.isArray(v) ? v : []).map((x) => str(x, len)).filter(Boolean).slice(0, max);
const norm = (s: string) => s.normalize("NFKD").toLowerCase().replace(/\s+/g, " ").trim();

export type NormalizeOptions = {
  /** Names a fact may cite. Anything else is dropped to "" so the editor shows "No source". Seller edits pass `trust` instead. */
  sources?: string[];
  trust?: boolean;
};

export const emptyScores = (): CaseModel["scores"] => Object.fromEntries(FACTORS.map((f) => [f.key, { score: null, reason: "", source: "" }])) as CaseModel["scores"];

/** The weakest scored factor. A model's own pick (`hint`) stands when it is tied for lowest; otherwise ties go by TIE_ORDER. "" when nothing is scored. */
export function resolveWeakest(scores: CaseModel["scores"], hint?: unknown): FactorKey | "" {
  const scored = FACTORS.map((f) => f.key).filter((k) => typeof scores[k]?.score === "number");
  if (!scored.length) return "";
  const min = Math.min(...scored.map((k) => scores[k].score as number));
  const tied = scored.filter((k) => scores[k].score === min);
  return tied.find((k) => k === hint) ?? TIE_ORDER.find((k) => tied.includes(k))!;
}

export function emptyModel(): CaseModel {
  return {
    summary: "",
    goal: "",
    slot_min: null,
    our_attendees: [],
    their_attendees: [],
    stakeholders: [],
    checklist: CHECKLIST_KEYS.map((c) => ({ key: c.key, status: "missing" as CheckStatus, note: "", question: "", source: "" })),
    scores: emptyScores(),
    weakest: "",
    verdict: "",
    stop_conditions: [],
    verify_flags: [],
    hard_lines: [],
    assets: [],
  };
}

export function emptyStakeholder(id: string): Stakeholder {
  return { id, name: "", role: "", powers: ["influencer"], cares_about: [], visionmatch: "", value_business: [], value_personal: [], objections: [], how_they_talk: "", relationships: [], sources: [], vp: { business_issue: "", problems: [], visionmatch: "", value: "", power: "", plan: "" } };
}

/** Roles from `powers` (a list) or, in versions saved before multi-select, from `power` (one value). Never empty. */
function powersOf(o: Record<string, unknown>): Power[] {
  const raw = Array.isArray(o.powers) ? o.powers : [o.power];
  const out = POWERS.filter((p) => raw.includes(p));
  return out.length ? out : ["influencer"];
}

export function normalizeModel(raw: unknown, opts: NormalizeOptions = {}): CaseModel {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const allowed = new Map((opts.sources ?? []).map((s) => [norm(s), s]));
  for (const c of CONTEXT_SOURCES) allowed.set(norm(c), c);
  const cite = (v: unknown): string => {
    const s = str(v, 200);
    if (!s) return "";
    if (opts.trust) return s;
    return allowed.get(norm(s)) ?? "";
  };
  const citeAll = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).map(cite).filter(Boolean))].slice(0, 6);
  const attendees = (v: unknown): Attendee[] =>
    (Array.isArray(v) ? v : []).flatMap((a) => {
      const o = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
      const name = str(o.name, 100);
      return name ? [{ name, role: str(o.role, LIMITS.short), source: cite(o.source) }] : [];
    }).slice(0, LIMITS.attendees);

  const usedIds = new Set<string>();
  const stakeholders: Stakeholder[] = (Array.isArray(r.stakeholders) ? r.stakeholders : []).slice(0, LIMITS.stakeholders).map((x, i) => {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const vp = (o.vp && typeof o.vp === "object" ? o.vp : o.value_prompter && typeof o.value_prompter === "object" ? o.value_prompter : {}) as Record<string, unknown>;
    let id = str(o.id, 24);
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(id) || usedIds.has(id)) {
      id = `s${i + 1}`;
      while (usedIds.has(id)) id += "x";
    }
    usedIds.add(id);
    return {
      id,
      name: str(o.name, 100),
      role: str(o.role, LIMITS.short),
      powers: powersOf(o),
      cares_about: list(o.cares_about, LIMITS.list, LIMITS.text),
      visionmatch: str(o.visionmatch, LIMITS.text),
      value_business: list(o.value_business, LIMITS.list, LIMITS.text),
      value_personal: list(o.value_personal, LIMITS.list, LIMITS.text),
      objections: list(o.objections, LIMITS.list, LIMITS.text),
      how_they_talk: str(o.how_they_talk, LIMITS.text),
      relationships: list(o.relationships, LIMITS.list, LIMITS.short),
      sources: citeAll(o.sources),
      vp: {
        business_issue: str(vp.business_issue, LIMITS.text),
        problems: list(vp.problems, LIMITS.list, LIMITS.text),
        visionmatch: str(vp.visionmatch, LIMITS.text),
        value: str(vp.value, LIMITS.text),
        power: str(vp.power, LIMITS.text),
        plan: str(vp.plan, LIMITS.text),
      },
    };
  });

  const byKey = new Map((Array.isArray(r.checklist) ? r.checklist : []).map((c) => [str((c as Record<string, unknown>)?.key, 60), c as Record<string, unknown>]));
  const checklist: QCheck[] = CHECKLIST_KEYS.map(({ key }) => {
    const o = byKey.get(key) ?? {};
    const status: CheckStatus = o.status === "have" || o.status === "ask" ? o.status : "missing";
    const note = str(o.note, LIMITS.text);
    // A "have" with nothing written and no source is not a fact. Only a seller edit may keep it.
    const source = cite(o.source);
    const kept: CheckStatus = status === "have" && !opts.trust && (!note || !source) ? "ask" : status;
    return { key, status: kept, note, question: str(o.question, LIMITS.text), source };
  });

  const rawScores = (r.scores && typeof r.scores === "object" ? r.scores : {}) as Record<string, unknown>;
  const scores = emptyScores();
  for (const { key } of FACTORS) {
    const o = (rawScores[key] && typeof rawScores[key] === "object" ? rawScores[key] : {}) as Record<string, unknown>;
    const n = o.score === null || o.score === undefined || o.score === "" ? NaN : Math.round(Number(o.score));
    scores[key] = { score: Number.isFinite(n) ? Math.min(4, Math.max(0, n)) : null, reason: str(o.reason, LIMITS.text), source: cite(o.source) };
  }
  const slot = Math.round(Number(r.slot_min));
  return {
    summary: str(r.summary, LIMITS.long),
    goal: str(r.goal, LIMITS.text),
    slot_min: Number.isFinite(slot) && slot >= 5 && slot <= 480 ? slot : null,
    our_attendees: attendees(r.our_attendees),
    their_attendees: attendees(r.their_attendees),
    stakeholders,
    checklist,
    scores,
    weakest: resolveWeakest(scores, r.weakest),
    verdict: str(r.verdict, LIMITS.text),
    stop_conditions: (Array.isArray(r.stop_conditions) ? r.stop_conditions : []).flatMap((h) => {
      const o = (typeof h === "string" ? { text: h } : h && typeof h === "object" ? h : {}) as Record<string, unknown>;
      const text = str(o.text, LIMITS.text);
      return text ? [{ text, source: cite(o.source) }] : [];
    }).slice(0, LIMITS.list),
    verify_flags: (Array.isArray(r.verify_flags) ? r.verify_flags : []).flatMap((h) => {
      const o = (typeof h === "string" ? { text: h } : h && typeof h === "object" ? h : {}) as Record<string, unknown>;
      const text = str(o.text, LIMITS.text);
      return text ? [{ text, conflict: str(o.conflict, LIMITS.text), source: cite(o.source) }] : [];
    }).slice(0, LIMITS.hardLines),
    hard_lines: (Array.isArray(r.hard_lines) ? r.hard_lines : []).flatMap((h) => {
      const o = (typeof h === "string" ? { text: h } : h && typeof h === "object" ? h : {}) as Record<string, unknown>;
      const text = str(o.text, LIMITS.text);
      return text ? [{ text, source: cite(o.source) }] : [];
    }).slice(0, LIMITS.hardLines),
    assets: (Array.isArray(r.assets) ? r.assets : []).flatMap((a) => {
      const o = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
      const name = str(o.name, 160);
      return name ? [{ kind: ASSET_KINDS.find((k) => k === o.kind) ?? "file", name, note: str(o.note, LIMITS.text), source: cite(o.source) }] : [];
    }).slice(0, LIMITS.assets),
  };
}

/** Open gaps as questions: every check that is not "have", with its question or the check label as a fallback. */
export function gapsOf(model: CaseModel): { key: string; label: string; question: string }[] {
  return model.checklist
    .filter((c) => c.status !== "have")
    .map((c) => {
      const meta = CHECKLIST_KEYS.find((k) => k.key === c.key)!;
      return { key: c.key, label: meta.label, question: c.question || `${meta.label}?` };
    });
}
