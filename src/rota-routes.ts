// POST /api/activity (a bot reports work done elsewhere, with references) and GET /api/rota (the rota page's data).
// The rota is for the person who owns the bots (browser session). A bot token may read it too, read-only, for the workspaces it is bound to:
// every bot of its owner there. Nobody sees another person's bots.
import type http from "node:http";
import { isWorkspace } from "./crm-twenty.ts";
import type { Authed } from "./bot-store.ts";
import { parseActivity } from "./activity-store.ts";
import { parseEvent, type CaseEvent } from "./case-events-store.ts";
import { refuseUnlocked } from "./lane-guard.ts";
import { addDays, boundWorkspaces, osloDay } from "./mandate.ts";
import type { Changes } from "./changes.ts";
import type { createDeals } from "./deals-routes.ts";
import { buildRota, rotaWindows, type RotaOp } from "./rota.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { featureWorkspace, workspaceHas, workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

type Deals = ReturnType<typeof createDeals>;

export function createRotaRoutes(deps: { store: Store; deals: Deals; workspaces: () => string[]; changes?: Changes; now?: () => number }) {
  const { store } = deps;
  const now = deps.now ?? Date.now;

  /** The rota of one person: their bots, their lanes, what the change log and the reports show for the week and the month. */
  function rotaFor(ownerId: string | string[], week: string | null, month: string | null, scope: { botIds?: string[]; workspaces?: string[]; /** Only bots whose locked lane binds them to these workspaces and no other. */ onlyBoundTo?: string[] } = {}) {
    const today = osloDay(now());
    const w = rotaWindows(today, week, month);
    const enabledWs = deps.workspaces();
    const inside = (id: string) => {
      if (!scope.onlyBoundTo) return true;
      const l = store.mandate.lane(id);
      const bound = l.version === 0 ? [] : boundWorkspaces(l.value, enabledWs);
      return bound.length > 0 && bound.every((x) => scope.onlyBoundTo!.includes(x));
    };
    const bots = (Array.isArray(ownerId) ? ownerId : [ownerId]).flatMap((o) => store.bots.list(o)).filter((b) => (!scope.botIds || scope.botIds.includes(b.id)) && inside(b.id)).map((b) => {
      const lane = store.mandate.lane(b.id);
      return { id: b.id, name: b.name, lane: lane.value, lane_version: lane.version };
    });
    const ids = bots.map((b) => b.id);
    // A day in Oslo is never more than a day away from the same day in UTC, so one extra day each side covers every boundary.
    const from = `${addDays([w.week_start, w.month_start].sort()[0], -1)}T00:00:00.000Z`;
    const to = `${addDays([w.week_end, w.month_end].sort().reverse()[0], 2)}T00:00:00.000Z`;
    const q = ids.map(() => "?").join(",");
    // Inside a workspace scope, a record of another workspace is left out. A prep case with no workspace ("-") stays.
    const ws = scope.workspaces ? [...scope.workspaces, "-"] : null;
    const wsSql = ws ? ` AND workspace IN (${ws.map(() => "?").join(",")})` : "";
    const rows = ids.length ? (store.prepare(`SELECT bot_id, op, record_type, record_id, workspace, created_at, after_json, undone_at FROM change_log WHERE bot_id IN (${q}) AND created_at >= ? AND created_at < ?${wsSql} ORDER BY created_at`).all(...ids, from, to, ...(ws ?? [])) as { bot_id: string; op: string; record_type: string; record_id: string; workspace: string; created_at: string; after_json: string; undone_at: string | null }[]) : [];
    const ops: RotaOp[] = rows.map((r) => ({ bot_id: r.bot_id, op: r.op, record_type: r.record_type, record_id: r.record_id, workspace: r.workspace, created_at: r.created_at, after: safe(r.after_json), undone: Boolean(r.undone_at) }));
    return buildRota({ today, week_start: w.week_start, month_start: w.month_start, month_end: w.month_end, bots, ops, activity: store.activity.between(ids, from, to).filter((a) => !scope.workspaces || !a.workspace || scope.workspaces.includes(a.workspace)), postits: store.postits.openByBots(ids).filter((p) => !scope.workspaces || scope.workspaces.includes(p.workspace)) });
  }

  /**
   * One activity report, shared by POST /api/activity and the MCP tool report_activity. `me` must carry a bot. The lane must be locked and
   * allow report_activity, and the workspace, deal and case must be inside the lane's workspaces. A deal or case the report names also gets
   * a line in its change log (with the short note, if any), so it shows on that record. Nothing here is undoable.
   * An optional `event` also writes one row to the case event log (src/case-events-store.ts), under the same lane and workspace checks.
   * A key already held returns the first event and writes nothing: no second activity row and no second change-log line.
 * An event with provenance backfill writes no activity row at all, whatever its date: it records history, so it never counts on the rota.
 * The event row and the change-log line are still written, and `occurred_at` may reach back BACKFILL_DAYS.
 * A retraction (kind retraction) takes the same path: it withdraws an earlier event, writes no activity row and never changes a rota count.
   */
  async function report(me: Authed, raw: unknown, extra: { case_id?: string | null; note?: string | null; event?: unknown } = {}) {
    const bot = me.bot!;
    const locked = store.mandate.lane(bot.id);
    if (locked.version === 0) refuseUnlocked(store, bot, null, "report_activity");
    const lane = locked.value;
    if (!lane.allowed_actions.includes("report_activity")) throw new HttpError(403, "report_activity is not in this bot's lane.");
    const rawEvent = extra.event !== undefined ? extra.event : raw && typeof raw === "object" ? (raw as Record<string, unknown>).event : undefined;
    // Only an event marked backfill may reach back past the live limit; parseEvent below still validates the event itself.
    const backfill = Boolean(rawEvent && typeof rawEvent === "object" && (rawEvent as Record<string, unknown>).provenance === "backfill");
    const input = parseActivity(raw, lane, now(), { backfill });
    const event = rawEvent === undefined || rawEvent === null ? null : parseEvent(rawEvent, now());
    const bound = boundWorkspaces(lane, deps.workspaces());
    // a lane that binds no switched-on workspace reports nothing, even with no workspace named.
    if (!bound.length) throw new HttpError(403, "This bot is not bound to any workspace that is switched on.");
    let caseId: string | null = null;
    if (extra.case_id) {
      // A case is the owner's, carries its own workspace, and must sit in a workspace this bot is bound to. A prep case with no workspace is outside every lane.
      const c = store.cases.forOwner(me.id, extra.case_id);
      if (!c.workspace || !bound.includes(c.workspace)) throw new HttpError(403, "That prep case is outside the workspaces this bot is bound to.");
      if (input.workspace && input.workspace !== c.workspace) throw new HttpError(400, "The case and the workspace named do not match.");
      input.workspace = c.workspace;
      caseId = c.id;
    }
    if (input.workspace && !bound.includes(input.workspace)) throw new HttpError(403, `This bot is not bound to the ${input.workspace} workspace.`);
    if (input.deal_id && input.workspace) {
      // The deal must be one in a workspace this bot works in; a made-up or foreign id is refused.
      const { client } = deps.deals.need(me.id, input.workspace);
      await deps.deals.twenty(() => client.getDeal(input.deal_id!));
    }
    if (event && !input.workspace) throw new HttpError(400, "An event needs a workspace: name one your lane binds, or send a deal_id or case_id.");
    if (event && !input.deal_id && !caseId) throw new HttpError(400, "An event needs a deal_id or a case_id.");
    let stored: { event: CaseEvent; created: boolean } | null = null;
    let saved: { id: string; verified: boolean } | null = null;
    if (event?.provenance === "backfill" || event?.kind === "retraction") {
      stored = store.caseEvents.add({ bot_id: bot.id, owner_id: me.id }, input.workspace!, { deal_id: input.deal_id, case_id: caseId }, event, input.at ?? new Date(now()).toISOString());
      if (!stored.created) return { id: null, counted_as: "duplicate", refs_accepted: 0, refs_ignored: 0, note: "This step is already in the case event log. Nothing was added.", event: { ...stored.event, duplicate: true } };
    } else if (event) {
      // The event's source is a reference, so it counts toward the activity's references too.
      if (!input.refs.includes(event.source)) input.refs.push(event.source);
      // One write: the key check, the event and the activity row run with no await between them, in one transaction.
      const out = store.caseEvents.transaction(() => {
        const s = store.caseEvents.add({ bot_id: bot.id, owner_id: me.id }, input.workspace!, { deal_id: input.deal_id, case_id: caseId }, event, input.at ?? new Date(now()).toISOString());
        return { s, saved: s.created ? store.activity.add(bot.id, me.id, input) : null };
      });
      stored = out.s;
      if (!out.saved) return { id: null, counted_as: "duplicate", refs_accepted: 0, refs_ignored: 0, note: "This step is already in the case event log. Nothing was added.", event: { ...stored.event, duplicate: true } };
      saved = out.saved;
    } else saved = store.activity.add(bot.id, me.id, input);
    const note = (extra.note || event?.summary || "").replace(/\s+/g, " ").trim().slice(0, 200);
    const after = { activity_id: saved?.id ?? null, kind: input.kind, count: input.count, refs: input.refs.length, verified: saved?.verified ?? input.refs.length > 0, ...(stored ? { event_id: stored.event.event_id, event_kind: stored.event.kind } : {}), ...(note ? { note } : {}) };
    if (deps.changes && input.workspace) {
      if (input.deal_id) deps.changes.log({ user_id: me.id, workspace: input.workspace, record_type: "deal", record_id: input.deal_id, op: "report_activity", before: null, after, source: "bot" });
      if (caseId) deps.changes.log({ user_id: me.id, workspace: input.workspace, record_type: "case", record_id: caseId, op: "report_activity", before: null, after, source: "bot" });
    }
    if (!saved) {
      const retraction = stored!.event.kind === "retraction";
      return { id: null, counted_as: retraction ? "retraction" : "backfill", refs_accepted: input.refs.length, refs_ignored: input.refs_ignored, note: retraction ? "The earlier event is withdrawn. The row stays in the log; readers leave it out. It does not count on the rota." : "Recorded in the case event log as history. It does not count on the rota.", event: { ...stored!.event, duplicate: false } };
    }
    return { id: saved.id, counted_as: saved.verified ? "reported" : "unverified", refs_accepted: input.refs.length, refs_ignored: input.refs_ignored, note: saved.verified ? "Counted as reported." : "No usable reference was sent, so this counts as unverified. A reference is a Gmail id, a URL or a file path.", ...(stored ? { event: { ...stored.event, duplicate: false } } : {}) };
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    requireSession: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, requireSession, readJson, send } = h;

    on("POST", "/api/activity", async (req, res, _url, _p, user) => {
      const me = requireUser(user) as Authed;
      if (!me.bot) throw new HttpError(400, "Activity is reported with a bot token: it is counted for that bot.");
      send(res, 201, await report(me, await readJson<unknown>(req)));
    });

    on("GET", "/api/rota", async (_req, res, url, _p, user) => {
      const me = requireUser(user) as Authed;
      const wsParam = url.searchParams.get("ws");
      if (wsParam && !isWorkspace(wsParam)) throw new HttpError(400, `ws must be ${workspaceList()}.`);
      const week = url.searchParams.get("week");
      const month = url.searchParams.get("month");
      if (!me.bot) {
        // A person signed in with the browser session sees every bot of theirs, and the proposals waiting for them.
        const owner = requireSession(user);
        // A partner (held to the wall, with a workspace seat) reads the owners' rota of their own workspace: the bots whose lane binds them
        // to it and to no other, no proposals, no other workspace. A named workspace outside their seat is refused like any platform route.
        if (store.spaces.scoped(owner.id)) {
          const mine = store.spaces.partnerWorkspaces(owner.id).filter((w) => deps.workspaces().includes(w));
          if (wsParam && !mine.includes(wsParam as never)) throw new HttpError(403, "This is for the owner. Your account works inside the spaces you belong to.");
          const target = wsParam ? [wsParam] : mine;
          if (!target.length) throw new HttpError(403, "This is for the owner. Your account works inside the spaces you belong to.");
          send(res, 200, { ...rotaFor(store.spaces.platformOwnerIds(), week, month, { workspaces: target, onlyBoundTo: target }), proposals: [], scope: { workspaces: target } });
          return;
        }
        const pending = store.laneProposals.listForOwner(owner.id, { status: "pending" }).map((p) => ({ id: p.id, kind: p.kind, workspace: p.workspace, bot: { id: p.bot_id, name: store.bots.get(p.bot_id)?.name ?? "" }, reason: p.reason, proposed_at: p.proposed_at, href: `/mandate${p.workspace ? `?ws=${p.workspace}` : ""}#proposal-${p.id}` }));
        const research_requests=wsParam&&!workspaceHas(wsParam,"research")?[]:store.research.waiting(owner.id,featureWorkspace("research"));
        send(res, 200, { ...rotaFor(owner.id, week, month, wsParam ? { workspaces: [wsParam] } : {}), proposals: pending,research_requests });
        return;
      }
      // A bot reads the rota of every bot its owner has in the workspaces it is itself bound to. Read-only, and never another person's bots.
      const enabled = deps.workspaces();
      // A bot with no locked lane is bound to nothing yet: it has no workspace to read the rota of.
      const own = store.mandate.lane(me.bot.id);
      const bound = own.version > 0 ? boundWorkspaces(own.value, enabled) : [];
      if (wsParam && !bound.includes(wsParam)) throw new HttpError(403, `This bot is not bound to the ${wsParam} workspace.`);
      const target = wsParam ? [wsParam] : bound;
      if (!target.length) throw new HttpError(403, "This bot is not bound to any workspace that is switched on.");
      const sibs = store.bots.list(me.id).filter((b) => {
        if (b.id === me.bot!.id) return true;
        const l = store.mandate.lane(b.id);
        return l.version > 0 && boundWorkspaces(l.value, enabled).some((w) => target.includes(w));
      });
      send(res, 200, { ...rotaFor(me.id, week, month, { botIds: sibs.map((b) => b.id), workspaces: target }), scope: { workspaces: target, you: me.bot.id } });
    });
  }

  return { mount, rotaFor, report };
}

function safe(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}
