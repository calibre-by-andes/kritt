// Source pins over HTTP, for the NUC job scripts/kritt-pin-sources.mjs. Service token only: the same credential, 404 and rate limit as the
// other /api/service routes (the `authorize` passed in). GET lists the visible events of one workspace whose source will expire and that
// have no pin yet, oldest first. It returns the source path, because the job needs it to find the file, and no name and no summary.
// POST records one pin: the SHA-256 of the content and the path of the durable copy. The same hash again is a no-op, another hash is a 409.
// After an erasure the durable copy of an erased event is queued for removal: GET removals lists the paths (never one a pin still uses, and
// no name), POST removed acknowledges one the job has deleted.
import type http from "node:http";
import { looksLikeRef } from "./activity-store.ts";
import { visibleEvents } from "./case-events-store.ts";
import type { AppConfig } from "./config.ts";
import { isWorkspace, type Workspace } from "./crm-twenty.ts";
import { isErased } from "./erasure.ts";
import { needsPin, pinMatcher, UNPINNED_MAX } from "./source-pins.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;
const SHA256 = /^[0-9a-f]{64}$/i;
const REF_MAX = 200;
const DAY_MS = 86_400_000;

export function createPinRoutes(deps: { store: Store; config: AppConfig; workspaces: () => string[]; authorize: (req: http.IncomingMessage) => User; now?: () => number }) {
  const { store, config, authorize } = deps;
  const now = deps.now ?? Date.now;
  const matches = pinMatcher(config.pinSourcePattern);

  /** The workspace a request names: 400 when it is not one, 404 when it is not switched on. */
  function workspaceOf(value: unknown): Workspace {
    if (!isWorkspace(value)) throw new HttpError(400, `ws must be ${workspaceList()}.`);
    if (!deps.workspaces().includes(value)) throw new HttpError(404, "That CRM workspace is not switched on.");
    return value;
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, readJson, send } = h;

    on("GET", "/api/service/sources/unpinned", async (req, res, url) => {
      const owner = authorize(req);
      const ws = workspaceOf(url.searchParams.get("ws"));
      const pinned = store.pins.pinnedIds(owner.id, ws);
      const nowMs = now();
      const events = visibleEvents(store.caseEvents.forWorkspace(owner.id, ws))
        .filter((e) => needsPin(e, matches) && !pinned.has(e.event_id))
        .sort((a, b) => a.ts.localeCompare(b.ts) || a.event_id.localeCompare(b.event_id))
        .slice(0, UNPINNED_MAX)
        .map((e) => ({ event_id: e.event_id, ts: e.ts, age_days: Math.max(0, Math.floor((nowMs - Date.parse(e.ts)) / DAY_MS)), source: e.source, deal_id: e.deal_id, case_id: e.case_id }));
      send(res, 200, { workspace: ws, due_days: config.pinDueDays, events });
    });

    on("GET", "/api/service/sources/removals", async (req, res, url) => {
      const owner = authorize(req);
      const ws = workspaceOf(url.searchParams.get("ws"));
      send(res, 200, { workspace: ws, removals: store.pins.removals(owner.id, ws) });
    });

    on("POST", "/api/service/sources/removed", async (req, res) => {
      const owner = authorize(req);
      const body = await readJson<{ workspace?: unknown; pinned_ref?: unknown }>(req);
      const ws = workspaceOf(body.workspace);
      if (typeof body.pinned_ref !== "string" || !body.pinned_ref || body.pinned_ref.length > REF_MAX) throw new HttpError(400, `pinned_ref is the path of a copy that was removed, at most ${REF_MAX} characters.`);
      send(res, 200, { workspace: ws, removed: store.pins.ackRemoval(owner.id, ws, body.pinned_ref) });
    });

    on("POST", "/api/service/sources/pin", async (req, res) => {
      const owner = authorize(req);
      const body = await readJson<{ workspace?: unknown; event_id?: unknown; sha256?: unknown; pinned_ref?: unknown }>(req);
      const ws = workspaceOf(body.workspace);
      if (typeof body.event_id !== "string" || !body.event_id || body.event_id.length > 64) throw new HttpError(400, "event_id is the id of an event of this workspace.");
      if (typeof body.sha256 !== "string" || !SHA256.test(body.sha256)) throw new HttpError(400, "sha256 is the 64 hex characters of the content hash.");
      const ref = typeof body.pinned_ref === "string" ? body.pinned_ref.trim() : "";
      if (!ref || ref.length > REF_MAX || !looksLikeRef(ref)) throw new HttpError(400, `pinned_ref is the path of the durable copy, at most ${REF_MAX} characters.`);
      const event = store.caseEvents.get(owner.id, ws, body.event_id);
      if (!event) throw new HttpError(404, "No such event in this workspace.");
      if (isErased(event)) throw new HttpError(409, "That event was erased on request. Its source is gone, so there is nothing to pin.");
      const sha = body.sha256.toLowerCase();
      const held = store.pins.get(owner.id, ws, event.event_id);
      if (held) {
        if (held.sha256 !== sha) throw new HttpError(409, "This event is already pinned to different content.");
        send(res, 200, { event_id: event.event_id, sha256: held.sha256, pinned_at: held.pinned_at, created: false });
        return;
      }
      const pin = { event_id: event.event_id, sha256: sha, pinned_ref: ref, pinned_at: new Date(now()).toISOString() };
      store.pins.put(owner.id, ws, pin);
      send(res, 201, { event_id: pin.event_id, sha256: pin.sha256, pinned_at: pin.pinned_at, created: true });
    });
  }

  return { mount };
}
