import { LANG_CODES } from "../i18n.ts";
import type { Localized, Methodology } from "./types.ts";

const ID = /^[a-z][a-z0-9_]{1,31}$/;
const METHOD_ID = /^[a-z][a-z0-9-]{1,31}$/;
const RESERVED_TOPIC = new Set(["other"]);
export const LIMITS = { topics: 8, checks: 6, factors: 6, text: 200, summary: 400 };

const fail = (where: string, why: string): never => {
  throw new Error(`Methodology ${where}: ${why}`);
};
const rec = (v: unknown, where: string): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(where, "must be an object."));
const list = (v: unknown, where: string, min: number, max: number): unknown[] => (Array.isArray(v) && v.length >= min && v.length <= max ? v : fail(where, `must be a list of ${min} to ${max} items.`));
const text = (v: unknown, where: string, max = LIMITS.text): string => {
  if (typeof v !== "string" || !v.trim() || v.length > max || /[\u0000-\u001f]/.test(v)) fail(where, `must be a short text with no control characters (at most ${max}).`);
  return (v as string).trim();
};

function localized(v: unknown, where: string): Localized {
  const o = rec(v, where);
  const out: Record<string, string> = { en: text(o.en, `${where}.en`) };
  for (const [k, val] of Object.entries(o)) {
    if (k === "en") continue;
    if (!(LANG_CODES as readonly string[]).includes(k)) fail(where, `"${k}" is not a language Kritt supports.`);
    out[k] = text(val, `${where}.${k}`);
  }
  return out as Localized;
}

/** Checks a methodology from a file or from code and returns a clean copy. Throws an Error that names the first problem. */
export function validateMethodology(input: unknown): Methodology {
  const o = rec(input, "file");
  if (o.schema !== 1) fail("schema", "must be 1.");
  const id = typeof o.id === "string" && METHOD_ID.test(o.id) ? o.id : fail("id", "must be 2 to 32 lower-case letters, digits or dashes, starting with a letter.");
  const topicIds = new Set<string>();
  const topics = list(o.topics, "topics", 1, LIMITS.topics).map((raw, i) => {
    const t = rec(raw, `topics[${i}]`);
    const tid = typeof t.id === "string" && ID.test(t.id) && !RESERVED_TOPIC.has(t.id) ? t.id : fail(`topics[${i}].id`, 'must be lower-case letters, digits or underscores, and not "other".');
    if (topicIds.has(tid)) fail(`topics[${i}].id`, `"${tid}" is used twice.`);
    topicIds.add(tid);
    const checkIds = new Set<string>();
    const checks = list(t.checks, `topics[${i}].checks`, 1, LIMITS.checks).map((c, j) => {
      const co = rec(c, `topics[${i}].checks[${j}]`);
      const cid = typeof co.id === "string" && ID.test(co.id) ? co.id : fail(`topics[${i}].checks[${j}].id`, "must be lower-case letters, digits or underscores.");
      if (checkIds.has(cid)) fail(`topics[${i}].checks[${j}].id`, `"${cid}" is used twice in this topic.`);
      checkIds.add(cid);
      return { id: cid, label: localized(co.label, `topics[${i}].checks[${j}].label`) };
    });
    return { id: tid, title: localized(t.title, `topics[${i}].title`), opener: localized(t.opener, `topics[${i}].opener`), checks };
  });
  const keys = new Set<string>();
  const ranks = new Set<number>();
  const factors = list(o.factors ?? [], "factors", 0, LIMITS.factors).map((raw, i) => {
    const f = rec(raw, `factors[${i}]`);
    const key = typeof f.key === "string" && ID.test(f.key) ? f.key : fail(`factors[${i}].key`, "must be lower-case letters, digits or underscores.");
    if (keys.has(key)) fail(`factors[${i}].key`, `"${key}" is used twice.`);
    keys.add(key);
    const topic = typeof f.topic === "string" && topicIds.has(f.topic) ? f.topic : fail(`factors[${i}].topic`, "must name a topic of this methodology.");
    const tieRank = typeof f.tieRank === "number" && Number.isInteger(f.tieRank) && f.tieRank >= 1 && f.tieRank <= 99 && !ranks.has(f.tieRank) ? f.tieRank : fail(`factors[${i}].tieRank`, "must be a whole number from 1 to 99, different for each factor.");
    ranks.add(tieRank);
    return { key, label: text(f.label, `factors[${i}].label`, 80), topic, tieRank };
  });
  return { schema: 1, id, name: text(o.name, "name", 80), version: text(o.version, "version", 32), summary: text(o.summary, "summary", LIMITS.summary), license: text(o.license, "license", 120), topics, factors };
}
