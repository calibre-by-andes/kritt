// The erasure log and the one transaction that erases a person from one owner's workspace (rule and helpers: src/erasure.ts).
// In ONE transaction: the events are redacted, the copied summary in the change log is cleared, the owner's stored pages of the workspace
// are deleted, source pins of the erased events go (a pinned copy no other pin uses is queued for removal in pin_removals: the NUC job deletes
// the file and acknowledges), the references to erased sources in bot reports are replaced, and the audit row is written. All or nothing. The audit row holds counts and the caller's ticket reference only: no name, no Twenty id, no hash of either.
import type { DatabaseSync } from "node:sqlite";
import type { CaseEventStore } from "./case-events-store.ts";
import { ERASED_SUMMARY, erasedSource, matchEvents, redact, type ErasureMatch, type Matched } from "./erasure.ts";
import { nid } from "./ids.ts";
import { revokeAttendee } from "./case-notes-drop.ts";
import type { CaseTreeDoc } from "./case-tree.ts";
import { normalise } from "./person-resolver.ts";

export const ERASURE_SCHEMA = `
CREATE TABLE IF NOT EXISTS erasure_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  events INTEGER NOT NULL,
  change_rows INTEGER NOT NULL,
  pages INTEGER NOT NULL,
  pins INTEGER NOT NULL,
  stakeholders_remaining INTEGER NOT NULL,
  request_ref TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS erasure_log_owner ON erasure_log(owner_id, at);
`;

export type ErasureCounts = { events: number; change_rows: number; pages: number; pins: number };
export type ErasureRow = { id: string; at: string; owner_id: string; workspace: string; events: number; change_rows: number; pages: number; pins: number; stakeholders_remaining: number; request_ref: string };
/** Who a typed name might be, in one workspace: each Twenty id seen on an entry with that name, and the events where it was typed with no id. */
export type Candidates = { linked: { twenty_id: string; events: number }[]; unlinked: { event_id: string; ts: string; kind: string; deal_id: string | null; case_id: string | null }[] };
type Plan = {
  counts: ErasureCounts;
  matched: Matched;
  changeRows: { id: string; after: Record<string, unknown> }[];
  /** Event source -> its replacement, for sources no remaining event carries. */
  replace: Map<string, string>;
  /** Sources of erased events that a non-erased event still carries: left in place in bot reports. */
  shared: number;
};

export class ErasureStore {
  /** The notes and people of cases (src/case-notes-store.ts): an erasure reaches them too. Set by the Store. */
  notes?: { erasePerson(ownerId: string, workspace: string, name: string, normalise: (s: string) => string): { attendees: number; notes: number; emails: Set<string>; ids: Set<string> } };
  /** The deal cases' versions, to take an erased person out of the evidence a note credited to them. Set by the Store. */
  dealCases?: { latest(id: string): { tree: CaseTreeDoc } | null; save(id: string, json: unknown, by: "user"): unknown };
  constructor(private db: DatabaseSync, private events: CaseEventStore) {}

  /** The change-log rows of this owner and workspace whose after_json carries one of these event ids. */
  private changeRows(ownerId: string, workspace: string, ids: Set<string>): Plan["changeRows"] {
    if (!ids.size) return [];
    const rows = this.db
      .prepare("SELECT id, after_json FROM change_log WHERE user_id = ? AND workspace = ? AND json_valid(after_json) AND json_extract(after_json, '$.event_id') IS NOT NULL")
      .all(ownerId, workspace) as { id: string; after_json: string }[];
    return rows.flatMap((r) => {
      const after = JSON.parse(r.after_json) as Record<string, unknown>;
      return typeof after.event_id === "string" && ids.has(after.event_id) ? [{ id: r.id, after }] : [];
    });
  }

  private pageCount(ownerId: string, workspace: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM derived_pages WHERE owner_id = ? AND workspace = ?").get(ownerId, workspace) as { n: number }).n);
  }

  /** What an erasure would touch. Reads only. Pages count only when something is erased: with nothing matched no page is deleted. */
  private plan(ownerId: string, workspace: string, m: ErasureMatch): Plan {
    const all = this.events.forWorkspace(ownerId, workspace);
    const matched = matchEvents(all, m);
    const changeRows = this.changeRows(ownerId, workspace, new Set(matched.events.map((e) => e.event_id)));
    const pages = matched.events.length ? this.pageCount(ownerId, workspace) : 0;
    const pins = this.pinsOf(ownerId, workspace, matched.events.map((e) => e.event_id)).length;
    // A source in bot reports is replaced only when no event that stays carries it: a shared source still points at a live step.
    const ids = new Set(matched.events.map((e) => e.event_id));
    const staying = new Set(all.filter((e) => !ids.has(e.event_id)).map((e) => e.source));
    const replace = new Map<string, string>();
    const shared = new Set<string>();
    for (const e of matched.events) {
      if (!e.source) continue;
      if (staying.has(e.source)) shared.add(e.source);
      else if (!replace.has(e.source)) replace.set(e.source, erasedSource(e.event_id));
    }
    return { counts: { events: matched.events.length, change_rows: changeRows.length, pages, pins }, matched, changeRows, replace, shared: shared.size };
  }

  /** The pins of these events (this owner and workspace): event id and the path of the durable copy. */
  private pinsOf(ownerId: string, workspace: string, ids: string[]): { event_id: string; pinned_ref: string }[] {
    const get = this.db.prepare("SELECT event_id, pinned_ref FROM event_source_pins WHERE owner_id = ? AND workspace = ? AND event_id = ?");
    return ids.flatMap((id) => {
      const r = get.get(ownerId, workspace, id) as { event_id: string; pinned_ref: string } | undefined;
      return r ? [r] : [];
    });
  }

  /** The dry run: counts, the typed names found and the sources that stay, nothing written. */
  preview(ownerId: string, workspace: string, m: ErasureMatch): { counts: ErasureCounts; names: Set<string>; shared_sources: number } {
    const p = this.plan(ownerId, workspace, m);
    return { counts: p.counts, names: p.matched.names, shared_sources: p.shared };
  }

  /** Who a typed name might be (normalised name in): the dry run shows it so the owner picks a Twenty id or the events typed with no id. */
  candidates(ownerId: string, workspace: string, name: string): Candidates {
    const linked = new Map<string, number>();
    const unlinked: Candidates["unlinked"] = [];
    for (const e of this.events.forWorkspace(ownerId, workspace)) {
      if (e.kind === "retraction") continue;
      const ids = new Set<string>();
      let free = false;
      for (const p of e.people) {
        if (normalise(p.name_as_typed) !== name) continue;
        if (p.twenty_id) ids.add(p.twenty_id);
        else free = true;
      }
      for (const id of ids) linked.set(id, (linked.get(id) ?? 0) + 1);
      if (free) unlinked.push({ event_id: e.event_id, ts: e.ts, kind: e.kind, deal_id: e.deal_id, case_id: e.case_id });
    }
    return { linked: [...linked].map(([twenty_id, events]) => ({ twenty_id, events })).sort((a, b) => b.events - a.events || a.twenty_id.localeCompare(b.twenty_id)), unlinked };
  }

  /**
   * Bot reports hold the event's source as a reference; the count of references stays, an erased source is replaced. A row whose refs_json is
   * not a JSON array of strings is left as it is: one odd row must not undo an erasure.
   */
  private clearReportRefs(ownerId: string, workspace: string, sources: Map<string, string>) {
    if (!sources.size) return;
    const rows = this.db.prepare("SELECT id, refs_json FROM bot_activity WHERE owner_id = ? AND workspace = ?").all(ownerId, workspace) as { id: string; refs_json: string }[];
    for (const r of rows) {
      let refs: unknown;
      try { refs = JSON.parse(r.refs_json); } catch { continue; }
      if (!Array.isArray(refs) || !refs.every((x) => typeof x === "string")) continue;
      const list = refs as string[];
      if (!list.some((x) => sources.has(x))) continue;
      this.db.prepare("UPDATE bot_activity SET refs_json = ? WHERE id = ?").run(JSON.stringify(list.map((x) => sources.get(x) ?? x)), r.id);
    }
  }

  /**
   * Erase. Returns null (and writes nothing, no audit row) when no event names the person. Otherwise everything lands in one transaction
   * and the audit row is returned. Any failure rolls the whole thing back.
   */
  erase(ownerId: string, workspace: string, m: ErasureMatch, input: { at: string; request_ref: string; stakeholders_remaining: number }): { row: ErasureRow; counts: ErasureCounts; shared_sources: number } | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const plan = this.plan(ownerId, workspace, m);
      // The people listed on meetings and the notes that name the person go too (same name rule as the events: an exact normalised name).
      const extra = this.notes && m.name !== null ? this.notes.erasePerson(ownerId, workspace, m.name, normalise) : { attendees: 0, notes: 0, emails: new Set<string>(), ids: new Set<string>() };
      if (m.name !== null) this.scrubAttendeeLog(ownerId, workspace, m.name, extra.emails);
      if (m.name !== null && (extra.ids.size || extra.notes)) this.scrubTrees(ownerId, workspace, extra.ids, m.name);
      if (!plan.counts.events && !extra.attendees && !extra.notes) {
        this.db.exec("ROLLBACK");
        return null;
      }
      const update = this.db.prepare("UPDATE case_events SET people_json = ?, summary = ?, source = ?, caution_owner = ? WHERE owner_id = ? AND workspace = ? AND event_id = ?");
      const unpin = this.db.prepare("DELETE FROM event_source_pins WHERE owner_id = ? AND workspace = ? AND event_id = ?");
      const pinned = this.pinsOf(ownerId, workspace, plan.matched.events.map((e) => e.event_id));
      for (const e of plan.matched.events) {
        const r = redact(e, m);
        update.run(r.people_json, r.summary, r.source, r.caution_owner, ownerId, workspace, e.event_id);
        unpin.run(ownerId, workspace, e.event_id);
      }
      // A durable copy no pin uses any more is queued for the NUC job to delete (a hash path: no personal data).
      const used = this.db.prepare("SELECT 1 FROM event_source_pins WHERE owner_id = ? AND workspace = ? AND pinned_ref = ? LIMIT 1");
      const queue = this.db.prepare("INSERT OR IGNORE INTO pin_removals (owner_id, workspace, pinned_ref, at) VALUES (?, ?, ?, ?)");
      for (const ref of new Set(pinned.map((p) => p.pinned_ref))) if (!used.get(ownerId, workspace, ref)) queue.run(ownerId, workspace, ref, input.at);
      for (const c of plan.changeRows) this.db.prepare("UPDATE change_log SET after_json = ? WHERE id = ?").run(JSON.stringify({ ...c.after, note: ERASED_SUMMARY }), c.id);
      this.clearReportRefs(ownerId, workspace, plan.replace);
      this.db.prepare("DELETE FROM derived_pages WHERE owner_id = ? AND workspace = ?").run(ownerId, workspace);
      const row: ErasureRow = { id: nid("ers"), at: input.at, owner_id: ownerId, workspace, ...plan.counts, stakeholders_remaining: input.stakeholders_remaining, request_ref: input.request_ref };
      this.db
        .prepare("INSERT INTO erasure_log (id, at, owner_id, workspace, events, change_rows, pages, pins, stakeholders_remaining, request_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(row.id, row.at, row.owner_id, row.workspace, row.events, row.change_rows, row.pages, row.pins, row.stakeholders_remaining, row.request_ref);
      this.db.exec("COMMIT");
      return { row, counts: plan.counts, shared_sources: plan.shared };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * After an erasure the tree must not keep what this branch wrote about the person: the quote of a note that names them or that was said by them, the name Said by put on
   * evidence, the name on lines a note typed, and the text of an item that only notes back. Nodes, power, plan and people items are all read. Evidence a note created (it names the note) or a note credited to them (it carries
   * their id) stops confirming and is scrubbed. Ordinary spoken evidence is left as it was, which is how erasure treated it before notes existed.
   */
  private scrubTrees(ownerId: string, workspace: string, ids: Set<string>, name: string) {
    if (!this.dealCases) return;
    const names = (text: string) => normalise(text).includes(name);
    for (const c of this.db.prepare("SELECT id FROM deal_cases WHERE owner_id = ? AND workspace = ?").all(ownerId, workspace) as { id: string }[]) {
      const row = this.dealCases.latest(c.id);
      if (!row) continue;
      const doc = structuredClone(row.tree);
      let touched = false;
      for (const id of ids) revokeAttendee(doc, { id });
      const ofNotes = (e: { case_note_id?: string; attendee_id?: string }) => Boolean(e.case_note_id) || (e.attendee_id !== undefined && ids.has(e.attendee_id));
      const credited = (e: { attendee_id?: string }) => e.attendee_id !== undefined && ids.has(e.attendee_id);
      // One rule for every place a note's words are kept: the evidence of a node and the sources of a power, plan or people item.
      const scrub = (e: { case_note_id?: string; attendee_id?: string; quote?: string; speaker?: { name: string; title?: string } }) => {
        if (!ofNotes(e)) return;
        if (credited(e) || (e.speaker && names(e.speaker.name))) e.speaker = { name: "[erased]", title: "" };
        if (e.quote && (credited(e) || names(e.quote))) e.quote = "[erased on request]";
        touched = true;
      };
      const erased = (sources: { case_note_id?: string; attendee_id?: string }[], text: string) => sources.length > 0 && sources.every(ofNotes) && (names(text) || sources.some(credited));
      for (const n of doc.nodes) {
        n.evidence.forEach(scrub);
        if (erased(n.evidence, n.text)) {
          n.text = "[erased on request]";
          touched = true;
        }
      }
      const walk = (v: unknown) => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (!v || typeof v !== "object") return;
        const o = v as { sources?: Parameters<typeof scrub>[0][]; text?: string; name?: string };
        if (Array.isArray(o.sources)) {
          const was = o.sources.map((x) => ({ ...x }));
          o.sources.forEach(scrub);
          for (const k of ["text", "name"] as const) {
            if (typeof o[k] === "string" && o[k] && erased(was, o[k]!)) {
              o[k] = "[erased on request]";
              touched = true;
            }
          }
        }
        Object.values(o).forEach(walk);
      };
      walk(doc.power);
      walk(doc.plan);
      walk(doc.people);
      if (touched) this.dealCases.save(c.id, doc, "user");
    }
  }

  /**
   * The change log keeps the before and after of every person written to a case (src/case-routes.ts). Those that name the erased person, by name or by an
   * address they were listed with, lose the name, email and role: the row stays, saying only that it was erased.
   */
  private scrubAttendeeLog(ownerId: string, workspace: string, name: string, emails: Set<string>) {
    const rows = this.db.prepare("SELECT id, before_json, after_json FROM change_log WHERE user_id = ? AND workspace = ? AND op LIKE 'case_attendee_%'").all(ownerId, workspace) as { id: string; before_json: string; after_json: string }[];
    const hit = (json: string) => {
      try {
        const v = JSON.parse(json) as { name?: unknown; email?: unknown } | null;
        return Boolean(v && typeof v === "object" && ((typeof v.name === "string" && normalise(v.name) === name) || (typeof v.email === "string" && emails.has(v.email.toLowerCase()))));
      } catch {
        return false;
      }
    };
    for (const r of rows) {
      const b = hit(r.before_json);
      const a = hit(r.after_json);
      if (b || a) this.db.prepare("UPDATE change_log SET before_json = ?, after_json = ? WHERE id = ?").run(b ? JSON.stringify({ erased: true }) : r.before_json, a ? JSON.stringify({ erased: true }) : r.after_json, r.id);
    }
  }

  /** The audit rows of one owner, newest first. */
  list(ownerId: string): ErasureRow[] {
    return this.db.prepare("SELECT * FROM erasure_log WHERE owner_id = ? ORDER BY at DESC, rowid DESC").all(ownerId) as ErasureRow[];
  }

  exportFor(ownerId: string) {
    return this.db.prepare("SELECT * FROM erasure_log WHERE owner_id = ? ORDER BY at").all(ownerId);
  }
  deleteFor(ownerId: string) {
    this.db.prepare("DELETE FROM erasure_log WHERE owner_id = ?").run(ownerId);
  }
  countFor(ownerId: string): { erasure_log: number } {
    return { erasure_log: Number((this.db.prepare("SELECT COUNT(*) AS n FROM erasure_log WHERE owner_id = ?").get(ownerId) as { n: number }).n) };
  }
}
