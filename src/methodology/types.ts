/**
 * The sales methodology interface. A methodology is plain data: which topics a seller wants covered in a conversation, which
 * questions (checks) belong to each topic, and which topics are scored factors. Kritt reads it at start-up.
 * Documented in docs/methodology.md.
 */
import type { Lang } from "../i18n.ts";

/** A text in English plus any languages you have. A missing language falls back to English. */
export type Localized = { en: string } & Partial<Record<Lang, string>>;

/** One question the seller wants answered in a topic, as a check: "The result they want". The station marks it have, ask or missing. */
export type MethodCheck = { id: string; label: Localized };

/** One topic of the conversation. `opener` is a plain open question shown until the model has written better ones. */
export type MethodTopic = { id: string; title: Localized; opener: Localized; checks: MethodCheck[] };

/**
 * A scored factor: a topic whose strength is shown and compared. `key` is the factor's name in scores, `topic` the topic it scores,
 * and `tieRank` breaks a tie for "weakest" (the lowest rank wins, so give the hardest factor to repair rank 1).
 */
export type MethodFactor = { key: string; label: string; topic: string; tieRank: number };

export type Methodology = {
  /** Always 1. Raised only when this interface changes in a way a file cannot carry over. */
  schema: 1;
  /** Lower case letters, digits, dashes. Chosen with KRITT_METHODOLOGY. */
  id: string;
  name: string;
  version: string;
  summary: string;
  /** Who may use the content: "Apache-2.0", "CC0-1.0", or the name of a licence you hold. Shown, never enforced. */
  license: string;
  topics: MethodTopic[];
  factors: MethodFactor[];
};
