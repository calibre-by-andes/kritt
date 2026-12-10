/**
 * Voices in one meeting. The speech service labels each distinct voice with an anonymous id (spk_0, spk_1, ...). The id is valid
 * inside one meeting only. The seller may give a voice a first name and a side (our side or client). Nothing about the voice
 * itself is kept: no features, no gender, no tone. The side of a line is resolved here, in one place, so the live screen, talk
 * share and the business-case evidence agree:
 *   mic channel = the seller, always;
 *   a voice the seller named beats the model's vote, and the vote beats the default;
 *   the default for a voice is the client;
 *   a call-audio line with no voice id stays the client.
 * Only a client-side voice's words can confirm a business-case item (see docs/WORKSHOP-MODE-DESIGN.md).
 */
import type { DatabaseSync } from "node:sqlite";
import { HttpError } from "./store.ts";
import { makeMatcher, type AttendeeLike } from "./case-attendees.ts";

export type VoiceSide = "seller" | "client";
export type Voice = { name: string; side: VoiceSide | "" };
export type Voices = Record<string, Voice>;
/** What the station keeps per line: the model's own label for it, the voice id and the channel. */
export type VoiceSeg = { speaker: "seller" | "client"; ms: number; spk?: string; channel?: string };

export const VOICE_SCHEMA = `
CREATE TABLE IF NOT EXISTS meeting_voices (
  board_id TEXT NOT NULL,
  spk TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  side TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (board_id, spk)
);
`;

export const isVoice = (speaker: unknown): speaker is string => typeof speaker === "string" && /^spk_\d{1,3}$/.test(speaker);
/** spk_0 is "Speaker 1" on screen. */
export const voiceLabel = (spk: string) => `Speaker ${Number(spk.slice(4)) + 1}`;
export const isSide = (v: unknown): v is VoiceSide => v === "seller" || v === "client";

/** A first name: letters, marks, digits, spaces, dots, hyphens and apostrophes only, at most 40 characters. */
export function cleanVoiceName(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.replace(/[^\p{L}\p{M}\p{N} .'’-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40);
}

export class VoiceStore {
  constructor(private db: DatabaseSync) {}

  get(boardId: string): Voices {
    const out: Voices = {};
    for (const r of this.db.prepare("SELECT spk, name, side FROM meeting_voices WHERE board_id = ?").all(boardId) as { spk: string; name: string; side: string }[]) {
      if (isVoice(r.spk)) out[r.spk] = { name: r.name, side: isSide(r.side) ? r.side : "" };
    }
    return out;
  }

  /** The newest change, so a cache over the sides can tell when it is stale. */
  stamp(boardId: string): string {
    return String((this.db.prepare("SELECT MAX(updated_at) AS t FROM meeting_voices WHERE board_id = ?").get(boardId) as { t: string | null }).t ?? "");
  }

  /** Set a voice's name and side. A voice with neither is removed. Throws 400 on a bad id, side or name. */
  set(boardId: string, input: { spk: unknown; name?: unknown; side?: unknown }): Voices {
    if (!isVoice(input.spk)) throw new HttpError(400, "Not a voice id.");
    if (input.side !== undefined && input.side !== "" && !isSide(input.side)) throw new HttpError(400, "Side must be seller or client.");
    if (input.name !== undefined && typeof input.name !== "string") throw new HttpError(400, "Name must be text.");
    const was = this.get(boardId)[input.spk];
    const name = input.name === undefined ? (was?.name ?? "") : cleanVoiceName(input.name);
    const side = input.side === undefined ? (was?.side ?? "") : (input.side as VoiceSide | "");
    if (!name && !side) this.db.prepare("DELETE FROM meeting_voices WHERE board_id = ? AND spk = ?").run(boardId, input.spk);
    else
      this.db
        .prepare("INSERT INTO meeting_voices (board_id, spk, name, side, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(board_id, spk) DO UPDATE SET name = excluded.name, side = excluded.side, updated_at = excluded.updated_at")
        .run(boardId, input.spk, name, side, new Date().toISOString());
    return this.get(boardId);
  }

  exportFor(ownerId: string) {
    return this.db.prepare("SELECT v.board_id, v.spk, v.name, v.side FROM meeting_voices v JOIN boards b ON b.id = v.board_id WHERE b.owner_id = ? ORDER BY v.board_id, v.spk").all(ownerId);
  }
}

/**
 * The side of every voice the station has heard. Named beats vote beats default (client). The vote is the majority, by
 * milliseconds, of the model's per-line labels for that voice. A tie goes to the client on the call audio, and (as it always
 * has) to the seller on one-recorder audio.
 */
export function voiceSides(segs: Record<string, VoiceSeg>, named: Voices = {}): Map<string, VoiceSide> {
  const votes = new Map<string, { seller: number; client: number; tab: boolean }>();
  for (const seg of Object.values(segs)) {
    if (!seg.spk || seg.channel === "mic") continue;
    const v = votes.get(seg.spk) ?? { seller: 0, client: 0, tab: false };
    v[seg.speaker] += seg.ms;
    v.tab = v.tab || seg.channel === "tab";
    votes.set(seg.spk, v);
  }
  const out = new Map<string, VoiceSide>();
  for (const [spk, v] of votes) out.set(spk, v.seller > v.client || (v.seller === v.client && !v.tab) ? "seller" : "client");
  for (const [spk, voice] of Object.entries(named)) if (voice.side) out.set(spk, voice.side);
  return out;
}

/** The side of one line given the sides of the voices. Mic is the seller. A line with no voice id keeps its own label (the call audio is the client). */
export function lineSide(seg: { speaker: string; channel?: string }, sides: ReadonlyMap<string, VoiceSide>): VoiceSide {
  if (seg.channel === "mic" || seg.speaker === "seller" || isTypedNote(seg)) return "seller";
  if (isVoice(seg.speaker)) return sides.get(seg.speaker) ?? "client";
  return "client";
}

/** For the evidence of a case: stored lines, the seller's names and the station's labels, to a side for every line. */
export function lineSider(named: Voices, stationSegs: Record<string, VoiceSeg> | null | undefined): (seg: { speaker: string; channel?: string }) => VoiceSide {
  const sides = voiceSides(stationSegs ?? {}, named);
  return (seg) => lineSide(seg, sides);
}

/** What to call a line's speaker for a client: the name the seller gave the voice, else "Speaker N". */
export const voiceName = (spk: string, named: Voices): string => named[spk]?.name || voiceLabel(spk);

/**
 * Stored lines of one meeting as sides, for the evidence a business case reads. `split` says the transcript tells seller from client:
 * some line is the seller by label, mic channel or the seller's own naming, and some line is on the client side. Without a split any
 * line may be ours, so its quotes support a hypothesis and never a confirmation. A voice the seller put on our side is a seller line.
 */
export function sidedLines(store: { voices: VoiceStore; station(boardId: string): unknown; caseNotes?: { forBoard(boardId: string): (AttendeeLike & { id?: string })[] } }, boardId: string, segs: { speaker: string; channel?: string; text?: string }[], who?: (speaker: string) => string) {
  const named = store.voices.get(boardId);
  const state = store.station(boardId) as { segs?: Record<string, VoiceSeg> } | null;
  const sideOf = lineSider(named, state?.segs);
  const attendees = store.caseNotes?.forBoard(boardId) ?? [];
  // The attendees are indexed once and each speaker label is looked up once per call, however many lines it spoke.
  // Only people who are on a side can speak for one: an attendee whose side is not set is not matched at all.
  const match = makeMatcher(attendees.filter((a) => a.side !== "unknown"), { usWins: true });
  const bySpeaker = new Map<string, ReturnType<typeof match>>();
  const attendeeOf = (speaker: string) => {
    if (!bySpeaker.has(speaker)) bySpeaker.set(speaker, who ? match(who(speaker)) : null);
    return bySpeaker.get(speaker)!;
  };
  const sides = segs.map((s) => {
    // A typed note is our side's statement. Only a sentence the note box wrote down as said by a client attendee (the attendee is in the speaker, written
    // when the note was typed by a person in a meeting) counts as a client line, and only while that person is still on the client side.
    if (isTypedNote(s)) {
      const aid = typedAttendeeId(s.speaker);
      return aid && attendees.some((a) => a.id === aid && a.side === "client") ? ("client" as const) : ("seller" as const);
    }
    const side = sideOf(s);
    // Who is who: a speaker matched to an attendee takes that attendee's side, unless the seller set it (the mic, a labelled seller line, a voice named with a side).
    // An attendee match decides only that line. It never tells our side from theirs for the meeting: the split below rests on the seller's own marks alone.
    const explicit = s.channel === "mic" || s.speaker === "seller" || (isVoice(s.speaker) && Boolean(named[s.speaker]?.side));
    const a = explicit ? null : attendeeOf(s.speaker);
    if (!a || a.side === "unknown") return side;
    return a.side === "us" ? ("seller" as const) : ("client" as const);
  });
  const sellerSure = segs.some((s) => s.channel === "mic" || s.speaker === "seller" || (isVoice(s.speaker) && named[s.speaker]?.side === "seller"));
  return { sides, named, split: sellerSure && sides.some((x, i) => x === "client" && !isTypedNote(segs[i])) };
}

/**
 * A line a person typed into a meeting's transcript (src/case-notes.ts). It is told by its channel. Only the note module writes channel "typed" (addTypedLines); Store.addSegments, the one door for lines from outside, refuses that channel
 * and any speaker that starts with "note:", so an imported or spoken line cannot be one. The speaker is `note:<note id>`, or `note:<note id>:<attendee id>` for a sentence attributed to a client attendee.
 */
export const isTypedNote = (seg: { speaker?: unknown; channel?: unknown }): boolean => seg.channel === "typed" && typeof seg.speaker === "string" && /^note:[A-Za-z0-9_-]{1,64}(?::[A-Za-z0-9_-]{1,64})?$/.test(seg.speaker);
export const typedNoteId = (speaker: string) => speaker.split(":")[1] ?? "";
export const typedAttendeeId = (speaker: string): string | null => speaker.split(":")[2] ?? null;
