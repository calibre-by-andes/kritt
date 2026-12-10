// Shapes board data for assistants. Pure functions: a board bundle and a station view in, compact JSON out.
// Kritt never writes to a CRM. get_crm_update gives the assistant a neutral payload to map onto HubSpot or Salesforce.
// Nothing here reads transcript text; facts come from board notes and station notes only. A station note that is a client's
// transcript words (the offline fallback, flagged raw) is left out unless the user has switched transcripts on.
// CRM fields (amount, close date, owner, contacts) come from crm-fields.ts, a model read of the notes in any language.
import type { CrmFields } from "./crm-fields.ts";
import type { stationView } from "./station.ts";
import type { Store } from "./store.ts";
import { ANDESSELLING } from "./methodology/andesselling.ts";
import { intentSummary, itemEvidence, projectPack } from "./methodology/project.ts";
import type { MethodPack } from "./methodology/types.ts";
import { FIELD_META, type Field } from "./types.ts";

type Bundle = ReturnType<Store["bundle"]>;
type View = ReturnType<typeof stationView>;
type BoardItem = Bundle["items"][number];

const clip = (value: string, max: number) => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
};

const active = (bundle: Bundle, ...fields: Field[]) =>
  bundle.items
    .filter((item) => item.status === "active" && fields.includes(item.field))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));

export function coverage(view: View) {
  const covered = view.topics.filter((topic) => topic.covered).length;
  return { covered, total: view.topics.length, label: `${covered} of ${view.topics.length} covered` };
}

export function boardRow(board: Bundle["board"], view: View | null) {
  return { id: board.id, alias: board.opportunity_name, language: board.language, updated: board.updated_at, coverage: view ? coverage(view).label : "not started" };
}

export type Visibility = { transcripts: boolean };
type Check = View["topics"][number]["checks"][number];
/** The note a check may show to an assistant. */
const noteOf = (c: Check, vis: Visibility) => (c.raw && !vis.transcripts ? "" : c.note);

function nextStep(bundle: Bundle, fx: CrmFields) {
  const item = nextStepItem(bundle);
  if (!item) return null;
  return { text: clip(item.text, 300), owner_role: fx.next_step.owner_role, due_date: fx.next_step.due_date, due_text: fx.next_step.due_text, label: item.label };
}

/** The note the next step is read from: the newest next-advance note, else the newest plan note. */
export const nextStepItem = (bundle: Bundle): BoardItem | undefined => active(bundle, "next_advance")[0] ?? active(bundle, "plan")[0];

function stage(view: View, bundle: Bundle) {
  const { covered, total } = coverage(view);
  const open = view.topics.filter((t) => !t.covered).map((t) => t.title.toLowerCase());
  const done = (id: string) => view.topics.find((t) => t.id === id)?.covered === true;
  if (!bundle.items.some((i) => i.status === "active") && covered === 0) return { stage: "no_meeting_yet", reason: "Nothing has been captured on this board yet." };
  if (covered >= 5 || (done("value") && done("power") && done("plan"))) {
    return { stage: "proposal", reason: `${covered} of ${total} topics covered, including value, power and plan where noted. Open: ${open.join(", ") || "none"}.` };
  }
  if (covered >= 3) return { stage: "qualified", reason: `${covered} of ${total} topics covered. Still open: ${open.join(", ")}.` };
  return { stage: "discovery", reason: `${covered} of ${total} topics covered. Still open: ${open.join(", ")}.` };
}

function openQuestions(view: View) {
  return view.topics
    .filter((topic) => !topic.covered)
    .flatMap((topic) => topic.checks.filter((c) => c.status !== "have").map((c) => ({ topic: topic.title, question: c.label, status: c.status === "ask" ? "need to ask" : "not heard" })));
}

function minutesOf(bundle: Bundle) {
  let ms = 0;
  for (const s of bundle.sessions) if (s.started_at && s.ended_at) ms += Math.max(0, Date.parse(s.ended_at) - Date.parse(s.started_at));
  return Math.round(ms / 60000);
}

const risks = (bundle: Bundle) => active(bundle, "objections").map((i) => clip(i.text, 240));

export function meetingSummary(bundle: Bundle, view: View, fx: CrmFields, vis: Visibility) {
  const next = nextStep(bundle, fx);
  return {
    board_id: bundle.board.id,
    alias: bundle.board.opportunity_name,
    coverage: coverage(view).label,
    topics: view.topics.map((topic) => ({
      id: topic.id,
      title: topic.title,
      state: topic.state,
      checks_have: `${topic.have} of ${topic.total}`,
      facts: topic.checks.filter((c) => c.status !== "missing" && noteOf(c, vis)).map((c) => ({ check: c.label, status: c.status, note: clip(noteOf(c, vis), 240) })),
    })),
    open_questions: openQuestions(view),
    next_step: next,
    risks_and_objections: risks(bundle),
    talk: { seller_pct: view.talk.seller_pct, client_pct: view.talk.seller_pct === null ? null : 100 - view.talk.seller_pct, spoken_min: Math.round((view.talk.seller_ms + view.talk.client_ms) / 60000) },
    duration_min: minutesOf(bundle) || null,
    planned_min: view.meeting.length_min,
  };
}

/**
 * The board for an assistant. The factors, the weakest line, "Say next" and the stage gates come from the method pack the board reads under
 * (its deal's pack, else its workspace's, else the server default), projected from the board's items. `intents` is the raw layer under every
 * pack: how much evidence each intent holds and the strongest label. A card item carries its own intents.
 */
export function boardShape(bundle: Bundle, pack: MethodPack = ANDESSELLING) {
  const cards = FIELD_META.map((meta) => ({
    card: meta.field,
    title: meta.title,
    items: active(bundle, meta.field).map((i: BoardItem) => ({ id: i.id, text: clip(i.text, 400), label: i.label, locked: i.locked_by_owner, intents: i.intents ?? [] })),
  }));
  const evidence = itemEvidence(bundle.items);
  const projection = projectPack(pack, evidence, bundle.board.language);
  return {
    board_id: bundle.board.id,
    alias: bundle.board.opportunity_name,
    language: bundle.board.language,
    method: projection.pack,
    cards: cards.filter((c) => c.items.length),
    empty_cards: cards.filter((c) => !c.items.length).map((c) => c.card),
    factors: Object.fromEntries(projection.factors.map((f) => [f.key, { label: f.label, score: f.score, lines: f.checks.map((c) => ({ check: c.label, met: c.state === "have" })) }])),
    weakest: { factor: projection.weakest?.factor ?? null, line: projection.weakest?.check ?? null, suggestion: projection.weakest?.question ?? null },
    say_next: projection.say_next,
    stages: projection.stages,
    intents: intentSummary(evidence).map((i) => ({ intent: i.intent, count: i.count, best_label: i.best, item_ids: i.refs.map((r) => r.replace(/^item:/, "")) })),
  };
}

function notesMd(bundle: Bundle, view: View, next: ReturnType<typeof nextStep>, questions: ReturnType<typeof openQuestions>, vis: Visibility) {
  const lines = [`## Meeting note: ${bundle.board.opportunity_name}`, "", `Coverage: ${coverage(view).label}.`];
  for (const topic of view.topics) {
    const facts = topic.checks.filter((c) => c.status !== "missing" && noteOf(c, vis));
    if (!facts.length) continue;
    lines.push("", `### ${topic.title}`, ...facts.map((c) => `- ${clip(noteOf(c, vis), 240)}${c.status === "ask" ? " (to confirm)" : ""}`));
  }
  if (next) lines.push("", "### Next step", `- ${next.text}${next.due_date ? ` (by ${next.due_date})` : next.due_text ? ` (${next.due_text})` : ""}`);
  const r = risks(bundle);
  if (r.length) lines.push("", "### Risks and objections", ...r.map((t) => `- ${t}`));
  if (questions.length) lines.push("", "### Open questions", ...questions.slice(0, 8).map((q) => `- ${q.question}`));
  return lines.join("\n");
}

export function crmUpdate(bundle: Bundle, view: View, fx: CrmFields, vis: Visibility, extracted: boolean) {
  const next = nextStep(bundle, fx);
  const questions = openQuestions(view);
  return {
    board_id: bundle.board.id,
    deal_name: bundle.board.opportunity_name,
    suggested_stage: { ...stage(view, bundle), label: "suggestion from topic coverage, not a fact from the meeting" },
    next_step: next ? { text: next.text, owner_role: next.owner_role, due_date: next.due_date } : null,
    amount_mentioned: fx.amount_mentioned,
    close_date_mentioned: fx.close_date_mentioned,
    contacts: fx.contacts,
    notes_md: notesMd(bundle, view, next, questions, vis),
    open_questions: questions.map((q) => q.question),
    note: extracted
      ? "Amount, dates, owner and contacts are read from the notes in any language, each with the quote it came from. Roles may be wrong. They are only reported when someone said them."
      : "Amount, dates, owner and contacts could not be read from the notes just now, so they are empty. Ask the user or try again.",
  };
}

const TRANSCRIPT_CAP = 600;
export function transcriptShape(bundle: Bundle, sessionId?: string) {
  const all = bundle.segments.filter((s) => !sessionId || s.session_id === sessionId);
  const segments = all.slice(0, TRANSCRIPT_CAP).map((s) => ({ session_id: s.session_id, seq: s.seq, speaker: s.channel === "typed" ? `Note · ${s.typist ?? ""}`.trim() : s.speaker, start_ms: s.start_ms, text: s.text }));
  return { board_id: bundle.board.id, sessions: bundle.sessions.map((s) => ({ id: s.id, kind: s.kind, started_at: s.started_at })), segment_count: all.length, truncated: all.length > TRANSCRIPT_CAP, segments };
}
