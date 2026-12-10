// Directory service routes (plus the stored-pages rebuild and status routes): the directory dash (directory.example.com) is the identity source for bots. It calls these server to server with one
// shared credential (KRITT_SERVICE_TOKEN) to make a Kritt bot for a directory seat, reissue its token, list bots and retire one.
// The credential is not a user, a session or a bot token: a request with anything else gets 401. The routes answer 404 until the
// credential is configured. Lanes, enforcement, proposals and the rota are untouched: a new bot has no locked lane (version 0).
// Nothing here logs or returns a token except the one create or reissue response.
// `authorize` is shared with the reconciliation routes (src/reconcile-routes.ts): one credential, one rate limit.
import { createHash, timingSafeEqual } from "node:crypto";
import type http from "node:http";
import type { AppConfig } from "./config.ts";
import type { Bot } from "./bot-store.ts";
import type { Changes } from "./changes.ts";
import type { Pages } from "./page-builder.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

export const EXTERNAL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const NAME_MAX = 80;
const PER_MINUTE = 60;

const digest = (v: string) => createHash("sha256").update(v).digest();

/** The current credential, or the previous one while a rotation is in its overlap window (KRITT_SERVICE_TOKEN_PREV).
 *  Both are compared in constant time on every call, so timing does not tell which one matched. */
export function serviceTokenMatches(given: string, current: string, previous = ""): boolean {
  if (!given || !current) return false;
  const g = digest(given);
  const cur = timingSafeEqual(g, digest(current));
  const prev = timingSafeEqual(g, digest(previous || current)) && Boolean(previous);
  return cur || prev;
}

export function createServiceRoutes(deps: { store: Store; changes: Changes; config: AppConfig; pages?: Pages; workspaces?: () => string[] }) {
  const { store, changes, config } = deps;
  let hits: number[] = [];

  /** The directory is one caller: a sliding minute, shared by the three routes. */
  const limit = () => {
    const t = Date.now();
    hits = hits.filter((h) => t - h < 60_000);
    if (hits.length >= PER_MINUTE) throw new HttpError(429, "Too many service requests. Try again in a minute.");
    hits.push(t);
  };

  /** The owner the bots belong to. Off (404) without a credential; 401 without the right one. */
  function authorize(req: http.IncomingMessage): User {
    if (!config.serviceToken) throw new HttpError(404, "Not found");
    const header = req.headers.authorization || "";
    const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!given || !serviceTokenMatches(given, config.serviceToken, config.serviceTokenPrev)) throw new HttpError(401, "Service token required");
    limit();
    const owner = config.serviceOwner ? store.userByEmail(config.serviceOwner) : null;
    if (!owner || owner.status !== "active") throw new HttpError(503, "The service owner account is not available.");
    return owner;
  }

  /** A workspace that is switched on, from the body or the query. Anything else is a 400. */
  function workspaceOf(v: unknown): string {
    if (typeof v !== "string" || !(deps.workspaces?.() ?? []).includes(v)) throw new HttpError(400, `workspace is one that is switched on: ${workspaceList()}.`);
    return v;
  }

  const laneVersion = (b: Bot) => store.mandate.lane(b.id).version;
  const cleanName = (v: unknown): string => {
    const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
    if (t.length < 2 || t.length > NAME_MAX) throw new HttpError(400, `Give the bot a name of 2 to ${NAME_MAX} characters.`);
    return t;
  };
  const audit = (owner: User, bot: Bot, op: string, after: Record<string, unknown>) =>
    changes.log({ user_id: owner.id, workspace: "-", record_type: "bot", record_id: bot.id, op, before: null, after: { external_id: bot.external_id, name: bot.name, ...after }, source: "service" });

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, readJson, send } = h;

    on("POST", "/api/service/bots", async (req, res) => {
      const owner = authorize(req);
      const body = await readJson<{ external_id?: unknown; name?: unknown }>(req);
      const ext = typeof body.external_id === "string" ? body.external_id : "";
      if (!EXTERNAL_ID.test(ext)) throw new HttpError(400, "external_id must be lowercase letters, digits and hyphens, 1 to 64 characters, starting with a letter or digit.");
      const name = cleanName(body.name);
      const existing = store.bots.byExternal(owner.id, ext);
      const bot = existing ?? store.bots.createExternal(owner.id, ext, name);
      // A reissue revokes the earlier service-minted tokens, so a lost token is replaced and the old one stops working.
      const minted = store.createToken(owner.id, `directory:${ext}`, bot.id);
      store.bots.adoptServiceToken(bot.id, minted.id);
      const version = laneVersion(bot);
      audit(owner, bot, existing ? "service_reissue_token" : "service_create_bot", { lane_version: version });
      send(res, existing ? 200 : 201, { bot_id: bot.id, external_id: ext, name: bot.name, token: minted.token, lane_locked: version > 0, created: !existing });
    });

    on("GET", "/api/service/bots", async (req, res) => {
      const owner = authorize(req);
      send(res, 200, {
        bots: store.bots.listForService(owner.id).map((b) => {
          const version = laneVersion(b);
          return { bot_id: b.id, external_id: b.external_id, name: b.name, lane_locked: version > 0, lane_version: version, retired: Boolean(b.retired_at) };
        }),
      });
    });

    // Stored pages. Counts, times and the log mark only: no page text and no names ever leave through these routes.
    on("POST", "/api/service/pages/rebuild", async (req, res) => {
      const owner = authorize(req);
      const ws = workspaceOf((await readJson<{ workspace?: unknown }>(req)).workspace);
      send(res, 200, await deps.pages!.rebuild(owner.id, ws));
    });

    on("GET", "/api/service/pages/status", async (req, res, url) => {
      const owner = authorize(req);
      const ws = workspaceOf(url.searchParams.get("ws"));
      send(res, 200, { workspace: ws, ...store.pages.stats(owner.id, ws), log_mark: store.caseEvents.mark(owner.id, ws), last_run: store.pages.lastRun() });
    });

    on("POST", "/api/service/bots/:external_id/retire", async (req, res, _url, p) => {
      const owner = authorize(req);
      const bot = EXTERNAL_ID.test(p.external_id) ? store.bots.byExternal(owner.id, p.external_id) : null;
      if (!bot) throw new HttpError(404, "Bot not found");
      store.bots.retire(owner.id, bot.id);
      store.laneProposals.closeForBot(bot.id, "The bot was retired.");
      audit(owner, bot, "service_retire_bot", {});
      send(res, 200, { bot_id: bot.id, external_id: bot.external_id, retired: true });
    });
  }

  return { mount, authorize };
}
