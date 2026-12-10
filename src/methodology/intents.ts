/**
 * The intent registry, version "intents@1". Every board item, with its quote, time, label and history, is filed under one or
 * more fixed intents. A method pack refers to intents, never to another pack, so a deal can change method without losing
 * evidence. The list is versioned: a change that renames or removes an intent raises the version.
 */
export const INTENTS_VERSION = "intents@1";

export const INTENT_MEANING = {
  situation: "Current state, context, the customer's goal",
  problem: "What is hard or broken, with its cause",
  impact: "The consequence: cost, risk or value, ideally a number",
  decision_power: "Who decides, signs, funds, or can block",
  decision_process: "How they decide: steps, criteria, dates",
  champion: "Who on their side moves it forward",
  solution_fit: "What a fix must do, and how we would help",
  differentiation: "Why us, an insight they lacked, the alternatives",
  plan: "The mutual plan, next step and owner",
  risk: "Concerns, objections, competitors",
} as const;

export type Intent = keyof typeof INTENT_MEANING;
export const INTENTS = Object.keys(INTENT_MEANING) as Intent[];
export const isIntent = (v: unknown): v is Intent => typeof v === "string" && Object.hasOwn(INTENT_MEANING, v);

/** A pack that leaves one of these uncovered gets a warning: a deal cannot be read without them. */
export const CORE_INTENTS: readonly Intent[] = ["problem", "impact", "decision_power", "plan"];

/** The intents each board card files under by default. Text can add more (see `intentsFor`). */
export const FIELD_INTENTS: Record<string, readonly Intent[]> = {
  objective: ["situation"],
  business_issue: ["problem"],
  problems: ["problem"],
  fix_view: ["solution_fit"],
  fit: ["solution_fit", "differentiation"],
  business_value: ["impact"],
  personal_value: ["impact", "champion"],
  power: ["decision_power"],
  plan: ["plan"],
  next_advance: ["plan"],
  objections: ["risk"],
  differentiation: ["differentiation"],
  internal_notes: [],
};

const IMPACT_RX = /\d|\b(?:cost|costs|lose|loses|lost|loss|delay|delays|penalt\w*|fine|fines|revenue|risk|per (?:day|week|month|year))\b/i;
const CHAMPION_RX = /\b(?:champion|sponsor|advocate|pushing|drives? this|wants? this)\b/i;
const PROCESS_RX = /\b(?:process|procure\w*|approv\w*|criteria|committee|sign-?off|steps?|tender|budget cycle)\b/i;

/** The intents of an item: its card's default, plus an intent a clear word in the text adds. Stored on the item when it is written. */
export function intentsFor(field: string, text = ""): Intent[] {
  const out = new Set<Intent>(FIELD_INTENTS[field] ?? []);
  if (field === "problems" && IMPACT_RX.test(text)) out.add("impact");
  if (field === "power") {
    if (CHAMPION_RX.test(text)) out.add("champion");
    if (PROCESS_RX.test(text)) out.add("decision_process");
  }
  return INTENTS.filter((i) => out.has(i));
}
