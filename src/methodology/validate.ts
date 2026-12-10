import { LANG_CODES, type Lang } from "../i18n.ts";
import { CORE_INTENTS, INTENTS_VERSION, isIntent, type Intent } from "./intents.ts";
import { ITEM_LABELS, type ItemLabel, type Localized, type MethodPack, type PackWarning, type ScoringRule } from "./types.ts";

const ID = /^[a-z][a-z0-9_]{1,31}$/;
const METHOD_ID = /^[a-z][a-z0-9-]{1,31}$/;
const RESERVED_TOPIC = new Set(["other"]);
export const LIMITS = { topics: 8, checks: 6, factors: 6, stages: 6, text: 200, summary: 400, hint: 400 };

const fail = (where: string, why: string): never => {
  throw new Error(`Method pack ${where}: ${why}`);
};
const rec = (v: unknown, where: string): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(where, "must be an object."));
const list = (v: unknown, where: string, min: number, max: number): unknown[] => (Array.isArray(v) && v.length >= min && v.length <= max ? v : fail(where, `must be a list of ${min} to ${max} items.`));
const text = (v: unknown, where: string, max = LIMITS.text): string => {
  if (typeof v !== "string" || !v.trim() || v.length > max || /[\u0000-\u001f]/.test(v)) fail(where, `must be a short text with no control characters (at most ${max}).`);
  return (v as string).trim();
};

/** A text per language. English is required, and so is every language the pack declares. Other supported languages may be present. */
function localized(v: unknown, where: string, languages: readonly Lang[]): Localized {
  const o = rec(v, where);
  const out: Record<string, string> = { en: text(o.en, `${where}.en`) };
  for (const [k, val] of Object.entries(o)) {
    if (k === "en") continue;
    if (!(LANG_CODES as readonly string[]).includes(k)) fail(where, `"${k}" is not a language Kritt supports.`);
    out[k] = text(val, `${where}.${k}`);
  }
  for (const l of languages) if (!out[l]) fail(`${where}.${l}`, `is missing. The pack declares "${l}", so every text needs it.`);
  return out as Localized;
}

function scoring(v: unknown, where: string, checkIds: Set<string>): ScoringRule {
  const o = rec(v, where);
  switch (o.rule) {
    case "all":
      return { rule: "all" };
    case "any":
      return { rule: "any" };
    case "count": {
      const n = o.n;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > checkIds.size) fail(`${where}.n`, `must be a whole number from 1 to ${checkIds.size} (the checks in the topic).`);
      return { rule: "count", n: n as number };
    }
    case "weighted": {
      const w = rec(o.weights, `${where}.weights`);
      const weights: Record<string, number> = {};
      for (const [id, val] of Object.entries(w)) {
        if (!checkIds.has(id)) fail(`${where}.weights.${id}`, "is not a check of the topic.");
        if (typeof val !== "number" || !(val > 0) || val > 100) fail(`${where}.weights.${id}`, "must be a number above 0 and at most 100.");
        weights[id] = val as number;
      }
      const t = o.thresholds;
      const ok = Array.isArray(t) && t.length === 3 && t.every((x) => typeof x === "number" && x > 0) && t[0] < t[1] && t[1] < t[2];
      if (!ok) fail(`${where}.thresholds`, "must be three rising numbers above 0.");
      return { rule: "weighted", weights, thresholds: t as [number, number, number] };
    }
    default:
      return fail(`${where}.rule`, 'must be "all", "any", "count" or "weighted".');
  }
}

/**
 * Checks a pack from a file or from code. Throws an Error that names the first problem (an unknown intent, a missing translation, a bad
 * scoring rule, a reference to a check that does not exist). Returns the clean pack and the warnings: an intent the pack never reads.
 */
export function validatePack(input: unknown): { pack: MethodPack; warnings: PackWarning[] } {
  const o = rec(input, "file");
  if (o.schema !== 2) fail("schema", "must be 2.");
  const id = typeof o.id === "string" && METHOD_ID.test(o.id) ? o.id : fail("id", "must be 2 to 32 lower-case letters, digits or dashes, starting with a letter.");
  if (o.intents !== INTENTS_VERSION) fail("intents", `must be "${INTENTS_VERSION}".`);
  const languages = list(o.languages ?? [], "languages", 0, LANG_CODES.length).map((l, i) => ((LANG_CODES as readonly string[]).includes(l as string) && l !== "en" ? (l as Lang) : fail(`languages[${i}]`, 'must be a supported language other than "en" (English is always required).')));
  if (new Set(languages).size !== languages.length) fail("languages", "names a language twice.");

  const topicIds = new Set<string>();
  const refs = new Set<string>();
  const checkIdsOf = new Map<string, Set<string>>();
  const covered = new Set<Intent>();
  const topics = list(o.topics, "topics", 1, LIMITS.topics).map((raw, i) => {
    const t = rec(raw, `topics[${i}]`);
    const tid = typeof t.id === "string" && ID.test(t.id) && !RESERVED_TOPIC.has(t.id) ? t.id : fail(`topics[${i}].id`, 'must be lower-case letters, digits or underscores, and not "other".');
    if (topicIds.has(tid)) fail(`topics[${i}].id`, `"${tid}" is used twice.`);
    topicIds.add(tid);
    const checkIds = new Set<string>();
    const checks = list(t.checks, `topics[${i}].checks`, 1, LIMITS.checks).map((c, j) => {
      const where = `topics[${i}].checks[${j}]`;
      const co = rec(c, where);
      const cid = typeof co.id === "string" && ID.test(co.id) ? co.id : fail(`${where}.id`, "must be lower-case letters, digits or underscores.");
      if (checkIds.has(cid)) fail(`${where}.id`, `"${cid}" is used twice in this topic.`);
      checkIds.add(cid);
      refs.add(`${tid}.${cid}`);
      const intents = list(co.intents, `${where}.intents`, 1, 4).map((x, k) => (isIntent(x) ? x : fail(`${where}.intents[${k}]`, `"${String(x)}" is not an intent of ${INTENTS_VERSION}.`)));
      for (const x of intents) covered.add(x);
      const evidence = list(co.evidence, `${where}.evidence`, 1, ITEM_LABELS.length).map((x, k) => ((ITEM_LABELS as readonly unknown[]).includes(x) ? (x as ItemLabel) : fail(`${where}.evidence[${k}]`, `must be one of ${ITEM_LABELS.join(", ")}.`)));
      const check: MethodPack["topics"][number]["checks"][number] = { id: cid, label: localized(co.label, `${where}.label`, languages), question: localized(co.question, `${where}.question`, languages), intents: [...new Set(intents)], evidence: [...new Set(evidence)] };
      if (co.hint !== undefined) check.hint = text(co.hint, `${where}.hint`, LIMITS.hint);
      return check;
    });
    checkIdsOf.set(tid, checkIds);
    return { id: tid, title: localized(t.title, `topics[${i}].title`, languages), opener: localized(t.opener, `topics[${i}].opener`, languages), checks };
  });

  const keys = new Set<string>();
  const ranks = new Set<number>();
  const factors = list(o.factors ?? [], "factors", 0, LIMITS.factors).map((raw, i) => {
    const f = rec(raw, `factors[${i}]`);
    const key = typeof f.key === "string" && ID.test(f.key) ? f.key : fail(`factors[${i}].key`, "must be lower-case letters, digits or underscores.");
    if (keys.has(key)) fail(`factors[${i}].key`, `"${key}" is used twice.`);
    keys.add(key);
    const topic = typeof f.topic === "string" && topicIds.has(f.topic) ? f.topic : fail(`factors[${i}].topic`, "must name a topic of this pack.");
    const rank = f.tieRank;
    const tieRank = typeof rank === "number" && Number.isInteger(rank) && rank >= 1 && rank <= 99 && !ranks.has(rank) ? rank : fail(`factors[${i}].tieRank`, "must be a whole number from 1 to 99 that no other factor uses.");
    ranks.add(tieRank);
    return { key, label: localized(f.label, `factors[${i}].label`, languages), topic: topic as string, tieRank: tieRank as number, scoring: scoring(f.scoring ?? { rule: "all" }, `factors[${i}].scoring`, checkIdsOf.get(topic as string)!) };
  });

  const stageIds = new Set<string>();
  const stages = list(o.stages ?? [], "stages", 0, LIMITS.stages).map((raw, i) => {
    const s = rec(raw, `stages[${i}]`);
    const sid = typeof s.id === "string" && ID.test(s.id) ? s.id : fail(`stages[${i}].id`, "must be lower-case letters, digits or underscores.");
    if (stageIds.has(sid)) fail(`stages[${i}].id`, `"${sid}" is used twice.`);
    stageIds.add(sid);
    const requires = list(s.requires, `stages[${i}].requires`, 1, 18).map((r, k) => (typeof r === "string" && refs.has(r) ? r : fail(`stages[${i}].requires[${k}]`, `"${String(r)}" is not a check of this pack (use topic.check).`)));
    return { id: sid, label: localized(s.label, `stages[${i}].label`, languages), requires: [...new Set(requires)] };
  });

  const say = list(o.say_next ?? [], "say_next", 0, 40).map((r, k) => (typeof r === "string" && refs.has(r) ? r : fail(`say_next[${k}]`, `"${String(r)}" is not a check of this pack (use topic.check).`)));
  if (new Set(say).size !== say.length) fail("say_next", "names a check twice.");

  const warnings: PackWarning[] = CORE_INTENTS.filter((i) => !covered.has(i)).map((intent) => ({ code: "uncovered_intent" as const, intent, message: `No check reads the core intent "${intent}". Evidence filed under it will not show in this pack.` }));
  if (!factors.length) warnings.push({ code: "no_factors", message: "The pack has no scored factors, so no score or weakest line is shown." });

  const pack: MethodPack = {
    schema: 2,
    id,
    name: text(o.name, "name", 80),
    version: text(o.version, "version", 32),
    summary: text(o.summary, "summary", LIMITS.summary),
    owner: text(o.owner, "owner", 120),
    licence: text(o.licence, "licence", 160),
    intents: INTENTS_VERSION,
    languages,
    topics,
    factors,
    stages,
    say_next: say as string[],
  };
  return { pack, warnings };
}

/** Like `validatePack`, for callers that only need the pack. */
export const validateMethodology = (input: unknown): MethodPack => validatePack(input).pack;
