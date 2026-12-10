// lookup_person: who is this, and where do we stand with them. Read-only. It gathers candidates inside ONE workspace of ONE owner from
// three places (Twenty people, Kritt stakeholders on the owner's prep cases, and the people already named in case events), ranks them
// with the pure resolver, and for the top person (or each of at most five when it is ambiguous) adds the last contact, the open
// cautions and the deals and cases they appear on. The workspace is decided by the caller from the bot's locked lane; nothing here
// widens it. Directory data never comes here: the CLI adds its own local candidates on the client side.
import type { createDeals } from "./deals-routes.ts";
import type { PersonFull, Workspace } from "./crm-twenty.ts";
import { CONTACT_KINDS, openCautions, retractedIds, visibleEvents, type CaseEvent } from "./case-events-store.ts";
import { dedupeCandidates, normalise, resolvePerson, type PersonCandidate, type RankedCandidate } from "./person-resolver.ts";
import type { Store } from "./store.ts";

type Deals = ReturnType<typeof createDeals>;

/** What lookup reads from Twenty. A function returning null means Twenty could not be reached; lookup then works from Kritt's own data. */
export type PersonSources = {
  people(userId: string, ws: Workspace): Promise<{ people: PersonFull[]; truncated: boolean } | null>;
  /** Deal and company names. Company names are asked for by id; deals carry their point of contact. */
  directory(userId: string, ws: Workspace, companyIds: string[]): Promise<{ deals: Map<string, { name: string; pointOfContactId: string | null }>; companies: Map<string, string> } | null>;
};

export type ContactLine = { event_id: string; ts: string; kind: string; summary: string; source: string; provenance: string; deal_id: string | null; case_id: string | null };
export type CautionLine = { event_id: string; ts: string; summary: string; source: string; expires_at: string; caution_owner: string; deal_id: string | null; case_id: string | null; applies_to: "person" | "deal_or_case" };
export type PersonHit = {
  name: string;
  org: string | null;
  role: string | null;
  twenty_id: string | null;
  confidence: number;
  sources: string[];
  last_contact: ContactLine | null;
  /** The newest steps that name this person, any kind except a caution (cautions have their own list). At most five. */
  recent: ContactLine[];
  open_cautions: CautionLine[];
  deals: { deal_id: string; name: string | null }[];
  cases: { case_id: string; title: string | null }[];
  /** How many steps naming this person were withdrawn as wrongly logged. Their content is never repeated. */
  retracted: number;
};
export type LookupResult = {
  query: string;
  workspace: string;
  status: "match" | "ambiguous" | "none";
  ambiguous: boolean;
  confidence: number;
  candidates: PersonHit[];
  sources: { twenty: "ok" | "truncated" | "unavailable"; stakeholders: number; events: number };
  note: string;
};

const LINKS_MAX = 20;
const RECENT_MAX = 5;
const line = (e: CaseEvent): ContactLine => ({ event_id: e.event_id, ts: e.ts, kind: e.kind, summary: e.summary, source: e.source, provenance: e.provenance, deal_id: e.deal_id, case_id: e.case_id });
const PEOPLE_CACHE_MS = 120_000;

/** The default sources: the same Twenty client and cached directory the rest of Kritt uses. People are cached for two minutes per user and workspace. */
export function twentySources(deals: Deals, now: () => number = Date.now): PersonSources {
  const cache = new Map<string, { at: number; value: { people: PersonFull[]; truncated: boolean } }>();
  return {
    async people(userId, ws) {
      const key = `${userId}:${ws}`;
      const hit = cache.get(key);
      if (hit && now() - hit.at < PEOPLE_CACHE_MS) return hit.value;
      try {
        const { client } = deals.need(userId, ws);
        const value = await deals.twenty(() => client.allPeople());
        cache.set(key, { at: now(), value });
        return value;
      } catch {
        return null;
      }
    },
    async directory(userId, ws, companyIds) {
      const dir = await deals.directory(userId, ws, companyIds);
      return dir ? { deals: new Map([...dir.deals].map(([id, d]) => [id, { name: d.name, pointOfContactId: d.pointOfContactId }])), companies: dir.companies } : null;
    },
  };
}

type Stakeholder = { name: string; role: string; case_id: string; case_title: string; company_name: string };
type Directory = Awaited<ReturnType<PersonSources["directory"]>>;
type Shown = { candidate: PersonCandidate; score: number }[];

/** Everything one workspace of one owner holds that a person hit is built from. Read once; the lookup and the nightly builder both start here. */
export type Gathered = {
  ws: Workspace;
  /** Every event including retraction rows, newest first. */
  all: CaseEvent[];
  /** Visible events only, newest first. */
  events: CaseEvent[];
  stake: Stakeholder[];
  twenty: Awaited<ReturnType<PersonSources["people"]>>;
  people: PersonCandidate[];
  holders: Map<string, number>;
  caseTitles: Map<string, string>;
  open: CaseEvent[];
  nowMs: number;
  /** The visible events that name this person, newest first. */
  mine(c: PersonCandidate): CaseEvent[];
  /** The withdrawn events that named this person: only their count is ever shown. */
  withdrawnOf(c: PersonCandidate): CaseEvent[];
};

/** The stable reference of a person page: the Twenty id when there is one, else the normalised name. */
export const personRef = (p: { twenty_id: string | null; name: string }): string => p.twenty_id ?? `name:${normalise(p.name)}`;

/** The stakeholders on this owner's prep cases in the workspace, from each case's latest model. */
export function caseStakeholders(store: Store, ownerId: string, ws: string): Stakeholder[] {
  const out: Stakeholder[] = [];
  for (const c of store.cases.list(ownerId, { workspace: ws })) {
    const model = store.cases.model(c.id)?.model as { stakeholders?: { name?: unknown; role?: unknown }[] } | undefined;
    for (const s of model?.stakeholders ?? []) if (typeof s.name === "string" && s.name.trim()) out.push({ name: s.name.trim(), role: typeof s.role === "string" ? s.role : "", case_id: c.id, case_title: c.title, company_name: c.company_name });
  }
  return out;
}

export function createPersonLookup(deps: { store: Store; sources: PersonSources; now?: () => number }) {
  const { store, sources } = deps;
  const now = deps.now ?? Date.now;
  const push = (m: Map<string, number[]>, k: string, i: number) => m.set(k, [...(m.get(k) ?? []), i]);

  const stakeholders = (ownerId: string, ws: string) => caseStakeholders(store, ownerId, ws);

  /**
   * An event names a person by Twenty id, or by a typed name equal to theirs when nobody else in the pool has that name.
   * Built as an index so a workspace with thousands of people does not scan every event once per person.
   */
  function namedIn(list: CaseEvent[], holders: Map<string, number>) {
    const byId = new Map<string, number[]>();
    const byName = new Map<string, number[]>();
    list.forEach((e, i) => {
      for (const p of e.people) (p.twenty_id ? push(byId, p.twenty_id, i) : push(byName, normalise(p.name_as_typed), i));
    });
    return (c: PersonCandidate): CaseEvent[] => {
      const at = new Set([...(c.twenty_id ? byId.get(c.twenty_id) ?? [] : []), ...(holders.get(normalise(c.name)) === 1 ? byName.get(normalise(c.name)) ?? [] : [])]);
      return [...at].sort((a, b) => a - b).map((i) => list[i]);
    };
  }

  /** The latest live contact. A backfilled step never outranks a live one, whatever its date. */
  function lastContact(mine: CaseEvent[]): ContactLine | null {
    const contact = mine.filter((e) => CONTACT_KINDS.includes(e.kind));
    const best = contact.reduce<CaseEvent | null>((b, e) => (!b || (e.provenance === "live" ? 1 : 0) > (b.provenance === "live" ? 1 : 0) || ((e.provenance === "live" ? 1 : 0) === (b.provenance === "live" ? 1 : 0) && e.ts > b.ts) ? e : b), null);
    return best ? line(best) : null;
  }

  /** The gather step: events, stakeholders, Twenty people (one call), the pool of candidates and who holds each name. */
  async function gather(ownerId: string, ws: Workspace): Promise<Gathered> {
    const all = store.caseEvents.forWorkspace(ownerId, ws);
    const withdrawn = retractedIds(all);
    // Retraction rows and the events they withdrew stay in the log but never reach a reader below, except as a count.
    const events = visibleEvents(all);
    const stake = stakeholders(ownerId, ws);
    const twenty = await sources.people(ownerId, ws);
    const known = new Set((twenty?.people ?? []).map((p) => p.id));
    const pool: PersonCandidate[] = [
      ...(twenty?.people ?? []).map((p) => ({ name: p.name, org: null, role: p.jobTitle || null, twenty_id: p.id, source: "twenty" })),
      ...stake.map((s) => ({ name: s.name, org: s.company_name || null, role: s.role || null, twenty_id: null, source: "stakeholder" })),
    ];
    // A person an event names by a Twenty id Twenty still holds is that Twenty person already. Anyone else enters under the name as typed.
    const typed = new Map<string, PersonCandidate>();
    for (const e of events) for (const p of e.people) if (!(p.twenty_id && known.has(p.twenty_id))) typed.set(`${p.twenty_id ?? ""}|${normalise(p.name_as_typed)}`, { name: p.name_as_typed, org: null, role: null, twenty_id: p.twenty_id, source: "event" });
    const people = dedupeCandidates([...pool, ...typed.values()]);
    const holders = new Map<string, number>();
    for (const c of people) holders.set(normalise(c.name), (holders.get(normalise(c.name)) ?? 0) + 1);
    const nowMs = now();
    return {
      ws, all, events, stake, twenty, people, holders, nowMs,
      caseTitles: new Map(store.cases.list(ownerId, { workspace: ws }).map((k) => [k.id, k.title])),
      open: openCautions(all, nowMs),
      mine: namedIn(events, holders),
      withdrawnOf: namedIn(all.filter((e) => withdrawn.has(e.event_id)), holders),
    };
  }

  /** The Twenty company ids of these people, for one directory read. */
  const companyIdsOf = (g: Gathered, shown: Shown): string[] => {
    const ids = new Set(shown.flatMap((r) => (r.candidate.twenty_id ? [r.candidate.twenty_id] : [])));
    return (g.twenty?.people ?? []).filter((p) => ids.has(p.id) && p.companyId).map((p) => p.companyId!);
  };

  /** The hit for each person shown: last contact, open cautions, deals and cases, and the count of withdrawn steps. */
  function hits(g: Gathered, shown: Shown, dir: Directory): PersonHit[] {
    const companyOf = new Map((g.twenty?.people ?? []).map((p) => [p.id, p.companyId]));
    const stakeBy = new Map<string, Stakeholder[]>();
    for (const s of g.stake) stakeBy.set(normalise(s.name), [...(stakeBy.get(normalise(s.name)) ?? []), s]);
    const pocDeals = new Map<string, string[]>();
    for (const [id, d] of dir?.deals ?? []) if (d.pointOfContactId) pocDeals.set(d.pointOfContactId, [...(pocDeals.get(d.pointOfContactId) ?? []), id]);
    return shown.map(({ candidate: c, score }) => {
      const mine = g.mine(c);
      const mineIds = new Set(mine.map((e) => e.event_id));
      const stakes = g.holders.get(normalise(c.name)) === 1 ? stakeBy.get(normalise(c.name)) ?? [] : [];
      const dealIds = new Set([...mine.flatMap((e) => (e.deal_id ? [e.deal_id] : [])), ...(c.twenty_id ? pocDeals.get(c.twenty_id) ?? [] : [])]);
      const caseIds = new Set([...mine.flatMap((e) => (e.case_id ? [e.case_id] : [])), ...stakes.map((s) => s.case_id)]);
      const cautions: CautionLine[] = g.open.flatMap((e) => {
        const direct = mineIds.has(e.event_id);
        const onRecord = e.people.length === 0 && ((e.deal_id && dealIds.has(e.deal_id)) || (e.case_id && caseIds.has(e.case_id)));
        return direct || onRecord ? [{ event_id: e.event_id, ts: e.ts, summary: e.summary, source: e.source, expires_at: e.expires_at!, caution_owner: e.caution_owner!, deal_id: e.deal_id, case_id: e.case_id, applies_to: direct ? ("person" as const) : ("deal_or_case" as const) }] : [];
      });
      const companyId = c.twenty_id ? companyOf.get(c.twenty_id) : null;
      return {
        name: c.name,
        org: (companyId && dir?.companies.get(companyId)) || c.org || stakes[0]?.company_name || null,
        role: c.role,
        twenty_id: c.twenty_id,
        confidence: score,
        sources: c.sources ?? [c.source],
        last_contact: lastContact(mine),
        recent: mine.filter((e) => e.kind !== "caution").slice(0, RECENT_MAX).map(line),
        open_cautions: cautions,
        deals: [...dealIds].slice(0, LINKS_MAX).map((id) => ({ deal_id: id, name: dir?.deals.get(id)?.name ?? null })),
        cases: [...caseIds].slice(0, LINKS_MAX).map((id) => ({ case_id: id, title: g.caseTitles.get(id) ?? null })),
        retracted: g.withdrawnOf(c).length,
      };
    });
  }

  /** The people who appear in this workspace's visible events or as a stakeholder on a prep case. Not everybody Twenty holds. */
  function inScope(g: Gathered): Shown {
    const stakeNames = new Set(g.stake.map((s) => normalise(s.name)));
    const appears = (c: PersonCandidate) => (c.sources ?? [c.source]).some((s) => s === "event" || s === "stakeholder") || stakeNames.has(normalise(c.name)) || g.mine(c).length > 0;
    return g.people.filter(appears).map((candidate) => ({ candidate, score: 1 }));
  }

  async function lookup(ownerId: string, ws: Workspace, query: string): Promise<LookupResult> {
    const g = await gather(ownerId, ws);
    const resolved = resolvePerson(query, g.people);
    const shown: RankedCandidate[] = resolved.ranked;
    const dir = shown.length ? await sources.directory(ownerId, ws, companyIdsOf(g, shown)) : null;
    const hitList = hits(g, shown, dir);
    const status = !hitList.length ? "none" : resolved.ambiguous ? "ambiguous" : "match";
    const twentyState = g.twenty === null ? "unavailable" : g.twenty.truncated ? "truncated" : "ok";
    const note =
      status === "none" ? "Nobody in this workspace is close to that name. Try the surname, or ask the person who gave it to you."
      : status === "ambiguous" ? "Several people could be meant. Show them with their organisation and ask which one; do not pick."
      : "One clear match.";
    return { query, workspace: ws, status, ambiguous: resolved.ambiguous, confidence: resolved.confidence, candidates: hitList, sources: { twenty: twentyState, stakeholders: g.stake.length, events: g.events.length }, note: twentyState === "unavailable" ? `${note} Twenty did not answer, so this is from Kritt's own records only.` : twentyState === "truncated" ? `${note} Twenty holds more people than one read returns, so a name may be missing.` : note };
  }

  return { lookup, gather, hits, inScope, companyIdsOf };
}
export type PersonLookup = ReturnType<typeof createPersonLookup>;
