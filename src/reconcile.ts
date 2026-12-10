// Daily reconciliation: find the cases whose log has a hole, so the owning agent can be told. Pure: no I/O, the clock is passed in.
// Four gaps. stale: an open deal or prep case with no visible event for `staleDays`. unmatched_person: a visible event that names a
// person the resolver can no longer match (a Twenty id Twenty lost, or a typed name that is unknown or ambiguous). lapsed_caution: a
// caution that expired at most `lapsedCautionDays` ago and was neither renewed nor retracted. pin_due: a visible event whose source will expire
// (src/source-pins.ts), has no pin and is past the due days (a backfilled step is due at once: its source is already old). Each gap goes to the bot that owns the record,
// else the bot that wrote its newest event (if still bound to the workspace), else to nobody ("unowned", the workspace lane).
// A gap carries ids, kinds, types and counts only. It never carries a person name, a deal name, a summary or a source.
import { createHash } from "node:crypto";
import { retractedIds, supersededIds, visibleEvents, type CaseEvent } from "./case-events-store.ts";
import { isClosedStage } from "./deals.ts";
import { isErased } from "./erasure.ts";
import { resolvePerson, type PersonCandidate } from "./person-resolver.ts";
import { isPinDue, needsPin, pinAgeDays } from "./source-pins.ts";

export const GAP_TYPES = ["stale", "unmatched_person", "lapsed_caution", "pin_due"] as const;
export type GapType = (typeof GAP_TYPES)[number];
export const GAPS_PER_GROUP = 50;
const DAY_MS = 86_400_000;

export type BotRef = { id: string; external_id: string | null; name: string };
export type Gap = { type: GapType; record: { kind: "deal" | "case"; id: string }; event_id?: string; days?: number; never?: true; bot_id: string | null };
type RawGap = Omit<Gap, "bot_id">;
export type Group = { bot: BotRef | null; counts: Record<GapType, number>; gaps: Gap[]; more?: number; digest: string };
export type Reconciliation = { workspace: string; generated_at: string; stale_days: number; people_check: "ok" | "skipped"; deals_check: "ok" | "skipped"; groups: Group[] };

export type ReconcileInput = {
  workspace: string;
  nowMs: number;
  options: { staleDays: number; lapsedCautionDays: number };
  /** Every event row of the workspace, retractions included. */
  events: CaseEvent[];
  /** Open or closed deals as Twenty holds them; null when Twenty did not answer. */
  deals: { id: string; stage: string | null }[] | null;
  cases: { id: string }[];
  /** Source pins: which sources need one, the due days, and the events already pinned. Absent: no pin_due gaps. */
  pins?: { dueDays: number; needs: (source: string) => boolean; pinned: Set<string> };
  /** The ids Twenty holds; null when unavailable. A truncated read cannot prove an id is gone. */
  people: { ids: Set<string>; truncated: boolean } | null;
  /** Twenty people and case stakeholders. Not the people the events name: those would always match themselves. */
  pool: PersonCandidate[];
  dealOwners: Map<string, string>;
  caseOwners: Map<string, string>;
  /** The bots whose locked lane binds this workspace. */
  bots: BotRef[];
};

const refOf = (e: CaseEvent): Gap["record"] | null => (e.deal_id ? { kind: "deal", id: e.deal_id } : e.case_id ? { kind: "case", id: e.case_id } : null);
const keyOf = (r: Gap["record"]) => `${r.kind}:${r.id}`;
const days = (nowMs: number, ts: string) => Math.max(0, Math.floor((nowMs - Date.parse(ts)) / DAY_MS));

/** The newest visible event per record. */
function newestByRecord(visible: CaseEvent[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of visible) {
    const r = refOf(e);
    if (r && (out.get(keyOf(r)) ?? "") < e.ts) out.set(keyOf(r), e.ts);
  }
  return out;
}

function staleGaps(i: ReconcileInput, visible: CaseEvent[]): RawGap[] {
  const newest = newestByRecord(visible);
  const open: Gap["record"][] = [...(i.deals ?? []).filter((d) => !isClosedStage(d.stage)).map((d) => ({ kind: "deal" as const, id: d.id })), ...i.cases.map((c) => ({ kind: "case" as const, id: c.id }))];
  return open.flatMap<RawGap>((record) => {
    const ts = newest.get(keyOf(record));
    if (ts === undefined) return [{ type: "stale" as const, record, never: true as const }];
    return i.nowMs - Date.parse(ts) > i.options.staleDays * DAY_MS ? [{ type: "stale" as const, record, days: days(i.nowMs, ts) }] : [];
  });
}

function unmatchedGaps(i: ReconcileInput, visible: CaseEvent[]): RawGap[] {
  if (!i.people || i.people.truncated) return [];
  const known = i.people.ids;
  const unknownName = (name: string) => {
    const r = resolvePerson(name, i.pool);
    return r.ranked.length === 0 || r.ambiguous;
  };
  const lost = (p: CaseEvent["people"][number]) => (p.twenty_id ? !known.has(p.twenty_id) : unknownName(p.name_as_typed));
  // An erased step names nobody it could be wrong about: it never makes a gap.
  return visible.flatMap((e) => {
    const record = refOf(e);
    return record && !isErased(e) && e.people.some(lost) ? [{ type: "unmatched_person" as const, record, event_id: e.event_id }] : [];
  });
}

function lapsedGaps(i: ReconcileInput): RawGap[] {
  const gone = retractedIds(i.events);
  const replaced = supersededIds(i.events);
  return i.events.flatMap((e) => {
    const record = refOf(e);
    if (!record || e.kind !== "caution" || !e.expires_at || gone.has(e.event_id) || replaced.has(e.event_id)) return [];
    const lapsedMs = i.nowMs - Date.parse(e.expires_at);
    return lapsedMs > 0 && lapsedMs <= i.options.lapsedCautionDays * DAY_MS ? [{ type: "lapsed_caution" as const, record, event_id: e.event_id, days: Math.floor(lapsedMs / DAY_MS) }] : [];
  });
}

function pinGaps(i: ReconcileInput, visible: CaseEvent[]): RawGap[] {
  const pins = i.pins;
  if (!pins) return [];
  const matches = (e: CaseEvent) => needsPin(e, pins.needs) && !pins.pinned.has(e.event_id) && isPinDue(e, i.nowMs, pins.dueDays);
  return visible.flatMap((e) => {
    const record = refOf(e);
    const age = pinAgeDays(e, i.nowMs);
    return record && matches(e) ? [{ type: "pin_due" as const, record, event_id: e.event_id, ...(age === null ? {} : { days: age }) }] : [];
  });
}

/** Who answers for a record: its owning bot, else the bot that wrote its newest event, either only while bound to the workspace. */
function ownerFor(i: ReconcileInput, record: Gap["record"], writers: Map<string, { ts: string; bot_id: string }>): string | null {
  const live = new Set(i.bots.map((b) => b.id));
  const owner = (record.kind === "deal" ? i.dealOwners : i.caseOwners).get(record.id);
  if (owner && live.has(owner)) return owner;
  const writer = writers.get(keyOf(record))?.bot_id;
  return writer && live.has(writer) ? writer : null;
}

/** The newest row on each record, retractions included: whoever last touched the record is who knows it. */
function newestWriters(events: CaseEvent[]): Map<string, { ts: string; bot_id: string }> {
  const out = new Map<string, { ts: string; bot_id: string }>();
  for (const e of events) {
    const r = refOf(e);
    if (r && (out.get(keyOf(r))?.ts ?? "") < e.ts) out.set(keyOf(r), { ts: e.ts, bot_id: e.actor.bot_id });
  }
  return out;
}

/** The digest ignores day counts, so a gap that only gets older does not look new. */
export const digestOf = (gaps: Gap[]): string =>
  createHash("sha256").update([...gaps].map((g) => `${g.type}|${g.record.kind}|${g.record.id}|${g.event_id ?? ""}`).sort().join("\n")).digest("hex");

const order = (a: Gap, b: Gap) =>
  GAP_TYPES.indexOf(a.type) - GAP_TYPES.indexOf(b.type) || (b.never ? 1 : 0) - (a.never ? 1 : 0) || (b.days ?? 0) - (a.days ?? 0) || a.record.id.localeCompare(b.record.id) || (a.event_id ?? "").localeCompare(b.event_id ?? "");

export function reconcile(i: ReconcileInput): Reconciliation {
  const visible = visibleEvents(i.events);
  const writers = newestWriters(i.events);
  const found = [...staleGaps(i, visible), ...unmatchedGaps(i, visible), ...lapsedGaps(i), ...pinGaps(i, visible)];
  const gaps: Gap[] = found.map((g) => ({ ...g, bot_id: ownerFor(i, g.record, writers) })).sort(order);
  const byBot = new Map<string | null, Gap[]>();
  for (const g of gaps) byBot.set(g.bot_id, [...(byBot.get(g.bot_id) ?? []), g]);
  const groups: Group[] = [...byBot].map(([botId, list]) => {
    const counts = { stale: 0, unmatched_person: 0, lapsed_caution: 0, pin_due: 0 };
    for (const g of list) counts[g.type]++;
    const bot = botId ? i.bots.find((b) => b.id === botId) ?? null : null;
    return { bot: bot && { id: bot.id, external_id: bot.external_id, name: bot.name }, counts, gaps: list.slice(0, GAPS_PER_GROUP), ...(list.length > GAPS_PER_GROUP ? { more: list.length - GAPS_PER_GROUP } : {}), digest: digestOf(list) };
  });
  groups.sort((a, b) => (a.bot?.name ?? "￿").localeCompare(b.bot?.name ?? "￿"));
  return { workspace: i.workspace, generated_at: new Date(i.nowMs).toISOString(), stale_days: i.options.staleDays, people_check: i.people && !i.people.truncated ? "ok" : "skipped", deals_check: i.deals ? "ok" : "skipped", groups };
}
