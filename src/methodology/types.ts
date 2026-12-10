/**
 * The method pack interface. A pack is plain data: the topics a seller wants covered in a conversation, the checks in each topic
 * (with the intents that satisfy them), the scored factors, optional stage gates and the order of the "Say next" prompt. Kritt
 * reads packs at start-up. Documented in docs/method-packs.md.
 */
import type { Lang } from "../i18n.ts";
import type { Intent } from "./intents.ts";

/** A text in English plus any languages you have. A missing language falls back to English. */
export type Localized = { en: string } & Partial<Record<Lang, string>>;

/** The label an item carries. A check says which labels satisfy it. */
export const ITEM_LABELS = ["GUESS", "MENTIONED", "CONFIRMED", "EVIDENCED", "CO_OWNED"] as const;
export type ItemLabel = (typeof ITEM_LABELS)[number];

/**
 * One check: "The result they want". `intents` are the evidence it reads, `evidence` the labels that satisfy it. `question` is what
 * the seller can ask. `hint` (optional, English) is a short note for the language model about what counts.
 */
export type PackCheck = { id: string; label: Localized; question: Localized; intents: Intent[]; evidence: ItemLabel[]; hint?: string };

/** One topic of the conversation. `opener` is a plain open question shown until a better one exists. */
export type PackTopic = { id: string; title: Localized; opener: Localized; checks: PackCheck[] };

/**
 * How the check states of a factor roll up to a score of 0 to 3. A check is have (a matching item with a satisfying label), ask
 * (a matching item with a weaker label) or missing.
 *   all       every check have: 3; every check at least asked: 2; any check asked: 1; none: 0.
 *   any       one check have: 3; one asked: 2; none: 0.
 *   count     n checks have: 3; n at least asked: 2; any asked: 1; none: 0.
 *   weighted  have counts its weight, ask counts half; the score is how many of the three thresholds the sum reaches.
 */
export type ScoringRule =
  | { rule: "all" }
  | { rule: "any" }
  | { rule: "count"; n: number }
  | { rule: "weighted"; weights: Record<string, number>; thresholds: [number, number, number] };

/** A scored factor: the checks of one topic, rolled up by `scoring`. `tieRank` breaks a tie for "weakest" (the lowest rank wins). */
export type PackFactor = { key: string; label: Localized; topic: string; tieRank: number; scoring: ScoringRule };

/** A gate: the stage is open only when every listed check ("topic.check") is have. */
export type PackStage = { id: string; label: Localized; requires: string[] };

export type MethodPack = {
  /** Always 2. Raised only when this interface changes in a way a file cannot carry over. */
  schema: 2;
  /** Lower case letters, digits, dashes. */
  id: string;
  name: string;
  version: string;
  summary: string;
  /** Who wrote it and keeps it. Free text. */
  owner: string;
  /** Who may use the content: "Apache-2.0", "CC0-1.0", or free text such as "Internal use under licence from X". Shown, never enforced. */
  licence: string;
  /** The intent list version the pack was written against. */
  intents: "intents@1";
  /** Languages besides English that every text carries. English is always required. */
  languages: Lang[];
  topics: PackTopic[];
  factors: PackFactor[];
  stages: PackStage[];
  /** Check refs ("topic.check") in the order the "Say next" prompt should reach for them. Empty means pack order. */
  say_next: string[];
};

/** The older name of a pack. */
export type Methodology = MethodPack;

export type PackWarning = { code: "uncovered_intent" | "no_factors"; message: string; intent?: string };
