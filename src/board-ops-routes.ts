// Board operations: new deal, rename, delete (Twenty's trash) and the post-its on a deal. Twenty stays the record for the deal;
// the post-it lives in Kritt. Every route goes through deals.need(), so one workspace's key is used and a deal id from the other
// workspace is a 404. Stage moves use the existing PATCH /api/crm/:ws/deals/:id in deals-routes.ts.
import type http from "node:http";
import { enforceLane } from "./actor.ts";
import { isRecordId, type Workspace } from "./crm-twenty.ts";
import { createdAfter, makeDeal, parseCompany, parseNewDeal, resolveCompany } from "./deal-create.ts";
import { dealFields, type Changes } from "./changes.ts";
import { parsePostit, type Postit } from "./postit-store.ts";
import { HttpError, type Store, type User } from "./store.ts";
import type { createDeals } from "./deals-routes.ts";
import type { Crm } from "./crm-routes.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;
type Deals = ReturnType<typeof createDeals>;

const postitView = (p: Postit) => ({ bot_id: p.created_bot_id ?? null, id: p.id, position: p.position, deal_id: p.opportunity_id, text: p.text, due: p.due, created_by: p.created_by, created_at: p.created_at, updated_at: p.updated_at, done_at: p.done_at });
const dealId = (id: string) => {
  if (!isRecordId(id)) throw new HttpError(400, "Not a deal id.");
  return id;
};

export function createBoardOps(deps: { store: Store; deals: Deals; crm: Crm; changes?: Changes }) {
  const { store, deals } = deps;
  /** The space a new deal goes in. A person not held to the wall, with no space named, leaves it in the default space (no row). */
  const chooseSpace = (userId: string, ws: string, named: unknown): string | null => {
    const sp = store.spaces;
    if (named === undefined && !sp.boundSpace() && (sp.isPlatformOwner(userId) || !sp.scoped(userId))) return null;
    return sp.chooseSpace(userId, ws, named);
  };

  async function create(userId: string, wsParam: unknown, body: Record<string, unknown>) {
    const { client, ws } = deals.need(userId, wsParam);
    enforceLane(ws, "create_deal");
    // Choose the space first: a person with no space to work in, or a viewer, is refused before anything is made in Twenty.
    const space = chooseSpace(userId, ws, body.space_id);
    const spec = parseNewDeal(body);
    const companySpec = parseCompany({ company_id: body.company_id, company_name: body.company_name, domain: body.domain });
    const { company, created } = await deals.twenty(() => resolveCompany(client, companySpec, true, deps.crm.companyGuard(userId, ws)));
    if (!company) throw new HttpError(404, "That company was not found in Twenty.");
    const deal = await deals.twenty(() => makeDeal(client, company.id, spec));
    // The new deal sits in the space the caller chose (or their only one); outside spaces it stays in the workspace's default space.
    if (space) store.spaces.placeDeal(ws, deal.id, space, userId);
    deps.changes?.log({ user_id: userId, workspace: ws, record_type: "deal", record_id: deal.id, op: "create_deal", before: null, after: createdAfter(spec, deal.id, company, created), source: "ui" });
    deals.forget(ws);
    return { id: deal.id, name: spec.name, stage: spec.stage, company: { id: company.id, name: company.name }, company_created: created };
  }

  async function rename(userId: string, wsParam: unknown, id: string, body: Record<string, unknown>) {
    const { client, ws } = deals.need(userId, wsParam);
    enforceLane(ws, "create_deal");
    dealId(id);
    const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
    if (name.length < 2) throw new HttpError(400, "Give the deal a name.");
    if (name.length > 200) throw new HttpError(400, "Keep the deal name under 200 characters.");
    const deal = await deals.twenty(() => client.getDeal(id));
    if (deal.name === name) return { id, name };
    await deals.twenty(() => client.updateOpportunity(id, { name }));
    deps.changes?.log({ user_id: userId, workspace: ws, record_type: "deal", record_id: id, op: "set_name", before: dealFields(deal, ["name"]), after: { name }, source: "ui" });
    deals.forget(ws);
    return { id, name, was: deal.name };
  }

  /** Twenty soft-deletes: the deal goes to Twenty's trash. Kritt meetings on it are kept and become unlinked from the deal. */
  async function remove(userId: string, wsParam: unknown, id: string) {
    const { client, ws } = deals.need(userId, wsParam);
    enforceLane(ws, "delete_deal");
    dealId(id);
    const deal = await deals.twenty(() => client.getDeal(id));
    await deals.twenty(() => client.deleteOpportunity(id));
    store.signals.forgetRegisterBaseline(ws,id);
    const unlinked = unlinkBoards(ws, id);
    deps.changes?.log({ user_id: userId, workspace: ws, record_type: "deal", record_id: id, op: "delete_deal", before: { name: deal.name, stage: deal.stage, company_id: deal.companyId, unlinked_boards: unlinked }, after: null, source: "ui" });
    deals.forget(ws);
    return { id, name: deal.name, trashed: true, unlinked_meetings: unlinked.length };
  }

  /** Keeps the workspace and company on each meeting, drops only the deal. Other sellers' meetings on the deal are unlinked too. */
  function unlinkBoards(ws: Workspace, id: string): string[] {
    const rows = store.prepare("SELECT id, crm_company_id FROM boards WHERE crm_workspace = ? AND crm_opportunity_id = ?").all(ws, id) as { id: string; crm_company_id: string | null }[];
    const done: string[] = [];
    for (const r of rows) {
      try {
        store.setCrmLink(r.id, { workspace: ws, company_id: r.crm_company_id, opportunity_id: null });
        done.push(r.id);
      } catch {
        /* a practice board is never linked */
      }
    }
    return done;
  }

  /** 404 for a deal that is not in this workspace, so a post-it is never written for another workspace's deal. */
  async function dealOf(userId: string, wsParam: unknown, id: string) {
    const { client, ws } = deals.need(userId, wsParam);
    enforceLane(ws, "add_postit");
    dealId(id);
    await deals.twenty(() => client.getDeal(id));
    return ws;
  }

  /** Post-it writes are logged like deal writes, so a bot's work shows in the change log and the rota. */
  const logPostit = (userId: string, ws: Workspace, id: string, op: string, before: unknown, after: unknown): void => {
    deps.changes?.log({ user_id: userId, workspace: ws, record_type: "postit", record_id: id, op, before, after, source: "ui" });
  };
  const shape = (p: Postit) => ({ deal_id: p.opportunity_id, text: p.text, due: p.due });

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, readJson, send } = h;
    const guard = (user: User | null, ws: unknown) => {
      const me = requireUser(user);
      return { me, ws: deals.need(me.id, ws).ws };
    };
    on("POST", "/api/crm/:ws/deals", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      send(res, 201, await create(me.id, p.ws, await readJson<Record<string, unknown>>(req)));
    });
    on("PATCH", "/api/crm/:ws/deals/:id/name", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      send(res, 200, await rename(me.id, p.ws, p.id, await readJson<Record<string, unknown>>(req)));
    });
    on("DELETE", "/api/crm/:ws/deals/:id", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      send(res, 200, await remove(me.id, p.ws, p.id));
    });
    on("GET", "/api/crm/:ws/postits", async (_req, res, _url, p, user) => {
      const { me, ws } = guard(user, p.ws);
      const visible = store.spaces.dealFilter(me.id, ws);
      send(res, 200, { workspace: ws, postits: store.postits.liveIn(ws).filter((x) => visible(x.opportunity_id)).map(postitView) });
    });
    on("GET", "/api/crm/:ws/deals/:id/postits", async (_req, res, _url, p, user) => {
      const { ws } = guard(user, p.ws);
      dealId(p.id);
      send(res, 200, { workspace: ws, live: store.postits.live(ws, p.id).map(postitView), history: store.postits.history(ws, p.id).map(postitView) });
    });
    on("POST", "/api/crm/:ws/deals/:id/postits", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      const input = parsePostit(await readJson<unknown>(req));
      const ws = await dealOf(me.id, p.ws, p.id);
      const added = store.postits.add(ws, p.id, me.id, input);
      logPostit(me.id, ws, added.id, "add_postit", null, shape(added));
      send(res, 201, { postit: postitView(added) });
    });
    on("PUT", "/api/crm/:ws/deals/:id/postits/order", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      const body = await readJson<{ ids?: unknown }>(req);
      if (!Array.isArray(body?.ids) || body.ids.some((i) => typeof i !== "string")) throw new HttpError(400, "Send the next step ids in the new order.");
      const ws = await dealOf(me.id, p.ws, p.id);
      const live = store.postits.reorder(ws, p.id, body.ids as string[]);
      logPostit(me.id, ws, p.id, "reorder_postits", null, { deal_id: p.id, ids: body.ids });
      send(res, 200, { live: live.map(postitView) });
    });
    on("PUT", "/api/crm/:ws/deals/:id/postits/:pid", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      const input = parsePostit(await readJson<unknown>(req));
      const ws = await dealOf(me.id, p.ws, p.id);
      const was = store.postits.live(ws, p.id).find((x) => x.id === p.pid);
      const edited = store.postits.edit(ws, p.id, p.pid, input);
      if (!edited) throw new HttpError(404, "That next step is gone.");
      logPostit(me.id, ws, edited.id, "edit_postit", was ? shape(was) : null, shape(edited));
      send(res, 200, { postit: postitView(edited) });
    });
    on("DELETE", "/api/crm/:ws/deals/:id/postits/:pid", async (_req, res, _url, p, user) => {
      const { me, ws } = guard(user, p.ws);
      enforceLane(ws, "add_postit");
      dealId(p.id);
      const done = store.postits.discard(ws, p.id, p.pid, me.id);
      if (done) logPostit(me.id, ws, done.id, "discard_postit", shape(done), null);
      send(res, 200, { discarded: done ? postitView(done) : null });
    });
  }

  return { mount };
}
