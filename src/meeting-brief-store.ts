/**
 * Storage of the "Who you're meeting" brief (src/meeting-brief.ts): one cached brief per meeting, and the seller's corrections of a person.
 * A correction is kept under the owner, the workspace and the person's reference (personRef in src/person-lookup.ts), so it never crosses
 * workspaces or sellers. Nothing here writes to Twenty. Text is never logged.
 */
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";

export const CORRECTION_FIELDS = ["role", "org", "first_touch", "introduced_by", "met_on"] as const;
export type CorrectionField = (typeof CORRECTION_FIELDS)[number];
export const isCorrectionField = (v: unknown): v is CorrectionField => (CORRECTION_FIELDS as readonly unknown[]).includes(v);
export type Correction = { id: string; value: string };

export class MeetingBriefStore {
  constructor(private db: DatabaseSync) {}

  /** The brief this reader holds for the meeting, with the key it was built under and when. */
  get(meetingId: string, userId: string): { json: unknown; key: string; at: number } | null {
    const r = this.db.prepare("SELECT json, cache_key, created_at FROM meeting_briefs WHERE meeting_id = ? AND user_id = ?").get(meetingId, userId) as { json: string; cache_key: string; created_at: string } | undefined;
    return r ? { json: JSON.parse(r.json), key: r.cache_key, at: Date.parse(r.created_at) || 0 } : null;
  }

  put(meetingId: string, userId: string, key: string, brief: unknown) {
    this.db.prepare("INSERT INTO meeting_briefs (meeting_id, user_id, cache_key, json, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(meeting_id, user_id) DO UPDATE SET cache_key = excluded.cache_key, json = excluded.json, created_at = excluded.created_at").run(meetingId, userId, key, JSON.stringify(brief), new Date().toISOString());
  }

  /** Adds a correction on a deal. An empty value is a correction too: it clears the earlier one. */
  addCorrection(ownerId: string, workspace: string, dealId: string, personRef: string, field: CorrectionField, value: string): string {
    const id = nid("pc");
    this.db.prepare("INSERT INTO person_corrections (id, owner_id, workspace, person_ref, deal_id, field, value, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(id, ownerId, workspace, personRef, dealId, field, value, new Date().toISOString());
    return id;
  }

  /**
   * The newest non-empty correction per person and field for one owner in one workspace. A person known by a Twenty id is the same person on every deal;
   * one known only by a typed name ("name:...") may be a different person on another deal, so its corrections apply on the deal they were made on.
   */
  latest(ownerId: string, workspace: string, dealId: string): Map<string, Map<CorrectionField, Correction>> {
    const rows = this.db.prepare("SELECT id, person_ref, deal_id, field, value FROM person_corrections WHERE owner_id = ? AND workspace = ? ORDER BY created_at, rowid").all(ownerId, workspace) as { id: string; person_ref: string; deal_id: string; field: string; value: string }[];
    const out = new Map<string, Map<CorrectionField, Correction>>();
    for (const r of rows) {
      if (!isCorrectionField(r.field) || (r.person_ref.startsWith("name:") && r.deal_id !== dealId)) continue;
      const per = out.get(r.person_ref) ?? new Map<CorrectionField, Correction>();
      if (r.value) per.set(r.field, { id: r.id, value: r.value });
      else per.delete(r.field);
      out.set(r.person_ref, per);
    }
    return out;
  }
}
