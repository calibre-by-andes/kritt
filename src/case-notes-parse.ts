/**
 * Reads what a person drops on the note box: pasted text, or a .txt, .md, .ics or .eml file. Deterministic, no dependency, no model.
 * Everything here is data: nothing in the text is ever run, followed or sent anywhere. The size cap is the prep upload cap (src/prep.ts).
 * Every loop is one pass over the text and every list is capped, so a 60 KB input of commas, quotes, angle brackets or ATTENDEE lines costs milliseconds.
 *
 *   .ics  the first VEVENT: SUMMARY, DTSTART (as a day), DESCRIPTION, ORGANIZER and ATTENDEE (name and email; rooms and resources left out).
 *   .eml  the headers From, To, Cc, Subject, Date and the text part; a calendar part inside it is read as an .ics. Without one, the people on
 *         the thread count as an invite only when the subject reads like one.
 *   text  as it is. A pasted calendar (BEGIN:VCALENDAR) is read as an .ics.
 */
import { HttpError } from "./store.ts";
import { PREP_MAX_CHARS } from "./prep.ts";
import type { NoteKind } from "./case-notes-store.ts";

export const NOTE_MAX_CHARS = PREP_MAX_CHARS;
export const NOTE_FILE_TYPES = [".txt", ".md", ".ics", ".eml"] as const;
/** The most people one invite or one header is read for. */
export const MAX_PEOPLE = 100;
/** The longest header value that is read. */
export const MAX_HEADER = 4000;
const MAX_PARTS = 20;
/** The longest line of a note that is read. */
export const MAX_LINE = 2000;

export type InvitePerson = { name: string; email: string };
export type Invite = { summary: string; day: string | null; description: string; organizer: InvitePerson | null; attendees: InvitePerson[] };
export type ParsedNote = { kind: NoteKind; filename: string | null; /** The text the model reads for facts: the note, the description of an invite, the body of a mail. */ body: string; invite: Invite | null };

const clip = (v: string, n: number) => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim().slice(0, n);

/** Splits at commas that are outside double quotes, in one pass. */
export function splitAddresses(value: string, max = MAX_PEOPLE * 4): string[] {
  const out: string[] = [];
  let quoted = false;
  let from = 0;
  for (let i = 0; i < value.length && out.length < max; i++) {
    const c = value.charCodeAt(i);
    if (c === 34) quoted = !quoted;
    else if (c === 44 && !quoted) {
      out.push(value.slice(from, i));
      from = i + 1;
    }
  }
  if (out.length < max) out.push(value.slice(from));
  return out;
}

/** An address in one pass: exactly one "@", a local part and a dotted domain, no spaces or brackets. No pattern, so nothing can backtrack. */
export function cleanEmail(raw: string): string {
  let at = -1;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 64) {
      if (at >= 0) return "";
      at = i;
    } else if (c <= 32 || c === 60 || c === 62 || c === 34 || c === 39 || c === 44 || c === 59) return "";
  }
  let email = raw.toLowerCase();
  while (email.endsWith(".")) email = email.slice(0, -1);
  const local = at;
  const domain = email.length - at - 1;
  return at >= 1 && at <= 64 && domain >= 3 && domain <= 190 && email.indexOf(".", at) > at + 1 && local <= 64 ? email : "";
}
/** One part of an address header: "Anna Berg <anna@x.com>", "<a@b.com>", "a@b.com" or "Anna a@b.com". */
function parseAddress(part: string): InvitePerson | null {
  const text = part.trim();
  if (!text || text.length > 400) return null;
  const lt = text.indexOf("<");
  const gt = lt >= 0 ? text.indexOf(">", lt) : -1;
  if (lt >= 0 && gt > lt) {
    const email = cleanEmail(text.slice(lt + 1, gt).trim());
    if (!email) return null;
    return { name: clip(text.slice(0, lt).replace(/"/g, "").replace(/\s+/g, " "), 120) || nameFromEmail(email), email };
  }
  const words = text.split(" ").filter(Boolean);
  const k = words.findIndex((w) => w.includes("@"));
  if (k < 0) return null;
  const email = cleanEmail(words[k]);
  if (!email) return null;
  return { name: clip(words.filter((_, i) => i !== k).join(" ").replace(/"/g, ""), 120) || nameFromEmail(email), email };
}
/** The people of a header value: "Anna Berg <anna@x.com>, bob@y.com". At most MAX_PEOPLE, from at most MAX_HEADER characters. */
function addressList(value: string): InvitePerson[] {
  const out: InvitePerson[] = [];
  const seen = new Set<string>();
  for (const part of splitAddresses(value.slice(0, MAX_HEADER))) {
    if (out.length >= MAX_PEOPLE) break;
    const person = parseAddress(part);
    if (!person || seen.has(person.email)) continue;
    seen.add(person.email);
    out.push(person);
  }
  return out;
}
const nameFromEmail = (email: string) => email.split("@")[0].replace(/[._-]+/g, " ").replace(/\b\p{L}/gu, (c) => c.toUpperCase());

const unescapeIcs = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
const dayOf = (v: string): string | null => {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(v.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

/** The first event of a calendar. Returns null when the text holds no VEVENT. At most MAX_PEOPLE attendees are read. */
export function parseIcs(text: string): Invite | null {
  const unfolded = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "");
  const start = unfolded.indexOf("BEGIN:VEVENT");
  if (start < 0) return null;
  const end = unfolded.indexOf("END:VEVENT", start);
  const block = unfolded.slice(start, end < 0 ? undefined : end);
  const invite: Invite = { summary: "", day: null, description: "", organizer: null, attendees: [] };
  const seen = new Set<string>();
  for (const line of block.split("\n")) {
    const m = /^([A-Za-z-]{1,40})((?:;[^:]{0,500})?):(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1].toUpperCase();
    const params = m[2];
    const value = m[3];
    if (name === "SUMMARY" && !invite.summary) invite.summary = clip(unescapeIcs(value), 200);
    else if (name === "DTSTART" && !invite.day) invite.day = dayOf(value);
    else if (name === "DESCRIPTION" && !invite.description) invite.description = clip(unescapeIcs(value), NOTE_MAX_CHARS);
    else if (name === "ORGANIZER" || name === "ATTENDEE") {
      if (name === "ATTENDEE" && invite.attendees.length >= MAX_PEOPLE) continue;
      const param = (key: string) => new RegExp(`;${key}=("[^"]{0,200}"|[^;:]{0,200})`, "i").exec(params)?.[1]?.replace(/^"|"$/g, "") ?? "";
      const cutype = param("CUTYPE").toUpperCase();
      if (cutype === "RESOURCE" || cutype === "ROOM") continue;
      const email = cleanEmail(value.replace(/^mailto:/i, "").trim().slice(0, 254));
      if (!email) continue;
      const person = { name: clip(unescapeIcs(param("CN")).replace(/\s+/g, " "), 120) || nameFromEmail(email), email };
      if (name === "ORGANIZER") invite.organizer = person;
      else if (!seen.has(email)) {
        seen.add(email);
        invite.attendees.push(person);
      }
    }
  }
  if (invite.organizer && !seen.has(invite.organizer.email)) invite.attendees.unshift(invite.organizer);
  invite.attendees = invite.attendees.slice(0, MAX_PEOPLE);
  return invite;
}

// ---------- a mail ----------

function headersOf(raw: string): { headers: Map<string, string>; body: string } {
  const text = raw.replace(/\r\n?/g, "\n");
  const cut = text.indexOf("\n\n");
  const head = (cut < 0 ? text : text.slice(0, cut)).replace(/\n[ \t]+/g, " ");
  const headers = new Map<string, string>();
  for (const line of head.split("\n")) {
    const m = /^([A-Za-z-]{1,40}):\s*(.*)$/.exec(line);
    if (m && !headers.has(m[1].toLowerCase())) headers.set(m[1].toLowerCase(), m[2].slice(0, MAX_HEADER));
  }
  return { headers, body: cut < 0 ? "" : text.slice(cut + 2) };
}
function decode(body: string, encoding: string): string {
  const e = encoding.toLowerCase();
  if (e.includes("quoted-printable")) return Buffer.from(body.replace(/=\n/g, "").replace(/=([0-9A-F]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
  if (e.includes("base64")) return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  return body;
}

/** Markup as text, in one pass: tags and the content of style and script blocks are skipped. Angle brackets with no closing one are plain text. */
export function stripHtml(html: string): string {
  const lastGt = html.lastIndexOf(">");
  const low = html.toLowerCase();
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0 || lt > lastGt) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    const block = low.startsWith("<style", lt) ? "</style" : low.startsWith("<script", lt) ? "</script" : "";
    if (block) {
      const close = low.indexOf(block, lt);
      const gt = close < 0 ? -1 : html.indexOf(">", close);
      i = gt < 0 ? html.length : gt + 1;
      continue;
    }
    const gt = html.indexOf(">", lt);
    i = gt + 1;
    out += " ";
  }
  return out.replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

/** The text part and the calendar part of a mail, decoded. Multipart is split per boundary, at most MAX_PARTS parts, four levels deep. */
function partsOf(raw: string, depth = 0): { text: string; calendar: string } {
  const { headers, body } = headersOf(raw);
  const type = headers.get("content-type") ?? "text/plain";
  const boundary = /boundary="?([^";\s]{1,200})"?/i.exec(type)?.[1];
  if (boundary && depth < 4) {
    const out = { text: "", calendar: "" };
    for (const part of body.split(`--${boundary}`).slice(1, MAX_PARTS + 1)) {
      if (part.startsWith("--")) continue;
      const inner = partsOf(part.replace(/^\r?\n/, ""), depth + 1);
      out.text = out.text || inner.text;
      out.calendar = out.calendar || inner.calendar;
    }
    return out;
  }
  const decoded = decode(body, headers.get("content-transfer-encoding") ?? "");
  if (/text\/calendar/i.test(type)) return { text: "", calendar: decoded };
  if (/text\/html/i.test(type)) return { text: stripHtml(decoded), calendar: "" };
  return { text: decoded, calendar: /BEGIN:VCALENDAR/.test(decoded) ? decoded : "" };
}
const INVITE_SUBJECT = /\b(invit\w*|meeting|møte|call|agenda|teams|zoom|calendar|kalender|workshop)\b/i;

export function parseEml(raw: string): { body: string; invite: Invite | null } {
  const { headers } = headersOf(raw);
  const { text, calendar } = partsOf(raw);
  const subject = clip(headers.get("subject") ?? "", 200);
  const fromCal = calendar ? parseIcs(calendar) : null;
  if (fromCal) return { body: text.trim() || fromCal.description, invite: { ...fromCal, summary: fromCal.summary || subject } };
  const seen = new Set<string>();
  const people = [...addressList(headers.get("from") ?? ""), ...addressList(headers.get("to") ?? ""), ...addressList(headers.get("cc") ?? "")].filter((p) => (seen.has(p.email) ? false : (seen.add(p.email), true))).slice(0, MAX_PEOPLE);
  const sent = new Date(headers.get("date") ?? "");
  const day = Number.isNaN(sent.getTime()) ? null : sent.toISOString().slice(0, 10);
  const invite = people.length && INVITE_SUBJECT.test(subject) ? { summary: subject, day, description: "", organizer: null, attendees: people } : null;
  return { body: `${subject ? `Subject: ${subject}\n` : ""}${text.trim()}`.trim(), invite };
}

/** What the box got, as one parsed note. Throws 400 on a file type that is not allowed, an empty note or one over the cap. */
export function parseNote(input: { text?: unknown; filename?: unknown }): ParsedNote {
  const filename = typeof input.filename === "string" && input.filename ? input.filename.replace(/[\\/]/g, "/").split("/").pop()!.slice(0, 160) : null;
  if (filename && !NOTE_FILE_TYPES.some((ext) => filename.toLowerCase().endsWith(ext))) throw new HttpError(400, `Only ${NOTE_FILE_TYPES.join(", ")} files can be added to a case.`);
  if (typeof input.text !== "string") throw new HttpError(400, "Send the note as text.");
  if (input.text.length > NOTE_MAX_CHARS) throw new HttpError(413, `A note holds at most ${NOTE_MAX_CHARS.toLocaleString("en")} characters.`);
  // Before anything reads it: runs of spaces become one, and no line is longer than MAX_LINE characters.
  const text = input.text.replace(/\u0000/g, "").split("\n").map((l) => l.replace(/[ \t]{2,}/g, " ").slice(0, MAX_LINE)).join("\n").trim();
  if (!text) throw new HttpError(400, "The note is empty.");
  const ext = filename ? filename.toLowerCase().slice(filename.lastIndexOf(".")) : "";
  if (ext === ".eml") {
    const { body, invite } = parseEml(text);
    return { kind: "eml", filename, body, invite };
  }
  if (ext === ".ics" || /^\s*BEGIN:VCALENDAR/i.test(text)) {
    const invite = parseIcs(text);
    if (!invite && ext === ".ics") throw new HttpError(400, "That calendar file holds no event.");
    return { kind: "ics", filename, body: invite?.description ?? text, invite };
  }
  return { kind: "text", filename, body: text, invite: null };
}
