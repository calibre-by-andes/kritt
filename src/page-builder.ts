// Nightly pages: person pages and case pages are rebuilt every night from Kritt's own records and one read of Twenty, and stored. A lookup
// serves the stored copy while it is current (same log mark as the workspace now, built within the max age) and rebuilds on demand when it
// is not. The rule: a stored page is exactly what the renderer gives for the same data, so it can never say more than a lookup does, and every
// read and write is scoped to the owner and one workspace. Twenty is read once per rebuild (people, then the directory), never once per person.
// If Twenty does not answer, the rebuild still runs from Kritt's own data, stamps the pages so, and deletes no person page for it.
// An erasure that commits while a page is being built (events are read, then Twenty is awaited, then pages are saved) wins: the count of
// erasures taken at the start is compared inside the final transaction and a changed count discards the whole build (summary.discarded).
// A page built across such a race is returned to the caller but never stored.
import { personRef, createPersonLookup, type PersonHit, type PersonSources } from "./person-lookup.ts";
import { caseTimeline, renderCasePage, renderPersonPage, type CaseView } from "./person-page.ts";
import type { Workspace } from "./crm-twenty.ts";
import type { CaseEvent } from "./case-events-store.ts";
import { osloDay } from "./mandate.ts";
import type { PageKind, StoredPage } from "./page-store.ts";
import type { Store } from "./store.ts";

export type TwentyState = "ok" | "truncated" | "unavailable";
export type RebuildSummary = { workspace: string; persons: number; cases: number; removed: number; twenty: TwentyState; ms: number; discarded?: true };
export type NightlySummary = { workspaces: RebuildSummary[]; errors: number; ms: number };
export type CaseRefInput = { deal_id?: string | null; case_id?: string | null };
export type CasePageResult = { ref: string; view: CaseView; page: string; page_source: "stored" | "built"; page_built_at: string };

const HOUR_MS = 3_600_000;
const OSLO_HOUR = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Oslo", hour: "2-digit", hourCycle: "h23" });
/** The hour (0..23) in Oslo for a moment. */
export const osloHour = (ms: number): number => Number(OSLO_HOUR.format(new Date(ms)));
export const caseRef = (r: CaseRefInput): string => (r.deal_id ? `deal:${r.deal_id}` : `case:${r.case_id}`);

export type PagesDeps = { store: Store; sources: PersonSources; workspaces: () => string[]; now?: () => number; maxAgeHours?: number; rebuildHour?: number; log?: (message: string) => void };

export function createPages(deps: PagesDeps) {
  const { store, sources } = deps;
  const now = deps.now ?? Date.now;
  const maxAgeMs = (deps.maxAgeHours ?? 36) * HOUR_MS;
  const rebuildHour = deps.rebuildHour ?? 3;
  const log = deps.log ?? ((m: string) => console.error(m));
  const people = createPersonLookup({ store, sources, now });

  /** The stored page when it is current: built under the same log mark as now, and younger than the max age. */
  function fresh(ownerId: string, ws: string, kind: PageKind, ref: string, mark: string): StoredPage | null {
    const page = store.pages.get(ownerId, ws, kind, ref);
    return page && page.log_mark === mark && now() - Date.parse(page.built_at) < maxAgeMs ? page : null;
  }
  function save(ownerId: string, ws: string, kind: PageKind, ref: string, markdown: string, data: unknown, mark: string): StoredPage {
    const page: StoredPage = { kind, ref, markdown, data_json: JSON.stringify(data), log_mark: mark, built_at: new Date(now()).toISOString() };
    store.pages.put(ownerId, ws, page);
    return page;
  }

  /** The events of each deal and case, grouped once so a case page never scans the whole log. */
  function byRef(all: CaseEvent[]): Map<string, CaseEvent[]> {
    const m = new Map<string, CaseEvent[]>();
    for (const e of all) for (const ref of [e.deal_id ? `deal:${e.deal_id}` : "", e.case_id ? `case:${e.case_id}` : ""]) if (ref) m.set(ref, [...(m.get(ref) ?? []), e]);
    return m;
  }

  /** The directory read gives deal names; a prep case's title is in Kritt's own case list. */
  const titleOf = (ownerId: string, ws: string, r: CaseRefInput, dealName: string | null | undefined, caseTitles?: Map<string, string>): string | null => {
    if (r.deal_id) return dealName ?? null;
    return (caseTitles ?? new Map(store.cases.list(ownerId, { workspace: ws }).map((k) => [k.id, k.title]))).get(r.case_id!) ?? null;
  };

  /** Rebuilds every person and case page of one workspace of one owner. */
  async function rebuild(ownerId: string, ws: string): Promise<RebuildSummary> {
    const t0 = performance.now();
    // The mark is read before the events: an event that lands during the build leaves the pages stale, never wrongly current.
    const mark = store.caseEvents.mark(ownerId, ws);
    const erasures = store.caseEvents.erasures(ownerId, ws);
    const g = await people.gather(ownerId, ws as Workspace);
    const scope = people.inScope(g);
    const dir = await sources.directory(ownerId, ws as Workspace, people.companyIdsOf(g, scope));
    const twenty: TwentyState = g.twenty === null || dir === null ? "unavailable" : g.twenty.truncated ? "truncated" : "ok";
    const put: [PageKind, string, string, unknown][] = [];
    const personRefs = new Set<string>();
    for (const hit of people.hits(g, scope, dir)) {
      const ref = personRef(hit);
      if (personRefs.has(ref)) continue;
      personRefs.add(ref);
      put.push(["person", ref, renderPersonPage(hit, ws), { twenty, hit } satisfies { twenty: TwentyState; hit: PersonHit }]);
    }
    const caseRefs = new Set<string>();
    for (const [ref, events] of byRef(g.all)) {
      const r = ref.startsWith("deal:") ? { deal_id: ref.slice(5) } : { case_id: ref.slice(5) };
      const title = titleOf(ownerId, ws, r, dir?.deals.get(r.deal_id ?? "")?.name, g.caseTitles);
      const view = caseTimeline(events, r, g.nowMs);
      caseRefs.add(ref);
      put.push(["case", ref, renderCasePage(view, ws, title), { twenty, title, view }]);
    }
    // One transaction: the pages land whole. A person who no longer appears loses the page, and so does a case with no event left;
    // a Twenty that did not answer proves nothing about people, so no person page is deleted for it.
    const removed = store.pages.transaction((): number | null => {
      if (store.caseEvents.erasures(ownerId, ws) !== erasures) return null;
      for (const [kind, ref, markdown, data] of put) save(ownerId, ws, kind, ref, markdown, data, mark);
      let gone = 0;
      for (const row of store.pages.list(ownerId, ws, "case")) if (!caseRefs.has(row.ref)) (store.pages.deleteOne(ownerId, ws, "case", row.ref), gone++);
      if (twenty === "ok") for (const row of store.pages.list(ownerId, ws, "person")) if (!personRefs.has(row.ref)) (store.pages.deleteOne(ownerId, ws, "person", row.ref), gone++);
      return gone;
    });
    const ms = Math.round(performance.now() - t0);
    if (removed === null) return { workspace: ws, persons: 0, cases: 0, removed: 0, twenty, ms, discarded: true };
    return { workspace: ws, persons: personRefs.size, cases: caseRefs.size, removed, twenty, ms };
  }

  /** Every active user who has events, in every enabled workspace. One workspace failing does not stop the others. */
  async function rebuildAll(): Promise<NightlySummary> {
    const t0 = performance.now();
    const enabled = deps.workspaces();
    const out: RebuildSummary[] = [];
    let errors = 0;
    for (const { owner_id, workspace } of store.caseEvents.workspacesWithEvents()) {
      if (!enabled.includes(workspace) || store.userById(owner_id)?.status !== "active") continue;
      try {
        out.push(await rebuild(owner_id, workspace));
      } catch (error) {
        errors++;
        log(`page rebuild failed: ${error instanceof Error ? error.name : "error"}`);
      }
    }
    return { workspaces: out, errors, ms: Math.round(performance.now() - t0) };
  }

  /**
   * The nightly check, run every 15 minutes: once per Oslo day, after the configured hour, and never when the hour is -1.
   * The day row is claimed first (insert-or-ignore), so a restart, a second replica or a second call at once does not run it twice.
   */
  async function tick(): Promise<"ran" | "skipped"> {
    if (rebuildHour < 0) return "skipped";
    const at = now();
    if (osloHour(at) < rebuildHour) return "skipped";
    const day = osloDay(at);
    if (!store.pages.claimRun(day, new Date(at).toISOString())) return "skipped";
    try {
      const summary = await rebuildAll();
      store.pages.finishRun(day, new Date(now()).toISOString(), { workspaces: summary.workspaces.length, persons: summary.workspaces.reduce((n, w) => n + w.persons, 0), cases: summary.workspaces.reduce((n, w) => n + w.cases, 0), errors: summary.errors, discarded: summary.workspaces.filter((w) => w.discarded).length, ms: summary.ms });
    } catch (error) {
      log(`nightly page run failed: ${error instanceof Error ? error.name : "error"}`);
      try { store.pages.finishRun(day, new Date(now()).toISOString(), { error: error instanceof Error ? error.name : "error" }); } catch { /* the store itself failed: the day stays claimed, the timer goes on */ }
    }
    return "ran";
  }

  /** One case page for the case_page tool: the stored copy when current, else built now and stored. */
  async function casePage(ownerId: string, ws: string, r: CaseRefInput): Promise<CasePageResult> {
    const ref = caseRef(r);
    const mark = store.caseEvents.mark(ownerId, ws);
    const erasures = store.caseEvents.erasures(ownerId, ws);
    const view = (page: StoredPage) => (JSON.parse(page.data_json) as { view: CaseView }).view;
    const hit = fresh(ownerId, ws, "case", ref, mark);
    if (hit) return { ref, view: view(hit), page: hit.markdown, page_source: "stored", page_built_at: hit.built_at };
    const dir = r.deal_id ? await sources.directory(ownerId, ws as Workspace, []) : null;
    const v = caseTimeline(store.caseEvents.forWorkspace(ownerId, ws).filter((e) => (r.deal_id ? e.deal_id === r.deal_id : e.case_id === r.case_id)), r, now());
    const title = titleOf(ownerId, ws, r, dir?.deals.get(r.deal_id ?? "")?.name);
    const markdown = renderCasePage(v, ws, title);
    // An erasure that committed since the start: the page is returned as built but not stored.
    if (store.caseEvents.erasures(ownerId, ws) !== erasures) return { ref, view: v, page: markdown, page_source: "built", page_built_at: new Date(now()).toISOString() };
    const stored = save(ownerId, ws, "case", ref, markdown, { twenty: r.deal_id ? (dir ? "ok" : "unavailable") : "ok", title, view: v }, mark);
    return { ref, view: v, page: stored.markdown, page_source: "built", page_built_at: stored.built_at };
  }

  return { rebuild, rebuildAll, tick, fresh, save, casePage, rebuildHour, maxAgeMs };
}
export type Pages = ReturnType<typeof createPages>;
