/**
 * Workshop mode routes. The seller is signed in; the Present window is a second view of their own live meeting and reads
 * `projectCase` of the case the live screen last refreshed (never a model call from here). Controls (Hide, Pause, Blank, phase)
 * are held in memory per meeting. A snapshot stores the projected case under a token for 14 days; it has no feedback route.
 * Nothing here confirms an item: confirmation stays with the recording and live-overlay.ts. Text is never logged.
 */
import type http from "node:http";
import type { BusinessCase } from "./business-case-model.ts";
import { assertPresentSafe, brandOf, projectCase, type PresentView } from "./case-present.ts";
import type { LiveRow } from "./live-store.ts";
import { PresentStore } from "./present-state.ts";
import { HttpError, type Store, type User } from "./store.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

export const SNAPSHOT_DAYS = 14;

export function createPresentRoutes(deps: {
  store: Store;
  /** Send the window's view to every Present window open on this meeting's board. */
  push: (boardId: string, view: PresentView) => void;
  /** Register a Present window (an open response) on the board. */
  subscribe: (boardId: string, res: http.ServerResponse, userId: string) => void;
  startStream: (res: http.ServerResponse) => void;
}) {
  const { store } = deps;
  const state = new PresentStore(store.database);

  const saved = (row: LiveRow): BusinessCase | null => (store.dealCases.latest(row.deal_case_id)?.json as BusinessCase | undefined) ?? null;
  const meeting = (row: LiveRow) => ({ meeting_type: row.meeting_type, slot_min: row.slot_min, created_at: row.created_at, brand: brandOf(store.spaces.brandFor(row.workspace, row.opportunity_id)) });
  const language = (row: LiveRow) => store.contentLanguage(row.board_id);
  const viewOf = (row: LiveRow) => state.view(row.id, language(row), meeting(row), saved(row));
  /** `userId` is the caller: the snapshot list is read with the space check of the person asking, not as the row owner. */
  const panelOf = (row: LiveRow, userId: string) => ({ ...state.panel(row.id, language(row), meeting(row), saved(row)), snapshots: store.caseSharesFor(userId, row.board_id), meeting: { id: row.id, mode: row.mode, status: row.status, type: row.meeting_type, slot_min: row.slot_min }, present_url: `/case/${row.workspace}/${row.opportunity_id}/present?m=${row.id}` });

  /** The live screen refreshed the case: keep it for the window and send the window its new view. */
  function onCase(row: LiveRow, bc: BusinessCase) {
    state.setCase(row.id, bc);
    deps.push(row.board_id, viewOf(row));
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, readJson, send } = h;
    const mine = (user: User | null, id: string) => {
      const me = requireUser(user);
      return { me, row: store.live.get(me.id, id) };
    };

    // The window: only the room's view, nothing about hidden items.
    on("GET", "/api/live/:id/present", async (_req, res, _url, p, user) => {
      const { row } = mine(user, p.id);
      send(res, 200, { view: viewOf(row) });
    });
    on("GET", "/api/live/:id/present/events", async (req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      deps.startStream(res);
      res.write(`event: present\ndata: ${JSON.stringify(viewOf(row))}\n\n`);
      deps.subscribe(row.board_id, res, me.id);
      req.on("close", () => res.end());
    });

    // The seller's panel: the controls and every item, hidden ones included.
    on("GET", "/api/live/:id/present/panel", async (_req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      send(res, 200, panelOf(row, me.id));
    });
    on("POST", "/api/live/:id/present/controls", async (req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      const body = await readJson<Record<string, unknown>>(req).catch(() => ({}) as Record<string, unknown>);
      state.apply(row.id, body, language(row), meeting(row), saved(row));
      deps.push(row.board_id, viewOf(row));
      send(res, 200, panelOf(row, me.id));
    });

    // A read-only snapshot of the agreed case. Real meetings only: a practice meeting is never shared.
    on("POST", "/api/live/:id/present/snapshot", async (_req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      if (row.mode === "sim") throw new HttpError(409, "A practice meeting is never shared.");
      const c = state.state(row.id);
      const view = projectCase(c.bc ?? saved(row), { language: language(row), brand: brandOf(store.spaces.brandFor(row.workspace, row.opportunity_id)), mode: "snapshot", hidden: c.hidden });
      if (!view.sections.some((s) => s.groups.length)) throw new HttpError(409, "There is nothing to share yet.");
      assertPresentSafe(view);
      const share = store.createCaseShare(me.id, row.board_id, view, SNAPSHOT_DAYS);
      send(res, 201, share);
    });

    // Public, by token: the stored snapshot, checked again on the way out.
    on("GET", "/api/case-share/:token", async (_req, res, _url, p) => {
      const json = store.caseShareJson(p.token);
      if (!json) throw new HttpError(404, "This link is closed");
      let view: PresentView;
      try {
        view = JSON.parse(json) as PresentView;
        // A snapshot made before brands existed carries none: it reads as the shared brand.
        view.brand = brandOf(view.brand);
        assertPresentSafe(view);
      } catch {
        throw new HttpError(404, "This link is closed");
      }
      send(res, 200, view);
    });
  }

  return { mount, onCase, state, viewOf, panelOf };
}
export type PresentApi = ReturnType<typeof createPresentRoutes>;
