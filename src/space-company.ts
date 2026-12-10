// What of a company a person held to the space wall may read. Two spaces can share one company in Twenty: a deal in space A and a deal in
// space B both point at it. The company's people, notes and open deals then belong to both, so a caller in A must not get B's deal, B's notes
// or B's contacts through the company. This is the one place that decides it; every read keyed by a company id goes through it.
//
// For a caller NOT held to the wall (the owner, a legacy person, a bot bound to the workspace only) `readableCompany` returns null: no limit.
// For a held caller, or a bot bound to a space, it returns the deals of that company sitting in a space the caller can read, and the people
// who are the contact on one of them. Notes are limited to notes linked to one of those deals (`readableNotes`). A note on the company alone is
// linked to no deal, so it is not readable: it cannot be tied to a space.
//
// The deal list is read once per workspace and kept for CACHE_MS, and the answer per caller and company for the same time, so an associate
// cannot turn this into a stream of Twenty reads.
import type { DealRef, NoteFull, PersonRow, TwentyClient } from "./crm-twenty.ts";
import type { Store } from "./store.ts";

export const COMPANY_SCOPE_CACHE_MS = 30_000;
const MAX_ENTRIES = 500;

export type ReadableCompany = { deals: DealRef[]; dealIds: Set<string>; contactIds: Set<string> };

type Caches = { deals: Map<string, { at: number; value: Promise<DealRef[]> }>; scope: Map<string, { at: number; value: Promise<ReadableCompany> }> };
const caches = new WeakMap<Store, Caches>();
const cachesOf = (store: Store): Caches => {
  let c = caches.get(store);
  if (!c) caches.set(store, (c = { deals: new Map(), scope: new Map() }));
  return c;
};
const trim = <V>(m: Map<string, V>) => {
  if (m.size > MAX_ENTRIES) for (const k of [...m.keys()].slice(0, m.size - MAX_ENTRIES)) m.delete(k);
};

/** Forgets what was cached for this store: after a membership, role, move or archive change nobody may keep a view of a space they left. */
export function clearCompanyScope(store: Store): void {
  const c = caches.get(store);
  c?.deals.clear();
  c?.scope.clear();
}

/**
 * Is this caller held to the space wall, as a person or as a bot bound to one space? Inside the workspace they are a partner of they are
 * not: the companies, people and notes of that workspace are theirs to read in full.
 */
export const isHeldCaller = (store: Store, userId: string, ws?: string | null): boolean => store.spaces.heldIn(userId, ws);

/** The readable part of one company for a held caller, or null when the caller is not held (no limit). */
export async function readableCompany(store: Store, client: TwentyClient, userId: string, ws: string, companyId: string, now = Date.now()): Promise<ReadableCompany | null> {
  if (!isHeldCaller(store, userId, ws)) return null;
  const c = cachesOf(store);
  const bound = store.spaces.boundSpace() ?? "";
  const key = `${userId}|${bound}|${ws}|${companyId}`;
  const hit = c.scope.get(key);
  if (hit && now - hit.at < COMPANY_SCOPE_CACHE_MS) return hit.value;
  const load = async (): Promise<ReadableCompany> => {
    let all = c.deals.get(ws);
    if (!all || now - all.at >= COMPANY_SCOPE_CACHE_MS) {
      all = { at: now, value: client.listDeals() };
      c.deals.set(ws, all);
      all.value.catch(() => c.deals.delete(ws));
    }
    const visible = store.spaces.dealFilter(userId, ws);
    const deals = (await all.value).filter((d) => d.companyId === companyId && visible(d.id));
    return { deals, dealIds: new Set(deals.map((d) => d.id)), contactIds: new Set(deals.map((d) => d.pointOfContactId ?? "").filter(Boolean)) };
  };
  const entry = { at: now, value: load() };
  c.scope.set(key, entry);
  trim(c.scope);
  entry.value.catch(() => c.scope.delete(key));
  return entry.value;
}

/** The people at a company this caller may see: everyone for a caller not held, else only the contacts of readable deals. */
export const readablePeople = (people: PersonRow[], scope: ReadableCompany | null): PersonRow[] => (scope ? people.filter((p) => scope.contactIds.has(p.id)) : people);

/** The notes linked to a readable deal of the company, newest first. Notes on the company alone are not included. */
export async function readableNotes(client: TwentyClient, scope: ReadableCompany, limit: number): Promise<NoteFull[]> {
  if (!scope.dealIds.size) return [];
  const links = await client.noteLinks({ opportunityIds: [...scope.dealIds] });
  const ids = [...new Set(links.map((l) => l.noteId))];
  return (await client.notesById(ids)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, limit);
}
