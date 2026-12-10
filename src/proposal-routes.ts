// Lane and floor proposals over HTTP.
// A bot token may write a proposal for its own lane or a suggestion for a workspace floor, and read its own proposals with the owner's notes.
// A proposal never takes effect: only a person signed in with the browser session locks or rejects it, and only a locked version is used
// by GET /api/me, the check, server-side enforcement and the rota. Suggestions for the floor are accepted by the owner session only.
// Proposal bodies are not logged. A bot cannot decide, edit another bot's lane, mint tokens or lock anything.
import type http from "node:http";
import { isWorkspace, type Workspace } from "./crm-twenty.ts";
import type { Authed } from "./bot-store.ts";
import { boundWorkspaces, validateFloor, validateLane, type Floor, type Lane } from "./mandate.ts";
import { diffSections, floorSections, laneSections } from "./proposal-model.ts";
import { NOTE_MAX, cleanReason, type Proposal } from "./proposal-store.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

/** The floor sections a bot may suggest a change to. What needs the owner is not one of them: a suggestion cannot loosen it. */
export const SUGGEST_KEYS = ["intent", "no", "walk_away", "do_not_contact"] as const;

const plain = (v: unknown, what: string): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, `${what} must be an object.`);
  return v as Record<string, unknown>;
};

export function createProposalRoutes(deps: { store: Store; workspaces: () => string[]; isOwner: (userId: string) => boolean }) {
  const { store } = deps;

  const wsOf = (v: unknown): Workspace => {
    if (typeof v !== "string" || !isWorkspace(v)) throw new HttpError(400, `workspace must be ${workspaceList()}.`);
    if (!deps.workspaces().includes(v)) throw new HttpError(404, "That CRM workspace is not switched on.");
    return v;
  };
  const floors = () => deps.workspaces().map((w) => store.mandate.floor(w).value);

  /** What a bot reads about its own proposal: status, reason and the owner's note. The proposed text is not sent back. */
  const botView = (p: Proposal) => ({ id: p.id, kind: p.kind, workspace: p.workspace, status: p.status, reason: p.reason, proposed_at: p.proposed_at, decided_at: p.decided_at, note: p.note, result_version: p.result_version, edited: p.edited, base_version: p.base_version });

  const currentOf = (p: Proposal) => (p.kind === "lane" ? store.mandate.lane(p.bot_id) : store.mandate.floor(p.workspace ?? ""));

  /** The bot's patch laid on the version that is locked NOW, checked like any lane or floor. What a floor needs from the owner is always the current one. */
  function mergeNow(p: Proposal): { value: Lane | Floor; error: string | null } {
    const cur = currentOf(p).value;
    try {
      if (p.kind === "lane") return { value: validateLane({ ...(cur as Lane), ...p.patch }, floors()), error: null };
      return { value: validateFloor({ ...(cur as Floor), ...p.patch, needs_owner: (cur as Floor).needs_owner }), error: null };
    } catch (error) {
      return { value: cur as Lane | Floor, error: error instanceof Error ? error.message : "That no longer fits." };
    }
  }

  const spaceName = (id: string) => store.spaces.byId(id)?.name ?? null;

  /** What the owner reads: the proposal, who made it, and for a pending one the locked version beside it with the diff. */
  function ownerView(p: Proposal, me: User, detail: boolean) {
    const bot = store.bots.get(p.bot_id);
    const cur = currentOf(p);
    const base = {
      id: p.id,
      kind: p.kind,
      workspace: p.workspace,
      status: p.status,
      proposed_by: { bot_id: p.bot_id, bot_name: bot?.name ?? "A retired bot" },
      reason: p.reason,
      proposed_at: p.proposed_at,
      decided_at: p.decided_at,
      decided_by: p.decided_by === null ? null : p.decided_by === me.id ? "you" : p.decided_by === "system" ? "system" : "another person",
      note: p.note,
      result_version: p.result_version,
      edited: p.edited,
      base_version: p.base_version,
      current_version: cur.version,
      stale: p.status === "pending" && p.base_version !== cur.version,
    };
    if (!detail) return base;
    // A waiting proposal is shown merged onto the current version, so the diff and the editor never bring back what changed since.
    const merged = p.status === "pending" ? mergeNow(p) : { value: p.proposed as Lane | Floor, error: null };
    const diff = p.kind === "lane" ? diffSections(laneSections(cur.value as Lane, spaceName), laneSections(merged.value as Lane, spaceName)) : diffSections(floorSections(cur.value as Floor), floorSections(merged.value as Floor));
    return { ...base, current: cur.value, proposed: merged.value, diff, conflict: merged.error };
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
    const botOf = (user: User | null) => {
      const me = requireUser(user) as Authed;
      if (!me.bot) throw new HttpError(400, "A proposal is written with a bot token: it is for that bot's lane.");
      return { me, bot: me.bot };
    };

    // ---- a bot writes ----

    on("POST", "/api/lane/proposals", async (req, res, _url, _p, user) => {
      const { me, bot } = botOf(user);
      const { reason, ...rest } = plain(await readJson<unknown>(req), "The proposal");
      const current = store.mandate.lane(bot.id);
      const part = plain("lane" in rest ? rest.lane : rest, "lane");
      // Only the parts a bot sends change; every other part stays as locked. The result is checked like any lane, against today's floors.
      const lane = validateLane({ ...current.value, ...part }, floors());
      if (!lane.purpose) throw new HttpError(400, "Say what the lane is for: purpose is a line, for example \"Finds public tenders in AI governance and prepares go/no-go\".");
      if (current.version > 0 && JSON.stringify(lane) === JSON.stringify(current.value)) throw new HttpError(400, "That is already the locked lane. Send only what you want to change.");
      const saved = store.laneProposals.create({ kind: "lane", bot_id: bot.id, owner_id: me.id, workspace: null, proposed: lane, patch: part, base_version: current.version, reason: cleanReason(reason, current.version > 0) });
      send(res, 201, { ...botView(saved), message: "Pending. Nothing changes until the owner locks it. Read GET /api/lane/proposals for the decision." });
    });

    on("POST", "/api/floor/proposals", async (req, res, _url, _p, user) => {
      const { me, bot } = botOf(user);
      const { reason, workspace, ...rest } = plain(await readJson<unknown>(req), "The suggestion");
      if (!deps.isOwner(me.id)) throw new HttpError(403, "Only the workspace owner takes suggestions for the floor.");
      const ws = wsOf(workspace);
      const own = store.mandate.lane(bot.id);
      // With no locked lane a bot is bound to nothing, so it cannot suggest for a floor yet.
      if (own.version === 0) throw new HttpError(403, "Lane not locked yet: a bot is bound to a workspace only by its locked lane. Propose your lane first.");
      if (!boundWorkspaces(own.value, deps.workspaces()).includes(ws)) throw new HttpError(403, `This bot is not bound to the ${ws} workspace.`);
      const part = plain("floor" in rest ? rest.floor : rest, "floor");
      if ("needs_owner" in part) throw new HttpError(400, "A suggestion cannot change what needs the owner. Suggest intent, no rules, walk-away lines or do-not-contact stops.");
      const extra = Object.keys(part).filter((k) => !(SUGGEST_KEYS as readonly string[]).includes(k));
      if (extra.length) throw new HttpError(400, `A floor suggestion has no field ${extra[0]}. Use: ${SUGGEST_KEYS.join(", ")}.`);
      const current = store.mandate.floor(ws);
      const floor = validateFloor({ ...current.value, ...part });
      if (JSON.stringify(floor) === JSON.stringify(current.value)) throw new HttpError(400, "That is already the floor. Send only what you want to change.");
      const saved = store.laneProposals.create({ kind: "floor", bot_id: bot.id, owner_id: me.id, workspace: ws, proposed: floor, patch: part, base_version: current.version, reason: cleanReason(reason, true) });
      send(res, 201, { ...botView(saved), message: "Pending. Only the owner can accept a change to the floor." });
    });

    on("GET", "/api/lane/proposals", async (_req, res, _url, _p, user) => {
      const { bot } = botOf(user);
      send(res, 200, { proposals: store.laneProposals.listForBot(bot.id).map(botView) });
    });

    // ---- the owner decides ----

    on("GET", "/api/lane-proposals", async (_req, res, url, _p, user) => {
      const me = requireSession(user);
      const status = url.searchParams.get("status");
      if (status && !["pending", "locked", "rejected"].includes(status)) throw new HttpError(400, "status is pending, locked or rejected.");
      const botId = url.searchParams.get("bot") || undefined;
      if (botId) store.bots.forOwner(me.id, botId);
      const list = store.laneProposals.listForOwner(me.id, { status: (status as Proposal["status"]) || undefined, bot_id: botId });
      send(res, 200, { pending: store.laneProposals.pendingCount(me.id), proposals: list.map((p) => ownerView(p, me, p.status === "pending")) });
    });

    on("GET", "/api/lane-proposals/:id", async (_req, res, _url, p, user) => {
      const me = requireSession(user);
      send(res, 200, ownerView(store.laneProposals.forOwner(me.id, p.id), me, true));
    });

    /** The person who may decide: the bot's person for a lane, the owner session for the floor. Anyone else gets the same 404 as a missing proposal. A retired bot's proposal can be rejected, not locked. */
    const decider = (user: User | null, id: string, lock: boolean) => {
      const peek = requireSession(user);
      const p = store.laneProposals.forOwner(peek.id, id);
      const me = p.kind === "floor" ? requireOwnerSession(user) : peek;
      if (p.status !== "pending") throw new HttpError(409, "That proposal has already been decided.");
      if (lock && store.bots.get(p.bot_id)?.retired_at) throw new HttpError(409, "That bot is retired.");
      return { me, p };
    };

    // For both decisions the body is read first. Everything after that runs without an await and in one transaction: a double click,
    // a reject racing a lock, or a bot replacing the proposal cannot leave a saved lane beside a proposal that is not locked.
    on("POST", "/api/lane-proposals/:id/lock", async (req, res, _url, params, user) => {
      const body = plain(await readJson<unknown>(req), "The decision");
      const note = typeof body.note === "string" ? body.note.replace(/\s+/g, " ").trim().slice(0, NOTE_MAX) : "";
      const out = store.laneProposals.atomic(() => {
        const { me, p } = decider(user, params.id, true);
        const key = p.kind === "lane" ? "lane" : "floor";
        const edit = body[key];
        const cur = currentOf(p);
        const auto = mergeNow(p);
        let value: Lane | Floor;
        if (edit === undefined) {
          if (auto.error) throw new HttpError(400, `The proposal no longer fits the current ${key}: ${auto.error} Edit it, then lock, or reject it.`);
          value = auto.value;
        } else {
          // An edit was made on a version. If another version was locked since, it would bring back what changed, so it must be reopened.
          if (body.base_version !== cur.version) throw new HttpError(409, `The ${key} changed to version ${cur.version} while you were editing (you started from ${String(body.base_version ?? "none")}). Reopen the proposal and edit again.`);
          // Whatever is locked is checked again against today's floors, so a lane can never loosen a floor.
          value = p.kind === "lane" ? validateLane(edit, floors()) : validateFloor({ ...plain(edit, "floor"), needs_owner: (cur.value as Floor).needs_owner });
        }
        const edited = edit !== undefined && JSON.stringify(value) !== JSON.stringify(auto.value);
        if (p.kind === "lane") value = store.spaces.bindLane(value as Lane);
        if (p.kind === "lane" && !(value as Lane).purpose) throw new HttpError(400, "A locked lane needs a purpose.");
        const label = note || `Locked from proposal ${p.id}${edited ? " after an edit" : ""}`;
        const saved = p.kind === "lane" ? store.mandate.saveLane(p.bot_id, value as Lane, me.id, label) : store.mandate.saveFloor(p.workspace ?? "", value as Floor, me.id, label);
        const done = store.laneProposals.decide(p.id, { status: "locked", by: me.id, note, result_version: saved.version, edited });
        return { ...ownerView(done, me, false), locked_version: saved.version };
      });
      send(res, 200, out);
    });

    on("POST", "/api/lane-proposals/:id/reject", async (req, res, _url, params, user) => {
      const body = plain(await readJson<unknown>(req), "The decision");
      const note = typeof body.note === "string" ? body.note.replace(/\s+/g, " ").trim() : "";
      if (note.length < 3) throw new HttpError(400, "Say why in a note (note): the bot reads it and writes the next proposal from it.");
      if (note.length > NOTE_MAX) throw new HttpError(400, `The note is longer than ${NOTE_MAX} characters.`);
      send(res, 200, store.laneProposals.atomic(() => {
        const { me, p } = decider(user, params.id, false);
        return ownerView(store.laneProposals.decide(p.id, { status: "rejected", by: me.id, note }), me, false);
      }));
    });
  }

  return { mount };
}
