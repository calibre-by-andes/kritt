// GET /api/boards/summary: everything the Boards page needs to tell a seller what each board is, without opening it.
// One pass over the seller's own boards (SQLite only), plus at most one batched Twenty read per workspace, supplied by deals.directory.
// A board only ever asks its own workspace for names, so Harbor and Summit never mix. If Twenty is slow or down the rows still come back,
// with names null and a label the page can show instead.
import { boardDate, boardMinutes, isoDay } from "./deals.ts";
import { isWorkspace, type DealRef, type Workspace } from "./crm-twenty.ts";
import type { stationView } from "./station.ts";
import type { Board, Store } from "./store.ts";

type View = ReturnType<typeof stationView>;
export type Directory = { deals: Map<string, DealRef>; companies: Map<string, string> };
export type BoardState = "live" | "draft" | "sent" | "not_sent";

/** A session that says it is live but started long ago was never closed (a crash or a closed tab). It is not a live meeting. */
export const LIVE_WINDOW_MS = 12 * 3_600_000;

type Session = { status: string; started_at: string | null; ended_at: string | null; created_at: string };

/** Live now > Draft (nothing held yet) > Sent to CRM (a note from this board is registered) > Not sent. */
export function boardState(input: { sessions: Session[]; passes: number; sent: boolean; now: number }): { state: BoardState; held: boolean } {
  const held = input.sessions.some((s) => s.started_at || s.ended_at) || input.passes > 0;
  const live = input.sessions.some((s) => s.status === "live" && !s.ended_at && s.started_at && input.now - Date.parse(s.started_at) < LIVE_WINDOW_MS);
  const state: BoardState = live ? "live" : !held ? "draft" : input.sent ? "sent" : "not_sent";
  return { state, held };
}

/** The last held session: its day and, when it has ended, its length in minutes. */
export function lastSession(sessions: Session[]): { date: string; length_min: number | null } | null {
  const held = sessions.filter((s) => s.started_at || s.ended_at);
  if (!held.length) return null;
  const at = (s: Session) => s.started_at || s.ended_at || s.created_at;
  const last = [...held].sort((a, b) => (at(a) < at(b) ? -1 : 1)).at(-1)!;
  return { date: isoDay(at(last)), length_min: boardMinutes([last]) };
}

export type SummaryDeps = {
  store: Store;
  view: (boardId: string) => View;
  directory: (userId: string, ws: Workspace, companyIds: string[]) => Promise<Directory | null>;
  workspaces: () => Workspace[];
  now: () => number;
};

export async function boardsSummary(userId: string, deps: SummaryDeps) {
  const { store } = deps;
  const boards = store.listBoards(userId);
  const on = new Set(deps.workspaces());
  // Boards by workspace, so each workspace is read once and only for its own boards.
  const byWs = new Map<Workspace, Board[]>();
  for (const b of boards) if (isWorkspace(b.crm_workspace) && on.has(b.crm_workspace)) byWs.set(b.crm_workspace, [...(byWs.get(b.crm_workspace) ?? []), b]);
  const dirs = new Map<Workspace, Directory | null>();
  await Promise.all(
    [...byWs].map(async ([ws, list]) => {
      const companyIds = list.filter((b) => !b.crm_opportunity_id && b.crm_company_id).map((b) => b.crm_company_id as string);
      dirs.set(ws, await deps.directory(userId, ws, companyIds));
    }),
  );
  const rows = boards.map((b) => {
    const facts = store.meetingFacts(b.id);
    const view = deps.view(b.id);
    const ws = isWorkspace(b.crm_workspace) && on.has(b.crm_workspace) ? b.crm_workspace : null;
    const sent = ws !== null && store.crmNotes(b.id).some((n) => n.workspace === ws);
    const { state, held } = boardState({ sessions: facts.sessions, passes: view.passes, sent, now: deps.now() });
    const last = lastSession(facts.sessions);
    const dir = ws ? (dirs.get(ws) ?? null) : null;
    const deal = dir && b.crm_opportunity_id ? (dir.deals.get(b.crm_opportunity_id) ?? null) : null;
    const companyId = deal?.companyId ?? b.crm_company_id;
    const crmNext = deal && (deal.nextStep || deal.nextStepDate) ? { text: deal.nextStep, date: deal.nextStepDate } : null;
    const own = facts.next_step ? { text: facts.next_step.replace(/\s+/g, " ").trim().slice(0, 200), date: null } : null;
    const covered = view.topics.filter((t) => t.covered).length;
    const activity = [b.updated_at, ...facts.sessions.flatMap((s) => [s.started_at, s.ended_at])].filter(Boolean).sort().at(-1) as string;
    return {
      id: b.id,
      alias: b.opportunity_name,
      language: b.language,
      language2: b.language2,
      detected_language: b.detected_language,
      link: ws ? { workspace: ws, kind: b.crm_opportunity_id ? "deal" : b.crm_company_id ? "company" : "none" } : null,
      company: companyId && dir ? (dir.companies.get(companyId) ?? null) : null,
      deal: deal ? deal.name : null,
      names: ws && (b.crm_opportunity_id || b.crm_company_id) ? (dir ? "ok" : "unavailable") : null,
      last_meeting: last?.date ?? null,
      length_min: last?.length_min ?? null,
      held,
      state,
      sent,
      coverage: { topics: view.topics.map((t) => ({ id: t.id, title: t.title, state: t.state })), covered, total: view.topics.length, gaps: covered < view.topics.length },
      next_step: crmNext ?? own,
      created: boardDate(facts.sessions, b.created_at),
      updated_at: b.updated_at,
      last_activity: activity,
    };
  });
  rows.sort((a, b) => (a.last_activity < b.last_activity ? 1 : a.last_activity > b.last_activity ? -1 : a.alias.localeCompare(b.alias)));
  return { crm: on.size > 0, workspaces: [...on], boards: rows };
}
