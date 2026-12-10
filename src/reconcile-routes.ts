// Daily reconciliation over HTTP, for the NUC nudge job (scripts/kritt-nudge.mjs). Service token only, the same credential, 404 and rate
// limit as the other /api/service routes (the `authorize` passed in). GET reads and writes nothing: it gathers the workspace's events,
// open deals, prep cases, Twenty people and bots, runs the pure gap finder (src/reconcile.ts) and says per group whether it is due.
// POST .../ack records that a group was posted. The payload holds ids, kinds, types, counts, days, timestamps and bot labels: no person,
// company or deal name, no event summary and no source ever leaves here.
import type http from "node:http";
import type { AppConfig } from "./config.ts";
import { isWorkspace, type Workspace } from "./crm-twenty.ts";
import { isClosedStage } from "./deals.ts";
import type { createDeals } from "./deals-routes.ts";
import { isDerivedCase } from "./live-persona.ts";
import { boundWorkspaces } from "./mandate.ts";
import { caseStakeholders, twentySources, type PersonSources } from "./person-lookup.ts";
import { dedupeCandidates, type PersonCandidate } from "./person-resolver.ts";
import { reconcile, type BotRef, type Reconciliation } from "./reconcile.ts";
import { pinMatcher } from "./source-pins.ts";
import { shouldPost, UNOWNED } from "./reconcile-store.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;
type Deals = ReturnType<typeof createDeals>;
const DIGEST = /^[0-9a-f]{64}$/;

export function createReconcileRoutes(deps: { store: Store; config: AppConfig; deals: Deals; workspaces: () => string[]; authorize: (req: http.IncomingMessage) => User; sources?: PersonSources; now?: () => number }) {
  const { store, config, deals, authorize } = deps;
  const now = deps.now ?? Date.now;
  const sources = deps.sources ?? twentySources(deals, now);

  /** The workspace a request names: 400 when it is not one, 404 when it is not switched on. */
  function workspaceOf(value: unknown): Workspace {
    if (!isWorkspace(value)) throw new HttpError(400, `ws must be ${workspaceList()}.`);
    if (!deps.workspaces().includes(value)) throw new HttpError(404, "That CRM workspace is not switched on.");
    return value;
  }

  /** The owner's bots whose locked lane binds this workspace. A bot with no locked lane is bound to nothing. */
  function botsFor(ownerId: string, ws: Workspace): BotRef[] {
    const enabled = deps.workspaces();
    return store.bots
      .list(ownerId)
      .filter((b) => {
        const lane = store.mandate.lane(b.id);
        return lane.version > 0 && boundWorkspaces(lane.value, enabled).includes(ws);
      })
      .map((b) => ({ id: b.id, external_id: b.external_id, name: b.name }));
  }

  async function compute(ownerId: string, ws: Workspace): Promise<Reconciliation> {
    const nowMs = now();
    const [dir, twenty] = await Promise.all([deals.directory(ownerId, ws, []), sources.people(ownerId, ws)]);
    const bots = botsFor(ownerId, ws);
    const cases = store.cases.list(ownerId, { workspace: ws }).filter((c) => !isDerivedCase(c));
    const pool: PersonCandidate[] = dedupeCandidates([
      ...(twenty?.people ?? []).map((p) => ({ name: p.name, org: null, role: p.jobTitle || null, twenty_id: p.id, source: "twenty" })),
      ...caseStakeholders(store, ownerId, ws).map((s) => ({ name: s.name, org: s.company_name || null, role: s.role || null, twenty_id: null, source: "stakeholder" })),
    ]);
    return reconcile({
      workspace: ws,
      nowMs,
      options: { staleDays: config.reconcileStaleDays, lapsedCautionDays: config.reconcileLapsedDays },
      events: store.caseEvents.forWorkspace(ownerId, ws),
      deals: dir ? [...dir.deals.values()].filter((d) => !isClosedStage(d.stage)).map((d) => ({ id: d.id, stage: d.stage })) : null,
      cases: cases.map((c) => ({ id: c.id })),
      people: twenty ? { ids: new Set(twenty.people.map((p) => p.id)), truncated: twenty.truncated } : null,
      pool,
      pins: { dueDays: config.pinDueDays, needs: pinMatcher(config.pinSourcePattern), pinned: store.pins.pinnedIds(ownerId, ws) },
      dealOwners: store.bots.dealOwners(ws),
      caseOwners: new Map(cases.flatMap((c) => { const o = store.bots.ownerOf("case", c.id); return o ? [[c.id, o] as [string, string]] : []; })),
      bots,
    });
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, readJson, send } = h;

    on("GET", "/api/service/reconciliation", async (req, res, url) => {
      const owner = authorize(req);
      const ws = workspaceOf(url.searchParams.get("ws"));
      const result = await compute(owner.id, ws);
      const nowMs = now();
      const groups = result.groups.map((g) => {
        const last = store.reconcile.last(owner.id, ws, g.bot?.id ?? UNOWNED);
        const gaps = Object.values(g.counts).reduce((a, b) => a + b, 0);
        return { ...g, post: shouldPost(gaps, g.digest, last, nowMs, config.reconcileRenudgeDays), last_posted_at: last?.posted_at ?? null };
      });
      send(res, 200, { ...result, groups });
    });

    on("POST", "/api/service/reconciliation/ack", async (req, res) => {
      const owner = authorize(req);
      const body = await readJson<{ workspace?: unknown; bot_key?: unknown; digest?: unknown }>(req);
      const ws = workspaceOf(body.workspace);
      const key = body.bot_key;
      if (typeof key !== "string" || (key !== UNOWNED && store.bots.get(key)?.owner_id !== owner.id)) throw new HttpError(400, "bot_key is - or the id of one of the owner's bots.");
      if (typeof body.digest !== "string" || !DIGEST.test(body.digest)) throw new HttpError(400, "digest is the 64 hex characters of the group's digest.");
      const at = new Date(now()).toISOString();
      store.reconcile.ack(owner.id, ws, key, body.digest, at);
      send(res, 200, { workspace: ws, bot_key: key, digest: body.digest, posted_at: at });
    });
  }

  return { mount, compute };
}
