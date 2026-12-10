// Resolve a typed name to people. Pure: no I/O, no clock, no model. Given what someone typed or dictated and a list of candidate people, it
// returns them ranked with a confidence score. It tolerates case, diacritics ("Sigbjorn" finds "Sigbjørn"), small misspellings and
// misheard spellings (token-wise edit distance plus a light sound-alike key), partial names and first-name-only queries.
// Below the confidence threshold, or when two people score alike, it returns several candidates and marks the result `ambiguous`:
// it never picks one silently.

export type PersonCandidate = {
  name: string;
  org: string | null;
  role: string | null;
  twenty_id: string | null;
  /** Where this candidate came from: twenty, stakeholder, event or directory. After merging, the strongest source. */
  source: string;
  /** Every source that named this person, once merged. */
  sources?: string[];
};
export type RankedCandidate = { candidate: PersonCandidate; score: number };
export type Resolution = {
  query: string;
  /** Best first, at most `limit`. Empty when nothing is close enough. */
  ranked: RankedCandidate[];
  /** True when the top result is not clearly the one: several people are returned and the caller must ask. */
  ambiguous: boolean;
  /** The score of the top result, 0 when there is none. */
  confidence: number;
};
export type ResolveOptions = { limit?: number; min?: number; confident?: number; gap?: number };

/** A result below `min` is not a match at all. Below `confident`, or within `gap` of the runner-up, it is ambiguous. */
export const RESOLVE_DEFAULTS = { limit: 5, min: 0.5, confident: 0.85, gap: 0.12 } as const;
/** Which source wins when two candidates tie: the CRM first, then what Kritt already holds, then the local directory. */
const SOURCE_RANK: Record<string, number> = { twenty: 0, stakeholder: 1, event: 2, directory: 3 };
const rank = (source: string) => SOURCE_RANK[source] ?? 9;

const SPECIAL: Record<string, string> = { ø: "o", æ: "ae", œ: "oe", ß: "ss", ð: "d", þ: "th", ł: "l", đ: "d", ı: "i" };

/** A name as a person would compare it: no accents, no punctuation, lower case, single spaces. "Sigbjørn" and "Sigbjorn" are the same. */
export function normalise(value: string): string {
  const stripped = value.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return stripped.replace(/[øæœßðþłđı]/g, (c) => SPECIAL[c]).replace(/[^a-z0-9]+/g, " ").trim();
}
export const tokens = (value: string): string[] => normalise(value).split(" ").filter(Boolean);

/** A sound-alike key: spellings that are said alike ("Christian" and "Kristian", "Hanssen" and "Hansen") share it. */
const soundMemo = new Map<string, string>();
function sound(t: string): string {
  const hit = soundMemo.get(t);
  if (hit !== undefined) return hit;
  if (soundMemo.size > 50_000) soundMemo.clear();
  const key = soundKey(t);
  soundMemo.set(t, key);
  return key;
}
function soundKey(t: string): string {
  return t
    .replace(/oe/g, "o").replace(/ae/g, "a")
    .replace(/ph/g, "f").replace(/ck/g, "k").replace(/ch/g, "k").replace(/th/g, "t").replace(/dt/g, "t")
    .replace(/c(?=[aou]|$)/g, "k").replace(/c/g, "s")
    .replace(/q/g, "k").replace(/w/g, "v").replace(/y/g, "i").replace(/z/g, "s")
    .replace(/(.)\1+/g, "$1");
}

/** Edit distance with transposition (optimal string alignment): "Sigbjron" is one step from "Sigbjorn". */
function distance(a: string, b: string): number {
  const n = a.length;
  const m = b.length;
  if (!n) return m;
  if (!m) return n;
  let prev2 = new Array<number>(m + 1).fill(0);
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = new Array<number>(m + 1);
    cur[0] = i;
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev2[j - 2] + 1);
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[m];
}

/** How alike a typed token and a name token are, 0 to 1. Short tokens must match exactly: one letter apart is a different name. */
export function tokenSimilarity(typed: string, name: string): number {
  if (typed === name) return 1;
  const longest = Math.max(typed.length, name.length);
  let best = 0;
  if (longest > 3) {
    const allowed = Math.max(1, Math.floor(longest / 3));
    // Letters apart in length are edits apart: skip the distance when that alone is too many.
    if (Math.abs(typed.length - name.length) <= allowed) {
      const d = distance(typed, name);
      if (d <= allowed) best = 1 - d / longest;
    }
    if (sound(typed) === sound(name)) best = Math.max(best, 0.92);
  }
  // Somebody typed the start of a name ("Sigb") or an initial ("S").
  if (name.startsWith(typed) && typed.length >= 3) best = Math.max(best, 0.8 + 0.1 * (typed.length / name.length));
  else if (typed.length === 1 && name.startsWith(typed)) best = Math.max(best, 0.8);
  return best;
}

/** The score of one candidate for one query: the share of the typed tokens it explains, with a little for keeping the order. */
function score(q: string[], c: string[]): number {
  if (!q.length || !c.length) return 0;
  const pairs: { qi: number; ci: number; s: number }[] = [];
  for (let qi = 0; qi < q.length; qi++) for (let ci = 0; ci < c.length; ci++) {
    const s = tokenSimilarity(q[qi], c[ci]);
    if (s > 0) pairs.push({ qi, ci, s });
  }
  pairs.sort((a, b) => b.s - a.s);
  const usedQ = new Set<number>();
  const usedC = new Set<number>();
  const taken: { qi: number; ci: number; s: number }[] = [];
  for (const p of pairs) {
    if (usedQ.has(p.qi) || usedC.has(p.ci)) continue;
    usedQ.add(p.qi);
    usedC.add(p.ci);
    taken.push(p);
  }
  const base = taken.reduce((sum, p) => sum + p.s, 0) / q.length;
  const inOrder = taken.length > 1 && [...taken].sort((a, b) => a.qi - b.qi).every((p, i, all) => i === 0 || p.ci > all[i - 1].ci);
  return Math.min(1, base + (inOrder ? 0.02 : 0));
}

/**
 * Rank candidates for a typed name. Several people with the same first name, a weak best match, or two close scores all give
 * `ambiguous: true` and the ranked list. The caller shows it with each person's organisation and asks; it does not choose.
 */
export function resolvePerson(query: string, candidates: PersonCandidate[], options: ResolveOptions = {}): Resolution {
  const o = { ...RESOLVE_DEFAULTS, ...options };
  const q = tokens(query);
  if (!q.length) return { query, ranked: [], ambiguous: false, confidence: 0 };
  const scored: RankedCandidate[] = [];
  for (const candidate of candidates) {
    const s = score(q, tokens(candidate.name));
    if (s >= o.min) scored.push({ candidate, score: Math.round(s * 1000) / 1000 });
  }
  scored.sort((a, b) => b.score - a.score || rank(a.candidate.source) - rank(b.candidate.source) || a.candidate.name.localeCompare(b.candidate.name));
  if (!scored.length) return { query, ranked: [], ambiguous: false, confidence: 0 };
  const [top, second] = scored;
  const ambiguous = top.score < o.confident || (second !== undefined && top.score - second.score < o.gap);
  // A clear answer is one person. Several come back only when the caller has to choose.
  return { query, ranked: ambiguous ? scored.slice(0, o.limit) : [top], ambiguous, confidence: top.score };
}

const fill = (a: string | null, b: string | null) => a || b || null;
const strongest = (sources: string[]) => [...sources].sort((x, y) => rank(x) - rank(y))[0];

/**
 * One entry per person. Entries with the same Twenty id are one person. A name with no id joins the person who holds that name when
 * exactly one does; when two people hold it (same name, different ids) it is dropped, because it cannot be told which one it names.
 * Two people with the same name and different ids stay two people.
 */
export function dedupeCandidates(list: PersonCandidate[]): PersonCandidate[] {
  const byName = new Map<string, PersonCandidate[]>();
  for (const c of list) {
    const k = normalise(c.name);
    if (!k) continue;
    byName.set(k, [...(byName.get(k) ?? []), c]);
  }
  const merge = (items: PersonCandidate[]): PersonCandidate => {
    const sorted = [...items].sort((a, b) => rank(a.source) - rank(b.source));
    const sources = [...new Set(sorted.flatMap((i) => i.sources ?? [i.source]))];
    return { name: sorted[0].name, org: sorted.reduce<string | null>((v, i) => fill(v, i.org), null), role: sorted.reduce<string | null>((v, i) => fill(v, i.role), null), twenty_id: sorted.reduce<string | null>((v, i) => fill(v, i.twenty_id), null), source: strongest(sources), sources };
  };
  const out: PersonCandidate[] = [];
  for (const group of byName.values()) {
    const ids = [...new Set(group.flatMap((c) => (c.twenty_id ? [c.twenty_id] : [])))];
    if (ids.length <= 1) {
      out.push(merge(group));
      continue;
    }
    for (const id of ids) out.push(merge(group.filter((c) => c.twenty_id === id)));
  }
  return out;
}
