/**
 * "Add to case": a person types or drops something on a deal case and the model places it. One input, three kinds of content:
 *
 *   facts      what was said or learned, that no recorded meeting holds. Read with the SAME two steps the live listener uses (hear, then place,
 *              src/case-listener.ts) and laid on the case tree as a new version. Facts that fit nowhere wait in "heard, not placed".
 *   attendees  an invite (.ics, .eml or pasted text) or a list of who is on a meeting: name, email, organisation, role and side. Stored per meeting
 *              (src/case-notes-store.ts) and used by the listener, the upload reading, the voice naming and the confirm rule.
 *   both       an invite whose description holds facts, or a note that also says who was there.
 *
 * Provenance: each fact carries `case_note_id`, the person who added it and the day, shown as "Note · <name> · <date>". A note is our side's
 * statement, so it never confirms a client item. The one exception: a sentence typed by a signed-in person in the note box of a meeting that says
 * "<client attendee> said ..." is written down as that attendee's. It needs an attendee who is already on the client side BEFORE the note, and it is never
 * allowed for a bot, a file, an invite, a note on the case as a whole, or a note that itself adds or changes people.
 * A note added to a meeting also becomes typed lines in that meeting's transcript (channel "typed"), so a re-run reads it in order.
 * Deleting a note takes back the facts that came only from it (src/case-notes-drop.ts). A note never re-words an item the tree already holds.
 */
import { evidenceSource } from "./business-case-model.ts";
import { boardDate } from "./deals.ts";
import { domainOf, makeMatcher, outsideDomains, roleLines, sideFromDomain } from "./case-attendees.ts";
import { nameKey } from "./case-notes-store.ts";
import { mockClassify, normalizeClassified, type Classified, type ClassifyInput } from "./case-notes-model.ts";
import { dropNote, revokeAttendee, revokeOurSide } from "./case-notes-drop.ts";
import { parseNote, type ParsedNote } from "./case-notes-parse.ts";
import type { AddedItem, Attendee, AttendeeSide, NoteClass, NoteRow, Roster } from "./case-notes-store.ts";
import { fromLegacy, inBucket, repair, sameTree, type CaseTreeDoc } from "./case-tree.ts";
import { emptyBusinessCase } from "./business-case-model.ts";
import { claimCase, ctxOf, forgetLiveTree, listen, modelsForNote, newSession, noteLabel, refreshDerived, type ListenDeps, type ListenerModels, type NoteRef } from "./case-listener.ts";
import type { DealCaseRow } from "./deal-cases-store.ts";
import type { Line } from "./meeting-findings.ts";
import { transcriptLines } from "./meeting-findings.ts";
import { nid } from "./ids.ts";
import { HttpError } from "./store.ts";

export type Author = { userId: string; name: string; /** The bot's name when a bot added the note for the person. */ bot: string | null };
export type NoteContext = { author: Author; /** Our own email domains and the deal's company domain, for the side of an email address. With no own domain known, no side is read from an address. */ ownDomains: string[]; companyDomain: string | null; deal: string; company: string };
export type AddNoteInput = { text: unknown; filename?: unknown; board_id?: string | null };
export type NoteResult = {
  note: NoteRow;
  classification: NoteClass;
  added: AddedItem[];
  attendees: Attendee[];
  /** True when the case already held everything the note says. */
  unchanged: boolean;
  /** One calendar-matching meeting, when an invite was added at case level: the page offers to attach the people to it. */
  meeting_choice: { board_id: string; name: string; date: string } | null;
  version: number | null;
  /** Set when the people part of the note was ignored because the author is not the owner or a partner. */
  people_note: string | null;
  /** Lines to look at: a person marked Client by hand whom an invite puts on our own domain. The invite's address was not attached. */
  side_checks: string[];
  summary: string;
};

export const PEOPLE_NOT_ADDED = "People were not added: only the owner or a partner can set who was in the meeting.";

/** Seam for Twenty: a later change may create or link person records from the attendees. Nothing is sent to Twenty in this change. */
export async function syncAttendeesToCrm(_dc: DealCaseRow, _attendees: Attendee[]): Promise<void> {
  /* intentionally empty */
}

const today = (now?: () => Date) => (now?.() ?? new Date()).toISOString();
const clipText = (v: string, n: number) => v.replace(/\s+/g, " ").trim().slice(0, n);
const blankDoc = (): CaseTreeDoc => fromLegacy(emptyBusinessCase());
/** The tags the prompts wrap their data in: typed into a note they would end the data early, so they are taken out. Every gap is bounded, so the pattern cannot backtrack. */
const plain = (v: string) => v.replace(/<\s{0,8}\/?\s{0,8}(?:transcript|tree_outline|tree|items|meeting_so_far|attendees|input|known_people)\s{0,8}>/gi, " ");

/** A note's text as numbered lines the hear step can cite. Side unknown: nothing in a note can confirm. */
export function noteLines(text: string, ref: NoteRef): Line[] {
  const out: Line[] = [];
  for (const para of plain(text).split(/\n+/)) {
    const t = para.replace(/\s+/g, " ").trim();
    for (let i = 0; i < t.length && out.length < 400; i += 1500) {
      const chunk = t.slice(i, i + 1500).trim();
      if (chunk) out.push({ n: out.length + 1, side: "unknown", name: "", title: "", text: chunk, note: ref });
    }
  }
  return out;
}

/** Does a tree hold anything at all: an item, a person, or a power or plan answer? An empty one is not a version. */
function holdsAnything(doc: CaseTreeDoc): boolean {
  const leaves = [...Object.values(doc.power as unknown as Record<string, unknown>), ...Object.values(doc.plan as unknown as Record<string, unknown>)];
  return doc.nodes.length > 0 || doc.people.length > 0 || leaves.some((l) => (Array.isArray(l) ? l.length > 0 : Boolean((l as { text?: string }).text)));
}

/** What the model reads for the first step, from what the parser found. */
function classifyInput(parsed: ParsedNote, ctx: NoteContext): ClassifyInput {
  const inv = parsed.invite;
  const known = inv ? [...inv.attendees] : [];
  // Only the free body is read for facts. The title and the day of an invite travel beside it, never inside it.
  return { text: parsed.body, summary: inv?.summary ?? "", day: inv?.day ?? "", known, structured: Boolean(inv && known.length), deal: ctx.deal, company: ctx.company };
}

/**
 * The side an address proves. Our own domain is "us"; the deal's company domain is "client". With no own domain known nothing is read from an address (we
 * could not tell our colleagues from the client). Only the owner or a partner reaches this: the people part of anyone else's note is dropped before any
 * row is written. The single outside company of an invite is a default for a NEW row, and only while the deal's company domain is not known; it never
 * changes a row that exists.
 */
export function proof(ctx: Pick<NoteContext, "ownDomains" | "companyDomain">, emails: string[]): { proven: (email: string) => AttendeeSide; fallback: (email: string) => AttendeeSide } {
  if (!ctx.ownDomains.length) return { proven: () => "unknown", fallback: () => "unknown" };
  const outside = outsideDomains(emails, ctx.ownDomains);
  return {
    proven: (email) => sideFromDomain(email, ctx.ownDomains, ctx.companyDomain),
    fallback: (email) => (!ctx.companyDomain && outside.length === 1 && outside[0] === domainOf(email) ? "client" : "unknown"),
  };
}

// ---------- what a note added, as lines for the answer ----------

/** Items beside the tree (power, plan, people) that name this note among their sources. */
function besideItems(doc: CaseTreeDoc, noteId: string): { kind: string; text: string; id: string; state: string }[] {
  const out: { kind: string; text: string; id: string; state: string }[] = [];
  const walk = (v: unknown, kind: string) => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, kind));
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.sources) && (o.sources as { case_note_id?: string }[]).some((s) => s.case_note_id === noteId)) {
      const text = String(o.text ?? o.name ?? "");
      if (text) out.push({ kind, text: clipText(text, 120), id: String(o.id ?? ""), state: String(o.status ?? "hypothesis") });
    }
    Object.values(o).forEach((x) => walk(x, kind));
  };
  walk(doc.power, "power");
  walk(doc.plan, "plan");
  walk(doc.people, "person");
  return out;
}

export function addedBy(prev: CaseTreeDoc | null, doc: CaseTreeDoc, noteId: string): AddedItem[] {
  const was = new Map((prev?.nodes ?? []).map((n) => [n.id, n]));
  const items: AddedItem[] = [];
  for (const n of doc.nodes) {
    if (!n.evidence.some((e) => e.case_note_id === noteId)) continue;
    items.push({ what: inBucket(doc, n) ? "unplaced" : "tree", kind: n.kind, text: clipText(n.text, 120), state: n.state, existing: was.has(n.id) && !was.get(n.id)!.evidence.every((e) => e.case_note_id === noteId) });
  }
  const before = new Set(prev ? besideItems(prev, noteId).map((b) => b.id) : []);
  for (const b of besideItems(doc, noteId)) items.push({ what: "beside", kind: b.kind, text: b.text, state: b.state, existing: before.has(b.id) });
  return items.slice(0, 30);
}

export function summaryText(c: NoteClass, added: AddedItem[], people: number, unchanged: boolean): string {
  const facts = added.length;
  const unplaced = added.filter((a) => a.what === "unplaced").length;
  const parts: string[] = [];
  if (facts) parts.push(`${facts} item${facts === 1 ? "" : "s"} added to the case${unplaced ? `, ${unplaced} not placed yet` : ""}: ${added.slice(0, 3).map((a) => `"${a.text.slice(0, 60)}"`).join("; ")}${facts > 3 ? "; and more" : ""}`);
  if (people) parts.push(`${people} ${people === 1 ? "person" : "people"} added to the meeting`);
  if (parts.length) return `${parts.join(". ")}.`;
  return c === "nothing" ? "Nothing in the note belongs in the case." : unchanged ? "Nothing new: the case already holds what the note says." : "Nothing could be placed.";
}

// ---------- adding ----------

export type NoteOpts = {
  read: boolean;
  /** The attendee the person says the note is from (the "Said by" choice). The whole note is that person's statement. */
  said_by?: string | null;
  /** The owner or a partner of the workspace: the only authors whose text can make anyone the client. */
  mayCreditClient: boolean;
};

/**
 * Reads and stores one note. `read` false leaves the tree alone: a running meeting reads its typed line through its own listener tick (no race
 * with it) and records the result with `setAdded`. The caller has passed the space and role checks for this case.
 * The note row is written first and finished at the end; people are written only after the reading succeeded, so a failure leaves no side changed, and
 * the typed line and the row it wrote are taken back, so a retry starts clean.
 *
 * Who said a typed note is never read from its words. A person chooses it in the note box (`said_by`); the server checks that the attendee is on this case
 * and this meeting, reads the stored side when the note is read, and only the owner or a partner may choose a client attendee. Everything else is our side.
 */
export async function addNote(deps: ListenDeps & { now?: () => Date }, dc: DealCaseRow, input: AddNoteInput, ctx: NoteContext, opts: NoteOpts): Promise<NoteResult> {
  const store = deps.ai.store;
  const parsed = parseNote(input);
  let boardId: string | null = null;
  if (input.board_id) {
    if (!store.dealCases.boardIds(dc.id).includes(input.board_id)) throw new HttpError(404, "That meeting is not on this case.");
    boardId = input.board_id;
  }
  let saidBy: Attendee | null = null;
  if (opts.said_by) {
    if (!boardId) throw new HttpError(400, "Said by belongs to a note on a meeting.");
    // Who a note is from is the owner's or a partner's call, for any attendee of any side. Everyone else's notes, and every bot's, are our side.
    if (ctx.author.bot || !opts.mayCreditClient) throw new HttpError(403, "Only the owner or a partner of the workspace can say who a note is from.");
    if (parsed.kind !== "text" || parsed.filename) throw new HttpError(400, "A file or an invite cannot be said by a person.");
    const row = store.caseNotes.attendee(dc.id, opts.said_by);
    if (!row || !(row.board_id === boardId || row.board_id === null)) throw new HttpError(404, "That person is not on this meeting.");
    saidBy = row;
  }
  const noteId = nid("cn");
  const at = today(deps.now);
  const ref: NoteRef = { id: noteId, author: ctx.author.bot ?? ctx.author.name, at };
  const models: ListenerModels = modelsForNote(deps, ctx.author.userId, dc.workspace, noteId);

  // 1. What is it? A model failure (a spent budget) stops here: nothing has been stored yet.
  const cin = classifyInput(parsed, ctx);
  const raw = await (models.classify ?? (async (i: ClassifyInput) => mockClassify(i)))(cin);
  const classified: Classified = normalizeClassified(raw, cin);
  const { proven: facts, fallback } = proof(ctx, classified.attendees.flatMap((a) => (a.email ? [a.email] : [])));
  classified.attendees = classified.attendees.map((a) => {
    const s = a.email ? facts(a.email) : "unknown";
    return { ...a, side: s !== "unknown" ? s : a.side };
  });
  // "Kari Holm is CFO" gives an attendee her role; it is not a fact about the case. Matched by name, to the people of this input and the case's own.
  const known = store.caseNotes.attendees(dc.id);
  const roles = roleLines(classified.facts, [...classified.attendees, ...known]);
  const roleFor: { id: string; role: string; org: string }[] = [];
  for (const f of roles.found) {
    const mine = classified.attendees.find((a) => a === (f.person as unknown));
    if (mine) Object.assign(mine, { role: mine.role || f.role, org: mine.org || f.org });
    else if ((f.person as Attendee).id && opts.mayCreditClient) roleFor.push({ id: (f.person as Attendee).id, role: f.role, org: f.org });
  }
  classified.facts = roles.rest;
  // Who was in a meeting is the owner's and a partner's business. For anyone else the people part of a note is ignored entirely: no rows, no roles filled.
  const peopleIgnored = !opts.mayCreditClient && (classified.attendees.length > 0 || roles.found.length > 0);
  if (!opts.mayCreditClient) {
    classified.attendees = [];
    roleFor.length = 0;
  }
  const wantsFacts = classified.facts.trim().length > 0;
  const kind: NoteClass = classified.attendees.length + roleFor.length > 0 ? (wantsFacts ? "both" : "attendees") : wantsFacts ? "facts" : "nothing";
  if (saidBy && (classified.attendees.length > 0 || roleFor.length > 0)) throw new HttpError(400, "Put the people in one note and what was said in another.");

  store.caseNotes.addNote({ deal_case_id: dc.id, workspace: dc.workspace, board_id: boardId, author_user_id: ctx.author.userId, author_name: ctx.author.name, by_bot: ctx.author.bot, filename: parsed.filename, kind: parsed.kind, text: String(input.text).slice(0, 60_000), classification: kind, added: [] }, noteId);
  let version: number | null = null;
  try {
    // 2. Facts: one typed line in the meeting's transcript (the whole note, one statement), or a standalone read onto the saved tree.
    let added: AddedItem[] = [];
    let unchanged = !wantsFacts;
    const proper = classified.facts.replace(/[ \t]+/g, " ").trim();
    let typed = 0;
    if (wantsFacts && boardId) typed = store.addTypedLines(ctx.author.userId, boardId, noteId, [{ text: plain(proper).slice(0, 4000), attendee: saidBy?.id ?? null }]).length;
    if (wantsFacts && opts.read) {
      const release = claimCase(dc.id);
      try {
        const latest = store.dealCases.latest(dc.id);
        const prev = latest?.tree ?? null;
        const doc: CaseTreeDoc = prev ? structuredClone(prev) : blankDoc();
        const s = newSession(doc);
        if (boardId) {
          const lines = transcriptLines(store, ctx.author.userId, boardId);
          const first = typed ? lines.at(-typed) : undefined;
          s.through = first ? first.n - 1 : lines.length;
          await listen(models, s, lines, ctxOf(deps, ctx.author.userId, boardId));
        } else {
          const lines = noteLines(proper, ref);
          const date = at.slice(0, 10);
          const label = noteLabel(ref);
          await listen(models, s, lines, { board_id: `note:${noteId}`, date, label, speaker_split: false, evidence: evidenceSource("meeting", label, date, lines.map((l) => l.text), [], false), note: ref, attendees: store.caseNotes.attendees(dc.id) });
        }
        refreshDerived(repair(doc));
        added = addedBy(prev, doc, noteId);
        unchanged = Boolean(prev && sameTree(prev, doc)) || (!prev && !holdsAnything(doc));
        if (!unchanged) version = store.dealCases.save(dc.id, doc, "user").version;
      } finally {
        release();
      }
    }

    // 3. Who? Only now that the reading went through. Stored on the meeting the note was added from; at case level they are the case's people, and one
    // meeting on the invite's day is offered.
    // A note with no people part writes no rows and runs nothing.
    const checks: string[] = [];
    const people: Attendee[] = classified.attendees.length + roleFor.length === 0 ? [] : mutatePeople(deps, dc, () => {
      const made = store.caseNotes.upsertMany(dc.id, boardId, classified.attendees, parsed.kind === "text" ? "note" : "invite", noteId, facts, fallback);
      checks.push(...made.checks);
      return [...roleFor.map((r) => store.caseNotes.fillRole(dc.id, r.id, r.role, r.org)), ...made.rows];
    });
    if (people.length) await syncAttendeesToCrm(dc, people);
    let choice: NoteResult["meeting_choice"] = null;
    if (people.length && !boardId && parsed.invite?.day) {
      const same = store.dealCases.boardIds(dc.id).flatMap((id) => {
        const b = store.boardFor(ctx.author.userId, id);
        return b && boardDate(store.meetingFacts(id).sessions, b.created_at) === parsed.invite!.day ? [{ board_id: id, name: b.opportunity_name, date: parsed.invite!.day! }] : [];
      });
      if (same.length === 1) choice = same[0];
    }

    const attendeeItems: AddedItem[] = people.map((p) => ({ what: "attendee" as const, kind: p.side, text: `${p.name}${p.role ? `, ${p.role}` : ""}`, state: p.side, existing: false }));
    store.caseNotes.finishNote(noteId, kind, [...added, ...attendeeItems]);
    const people_note = peopleIgnored ? PEOPLE_NOT_ADDED : null;
    return { note: store.caseNotes.note(dc.id, noteId)!, classification: kind, added, attendees: people, unchanged, meeting_choice: choice, version, people_note, side_checks: checks, summary: `${summaryText(kind, added, people.length, unchanged)}${people_note ? ` ${people_note}` : ""}${checks.length ? ` ${checks.join(" ")}` : ""}` };
  } catch (error) {
    // Take back what this note wrote, so a retry does not double it: the typed line, the note, and the facts a saved version already holds.
    try {
      const texts = store.typedTexts(noteId);
      store.deleteTypedLine(noteId);
      store.caseNotes.deleteNote(dc.id, noteId);
      if (version !== null) takeBackVersion(deps, dc, noteId, boardId, texts);
    } catch {
      /* the first error is the one to report */
    }
    throw error;
  }
}

/** The people step failed after the facts were saved as a new version: save the version again without them. */
function takeBackVersion(deps: ListenDeps, dc: DealCaseRow, noteId: string, boardId: string | null, texts: string[]) {
  const store = deps.ai.store;
  let release: (() => void) | null = null;
  try {
    release = claimCase(dc.id);
  } catch {
    /* another reading has started: it starts from the saved tree, which this save replaces */
  }
  try {
    const latest = store.dealCases.latest(dc.id);
    if (!latest) return;
    const doc = dropNote(structuredClone(latest.tree), noteId, { boardId, texts });
    refreshDerived(doc);
    if (!sameTree(latest.tree, doc)) store.dealCases.save(dc.id, doc, "user");
  } finally {
    release?.();
  }
}

/** Who is the client on each meeting before a change. A case-level row is on every meeting through the merged roster, so only meetings are listed. */
export type Snapshot = { clients: { id: string; name: string; email: string; board: string }[] };

export function snapshotClients(deps: ListenDeps, dc: DealCaseRow): Snapshot {
  const clients: Snapshot["clients"] = [];
  for (const [board, people] of deps.ai.store.caseNotes.effectiveRoster(dc.id).byBoard) {
    if (board === null) continue;
    for (const a of people) if (a.side === "client") clients.push({ id: a.id, name: a.name, email: a.email, board });
  }
  return { clients };
}

type Gone = { id: string; name: string; board: string };

/**
 * Who was the client's on a meeting before and no longer is, by person (address, else name key), not by row: a duplicate removed while the person stays the
 * client changes nothing. One set of keys is built from the roster after the change, so this costs the same however many people and meetings there are.
 * Only what a note was credited to them (by id) is revoked from this list. What a colleague said aloud is revokeOurSide's.
 */
export function goneClients(after: Roster, before: Snapshot): Gone[] {
  const isClient = new Set<string>();
  for (const [board, people] of after.byBoard) {
    if (board === null) continue;
    for (const a of people) {
      if (a.side !== "client") continue;
      isClient.add(`${board}|${a.id}`);
      if (a.email) isClient.add(`${board}|e:${a.email}`);
      if (nameKey(a.name)) isClient.add(`${board}|n:${nameKey(a.name)}`);
    }
  }
  return before.clients.filter((c) => ![`${c.board}|${c.id}`, c.email ? `${c.board}|e:${c.email}` : "", nameKey(c.name) ? `${c.board}|n:${nameKey(c.name)}` : ""].some((k) => k && isClient.has(k))).map((c) => ({ id: c.id, name: c.name, board: c.board }));
}
const applyGone = (doc: CaseTreeDoc, gone: Gone[]) => gone.forEach((g) => revokeAttendee(doc, { id: g.id }, { boardId: g.board }));

/** Is this speaker, on this meeting, somebody on our side? The meeting's own matcher over its roster as it is now (what a re-run would use), built when first asked. */
function ourSide(roster: Roster): (boardId: string, speaker: string) => boolean {
  const matchers = new Map<string, (name: string) => Attendee | null>();
  return (boardId, speaker) => {
    let match = matchers.get(boardId);
    if (!match) {
      match = makeMatcher((roster.byBoard.get(boardId) ?? []).filter((a) => a.side !== "unknown"), { usWins: true });
      matchers.set(boardId, match);
    }
    return match(speaker)?.side === "us";
  };
}

/**
 * Changes people with the case held, and takes the confirmations of whoever must not confirm any more, by any path. Two rules, both worked out from the roster
 * as it is after the change, never from what the change was:
 *  - a note credited to a client who stopped being the client's on a meeting (a side changed, removed, moved away) loses its confirmation there, by id;
 *  - a line said aloud on a meeting by a speaker who now resolves to someone on our side cannot confirm, whatever the person was before or however they got there.
 * The change, the revoke and the new tree version are one savepoint: a failure anywhere leaves nothing changed. Callers that write no rows must not call this.
 */
export function mutatePeople<T>(deps: ListenDeps, dc: DealCaseRow, change: () => T): T {
  const store = deps.ai.store;
  const release = claimCase(dc.id);
  let open = false;
  try {
    store.database.exec("SAVEPOINT people_change");
    open = true;
    const before = snapshotClients(deps, dc);
    const out = change();
    const after = store.caseNotes.effectiveRoster(dc.id);
    const gone = goneClients(after, before);
    const anyUs = [...after.byBoard.values()].some((list) => list.some((a) => a.side === "us"));
    const prev = gone.length || anyUs ? store.dealCases.latest(dc.id)?.tree : null;
    if (prev) {
      const doc = structuredClone(prev);
      applyGone(doc, gone);
      if (anyUs) revokeOurSide(doc, ourSide(after));
      refreshDerived(doc);
      if (!sameTree(prev, doc)) store.dealCases.save(dc.id, doc, "user");
    }
    store.database.exec("RELEASE people_change");
    return out;
  } catch (error) {
    if (open) {
      store.database.exec("ROLLBACK TO people_change");
      store.database.exec("RELEASE people_change");
    }
    throw error;
  } finally {
    release();
  }
}

// ---------- deleting ----------

/** Removes a note: its facts (a new version when the tree changes), its typed lines, the people it created and the note itself. */
export function removeNote(deps: ListenDeps, dc: DealCaseRow, note: NoteRow): { version: number | null } {
  const store = deps.ai.store;
  const release = claimCase(dc.id);
  let open = false;
  try {
    store.database.exec("SAVEPOINT note_delete");
    open = true;
    let version: number | null = null;
    const prev = store.dealCases.latest(dc.id)?.tree ?? null;
    const texts = store.typedTexts(note.id);
    const made = store.caseNotes.attendees(dc.id).some((a) => a.note_id === note.id);
    const before = made ? snapshotClients(deps, dc) : null;
    store.deleteTypedLine(note.id);
    store.caseNotes.deleteNote(dc.id, note.id);
    if (prev) {
      const doc = dropNote(structuredClone(prev), note.id, { boardId: note.board_id, texts });
      // The people this note created go with it: what was confirmed on their word is recomputed too.
      if (before) applyGone(doc, goneClients(store.caseNotes.effectiveRoster(dc.id), before));
      refreshDerived(doc);
      if (!sameTree(prev, doc)) version = store.dealCases.save(dc.id, doc, "user").version;
    }
    store.database.exec("RELEASE note_delete");
    // A running meeting's in-memory tree starts over from the saved one.
    if (note.board_id) forgetLiveTree(note.board_id);
    return { version };
  } catch (error) {
    if (open) {
      store.database.exec("ROLLBACK TO note_delete");
      store.database.exec("RELEASE note_delete");
    }
    throw error;
  } finally {
    release();
  }
}
