/**
 * Workshop mode (docs/WORKSHOP-MODE-DESIGN.md): what the room sees. `projectCase` turns the BusinessCase tree into a view for the
 * client's screen, beside `projectClient` in domain.ts. It is an ALLOWLIST: it reads named fields and builds a new object. It never
 * serializes the case and redacts afterwards, so a field added to the case later stays private until someone lists it here.
 *
 * Shown: the corporate objective, the priorities, the challenge and initiative rows (KPI, milestone, owner), the metrics with
 * baseline and target, the next step and the mutual plan. Only items that are confirmed (solid) or our hypothesis (a dashed draft).
 * Never read: power and buying process, personal value, scores, tackle next, prep, the fix picture and differentiation,
 * contradictions, sources and speakers, the transcript, money figures, and any text with a method term or a price.
 * Confirmation does not happen here. Nothing on this screen can confirm an item; that stays with the recording and live-overlay.ts.
 */
import { emptyBusinessCase, kpiText, type Base, type BusinessCase, type Kpi } from "./business-case-model.ts";
import { containsMethodTerm } from "./domain.ts";
import { pick, resolveLang } from "./i18n.ts";
import { SHARED_BRAND, isWorkspace } from "./workspaces.ts";

export const PRESENT_PHASES = ["objective", "priorities", "challenges", "value", "plan"] as const;
export type PresentPhase = (typeof PRESENT_PHASES)[number];
export const isPresentPhase = (v: unknown): v is PresentPhase => (PRESENT_PHASES as readonly string[]).includes(v as string);
/** What the seller may put on screen: one phase, or the whole case (all five, stacked, with a gap marker on each empty one). */
export const WHOLE_CASE = "all" as const;
export type PresentPick = PresentPhase | typeof WHOLE_CASE;
export const isPresentPick = (v: unknown): v is PresentPick => v === WHOLE_CASE || isPresentPhase(v);

/** Whose branding the room sees. It is the brand of the space the deal sits in (the workspace's own brand when it has no space), set on the server and never read from a request. */
export type PresentBrand = string;
/** A workspace id or the shared brand; anything else reads as the shared brand. */
export const brandOf = (brand: unknown): PresentBrand => (typeof brand === "string" && (brand === SHARED_BRAND || isWorkspace(brand)) ? brand : SHARED_BRAND);

export type PresentFact = { label: string; value: string };
export type PresentItem = { id: string; text: string; state: "confirmed" | "draft"; facts: PresentFact[] };
/** `title_ref` is the id of the item the heading was taken from; hiding that item blanks the heading. */
export type PresentGroup = { id: string; title: string; title_ref?: string; items: PresentItem[] };
/** `gap` is true when nothing in the section can be shown: the whole-case view draws a gap marker there. */
export type PresentSection = { id: PresentPhase; heading: string; groups: PresentGroup[]; gap: boolean };
export type PresentLabels = { gap: string; heard: string; draft: string; confirmed: string; paused: string; blank: string; nothing: string; closed: string; footer: string; phase: string };
export type PresentView = {
  language: string;
  brand: PresentBrand;
  mode: "live" | "snapshot";
  blank: boolean;
  paused: boolean;
  /** The live window shows the whole case: every phase stacked, empty ones marked. */
  whole: boolean;
  /** The phase on screen in the live window; null in a snapshot and in the whole-case view, which hold every phase. */
  phase: { id: PresentPhase; index: number; total: number } | null;
  labels: PresentLabels;
  sections: PresentSection[];
};

type Words = { headings: Record<PresentPhase, string>; facts: { measure: string; owner: string; milestone: string; goal: string; date: string }; labels: PresentLabels; together: string };

/** Client language, English and Norwegian. No internal or method wording. Other languages read as Norwegian (resolveLang) or English. */
const WORDS = {
  en: {
    headings: { objective: "Your objective", priorities: "Your priorities", challenges: "What stands in the way, and what you are doing about it", value: "What success looks like", plan: "What we will do together" },
    facts: { measure: "Measure", owner: "Owner", milestone: "Milestone", goal: "From, to", date: "By" },
    together: "Together",
    labels: { gap: "Not heard yet", heard: "What we have heard", draft: "Draft – is this right?", confirmed: "You said this", paused: "Paused", blank: "", nothing: "Nothing to show yet.", closed: "This link is closed", footer: "This is a summary of what was said. Tell us what is not right.", phase: "Step {n} of {m}" },
  },
  nb: {
    headings: { objective: "Målet ditt", priorities: "Prioriteringene dine", challenges: "Hva som står i veien, og hva dere gjør med det", value: "Hvordan det ser ut når det lykkes", plan: "Hva vi gjør sammen" },
    facts: { measure: "Mål", owner: "Eier", milestone: "Milepæl", goal: "Fra, til", date: "Innen" },
    together: "Sammen",
    labels: { gap: "Ikke hørt ennå", heard: "Det vi har hørt", draft: "Utkast – stemmer dette?", confirmed: "Dere sa dette", paused: "På pause", blank: "", nothing: "Ingenting å vise ennå.", closed: "Denne lenken er stengt", footer: "Dette er en oppsummering av det som er sagt. Si fra hvis noe ikke stemmer.", phase: "Steg {n} av {m}" },
  },
} satisfies Partial<Record<string, Words>>;
const wordsFor = (language: string): Words => pick(WORDS as never, language) as Words;

/** The words a public page may show, for the tests: every string a view can carry from this table. */
export const presentWords = (language: string) => wordsFor(language);

const MAGNITUDE = String.raw`millioner|millions?|mill\.?|milliarder|milliard|mrd\.?|billions?|bn|tusen|thousand|m|k`;
const CURRENCY = String.raw`nok|usd|eur|gbp|sek|dkk|chf|kr|kroner|krone|dollars?|euros?|pounds?`;
const MONEY = new RegExp(
  [
    String.raw`[$€£¥]\s?\d`,
    // A number, an optional magnitude, up to three filler words ("of"), then a currency: "5 millioner kroner", "12 millions of dollars".
    String.raw`\d[\d.,\s]*\s?(?:${MAGNITUDE})?(?:\s+\p{L}+){0,3}?\s?(?:[$€£¥]|(?:${CURRENCY})(?!\p{L}))`,
    String.raw`\b(?:nok|usd|eur|gbp|sek|dkk|chf|kr\.?|mnok|musd|meur)\s?\d`,
    // A trailing ",-" is a Norwegian price: "4 990,-".
    String.raw`\d[\d\s.]*,-`,
  ].join("|"),
  "iu",
);
/** An amount with a currency: a price. It never reaches the room. */
export const hasPrice = (text: string) => MONEY.test(text);

const normalizeWs = (s: string) => s.replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
/** A string the room may read: not empty, no method term, no price. Anything else comes back empty and the caller drops it. */
function clean(v: unknown, max = 300): string {
  if (typeof v !== "string") return "";
  // Filter the whole string first: a price or method term past the cut must still block it.
  const t = normalizeWs(v);
  return !t || containsMethodTerm(t) || hasPrice(t) ? "" : t.slice(0, max);
}
/** Like `clean`, but tells apart "was empty" from "was blocked", so a half-blocked pair can drop whole. */
const blocked = (v: unknown) => typeof v === "string" && normalizeWs(v) !== "" && clean(v) === "";

const stateOf = (b: Base): PresentItem["state"] | null => (b.status === "confirmed" ? "confirmed" : b.status === "hypothesis" ? "draft" : null);

function item(b: Base, text: unknown, facts: PresentFact[], hidden: ReadonlySet<string>): PresentItem | null {
  const state = stateOf(b);
  const t = clean(text);
  if (!state || !t || hidden.has(b.id)) return null;
  return { id: b.id, text: t, state, facts: facts.filter((f) => f.value) };
}
const fact = (label: string, value: unknown): PresentFact => ({ label, value: clean(value, 200) });
const kpiFact = (label: string, k: Kpi): PresentFact => {
  const t = kpiText(k);
  return { label, value: [k.metric, k.baseline, k.target, k.by_when].some(blocked) ? "" : clean(t, 200) };
};
const group = (id: string, title: string, items: (PresentItem | null)[], titleRef?: string): PresentGroup | null => {
  const rest = items.filter((x): x is PresentItem => Boolean(x));
  return rest.length ? { id, title: clean(title, 120), ...(titleRef && title ? { title_ref: titleRef } : {}), items: rest } : null;
};
/** A name used as a heading for other items. It follows the same rules as an item: showable status, not hidden, clean. */
const titleOf = (b: Base, text: unknown, hidden: ReadonlySet<string>) => (stateOf(b) && !hidden.has(b.id) ? clean(text, 120) : "");
const some = <T>(xs: (T | null)[]): T[] => xs.filter((x): x is T => Boolean(x));

export type ProjectOpts = {
  language?: string;
  brand?: PresentBrand;
  mode?: "live" | "snapshot";
  /** One phase for the live window; "all" (the whole-case view) or omitted for every phase. A snapshot always holds every phase. */
  phase?: PresentPick;
  /** Item ids the seller hid. */
  hidden?: ReadonlySet<string> | readonly string[];
};

function sectionOf(id: PresentPhase, bc: BusinessCase, w: Words, hidden: ReadonlySet<string>): PresentSection {
  const groups: (PresentGroup | null)[] = [];
  const f = w.facts;
  if (id === "objective") {
    const o = bc.corporate_objective;
    groups.push(group("objective", "", [item(o, o.text, [kpiFact(f.measure, o.kpi)], hidden)]));
  } else if (id === "priorities") {
    groups.push(group("priorities", "", bc.mission_critical_priorities.map((m) => item(m, m.name, [fact(f.owner, m.owner_lob), kpiFact(f.measure, m.kpi)], hidden))));
  } else if (id === "challenges") {
    const names = new Map(bc.mission_critical_priorities.map((m) => [m.id, titleOf(m, m.name, hidden)]));
    const order = [...new Set(bc.rows.map((r) => (names.has(r.mcp_id) ? r.mcp_id : "")))];
    for (const key of order) {
      const rows = bc.rows.filter((r) => (names.has(r.mcp_id) ? r.mcp_id : "") === key);
      const items = rows.flatMap((r) => [
        item(r.challenge, r.challenge.text, [kpiFact(f.measure, r.challenge.kpi)], hidden),
        item(r.initiative, r.initiative.name, [kpiFact(f.measure, r.initiative.kpi), fact(f.milestone, [r.initiative.milestone.text, r.initiative.milestone.date].filter(Boolean).join(", ")), fact(f.owner, r.initiative.owner)], hidden),
      ]);
      groups.push(group(key || "other", names.get(key) ?? "", items, key || undefined));
    }
  } else if (id === "value") {
    for (const r of bc.rows) {
      const metrics = r.value.metrics.map((m) => {
        const goal = [m.baseline, m.target].filter(Boolean).join(" → ");
        // A metric whose number was blocked (a currency amount) drops whole: a name with no number says nothing.
        if (blocked(m.baseline) || blocked(m.target) || !goal) return null;
        return item(m, m.name, [fact(f.goal, goal)], hidden);
      });
      const fromInit = titleOf(r.initiative, r.initiative.name, hidden);
      const title = fromInit || titleOf(r.challenge, r.challenge.text, hidden);
      groups.push(group(r.id, title, metrics, fromInit ? r.initiative.id : r.challenge.id));
    }
  } else {
    const n = bc.plan.next_step;
    groups.push(group("next", "", [item(n, n.text, [fact(f.owner, n.owner), fact(f.date, n.date)], hidden)]));
    groups.push(group("together", w.together, bc.plan.mutual_plan.map((l) => item(l, l.text, [], hidden))));
  }
  const shown = some(groups);
  return { id, heading: w.headings[id], groups: shown, gap: shown.length === 0 };
}

/** The room's view of the case. An allowlist: see the file comment. `bc` may be null (nothing built yet): an empty view. */
export function projectCase(bc: BusinessCase | null, opts: ProjectOpts = {}): PresentView {
  const language = resolveLang(opts.language);
  const w = wordsFor(language);
  const hidden: ReadonlySet<string> = opts.hidden instanceof Set ? opts.hidden : new Set(opts.hidden ?? []);
  const mode = opts.mode === "snapshot" ? "snapshot" : "live";
  const one = opts.phase && opts.phase !== "all" && isPresentPhase(opts.phase) ? opts.phase : null;
  const ids = mode === "snapshot" || !one ? PRESENT_PHASES : [one];
  const whole = mode === "live" && opts.phase === WHOLE_CASE;
  // The whole-case view always lists all five sections, even with no case yet: each empty one carries its gap marker.
  const from = bc ?? (whole ? emptyBusinessCase() : null);
  const sections = from ? ids.map((id) => sectionOf(id, from, w, hidden)) : [];
  return {
    language,
    brand: brandOf(opts.brand),
    mode,
    blank: false,
    paused: false,
    whole,
    phase: mode === "live" && one ? { id: one, index: PRESENT_PHASES.indexOf(one), total: PRESENT_PHASES.length } : null,
    labels: w.labels,
    sections,
  };
}

/** A view with nothing on it: the Blank control, and a link that is closed. No section, no text beyond the labels; the brand only picks the colour and the wordmark. */
export const blankView = (language: string, mode: "live" | "snapshot" = "live", brand: PresentBrand = SHARED_BRAND): PresentView => ({ language: resolveLang(language), brand: brandOf(brand), mode, blank: true, paused: false, whole: false, phase: null, labels: wordsFor(language).labels, sections: [] });

/** A view without the items the seller hid, for a frozen screen: Pause freezes the content, and Hide still works on it. */
export function withoutHidden(view: PresentView, hidden: ReadonlySet<string>): PresentView {
  if (!hidden.size) return view;
  const groups = (gs: PresentGroup[]) =>
    gs
      .map((g) => ({ ...g, title: g.title_ref && hidden.has(g.title_ref) ? "" : g.title, items: g.items.filter((i) => !hidden.has(i.id)) }))
      .filter((g) => g.items.length);
  return {
    ...view,
    sections: view.sections.map((s) => {
      const left = groups(s.groups);
      return { ...s, groups: left, gap: left.length === 0 };
    }),
  };
}

/** The showable items across all phases, with their phase, for the seller's Hide list. Hidden ones are listed too, marked. */
export function itemsOf(bc: BusinessCase | null, language: string, hidden: ReadonlySet<string>): { id: string; phase: PresentPhase; text: string; state: PresentItem["state"]; hidden: boolean }[] {
  const all = projectCase(bc, { language, mode: "snapshot" });
  return all.sections.flatMap((s) => s.groups.flatMap((g) => g.items.map((i) => ({ id: i.id, phase: s.id, text: g.title ? `${g.title}: ${i.text}` : i.text, state: i.state, hidden: hidden.has(i.id) }))));
}

const FORBIDDEN_KEYS = new Set(["speaker", "speakers", "quote", "quotes", "sources", "source", "transcript", "score", "scores", "tackle_next", "power", "people", "prep", "contradiction", "personal_value", "differentiation", "figure", "roi", "fix_picture", "feedback"]);

/**
 * A last check on a view before it is stored or sent: no forbidden key, no method term, no price in any string. The projection
 * already guarantees this; this guards a stored snapshot against a later change to the rules, and the tests lean on it.
 */
export function assertPresentSafe(view: unknown): void {
  const walk = (v: unknown, path: string) => {
    if (typeof v === "string") {
      if (containsMethodTerm(v) || hasPrice(v)) throw new Error(`Unsafe text at ${path}`);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (FORBIDDEN_KEYS.has(k)) throw new Error(`Forbidden key ${k} at ${path}`);
        walk(x, `${path}.${k}`);
      }
    }
  };
  walk(view, "view");
}
