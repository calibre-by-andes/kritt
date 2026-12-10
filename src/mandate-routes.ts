// The seller mandate over HTTP: the floor per workspace (any approved user reads, only the owner signed in as a person edits), a lane
// per bot (only the bot's person edits), GET /api/me (what a bot reads at the start of a run) and POST /api/mandate/check.
// A bot token can read its own mandate and ask for a check. It can never edit a floor or a lane.
import type http from "node:http";
import { isRecordId, isWorkspace, type Workspace } from "./crm-twenty.ts";
import type { Authed, Bot } from "./bot-store.ts";
import type { Changes } from "./changes.ts";
import type { createDeals } from "./deals-routes.ts";
import { CHECK_ACTIONS, LIMITS, boundWorkspaces, type Decision, LANE_ACTIONS, LANE_STAGES, NEEDS_KINDS, NEEDS_LABEL, NO_KINDS, OBSERVED_ROUTINES, REPORTED_ROUTINES, addWorkingDays, cleanFacts, evaluate, mandateText, osloDay, validateFloor, validateLane, type CheckAction, type Floor, type Reason } from "./mandate.ts";
import { botBound, refuseUnlocked } from "./lane-guard.ts";
import { BOT_ENDPOINTS, proposalPromptLines, type LaneStatus } from "./proposal-model.ts";
import { skillPromptLine, type Skill } from "./skill.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;
type Deals = ReturnType<typeof createDeals>;

const VOCAB = { no_kinds: NO_KINDS, needs_kinds: NEEDS_KINDS.map((k) => ({ id: k, label: NEEDS_LABEL[k] })), lane_actions: LANE_ACTIONS, stages: LANE_STAGES, observed_routines: OBSERVED_ROUTINES, reported_routines: REPORTED_ROUTINES, limits: LIMITS };
/** How many post-it days the owner has to answer an escalation. */
export const ESCALATION_DAYS = 2;

export function createMandateRoutes(deps: { store: Store; workspaces: () => string[]; deals: Deals; changes: Changes; skill: Skill; standardsOf: (me: Authed) => { workspace: string; deliverable_type: string; kind: string; title: string; id: string }[]; now?: () => number }) {
  const { store, deals, changes } = deps;
  const now = deps.now ?? Date.now;

  const wsOf = (v: string): Workspace => {
    if (!isWorkspace(v)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
    if (!deps.workspaces().includes(v)) throw new HttpError(404, "That CRM workspace is not switched on.");
    return v;
  };
  const versionOf = (v: string): number => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new HttpError(400, "Version must be a whole number.");
    return n;
  };
  const floors = () => deps.workspaces().map((ws) => ({ workspace: ws, ...store.mandate.floor(ws) }));
  const floorShape = (ws: string, f: ReturnType<Store["mandate"]["floor"]>, canEdit: boolean) => ({ workspace: ws, version: f.version, floor: f.value, note: f.note, created_at: f.created_at, created_by: f.created_by, can_edit: canEdit, vocab: VOCAB });
  const laneShape = (bot: Bot, l: ReturnType<Store["mandate"]["lane"]>) => ({ bot: { id: bot.id, name: bot.name }, version: l.version, lane: l.value, note: l.note, created_at: l.created_at, created_by: l.created_by, can_edit: true, floors: floors().map((f) => ({ workspace: f.workspace, version: f.version })), vocab: VOCAB });

  /** The escalation post-it: one live [Owner] post-it per deal and reason, due in two Oslo working days. Returns its id. */
  function escalate(userId: string, ws: Workspace, dealId: string, bot: Bot, kinds: string[]): { id: string; due: string } {
    const due = addWorkingDays(osloDay(now()), ESCALATION_DAYS);
    const text = `[Owner] ${bot.name}: ${kinds.map((k) => NEEDS_LABEL[k as keyof typeof NEEDS_LABEL] ?? k).join(", ")}`.slice(0, 200);
    // One live escalation per deal, bot and set of reasons, found by a stored key and not by its words.
    const key = `${bot.id}:${[...kinds].sort().join("+")}`;
    const live = store.postits.liveByKey(ws, dealId, key);
    if (live) return { id: live.id, due: live.due ?? due };
    const p = store.postits.add(ws, dealId, userId, { text, due }, { escalation_key: key });
    // Logged as an escalation, not as the bot's own add_postit: it is the system speaking for the mandate, and the rota does not count it as work.
    changes.log({ user_id: userId, workspace: ws, record_type: "postit", record_id: p.id, op: "escalation_postit", before: null, after: { deal_id: dealId, due, kinds }, source: "bot" });
    return { id: p.id, due };
  }

  /**
   * The check, shared by POST /api/mandate/check and the MCP tool check_opportunity. `me` must carry a bot. Returns the answer and the
   * workspaces it was evaluated against, so a caller can look things up in those workspaces and no others.
   */
  async function check(me: Authed, b: Record<string, unknown>) {
    const bot = me.bot!;
    const lane = store.mandate.lane(bot.id);
    if (lane.version === 0) refuseUnlocked(store, bot, typeof b.workspace === "string" ? b.workspace : null, `check:${typeof b.action === "string" ? b.action.slice(0, 40) : "?"}`);
    // The bot works in the workspaces its lane names (every enabled one when it names none). It cannot pick a looser floor.
    const bound = boundWorkspaces(lane.value, deps.workspaces());
    if (!bound.length) throw new HttpError(403, "This bot is not bound to any workspace that is switched on.");
    const named = typeof b.workspace === "string" && b.workspace ? wsOf(b.workspace) : null;
    if (named && !bound.includes(named)) throw new HttpError(403, `This bot is not bound to the ${named} workspace.`);
    if (typeof b.action !== "string" || !CHECK_ACTIONS.includes(b.action)) throw new HttpError(400, `action must be one of: ${CHECK_ACTIONS.join(", ")}.`);
    const action = b.action as CheckAction;
    let dealId: string | null = null;
    let dealWs: Workspace | null = named ?? (bound.length === 1 ? (bound[0] as Workspace) : null);
    if (b.deal_id !== undefined && b.deal_id !== null && b.deal_id !== "") {
      if (typeof b.deal_id !== "string" || !isRecordId(b.deal_id)) throw new HttpError(400, "Not a deal id.");
      if (!dealWs) throw new HttpError(400, "Name the workspace of the deal.");
      const { client } = deals.need(me.id, dealWs);
      await deals.twenty(() => client.getDeal(b.deal_id as string));
      dealId = b.deal_id;
    }
    const facts = cleanFacts(b.facts);
    const today = osloDay(now());
    const dealsToday = action === "create_deal" ? store.mandate.countBotOps(bot.id, "create_deal", today, osloDay) + store.mandate.countBotOps(bot.id, "create_person", today, osloDay) : 0;
    // Without a named workspace the check runs against every workspace the bot is bound to and the strictest answer stands.
    const rank: Record<Decision, number> = { go: 0, prepare_only: 1, needs_owner: 2, no_go: 3, refused: 3 };
    let ws: Workspace = (named ?? bound[0]) as Workspace;
    let floor = store.mandate.floor(ws);
    let result = evaluate(floor.value, lane.value, { action, facts }, { today, dealsToday });
    if (!named) {
      for (const w of bound.slice(1)) {
        const f = store.mandate.floor(w);
        const r = evaluate(f.value, lane.value, { action, facts }, { today, dealsToday });
        if (rank[r.decision] > rank[result.decision]) [ws, floor, result] = [w as Workspace, f, r];
      }
    }
    let postit: { id: string; due: string } | null = null;
    const reasons: Reason[] = [...result.reasons];
    if (result.decision === "needs_owner") {
      if (dealId) postit = escalate(me.id, dealWs ?? ws, dealId, bot, result.needs);
      else reasons.push({ source: "lane", rule: "no_deal", text: "No deal_id was sent, so no [Owner] post-it was made. Create the deal first, or send its id." });
    }
    const id = store.mandate.logCheck({ bot_id: bot.id, owner_id: me.id, workspace: named ?? (bound.length === 1 ? ws : bound.join(",")), action, decision: result.decision, floor_version: floor.version, lane_version: lane.version, facts, reasons, deal_id: dealId, postit_id: postit?.id ?? null });
    const out = {
      check_id: id,
      decision: result.decision,
      reasons,
      questions: result.questions,
      needs_owner: result.decision === "needs_owner" ? { kinds: result.needs, postit_id: postit?.id ?? null, due: postit?.due ?? null } : null,
      may_prepare: result.may_prepare,
      floor_version: floor.version,
      lane_version: lane.version,
    };
    return { body: out, workspaces: named ? [named as string] : bound };
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    requireSession: (user: User | null) => User;
    requireOwnerSession: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, requireSession, requireOwnerSession, readJson, send } = h;
    const isOwnerUser = (u: User | null) => {
      try {
        requireOwnerSession(u);
        return true;
      } catch {
        return false;
      }
    };
    const body = async (req: http.IncomingMessage) => {
      const b = await readJson<Record<string, unknown>>(req);
      return { b, note: typeof b?.note === "string" ? b.note : "" };
    };

    const bindToSpace = (lane: ReturnType<typeof validateLane>) => store.spaces.bindLane(lane);

    // ---- the floor ----
    on("GET", "/api/mandate/:ws", async (_req, res, _url, p, user) => {
      requireUser(user);
      const ws = wsOf(p.ws);
      send(res, 200, floorShape(ws, store.mandate.floor(ws), isOwnerUser(user)));
    });
    on("PUT", "/api/mandate/:ws", async (req, res, _url, p, user) => {
      const me = requireOwnerSession(user);
      const ws = wsOf(p.ws);
      const { b, note } = await body(req);
      const floor = validateFloor("floor" in b ? b.floor : b);
      send(res, 200, floorShape(ws, store.mandate.saveFloor(ws, floor, me.id, note), true));
    });
    on("GET", "/api/mandate/:ws/versions", async (_req, res, _url, p, user) => {
      requireUser(user);
      const ws = wsOf(p.ws);
      send(res, 200, { workspace: ws, versions: store.mandate.floorVersions(ws) });
    });
    on("GET", "/api/mandate/:ws/versions/:version", async (_req, res, _url, p, user) => {
      requireUser(user);
      const ws = wsOf(p.ws);
      const row = store.mandate.floorAt(ws, versionOf(p.version));
      if (!row) throw new HttpError(404, "Version not found");
      send(res, 200, floorShape(ws, row, isOwnerUser(user)));
    });
    on("POST", "/api/mandate/:ws/restore/:version", async (_req, res, _url, p, user) => {
      const me = requireOwnerSession(user);
      const ws = wsOf(p.ws);
      send(res, 200, floorShape(ws, store.mandate.restoreFloor(ws, versionOf(p.version), me.id), true));
    });

    // ---- the lane of one bot ----
    on("GET", "/api/bots/:id/lane", async (_req, res, _url, p, user) => {
      const me = requireSession(user);
      const bot = store.bots.forOwner(me.id, p.id);
      send(res, 200, laneShape(bot, store.mandate.lane(bot.id)));
    });
    on("PUT", "/api/bots/:id/lane", async (req, res, _url, p, user) => {
      const me = requireSession(user);
      const bot = store.bots.forOwner(me.id, p.id);
      const { b, note } = await body(req);
      const lane = bindToSpace(validateLane("lane" in b ? b.lane : b, floors().map((f) => f.value)));
      send(res, 200, laneShape(bot, store.mandate.saveLane(bot.id, lane, me.id, note)));
    });
    on("GET", "/api/bots/:id/lane/versions", async (_req, res, _url, p, user) => {
      const me = requireSession(user);
      const bot = store.bots.forOwner(me.id, p.id);
      send(res, 200, { versions: store.mandate.laneVersions(bot.id) });
    });
    on("POST", "/api/bots/:id/lane/restore/:version", async (_req, res, _url, p, user) => {
      const me = requireSession(user);
      const bot = store.bots.forOwner(me.id, p.id);
      const old = store.mandate.laneAt(bot.id, versionOf(p.version));
      if (!old) throw new HttpError(404, "Version not found");
      // An old lane is checked against today's floor: a restore may not loosen it.
      const lane = validateLane(old.value, floors().map((f) => f.value));
      send(res, 200, laneShape(bot, store.mandate.saveLane(bot.id, lane, me.id, `Restored from version ${old.version}`)));
    });
    on("GET", "/api/bots/:id/checks", async (_req, res, _url, p, user) => {
      const me = requireSession(user);
      const bot = store.bots.forOwner(me.id, p.id);
      send(res, 200, { checks: store.mandate.checks(bot.id) });
    });

    // ---- who am I ----
    on("GET", "/api/me", async (_req, res, _url, _p, user) => {
      const me = requireUser(user) as Authed;
      if (!me.bot) {
        send(res, 200, { kind: "person", skill: { version: deps.skill.version, url: "/api/skill" }, user: { id: me.id, name: me.name, email: me.email }, bots: store.bots.list(me.id).map((b) => ({ id: b.id, name: b.name })) });
        return;
      }
      const lane = store.mandate.lane(me.bot.id);
      // A bot reads the floors of the workspaces its locked lane binds it to, never another workspace's.
      const boundNow = botBound(store, me.bot, deps.workspaces());
      const fs = floors().filter((f) => boundNow.includes(f.workspace));
      const mine = store.laneProposals.listForBot(me.bot.id);
      const rejected = mine.find((p) => p.status === "rejected" && p.decided_by !== "system");
      const pending = mine.find((p) => p.kind === "lane" && p.status === "pending");
      const status: LaneStatus = {
        locked: lane.version > 0,
        version: lane.version,
        pending: pending ? { id: pending.id, proposed_at: pending.proposed_at } : null,
        floor_suggestions_pending: mine.filter((p) => p.kind === "floor" && p.status === "pending").length,
        // Only the newest decision matters: once a later proposal is locked, an old rejection is history.
        last_rejected: rejected && !mine.some((p) => p.status === "locked" && p.proposed_at > rejected.proposed_at) ? { id: rejected.id, kind: rejected.kind, note: rejected.note, decided_at: rejected.decided_at ?? "" } : null,
      };
      send(res, 200, {
        kind: "bot",
        skill: { version: deps.skill.version, url: "/api/skill" },
        shelf: { url: "/api/shelf", standards: deps.standardsOf(me) },
        bot: { id: me.bot.id, name: me.bot.name },
        owner: { name: me.name },
        lane: { version: lane.version, ...lane.value },
        floors: Object.fromEntries(fs.map((f) => [f.workspace, { version: f.version, ...f.value }])),
        versions: { lane: lane.version, floors: Object.fromEntries(fs.map((f) => [f.workspace, f.version])) },
        lane_status: status,
        endpoints: BOT_ENDPOINTS,
        prompt: mandateText({ bot: me.bot.name, lane: lane.value, laneVersion: lane.version, floors: fs.map((f) => ({ workspace: f.workspace, version: f.version, floor: f.value as Floor })), extra: [...proposalPromptLines(status), skillPromptLine(deps.skill.version)] }),
      });
    });

    // ---- the check ----
    on("POST", "/api/mandate/check", async (req, res, _url, _p, user) => {
      const me = requireUser(user) as Authed;
      if (!me.bot) throw new HttpError(400, "A check is made with a bot token: it applies that bot's lane.");
      send(res, 200, (await check(me, await readJson<Record<string, unknown>>(req))).body);
    });
  }

  return { mount, check };
}
