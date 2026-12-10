// Account workstreams over HTTP: list, add, change (status and the rest), and confirm or dismiss a proposal. All under the deal
// (/api/crm/:ws/deals/:id/...), so the space gate (src/space-gate.ts) runs first and a deal outside the caller's space is a 404; the store
// applies the same wall again (src/workstream-store.ts). A write checks the deal exists in this workspace's CRM, so a deal id from the other
// workspace is a 404. A bot reads inside its lane and proposes through the MCP tool; it never writes or confirms here (not a bot write route).
import type http from "node:http";
import { currentActor } from "./actor.ts";
import { isRecordId } from "./crm-twenty.ts";
import type { createDeals } from "./deals-routes.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workstreamView, type Proposal } from "./workstream-store.ts";
import { nextDue, parseWorkstream, parseWorkstreamPatch } from "./workstream-model.ts";
import { changeEntry, eventEntry, HISTORY_KINDS, meetingEntry, mergeHistory, signalEntry,researchEntry, type HistoryEntry } from "./account-history.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;
type Deals = ReturnType<typeof createDeals>;

export function createWorkstreamRoutes(deps: { store: Store; deals: Deals }) {
  const { store, deals } = deps;

  /** The workspace for a deal of the path. A write also needs the deal to exist in this workspace's CRM. */
  async function dealOf(userId: string, wsParam: unknown, id: string, write: boolean) {
    const { client, ws } = deals.need(userId, wsParam);
    if (!isRecordId(id)) throw new HttpError(400, "Not a deal id.");
    if (write) await deals.twenty(() => client.getDeal(id));
    return ws;
  }
  const people = (): void => {
    if (currentActor()) throw new HttpError(403, "A bot proposes through propose_workstream; a person writes and confirms.");
  };

  /** A proposal as a caller sees it: the bot's name (never its id), never the space or the owner. */
  const proposalView = (p: Proposal) => ({ id: p.id, kind: p.kind, workstream_id: p.workstream_id, workstream_title: p.workstream_title, payload: p.payload, quote: p.quote, meeting_id: p.meeting_id, proposed_by: p.proposed_by, status: p.status, bot: p.bot_id ? (store.bots.get(p.bot_id)?.name ?? "") : "", created_at: p.created_at });

  async function list(userId: string, wsParam: unknown, id: string, asBot: boolean) {
    const ws = await dealOf(userId, wsParam, id, false);
    const rows = store.workstreams.list(userId, ws, id);
    const canWrite = !asBot && store.spaces.mayDeal(userId, ws, id, "write");
    return {
      workspace: ws,
      deal_id: id,
      open_count: rows.filter((r) => workstreamView(r).open).length,
      can_write: canWrite,
      next_due: ((n) => (n ? workstreamView(n) : null))(nextDue(rows)),
      workstreams: rows.map(workstreamView),
      // What the listener or a bot proposed and nobody has decided. A bot is not shown these: they are for the person who decides.
      proposals: asBot ? [] : store.workstreams.pending(userId, ws, id).map(proposalView),
    };
  }

  /**
   * The account's history: ended meetings (with their goal and result), the steps logged on the deal and the workstream log, merged newest first. Read-only.
   * Each source applies its own wall: the live store's space rule for meetings, the deal read's narrowing for steps (src/deals-routes.ts eventsOf),
   * the workstream store's wall for the log. A bot sees the workstream log only, as it sees no steps on the deal read.
   */
  async function history(userId: string, wsParam: unknown, id: string, asBot: boolean, kind: unknown) {
    const ws = await dealOf(userId, wsParam, id, false);
    const nameOf = (botId: string | null) => (botId ? (store.bots.get(botId)?.name ?? "") : "");
    const changes = store.workstreams.changes(userId, ws, id).map((c) => changeEntry(c, nameOf(c.bot_id)));
    let meetings: HistoryEntry[] = [];
    let events: HistoryEntry[] = [];
    if (!asBot) {
      const dc = store.dealCases.byDeal(ws, id);
      if (dc && store.dealCases.may(userId, dc, "read")) meetings = store.live.forDeal(userId, dc.id).map(meetingEntry).filter((e): e is HistoryEntry => e !== null);
      events = deals.eventsOf(userId, ws, id).map((e) => eventEntry(e, nameOf(e.actor.bot_id)));
    }
    const signals = asBot ? [] : store.signals.list(userId,ws,id,{pinned:true,limit:300}).map(signalEntry);
    const research=asBot?[]:store.research.pinned(userId,ws,id).map(researchEntry);
    return { workspace: ws, deal_id: id, kinds: [...HISTORY_KINDS], entries: mergeHistory({ meetings, events, changes, signals,research }, { kind }) };
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, readJson, send } = h;
    on("GET", "/api/crm/:ws/deals/:id/workstreams", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      send(res, 200, await list(me.id, p.ws, p.id, Boolean((user as { bot?: unknown } | null)?.bot)));
    });
    on("GET", "/api/crm/:ws/deals/:id/history", async (_req, res, url, p, user) => {
      const me = requireUser(user);
      send(res, 200, await history(me.id, p.ws, p.id, Boolean((user as { bot?: unknown } | null)?.bot), url.searchParams.get("kind")));
    });
    on("POST", "/api/crm/:ws/deals/:id/workstreams", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      people();
      const input = parseWorkstream(await readJson<unknown>(req).catch(() => null));
      const ws = await dealOf(me.id, p.ws, p.id, true);
      send(res, 201, { workstream: workstreamView(store.workstreams.create(me.id, ws, p.id, input)) });
    });
    on("PATCH", "/api/crm/:ws/deals/:id/workstreams/:wid", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      people();
      const patch = parseWorkstreamPatch(await readJson<unknown>(req).catch(() => null));
      const ws = await dealOf(me.id, p.ws, p.id, true);
      send(res, 200, { workstream: workstreamView(store.workstreams.update(me.id, ws, p.id, p.wid, patch)) });
    });
    on("POST", "/api/crm/:ws/deals/:id/workstream-proposals/:pid/confirm", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      people();
      const ws = await dealOf(me.id, p.ws, p.id, true);
      const out = store.workstreams.confirm(me.id, ws, p.id, p.pid);
      send(res, 200, { proposal: proposalView(out.proposal), workstream: workstreamView(out.workstream) });
    });
    on("POST", "/api/crm/:ws/deals/:id/workstream-proposals/:pid/dismiss", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      people();
      const ws = await dealOf(me.id, p.ws, p.id, true);
      send(res, 200, { proposal: proposalView(store.workstreams.dismiss(me.id, ws, p.id, p.pid)) });
    });
  }

  return { mount, list, history, proposalView };
}
