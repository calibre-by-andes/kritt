// Spaces over HTTP. Managing spaces is for the platform owner's own browser session only: a token, a bot or an associate cannot create,
// rename, re-brand, archive, add or remove anyone, or move a deal. Reading is for everyone who belongs: a person sees the spaces they are in
// (the owner sees all of them); only the owner reads a member list and only the owner or that space's own owner role reads it for one space.
import type http from "node:http";
import { HttpError, type Store, type User } from "./store.ts";
import { normEmail } from "./ids.ts";
import { isSpaceWorkspace, type SpaceRow } from "./spaces-store.ts";
import { syncDealSpaceToTwenty, type SpaceSyncWriter } from "./space-twenty.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

export function createSpaceRoutes(deps: { store: Store; syncEnabled: boolean; syncWriter?: SpaceSyncWriter | null; workspaces: () => string[]; /** Is an upload, transcription or business-case build running for this deal? */ jobRunning: (ws: string, dealId: string) => boolean; /** Does this deal exist in this workspace's own CRM? Throws 404 when not. */ dealExists: (userId: string, ws: string, dealId: string) => Promise<void>; /** Is this address one of the platform owners' (KRITT_OWNER_EMAILS)? */ isOwnerEmail?: (email: string) => boolean; /** Close the live streams a person has open (a removed partner). */ dropStreams?: (userId: string) => void }) {
  const { store } = deps;
  const sp = store.spaces;
  const shape = (s: SpaceRow, extra: Record<string, unknown> = {}) => ({ id: s.id, workspace: s.workspace, name: s.name, brand: s.brand, is_default: s.is_default, archived: s.archived, archived_at: s.archived_at, created_at: s.created_at, ...extra });

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    requireOwnerSession: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, requireOwnerSession, readJson, send } = h;

    // The spaces I can see. The owner sees every space (archived ones on request); a member sees the ones they belong to, with their role.
    on("GET", "/api/spaces", async (_req, res, url, _p, user) => {
      const me = requireUser(user);
      const owner = sp.isPlatformOwner(me.id);
      if (owner) {
        const all = sp.list({ includeArchived: url.searchParams.get("archived") === "1" });
        send(res, 200, { owner: true, spaces: all.map((s) => shape(s, { role: "owner" })) });
        return;
      }
      // A partner holds every space of their workspace: those rows read role "partner" (a space role of owner they hold by membership stays owner).
      const partner = sp.partnerWorkspaces(me.id);
      send(res, 200, { owner: false, partner_of: partner, spaces: sp.scoped(me.id) ? sp.mine(me.id).map((s) => shape(s, { role: partner.includes(s.workspace) && s.role !== "owner" ? "partner" : s.role })) : [] });
    });

    on("POST", "/api/spaces", async (req, res, _url, _p, user) => {
      const me = requireOwnerSession(user);
      const b = await readJson<{ workspace?: unknown; name?: unknown; brand?: unknown }>(req);
      if (!isSpaceWorkspace(b.workspace) || !deps.workspaces().includes(b.workspace)) throw new HttpError(400, `Pick a workspace that is switched on: ${workspaceList()}.`);
      send(res, 201, shape(sp.create({ workspace: b.workspace, name: b.name, brand: b.brand, created_by: me.id })));
    });

    on("PATCH", "/api/spaces/:id", async (req, res, _url, p, user) => {
      requireOwnerSession(user);
      const b = await readJson<{ name?: unknown; brand?: unknown }>(req);
      if (b.name === undefined && b.brand === undefined) throw new HttpError(400, "Send a name or a brand.");
      if (b.name !== undefined) sp.rename(p.id, b.name);
      if (b.brand !== undefined) sp.setBrand(p.id, b.brand);
      send(res, 200, shape(sp.byId(p.id)!));
    });

    on("POST", "/api/spaces/:id/archive", async (_req, res, _url, p, user) => {
      requireOwnerSession(user);
      send(res, 200, shape(sp.archive(p.id)));
    });
    on("POST", "/api/spaces/:id/unarchive", async (_req, res, _url, p, user) => {
      requireOwnerSession(user);
      send(res, 200, shape(sp.unarchive(p.id)));
    });

    // Members. The owner reads and changes them; a space's own owner role may read its list.
    on("GET", "/api/spaces/:id/members", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      const s = sp.byId(p.id);
      if (!s) throw new HttpError(404, "Space not found");
      const allowed = sp.isPlatformOwner(me.id) || (sp.scoped(me.id) && sp.roleOf(me.id, s.id) === "owner" && !s.archived);
      if (!allowed) throw new HttpError(404, "Space not found");
      send(res, 200, { space: shape(s), members: sp.members(s.id).map((m) => ({ user_id: m.user_id, email: m.email, name: m.name, role: m.role })), invites: sp.invites(s.id).map((i) => {
          // An invite waiting because the person already owns rows outside this space: the owner sees what seating them would close.
          const u = store.userByEmail(i.email);
          return { ...i, ...(u ? { rows_outside: sp.rowsOutside(u.id, s.id) } : {}) };
        }) });
    });

    // Add by email. A person with an account becomes a member now. A person without one gets an invite: the first verified OIDC sign-in
    // with that email turns it into the membership and approves the account. No password is created, sent or shown.
    on("POST", "/api/spaces/:id/members", async (req, res, _url, p, user) => {
      const me = requireOwnerSession(user);
      const b = await readJson<{ email?: unknown; user_id?: unknown; role?: unknown; confirm?: unknown }>(req);
      const space = sp.byId(p.id);
      if (!space) throw new HttpError(404, "Space not found");
      const email = typeof b.email === "string" ? normEmail(b.email) : "";
      const target = typeof b.user_id === "string" ? store.userById(b.user_id) : email ? store.userByEmail(email) : null;
      // A membership goes only to an account whose email an OIDC sign-in has verified. An account that has none (a password registration)
      // gets an invite, which the first verified sign-in applies: nobody keeps a login they set up for an address they did not prove.
      const verified = target ? Boolean((store.prepare("SELECT oidc_sub FROM users WHERE id = ?").get(target.id) as { oidc_sub: string | null } | undefined)?.oidc_sub) : false;
      if (target && sp.isPlatformOwner(target.id)) throw new HttpError(409, "An owner already sees every space. Members are the people who work in one.");
      if (target && !verified) {
        send(res, 202, { invite: sp.invite(space.id, target.email, b.role, me.id), note: "That account has no OIDC sign-in yet. Invited: the invite applies on its first OIDC sign-in." });
        return;
      }
      if (target) {
        // Seating a person who already works elsewhere closes their other rows to them: say so and ask first.
        const outside = sp.roleOf(target.id, space.id) ? null : sp.rowsOutside(target.id, space.id);
        if (outside && outside.boards + outside.cases + outside.deal_cases > 0 && b.confirm !== true) {
          send(res, 409, { needs_confirm: true, rows_outside: outside, error: `${target.name} already owns ${outside.boards} meetings, ${outside.cases} prep cases and ${outside.deal_cases} deal cases outside this space. Once they are a member they reach only what sits in their spaces, and lose access to those. Confirm to go on.` });
          return;
        }
        const member = sp.addMember(space.id, target.id, b.role, me.id);
        // Anything they connected before they were held (assistant grants) is cut.
        store.purgeConnector(target.id);
        sp.revokeInvite(space.id, target.email);
        send(res, 200, { member: { user_id: member.user_id, email: member.email, name: member.name, role: member.role }, active: target.status === "active" });
        return;
      }
      if (!email) throw new HttpError(404, "Account not found");
      send(res, 202, { invite: sp.invite(space.id, email, b.role, me.id), note: "Invited. The invite applies on the first OIDC sign-in with this email." });
    });

    on("PATCH", "/api/spaces/:id/members/:uid", async (req, res, _url, p, user) => {
      const me = requireOwnerSession(user);
      const b = await readJson<{ role?: unknown }>(req);
      if (!sp.roleOf(p.uid, p.id)) throw new HttpError(404, "That person is not a member of this space.");
      const m = sp.addMember(p.id, p.uid, b.role, me.id);
      send(res, 200, { member: { user_id: m.user_id, email: m.email, name: m.name, role: m.role } });
    });

    on("DELETE", "/api/spaces/:id/members/:uid", async (_req, res, _url, p, user) => {
      requireOwnerSession(user);
      if (!sp.removeMember(p.id, p.uid)) throw new HttpError(404, "That person is not a member of this space.");
      deps.dropStreams?.(p.uid);
      send(res, 200, { removed: true });
    });

    on("DELETE", "/api/spaces/:id/invites/:email", async (_req, res, _url, p, user) => {
      requireOwnerSession(user);
      if (!sp.revokeInvite(p.id, p.email)) throw new HttpError(404, "No invite for that email.");
      send(res, 200, { revoked: true });
    });

    // Partners: a seat on a whole workspace. Owner browser session only; a partner, a member, a token or a bot can neither read nor change it.
    // The seat is checked on every request from workspace_partners, so removing it is felt by the next call, not at the next sign-in.
    const wsOf = (raw: string) => {
      if (!isSpaceWorkspace(raw)) throw new HttpError(404, "Workspace not found");
      return raw;
    };
    const partnerShape = (p: { user_id: string; email: string; name: string; created_at: string }) => ({ user_id: p.user_id, email: p.email, name: p.name, created_at: p.created_at });

    on("GET", "/api/workspaces/:ws/partners", async (_req, res, _url, p, user) => {
      requireOwnerSession(user);
      const ws = wsOf(p.ws);
      send(res, 200, {
        workspace: ws,
        partners: sp.partners(ws).map(partnerShape),
        invites: sp.partnerInvites(ws).map((i) => {
          const u = store.userByEmail(i.email);
          return { ...i, ...(u ? { rows_outside: sp.rowsOutsideWorkspace(u.id, ws) } : {}) };
        }),
      });
    });

    // Add by email, like a member: an account with an OIDC sign-in becomes a partner now; any other address gets an invite that the first
    // verified OIDC sign-in turns into the seat. An owner address is refused. A person who owns rows outside the workspace is asked about first.
    on("POST", "/api/workspaces/:ws/partners", async (req, res, _url, p, user) => {
      const me = requireOwnerSession(user);
      const ws = wsOf(p.ws);
      if (!deps.workspaces().includes(ws)) throw new HttpError(400, `Pick a workspace that is switched on: ${workspaceList()}.`);
      const b = await readJson<{ email?: unknown; user_id?: unknown; confirm?: unknown }>(req);
      const email = typeof b.email === "string" ? normEmail(b.email) : "";
      const target = typeof b.user_id === "string" ? store.userById(b.user_id) : email ? store.userByEmail(email) : null;
      if ((target && sp.isPlatformOwner(target.id)) || (email && deps.isOwnerEmail?.(email))) throw new HttpError(409, "An owner already sees every workspace. A partner is a person who works in one.");
      const verified = target ? Boolean((store.prepare("SELECT oidc_sub FROM users WHERE id = ?").get(target.id) as { oidc_sub: string | null } | undefined)?.oidc_sub) : false;
      if (target && !verified) {
        send(res, 202, { invite: sp.invitePartner(ws, target.email, me.id), note: "That account has no OIDC sign-in yet. Invited: the invite applies on its first OIDC sign-in." });
        return;
      }
      if (target) {
        const already = sp.isPartner(target.id, ws);
        const outside = already ? null : sp.rowsOutsideWorkspace(target.id, ws);
        if (outside && outside.boards + outside.cases + outside.deal_cases > 0 && b.confirm !== true) {
          send(res, 409, { needs_confirm: true, rows_outside: outside, error: `${target.name} already owns ${outside.boards} meetings, ${outside.cases} prep cases and ${outside.deal_cases} deal cases outside this workspace. As a partner they reach only what sits in ${ws}, and lose access to those. Confirm to go on.` });
          return;
        }
        const partner = sp.addPartner(ws, target.id, me.id);
        // Anything they connected before they were held (assistant grants) is cut.
        store.purgeConnector(target.id);
        sp.revokePartnerInvite(ws, target.email);
        send(res, 200, { partner: partnerShape(partner), active: target.status === "active" });
        return;
      }
      if (!email) throw new HttpError(404, "Account not found");
      send(res, 202, { invite: sp.invitePartner(ws, email, me.id), note: "Invited. The invite applies on the first OIDC sign-in with this email." });
    });

    on("DELETE", "/api/workspaces/:ws/partners/:uid", async (_req, res, _url, p, user) => {
      requireOwnerSession(user);
      const ws = wsOf(p.ws);
      if (!sp.removePartner(ws, p.uid)) throw new HttpError(404, "That person is not a partner of this workspace.");
      deps.dropStreams?.(p.uid);
      send(res, 200, { removed: true });
    });

    on("DELETE", "/api/workspaces/:ws/partner-invites/:email", async (_req, res, _url, p, user) => {
      requireOwnerSession(user);
      if (!sp.revokePartnerInvite(wsOf(p.ws), p.email)) throw new HttpError(404, "No invite for that email.");
      send(res, 200, { revoked: true });
    });

    // Move a deal, with its meetings and cases, to another space of the SAME workspace. Another workspace is refused.
    on("POST", "/api/crm/:ws/deals/:id/space", async (req, res, _url, p, user) => {
      const me = requireOwnerSession(user);
      const b = await readJson<{ space_id?: unknown }>(req);
      if (typeof b.space_id !== "string" || !b.space_id) throw new HttpError(400, "Send space_id.");
      if (!isSpaceWorkspace(p.ws)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
      // The deal must exist in this workspace's own CRM: a row is never written for an id that is not there.
      await deps.dealExists(me.id, p.ws, p.id);
      // A running upload or build on this deal would land half in the old space and half in the new one.
      if (deps.jobRunning(p.ws, p.id)) throw new HttpError(409, "A build or an upload is running for this deal. Move it when that has finished.");
      // The guard is taken in the same synchronous step that writes deal_spaces and held until the move is fully done: a job that starts
      // meanwhile gets the 409 instead, and a job already running makes this move get it.
      const release = sp.beginMove(p.ws, p.id);
      try {
        const moved = sp.moveDeal(p.ws, p.id, b.space_id as string, me.id);
        const to = sp.byId(moved.to)!;
        const sync = await syncDealSpaceToTwenty({ enabled: deps.syncEnabled, writer: deps.syncWriter }, { workspace: p.ws, opportunityId: p.id, spaceId: to.id, spaceName: to.name });
        send(res, 200, { moved: true, from: moved.from, to: moved.to, twenty: { wrote: sync.wrote, reason: sync.reason } });
      } finally {
        release();
      }
    });
  }

  return { mount };
}
