// "What we sell" routes. Any approved user reads a workspace that is switched on; saving and restoring are owner only.
// Every save is a new version. Nothing here reaches a client or share page.
import type http from "node:http";
import { isWorkspace } from "./crm-twenty.ts";
import { emptyProfile, validateProfile } from "./sell-profile.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

export function createSellProfileRoutes(deps: { store: Store; workspaces: () => string[] }) {
  const { store } = deps;

  /** The wall: only a workspace that is switched on, and only by its own name. */
  const wsOf = (v: string): string => {
    if (!isWorkspace(v)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
    if (!deps.workspaces().includes(v)) throw new HttpError(404, "That CRM workspace is not switched on.");
    return v;
  };
  const versionOf = (v: string): number => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new HttpError(400, "Version must be a whole number.");
    return n;
  };
  const shape = (ws: string, row: ReturnType<Store["sell"]["latest"]>, canEdit: boolean) => ({
    workspace: ws,
    version: row?.version ?? 0,
    profile: row?.profile ?? { ...emptyProfile(), hard_lines: store.sell.hardLines(ws) },
    note: row?.note ?? "",
    created_at: row?.created_at ?? null,
    created_by: row?.created_by ?? null,
    can_edit: canEdit,
    /** The version of the mandate whose walk-away lines these hard lines are. A save that changes them must send it back. */
    mandate_version: store.mandate.floor(ws).version,
  });

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    requireOwner: (user: User | null) => User;
    requireOwnerSession: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, requireOwner, requireOwnerSession, readJson, send } = h;
    const isOwnerUser = (u: User | null) => {
      try {
        requireOwner(u);
        return true;
      } catch {
        return false;
      }
    };
    on("GET", "/api/sell-profile/:ws", async (_req, res, _url, p, user) => {
      requireUser(user);
      const ws = wsOf(p.ws);
      send(res, 200, shape(ws, store.sell.latest(ws), isOwnerUser(user)));
    });
    on("PUT", "/api/sell-profile/:ws", async (req, res, _url, p, user) => {
      const me = requireOwner(user);
      const ws = wsOf(p.ws);
      const body = await readJson<Record<string, unknown>>(req);
      const sent = body && typeof body === "object" && "profile" in body ? body.profile : body;
      const profile = validateProfile(sent);
      // A caller that never mentions hard_lines keeps the walk-away list as it is; they are the mandate's now.
      const current = store.sell.hardLines(ws, []);
      if (!(sent && typeof sent === "object" && "hard_lines" in sent)) profile.hard_lines = current;
      else if (JSON.stringify(profile.hard_lines) !== JSON.stringify(current)) {
        // The hard lines are the mandate's walk-away list. Changing them here takes an owner signed in as a person, and the version they read.
        requireOwnerSession(user);
        if (body.mandate_version !== store.mandate.floor(ws).version) throw new HttpError(409, "The walk-away lines changed since you opened this page, or no mandate_version was sent. Reload and try again.");
      }
      const note = typeof body?.note === "string" ? body.note : "";
      send(res, 200, shape(ws, store.sell.save(ws, profile, me.id, note), true));
    });
    on("GET", "/api/sell-profile/:ws/versions", async (_req, res, _url, p, user) => {
      requireUser(user);
      const ws = wsOf(p.ws);
      send(res, 200, { workspace: ws, versions: store.sell.versions(ws) });
    });
    on("GET", "/api/sell-profile/:ws/versions/:version", async (_req, res, _url, p, user) => {
      requireUser(user);
      const ws = wsOf(p.ws);
      const row = store.sell.get(ws, versionOf(p.version));
      if (!row) throw new HttpError(404, "Version not found");
      send(res, 200, shape(ws, row, isOwnerUser(user)));
    });
    on("POST", "/api/sell-profile/:ws/restore/:version", async (_req, res, _url, p, user) => {
      const me = requireOwnerSession(user);
      const ws = wsOf(p.ws);
      send(res, 200, shape(ws, store.sell.restore(ws, versionOf(p.version), me.id), true));
    });
  }

  return { mount };
}
