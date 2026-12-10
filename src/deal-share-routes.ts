// The deal share routes, under the deal-case path: who originated a deal, and the lines that say how its sale is shared (rules: src/deal-share-rules.ts).
//   GET  /api/deal-cases/:ws/:id/share                       The originator and the lines. Anyone who may read the deal: the owner, a partner, a member of its space.
//   POST /api/deal-cases/:ws/:id/share/lines                 Add a line.        Owner or a partner of the workspace, signed in with the browser session.
//                                                            When the deal has no originator the body may carry `originator` ({ originator_email | originator_user_id, recorded_at }); it is never defaulted.
//   POST /api/deal-cases/:ws/:id/share/origin/record         Record the originator: a person who works in the workspace and a date (not before the case, not in the future, Oslo days).
//                                                            The owner's record is confirmed at once; a partner's is a CLAIM the owner confirms or rejects. 409 while one is open.
//   POST /api/deal-cases/:ws/:id/share/origin/confirm        Confirm an open claim.            Owner, browser session only.
//   POST /api/deal-cases/:ws/:id/share/origin/reject         Reject an open claim, with a reason. Owner, browser session only. A new claim can then be made.
//   PATCH /api/deal-cases/:ws/:id/share/lines/:lid           Change a line.     Same.
//   POST /api/deal-cases/:ws/:id/share/lines/:lid/void       Void a line, with a reason. Same.
//   POST /api/deal-cases/:ws/:id/share/origin                Change the originator, with a reason. The owner of the platform only.
// A bot token never writes here (these routes are not in BOT_WRITE_ROUTES) and a personal token is read only. The workspace is the one in the path, and
// every record is keyed by it: a person of another workspace gets a 404 from the space gate, and an id of another workspace finds nothing.
import type http from "node:http";
import { isRecordId, isWorkspace, type Workspace } from "./crm-twenty.ts";
import { DEFAULTS, normalizeNew, normalizePatch, reasonText, recordedDate, SHARE_KINDS, splitOf, unitsOf, type LineView } from "./deal-share-rules.ts";
import type { ShareActor } from "./deal-share-store.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;
type Authed = User & { via?: string; bot?: unknown };

const NEED_WRITER = "Only the owner or a partner of the workspace can change the deal share.";

export function createDealShareRoutes(deps: {
  store: Store;
  /** Finds or creates the deal's case. Its creation date is the earliest date an originator can be recorded for. */
  ensureCase: (userId: string, ws: Workspace, dealId: string) => Promise<{ created_at: string }>;
  /** The owner of the platform, or a partner of the workspace, and active. */
  mayWrite: (userId: string, ws: string) => boolean;
  /** An active person who can work in the workspace: the owner, a partner, or a member of one of its spaces with a role that writes. Never a held account with no space there. */
  canOriginate: (userId: string, ws: string) => boolean;
  isOwner: (user: User | null) => boolean;
  now?: () => Date;
}) {
  const { store } = deps;
  const clock = () => deps.now?.() ?? new Date();

  const lineView = (l: LineView) => {
    const s = splitOf(l);
    return {
      id: l.id, kind: l.kind, label: l.label,
      amount: l.amount_minor === null || l.currency === null ? null : unitsOf(l.amount_minor, l.currency), currency: l.currency,
      originator_pct: l.originator_pct, fee_pct: l.fee_pct, other_pct: l.other_pct, tail_months: l.tail_months, note: l.note,
      split: s ? { originator: unitsOf(s.originator, s.currency), other: unitsOf(s.other, s.currency), currency: s.currency } : null,
      created_at: l.created_at, updated_at: l.updated_at, voided_at: l.voided_at, void_reason: l.void_reason,
    };
  };

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    requireSession: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, requireSession, readJson, send } = h;

    const target = (p: Record<string, string>): { ws: Workspace; id: string } => {
      if (!isWorkspace(p.ws)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
      if (!isRecordId(p.id)) throw new HttpError(400, "Not a deal id.");
      return { ws: p.ws, id: p.id };
    };
    /** Who may read: the deal case's own rule when it exists, else the deal's space rule. Anything else is a 404. */
    const readable = (me: User, user: User | null, ws: string, id: string) => {
      const dc = store.dealCases.byDeal(ws, id);
      if (dc) {
        if (!store.dealCases.may(me.id, dc, "read")) throw new HttpError(404, "Deal not found");
        return;
      }
      if (!(deps.isOwner(user) || (store.spaces.scoped(me.id) && store.spaces.mayDeal(me.id, ws, id, "read")))) throw new HttpError(404, "Deal not found");
    };
    /** Who may write: signed in as themselves (a token cannot), and the owner or a partner of this workspace. */
    const writer = (user: User | null, ws: string): User => {
      const me = requireSession(user);
      if (me.status !== "active" || !deps.mayWrite(me.id, ws)) throw new HttpError(403, NEED_WRITER);
      return me;
    };
    /** The person named as originator, by user id or email, who must work in this workspace. The caller is never the default. */
    const originatorOf = (b: Record<string, unknown>, ws: string): string => {
      const named = typeof b.originator_user_id === "string" && b.originator_user_id ? store.userById(b.originator_user_id)?.id : typeof b.originator_email === "string" && b.originator_email ? store.userByEmail(b.originator_email.trim().toLowerCase())?.id : undefined;
      if (!named || !deps.canOriginate(named, ws)) throw new HttpError(400, "Name the person who originated the deal: originator_email or originator_user_id of someone who works in this workspace.");
      return named;
    };
    /** The explicit originator of a request: a person and a real date, both required. The date is checked again against the case once it exists (see floor). */
    const explicitOrigin = (b: unknown, ws: string): { user_id: string; recorded_at: string; raw: string } => {
      if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "originator is the person and the date the deal was first logged.");
      const o = b as Record<string, unknown>;
      const at = recordedDate(o.recorded_at, clock());
      if (!at) throw new HttpError(400, "recorded_at is required: the date the deal was first logged, for example 2026-11-26.");
      return { user_id: originatorOf(o, ws), recorded_at: at, raw: o.recorded_at as string };
    };
    /** The date may not be before the day the case was made, in Oslo days. */
    const floor = (o: { raw: string }, caseCreatedAt: string) => recordedDate(o.raw, clock(), caseCreatedAt)!;
    /** The owner of the platform settles at once; anyone else's record is a claim. */
    const settles = (user: User | null) => deps.isOwner(user);
    const taken = (ws: string, id: string) => {
      const o = store.dealShare.origin(ws, id);
      return Boolean(o && o.status !== "rejected");
    };
    const actorOf = (me: User): ShareActor => ({ user_id: me.id, via: "session", now: clock() });

    const page = (me: User, user: User | null, ws: string, id: string) => {
      const o = store.dealShare.origin(ws, id);
      const live = o && o.status !== "rejected" ? o : null;
      const canWrite = Boolean((me as Authed).via === "session" && !(me as Authed).bot && me.status === "active" && deps.mayWrite(me.id, ws));
      const canChangeOrigin = Boolean(canWrite && deps.isOwner(user));
      const lines = store.dealShare.lines(ws, id).map(lineView);
      return {
        workspace: ws,
        deal_id: id,
        origin: live ? { label: live.originator_label, recorded_at: live.recorded_at, status: live.status, claimed_by: live.claimed_by_label, claimed_at: live.claimed_at, confirmed_at: live.confirmed_at, changed_at: live.changed_at, change_reason: live.change_reason } : null,
        /** The last claim the owner rejected, so the page can say so. */
        rejected_claim: o && o.status === "rejected" ? { label: o.originator_label, claimed_by: o.claimed_by_label, reason: o.reject_reason } : null,
        /** The split is settled only when the owner has confirmed the originator. */
        settled: Boolean(live && live.status === "confirmed"),
        can_record_origin: canWrite && !live,
        can_confirm_origin: canChangeOrigin && Boolean(live && live.status === "claimed"),
        lines: [...lines.filter((l) => !l.voided_at), ...lines.filter((l) => l.voided_at)],
        can_write: canWrite,
        can_change_origin: canChangeOrigin,
        kinds: SHARE_KINDS,
        defaults: DEFAULTS,
        // The log, with who did each thing, is for the people who may change the share.
        history: canWrite ? store.dealShare.events(ws, id, 30).map((e) => ({ id: e.id, event: e.event, line_id: e.line_id, actor: e.actor_label, at: e.at, reason: e.reason })) : [],
      };
    };

    on("GET", "/api/deal-cases/:ws/:id/share", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      const { ws, id } = target(p);
      readable(me, user, ws, id);
      send(res, 200, page(me, user, ws, id));
    });

    on("POST", "/api/deal-cases/:ws/:id/share/lines", async (req, res, _url, p, user) => {
      const { ws, id } = target(p);
      const me = writer(user, ws);
      store.spaces.assertDeal(me.id, ws, id, "write");
      const raw = await readJson<unknown>(req).catch(() => null);
      const fields = normalizeNew(raw);
      const carried = (raw as Record<string, unknown>).originator;
      if (carried !== undefined && taken(ws, id)) throw new HttpError(409, "An originator is already recorded or claimed for this deal.");
      const named = carried === undefined ? undefined : explicitOrigin(carried, ws);
      const dc = await deps.ensureCase(me.id, ws, id);
      const origin = named ? { user_id: named.user_id, recorded_at: floor(named, dc.created_at), confirmed: settles(user) } : undefined;
      const line = store.dealShare.addLine(ws, id, fields, actorOf(me), origin);
      send(res, 201, { line: lineView(line), origin: page(me, user, ws, id).origin });
    });

    on("PATCH", "/api/deal-cases/:ws/:id/share/lines/:lid", async (req, res, _url, p, user) => {
      const { ws, id } = target(p);
      const me = writer(user, ws);
      store.spaces.assertDeal(me.id, ws, id, "write");
      store.dealShare.line(ws, id, p.lid);
      const body = await readJson<unknown>(req).catch(() => null);
      const line = store.dealShare.editLine(ws, id, p.lid, (cur) => normalizePatch(cur, body), actorOf(me));
      send(res, 200, { line: lineView(line) });
    });

    on("POST", "/api/deal-cases/:ws/:id/share/lines/:lid/void", async (req, res, _url, p, user) => {
      const { ws, id } = target(p);
      const me = writer(user, ws);
      store.spaces.assertDeal(me.id, ws, id, "write");
      store.dealShare.line(ws, id, p.lid);
      const body = await readJson<Record<string, unknown>>(req).catch(() => ({}) as Record<string, unknown>);
      const line = store.dealShare.voidLine(ws, id, p.lid, reasonText(body.reason), actorOf(me));
      send(res, 200, { line: lineView(line) });
    });

    on("POST", "/api/deal-cases/:ws/:id/share/origin/record", async (req, res, _url, p, user) => {
      const { ws, id } = target(p);
      const me = writer(user, ws);
      store.spaces.assertDeal(me.id, ws, id, "write");
      const b = await readJson<Record<string, unknown>>(req).catch(() => ({}) as Record<string, unknown>);
      const named = explicitOrigin(b, ws);
      if (taken(ws, id)) throw new HttpError(409, "An originator is already recorded or claimed for this deal. The owner confirms or rejects a claim, and changes a confirmed one with a reason.");
      const dc = await deps.ensureCase(me.id, ws, id);
      const at = floor(named, dc.created_at);
      const confirmed = settles(user);
      if (!store.dealShare.recordOrigin(ws, id, named.user_id, at, actorOf(me), confirmed)) throw new HttpError(409, "An originator is already recorded or claimed for this deal.");
      send(res, 201, { workspace: ws, deal_id: id, claim: !confirmed, origin: page(me, user, ws, id).origin });
    });

    on("POST", "/api/deal-cases/:ws/:id/share/origin/confirm", async (_req, res, _url, p, user) => {
      const me = requireSession(user);
      if (me.status !== "active" || !deps.isOwner(user)) throw new HttpError(403, "Only the owner of the platform can confirm who originated a deal.");
      const { ws, id } = target(p);
      store.dealShare.confirmOrigin(ws, id, actorOf(me));
      send(res, 200, { workspace: ws, deal_id: id, origin: page(me, user, ws, id).origin });
    });

    on("POST", "/api/deal-cases/:ws/:id/share/origin/reject", async (req, res, _url, p, user) => {
      const me = requireSession(user);
      if (me.status !== "active" || !deps.isOwner(user)) throw new HttpError(403, "Only the owner of the platform can reject a claim.");
      const { ws, id } = target(p);
      const body = await readJson<Record<string, unknown>>(req).catch(() => ({}) as Record<string, unknown>);
      store.dealShare.rejectOrigin(ws, id, reasonText(body.reason), actorOf(me));
      send(res, 200, { workspace: ws, deal_id: id, origin: page(me, user, ws, id).origin });
    });

    on("POST", "/api/deal-cases/:ws/:id/share/origin", async (req, res, _url, p, user) => {
      const me = requireSession(user);
      if (me.status !== "active" || !deps.isOwner(user)) throw new HttpError(403, "Only the owner of the platform can change who originated a deal.");
      const { ws, id } = target(p);
      const body = await readJson<Record<string, unknown>>(req).catch(() => ({}) as Record<string, unknown>);
      const reason = reasonText(body.reason);
      const named = originatorOf(body, ws);
      const when = recordedDate(body.recorded_at, clock());
      if (!store.dealCases.byDeal(ws, id)) throw new HttpError(404, "There is no case on this deal yet.");
      store.dealShare.changeOrigin(ws, id, { user_id: named, reason, recorded_at: when }, actorOf(me));
      send(res, 200, { workspace: ws, deal_id: id, origin: page(me, user, ws, id).origin });
    });
  }

  return { mount, lineView };
}
