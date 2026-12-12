// Salesforce routes. They exist always and answer 404 while the connector is off (KRITT_SF_ENABLED unset or incomplete), so a probe learns nothing.
//   GET  /salesforce/connect     a signed-in Kritt web user, same origin: starts the link and redirects to Salesforce
//   GET  /salesforce/callback    Salesforce's return: checks state, cookie, PKCE and the org, then stores the sealed refresh token
//   GET  /api/salesforce/status  what the screens show (never a token)
//   POST /api/salesforce/disconnect  deletes the link and asks Salesforce to revoke it
import type http from "node:http";
import { Limiter } from "./oauth.ts";
import { SF_COOKIE, SF_RETURN, SF_RETURN_HASH, type Salesforce } from "./salesforce.ts";
import { Fault } from "./salesforce-net.ts";
import { SF_CALLBACK_PATH } from "./salesforce-config.ts";
import { HttpError, type User } from "./store.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

export const SF_MESSAGES: Record<string, string> = {
  record_not_found: "The record could not be read in Salesforce.",
  record_changed: "The record changed in Salesforce. Review it there before proposing a new change.",
  salesforce_denied: "Salesforce denied this action for your account.",
  salesforce_rejected: "Salesforce rejected the proposed fields. Check your organization's field values and rules.",
  proposal_not_found: "Proposal not found.",
  proposal_decided: "That decision is no longer available. Refresh the feed.",
  undo_expired: "The undo period has ended.",
  write_uncertain: "Salesforce did not confirm the outcome. Check the record there before making another proposal.",
  too_many_proposals: "Review your pending Salesforce proposals before adding more.",
  not_available: "Salesforce is not available for this seat.",
  not_linked: "Salesforce is not linked for this account.",
  disconnect_before_relink: "Salesforce is already linked. Disconnect it before linking again.",
  reconnect_required: "Salesforce needs a new sign-in. Disconnect the stale link and connect again.",
  salesforce_limit_low: "Less than 10% of the Salesforce API quota remains. Try again when it recovers.",
  account_not_found: "No readable Salesforce account matched that ID.",
  try_again: "A Salesforce operation is in progress. Try again shortly.",
  org_mismatch: "That Salesforce org or user is not the one this Kritt server allows.",
  scope_mismatch: "Salesforce granted different permissions than Kritt asks for.",
  invalid_oauth_state: "That Salesforce sign-in expired or does not belong to this browser. Start again.",
  invalid_input: "That input is not valid.",
};
export const sfMessage = (e: unknown): string => (e instanceof Fault && Object.hasOwn(SF_MESSAGES, e.code) ? SF_MESSAGES[e.code]! : "Kritt could not complete this Salesforce request.");

export function asSalesforceError(error: unknown) {
  return new HttpError(error instanceof Fault ? error.status : 502, sfMessage(error));
}

export type SalesforceRouteDeps = {
  /** Null while the feature is off. */
  salesforce: Salesforce | null;
  clientIp: (req: http.IncomingMessage) => string;
  log?: (line: string) => void;
};

function cookieValue(req: http.IncomingMessage): string | null {
  const found = String(req.headers.cookie || "").split(";").map((c) => c.trim()).filter((c) => c.startsWith(SF_COOKIE + "="));
  return found.length === 1 ? found[0]!.slice(SF_COOKIE.length + 1) : null;
}
const cookieAttrs = `; Path=${SF_CALLBACK_PATH}; Secure; HttpOnly; SameSite=Lax`;
const clearCookie = `${SF_COOKIE}=; Max-Age=0${cookieAttrs}`;

export function createSalesforceRoutes(deps: SalesforceRouteDeps) {
  const sf = deps.salesforce;
  const decisionLimit = new Limiter(20, 60_000);
  const connectLimit = new Limiter(10, 60_000);
  const callbackLimit = new Limiter(30, 60_000);
  const log = deps.log ?? ((line: string) => console.log(line));

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireSession: (user: User | null) => User;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
    redirect: (res: http.ServerResponse, location: string, cookies?: string[]) => void;
  }) {
    const { on, requireSession, send, redirect } = h;
    const off = (res: http.ServerResponse) => send(res, 404, { error: "Not found" });
    const back = (res: http.ServerResponse, outcome: string, cookies: string[] = []) => redirect(res, `${SF_RETURN}?salesforce=${encodeURIComponent(outcome)}${SF_RETURN_HASH}`, cookies);
    const wait = (res: http.ServerResponse, seconds: number) => {
      res.setHeader("retry-after", String(seconds));
      send(res, 429, { error: "Too many Salesforce requests. Try again in a minute." });
    };

    on("GET", "/salesforce/connect", async (req, res, _url, _p, user) => {
      if (!sf) return off(res);
      const me = requireSession(user);
      // A page of this site starts the link. Another site, or a request a script made across sites, does not.
      const site = String(req.headers["sec-fetch-site"] || "");
      if (site && site !== "same-origin" && site !== "none") throw new HttpError(403, "Start Salesforce from your Kritt account page.");
      const waitFor = connectLimit.take(me.id);
      if (waitFor) return wait(res, waitFor);
      try {
        const link = sf.begin(me.id);
        redirect(res, link.url, [`${SF_COOKIE}=${link.cookie}; Max-Age=300${cookieAttrs}`]);
      } catch (error) {
        if (!(error instanceof Fault)) throw error;
        back(res, error.code);
      }
    });

    on("GET", SF_CALLBACK_PATH, async (req, res, url, _p, user) => {
      if (!sf) return off(res);
      const me = requireSession(user);
      const waitFor = callbackLimit.take(deps.clientIp(req));
      if (waitFor) return wait(res, waitFor);
      const states = url.searchParams.getAll("state");
      const codes = url.searchParams.getAll("code");
      const cookie = cookieValue(req);
      if (url.searchParams.has("error") || states.length !== 1 || codes.length !== 1 || !cookie) {
        // Salesforce sent the person back without a code (they declined), or the request is not one of ours.
        return back(res, url.searchParams.has("error") ? "declined" : "invalid_oauth_state", [clearCookie]);
      }
      try {
        await sf.callback({ state: states[0]!, code: codes[0]!, cookie, userId: me.id });
        back(res, "linked", [clearCookie]);
      } catch (error) {
        const code = error instanceof Fault ? error.code : "oauth_unavailable";
        log(`salesforce link failed user=${me.id} reason=${code}`);
        back(res, code, [clearCookie]);
      }
    });

    on("GET", "/api/salesforce/status", async (_req, res, _url, _p, user) => {
      if (!sf) return off(res);
      const me = requireSession(user);
      send(res, 200, { ...sf.status(me.id), can_link: sf.canLink(me.id), callback_url: sf.callbackUrl });
    });

    // The MCP surface only proposes. The browser supplies an id and a decision,
    // never an identity, a token, a destination or a replacement patch.
    on("GET", "/api/salesforce/proposals", async (_req, res, _url, _p, user) => {
      if (!sf?.proposals) return off(res);
      const me = requireSession(user);
      try {
        send(res, 200, { proposals: sf.proposals.list(me.id) });
      } catch (error) {
        throw asSalesforceError(error);
      }
    });
    const decide = (action: "approve" | "reject" | "undo"): Fn => async (_req, res, _url, p, user) => {
      if (!sf?.proposals) return off(res);
      const me = requireSession(user);
      const delay = decisionLimit.take(me.id);
      if (delay) return wait(res, delay);
      try {
        await sf.proposals[action](me.id, p.id);
        send(res, 200, { ok: true });
      } catch (error) {
        throw asSalesforceError(error);
      }
    };
    on("POST", "/api/salesforce/proposals/:id/approve", decide("approve"));
    on("POST", "/api/salesforce/proposals/:id/reject", decide("reject"));
    on("POST", "/api/salesforce/proposals/:id/undo", decide("undo"));

    on("POST", "/api/salesforce/disconnect", async (_req, res, _url, _p, user) => {
      if (!sf) return off(res);
      const me = requireSession(user);
      try {
        send(res, 200, await sf.disconnect(me.id));
      } catch (error) {
        if (!(error instanceof Fault)) throw error;
        throw new HttpError(error.status === 409 ? 409 : 502, sfMessage(error));
      }
    });
  }

  return { mount };
}
