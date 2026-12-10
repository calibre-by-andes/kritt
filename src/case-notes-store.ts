/**
 * Notes added to a deal case, and who was in each meeting (docs: owner feedback 2026-11-25).
 *
 *   case_notes      one row per note: the raw text, who added it, what it was (text, .ics or .eml), what the model made of it and what it
 *                   added to the case. The facts it placed carry its id as evidence (`case_note_id`), so deleting the note can take them out.
 *   case_attendees  the people on a meeting: name, email, organisation, role and side (client, us or unknown). A row belongs to one
 *                   meeting (a board) or, with no board, to the case as a whole. A person is one row per place; the same email twice updates it.
 *
 * Every read goes through the deal case: the caller has already passed the space rule (DealCaseStore.may) for that case, and these tables
 * hold no row that is reachable without its case id. Nothing here talks to Twenty: see the seam `syncAttendeesToCrm` in src/case-notes.ts.
 */
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";
import { HttpError } from "./store.ts";

export const NOTES_SCHEMA = `
CREATE TABLE IF NOT EXISTS case_notes (
  id TEXT PRIMARY KEY,
  deal_case_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  board_id TEXT,
  author_user_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  by_bot TEXT,
  filename TEXT,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  classification TEXT NOT NULL,
  added_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS case_notes_deal ON case_notes(deal_case_id);
CREATE TABLE IF NOT EXISTS case_attendees (
  id TEXT PRIMARY KEY,
  deal_case_id TEXT NOT NULL,
  board_id TEXT,
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  org TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  side TEXT NOT NULL DEFAULT 'unknown',
  origin TEXT NOT NULL,
  note_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS case_attendees_deal ON case_attendees(deal_case_id);
CREATE INDEX IF NOT EXISTS case_attendees_board ON case_attendees(board_id);
`;

export const NOTE_KINDS = ["text", "ics", "eml"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export const NOTE_CLASSES = ["facts", "attendees", "both", "nothing"] as const;
export type NoteClass = (typeof NOTE_CLASSES)[number];
export const SIDES = ["client", "us", "unknown"] as const;
export type AttendeeSide = (typeof SIDES)[number];
export const ORIGINS = ["invite", "note", "manual"] as const;
export type AttendeeOrigin = (typeof ORIGINS)[number];

/** One line of what a note added, for the answer and for the Notes list. */
export type AddedItem = { what: "tree" | "unplaced" | "beside" | "person" | "attendee"; kind: string; text: string; state: string; existing: boolean };
export type NoteRow = { id: string; deal_case_id: string; workspace: string; board_id: string | null; author_user_id: string; author_name: string; by_bot: string | null; filename: string | null; kind: NoteKind; text: string; classification: NoteClass; added: AddedItem[]; created_at: string };
export type Attendee = { id: string; deal_case_id: string; board_id: string | null; name: string; email: string; org: string; role: string; side: AttendeeSide; origin: AttendeeOrigin; note_id: string | null; created_at: string; updated_at: string };
export type AttendeeInput = { name: unknown; email?: unknown; org?: unknown; role?: unknown; side?: unknown };

const now = () => new Date().toISOString();
/** The most people one case holds. */
export const MAX_ATTENDEES = 300;
/** A LIKE pattern for the typed lines of a note (speaker `note:<id>` or `note:<id>:<attendee>`), with the id's _ and % taken literally. Use with ESCAPE '\\'. */
export const likeNote = (noteId: string) => `note:${noteId.replace(/[\\%_]/g, "\\$&")}:%`;
const clean = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : "");
export const isSide = (v: unknown): v is AttendeeSide => v === "client" || v === "us" || v === "unknown";
const EMAIL = /^[^\s@<>"',;]{1,64}@[^\s@<>"',;]{1,190}\.[^\s@<>"',;]{2,24}$/;

/** A person as the store keeps them. A name is required; a bad email is dropped (never stored half-right). */
export function cleanAttendee(i: AttendeeInput): Pick<Attendee, "name" | "email" | "org" | "role" | "side"> {
  const name = clean(i.name, 120);
  if (!name) throw new HttpError(400, "A person needs a name.");
  let email = clean(i.email, 254).toLowerCase();
  while (email.endsWith(".")) email = email.slice(0, -1);
  if (i.side !== undefined && i.side !== "" && !isSide(i.side)) throw new HttpError(400, "Side is client, us or unknown.");
  return { name, email: EMAIL.test(email) ? email : "", org: clean(i.org, 120), role: clean(i.role, 160), side: isSide(i.side) ? i.side : "unknown" };
}

/** Lower case, accents and punctuation removed, so "Anna  Berg" and "anna berg" match. Same rule as nameKey in web/case-tabs.js. */
const keys = new Map<string, string>();
export const nameKey = (n: string): string => {
  const s = String(n || "");
  let k = keys.get(s);
  if (k === undefined) {
    k = s.normalize("NFD").replace(/\p{M}+/gu, "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    // Bounded: a roster of hundreds of people on dozens of meetings asks for the same few hundred names again and again.
    if (keys.size >= 20_000) keys.clear();
    keys.set(s, k);
  }
  return k;
};

/** The people of one meeting: the meeting's own first, then the case-level ones; one row per person (address, else name key). A row that says "us" anywhere wins on side. */
function mergeForBoard(rows: Attendee[]): Attendee[] {
  const out: Attendee[] = [];
  const byKey = new Map<string, Attendee>();
  const ordered = [...rows].sort((a, b) => Number(a.board_id === null) - Number(b.board_id === null));
  for (const a of ordered) {
    const nk = nameKey(a.name);
    const keys = [a.email ? `e:${a.email}` : "", nk ? `n:${nk}` : ""].filter(Boolean);
    const hit = keys.map((k) => byKey.get(k)).find(Boolean);
    if (hit) {
      if (a.side === "us" && hit.side !== "us") hit.side = "us";
      continue;
    }
    const row = { ...a };
    keys.forEach((k) => byKey.set(k, row));
    out.push(row);
  }
  return out;
}

/** What each meeting sees (see effectiveRoster). */
export type Roster = { byBoard: Map<string | null, Attendee[]> };

const toNote = (r: Record<string, unknown>): NoteRow => ({
  id: String(r.id), deal_case_id: String(r.deal_case_id), workspace: String(r.workspace), board_id: r.board_id ? String(r.board_id) : null,
  author_user_id: String(r.author_user_id), author_name: String(r.author_name), by_bot: r.by_bot ? String(r.by_bot) : null, filename: r.filename ? String(r.filename) : null,
  kind: (NOTE_KINDS as readonly string[]).includes(String(r.kind)) ? (r.kind as NoteKind) : "text", text: String(r.text),
  classification: (NOTE_CLASSES as readonly string[]).includes(String(r.classification)) ? (r.classification as NoteClass) : "nothing",
  added: (() => { try { return JSON.parse(String(r.added_json)) as AddedItem[]; } catch { return []; } })(), created_at: String(r.created_at),
});
const toAttendee = (r: Record<string, unknown>): Attendee => ({
  id: String(r.id), deal_case_id: String(r.deal_case_id), board_id: r.board_id ? String(r.board_id) : null, name: String(r.name), email: String(r.email ?? ""), org: String(r.org ?? ""), role: String(r.role ?? ""),
  side: isSide(r.side) ? r.side : "unknown", origin: (ORIGINS as readonly string[]).includes(String(r.origin)) ? (r.origin as AttendeeOrigin) : "manual", note_id: r.note_id ? String(r.note_id) : null, created_at: String(r.created_at), updated_at: String(r.updated_at),
});

export class CaseNoteStore {
  constructor(private db: DatabaseSync) {}

  // ---- notes ----

  addNote(i: { deal_case_id: string; workspace: string; board_id: string | null; author_user_id: string; author_name: string; by_bot: string | null; filename: string | null; kind: NoteKind; text: string; classification: NoteClass; added: AddedItem[] }, id = nid("cn")): NoteRow {
    this.db
      .prepare("INSERT INTO case_notes (id, deal_case_id, workspace, board_id, author_user_id, author_name, by_bot, filename, kind, text, classification, added_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, i.deal_case_id, i.workspace, i.board_id, i.author_user_id, i.author_name, i.by_bot, i.filename, i.kind, i.text, i.classification, JSON.stringify(i.added), now());
    return this.note(i.deal_case_id, id)!;
  }

  /** What the note turned out to be and what it added, written once the reading is done (the row is inserted first, so a failure can clean up after it). */
  finishNote(id: string, classification: NoteClass, added: AddedItem[]) {
    this.db.prepare("UPDATE case_notes SET classification = ?, added_json = ? WHERE id = ?").run(classification, JSON.stringify(added), id);
  }

  /** The notes typed into one meeting. */
  notesOfBoard(boardId: string): NoteRow[] {
    return (this.db.prepare("SELECT * FROM case_notes WHERE board_id = ?").all(boardId) as Record<string, unknown>[]).map(toNote);
  }

  /** A note of this deal case, or null. The case id is part of the question, so a note of another case is never found. */
  note(dealCaseId: string, id: string): NoteRow | null {
    const r = this.db.prepare("SELECT * FROM case_notes WHERE deal_case_id = ? AND id = ?").get(dealCaseId, id) as Record<string, unknown> | undefined;
    return r ? toNote(r) : null;
  }

  /** A note by id alone: for the transcript, which names a typed line by its note. The caller already holds a board the space rule let it read. */
  byId(id: string): NoteRow | null {
    const r = this.db.prepare("SELECT * FROM case_notes WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? toNote(r) : null;
  }

  setAdded(id: string, added: AddedItem[]) {
    this.db.prepare("UPDATE case_notes SET added_json = ? WHERE id = ?").run(JSON.stringify(added), id);
  }

  notes(dealCaseId: string): NoteRow[] {
    return (this.db.prepare("SELECT * FROM case_notes WHERE deal_case_id = ? ORDER BY created_at DESC, rowid DESC").all(dealCaseId) as Record<string, unknown>[]).map(toNote);
  }

  deleteNote(dealCaseId: string, id: string) {
    this.db.prepare("DELETE FROM case_attendees WHERE deal_case_id = ? AND note_id = ?").run(dealCaseId, id);
    this.db.prepare("DELETE FROM case_notes WHERE deal_case_id = ? AND id = ?").run(dealCaseId, id);
  }

  // ---- attendees ----

  attendees(dealCaseId: string): Attendee[] {
    return (this.db.prepare("SELECT * FROM case_attendees WHERE deal_case_id = ? ORDER BY created_at, rowid").all(dealCaseId) as Record<string, unknown>[]).map(toAttendee);
  }

  attendee(dealCaseId: string, id: string): Attendee | null {
    const r = this.db.prepare("SELECT * FROM case_attendees WHERE deal_case_id = ? AND id = ?").get(dealCaseId, id) as Record<string, unknown> | undefined;
    return r ? toAttendee(r) : null;
  }

  /**
   * Who was in one meeting: the people set on that meeting, plus the case-level people (they are on the deal, so they may be in any meeting).
   * A person on the meeting beats the same person (email, else name) at case level. Reads by board id alone: the board names its own case.
   */
  forBoard(boardId: string): Attendee[] {
    const rows = (this.db
      .prepare("SELECT a.* FROM case_attendees a WHERE a.board_id = ? OR (a.board_id IS NULL AND a.deal_case_id = (SELECT deal_case_id FROM boards WHERE id = ?)) ORDER BY (a.board_id IS NULL), a.created_at, a.rowid")
      .all(boardId, boardId) as Record<string, unknown>[]).map(toAttendee);
    return mergeForBoard(rows);
  }

  /** Adds one person, or updates the one already there. See upsertMany. */
  upsert(dealCaseId: string, boardId: string | null, input: AttendeeInput, origin: AttendeeOrigin, noteId: string | null = null): { row: Attendee; created: boolean } {
    const { rows, created } = this.upsertMany(dealCaseId, boardId, [input], origin, noteId);
    return { row: rows[0], created: created.has(rows[0].id) };
  }

  /**
   * Adds people, or updates the ones already there (same place, same email, else same name). The list is read once, not once per person.
   * The people of the whole case are matched, case-level and every meeting alike:
   *  - what a person set by hand ("manual"), a hand-set "unknown" included, is never overwritten by a text;
   *  - `proven` is the side an address proves (our own domain, the deal's company domain) and wins over what a text says;
   *  - `fallback` is a default for a NEW row only and never changes one that exists;
   *  - a person who is "us" anywhere on the case (by domain or by hand) is never created as, or turned into, the client.
   */
  upsertMany(dealCaseId: string, boardId: string | null, inputs: AttendeeInput[], origin: AttendeeOrigin, noteId: string | null = null, proven: (email: string) => AttendeeSide = () => "unknown", fallback: (email: string) => AttendeeSide = () => "unknown"): { rows: Attendee[]; created: Set<string>; checks: string[] } {
    const all = this.attendees(dealCaseId);
    const here = all.filter((a) => a.board_id === boardId);
    const byEmail = new Map(here.filter((a) => a.email).map((a) => [a.email, a]));
    const byName = new Map(here.filter((a) => nameKey(a.name)).map((a) => [nameKey(a.name), a]));
    const elsewhere = (email: string, nk: string) => all.filter((a) => a.board_id !== boardId && ((email && a.email === email) || (nk && nameKey(a.name) === nk)));
    const rows: Attendee[] = [];
    const created = new Set<string>();
    const checks: string[] = [];
    const insert = this.db.prepare("INSERT INTO case_attendees (id, deal_case_id, board_id, name, email, org, role, side, origin, note_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    // A row somebody else's note touched is no longer exactly as its first note made it, so that note no longer owns it.
    const update = this.db.prepare("UPDATE case_attendees SET name = ?, email = ?, org = ?, role = ?, side = ?, note_id = NULL, updated_at = ? WHERE id = ?");
    this.db.exec("SAVEPOINT upsert_people");
    try {
      for (const input of inputs.slice(0, 100)) {
        const p = cleanAttendee(input);
        const nk = nameKey(p.name);
        // The same name is the same person only when the two do not both have an address: two people with one name in an invite stay two.
        const sameName = nk ? byName.get(nk) : undefined;
        const found = (p.email ? byEmail.get(p.email) : undefined) ?? (sameName && (!p.email || !sameName.email) ? sameName : undefined);
        const t = now();
        const usElsewhere = elsewhere(p.email, nk).some((a) => a.side === "us");
        const domain = p.email ? proven(p.email) : "unknown";
        if (found) {
          const manualKeeps = found.origin === "manual" && origin !== "manual";
          // A hand-set client is not turned around by an address: the address is not attached, and the person is asked to look.
          if (manualKeeps && found.side === "client" && domain === "us") {
            checks.push(`${found.name} is marked Client by hand but the invite shows an address on our own domain. Check their side.`);
            rows.push(found);
            continue;
          }
          const email = manualKeeps ? found.email || p.email : p.email || found.email;
          let side: AttendeeSide;
          if (manualKeeps) side = found.side;
          else if (domain !== "unknown") side = domain;
          else if (found.side === "us") side = "us";
          else side = p.side === "unknown" ? found.side : p.side;
          if (side === "client" && (usElsewhere || found.side === "us") && !manualKeeps) side = "us";
          const next = manualKeeps ? { name: found.name, email, org: found.org || p.org, role: found.role || p.role } : { name: p.name, email, org: p.org || found.org, role: p.role || found.role };
          update.run(next.name, next.email, next.org, next.role, side, t, found.id);
          const row = { ...found, ...next, side, updated_at: t };
          if (next.email) byEmail.set(next.email, row);
          if (nameKey(row.name)) byName.set(nameKey(row.name), row);
          rows.push(row);
          continue;
        }
        const handClient = domain === "us" ? elsewhere(p.email, nk).find((a) => a.origin === "manual" && a.side === "client") : undefined;
        if (handClient) {
          checks.push(`${handClient.name} is marked Client by hand but the invite shows an address on our own domain. Check their side.`);
          continue;
        }
        let side: AttendeeSide = domain !== "unknown" ? domain : p.side !== "unknown" ? p.side : p.email ? fallback(p.email) : "unknown";
        if (side === "client" && usElsewhere) side = "us";
        if (all.length + created.size >= MAX_ATTENDEES) throw new HttpError(400, `A case holds at most ${MAX_ATTENDEES} people.`);
        const id = nid("at");
        insert.run(id, dealCaseId, boardId, p.name, p.email, p.org, p.role, side, origin, noteId, t, t);
        const row: Attendee = { id, deal_case_id: dealCaseId, board_id: boardId, name: p.name, email: p.email, org: p.org, role: p.role, side, origin, note_id: noteId, created_at: t, updated_at: t };
        if (p.email) byEmail.set(p.email, row);
        if (nk) byName.set(nk, row);
        rows.push(row);
        created.add(id);
      }
      this.db.exec("RELEASE upsert_people");
    } catch (error) {
      this.db.exec("ROLLBACK TO upsert_people");
      this.db.exec("RELEASE upsert_people");
      throw error;
    }
    return { rows, created, checks };
  }

  /** A role (and organisation) a note states for someone who has none yet. Never overwrites, never changes who set the person. */
  fillRole(dealCaseId: string, id: string, role: string, org: string): Attendee {
    const was = this.attendee(dealCaseId, id);
    if (!was) throw new HttpError(404, "That person is not on this case.");
    this.db.prepare("UPDATE case_attendees SET role = ?, org = ?, updated_at = ? WHERE id = ?").run(was.role || clean(role, 160), was.org || clean(org, 120), now(), id);
    return this.attendee(dealCaseId, id)!;
  }

  /** The seller's own edit of one person. Becomes theirs ("manual") so a later invite never overwrites it. */
  update(dealCaseId: string, id: string, patch: { name?: unknown; email?: unknown; org?: unknown; role?: unknown; side?: unknown }): Attendee {
    const was = this.attendee(dealCaseId, id);
    if (!was) throw new HttpError(404, "That person is not on this case.");
    const p = cleanAttendee({ name: patch.name ?? was.name, email: patch.email ?? was.email, org: patch.org ?? was.org, role: patch.role ?? was.role, side: patch.side ?? was.side });
    this.db.prepare("UPDATE case_attendees SET name = ?, email = ?, org = ?, role = ?, side = ?, origin = 'manual', note_id = NULL, updated_at = ? WHERE id = ?").run(p.name, p.email, p.org, p.role, p.side, now(), id);
    return this.attendee(dealCaseId, id)!;
  }

  remove(dealCaseId: string, id: string) {
    if (!this.attendee(dealCaseId, id)) throw new HttpError(404, "That person is not on this case.");
    this.db.prepare("DELETE FROM case_attendees WHERE deal_case_id = ? AND id = ?").run(dealCaseId, id);
  }

  /** Moves a case-level person onto a meeting (or back), when the seller picks the meeting an invite belongs to. */
  moveTo(dealCaseId: string, ids: string[], boardId: string | null) {
    for (const id of ids) this.db.prepare("UPDATE case_attendees SET board_id = ?, updated_at = ? WHERE deal_case_id = ? AND id = ?").run(boardId, now(), dealCaseId, id);
  }

  // ---- user-wide: export, delete, counts. Only the cases this person owns. ----

  /** The notes of the cases this person owns, and every note they wrote on any case; the people of the cases they own. */
  exportFor(ownerId: string) {
    return {
      case_notes: this.db.prepare("SELECT n.* FROM case_notes n LEFT JOIN deal_cases c ON c.id = n.deal_case_id WHERE c.owner_id = ? OR n.author_user_id = ? ORDER BY n.created_at").all(ownerId, ownerId),
      case_attendees: this.db.prepare("SELECT a.* FROM case_attendees a JOIN deal_cases c ON c.id = a.deal_case_id WHERE c.owner_id = ? ORDER BY a.created_at").all(ownerId),
    };
  }

  /**
   * An account is deleted: the notes this person wrote on other people's cases stay with those cases, with no author. Their own cases go with them
   * (deleteForCase). Run before the cases are deleted, so only notes on cases of others are left to blank.
   */
  blankAuthor(userId: string) {
    this.db.prepare("UPDATE case_notes SET author_user_id = '', author_name = '', by_bot = NULL WHERE author_user_id = ? AND deal_case_id NOT IN (SELECT id FROM deal_cases WHERE owner_id = ?)").run(userId, userId);
  }

  /**
   * Erasure of a person on request: their people rows (name, email) on this owner's cases of the workspace, and the text of notes that name them
   * (and the lines those notes typed into meetings). Returns what it touched.
   */
  erasePerson(ownerId: string, workspace: string, name: string, normalise: (s: string) => string): { attendees: number; notes: number; emails: Set<string>; ids: Set<string> } {
    const cases = (this.db.prepare("SELECT id FROM deal_cases WHERE owner_id = ? AND workspace = ?").all(ownerId, workspace) as { id: string }[]).map((c) => c.id);
    let attendees = 0;
    let notes = 0;
    const emails = new Set<string>();
    const ids = new Set<string>();
    for (const id of cases) {
      const people = this.attendees(id);
      // The person by name, then everyone who shares an address with them (the same person spelt another way).
      for (const a of people) if (normalise(a.name) === name && a.email) emails.add(a.email);
      for (const a of people) {
        if (normalise(a.name) !== name && !(a.email && emails.has(a.email))) continue;
        this.db.prepare("DELETE FROM case_attendees WHERE id = ?").run(a.id);
        ids.add(a.id);
        attendees++;
      }
      for (const n of this.notes(id)) {
        // A note that names them, or that a typed line credits to them (its speaker is `note:<id>:<attendee id>`).
        const credited = (this.db.prepare("SELECT speaker FROM segments WHERE channel = 'typed' AND speaker LIKE ? ESCAPE '\\'").all(likeNote(n.id)) as { speaker: string }[]).some((r) => ids.has(r.speaker.split(":")[2] ?? ""));
        if (!credited && !normalise(n.text).includes(name)) continue;
        this.db.prepare("UPDATE case_notes SET text = '[erased on request]', added_json = '[]' WHERE id = ?").run(n.id);
        this.db.prepare("UPDATE segments SET text = '[erased on request]' WHERE channel = 'typed' AND (speaker = ? OR speaker LIKE ? ESCAPE '\\')").run(`note:${n.id}`, likeNote(n.id));
        notes++;
      }
    }
    return { attendees, notes, emails, ids };
  }

  deleteForCase(dealCaseId: string) {
    this.db.prepare("DELETE FROM case_attendees WHERE deal_case_id = ?").run(dealCaseId);
    this.db.prepare("DELETE FROM case_notes WHERE deal_case_id = ?").run(dealCaseId);
  }

  countFor(ownerId: string): { case_notes: number; case_attendees: number } {
    const one = (sql: string) => Number((this.db.prepare(sql).get(ownerId) as { n: number }).n);
    return {
      case_notes: one("SELECT COUNT(*) AS n FROM case_notes t JOIN deal_cases c ON c.id = t.deal_case_id WHERE c.owner_id = ?"),
      case_attendees: one("SELECT COUNT(*) AS n FROM case_attendees t JOIN deal_cases c ON c.id = t.deal_case_id WHERE c.owner_id = ?"),
    };
  }

  /**
   * Everyone on the case as each meeting sees them (and the case-level people as board null), every side: one read of the case's people, merged in memory.
   * A caller takes this before and after it changes people and revokes whoever stopped being the client (src/case-notes.ts mutatePeople).
   */
  effectiveRoster(dealCaseId: string): Roster {
    const boards = (this.db.prepare("SELECT id FROM boards WHERE deal_case_id = ?").all(dealCaseId) as { id: string }[]).map((b) => b.id);
    const all = this.attendees(dealCaseId);
    const caseLevel = all.filter((a) => a.board_id === null);
    const byBoard = new Map<string | null, Attendee[]>([[null, caseLevel]]);
    for (const b of boards) byBoard.set(b, mergeForBoard([...all.filter((a) => a.board_id === b), ...caseLevel]));
    return { byBoard };
  }

  /** The ids of a case's notes, for the spend of the case (the model calls of a note are logged under its id). */
  noteIds(dealCaseId: string): string[] {
    return (this.db.prepare("SELECT id FROM case_notes WHERE deal_case_id = ?").all(dealCaseId) as { id: string }[]).map((r) => r.id);
  }
}
