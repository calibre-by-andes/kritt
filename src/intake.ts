// Transcript intake, pure parsing. Pasted or uploaded text (plain, "Name: text", Teams, Zoom, Otter, Fireflies, WebVTT, SRT)
// becomes lines with an optional speaker and an optional start time. Nothing here logs or stores transcript text.
import { createHash } from "node:crypto";

export const INTAKE_MAX_CHARS = 300_000;
/** The station pass loop reads 40 lines a pass for at most 200 passes, so a board takes at most this many lines. */
export const INTAKE_MAX_LINES = 6000;

export type IntakeLine = { speaker: string | null; text: string; start_ms: number | null };
export type IntakeFormat = "vtt" | "srt" | "labelled" | "headed" | "plain";
export type IntakeSpeaker = { label: string; lines: number; sample: string };
export type Parsed = { format: IntakeFormat; lines: IntakeLine[]; speakers: IntakeSpeaker[]; has_speakers: boolean; duration_ms: number | null };

const TIME = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?`;

/** "h:mm:ss", "mm:ss" or "hh:mm:ss.mmm" to milliseconds. */
export function clockMs(value: string): number {
  const parts = value.replace(",", ".").split(":").map(Number);
  const secs = parts.reduce((acc, p) => acc * 60 + p, 0);
  return Math.round(secs * 1000);
}

/** The text with a stable fingerprint: case, spacing and timestamps do not change it, so a second paste of the same meeting matches. */
export function textHash(text: string): string {
  const norm = text
    .toLowerCase()
    .replace(new RegExp(TIME, "g"), " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return createHash("sha256").update(norm).digest("hex");
}

const NAME = /^[\p{L}][\p{L}\p{M}'’.\-]*(?:\s+[\p{L}\p{N}][\p{L}\p{M}\p{N}'’.\-()]*){0,4}$/u;
/** A speaker label: a short name, not a sentence. */
const isLabel = (s: string) => s.length >= 1 && s.length <= 40 && NAME.test(s.trim()) && !/^(note|notes|summary|agenda|action|actions|date|time|topic|subject|title|location|attendees|participants|transcript|re|fw|fwd|http|https|ps|nb)$/i.test(s.trim());

const cleanText = (s: string) => s.replace(/<\/?[a-z][^>]*>/gi, "").replace(/\s+/g, " ").trim();

function fromCues(text: string): IntakeLine[] {
  const lines: IntakeLine[] = [];
  const blocks = text.replace(/^﻿/, "").split(/\r?\n\r?\n+/);
  const cue = new RegExp(`^(${TIME})\\s*-->\\s*(${TIME})`);
  for (const block of blocks) {
    const rows = block.split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
    const at = rows.findIndex((r) => cue.test(r));
    if (at < 0) continue;
    const start = clockMs(rows[at].match(cue)![1]);
    let body = rows.slice(at + 1).join(" ");
    let speaker: string | null = null;
    const voice = body.match(/^<v(?:\.[^\s>]*)?\s+([^>]+)>/i);
    if (voice) speaker = voice[1].trim();
    body = cleanText(body);
    if (!speaker) {
      const m = body.match(/^([^:]{1,40}):\s+(.+)$/);
      if (m && isLabel(m[1])) {
        speaker = m[1].trim();
        body = m[2];
      }
    }
    if (body) lines.push({ speaker, text: body, start_ms: start });
  }
  return lines;
}

/** "[00:01:02] Name: text", "00:01:02 Name: text", "Name (00:01:02): text" or "Name: text". Returns null when under half the lines fit. */
function fromLabelled(rows: string[]): IntakeLine[] | null {
  const a = new RegExp(`^\\[?(${TIME})\\]?\\s+([^:]{1,40}?):\\s+(.+)$`);
  const b = new RegExp(`^([^:(\\[]{1,40}?)\\s*[(\\[](${TIME})[)\\]]:?\\s+(.+)$`);
  const c = /^([^:]{1,40}?):\s+(.+)$/;
  const out: IntakeLine[] = [];
  let fit = 0;
  for (const row of rows) {
    let m = row.match(a);
    if (m && isLabel(m[2])) {
      out.push({ speaker: m[2].trim(), text: m[3], start_ms: clockMs(m[1]) });
      fit++;
      continue;
    }
    m = row.match(b);
    if (m && isLabel(m[1])) {
      out.push({ speaker: m[1].trim(), text: m[3], start_ms: clockMs(m[2]) });
      fit++;
      continue;
    }
    m = row.match(c);
    if (m && isLabel(m[1])) {
      out.push({ speaker: m[1].trim(), text: m[2], start_ms: null });
      fit++;
      continue;
    }
    // A line that fits none is a continuation of the previous speaker, or loose text.
    const last = out.at(-1);
    if (last && last.speaker !== null) last.text += ` ${row}`;
    else out.push({ speaker: null, text: row, start_ms: null });
  }
  return fit >= Math.max(2, Math.ceil(rows.length * 0.2)) || (fit >= 1 && fit === rows.length) ? out : null;
}

/** Otter, Teams and Fireflies headers: "Name  0:03", "Name (0:03)", "0:03 Name", "[0:03] Name", then the words on the next lines. */
function fromHeaded(rows: string[]): IntakeLine[] | null {
  const heads = [
    new RegExp(`^(.{1,40}?)\\s{1,}(${TIME})$`),
    new RegExp(`^(.{1,40}?)\\s*[(\\[](${TIME})[)\\]]$`),
    new RegExp(`^\\[?(${TIME})\\]?\\s+(.{1,40})$`),
    new RegExp(`^(${TIME})\\s*[/|-]\\s*(.{1,40})$`),
  ];
  const head = (row: string): { speaker: string; start: number } | null => {
    for (let i = 0; i < heads.length; i++) {
      const m = row.match(heads[i]);
      if (!m) continue;
      const [speaker, time] = i < 2 ? [m[1], m[2]] : [m[2], m[1]];
      if (isLabel(speaker.trim()) || /^(speaker|guest)\s*\d*$/i.test(speaker.trim())) return { speaker: speaker.trim(), start: clockMs(time) };
    }
    return null;
  };
  const out: IntakeLine[] = [];
  let cur: IntakeLine | null = null;
  let headers = 0;
  for (const row of rows) {
    const h = head(row);
    if (h) {
      headers++;
      cur = { speaker: h.speaker, text: "", start_ms: h.start };
      out.push(cur);
    } else if (cur) cur.text += `${cur.text ? " " : ""}${row}`;
    else out.push({ speaker: null, text: row, start_ms: null });
  }
  return headers >= 2 ? out.filter((l) => l.text) : null;
}

/** Plain paragraphs: one line per row, long rows cut at sentence ends. */
function fromPlain(rows: string[]): IntakeLine[] {
  const out: IntakeLine[] = [];
  for (const row of rows) {
    if (row.length <= 700) {
      out.push({ speaker: null, text: row, start_ms: null });
      continue;
    }
    let cur = "";
    for (const s of row.split(/(?<=[.!?])\s+/)) {
      if (cur && cur.length + s.length > 600) {
        out.push({ speaker: null, text: cur, start_ms: null });
        cur = "";
      }
      cur += `${cur ? " " : ""}${s}`;
    }
    if (cur) out.push({ speaker: null, text: cur, start_ms: null });
  }
  return out;
}

/** Same speaker twice in a row becomes one line, so a long monologue is not hundreds of station inputs. */
function joined(lines: IntakeLine[]): IntakeLine[] {
  const out: IntakeLine[] = [];
  for (const l of lines) {
    const last = out.at(-1);
    if (last && last.speaker !== null && last.speaker === l.speaker && last.text.length + l.text.length < 1500) last.text += ` ${l.text}`;
    else out.push({ ...l });
  }
  return out;
}

export function parseIntake(raw: string): Parsed {
  const text = raw.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  let format: IntakeFormat = "plain";
  let lines: IntakeLine[] | null = null;
  const head = text.trimStart().slice(0, 12);
  if (/^WEBVTT/i.test(head)) {
    lines = fromCues(text);
    format = "vtt";
  } else if (new RegExp(`^\\d+\\s*\\n${TIME}\\s*-->`, "m").test(text.slice(0, 400))) {
    lines = fromCues(text);
    format = "srt";
  }
  const body = text.split("\n").map((r) => r.trim()).filter(Boolean);
  if (!lines || !lines.length) {
    const headed = fromHeaded(body);
    const labelled = headed ? null : fromLabelled(body);
    if (headed) [lines, format] = [headed, "headed"];
    else if (labelled) [lines, format] = [labelled, "labelled"];
    else [lines, format] = [fromPlain(body), "plain"];
  }
  const merged = joined(lines.filter((l) => l.text.trim()).map((l) => ({ ...l, text: l.text.trim() })));
  const counts = new Map<string, IntakeSpeaker>();
  for (const l of merged) {
    if (!l.speaker) continue;
    const s = counts.get(l.speaker) ?? { label: l.speaker, lines: 0, sample: l.text.slice(0, 90) };
    s.lines++;
    counts.set(l.speaker, s);
  }
  const times = merged.map((l) => l.start_ms).filter((n): n is number => n !== null);
  return { format, lines: merged, speakers: [...counts.values()], has_speakers: counts.size > 0, duration_ms: times.length ? Math.max(...times) + 5000 : null };
}

/** Segments for the pipeline. Lines of a labelled speaker keep that label (or "seller"); loose lines belong to the first client voice. */
export function toSegments(parsed: Parsed, roles: Record<string, { role: "seller" | "client"; name?: string }>): { speaker: string; text: string; start_ms: number | null }[] {
  const clients = new Map<string, string>();
  const idFor = (label: string) => {
    const r = roles[label];
    if (r?.role === "seller") return "seller";
    if (!clients.has(label)) clients.set(label, r?.name?.trim() || label);
    return clients.get(label)!;
  };
  return parsed.lines.map((l) => ({ speaker: l.speaker ? idFor(l.speaker) : "client-1", text: l.text.slice(0, 2000), start_ms: l.start_ms }));
}
