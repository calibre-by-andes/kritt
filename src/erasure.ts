// Erasure of one person on request (GDPR): the ONE exception to the append-only case event log. Pure helpers, no database, no clock.
// The rule: an event that names the person keeps its id, key, time, kind, workspace, deal, case, provenance, bot and schema and loses the
// rest. The person's entry leaves people_json, the summary becomes a fixed marker and the source becomes erased:<event_id>. Matching is
// exact and never by name alone: an entry that carries a Twenty id is reached only by that id, and an entry typed with no id is reached only
// when the caller named its event (the same normalised typed name AND an event id the owner picked). Erasing one person must not touch another.
import type { CaseEvent, EventPerson } from "./case-events-store.ts";
import { normalise } from "./person-resolver.ts";

export const ERASED_SUMMARY = "[erased on request]";
export const ERASED_OWNER = "[erased]";
/** The ticket reference a caller supplies for an erasure. It is the only free value in the audit row, so it is short and plain. */
export const REQUEST_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
export const erasedSource = (eventId: string): string => `erased:${eventId}`;
/** A reader never validates an erased source as a reference. The prefix cannot be sent by a caller: it is not a reference. */
export const isErased = (e: Pick<CaseEvent, "source">): boolean => e.source.startsWith("erased:");

/** What to erase: a Twenty id, and/or a normalised name with the ids of the events where that name was typed with no id (`unlinked`). */
export type ErasureMatch = { twenty_id: string | null; name: string | null; unlinked: Set<string> };

/**
 * Does this person entry of event `eventId` name the person? An entry with a Twenty id matches only the same id: a name never reaches a
 * linked entry. An entry with no id matches only when a name was given, the normalised typed name is equal and the event is one the caller picked.
 */
export function namesPerson(p: EventPerson, eventId: string, m: ErasureMatch): boolean {
  if (p.twenty_id !== null) return m.twenty_id !== null && p.twenty_id === m.twenty_id;
  return m.name !== null && m.unlinked.has(eventId) && normalise(p.name_as_typed) === m.name;
}

export type Matched = {
  /** The rows to redact: the events that name the person, then the retraction rows that point at them. */
  events: CaseEvent[];
  /** The normalised names the matched entries were typed as: what the stakeholder count looks for. */
  names: Set<string>;
};

/** Which rows of one workspace's log an erasure touches. `all` is every row, retractions and withdrawn events included. */
export function matchEvents(all: CaseEvent[], m: ErasureMatch): Matched {
  const direct = all.filter((e) => e.kind !== "retraction" && e.people.some((p) => namesPerson(p, e.event_id, m)));
  const ids = new Set(direct.map((e) => e.event_id));
  const retractions = all.filter((e) => e.kind === "retraction" && e.supersedes !== null && ids.has(e.supersedes));
  const names = new Set<string>();
  for (const e of direct) for (const p of e.people) if (namesPerson(p, e.event_id, m)) names.add(normalise(p.name_as_typed));
  return { events: [...direct, ...retractions], names };
}

/** The columns an erased row gets. Other people on the same event stay in people_json; a caution's owner is replaced; the rest is kept. */
export function redact(e: CaseEvent, m: ErasureMatch): { people_json: string; summary: string; source: string; caution_owner: string | null } {
  return {
    people_json: JSON.stringify(e.people.filter((p) => !namesPerson(p, e.event_id, m))),
    summary: ERASED_SUMMARY,
    source: erasedSource(e.event_id),
    caution_owner: e.kind === "caution" ? ERASED_OWNER : e.caution_owner,
  };
}
