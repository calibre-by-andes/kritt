// The server-side lane. A request made with a bot token may write only through the routes listed here, and each of those routes
// asks enforceLane (src/actor.ts) before it writes. Everything else a bot token tries to write is refused, so the mandate is not
// only advice: a bot cannot do what its lane does not allow. Reads stay open inside the owner's data. Every refusal is logged
// in the check log with its reason. A token without a bot is untouched.
import type { Bot } from "./bot-store.ts";
import { laneRefusal, boundWorkspaces, osloDay } from "./mandate.ts";
import { LANE_NOT_LOCKED } from "./proposal-model.ts";
import { HttpError, type Store } from "./store.ts";

const WS = "[^/]+";
/** The write routes a bot may reach. The handler of each enforces the lane for the action it performs. */
export const BOT_WRITE_ROUTES: { method: string; re: RegExp }[] = [
  ["POST", "/api/mandate/check"],
  ["POST", "/api/activity"],
  // The MCP endpoint: the three bot tools apply the lane themselves, and a bot is offered no other tool there.
  ["POST", "/mcp"],
  ["POST", "/api/shelf"],
  ["PATCH", `/api/shelf/${WS}`],
  ["POST", "/api/lane/proposals"],
  ["POST", "/api/floor/proposals"],
  ["POST", `/api/changes/${WS}/undo`],
  ["POST", `/api/crm/${WS}/deals`],
  ["PATCH", `/api/crm/${WS}/deals/${WS}`],
  ["PATCH", `/api/crm/${WS}/deals/${WS}/name`],
  ["DELETE", `/api/crm/${WS}/deals/${WS}`],
  ["POST", `/api/crm/${WS}/deals/triage/apply`],
  ["POST", `/api/crm/${WS}/deals/${WS}/postits`],
  ["PUT", `/api/crm/${WS}/deals/${WS}/postits/${WS}`],
  ["DELETE", `/api/crm/${WS}/deals/${WS}/postits/${WS}`],
  ["POST", `/api/crm/${WS}/companies`],
  ["POST", `/api/crm/${WS}/companies/${WS}/opportunities`],
  ["POST", `/api/crm/${WS}/companies/${WS}/people`],
  ["POST", "/api/cases"],
  ["PATCH", `/api/cases/${WS}`],
  ["DELETE", `/api/cases/${WS}`],
  ["POST", `/api/cases/${WS}/deal`],
  ["POST", `/api/cases/${WS}/files`],
  ["POST", `/api/cases/${WS}/notes`],
  ["DELETE", `/api/cases/${WS}/files/${WS}`],
].map(([method, p]) => ({ method, re: new RegExp(`^${p}/?$`) }));

export const isBotWriteRoute = (method: string, pathname: string) => BOT_WRITE_ROUTES.some((r) => r.method === method && r.re.test(pathname));

/** The check-log row for a refusal, so the owner sees what the bot tried. */
function logRefusal(store: Store, bot: Bot, ws: string | null, action: string, rule: string, text: string) {
  const lane = store.mandate.lane(bot.id);
  store.mandate.logCheck({ bot_id: bot.id, owner_id: bot.owner_id, workspace: ws ?? "-", action, decision: "refused", floor_version: ws && ws !== "-" ? store.mandate.floor(ws).version : 0, lane_version: lane.version, facts: {}, reasons: [{ source: "lane", rule, text }], deal_id: null, postit_id: null });
}

/** A bot whose lane the owner has not locked yet: reading and proposing work, every enforced write is refused and the refusal is logged. */
export function refuseUnlocked(store: Store, bot: Bot, ws: string | null, action: string): never {
  logRefusal(store, bot, ws, action, "lane_not_locked", LANE_NOT_LOCKED);
  throw new HttpError(403, LANE_NOT_LOCKED);
}

/**
 * the workspaces one bot may touch with ANY request, read or write. Only a LOCKED lane binds a bot, and only to the workspaces
 * it names that are switched on. An unlocked lane (version 0) or a lane that names none is bound to nothing.
 */
export const botBound = (store: Store, bot: Bot, enabled: string[]): string[] => {
  const locked = store.mandate.lane(bot.id);
  return locked.version === 0 ? [] : boundWorkspaces(locked.value, enabled);
};

/** Routes that carry the workspace in the path: /api/crm/:ws/..., /api/deal-cases/:ws/..., /api/sell-profile/:ws... */
const WS_ROUTE = /^\/api\/(?:crm|deal-cases|sell-profile)\/([^/]+)(?:\/|$)/;
/** Reads that hold records of every workspace the owner has and are not filtered by workspace yet (boards, cases, changes, ask, intake, live, MCP). */
const MIXED_READ = /^\/api\/(?:boards|sessions|items|proposals|suggestions|shares|live|cases|deal-cases|changes|ask|rehearsals|intake|case-jobs)(?:\/|$)/;
const MCP = /^\/mcp(?:\/|$)/;

/**
 * A request a bot token may not make because of the workspaces its lane binds it to, or null. A path with a workspace must name a bound one.
 * A read (or a non-POST /mcp call) on routes that mix workspaces is allowed only for a bot bound to every switched-on workspace, until those
 * routes are filtered per workspace. Writes on mixed routes stay with enforceLane in each handler.
 */
export function botScopeRefusal(method: string, pathname: string, bound: string[], enabled: string[], extra: { query?: URLSearchParams; caseWorkspace?: (id: string) => string | null } = {}): string | null {
  const read = method === "GET" || method === "HEAD" || method === "OPTIONS";
  // Prep cases carry their workspace: the list filtered by ?ws= and one case (or its files) read by id are fine inside the lane.
  if (read && pathname === "/api/cases") {
    const q = extra.query?.get("ws") ?? "";
    const all = enabled.length > 0 && enabled.every((w) => bound.includes(w));
    return (q ? bound.includes(q) : all) ? null : "List prep cases with ?ws= set to a workspace your locked lane names.";
  }
  const one = read ? /^\/api\/cases\/([^/]+)(?:\/|$)/.exec(pathname) : null;
  if (one && extra.caseWorkspace) {
    const cw = extra.caseWorkspace(one[1]);
    return cw && bound.includes(cw) ? null : "This prep case is outside the workspaces your locked lane names.";
  }
  const ws = WS_ROUTE.exec(pathname)?.[1];
  if (ws !== undefined) return bound.includes(ws) ? null : `This bot is not bound to the ${ws} workspace. A bot reaches only the workspaces its locked lane names; propose the workspaces in your lane and ask the owner to lock it.`;
  // POST /mcp is the exception: a bot is offered only the bot tools there (whoami, check_opportunity, report_activity), and each binds
  // itself to the lane's workspaces. Where those tools do not exist yet, POST /mcp is not a bot write route and is refused before this.
  if ((MCP.test(pathname) && method !== "POST") || (read && MIXED_READ.test(pathname))) {
    const all = enabled.length > 0 && enabled.every((w) => bound.includes(w));
    if (!all) return "This route holds records of every workspace, and this bot's locked lane does not bind it to all of them. Use the /api/crm/:ws routes of the workspaces in your lane.";
  }
  return null;
}

/** A route outside the list is refused and logged. */
export function refuseUnlisted(store: Store, bot: Bot, method: string, pathname: string): never {
  const text = `${method} ${pathname.replace(/\/[0-9a-f-]{20,}/gi, "/:id")} is not something a bot may do.`;
  logRefusal(store, bot, null, `${method} ${pathname}`.slice(0, 80), "route", text);
  throw new HttpError(403, text);
}

/** A request outside the workspaces the bot is bound to is refused and logged. */
export function refuseScope(store: Store, bot: Bot, method: string, pathname: string, text: string): never {
  logRefusal(store, bot, null, `${method} ${pathname.replace(/\/[0-9a-f-]{20,}/gi, "/:id")}`.slice(0, 80), "workspace", text);
  throw new HttpError(403, text);
}

/** The enforcer one bot request carries. `enabled` lists the workspaces that are switched on. */
export function makeEnforce(store: Store, bot: Bot, enabled: () => string[], now: () => number) {
  return (ws: string | null, action: string, facts: { stage_to?: string } = {}): void => {
    const locked = store.mandate.lane(bot.id);
    if (locked.version === 0) refuseUnlocked(store, bot, ws, action);
    const lane = locked.value;
    const today = osloDay(now());
    // A new person is held to the lane's create_deal action and counts toward the same daily cap as a new deal.
    const person = action === "create_person";
    const as = person ? "create_deal" : action;
    const dealsToday = as === "create_deal" && lane.caps.deals_per_day !== null ? store.mandate.countBotOps(bot.id, "create_deal", today, osloDay) + store.mandate.countBotOps(bot.id, "create_person", today, osloDay) : 0;
    const refusal = laneRefusal(lane, boundWorkspaces(lane, enabled()), ws, as, facts.stage_to, dealsToday);
    if (!refusal) return;
    logRefusal(store, bot, ws, action, refusal.rule, refusal.text);
    throw new HttpError(person && refusal.rule === "cap" ? 429 : 403, refusal.text);
  };
}
