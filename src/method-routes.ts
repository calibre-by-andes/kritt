// Method packs over HTTP. Anyone signed in reads the list of packs. The pack of a workspace and of a deal is read by anyone who may see that
// workspace or deal, and set only by the owner signed in as a person (the bot lane never reaches these routes). Switching changes how the
// evidence is shown, nothing else, and every switch is logged.
import type http from "node:http";
import { isRecordId, isWorkspace } from "./crm-twenty.ts";
import { INTENTS, INTENTS_VERSION, INTENT_MEANING } from "./methodology/intents.ts";
import type { MethodPack } from "./methodology/types.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

const summary = (p: MethodPack) => ({ id: p.id, name: p.name, version: p.version, owner: p.owner, licence: p.licence, summary: p.summary, languages: ["en", ...p.languages], factors: p.factors.map((f) => ({ key: f.key, label: f.label.en, topic: f.topic })), checks: p.topics.reduce((n, t) => n + t.checks.length, 0) });

export function createMethodRoutes(deps: { store: Store; workspaces: () => string[] }) {
  const { store } = deps;
  const methods = () => store.methods;

  const wsOf = (v: string): string => {
    if (!isWorkspace(v)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
    if (!deps.workspaces().includes(v)) throw new HttpError(404, "That CRM workspace is not switched on.");
    return v;
  };
  const dealOf = (v: string): string => (isRecordId(v) ? v : (() => { throw new HttpError(400, "Deal id is not valid."); })());
  const packIdOf = (b: unknown, allowNull: boolean): string | null => {
    const v = b && typeof b === "object" ? (b as Record<string, unknown>).pack : undefined;
    if (v === null && allowNull) return null;
    if (typeof v !== "string" || !methods().registry.get(v)) throw new HttpError(400, `"pack" must be the id of a method pack: ${methods().registry.list().map((e) => e.pack.id).join(", ")}.`);
    return v;
  };

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    requireOwnerSession: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, requireOwnerSession, readJson, send } = h;

    on("GET", "/api/methodologies", async (_req, res, _url, _p, user) => {
      requireUser(user);
      const reg = methods().registry;
      send(res, 200, {
        intents_version: INTENTS_VERSION,
        intents: INTENTS.map((id) => ({ id, meaning: INTENT_MEANING[id] })),
        server_default: reg.serverDefault.id,
        packs: reg.list().map((e) => ({ ...summary(e.pack), source: e.source, warnings: e.warnings })),
      });
    });

    on("GET", "/api/crm/:ws/methodology", async (_req, res, _url, p, user) => {
      requireUser(user);
      const ws = wsOf(p.ws);
      const c = methods().forWorkspace(ws);
      send(res, 200, { workspace: ws, pack: summary(c.pack), source: c.source, history: methods().history(ws) });
    });
    on("PUT", "/api/crm/:ws/methodology", async (req, res, _url, p, user) => {
      const me = requireOwnerSession(user);
      const ws = wsOf(p.ws);
      const pack = packIdOf(await readJson<unknown>(req), false)!;
      const { pinned } = methods().setWorkspace(ws, pack, me.id);
      send(res, 200, { workspace: ws, pack: summary(methods().forWorkspace(ws).pack), source: methods().forWorkspace(ws).source, pinned_deals: pinned });
    });

    on("GET", "/api/crm/:ws/deals/:id/methodology", async (_req, res, _url, p, user) => {
      requireUser(user);
      const ws = wsOf(p.ws);
      const id = dealOf(p.id);
      const c = methods().forDeal(ws, id);
      send(res, 200, { workspace: ws, deal_id: id, pack: summary(c.pack), source: c.source, history: methods().history(ws, id) });
    });
    on("PUT", "/api/crm/:ws/deals/:id/methodology", async (req, res, _url, p, user) => {
      const me = requireOwnerSession(user);
      const ws = wsOf(p.ws);
      const id = dealOf(p.id);
      const pack = packIdOf(await readJson<unknown>(req), true);
      methods().setDeal(ws, id, pack, me.id);
      const c = methods().forDeal(ws, id);
      send(res, 200, { workspace: ws, deal_id: id, pack: summary(c.pack), source: c.source });
    });
  }

  return { mount };
}
