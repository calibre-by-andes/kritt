// Source pins: an event whose source will expire (a file in a directory digest folder) gets a pin before its day: the SHA-256 of the content and
// the path of a durable copy. The pin lives in its own table, so the append-only event row is never rewritten. Everything here is scoped to
// the owner and one workspace. A pin holds a hash and a path, never a name or a summary. Erasing an event deletes its pin and, when no other pin uses the
// same copy, queues the copy for removal (pin_removals: the NUC job deletes the file and acknowledges; src/erasure-store.ts).
import type { DatabaseSync } from "node:sqlite";
import type { CaseEvent } from "./case-events-store.ts";
import { isErased } from "./erasure.ts";

export const PINS_SCHEMA = `
CREATE TABLE IF NOT EXISTS event_source_pins (
  event_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  pinned_ref TEXT NOT NULL,
  pinned_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS event_source_pins_ws ON event_source_pins(owner_id, workspace);
CREATE TABLE IF NOT EXISTS pin_removals (
  owner_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  pinned_ref TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (owner_id, workspace, pinned_ref)
);
`;

/** A source under a folder called digest or digests, in either slash style, in any case. Overridable with KRITT_PIN_SOURCE_PATTERN. */
export const DEFAULT_PIN_PATTERN = /(^|[\\/])digests?[\\/]/i.source;
export const UNPINNED_MAX = 500;
export const REMOVALS_MAX = 500;
const DAY_MS = 86_400_000;

/** The source test for a pattern (a JavaScript regex source, case-insensitive). A pattern that does not compile falls back to the default. */
export function pinMatcher(pattern: string): (source: string) => boolean {
  let re: RegExp;
  try {
    re = new RegExp(pattern || DEFAULT_PIN_PATTERN, "i");
  } catch {
    re = new RegExp(DEFAULT_PIN_PATTERN, "i");
  }
  return (source) => re.test(source);
}

/** Does this event need a pin? A step with a source that will expire. Withdrawn steps, retraction rows and erased rows need none. */
export const needsPin = (e: CaseEvent, matches: (source: string) => boolean): boolean => e.kind !== "retraction" && !isErased(e) && matches(e.source);

/** How old an event is for the pin clock. A backfilled step is already old whatever its date says, so it is due at once (null). */
export function pinAgeDays(e: CaseEvent, nowMs: number): number | null {
  return e.provenance === "backfill" ? null : Math.max(0, Math.floor((nowMs - Date.parse(e.ts)) / DAY_MS));
}

/** Past its due day: a live step older than the due days, or any backfilled step. */
export const isPinDue = (e: CaseEvent, nowMs: number, dueDays: number): boolean => e.provenance === "backfill" || nowMs - Date.parse(e.ts) > dueDays * DAY_MS;

export type Pin = { event_id: string; sha256: string; pinned_ref: string; pinned_at: string };

export class PinStore {
  constructor(private db: DatabaseSync) {}

  get(ownerId: string, workspace: string, eventId: string): Pin | null {
    return (this.db.prepare("SELECT event_id, sha256, pinned_ref, pinned_at FROM event_source_pins WHERE owner_id = ? AND workspace = ? AND event_id = ?").get(ownerId, workspace, eventId) as Pin | undefined) ?? null;
  }

  /** Record a pin. A new pin makes its copy wanted again, so a queued removal of the same path is dropped. */
  put(ownerId: string, workspace: string, pin: Pin): void {
    this.db.prepare("INSERT INTO event_source_pins (event_id, owner_id, workspace, sha256, pinned_ref, pinned_at) VALUES (?, ?, ?, ?, ?, ?)").run(pin.event_id, ownerId, workspace, pin.sha256, pin.pinned_ref, pin.pinned_at);
    this.db.prepare("DELETE FROM pin_removals WHERE owner_id = ? AND workspace = ? AND pinned_ref = ?").run(ownerId, workspace, pin.pinned_ref);
  }

  /** The copies to delete, oldest first. A path a pin still uses is never listed, whatever the queue holds. */
  removals(ownerId: string, workspace: string, limit = REMOVALS_MAX): { pinned_ref: string; at: string }[] {
    return this.db
      .prepare(
        "SELECT r.pinned_ref, r.at FROM pin_removals r WHERE r.owner_id = ? AND r.workspace = ? AND NOT EXISTS (SELECT 1 FROM event_source_pins p WHERE p.owner_id = r.owner_id AND p.workspace = r.workspace AND p.pinned_ref = r.pinned_ref) ORDER BY r.at, r.pinned_ref LIMIT ?",
      )
      .all(ownerId, workspace, limit) as { pinned_ref: string; at: string }[];
  }

  /** The job deleted the copy (or found it gone): drop the queue row. True when there was one. */
  ackRemoval(ownerId: string, workspace: string, pinnedRef: string): boolean {
    return Number(this.db.prepare("DELETE FROM pin_removals WHERE owner_id = ? AND workspace = ? AND pinned_ref = ?").run(ownerId, workspace, pinnedRef).changes) === 1;
  }

  /** The events of one workspace that already have a pin. */
  pinnedIds(ownerId: string, workspace: string): Set<string> {
    return new Set((this.db.prepare("SELECT event_id FROM event_source_pins WHERE owner_id = ? AND workspace = ?").all(ownerId, workspace) as { event_id: string }[]).map((r) => r.event_id));
  }

  exportFor(ownerId: string) {
    return this.db.prepare("SELECT * FROM event_source_pins WHERE owner_id = ? ORDER BY pinned_at").all(ownerId);
  }
  exportRemovalsFor(ownerId: string) {
    return this.db.prepare("SELECT * FROM pin_removals WHERE owner_id = ? ORDER BY at, pinned_ref").all(ownerId);
  }
  deleteFor(ownerId: string) {
    this.db.prepare("DELETE FROM event_source_pins WHERE owner_id = ?").run(ownerId);
    this.db.prepare("DELETE FROM pin_removals WHERE owner_id = ?").run(ownerId);
  }
  countFor(ownerId: string): { event_source_pins: number; pin_removals: number } {
    const n = (table: string) => Number((this.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE owner_id = ?`).get(ownerId) as { n: number }).n);
    return { event_source_pins: n("event_source_pins"), pin_removals: n("pin_removals") };
  }
}
