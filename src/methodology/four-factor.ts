/**
 * The default methodology: the four-factor check. After a short opening (the goal, the problems), a conversation is checked on four
 * factors, each with three questions: Fit (their picture of the fix and how we match it), Value, Power and Plan. Each factor is scored
 * 0 to 4 (0 nothing, 1 a guess, 2 mentioned by the buyer, 3 confirmed by the buyer, 4 evidenced or co-owned).
 *
 * The structure lives here. The wording of every question, in every supported language, lives in src/i18n-station.ts, in the order of
 * the topics below (three checks per topic), so a translation fix does not touch this file.
 */
import { LANG_CODES } from "../i18n.ts";
import { STATION, type StationStrings } from "../i18n-station.ts";
import type { Localized, Methodology } from "./types.ts";

const station = (pick: (s: StationStrings) => string): Localized => Object.fromEntries(LANG_CODES.map((l) => [l, pick(STATION[l])])) as Localized;

const SHAPE: { id: string; checks: string[] }[] = [
  { id: "objective", checks: ["goal", "timing", "issue"] },
  { id: "problems", checks: ["cause", "impact", "tried"] },
  { id: "visionmatch", checks: ["fix_view", "match", "why_us"] },
  { id: "value", checks: ["metric", "cost_of_waiting", "personal"] },
  { id: "power", checks: ["decider", "others", "process"] },
  { id: "plan", checks: ["next_step", "timeline", "concerns"] },
];

export const FOUR_FACTOR: Methodology = {
  schema: 1,
  id: "four-factor",
  name: "Four-factor check",
  version: "1.0.0",
  summary: "Goal and problems first, then four scored factors: Fit, Value, Power and Plan, three questions each.",
  license: "Apache-2.0",
  topics: SHAPE.map((t, ti) => ({
    id: t.id,
    title: station((s) => s.topics[ti]),
    opener: station((s) => s.openers[ti]),
    checks: t.checks.map((id, ci) => ({ id, label: station((s) => s.checks[ti * 3 + ci]) })),
  })),
  // Ties go to the factor that is hardest to repair first: Power, then Plan, then Value, then Fit.
  factors: [
    { key: "visionmatch", label: "Fit", topic: "visionmatch", tieRank: 4 },
    { key: "value", label: "Value", topic: "value", tieRank: 3 },
    { key: "power", label: "Power", topic: "power", tieRank: 1 },
    { key: "plan", label: "Plan", topic: "plan", tieRank: 2 },
  ],
};
