// Shared pieces for the stored-pages tests: a counting Twenty stand-in (PersonSources) and a way to put events straight into the store.
// Synthetic names only.
import { randomUUID } from "node:crypto";
import type { EventInput } from "../src/case-events-store.ts";
import type { PersonFull } from "../src/crm-twenty.ts";
import type { PersonSources } from "../src/person-lookup.ts";
import type { Store } from "../src/store.ts";

export const person = (name: string, jobTitle = "Buyer", companyId: string | null = null, id: string = randomUUID()): PersonFull => ({ id, name, jobTitle, email: null, companyId });

export type Spy = PersonSources & { calls: { people: number; directory: number }; set(people: PersonFull[]): void; down: boolean };
type Dir = { deals?: Record<string, { name: string; pointOfContactId: string | null }>; companies?: Record<string, string> };

/** A Twenty stand-in per workspace. `calls` counts reads; `down` makes Twenty stop answering. */
export function spy(byWorkspace: Record<string, PersonFull[]>, dir: Record<string, Dir> = {}): Spy {
  const calls = { people: 0, directory: 0 };
  const state = { ...byWorkspace };
  const s: Spy = {
    calls,
    down: false,
    set(people) {
      for (const k of Object.keys(state)) state[k] = people;
    },
    async people(_u, ws) {
      calls.people++;
      return s.down ? null : { people: state[ws] ?? [], truncated: false };
    },
    async directory(_u, ws) {
      calls.directory++;
      if (s.down) return null;
      const d = dir[ws] ?? {};
      return { deals: new Map(Object.entries(d.deals ?? {})), companies: new Map(Object.entries(d.companies ?? {})) };
    },
  };
  return s;
}

let n = 0;
/** One event straight into the store; the lane check is not under test here. */
export function addEvent(store: Store, ownerId: string, ws: string, e: Partial<EventInput> & { kind: EventInput["kind"]; deal_id?: string | null; case_id?: string | null; ts: string }, botId = "bot_test") {
  const { deal_id = null, case_id = null, ts, ...rest } = e;
  const input: EventInput = { people: [], summary: "A step", source: `gmail:seed${String(++n).padStart(8, "0")}`, provenance: "live", expires_at: null, caution_owner: null, supersedes: null, ...rest };
  return store.caseEvents.add({ bot_id: botId, owner_id: ownerId }, ws, { deal_id: deal_id ?? (case_id ? null : randomUUID()), case_id }, input, ts).event;
}
