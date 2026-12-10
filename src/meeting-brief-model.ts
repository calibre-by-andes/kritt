/**
 * The "Who you're meeting" brief, the pure part: the shapes, how a fact carries its source, how the first touch is read from a logged step,
 * the template the hypothesis falls back to, and the check every model item must pass (it cites fact ids, and every id is a real one for
 * that person). Nothing here reads a store or calls a model. Text is never logged.
 */
import { clip } from "./prep-ai.ts";
import { normalise } from "./person-resolver.ts";

export const UNKNOWN = "unknown";
export const SOURCE_KINDS = ["event", "meeting", "workstream", "twenty", "note", "deal", "attendee", "transcript", "owner", "case"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
/** Where a fact came from ("owner": the seller corrected it on the brief): what kind of record, its id, and the page that shows it when there is one. */
export type Source = { kind: SourceKind; ref: string; href: string | null };
/** One fact the brief may state or the model may cite. The id is how a model item points at it. */
export type Fact = {
  id: string;
  text: string;
  source: Source;
  /** "evidence": our own record about THIS person (a step naming them, a note, a line they said). "risk": an open caution. "commit": something owed. "base": an account counter that says nothing about a person. */
  tag: "evidence" | "risk" | "commit" | "base";
};
/** A line of the brief: its words and every source behind it. A missing fact is the word "unknown" with no source. */
export type Item = { text: string; sources: Source[] };
export const unknown = (): Item => ({ text: UNKNOWN, sources: [] });
export const itemsOr = (items: Item[]): Item[] => (items.length ? items : [unknown()]);

export const FIRST_TOUCH = ["intro", "referral", "event", "inbound", "outreach", UNKNOWN] as const;
export type FirstTouch = (typeof FIRST_TOUCH)[number];
/** The first-touch source, read from the words of the earliest logged step. A step that says nothing of the kind gives "unknown". */
export function firstTouchOf(text: string): FirstTouch {
  const t = text.toLowerCase();
  if (/referr/.test(t)) return "referral";
  if (/\bintro(duc\w*)?\b/.test(t)) return "intro";
  if (/\b(event|conference|summit|webinar|roundtable|dinner)\b/.test(t)) return "event";
  if (/\b(inbound|reached out to us|contacted us|came to us|website form)\b/.test(t)) return "inbound";
  if (/\b(outreach|cold|campaign|sequence)\b/.test(t)) return "outreach";
  return UNKNOWN;
}

/** The hypothesis when the model gives none that cites a fact: a plain template from the goal. */
export const templateHypothesis = (name: string, goal: string | null): string => (goal ? `You are meeting ${name} to ${goal}` : `You are meeting ${name}. The goal of this meeting is ${UNKNOWN}.`);

export const MODEL_FIELDS = ["priorities", "rapport", "asks", "avoid"] as const;
export type ModelField = (typeof MODEL_FIELDS)[number];
export const ITEMS_MAX = 3;
const ITEM_MAX = 240;

/** What the model returns for one person. */
export type ModelPerson = { ref: string; hypothesis?: unknown; introduced_by?: unknown } & Partial<Record<ModelField, unknown>>;
export type Checked = { hypothesis: Item | null; introduced_by: Item | null } & Record<ModelField, Item[]>;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * One model item as the brief may show it: it has words, it cites at least one fact, and every id it cites is a fact the model was given for
 * this person. Its sources are the sources of the facts it cites. Anything else is dropped, never repaired. `only` narrows what may be cited.
 */
export function checkItem(raw: unknown, facts: Map<string, Fact>, only?: (f: Fact) => boolean, verify?: (text: string, cited: Fact[]) => boolean): Item | null {
  const o = obj(raw);
  const text = clip(o.text, ITEM_MAX);
  const cites = Array.isArray(o.cites) ? o.cites : [];
  if (!text || !cites.length) return null;
  const cited: Fact[] = [];
  for (const c of cites) {
    const f = typeof c === "string" ? facts.get(c) : undefined;
    if (!f || (only && !only(f))) return null;
    cited.push(f);
  }
  if (verify && !verify(text, cited)) return null;
  const seen = new Set<string>();
  const sources = cited.map((f) => f.source).filter((s) => !seen.has(`${s.kind}:${s.ref}`) && seen.add(`${s.kind}:${s.ref}`));
  return { text, sources };
}

const listOf = (raw: unknown, facts: Map<string, Fact>, only?: (f: Fact) => boolean): Item[] =>
  (Array.isArray(raw) ? raw : []).map((r) => checkItem(r, facts, only)).filter((i): i is Item => Boolean(i)).slice(0, ITEMS_MAX);

/** Only our own records about this person can back a priority, a rapport line or an introducer: never an account counter, never a caution. */
const about = (f: Fact) => f.tag === "evidence";
/** An introducer is a name, and that name must be written in the fact that is cited. */
const named = (name: string, cited: Fact[]) => name.length <= 60 && normalise(name).length > 1 && cited.some((f) => normalise(f.text).includes(normalise(name)));

/** The model's answer for one person, with every item that fails the cite check removed. */
export function checkPerson(raw: ModelPerson | undefined, facts: Map<string, Fact>): Checked {
  return {
    hypothesis: checkItem(raw?.hypothesis, facts),
    introduced_by: checkItem(raw?.introduced_by, facts, about, named),
    priorities: listOf(raw?.priorities, facts, about),
    rapport: listOf(raw?.rapport, facts, about),
    asks: listOf(raw?.asks, facts, (f) => f.tag !== "base"),
    avoid: listOf(raw?.avoid, facts, (f) => f.tag !== "base"),
  };
}

export const NO_MODEL: Checked = { hypothesis: null, introduced_by: null, priorities: [], rapport: [], asks: [], avoid: [] };
