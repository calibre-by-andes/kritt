// The CRM side of Kritt, as pure functions: the note Twenty receives and the stage and deal fields to go with it.
// Nothing here calls the network. Transcript words go in only when attachTranscript is true.
import { crmUpdate, meetingSummary } from "./crm-shape.ts";
import type { CrmFields } from "./crm-fields.ts";
import { isStage, parseAmount } from "./crm-twenty.ts";
import { CRM_TEXT } from "./i18n-crm.ts";
import { displayLang } from "./i18n.ts";
import type { stationView } from "./station.ts";
import type { Store } from "./store.ts";

type Bundle = ReturnType<Store["bundle"]>;
type View = ReturnType<typeof stationView>;

export type PersonInput = { name: string; role?: string; email?: string | null; speaker?: string };

/** Kritt's suggestion from topic coverage, mapped to Twenty's default pipeline (NEW, SCREENING, MEETING, PROPOSAL, CUSTOMER). */
export const STAGE_FOR: Record<string, string | null> = { no_meeting_yet: null, discovery: "MEETING", qualified: "MEETING", proposal: "PROPOSAL" };
export const DEFAULT_STAGES = ["NEW", "SCREENING", "MEETING", "PROPOSAL", "CUSTOMER"];
export const validStage = (v: unknown): v is string => isStage(v);

const clip = (v: string, n: number) => (v.length <= n ? v : `${v.slice(0, n - 1)}…`);
const md = (v: string) => v.replace(/\r?\n+/g, " ").replace(/^([#>*\-+])/, "\\$1").trim();

/** The client speakers heard in a session: distinct non-seller ids with line counts and a first line to help the seller recognise them. */
export function clientSpeakers(bundle: Bundle, sessionId: string | null) {
  const seen = new Map<string, { speaker: string; lines: number; sample: string }>();
  for (const s of bundle.segments) {
    if (sessionId && s.session_id !== sessionId) continue;
    if (s.speaker === "seller" || s.channel === "typed") continue;
    const row = seen.get(s.speaker) ?? { speaker: s.speaker, lines: 0, sample: clip(s.text.replace(/\s+/g, " ").trim(), 90) };
    row.lines += 1;
    seen.set(s.speaker, row);
  }
  return [...seen.values()];
}

export function sessionDate(session: Bundle["sessions"][number] | undefined): string {
  return (session?.started_at || session?.ended_at || session?.created_at || new Date().toISOString()).slice(0, 10);
}

export type Draft = {
  stage: { suggested: string | null; kritt: string; reason: string };
  amount: { text: string; quote: string; micros: number | null; currency: string | null } | null;
  close_date: { date: string | null; text: string; quote: string } | null;
};

/** Stage suggestion and the deal fields someone stated (each with its quote). */
export function draftDeal(bundle: Bundle, view: View, fields: CrmFields, extracted: boolean): Draft {
  const update = crmUpdate(bundle, view, fields, { transcripts: false }, extracted);
  const parsed = fields.amount_mentioned ? parseAmount(fields.amount_mentioned.amount) : null;
  return {
    stage: { suggested: STAGE_FOR[update.suggested_stage.stage] ?? null, kritt: update.suggested_stage.stage, reason: update.suggested_stage.reason },
    amount: fields.amount_mentioned ? { text: fields.amount_mentioned.amount, quote: fields.amount_mentioned.quote, micros: parsed?.amountMicros ?? null, currency: parsed?.currencyCode ?? null } : null,
    close_date: fields.close_date_mentioned ? { date: fields.close_date_mentioned.date, text: fields.close_date_mentioned.text, quote: fields.close_date_mentioned.quote } : null,
  };
}

/** A call that was recorded and transcribed by machine, sent after the fact. Adds the plain-words header, a summary and the evidence for the match. */
export type RecordedSource = { summary?: string; evidence?: string };

/** The note body, markdown, in the board's display language. Station notes that are raw transcript words are left out. */
export function buildNote(input: {
  bundle: Bundle;
  view: View;
  fields: CrmFields;
  extracted: boolean;
  sessionId: string | null;
  people: PersonInput[];
  attachTranscript: boolean;
  recorded?: RecordedSource;
}): { title: string; markdown: string } {
  const { bundle, view, fields, sessionId, people } = input;
  const t = CRM_TEXT[displayLang(bundle.board)];
  const session = bundle.sessions.find((s) => s.id === sessionId);
  const sum = meetingSummary(bundle, view, fields, { transcripts: false });
  const update = crmUpdate(bundle, view, fields, { transcripts: false }, input.extracted);
  const date = sessionDate(session);
  const own = (o: string | null) => (o === "seller" ? t.ownerSeller : o === "client" ? t.ownerClient : o === "both" ? t.ownerBoth : "");
  const minutes =
    session?.started_at && session.ended_at ? Math.round(Math.max(0, Date.parse(session.ended_at) - Date.parse(session.started_at)) / 60000) : (sum.duration_min ?? sum.talk.spoken_min);
  const out: string[] = [`# ${t.title}: ${md(bundle.board.opportunity_name)}`, ""];
  if (input.recorded) {
    out.push(`**Recorded call, ${date}, transcribed automatically; quality rough.**`, "");
    if (input.recorded.summary?.trim()) out.push(`## Summary`, md(input.recorded.summary), "");
  }
  out.push(`- ${t.date}: ${date}`);
  if (minutes) out.push(`- ${t.length}: ${minutes} ${t.min}`);
  if (people.length) out.push(`- ${t.people}: ${people.map((p) => `${md(p.name)}${p.role ? ` (${md(p.role)})` : ""}`).join(", ")}`);
  out.push(`- ${t.session}: ${sessionId ?? "-"}`);
  out.push("", `## ${t.topics}`);
  for (const topic of sum.topics) {
    out.push(`- **${md(topic.title)}**: ${topic.state === "done" ? t.green : t.open} (${topic.checks_have})`);
    for (const f of topic.facts) out.push(`  - ${md(f.note)}${f.status === "ask" ? " (?)" : ""}`);
  }
  const next = sum.next_step;
  if (next) {
    const who = own(next.owner_role);
    out.push("", `## ${t.next}`, `- ${md(next.text)}${who ? ` | ${t.owner}: ${who}` : ""}${next.due_date ? ` | ${t.by} ${next.due_date}` : next.due_text ? ` | ${md(next.due_text)}` : ""}`);
  }
  if (sum.risks_and_objections.length) out.push("", `## ${t.risks}`, ...sum.risks_and_objections.map((r) => `- ${md(r)}`));
  if (sum.open_questions.length) out.push("", `## ${t.questions}`, ...sum.open_questions.slice(0, 8).map((q) => `- ${md(q.question)}`));
  const crm: string[] = [`- ${t.stage}: ${update.suggested_stage.stage}`];
  if (fields.amount_mentioned) crm.push(`- ${t.amount}: ${md(fields.amount_mentioned.amount)} (${t.quote}: "${md(fields.amount_mentioned.quote)}")`);
  if (fields.close_date_mentioned) crm.push(`- ${t.closeDate}: ${md(fields.close_date_mentioned.date || fields.close_date_mentioned.text)} (${t.quote}: "${md(fields.close_date_mentioned.quote)}")`);
  for (const c of fields.contacts) crm.push(`- ${t.contacts}: ${md(c.role)} (${c.influence})`);
  out.push("", `## ${t.fields}`, ...crm);
  if (input.recorded?.evidence?.trim()) out.push("", `## Match evidence`, md(input.recorded.evidence));
  if (input.attachTranscript) {
    const names = new Map(people.filter((p) => p.speaker).map((p) => [p.speaker as string, p.name]));
    const lines = bundle.segments.filter((s) => !sessionId || s.session_id === sessionId).slice(0, 600);
    out.push("", `## ${t.transcript}`, ...lines.map((s) => `- ${md(s.channel === "typed" ? `Note · ${s.typist ?? ""}` : (names.get(s.speaker) ?? s.speaker))}: ${md(s.text)}`));
  }
  return { title: `Kritt: ${clip(bundle.board.opportunity_name, 80)} (${date})`, markdown: out.join("\n") };
}
