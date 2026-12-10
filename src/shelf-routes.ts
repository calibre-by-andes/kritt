// The shelf over HTTP. A bot token (locked lane) adds and edits entries in the workspaces its lane is bound to and reads the shelf of those
// workspaces, including entries its sibling bots added. Another owner's bots never see them. Only a person signed in with the browser
// session marks an entry Standard, retires or restores it, and edits any entry of their own. Files are not stored on the shelf: an
// entry carries markdown text and an optional https link (for example a Drive file), because prep file storage belongs to one case.
import type http from "node:http";
import { isWorkspace } from "./crm-twenty.ts";
import type { Authed } from "./bot-store.ts";
import type { Changes } from "./changes.ts";
import { refuseUnlocked } from "./lane-guard.ts";
import { boundWorkspaces } from "./mandate.ts";
import { SHELF_KINDS, cleanShelfField, type ShelfEntry, type ShelfFields } from "./shelf-store.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

/** The routes a bot uses. docs/bot-skill.md must mention each one (tests/skill.test.ts). */
export const SHELF_BOT_ROUTES = ["/api/shelf", "/api/shelf/<id>"] as const;
const FIELDS: (keyof ShelfFields)[] = ["kind", "deliverable_type", "title", "when_to_use", "body", "link"];

export function createShelfRoutes(deps: { store: Store; workspaces: () => string[]; changes: Changes }) {
  const { store, changes } = deps;

  /** The workspaces a bot works in: those its locked lane names (every enabled one when it names none). No locked lane means none. */
  const boundOf = (bot: NonNullable<Authed["bot"]>): string[] => {
    const lane = store.mandate.lane(bot.id);
    return lane.version === 0 ? [] : boundWorkspaces(lane.value, deps.workspaces());
  };
  const wsName = (v: unknown): string => {
    if (typeof v !== "string" || !isWorkspace(v)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
    if (!deps.workspaces().includes(v)) throw new HttpError(404, "That CRM workspace is not switched on.");
    return v;
  };

  const view = (e: ShelfEntry, withBody: boolean) => {
    const bot = e.added_by_bot_id ? store.bots.get(e.added_by_bot_id) : null;
    return {
      id: e.id,
      workspace: e.workspace,
      kind: e.kind,
      deliverable_type: e.deliverable_type,
      title: e.title,
      when_to_use: e.when_to_use,
      link: e.link,
      status: e.status,
      standard: e.status === "standard",
      version: e.version,
      added_by: e.added_by_bot_id ? { bot_id: e.added_by_bot_id, name: bot?.name ?? "A retired bot" } : { bot_id: null, name: "You" },
      created_at: e.created_at,
      updated_at: e.updated_at,
      retired_at: e.retired_at,
      body_bytes: Buffer.byteLength(e.body, "utf8"),
      ...(withBody ? { body: e.body } : {}),
    };
  };

  /** Ids, versions and statuses only: never the title or the text. */
  const log = (me: User, e: ShelfEntry, op: string, before: Record<string, unknown> | null) =>
    changes.log({ user_id: me.id, workspace: e.workspace, record_type: "shelf", record_id: e.id, op, before, after: { version: e.version, status: e.status, kind: e.kind, deliverable_type: e.deliverable_type }, source: "ui" });

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    requireSession: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, requireSession, readJson, send } = h;
    const plain = (v: unknown): Record<string, unknown> => {
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, "Send a JSON object.");
      return v as Record<string, unknown>;
    };

    /** Which workspaces this request may read: a bot's bound ones, a person's switched-on ones. A named one outside that is refused. */
    /** A partner (a person held to the wall with a workspace seat) reads the owners' shelf of their own workspace only. */
    const partnerWs = (me: Authed): string[] | null => (!me.bot && store.spaces.scoped(me.id) ? store.spaces.partnerWorkspaces(me.id).filter((w) => deps.workspaces().includes(w)) : null);
    const readable = (me: Authed, named: string | null): string[] => {
      const partner = partnerWs(me);
      const allowed = me.bot ? boundOf(me.bot) : (partner ?? deps.workspaces());
      if (!named) return allowed;
      const ws = wsName(named);
      if (!allowed.includes(ws)) throw new HttpError(403, me.bot ? `This bot is not bound to the ${ws} workspace.` : "That CRM workspace is not switched on.");
      return [ws];
    };

    on("GET", "/api/shelf", async (_req, res, url, _p, user) => {
      const me = requireUser(user) as Authed;
      const q = url.searchParams;
      const kind = q.get("kind") || undefined;
      if (kind && !(SHELF_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, `kind must be one of: ${SHELF_KINDS.join(", ")}.`);
      const type = q.get("type")?.replace(/\s+/g, " ").trim().toLowerCase() || undefined;
      const partner = partnerWs(me);
      const entries = partner
        ? store.shelf.list(store.spaces.platformOwnerIds(), { workspaces: readable(me, q.get("ws") || null), type, kind })
        : store.shelf.list(me.id, { workspaces: readable(me, q.get("ws") || null), type, kind, all: q.get("all") === "1" });
      send(res, 200, { entries: entries.map((e) => view(e, false)) });
    });

    on("GET", "/api/shelf/:id", async (_req, res, _url, p, user) => {
      const me = requireUser(user) as Authed;
      const partner = partnerWs(me);
      const e = partner ? store.shelf.forPartner(store.spaces.platformOwnerIds(), partner, p.id) : store.shelf.forOwner(me.id, p.id);
      // A bot sees only its bound workspaces, and nothing retired. Anything else is the same 404 as a missing entry.
      if (me.bot && (!boundOf(me.bot).includes(e.workspace) || e.status === "retired")) throw new HttpError(404, "Shelf entry not found");
      send(res, 200, { ...view(e, true), versions: store.shelf.versions(e.id) });
    });

    on("POST", "/api/shelf", async (req, res, _url, _p, user) => {
      const me = requireUser(user) as Authed;
      if (!me.bot) throw new HttpError(400, "Entries are added with a bot token: the bots bring what they use. You curate them on the Shelf tab.");
      const bot = me.bot;
      const b = plain(await readJson<unknown>(req));
      const extra = Object.keys(b).filter((k) => k !== "workspace" && !(FIELDS as string[]).includes(k));
      if (extra.length) throw new HttpError(400, `A shelf entry has no field ${extra[0]}. Use: workspace, ${FIELDS.join(", ")}.`);
      if (store.mandate.lane(bot.id).version === 0) refuseUnlocked(store, bot, typeof b.workspace === "string" ? b.workspace : null, "shelf:add");
      const bound = boundOf(bot);
      if (!bound.length) throw new HttpError(403, "This bot is not bound to any workspace that is switched on.");
      const named = b.workspace === undefined || b.workspace === "" ? (bound.length === 1 ? bound[0] : null) : wsName(b.workspace);
      if (!named) throw new HttpError(400, `Name the workspace: one of ${bound.join(", ")}.`);
      if (!bound.includes(named)) throw new HttpError(403, `This bot is not bound to the ${named} workspace.`);
      const fields = { kind: cleanShelfField("kind", b.kind), deliverable_type: cleanShelfField("deliverable_type", b.deliverable_type), title: cleanShelfField("title", b.title), when_to_use: cleanShelfField("when_to_use", b.when_to_use), body: cleanShelfField("body", b.body ?? ""), link: cleanShelfField("link", b.link) };
      if (!fields.body.trim() && !fields.link) throw new HttpError(400, "Send the text (body) or a link: an entry with neither has nothing to reuse.");
      const e = store.shelf.create({ owner_id: me.id, workspace: named, fields, bot_id: bot.id, user_id: me.id });
      log(me, e, "shelf_add", null);
      send(res, 201, view(e, true));
    });

    on("PATCH", "/api/shelf/:id", async (req, res, _url, p, user) => {
      const me = requireUser(user) as Authed;
      const e = store.shelf.forOwner(me.id, p.id);
      if (me.bot) {
        if (store.mandate.lane(me.bot.id).version === 0) refuseUnlocked(store, me.bot, e.workspace, "shelf:edit");
        if (e.added_by_bot_id !== me.bot.id || !boundOf(me.bot).includes(e.workspace)) throw new HttpError(403, "A bot edits only the entries it added. Add your own version, or ask the owner.");
      } else requireSession(user);
      if (e.status === "retired") throw new HttpError(409, "That entry is retired. The owner can restore it.");
      const b = plain(await readJson<unknown>(req));
      const extra = Object.keys(b).filter((k) => !(FIELDS as string[]).includes(k));
      if (extra.length) throw new HttpError(400, `A shelf entry has no editable field ${extra[0]}. Use: ${FIELDS.join(", ")}.`);
      const change: Partial<ShelfFields> = {};
      for (const k of FIELDS) if (k in b) (change as Record<string, unknown>)[k] = cleanShelfField(k, b[k]);
      if (!Object.keys(change).length) throw new HttpError(400, `Send at least one field to change: ${FIELDS.join(", ")}.`);
      if (!FIELDS.some((k) => k in change && change[k] !== e[k])) throw new HttpError(400, "Nothing changed. Send only what you want to change.");
      const next = { ...e, ...change };
      if (!next.body.trim() && !next.link) throw new HttpError(400, "An entry needs text (body) or a link.");
      const out = store.shelf.edit(e, change, { bot_id: me.bot?.id ?? null, user_id: me.id });
      log(me, out, "shelf_edit", { version: e.version, status: e.status });
      send(res, 200, { ...view(out, true), ...(e.status === "standard" && out.status === "active" ? { message: "Edited. It is no longer Standard: The owner marks the new version again." } : {}) });
    });

    // ---- the owner curates (browser session only) ----
    const curate = (op: string, work: (e: ShelfEntry) => ShelfEntry) =>
      on("POST", `/api/shelf/:id/${op}`, async (_req, res, _url, p, user) => {
        const me = requireSession(user);
        const e = store.shelf.forOwner(me.id, p.id);
        const out = work(e);
        log(me, out, `shelf_${op}`, { version: e.version, status: e.status });
        send(res, 200, view(out, false));
      });
    curate("standard", (e) => store.shelf.markStandard(e).entry);
    curate("retire", (e) => {
      if (e.status === "retired") throw new HttpError(409, "That entry is already retired.");
      return store.shelf.retire(e);
    });
    curate("restore", (e) => store.shelf.restore(e));
  }

  return { mount, standardsOf: (me: Authed) => (me.bot ? store.shelf.standards(me.id, boundOf(me.bot)).map((e) => ({ workspace: e.workspace, deliverable_type: e.deliverable_type, kind: e.kind, title: e.title, id: e.id })) : []) };
}

