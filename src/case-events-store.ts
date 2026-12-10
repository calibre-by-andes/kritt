// The case event log: one row per step of a case (an email, a call, a deck, a meeting, a decision, a caution), written through
// report_activity with an optional `event`. Same rule as activity: references and one-line summaries, never message text.
// The server assigns the id and the time. A replay of the same step (same key) returns the first row and writes nothing.
// Every read and write is scoped to the owner and one workspace; the workspace itself always comes from the lane check, never from here.
import type { DatabaseSync } from "node:sqlite";
import { looksLikeRef } from "./activity-store.ts";
import { nid, sha256 } from "./ids.ts";
import { HttpError } from "./store.ts";

export const CASE_EVENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS case_events (
  event_id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  schema INTEGER NOT NULL,
  ts TEXT NOT NULL,
  workspace TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  deal_id TEXT,
  case_id TEXT,
  kind TEXT NOT NULL,
  people_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  source TEXT NOT NULL,
  provenance TEXT NOT NULL,
  expires_at TEXT,
  caution_owner TEXT,
  supersedes TEXT,
  UNIQUE (owner_id, workspace, key)
);
CREATE INDEX IF NOT EXISTS case_events_ws ON case_events(owner_id, workspace, ts);
CREATE INDEX IF NOT EXISTS case_events_deal ON case_events(workspace, deal_id);
`;

export const EVENT_SCHEMA_VERSION = 1;
export const EVENT_KINDS = ["email", "call", "deck", "meeting", "decision", "caution", "retraction"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const EVENT_PROVENANCE = ["live", "backfill"] as const;
export type EventProvenance = (typeof EVENT_PROVENANCE)[number];
/** The kinds that count as being in touch with someone. A decision or a caution is a note about the case, not contact. */
export const CONTACT_KINDS: readonly EventKind[] = ["email", "call", "deck", "meeting"];
export const SUMMARY_MAX = 200;
export const PEOPLE_MAX = 10;
export const NAME_MAX = 80;
export const SOURCE_MAX = 200;
/** A caution must lapse: at most this many days ahead. */
export const CAUTION_MAX_DAYS = 366;

export type EventPerson = { twenty_id: string | null; name_as_typed: string };
/** What the API accepts, after validation. Anything else the caller sent is dropped. */
export type EventInput = { kind: EventKind; people: EventPerson[]; summary: string; source: string; provenance: EventProvenance; expires_at: string | null; caution_owner: string | null; supersedes: string | null };
export type CaseEvent = {
  event_id: string;
  key: string;
  schema: number;
  ts: string;
  workspace: string;
  deal_id: string | null;
  case_id: string | null;
  kind: EventKind;
  actor: { bot_id: string; owner_id: string };
  people: EventPerson[];
  summary: string;
  source: string;
  provenance: EventProvenance;
  expires_at: string | null;
  caution_owner: string | null;
  supersedes: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENT_ID = /^evt_[A-Za-z0-9_-]{6,32}$/;
const ISO = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/;
const oneLine = (v: string) => v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

function isoOrNull(value: unknown, field: string): string {
  const t = typeof value === "string" && ISO.test(value) ? Date.parse(value.length === 10 ? `${value}T23:59:59.999Z` : value) : NaN;
  if (!Number.isFinite(t)) throw new HttpError(400, `${field} is a date or an ISO time such as 2026-12-31 or 2026-12-31T09:30:00Z.`);
  return new Date(t).toISOString();
}

/** One `event` as the API accepts it. Only known fields count; every other field is dropped, never stored. */
export function parseEvent(raw: unknown, nowMs = Date.now()): EventInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "event is an object with kind, summary and source.");
  const b = raw as Record<string, unknown>;
  if (typeof b.kind !== "string" || !(EVENT_KINDS as readonly string[]).includes(b.kind)) throw new HttpError(400, `event.kind must be one of: ${EVENT_KINDS.join(", ")}.`);
  const kind = b.kind as EventKind;

  if (b.people !== undefined && !Array.isArray(b.people)) throw new HttpError(400, "event.people is a list of {twenty_id, name_as_typed}.");
  const rawPeople = (b.people as unknown[] | undefined) ?? [];
  if (rawPeople.length > PEOPLE_MAX) throw new HttpError(400, `At most ${PEOPLE_MAX} people per event.`);
  const people: EventPerson[] = rawPeople.map((p) => {
    const o = p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
    const name = o && typeof o.name_as_typed === "string" ? oneLine(o.name_as_typed) : "";
    if (!name || name.length > NAME_MAX) throw new HttpError(400, `Each person needs name_as_typed, 1 to ${NAME_MAX} characters.`);
    const id = o!.twenty_id === undefined || o!.twenty_id === null || o!.twenty_id === "" ? null : o!.twenty_id;
    if (id !== null && (typeof id !== "string" || !UUID.test(id))) throw new HttpError(400, "twenty_id is a Twenty record id, or null when the person is not matched yet.");
    return { twenty_id: id === null ? null : id.toLowerCase(), name_as_typed: name };
  });

  const summary = typeof b.summary === "string" ? oneLine(b.summary) : "";
  if (!summary || summary.length > SUMMARY_MAX) throw new HttpError(400, `event.summary is what happened in one line, 1 to ${SUMMARY_MAX} characters. No message text, no prices.`);
  const source = typeof b.source === "string" ? b.source.trim() : "";
  if (!source || source.length > SOURCE_MAX || !looksLikeRef(source)) throw new HttpError(400, "event.source is a reference: a Gmail id, a URL or a file path. Free words are not references.");
  const provenance = b.provenance === undefined || b.provenance === null || b.provenance === "" ? "live" : b.provenance;
  if (typeof provenance !== "string" || !(EVENT_PROVENANCE as readonly string[]).includes(provenance)) throw new HttpError(400, `event.provenance is ${EVENT_PROVENANCE.join(" or ")}.`);

  if (kind === "retraction") {
    // A retraction withdraws one earlier event. It names nobody, has no expiry, and is never itself history: it is always logged live.
    if (people.length) throw new HttpError(400, "A retraction names no people: it withdraws the event it points at.");
    if ([b.expires_at, b.caution_owner].some((v) => v !== undefined && v !== null && v !== "")) throw new HttpError(400, "expires_at and caution_owner belong to a caution event only.");
    if (provenance !== "live") throw new HttpError(400, "A retraction is logged live: leave event.provenance out.");
    const target = b.supersedes;
    if (typeof target !== "string" || !EVENT_ID.test(target)) throw new HttpError(400, "A retraction needs event.supersedes: the event id of the event it withdraws. event.summary is the reason.");
    return { kind, people: [], summary, source, provenance: "live", expires_at: null, caution_owner: null, supersedes: target };
  }
  const cautionOnly = [b.expires_at, b.caution_owner, b.supersedes].some((v) => v !== undefined && v !== null && v !== "");
  if (kind !== "caution") {
    if (cautionOnly) throw new HttpError(400, "expires_at, caution_owner and supersedes belong to a caution event only.");
    return { kind, people, summary, source, provenance: provenance as EventProvenance, expires_at: null, caution_owner: null, supersedes: null };
  }
  const owner = typeof b.caution_owner === "string" ? oneLine(b.caution_owner) : "";
  if (!owner || owner.length > NAME_MAX) throw new HttpError(400, `A caution needs an owner (event.caution_owner, 1 to ${NAME_MAX} characters): who can lift it.`);
  if (b.expires_at === undefined || b.expires_at === null || b.expires_at === "") throw new HttpError(400, "A caution needs an expiry (event.expires_at): it lapses unless someone renews it.");
  const expires = isoOrNull(b.expires_at, "event.expires_at");
  if (Date.parse(expires) <= nowMs) throw new HttpError(400, "event.expires_at must be in the future.");
  if (Date.parse(expires) > nowMs + CAUTION_MAX_DAYS * 86_400_000) throw new HttpError(400, `A caution can last at most ${CAUTION_MAX_DAYS} days. Renew it with a new caution that supersedes this one.`);
  const supersedes = b.supersedes === undefined || b.supersedes === null || b.supersedes === "" ? null : b.supersedes;
  if (supersedes !== null && (typeof supersedes !== "string" || !EVENT_ID.test(supersedes))) throw new HttpError(400, "event.supersedes is the event id of an earlier caution.");
  return { kind, people, summary, source, provenance: provenance as EventProvenance, expires_at: expires, caution_owner: owner, supersedes: supersedes as string | null };
}

/** The idempotency key: the same step of the same case, whoever replays it. A correction carries the caution it replaces, so it is a new step. */
export function eventKey(workspace: string, ref: { deal_id: string | null; case_id: string | null }, e: Pick<EventInput, "kind" | "source" | "supersedes">): string {
  return sha256(JSON.stringify([workspace, ref.deal_id ?? "", ref.case_id ?? "", e.kind, e.source, e.supersedes ?? ""]));
}

type Raw = { event_id: string; key: string; schema: number; ts: string; workspace: string; owner_id: string; bot_id: string; deal_id: string | null; case_id: string | null; kind: string; people_json: string; summary: string; source: string; provenance: string; expires_at: string | null; caution_owner: string | null; supersedes: string | null };
function fromRaw(r: Raw): CaseEvent {
  let people: EventPerson[] = [];
  try {
    people = JSON.parse(r.people_json) as EventPerson[];
  } catch {
    /* a row that cannot be read names nobody */
  }
  return { event_id: r.event_id, key: r.key, schema: Number(r.schema), ts: r.ts, workspace: r.workspace, deal_id: r.deal_id ?? null, case_id: r.case_id ?? null, kind: r.kind as EventKind, actor: { bot_id: r.bot_id, owner_id: r.owner_id }, people, summary: r.summary, source: r.source, provenance: r.provenance as EventProvenance, expires_at: r.expires_at ?? null, caution_owner: r.caution_owner ?? null, supersedes: r.supersedes ?? null };
}

/** The event ids that a retraction withdrew. The rows stay; every read leaves these out. */
export const retractedIds = (events: CaseEvent[]): Set<string> => new Set(events.flatMap((e) => (e.kind === "retraction" && e.supersedes ? [e.supersedes] : [])));
/** What a reader may show as history: no retraction rows and nothing a retraction withdrew. */
export function visibleEvents(events: CaseEvent[]): CaseEvent[] {
  const gone = retractedIds(events);
  return events.filter((e) => e.kind !== "retraction" && !gone.has(e.event_id));
}
/** The event ids that a later caution replaced. A caution that was itself retracted replaces nothing. */
export const supersededIds = (events: CaseEvent[]): Set<string> => {
  const gone = retractedIds(events);
  return new Set(events.flatMap((e) => (e.kind === "caution" && e.supersedes && !gone.has(e.event_id) ? [e.supersedes] : [])));
};
/** A caution is open until it expires, a later caution supersedes it or a retraction withdraws it. */
export function openCautions(events: CaseEvent[], nowMs: number): CaseEvent[] {
  const replaced = supersededIds(events);
  const withdrawn = retractedIds(events);
  return events.filter((e) => e.kind === "caution" && !replaced.has(e.event_id) && !withdrawn.has(e.event_id) && e.expires_at !== null && Date.parse(e.expires_at) > nowMs);
}

export class CaseEventStore {
  constructor(private db: DatabaseSync) {}

  /** The event this owner already holds for a key in a workspace. */
  byKey(ownerId: string, workspace: string, key: string): CaseEvent | null {
    const r = this.db.prepare("SELECT * FROM case_events WHERE owner_id = ? AND workspace = ? AND key = ?").get(ownerId, workspace, key) as Raw | undefined;
    return r ? fromRaw(r) : null;
  }

  get(ownerId: string, workspace: string, eventId: string): CaseEvent | null {
    const r = this.db.prepare("SELECT * FROM case_events WHERE owner_id = ? AND workspace = ? AND event_id = ?").get(ownerId, workspace, eventId) as Raw | undefined;
    return r ? fromRaw(r) : null;
  }

  /** The retraction that already withdrew this event, if any. */
  retractionOf(ownerId: string, workspace: string, eventId: string): CaseEvent | null {
    const r = this.db.prepare("SELECT * FROM case_events WHERE owner_id = ? AND workspace = ? AND kind = 'retraction' AND supersedes = ? ORDER BY rowid LIMIT 1").get(ownerId, workspace, eventId) as Raw | undefined;
    return r ? fromRaw(r) : null;
  }

  /**
   * Writes one event, or returns the first one when the key is already held (nothing is written then). The caller passes the workspace
   * it got from the lane check. A caution that supersedes must name an earlier caution of the same owner and workspace. A retraction must
   * name an event of the same owner, workspace and deal or case that is not a retraction; one already retracted returns its retraction.
   */
  add(actor: { bot_id: string; owner_id: string }, workspace: string, ref: { deal_id: string | null; case_id: string | null }, e: EventInput, ts: string): { event: CaseEvent; created: boolean } {
    if (!ref.deal_id && !ref.case_id) throw new HttpError(400, "An event needs a deal_id or a case_id.");
    const key = eventKey(workspace, ref, e);
    const first = this.byKey(actor.owner_id, workspace, key);
    if (first) return { event: first, created: false };
    if (e.kind === "retraction") {
      const target = this.get(actor.owner_id, workspace, e.supersedes ?? "");
      if (!target) throw new HttpError(400, "event.supersedes names no event in this workspace.");
      if (target.kind === "retraction") throw new HttpError(400, "A retraction cannot be retracted. Log the step again if it did happen.");
      if ((ref.deal_id && target.deal_id !== ref.deal_id) || (ref.case_id && target.case_id !== ref.case_id)) throw new HttpError(400, "That event belongs to another deal or case. Name the deal or case it was logged on.");
      const already = this.retractionOf(actor.owner_id, workspace, target.event_id);
      if (already) return { event: already, created: false };
    } else if (e.supersedes) {
      const old = this.get(actor.owner_id, workspace, e.supersedes);
      if (!old || old.kind !== "caution") throw new HttpError(400, "event.supersedes names no caution in this workspace.");
    }
    const id = nid("evt");
    this.db
      .prepare("INSERT INTO case_events (event_id, key, schema, ts, workspace, owner_id, bot_id, deal_id, case_id, kind, people_json, summary, source, provenance, expires_at, caution_owner, supersedes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, key, EVENT_SCHEMA_VERSION, ts, workspace, actor.owner_id, actor.bot_id, ref.deal_id, ref.case_id, e.kind, JSON.stringify(e.people), e.summary, e.source, e.provenance, e.expires_at, e.caution_owner, e.supersedes);
    return { event: this.get(actor.owner_id, workspace, id)!, created: true };
  }

  /** Every event of one owner in one workspace, newest first. Capped so one lookup stays bounded. */
  forWorkspace(ownerId: string, workspace: string, limit = 100_000): CaseEvent[] {
    return (this.db.prepare("SELECT * FROM case_events WHERE owner_id = ? AND workspace = ? ORDER BY ts DESC, rowid DESC LIMIT ?").all(ownerId, workspace, limit) as Raw[]).map(fromRaw);
  }

  /**
   * Every event on one deal of one workspace, whoever logged it, newest first. This read crosses owners, so the caller must narrow it
   * (src/deals-routes.ts keeps space-bound bots' lines and the caller's own) before showing any of it. The workspace is part of the filter, so a deal id from another workspace never matches.
   */
  forDeal(workspace: string, dealId: string, limit = 5_000): CaseEvent[] {
    return (this.db.prepare("SELECT * FROM case_events WHERE workspace = ? AND deal_id = ? ORDER BY ts DESC, rowid DESC LIMIT ?").all(workspace, dealId, limit) as Raw[]).map(fromRaw);
  }

  /**
   * The log mark of one owner's workspace: "<count>:<max rowid>". Any new event changes it, so a stored page built under an older mark
   * is stale. An erasure of a person (src/erasure-store.ts) rewrites rows without adding one, so the number of erasures run in the workspace
   * is appended once there is any: a page built before an erasure is never current after it. Two indexed queries; they read no event text.
   */
  mark(ownerId: string, workspace: string): string {
    const r = this.db.prepare("SELECT COUNT(*) AS n, MAX(rowid) AS m FROM case_events WHERE owner_id = ? AND workspace = ?").get(ownerId, workspace) as { n: number; m: number | null };
    const e = this.erasures(ownerId, workspace);
    return `${Number(r.n)}:${Number(r.m ?? 0)}${e ? `:${e}` : ""}`;
  }

  /**
   * How many erasures ran in one owner's workspace. A builder that read events, awaited something and is about to store a page compares this
   * with the count it took at the start: if it moved, an erasure committed in between and the page must not be stored.
   */
  erasures(ownerId: string, workspace: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM erasure_log WHERE owner_id = ? AND workspace = ?").get(ownerId, workspace) as { n: number }).n);
  }

  /** Every owner and workspace that holds at least one event: what the nightly rebuild walks. */
  workspacesWithEvents(): { owner_id: string; workspace: string }[] {
    return this.db.prepare("SELECT DISTINCT owner_id, workspace FROM case_events ORDER BY owner_id, workspace").all() as { owner_id: string; workspace: string }[];
  }

  /** Run several writes as one: an event and the activity row that goes with it land together or not at all. */
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  exportFor(ownerId: string) {
    return this.db.prepare("SELECT * FROM case_events WHERE owner_id = ? ORDER BY ts").all(ownerId);
  }
  deleteFor(ownerId: string) {
    this.db.prepare("DELETE FROM case_events WHERE owner_id = ?").run(ownerId);
  }
  countFor(ownerId: string): { case_events: number } {
    return { case_events: Number((this.db.prepare("SELECT COUNT(*) AS n FROM case_events WHERE owner_id = ?").get(ownerId) as { n: number }).n) };
  }
}
