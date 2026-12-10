// Bots: create, rename, retire, mint and revoke their tokens, and reassign who owns a deal or a prep case.
// Every route here is for a person signed in with the browser session. A bot token never reaches them, so a bot cannot
// create bots, mint tokens or move ownership. A bot and its tokens belong to one person; anyone else gets a 404.
import type http from "node:http";
import { isRecordId } from "./crm-twenty.ts";
import type { Authed, Bot } from "./bot-store.ts";
import type { Changes } from "./changes.ts";
import { laneSummary } from "./proposal-model.ts";
import { HttpError, type Store, type User } from "./store.ts";
import type { createDeals } from "./deals-routes.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;
type Deals = ReturnType<typeof createDeals>;

export const botView = (store: Store, b: Bot) => ({ id: b.id, name: b.name, external_id: b.external_id, created_at: b.created_at, tokens: store.bots.tokens(b.id) });

export function createBotRoutes(deps: { store: Store; deals: Deals; changes: Changes }) {
  const { store, deals, changes } = deps;

  /** A bot id in a request body: null (the person) or one of this person's own bots. Anyone else's is the same 404 as a missing one. */
  const ownerFrom = (me: User, body: Record<string, unknown>): string | null => {
    if (body.bot_id === null || body.bot_id === "" || body.bot_id === "me") return null;
    if (typeof body.bot_id !== "string") throw new HttpError(400, "Send bot_id: a bot id, or null for yourself.");
    return store.bots.forOwner(me.id, body.bot_id).id;
  };

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    requireSession: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, requireSession, readJson, send } = h;

    on("GET", "/api/bots", async (_req, res, _url, _p, user) => {
      const signed = requireUser(user) as Authed;
      if (signed.bot) {
        // A bot sees its siblings (the same owner's other bots): name, purpose and the locked lane summary. Never tokens, never another person's bots.
        const you = signed.bot;
        send(res, 200, { you: { id: you.id, name: you.name }, bots: store.bots.list(signed.id).filter((b) => b.id !== you.id).map((b) => { const l = store.mandate.lane(b.id); return { id: b.id, name: b.name, ...laneSummary(l.value, l.version) }; }) });
        return;
      }
      const me = requireSession(user);
      send(res, 200, { bots: store.bots.list(me.id).map((b) => botView(store, b)) });
    });
    on("POST", "/api/bots", async (req, res, _url, _p, user) => {
      const me = requireSession(user);
      const body = await readJson<{ name?: unknown }>(req);
      send(res, 201, botView(store, store.bots.create(me.id, body.name)));
    });
    on("PATCH", "/api/bots/:id", async (req, res, _url, p, user) => {
      const me = requireSession(user);
      const body = await readJson<{ name?: unknown }>(req);
      send(res, 200, botView(store, store.bots.rename(me.id, p.id, body.name)));
    });
    on("DELETE", "/api/bots/:id", async (_req, res, _url, p, user) => {
      const me = requireSession(user);
      store.bots.retire(me.id, p.id);
      store.laneProposals.closeForBot(p.id, "The bot was retired.");
      send(res, 200, { retired: true });
    });
    on("POST", "/api/bots/:id/tokens", async (req, res, _url, p, user) => {
      const me = requireSession(user);
      const bot = store.bots.forOwner(me.id, p.id);
      const body = await readJson<{ label?: unknown }>(req);
      const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 60) : bot.name;
      send(res, 201, store.createToken(me.id, label, bot.id));
    });
    on("DELETE", "/api/bots/:id/tokens/:tid", async (_req, res, _url, p, user) => {
      const me = requireSession(user);
      store.bots.deleteToken(store.bots.forOwner(me.id, p.id).id, p.tid);
      send(res, 200, { ok: true });
    });

    // Reassign an owner. A deal must exist in the workspace Twenty serves; a case must be the person's own.
    on("PUT", "/api/crm/:ws/deals/:id/owner", async (req, res, _url, p, user) => {
      const me = requireSession(user);
      const { client, ws } = deals.need(me.id, p.ws);
      if (!isRecordId(p.id)) throw new HttpError(400, "Not a deal id.");
      const botId = ownerFrom(me, await readJson<Record<string, unknown>>(req));
      await deals.twenty(() => client.getDeal(p.id));
      const ref = `${ws}:${p.id}`;
      const was = store.bots.ownerOf("deal", ref);
      // A deal that another person's bot owns is not this person's to hand over.
      if (was && store.bots.get(was)?.owner_id !== me.id) throw new HttpError(403, "That deal is owned by another person's bot. Only they can reassign it.");
      store.bots.setOwner("deal", ref, botId, me.id);
      changes.log({ user_id: me.id, workspace: ws, record_type: "deal", record_id: p.id, op: "set_owner", before: { bot_id: was }, after: { bot_id: botId }, source: "ui" });
      send(res, 200, { deal_id: p.id, owner_bot: store.bots.chip(me.id, botId) });
    });
    on("PUT", "/api/cases/:id/owner", async (req, res, _url, p, user) => {
      const me = requireSession(user);
      const c = store.cases.forOwner(me.id, p.id);
      const botId = ownerFrom(me, await readJson<Record<string, unknown>>(req));
      const was = store.bots.ownerOf("case", c.id);
      store.bots.setOwner("case", c.id, botId, me.id);
      changes.log({ user_id: me.id, workspace: c.workspace ?? "-", record_type: "case", record_id: c.id, op: "set_owner", before: { bot_id: was }, after: { bot_id: botId }, source: "ui" });
      send(res, 200, { case_id: c.id, owner_bot: store.bots.chip(me.id, botId) });
    });
  }

  return { mount };
}
