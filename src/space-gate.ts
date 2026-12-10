// The space gate: one check, run by the server on every request that has a signed-in caller, after the route is found and before its handler.
//
// It applies to a person held to the space wall (an associate) and to a bot whose lane binds it to one space. Everyone else passes through
// unchanged. What it does depends on the route's declared scope (src/space-policy.ts). A route with NO declared scope is refused for a held
// caller, so a route added without a decision is closed by default (and tests/space-wall.test.ts fails until it is classified).
import { HttpError, type Store } from "./store.ts";
import { dealReadOnlyIs403,scopeOf, type Scope } from "./space-policy.ts";
import { isSpaceWorkspace } from "./spaces-store.ts";

export type GateCaller = { id: string };

export function createSpaceGate(deps: { store: Store }) {
  const sp = deps.store.spaces;
  const notFound = (what: string) => new HttpError(404, `${what} not found`);
  const OWNER_ONLY = "This is for the owner. Your account works inside the spaces you belong to.";
  /** The workspace a prep case or a rehearsal sits in, read off the record. Null when there is no such record or it names no workspace. */
  const caseWorkspace = (id: string | undefined): string | null => (id ? ((deps.store.prepare("SELECT workspace FROM cases WHERE id = ?").get(id) as { workspace: string | null } | undefined)?.workspace ?? null) : null);
  const rehearsalWorkspace = (id: string | undefined): string | null => (id ? ((deps.store.prepare("SELECT c.workspace AS workspace FROM rehearsals r JOIN cases c ON c.id = r.case_id WHERE r.id = ?").get(id) as { workspace: string | null } | undefined)?.workspace ?? null) : null);

  /** Throws when a held caller may not make this request. Must run inside runAs, so the request's mode and bound space are known. */
  function check(user: GateCaller | null, method: string, pattern: string, params: Record<string, string>): void {
    if (!user) return; // the handler answers 401 itself
    const bound = sp.boundSpace();
    const held = sp.scoped(user.id) || Boolean(bound);
    if (!held) return;
    const scope: Scope | undefined = scopeOf(method, pattern);
    switch (scope) {
      case "open":
      case "self":
      case "own":
      case "list":
      case "board":
      case "session":
      case "case":
      case "live":
      case "space":
        // The accessors behind these routes apply the same rule to the row itself (Store.boardFor, CaseStore.forOwner, LiveStore.get ...).
        return;
      case "deal": {
        const ws = params.ws;
        if (!isSpaceWorkspace(ws) || !params.id || !sp.mayDeal(user.id, ws, params.id)) {
          // Show "read-only" for a known accessible signal, but never disclose a deal outside the wall.
          if(dealReadOnlyIs403(method,pattern)&&
             isSpaceWorkspace(ws)&&params.id&&sp.mayDeal(user.id,ws,params.id,"read"))throw new HttpError(403,"This deal is read-only.");
          throw notFound("Deal");
        }
        return;
      }
      case "workspace": {
        const ws = params.ws;
        // A route that takes its workspace in the body (the transcript intake) checks it in its handler, which needs a space of that workspace.
        if (ws === undefined) return;
        if (!isSpaceWorkspace(ws)) throw notFound("Workspace");
        const reach = bound ? sp.byId(bound)?.workspace === ws : sp.readableSpaces(user.id, ws).length > 0;
        if (!reach) throw notFound("Workspace");
        return;
      }
      case "mcp":
        // A bot bound to a space reaches the bot tools, which apply the space; a person held to the wall has no use for the connector.
        if (!bound) throw new HttpError(403, "The connector is for the owner. Your account works inside the spaces you belong to.");
        return;
      case "partner":
      case "partner-case":
      case "partner-rehearsal":
      case "partner-any": {
        // A partner is never a space-bound bot, and only the workspace of the request (or of the record it names) counts.
        if (bound) throw new HttpError(403, OWNER_ONLY);
        const ws = scope === "partner" ? params.ws : scope === "partner-case" ? caseWorkspace(params.id) : scope === "partner-rehearsal" ? rehearsalWorkspace(params.id) : undefined;
        const ok = scope === "partner-any" ? sp.partnerWorkspaces(user.id).length > 0 : isSpaceWorkspace(ws) && sp.isPartner(user.id, ws);
        // The same answer a person with no seat in that workspace gets on a platform route.
        if (!ok) throw new HttpError(403, OWNER_ONLY);
        return;
      }
      case "platform":
        throw new HttpError(403, OWNER_ONLY);
      default:
        throw new HttpError(403, "This is not open to space members.");
    }
  }

  return { check };
}
export type SpaceGate = ReturnType<typeof createSpaceGate>;
