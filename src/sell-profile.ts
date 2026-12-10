/**
 * "What we sell": one profile per CRM workspace. It tells the coach and the business case builder what we offer, to whom, why us,
 * how we differ from the alternatives (build it yourselves, consultancies, named competitors), how to answer the usual objections
 * and which lines we never cross. Pure functions: validation at the boundary, a compact text for prompts, and objection matching.
 * The synthetic prospect never reads any of this. No prices live here: the coach is told never to state one.
 */
import { OBJECTION_KINDS } from "./meeting-signals.ts";
import { HttpError } from "./store.ts";

export type Offering = { id: string; name: string; what_it_is: string; for_whom: string; problems_solved: string[]; value: string[]; why_us: string[]; proof_points: string[]; discovery_questions: string[] };
export type Alternative = { name: string; how_we_differ: string; when_they_win: string };
export type PlaybookObjection = { id: string; objection: string; behind_it: string; probe: string; answer: string; proof: string[]; offering_ids: string[] };
export type SellProfile = { company: string; one_liner: string; offerings: Offering[]; alternatives: Alternative[]; objections: PlaybookObjection[]; hard_lines: string[] };

export const LIMITS = { offerings: 20, alternatives: 15, objections: 30, list: 20, short: 200, mid: 400, long: 1200, id: 40 } as const;
/** The same number the mandate floor allows for walk-away lines, so a line moved between them is never refused. */
export const MAX_HARD_LINES = 40;
export const emptyProfile = (): SellProfile => ({ company: "", one_liner: "", offerings: [], alternatives: [], objections: [], hard_lines: [] });

const ID_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const bad = (msg: string): never => {
  throw new HttpError(400, msg);
};
const obj = (v: unknown, where: string): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(`${where} must be an object.`));
const arr = (v: unknown, where: string, max: number): unknown[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return bad(`${where} must be a list.`);
  if (v.length > max) return bad(`${where} holds at most ${max} entries.`);
  return v;
};
const str = (v: unknown, where: string, max: number): string => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") return bad(`${where} must be text.`);
  const t = v.replace(/\u0000/g, "").replace(/[ \t]+/g, " ").trim();
  if (t.length > max) return bad(`${where} is longer than ${max} characters.`);
  return t;
};
const strings = (v: unknown, where: string, max: number = LIMITS.mid): string[] => arr(v, where, LIMITS.list).map((x, i) => str(x, `${where} ${i + 1}`, max)).filter(Boolean);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30);

/** An id the caller chose (checked) or one made from a name, unique within `used`. */
function pickId(want: string, fallback: string, used: Set<string>, where: string): string {
  if (want && (!ID_RE.test(want) || want.length > LIMITS.id)) bad(`${where} id must be letters, digits, dashes or underscores, at most ${LIMITS.id} characters.`);
  if (want && used.has(want)) bad(`${where} id "${want}" is used twice.`);
  let id = want || fallback;
  for (let n = 2; used.has(id); n++) id = `${want || fallback}-${n}`;
  used.add(id);
  return id;
}

/** The profile a caller sent, checked and cleaned. Rejects with 400 on a wrong type or a limit; never silently cuts. */
export function validateProfile(raw: unknown): SellProfile {
  const o = obj(raw, "The profile");
  const usedOffer = new Set<string>();
  const offerings = arr(o.offerings, "offerings", LIMITS.offerings).map((x, i): Offering => {
    const w = `Offering ${i + 1}`;
    const e = obj(x, w);
    const name = str(e.name, `${w} name`, LIMITS.short);
    return {
      id: pickId(str(e.id, `${w} id`, LIMITS.id), slug(name) || `offering-${i + 1}`, usedOffer, w),
      name,
      what_it_is: str(e.what_it_is, `${w} what_it_is`, LIMITS.long),
      for_whom: str(e.for_whom, `${w} for_whom`, LIMITS.mid),
      problems_solved: strings(e.problems_solved, `${w} problems_solved`),
      value: strings(e.value, `${w} value`),
      why_us: strings(e.why_us, `${w} why_us`),
      proof_points: strings(e.proof_points, `${w} proof_points`),
      discovery_questions: strings(e.discovery_questions, `${w} discovery_questions`),
    };
  });
  const alternatives = arr(o.alternatives, "alternatives", LIMITS.alternatives).map((x, i): Alternative => {
    const w = `Alternative ${i + 1}`;
    const e = obj(x, w);
    return { name: str(e.name, `${w} name`, LIMITS.short), how_we_differ: str(e.how_we_differ, `${w} how_we_differ`, LIMITS.long), when_they_win: str(e.when_they_win, `${w} when_they_win`, LIMITS.mid) };
  });
  const usedObj = new Set<string>();
  const objections = arr(o.objections, "objections", LIMITS.objections).map((x, i): PlaybookObjection => {
    const w = `Objection ${i + 1}`;
    const e = obj(x, w);
    const text = str(e.objection, `${w} objection`, LIMITS.mid);
    const offering_ids = strings(e.offering_ids, `${w} offering_ids`, LIMITS.id);
    for (const oid of offering_ids) if (!usedOffer.has(oid)) bad(`${w} points at an offering that does not exist: ${oid}.`);
    return {
      id: pickId(str(e.id, `${w} id`, LIMITS.id), slug(text) || `objection-${i + 1}`, usedObj, w),
      objection: text,
      behind_it: str(e.behind_it, `${w} behind_it`, LIMITS.mid),
      probe: str(e.probe, `${w} probe`, LIMITS.mid),
      answer: str(e.answer, `${w} answer`, LIMITS.long),
      proof: strings(e.proof, `${w} proof`),
      offering_ids,
    };
  });
  return { company: str(o.company, "company", LIMITS.short), one_liner: str(o.one_liner, "one_liner", LIMITS.mid), offerings, alternatives, objections, hard_lines: arr(o.hard_lines, "hard_lines", MAX_HARD_LINES).map((x, i) => str(x, `hard_lines ${i + 1}`, LIMITS.mid)).filter(Boolean) };
}

/** The offerings in play: the picked ones that exist, or all when none are picked. */
export const inPlay = (p: SellProfile, offeringIds: string[] = []): Offering[] => {
  const picked = p.offerings.filter((x) => offeringIds.includes(x.id));
  return picked.length ? picked : p.offerings;
};
export const isEmptyProfile = (p: SellProfile | null | undefined): boolean => !p || (!p.company && !p.one_liner && !p.offerings.length && !p.alternatives.length && !p.objections.length && !p.hard_lines.length);

const ln = (label: string, v: string) => (v ? `${label}: ${v}` : "");
const ls = (label: string, v: string[]) => (v.length ? `${label}: ${v.join("; ")}` : "");
const playbookPool = (p: SellProfile, offeringIds: string[]) => {
  const ids = new Set(inPlay(p, offeringIds).map((x) => x.id));
  return p.objections.filter((x) => !x.offering_ids.length || x.offering_ids.some((i) => ids.has(i)));
};

/** The profile as prompt text for the coach and the planner: selected offerings, alternatives, the objection playbook, hard lines. Empty for no profile. */
export function profileText(p: SellProfile | null | undefined, offeringIds: string[] = []): string {
  if (!p || isEmptyProfile(p)) return "";
  const pool = playbookPool(p, offeringIds);
  const parts = [
    "WHAT WE SELL (our own profile: what only we bring, in our words. Offer it as a hypothesis to confirm with the buyer, in the buyer's words, never as a fact about them. Never state a price. Obey the hard lines.)",
    ln("Company", p.company),
    ln("In one line", p.one_liner),
    ...inPlay(p, offeringIds).map((x) => [`Offering: ${x.name}`, ln("What it is", x.what_it_is), ln("For whom", x.for_whom), ls("Problems it solves", x.problems_solved), ls("Value", x.value), ls("Why us (what only we bring)", x.why_us), ls("Proof points", x.proof_points), ls("Good discovery questions", x.discovery_questions)].filter(Boolean).join("\n")),
    p.alternatives.length ? `ALTERNATIVES the buyer may weigh (build it themselves, consultancies, named competitors). When the buyer raises one, use its entry:\n${p.alternatives.map((a) => [`- ${a.name}`, ln("  How we differ", a.how_we_differ), ln("  When they win", a.when_they_win)].filter(Boolean).join("\n")).join("\n")}` : "",
    pool.length ? `OBJECTION PLAYBOOK (when an OPEN objection matches an entry: acknowledge in a few words, ask the entry's probe, then give its answer with proof, in the buyer's words):\n${pool.map((x) => [`- If they say: ${x.objection}`, ln("  Usually behind it", x.behind_it), ln("  Probe", x.probe), ln("  Answer", x.answer), ls("  Proof", x.proof)].filter(Boolean).join("\n")).join("\n")}` : "",
    p.hard_lines.length ? `Hard lines of the profile (never cross): ${p.hard_lines.join("; ")}` : "",
  ];
  return parts.filter(Boolean).join("\n").slice(0, 12000);
}

const BUILD = /\b(build|building|built|in[- ]?house|yourselves|ourselves|own team|diy|do it yourself)\b/i;
const STOP = new Set(["that", "this", "with", "have", "would", "could", "about", "from", "they", "them", "your", "already", "system"]);
const keywords = (t: string) => (t.toLowerCase().match(/[a-zà-ɏ]{4,}/g) ?? []).filter((w) => !STOP.has(w));

/** The playbook entry for an open objection: the objection kind's own pattern, else shared keywords with the buyer's wording or the kind's label. */
export function matchPlaybook(p: SellProfile | null | undefined, o: { kind: string; label: string; text?: string }, offeringIds: string[] = []): PlaybookObjection | null {
  if (!p?.objections.length) return null;
  const pool = playbookPool(p, offeringIds);
  const kind = OBJECTION_KINDS.find((k) => k.id === o.kind);
  const hit = kind ? pool.find((x) => kind.raised.test(x.objection)) : undefined;
  if (hit) return hit;
  const want = new Set(keywords(`${o.label} ${o.text ?? ""}`));
  let best: PlaybookObjection | null = null;
  let score = 0;
  for (const x of pool) {
    const n = keywords(x.objection).filter((w) => want.has(w)).length;
    if (n > score) { best = x; score = n; }
  }
  return best;
}

/** The alternatives entries that fit an open objection kind: build-it-yourselves for "build", the others for an incumbent. */
export function alternativesFor(p: SellProfile | null | undefined, kind: string): Alternative[] {
  if (!p?.alternatives.length) return [];
  if (kind === "build") return p.alternatives.filter((a) => BUILD.test(a.name));
  if (kind === "incumbent") return p.alternatives.filter((a) => !BUILD.test(a.name)).slice(0, 3);
  return [];
}

/** Hint lines the meeting state adds to an open objection's directive. */
export function hintLines(p: SellProfile | null | undefined, offeringIds: string[]): (kind: string, label: string, text?: string) => string[] {
  return (kind, label, text) => {
    const out: string[] = [];
    const pb = matchPlaybook(p, { kind, label, text }, offeringIds);
    if (pb) out.push(`The OBJECTION PLAYBOOK has an entry for this ("${pb.objection}"). Follow it: acknowledge, then its probe${pb.probe ? ` ("${pb.probe}")` : ""}, then its answer${pb.answer ? ` ("${pb.answer}")` : ""}${pb.proof.length ? ` with proof (${pb.proof.join("; ")})` : ""}, in the buyer's words.`);
    const alts = alternativesFor(p, kind);
    if (alts.length) out.push(`Use the ALTERNATIVES entry ${alts.map((a) => `"${a.name}"`).join(", ")} from WHAT WE SELL for how we differ.`);
    return out;
  };
}
