// The deal board, as pure functions: coverage across the meetings linked to one deal, the merged timeline of Kritt boards
// and Twenty notes, next-step parsing, and dates. No network and no database here. Everything takes plain data in.
import { CRM_TEXT } from "./i18n-crm.ts";
import { LANG_CODES } from "./i18n.ts";
import { TOPICS, type CheckStatus, type TopicId } from "./station.ts";

export type TopicState = "done" | "active" | "open";
const RANK: Record<CheckStatus, number> = { have: 2, ask: 1, missing: 0 };
const DAY = 86_400_000;

/** One Kritt board on a deal, reduced to what the deal views need. `checks` is keyed "topic.check". */
export type KrittMeeting = {
  kind: "kritt";
  board_id: string;
  name: string;
  date: string;
  held: boolean;
  /** A Twenty note from this board is registered in its workspace. */
  sent: boolean;
  length_min: number | null;
  planned_min: number | null;
  covered: TopicId[];
  checks: Record<string, { status: CheckStatus; note: string }>;
  next_step: string | null;
  questions: { topic: string; text: string }[];
};

/** One Twenty note on a deal that is not a Kritt board's own note (a backfilled recorded call, or a note typed in Twenty). */
export type NoteMeeting = {
  kind: "note";
  id: string;
  title: string;
  date: string;
  excerpt: string[];
  url: string;
  person_ids: string[];
  next_step: ParsedNext | null;
};

export type ParsedNext = { text: string; owner: string | null; by: string | null };

export const isoDay = (value: string | null | undefined) => (value || "").slice(0, 10);

/** The date of a Twenty note: the date Kritt put in the title or body, else the day Twenty created it. */
export function noteDate(title: string, markdown: string, createdAt: string): string {
  const fromTitle = title.match(/\((\d{4}-\d{2}-\d{2})\)\s*$/);
  if (fromTitle) return fromTitle[1];
  const recorded = markdown.match(/Recorded call, (\d{4}-\d{2}-\d{2})/);
  if (recorded) return recorded[1];
  const line = markdown.match(/^- [^:\n]{2,24}: (\d{4}-\d{2}-\d{2})\s*$/m);
  return line ? line[1] : isoDay(createdAt);
}

const plain = (line: string) =>
  line
    .replace(/^#+\s*/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/\*\*/g, "")
    .replace(/\\([#>*\-+])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/** The first lines of a note's text, without the title line and markdown marks. */
export function excerptOf(markdown: string, lines = 3, width = 220): string[] {
  const out: string[] = [];
  for (const raw of markdown.split(/\r?\n/)) {
    if (/^#\s/.test(raw)) continue;
    const line = plain(raw);
    if (!line) continue;
    out.push(line.length > width ? `${line.slice(0, width - 1)}…` : line);
    if (out.length >= lines) break;
  }
  return out;
}

/** The "Next step" line Kritt writes into a note (any board language): text, owner and date when present. */
export function parseNextStep(markdown: string): ParsedNext | null {
  const lines = markdown.split(/\r?\n/);
  const heads = new Set(LANG_CODES.map((l) => `## ${CRM_TEXT[l].next}`));
  const at = lines.findIndex((l) => heads.has(l.trim()));
  if (at < 0) return null;
  const raw = lines.slice(at + 1).find((l) => l.trim());
  if (!raw || !/^\s*[-*]\s/.test(raw)) return null;
  const parts = plain(raw).split(" | ");
  const text = parts[0]?.trim();
  if (!text) return null;
  let owner: string | null = null;
  let by: string | null = null;
  for (const p of parts.slice(1)) {
    for (const l of LANG_CODES) {
      const t = CRM_TEXT[l];
      if (p.startsWith(`${t.owner}: `)) owner = p.slice(t.owner.length + 2).trim() || null;
      else if (p.startsWith(`${t.by} `)) by = p.slice(t.by.length + 1).trim() || null;
    }
    if (!owner && !by && !/^[^:]{1,20}: /.test(p)) by = p.trim();
  }
  return { text, owner, by };
}

/** The first "Open questions" bullet Kritt writes into a note (any board language). */
export function parseOpenQuestion(markdown: string): string | null {
  const lines = markdown.split(/\r?\n/);
  const heads = new Set(LANG_CODES.map((l) => `## ${CRM_TEXT[l].questions}`));
  const at = lines.findIndex((l) => heads.has(l.trim()));
  if (at < 0) return null;
  for (const raw of lines.slice(at + 1)) {
    if (/^#{1,6}\s/.test(raw)) return null;
    if (/^\s*[-*]\s/.test(raw)) return plain(raw).slice(0, 240) || null;
  }
  return null;
}

export type CoverageCheck = { id: string; label: string; status: CheckStatus; note: string; meeting: { board_id: string; name: string; date: string } | null };
export type CoverageTopic = { id: TopicId; title: string; state: TopicState; have: number; total: number; checks: CoverageCheck[] };

/**
 * Coverage across every Kritt board on one deal. Each check takes its best status over all boards (have over ask over missing,
 * a later board winning a tie) and names the meeting that gave it. A topic is done when all its checks are have, active when any
 * check is have or ask, open otherwise. So a topic covered in any one meeting is done, and so is one covered in pieces across several.
 */
export function aggregateCoverage(meetings: KrittMeeting[]) {
  const ordered = [...meetings].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const topics: CoverageTopic[] = TOPICS.map((topic) => {
    const checks: CoverageCheck[] = topic.checks.map((check) => {
      const key = `${topic.id}.${check.id}`;
      let best: CoverageCheck = { id: check.id, label: check.label.en, status: "missing", note: "", meeting: null };
      for (const m of ordered) {
        const c = m.checks[key];
        if (!c || RANK[c.status] === 0 || RANK[c.status] < RANK[best.status]) continue;
        best = { ...best, status: c.status, note: c.note || (RANK[c.status] === RANK[best.status] ? best.note : ""), meeting: { board_id: m.board_id, name: m.name, date: m.date } };
      }
      return best;
    });
    const have = checks.filter((c) => c.status === "have").length;
    const state: TopicState = have === checks.length ? "done" : have + checks.filter((c) => c.status === "ask").length > 0 ? "active" : "open";
    return { id: topic.id, title: topic.title.en, state, have, total: checks.length, checks };
  });
  const gaps = topics.flatMap((t) => (t.state === "done" ? [] : t.checks.filter((c) => c.status !== "have").map((c) => ({ topic: t.id, topic_title: t.title, check: c.id, label: c.label, status: c.status }))));
  return { topics, covered: topics.filter((t) => t.state === "done").length, total: topics.length, gaps };
}

export type TimelineEntry = ((KrittMeeting & { topics_covered: { id: TopicId; title: string }[]; link: string; station: string }) | NoteMeeting) & { no: number };

/** Kritt boards and Twenty notes in one list, newest first, each numbered by its place in time (meeting 1 is the oldest). */
export function mergeTimeline(kritt: KrittMeeting[], notes: NoteMeeting[]): TimelineEntry[] {
  const all = [
    ...kritt.map((m) => ({ ...m, topics_covered: m.covered.map((id) => ({ id, title: TOPICS.find((t) => t.id === id)!.title.en })), link: `/#/b/${m.board_id}`, station: `/station?board=${encodeURIComponent(m.board_id)}` })),
    ...notes,
  ];
  const oldestFirst = all.map((e, i) => ({ e, i })).sort((a, b) => (a.e.date < b.e.date ? -1 : a.e.date > b.e.date ? 1 : a.e.kind === b.e.kind ? a.i - b.i : a.e.kind === "kritt" ? -1 : 1));
  return oldestFirst.map(({ e }, n) => ({ ...e, no: n + 1 }) as TimelineEntry).reverse();
}

/** The newest next step among Kritt boards and notes. A board wins a tie on the same day. */
export function pickNextStep(kritt: KrittMeeting[], notes: NoteMeeting[]) {
  const candidates = [
    ...kritt.filter((m) => m.next_step).map((m) => ({ text: m.next_step as string, owner: null as string | null, by: null as string | null, date: m.date, source: "kritt" as const, board_id: m.board_id, note_id: null as string | null })),
    ...notes.filter((n) => n.next_step).map((n) => ({ ...(n.next_step as ParsedNext), date: n.date, source: "note" as const, board_id: null as string | null, note_id: n.id })),
  ];
  candidates.sort((a, b) => (a.date === b.date ? (a.source === b.source ? 0 : a.source === "kritt" ? -1 : 1) : a.date < b.date ? 1 : -1));
  return candidates[0] ?? null;
}

/** Whole days from `date` (YYYY-MM-DD) to `today`; null when there is no date. Negative when the date is ahead. */
export function daysBetween(date: string | null, today: string): number | null {
  if (!date) return null;
  const a = Date.parse(`${date}T00:00:00Z`);
  const b = Date.parse(`${today}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / DAY) : null;
}

export const STALE_DAYS = 30;
/** Stale: the last meeting is more than 30 days ago, or there has been none. */
export const isStale = (lastMeeting: string | null, today: string) => {
  const d = daysBetween(lastMeeting, today);
  return d === null || d > STALE_DAYS;
};

/** The meeting date of a Kritt board: its first session's start, else the board's creation day. */
export function boardDate(sessions: { started_at: string | null; ended_at: string | null; created_at: string }[], boardCreated: string): string {
  const days = sessions.map((s) => isoDay(s.started_at || s.ended_at || s.created_at)).filter(Boolean).sort();
  return days[0] || isoDay(boardCreated);
}

export function boardMinutes(sessions: { started_at: string | null; ended_at: string | null }[]): number | null {
  let ms = 0;
  for (const s of sessions) if (s.started_at && s.ended_at) ms += Math.max(0, Date.parse(s.ended_at) - Date.parse(s.started_at));
  return ms > 0 ? Math.round(ms / 60000) : null;
}

export const TRIAGE_LIVE_DAYS = 60;
export const TRIAGE_DEAD_DAYS = 180;
export type TriageGuess = "live" | "stale" | "dead";
/** True only for a real calendar day written YYYY-MM-DD. */
export const isCalendarDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/**
 * Kritt's guess for one open deal. Live: a meeting or note within 60 days, or a next step dated today or later.
 * Stale: 61 to 180 days. Likely dead: over 180 days, or no meeting or note at all.
 */
export function triageGuess(lastActivity: string | null, today: string, nextStepDate: string | null): TriageGuess {
  if (nextStepDate && isCalendarDay(nextStepDate) && nextStepDate >= today) return "live";
  const age = daysBetween(lastActivity, today);
  if (age === null || age > TRIAGE_DEAD_DAYS) return "dead";
  return age <= TRIAGE_LIVE_DAYS ? "live" : "stale";
}

/** "214 days ago", "today", "yesterday", or "No meetings or notes". */
export function agoText(days: number | null): string {
  if (days === null) return "No meetings or notes";
  if (days === 0) return "today";
  if (days < 0) return `in ${-days} days`;
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** The stages the deal page offers. CUSTOMER stays; WON is the closed-won stage and LOST is offered only when a deal is already there. */
export const BOARD_STAGES = ["NEW", "SCREENING", "MEETING", "PROPOSAL", "CUSTOMER", "WON"];
/** Won and Lost are closed: they leave triage and sit in their own collapsed columns. CUSTOMER is not closed, it is just not triaged. */
export const isClosedStage = (stage: string | null | undefined) => stage === "WON" || stage === "LOST";
export const isTriageStage = (stage: string | null | undefined) => stage !== "CUSTOMER" && !isClosedStage(stage);

/**
 * How a deal's meetings relate to Twenty. A Kritt board counts as sent when a note it wrote is registered. Boards not held yet
 * (planned, nothing recorded) are neither sent nor unsent. Twenty notes the boards did not write are "notes" (Twenty-only).
 */
export function meetingCounts(kritt: { held: boolean; sent: boolean }[], notes: number) {
  const held = kritt.filter((m) => m.held);
  const sent = held.filter((m) => m.sent).length;
  return { total: kritt.length + notes, kritt: kritt.length, notes, held: held.length, sent, unsent: held.length - sent, unheld: kritt.length - held.length };
}
