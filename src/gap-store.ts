/**
 * Stretches of a live meeting that no microphone heard: the phone locked, the network dropped for longer than the buffer holds, the
 * microphone was taken by a call. Each row is a time range on the session's own clock (the same clock as segment start_ms), so the
 * transcript can show "not recorded" in the right place. Dedupe is by range, so a gap resent after a reconnect is stored once.
 * Reached through the session, so the owner check is the session's. No text is stored.
 */
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";

export const GAP_SCHEMA = `
CREATE TABLE IF NOT EXISTS session_gaps (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (session_id, start_ms, end_ms)
);
`;

export const GAP_REASONS = ["hidden", "offline", "mic", "buffer", "phone"] as const;
export type GapReason = (typeof GAP_REASONS)[number];
/** The longest gap one row may claim: a day. A bigger number is a client bug, not a recording. */
export const GAP_MAX_MS = 24 * 3600_000;

export type Gap = { id: string; session_id: string; start_ms: number; end_ms: number; reason: GapReason };

const reasonOf = (r: unknown): GapReason => ((GAP_REASONS as readonly string[]).includes(String(r)) ? (r as GapReason) : "phone");

/** A clean range from untrusted input, or null when it is not one. */
export function cleanRange(startMs: unknown, endMs: unknown): { start_ms: number; end_ms: number } | null {
  const a = Math.round(Number(startMs));
  const b = Math.round(Number(endMs));
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b <= a || b - a > GAP_MAX_MS) return null;
  return { start_ms: a, end_ms: b };
}

export class GapStore {
  constructor(private db: DatabaseSync) {}

  /** Record one gap. Returns the row, and `fresh: false` when the same range was already there. */
  add(sessionId: string, input: { start_ms: unknown; end_ms: unknown; reason?: unknown }): { gap: Gap; fresh: boolean } | null {
    const range = cleanRange(input.start_ms, input.end_ms);
    if (!range) return null;
    const reason = reasonOf(input.reason);
    const id = nid("gap");
    const result = this.db
      .prepare("INSERT OR IGNORE INTO session_gaps (id, session_id, start_ms, end_ms, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, sessionId, range.start_ms, range.end_ms, reason, new Date().toISOString());
    if (Number(result.changes) > 0) return { gap: { id, session_id: sessionId, ...range, reason }, fresh: true };
    const row = this.db.prepare("SELECT * FROM session_gaps WHERE session_id = ? AND start_ms = ? AND end_ms = ?").get(sessionId, range.start_ms, range.end_ms) as Record<string, unknown>;
    return { gap: toGap(row), fresh: false };
  }

  forBoard(boardId: string): Gap[] {
    return (
      this.db
        .prepare("SELECT g.* FROM session_gaps g JOIN sessions s ON s.id = g.session_id WHERE s.board_id = ? ORDER BY g.start_ms, g.end_ms")
        .all(boardId) as Record<string, unknown>[]
    ).map(toGap);
  }

  forSession(sessionId: string): Gap[] {
    return (this.db.prepare("SELECT * FROM session_gaps WHERE session_id = ? ORDER BY start_ms, end_ms").all(sessionId) as Record<string, unknown>[]).map(toGap);
  }

  deleteForBoard(boardId: string) {
    this.db.prepare("DELETE FROM session_gaps WHERE session_id IN (SELECT id FROM sessions WHERE board_id = ?)").run(boardId);
  }
}

const toGap = (r: Record<string, unknown>): Gap => ({ id: String(r.id), session_id: String(r.session_id), start_ms: Number(r.start_ms), end_ms: Number(r.end_ms), reason: reasonOf(r.reason) });
