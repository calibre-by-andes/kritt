/**
 * The business case of one deal (docs/ONE-CASE-DESIGN.md) as a tree, each level with a KPI:
 * corporate objective (owned by the CEO) -> mission-critical priorities (programmes owned by a line of business) -> under each one,
 * rows of challenge + client initiative ("two sides of the same coin") with our resource plan and anticipated ROI, and the fix picture
 * and value that row serves. Power, plan, people, the four AndesSelling scores and "tackle next meeting" sit beside the tree.
 * Every leaf item carries a status, its sources (with a quote) and when it was last confirmed.
 *
 * Status rules, enforced here and never left to the model:
 * - confirmed needs a client quote from a meeting (a board's own transcript, checked word for word). Prep and research give hypothesis at most.
 * - hypothesis needs at least one source. A claim with no source is dropped to unknown.
 * - contradicted needs a newer client quote that disagrees with an earlier confirmed quote. Both quotes stay.
 * - a later build never deletes a confirmed item without such a quote (mergeBusinessCases). Rows are keyed by priority plus initiative.
 */
import { nid } from "./ids.ts";

export const LEVELS = ["corporate_objective", "mission_critical_priorities", "challenge_initiative", "engagement_plan", "fix_picture", "value", "power", "plan"] as const;
export type Level = (typeof LEVELS)[number];
export const LEVEL_TITLES: Record<Level, string> = {
  corporate_objective: "Corporate objective",
  mission_critical_priorities: "Mission-critical priorities",
  challenge_initiative: "Challenges and client initiatives",
  engagement_plan: "Our resource plan and anticipated ROI",
  fix_picture: "Their picture of the fix",
  value: "Value",
  power: "Power",
  plan: "Plan",
};
export const STATUSES = ["confirmed", "hypothesis", "unknown", "contradicted"] as const;
export type Status = (typeof STATUSES)[number];
export const ROLES = ["decision maker", "sponsor", "champion", "influencer", "user", "blocker"] as const;
export type Role = (typeof ROLES)[number];
export const FLAVOURS = ["revenue", "profit", "quality_reliability", "regulation_compliance"] as const;
export type Flavour = (typeof FLAVOURS)[number];
export const FACTOR_KEYS = ["fit", "value", "power", "plan"] as const;
export type FactorKey = (typeof FACTOR_KEYS)[number];
const FACTOR_LEVEL: Record<FactorKey, Level> = { fit: "fix_picture", value: "value", power: "power", plan: "plan" };

/** Who said it: the speaker of the quoted line (from the meeting) or the person a note or prep case names. */
export type Speaker = { name: string; title: string };
export type Source = { meeting_board_id?: string; prep_case_id?: string; twenty_note_id?: string; /** A note a person added to the case in Kritt (src/case-notes.ts). */ case_note_id?: string; /** The attendee a typed note was credited to by the person who typed it (the "Said by" choice). */ attendee_id?: string; quote: string; date: string; label?: string; speaker?: Speaker; /** The meeting has no seller/client split, so the line may be our own seller. It can never confirm. */ speaker_unknown?: boolean };
export type Base = { id: string; status: Status; sources: Source[]; last_confirmed_at: string | null; contradiction?: { text: string; quote: string; date: string; meeting_board_id: string; speaker?: Speaker } };
export type Kpi = { metric: string; baseline: string; target: string; by_when: string };
export type Leaf = Base & { text: string };
export type Objective = Leaf & { flavour: Flavour | ""; kpi: Kpi };
export type Mcp = Base & { name: string; owner_lob: string; kpi: Kpi };
export type Challenge = Base & { text: string; kpi: Kpi; consequence_of_inaction: string };
export type Initiative = Base & { name: string; kpi: Kpi; milestone: { text: string; date: string }; owner: string; timeline: string };
export type Metric = Base & { name: string; baseline: string; target: string };
export type PersonalValue = Base & { person: string; value: string };
export type NextStep = Base & { text: string; owner: string; date: string };
export type Person = Base & { name: string; title: string; roles: Role[]; cares_about: string; /** Derived on every save: the layers of the case this person has contributed. */ layers: Level[] };
export type Row = {
  id: string;
  mcp_id: string;
  challenge: Challenge;
  initiative: Initiative;
  our_resource_plan: Leaf;
  anticipated_roi: Leaf;
  fix_picture: { must_do: Leaf; our_match: Leaf; why_us: Leaf };
  value: { metrics: Metric[]; figure: Leaf; personal_value: PersonalValue[] };
};
export type TackleItem = { id: string; level: Level; item_id: string; text: string; question: string };
export type BusinessCase = {
  corporate_objective: Objective;
  mission_critical_priorities: Mcp[];
  rows: Row[];
  power: { decision_maker: Leaf; budget_holder: Leaf; influencers: Leaf[]; blockers: Leaf[]; how_they_buy: Leaf };
  plan: { next_step: NextStep; mutual_plan: Leaf[]; decision_timeline: Leaf };
  people: Person[];
  scores: { fit: number; value: number; power: number; plan: number; weakest: FactorKey };
  tackle_next: TackleItem[];
};

/** What the normaliser checks sources against: every source id must be here, and a quote must appear in `texts` (normalised). */
export type EvidenceSource = { kind: "meeting" | "prep" | "note" | "case_note"; label: string; date: string; texts: string[]; /** Meetings: who spoke each line (text normalised). */ speakers?: { text: string; name: string; title: string }[]; /** False for a meeting without a seller/client split: its quotes can support a hypothesis, never confirm. */ confirmable?: boolean };
/** `trusted` marks the index built from a case this server saved itself (the earlier version): only there is a note id on a source believed. */
export type EvidenceIndex = Map<string, EvidenceSource> & { trusted?: boolean };

const clip = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, n) : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max) : []);
export const normQuote = (s: string) => s.toLowerCase().replace(/[“”„"'’‘`]/g, "").replace(/\s+/g, " ").trim();
/** An evidence source with its texts normalised the way quotes are compared. */
export const evidenceSource = (kind: EvidenceSource["kind"], label: string, date: string, texts: string[], speakers?: { text: string; name: string; title: string }[], confirmable = true): EvidenceSource => ({ kind, label, date, texts: texts.map(normQuote), ...(speakers ? { speakers: speakers.map((x) => ({ ...x, text: normQuote(x.text) })) } : {}), ...(confirmable ? {} : { confirmable: false }) });
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const KEY_RE = /^[A-Za-z0-9_-]{1,40}$/;

/** A quote is verified when each part of it (split at an ellipsis) is a word-for-word stretch of one of the texts. */
export function quoteVerified(quote: string, texts: string[]): boolean {
  const parts = normQuote(quote).split(/…|\.\.\./).map((p) => p.trim()).filter((p) => p.length >= 8);
  if (!parts.length) return false;
  return parts.every((p) => texts.some((t) => t.includes(p)));
}

// ---------- blanks ----------

export const blankBase = (): Base => ({ id: nid("bi"), status: "unknown", sources: [], last_confirmed_at: null });
export const blankKpi = (): Kpi => ({ metric: "", baseline: "", target: "", by_when: "" });
export const blankLeaf = (): Leaf => ({ ...blankBase(), text: "" });
export const blankRow = (mcpId = ""): Row => ({
  id: nid("row"),
  mcp_id: mcpId,
  challenge: { ...blankBase(), text: "", kpi: blankKpi(), consequence_of_inaction: "" },
  initiative: { ...blankBase(), name: "", kpi: blankKpi(), milestone: { text: "", date: "" }, owner: "", timeline: "" },
  our_resource_plan: blankLeaf(),
  anticipated_roi: blankLeaf(),
  fix_picture: { must_do: blankLeaf(), our_match: blankLeaf(), why_us: blankLeaf() },
  value: { metrics: [], figure: blankLeaf(), personal_value: [] },
});

export function emptyBusinessCase(): BusinessCase {
  return finalize({
    corporate_objective: { ...blankLeaf(), flavour: "", kpi: blankKpi() },
    mission_critical_priorities: [],
    rows: [],
    power: { decision_maker: blankLeaf(), budget_holder: blankLeaf(), influencers: [], blockers: [], how_they_buy: blankLeaf() },
    plan: { next_step: { ...blankBase(), text: "", owner: "", date: "" }, mutual_plan: [], decision_timeline: blankLeaf() },
    people: [],
    scores: { fit: 0, value: 0, power: 0, plan: 0, weakest: "value" },
    tackle_next: [],
  });
}

export const textOf = (b: Base): string => {
  const r = b as unknown as Record<string, unknown>;
  // People, metrics, priorities and initiatives match by name: a changed title, baseline or KPI is the same entry, updated.
  if (Array.isArray(r.roles) || "baseline" in r || "owner_lob" in r || "milestone" in r) return String(r.name ?? "");
  return [r.text, r.name, r.person, r.value].filter((x) => typeof x === "string" && x).join(" ");
};
const same = (a: Base, b: Base) => a.id === b.id || (textOf(a) !== "" && normQuote(textOf(a)) === normQuote(textOf(b)));
const kpiText = (k: Kpi) => [k.metric, k.baseline && k.target ? `${k.baseline} to ${k.target}` : k.target, k.by_when && `by ${k.by_when}`].filter(Boolean).join(", ");

// ---------- slots: the places the tree and its siblings can hold an item ----------

export type Slot = { level: Level; label: string; question: string; items: Base[]; list: boolean };

/** Every place an item can sit, with what it holds now. Drives the tackle list, the scores and the walk over all items. */
export function slotsOf(bc: BusinessCase): Slot[] {
  const s: Slot[] = [];
  const one = (level: Level, label: string, question: string, item: Base) => s.push({ level, label, question, items: [item], list: false });
  const many = (level: Level, label: string, question: string, items: Base[]) => s.push({ level, label, question, items, list: true });
  one("corporate_objective", "The corporate objective and its KPI", "What does the most senior executive answer to investors for this year: which top metric, by how much, by when?", bc.corporate_objective);
  many("mission_critical_priorities", "Mission-critical priorities", "Which programmes, each owned by a line of business, must succeed to reach that objective, and how are they measured?", bc.mission_critical_priorities);
  if (!bc.rows.length) many("challenge_initiative", "A challenge and the client initiative that answers it", "What blocks your most critical priority, and which initiative is already running against it?", []);
  for (const r of bc.rows) {
    const who = (r.initiative.name || r.challenge.text || "A priority").slice(0, 60);
    const p = (label: string) => `${who}: ${label}`;
    one("challenge_initiative", p("the challenge"), "What blocks this priority, how do you measure it, and what happens if nothing changes?", r.challenge);
    one("challenge_initiative", p("the client initiative"), "Which initiative answers it, who owns it, what is the next milestone and the date?", r.initiative);
    one("engagement_plan", p("our resource plan"), "Which of our resources would help this initiative most: expert inquiry, consultation, review, product?", r.our_resource_plan);
    one("engagement_plan", p("the anticipated ROI"), "What would success look like, for example weeks saved or cost avoided?", r.anticipated_roi);
    one("fix_picture", p("what a fix must do"), "What must a fix do for you to call it a success?", r.fix_picture.must_do);
    one("fix_picture", p("how we match"), "Where does what we bring fit that picture?", r.fix_picture.our_match);
    one("fix_picture", p("why us"), "Why us rather than the alternatives or doing it in-house?", r.fix_picture.why_us);
    many("value", p("metrics, baseline to target"), "Which number moves, from what to what?", r.value.metrics);
    one("value", p("the figure"), "What is that worth in money per year?", r.value.figure);
    many("value", p("personal value"), "What does this mean for each person who decides?", r.value.personal_value);
  }
  const pw = bc.power;
  one("power", "The decision maker", "Who signs this off?", pw.decision_maker);
  one("power", "The budget holder", "Whose budget pays for it?", pw.budget_holder);
  many("power", "Influencers", "Who else shapes the decision?", pw.influencers);
  many("power", "Blockers", "Who could block it, and why?", pw.blockers);
  one("power", "How they buy", "What steps does a purchase like this go through?", pw.how_they_buy);
  one("plan", "Next step", "What is the next step, who owns it, and by when?", bc.plan.next_step);
  many("plan", "Mutual plan", "Which milestones do we both commit to, with dates?", bc.plan.mutual_plan);
  one("plan", "Timeline to decision", "When must this be decided, and what drives that date?", bc.plan.decision_timeline);
  return s;
}

/** Every item in the case with its level. People sit apart. */
export function allItems(bc: BusinessCase): { level: Level | "people"; item: Base }[] {
  const out: { level: Level | "people"; item: Base }[] = [];
  for (const s of slotsOf(bc)) for (const item of s.items) out.push({ level: s.level, item });
  for (const p of bc.people) out.push({ level: "people", item: p });
  return out;
}

// ---------- normalising what the model sent ----------

/** A meeting quote takes its speaker from the transcript, never from the model. A note or prep case may name who said it. */
function speakerOf(quote: string, e: EvidenceSource, claimed: Record<string, unknown>): Speaker | null {
  if (e.kind === "meeting") {
    const first = normQuote(quote).split(/…|\.\.\./).map((x) => x.trim()).find((x) => x.length >= 8);
    const hit = first ? e.speakers?.find((x) => x.text.includes(first)) : undefined;
    return hit?.name ? { name: hit.name, title: hit.title } : null;
  }
  const name = clip(claimed.name, 120);
  return name ? { name, title: clip(claimed.title, 120) } : null;
}

function sourcesOf(raw: unknown, ev: EvidenceIndex): Source[] {
  const out: Source[] = [];
  const seen = new Set<string>();
  for (const x of list(raw, 12)) {
    const o = obj(x);
    const id = [o.meeting_board_id, o.prep_case_id, o.twenty_note_id, o.case_note_id].find((v) => typeof v === "string" && v) as string | undefined;
    const e = id ? ev.get(id) : undefined;
    if (!id || !e) continue;
    const kind = e.kind === "meeting" ? "meeting_board_id" : e.kind === "prep" ? "prep_case_id" : e.kind === "case_note" ? "case_note_id" : "twenty_note_id";
    if (o[kind] !== id) continue;
    const quote = clip(o.quote, 200);
    const verified = quote && quoteVerified(quote, e.texts) ? quote : "";
    const src: Source = { [kind]: id, quote: verified, date: e.date, label: e.label } as Source;
    const who = speakerOf(verified, e, obj(o.speaker));
    if (who) src.speaker = who;
    if (e.kind === "meeting" && e.confirmable === false) src.speaker_unknown = true;
    // A line a person typed into a meeting keeps its note when an earlier version is read again, so deleting the note still finds its facts after a rebuild.
    // An earlier version of this case, read again: a source that was marked "cannot confirm" stays so, whoever it was.
    if (ev.trusted && e.kind === "meeting" && o.speaker_unknown === true) src.speaker_unknown = true;
    if (ev.trusted && e.kind === "meeting" && typeof o.case_note_id === "string" && /^cn_[A-Za-z0-9_-]{1,64}$/.test(o.case_note_id)) {
      src.case_note_id = o.case_note_id;
      if (typeof o.attendee_id === "string" && /^at_[A-Za-z0-9_-]{1,64}$/.test(o.attendee_id)) src.attendee_id = o.attendee_id;
      if (typeof o.label === "string" && o.label) src.label = clip(o.label, 200);
      if (o.speaker_unknown === true) src.speaker_unknown = true;
    }
    const key = `${id}|${src.quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(src);
  }
  return out.slice(0, 6);
}

const confirmingDates = (sources: Source[]) => sources.filter((s) => s.meeting_board_id && s.quote && !s.speaker_unknown).map((s) => s.date).sort();

function baseOf(raw: Record<string, unknown>, ev: EvidenceIndex, hasContent: boolean, used: Set<string>): Base {
  let id = typeof raw.id === "string" && KEY_RE.test(raw.id) ? raw.id : nid("bi");
  while (used.has(id)) id = nid("bi");
  used.add(id);
  const sources = sourcesOf(raw.sources, ev);
  const asked = STATUSES.find((s) => s === raw.status) ?? "hypothesis";
  const dates = confirmingDates(sources);
  let status: Status;
  let contradiction: Base["contradiction"];
  if (!hasContent || !sources.length) status = "unknown";
  else if (asked === "confirmed" && dates.length) status = "confirmed";
  else if (asked === "contradicted" && dates.length) {
    const c = obj(raw.contradiction);
    const src = sourcesOf([{ meeting_board_id: c.meeting_board_id, quote: c.quote }], ev)[0];
    const text = clip(c.text, 400);
    if (src?.meeting_board_id && src.quote && !src.speaker_unknown && text && sources.some((s) => s.meeting_board_id && s.quote && !s.speaker_unknown && s.quote !== src.quote)) {
      status = "contradicted";
      contradiction = { text, quote: src.quote, date: src.date, meeting_board_id: src.meeting_board_id, ...(src.speaker ? { speaker: src.speaker } : {}) };
    } else status = "confirmed";
  } else status = "hypothesis";
  return { id, status, sources: status === "unknown" ? [] : sources, last_confirmed_at: status === "confirmed" || status === "contradicted" ? (dates.at(-1) ?? null) : null, ...(contradiction ? { contradiction } : {}) };
}

const kpiOf = (v: unknown): Kpi => {
  const o = obj(v);
  return { metric: clip(o.metric, 160), baseline: clip(o.baseline, 80), target: clip(o.target, 80), by_when: clip(o.by_when, 60) };
};
const kpiHas = (k: Kpi) => Boolean(k.metric || k.target);

export type NormalizeOpts = { evidence: EvidenceIndex };

/** Whatever the model (or the mock) sent, as a valid business case with the status rules applied. */
export function normalizeBusinessCase(raw: unknown, opts: NormalizeOpts): BusinessCase {
  const r = obj(raw);
  const ev = opts.evidence;
  const used = new Set<string>();
  const leafOf = (v: unknown): Leaf => {
    const o = obj(typeof v === "string" ? { text: v } : v);
    const text = clip(o.text, 500);
    const b = baseOf(o, ev, Boolean(text), used);
    return { ...b, text: b.status === "unknown" ? "" : text };
  };
  const listOf = <T extends Base>(v: unknown, max: number, make: (o: Record<string, unknown>) => T | null): T[] =>
    list(v, max).map((x) => make(obj(typeof x === "string" ? { text: x } : x))).filter((x): x is T => x !== null && x.status !== "unknown");
  const leaves = (v: unknown) => listOf<Leaf>(v, 12, (o) => {
    const l = leafOf(o);
    return l.text ? l : null;
  });

  const obRaw = obj(r.corporate_objective);
  const ob = leafOf(obRaw);
  const objective: Objective = { ...ob, flavour: FLAVOURS.find((f) => f === obRaw.flavour) ?? "", kpi: ob.status === "unknown" ? blankKpi() : kpiOf(obRaw.kpi) };

  const rawIds = new Map<string, string>();
  const byName = new Map<string, string>();
  const mcps = listOf<Mcp>(r.mission_critical_priorities, 12, (o) => {
    const name = clip(o.name ?? o.text, 200);
    if (!name) return null;
    const m: Mcp = { ...baseOf(o, ev, true, used), name, owner_lob: clip(o.owner_lob, 120), kpi: kpiOf(o.kpi) };
    if (typeof o.id === "string") rawIds.set(o.id, m.id);
    byName.set(normQuote(name), m.id);
    return m;
  });
  const mcpOf = (o: Record<string, unknown>) => (typeof o.mcp_id === "string" ? rawIds.get(o.mcp_id) : undefined) ?? byName.get(normQuote(clip(o.mcp_name, 200))) ?? "";

  const rows: Row[] = list(r.rows, 20).map((x) => {
    const o = obj(x);
    const ch = obj(o.challenge);
    const ci = obj(o.client_initiative ?? o.initiative);
    const chText = clip(ch.text, 400);
    const ciName = clip(ci.name, 200);
    const ms = obj(ci.milestone);
    const fp = obj(o.fix_picture);
    const va = obj(o.value);
    const chBase = baseOf(ch, ev, Boolean(chText), used);
    const ciBase = baseOf(ci, ev, Boolean(ciName), used);
    return {
      id: typeof o.id === "string" && KEY_RE.test(o.id) && !used.has(o.id) ? o.id : nid("row"),
      mcp_id: mcpOf(o),
      challenge: { ...chBase, text: chBase.status === "unknown" ? "" : chText, kpi: kpiOf(ch.kpi), consequence_of_inaction: clip(ch.consequence_of_inaction, 400) },
      initiative: { ...ciBase, name: ciBase.status === "unknown" ? "" : ciName, kpi: kpiOf(ci.kpi), milestone: { text: clip(ms.text, 200), date: isDay(ms.date) ? ms.date : clip(ms.date, 40) }, owner: clip(ci.owner, 120), timeline: clip(ci.timeline, 160) },
      our_resource_plan: leafOf(o.our_resource_plan),
      anticipated_roi: leafOf(o.anticipated_roi),
      fix_picture: { must_do: leafOf(fp.must_do), our_match: leafOf(fp.our_match), why_us: leafOf(fp.why_us) },
      value: {
        metrics: listOf<Metric>(va.metrics, 10, (m) => {
          const name = clip(m.name, 160);
          return name ? { ...baseOf(m, ev, true, used), name, baseline: clip(m.baseline, 120), target: clip(m.target, 120) } : null;
        }),
        figure: leafOf(va.figure),
        personal_value: listOf<PersonalValue>(va.personal_value, 12, (m) => {
          const value = clip(m.value ?? m.text, 400);
          return value ? { ...baseOf(m, ev, true, used), person: clip(m.person, 120), value } : null;
        }),
      },
    };
  }).filter((row) => row.challenge.status !== "unknown" || row.initiative.status !== "unknown");

  const po = obj(r.power);
  const pl = obj(r.plan);
  const ns = obj(pl.next_step);
  const nsText = clip(ns.text, 300);
  const nsBase = baseOf(ns, ev, Boolean(nsText), used);
  const bc: BusinessCase = {
    corporate_objective: objective,
    mission_critical_priorities: mcps,
    rows,
    power: { decision_maker: leafOf(po.decision_maker), budget_holder: leafOf(po.budget_holder), influencers: leaves(po.influencers), blockers: leaves(po.blockers), how_they_buy: leafOf(po.how_they_buy) },
    plan: { next_step: { ...nsBase, text: nsBase.status === "unknown" ? "" : nsText, owner: clip(ns.owner, 120), date: isDay(ns.date) ? ns.date : clip(ns.date, 40) }, mutual_plan: leaves(pl.mutual_plan), decision_timeline: leafOf(pl.decision_timeline) },
    people: listOf<Person>(r.people, 30, (o) => {
      const name = clip(o.name, 120);
      if (!name) return null;
      const roles = [...new Set(list(o.roles, 8).map((x) => ROLES.find((role) => role === x)).filter((x): x is Role => Boolean(x)))];
      return { ...baseOf(o, ev, true, used), name, title: clip(o.title, 160), roles, cares_about: clip(o.cares_about, 300), layers: [] };
    }),
    scores: { fit: 0, value: 0, power: 0, plan: 0, weakest: "value" },
    tackle_next: [],
  };
  const sc = obj(r.scores);
  for (const k of FACTOR_KEYS) bc.scores[k] = Number(obj(sc[k]).score ?? sc[k]);
  const known = new Set(allItems(bc).map((x) => x.item.id));
  bc.tackle_next = list(r.tackle_next, 8).flatMap((x) => {
    const o = obj(x);
    const level = LEVELS.find((l) => l === o.level);
    const question = clip(o.question, 240);
    return level && question ? [{ id: nid("tn"), level, item_id: typeof o.item_id === "string" && known.has(o.item_id) ? o.item_id : "", text: clip(o.text, 240), question }] : [];
  });
  return finalize(bc);
}

// ---------- merging a later build into the earlier case ----------

const rank = (s: Status) => (s === "unknown" ? 0 : s === "hypothesis" ? 1 : s === "confirmed" ? 2 : 3);
function unionSources(a: Source[], b: Source[]): Source[] {
  const out: Source[] = [];
  const seen = new Set<string>();
  for (const s of [...a, ...b]) {
    const key = `${s.meeting_board_id ?? s.prep_case_id ?? s.twenty_note_id ?? s.case_note_id}|${s.quote}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(s);
    }
  }
  return out.slice(0, 8);
}
const newest = (a: string | null, b: string | null) => (a && b ? (a > b ? a : b) : (a ?? b));

/** One item, earlier (p) and later (n). New evidence upgrades and appends sources. Confirmed only falls to contradicted on a newer, different client quote. */
function mergeItem<T extends Base>(p: T, n: T): T {
  const sources = unionSources(p.sources, n.sources);
  if (p.status === "confirmed") {
    const disagree = Boolean(n.contradiction?.speaker && p.sources.some((s) => s.speaker && normQuote(s.speaker.name) !== normQuote(n.contradiction!.speaker!.name)));
    // A newer client quote contradicts. Two stakeholders who disagree on the same day do too: both quotes and both names stay.
    if (n.status === "contradicted" && n.contradiction && p.last_confirmed_at && (n.contradiction.date > p.last_confirmed_at || (disagree && n.contradiction.date === p.last_confirmed_at)) && !p.sources.some((s) => s.quote === n.contradiction!.quote)) {
      return { ...p, status: "contradicted", sources, contradiction: n.contradiction };
    }
    if (n.status === "confirmed") {
      const newer = (n.last_confirmed_at ?? "") >= (p.last_confirmed_at ?? "");
      return { ...(newer ? n : p), id: p.id, status: "confirmed", sources, last_confirmed_at: newest(p.last_confirmed_at, n.last_confirmed_at) };
    }
    return { ...p, sources };
  }
  if (p.status === "contradicted") {
    if (n.status === "confirmed" && n.last_confirmed_at && p.contradiction && n.last_confirmed_at > p.contradiction.date) return { ...n, id: p.id, sources };
    return { ...p, sources };
  }
  if (rank(n.status) >= rank(p.status)) return { ...n, id: p.id, sources: n.status === "unknown" ? [] : sources };
  return { ...p, sources };
}

const holdsEvidence = (b: Base) => b.status === "confirmed" || b.status === "contradicted";

/** Lists merge by identity (id or text). A build that no longer lists a confirmed item never deletes it. `onMatch` sees each matched pair. */
function mergeList<T extends Base>(prev: T[], next: T[], onMatch?: (p: T, n: T) => void): T[] {
  const taken = new Set<T>();
  const out = next.map((n) => {
    const p = prev.find((x) => !taken.has(x) && same(x, n));
    if (!p) return n;
    taken.add(p);
    onMatch?.(p, n);
    return mergeItem(p, n);
  });
  for (const p of prev) if (!taken.has(p) && holdsEvidence(p)) out.push(p);
  return out;
}

const rowBricks = (r: Row): Base[] => [r.challenge, r.initiative, r.our_resource_plan, r.anticipated_roi, r.fix_picture.must_do, r.fix_picture.our_match, r.fix_picture.why_us, r.value.figure, ...r.value.metrics, ...r.value.personal_value];
/** Rows are keyed by priority plus initiative name (or by id). */
const sameRow = (a: Row, b: Row) => a.id === b.id || (a.mcp_id === b.mcp_id && a.initiative.name !== "" && normQuote(a.initiative.name) === normQuote(b.initiative.name));

function mergeRow(p: Row, n: Row): Row {
  return {
    id: p.id,
    mcp_id: p.mcp_id || n.mcp_id,
    challenge: mergeItem(p.challenge, n.challenge),
    initiative: mergeItem(p.initiative, n.initiative),
    our_resource_plan: mergeItem(p.our_resource_plan, n.our_resource_plan),
    anticipated_roi: mergeItem(p.anticipated_roi, n.anticipated_roi),
    fix_picture: { must_do: mergeItem(p.fix_picture.must_do, n.fix_picture.must_do), our_match: mergeItem(p.fix_picture.our_match, n.fix_picture.our_match), why_us: mergeItem(p.fix_picture.why_us, n.fix_picture.why_us) },
    value: { metrics: mergeList(p.value.metrics, n.value.metrics), figure: mergeItem(p.value.figure, n.value.figure), personal_value: mergeList(p.value.personal_value, n.value.personal_value) },
  };
}

/** The earlier case and a fresh build over all the evidence, merged by the rules in the file header. */
export function mergeBusinessCases(prev: BusinessCase | null, next: BusinessCase): BusinessCase {
  if (!prev) return next;
  const remap = new Map<string, string>();
  const mcps = mergeList(prev.mission_critical_priorities, next.mission_critical_priorities, (p, n) => remap.set(n.id, p.id));
  const nextRows = next.rows.map((r) => ({ ...r, mcp_id: remap.get(r.mcp_id) ?? r.mcp_id }));
  const taken = new Set<Row>();
  const rows = nextRows.map((n) => {
    const p = prev.rows.find((x) => !taken.has(x) && sameRow(x, n));
    if (!p) return n;
    taken.add(p);
    return mergeRow(p, n);
  });
  // A row any of whose bricks the client confirmed is never dropped by a later build.
  for (const p of prev.rows) if (!taken.has(p) && rowBricks(p).some(holdsEvidence)) rows.push(p);
  const pw = (a: BusinessCase["power"], b: BusinessCase["power"]): BusinessCase["power"] => ({
    decision_maker: mergeItem(a.decision_maker, b.decision_maker),
    budget_holder: mergeItem(a.budget_holder, b.budget_holder),
    influencers: mergeList(a.influencers, b.influencers),
    blockers: mergeList(a.blockers, b.blockers),
    how_they_buy: mergeItem(a.how_they_buy, b.how_they_buy),
  });
  const people = mergeList(prev.people, next.people).map((m) => {
    const p = prev.people.find((x) => same(x, m));
    const n = next.people.find((x) => same(x, m));
    return p && n ? { ...m, roles: [...new Set([...p.roles, ...n.roles])], title: m.title || p.title || n.title, cares_about: m.cares_about || p.cares_about || n.cares_about } : m;
  });
  return finalize({
    corporate_objective: mergeItem(prev.corporate_objective, next.corporate_objective),
    mission_critical_priorities: mcps,
    rows,
    power: pw(prev.power, next.power),
    plan: { next_step: mergeItem(prev.plan.next_step, next.plan.next_step), mutual_plan: mergeList(prev.plan.mutual_plan, next.plan.mutual_plan), decision_timeline: mergeItem(prev.plan.decision_timeline, next.plan.decision_timeline) },
    people,
    scores: next.scores,
    tackle_next: next.tackle_next,
  });
}

// ---------- scores and tackle next ----------

/** Scores cannot exceed the evidence: with no confirmed item at the level a factor reads 1 at most, with one it reads 3 at most. */
export function finalize(bc: BusinessCase): BusinessCase {
  const order: FactorKey[] = ["power", "value", "plan", "fit"];
  const items = allItems(bc);
  const conf: Record<string, number> = {};
  for (const k of FACTOR_KEYS) {
    conf[k] = items.filter((x) => x.level === FACTOR_LEVEL[k] && x.item.status === "confirmed").length;
    const raw = Math.round(Number(bc.scores[k]));
    const cap = conf[k] === 0 ? 1 : conf[k] === 1 ? 3 : 4;
    bc.scores[k] = Number.isFinite(raw) ? Math.min(cap, Math.max(0, raw)) : 0;
  }
  for (const p of bc.people) p.layers = layersOf(bc, p.name);
  bc.scores.weakest = [...FACTOR_KEYS].sort((a, b) => bc.scores[a] - bc.scores[b] || conf[a] - conf[b] || order.indexOf(a) - order.indexOf(b))[0];
  const status = new Map(items.map((x) => [x.item.id, x.item.status]));
  bc.tackle_next = bc.tackle_next.filter((t) => !t.item_id || status.get(t.item_id) !== "confirmed").slice(0, 5);
  if (bc.tackle_next.length < 3) bc.tackle_next = tackleNext(bc);
  return bc;
}

/** The layers of the case a person has contributed: every level with an item whose source quotes them. */
export function layersOf(bc: BusinessCase, name: string): Level[] {
  const n = normQuote(name);
  const out = new Set<Level>();
  for (const { level, item } of allItems(bc)) {
    if (level === "people") continue;
    const said = item.sources.some((s) => s.speaker && normQuote(s.speaker.name) === n) || Boolean(item.contradiction?.speaker && normQuote(item.contradiction.speaker.name) === n);
    if (said) out.add(level);
  }
  return LEVELS.filter((l) => out.has(l));
}

const EXEC = /\b(ceo|cfo|cio|coo|cto|chief|president|managing director|executive|evp|svp)\b/i;
const TECH = /\b(architect|engineer|cto|technical|technology|developer|it manager|head of it|data)\b/i;
/** Who to ask about a layer, from the people already in the case who have not given it yet. Executives for the top, architects for fix detail. */
export function askWho(bc: BusinessCase, level: Level): string {
  const by = (re: RegExp) => bc.people.find((p) => re.test(p.title) && !p.layers.includes(level));
  const named = (p: Person) => `${p.name}${p.title ? ` (${p.title})` : ""}`;
  if (level === "corporate_objective" || level === "mission_critical_priorities") {
    const p = by(EXEC);
    return p ? `Ask ${named(p)}, or find the annual report.` : "Ask an executive, or find the annual report.";
  }
  if (level === "fix_picture") {
    const p = by(TECH);
    return p ? `Ask ${named(p)}.` : "Ask the architect or technical lead.";
  }
  if (level === "challenge_initiative") {
    const owner = bc.mission_critical_priorities.find((m) => m.owner_lob)?.owner_lob;
    return owner ? `Ask the owner in ${owner}.` : "Ask the line-of-business owner.";
  }
  return "";
}

/** The most valuable open slots: the weakest factor's level first, then the tree top-down. Used when the model gave fewer than three. */
export function tackleNext(bc: BusinessCase): TackleItem[] {
  const first = FACTOR_LEVEL[bc.scores.weakest];
  const order: Level[] = [first, ...LEVELS.filter((l) => l !== first)];
  const slots = slotsOf(bc);
  // Open slots per level, in order. Round-robin across the levels so one level cannot fill the list.
  const open = new Map<Level, TackleItem[]>();
  for (const level of order) {
    const items: TackleItem[] = [];
    for (const s of slots.filter((x) => x.level === level)) {
      const o = s.items.length === 0 ? null : s.items.find((i) => i.status !== "confirmed");
      if (s.items.length && !o) continue;
      const text = [o && o.status !== "unknown" ? `${s.label} is still our hypothesis.` : `${s.label} is not known yet.`, askWho(bc, level)].filter(Boolean).join(" ");
      items.push({ id: nid("tn"), level, item_id: o?.id ?? "", text, question: s.question });
    }
    open.set(level, items);
  }
  const out: TackleItem[] = [];
  for (let round = 0; out.length < 5 && round < 20; round++) {
    for (const level of order) {
      const next = open.get(level)![round];
      if (next && out.length < 5) out.push(next);
    }
  }
  return out;
}

/** What each meeting added: per board, the items it backs with a client quote. Derived, never stored. */
export function meetingsAdded(bc: BusinessCase): Map<string, { level: Level | "people"; text: string; status: Status }[]> {
  const out = new Map<string, { level: Level | "people"; text: string; status: Status }[]>();
  for (const { level, item } of allItems(bc)) {
    const boards = new Set(item.sources.filter((s) => s.meeting_board_id && s.quote).map((s) => s.meeting_board_id as string));
    const r = item as unknown as { kpi?: Kpi };
    const text = clip([textOf(item), r.kpi && kpiHas(r.kpi) ? `(${kpiText(r.kpi)})` : ""].filter(Boolean).join(" "), 140);
    for (const id of boards) out.set(id, [...(out.get(id) ?? []), { level, text, status: item.status }]);
  }
  return out;
}

export { kpiText };
