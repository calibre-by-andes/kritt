/**
 * Conversation station: a seller-only, glanceable live view.
 * Six value-selling topics, each with a short checklist. Every check is HAVE IT, NEED TO ASK or DON'T HAVE IT.
 * Each topic gets up to two next questions, and talk share is kept overall and per topic.
 * One small fast-model call per debounced batch of new transcript lines; results go out over SSE at once
 * and are written to SQLite afterwards (off the hot path).
 */
import type { AppConfig } from "./config.ts";
import type { PrepPlan } from "./prep.ts";
import type { Segment } from "./types.ts";
import { LANGUAGES, LANG_CODES, resolveLang, writeEveryIn, type Lang } from "./i18n.ts";
import { STATION, type StationStrings } from "./i18n-station.ts";
import { ANDESSELLING } from "./methodology/andesselling.ts";
import { projectPack, stationEvidence } from "./methodology/project.ts";
import type { MethodPack } from "./methodology/types.ts";
import { isVoice, lineSide, voiceLabel, voiceSides, type VoiceSide, type Voices } from "./voices.ts";

export type CheckStatus = "have" | "ask" | "missing";
export type TopicId = "objective" | "problems" | "fit" | "value" | "power" | "plan";

type Text = Record<Lang, string>;
const text = (pick: (strings: StationStrings) => string): Text => Object.fromEntries(LANG_CODES.map((l) => [l, pick(STATION[l])])) as Text;

/** Topic ids and check ids. Titles, labels and openers live in i18n-station.ts, in this same order. */
const SHAPE: { id: TopicId; checks: string[] }[] = [
  { id: "objective", checks: ["goal", "timing", "issue"] },
  { id: "problems", checks: ["cause", "impact", "tried"] },
  { id: "fit", checks: ["fix_view", "match", "why_us"] },
  { id: "value", checks: ["metric", "cost_of_waiting", "personal"] },
  { id: "power", checks: ["decider", "others", "process"] },
  { id: "plan", checks: ["next_step", "timeline", "concerns"] },
];
export const TOPICS: { id: TopicId; title: Text; checks: { id: string; label: Text }[] }[] = SHAPE.map((t, ti) => ({
  id: t.id,
  title: text((s) => s.topics[ti]),
  checks: t.checks.map((id, ci) => ({ id, label: text((s) => s.checks[ti * 3 + ci]) })),
}));
/** Openers shown until the model has written questions for a topic. Plain, open, and safe at any point. */
const OPENERS = Object.fromEntries(SHAPE.map((t, ti) => [t.id, text((s) => s.openers[ti])])) as Record<TopicId, Text>;
const TOPIC_IDS = TOPICS.map((t) => t.id) as string[];
const CHECK_KEYS = new Set(TOPICS.flatMap((t) => t.checks.map((c) => `${t.id}.${c.id}`)));

export type Meeting = { length_min: number; started_at: string | null; paused_ms: number; paused_at: string | null };
export const DEFAULT_MEETING: Meeting = { length_min: 45, started_at: null, paused_ms: 0, paused_at: null };
/** Prep as the view needs it: no document text. */
export type PrepInfo = { filename: string; created_at: string; plan: PrepPlan };

export type StationState = {
  board_id: string;
  language: string;
  /** manual = set by the seller; model passes never change it. */
  checks: Record<string, { status: CheckStatus; note: string; seg_id: string | null; at_ms: number | null; manual?: boolean; raw?: boolean }>;
  meeting: Meeting;
  questions: Record<string, string[]>;
  /** Questions seeded from the prep plan, by topic, so deleting prep can remove only those. */
  seeded?: Record<string, string[]>;
  talk: { seller_ms: number; client_ms: number; by_topic: Record<string, { seller_ms: number; client_ms: number }> };
  /** speaker is the line's side for a line with no voice id; for a line with a voice id it is the model's label, one vote for that voice. */
  segs: Record<string, { speaker: "seller" | "client"; topic: string; ms: number; spk?: string; channel?: string }>;
  through_seq: Record<string, number>;
  passes: number;
  last_pass: { ms: number; segments: number; at: string; error: string | null } | null;
  updated_at: string;
};

export function emptyStation(boardId: string, language: string): StationState {
  const checks: StationState["checks"] = {};
  for (const key of CHECK_KEYS) checks[key] = { status: "missing", note: "", seg_id: null, at_ms: null };
  const by_topic: StationState["talk"]["by_topic"] = {};
  for (const id of [...TOPIC_IDS, "other"]) by_topic[id] = { seller_ms: 0, client_ms: 0 };
  return {
    board_id: boardId,
    language,
    checks,
    meeting: { ...DEFAULT_MEETING },
    questions: {},
    talk: { seller_ms: 0, client_ms: 0, by_topic },
    segs: {},
    through_seq: {},
    passes: 0,
    last_pass: null,
    updated_at: new Date().toISOString(),
  };
}

/** Planned minutes per topic: prep minutes scaled to the meeting (3 intro + 5 wrap-up), else an even split. */
export function plannedMinutes(lengthMin: number, plan: PrepPlan | null): Record<TopicId, number> {
  const avail = Math.max(1, lengthMin - 8);
  const target = Math.max(avail, TOPICS.length); // every topic gets at least a minute
  const sum = plan ? plan.sequence.reduce((a, x) => a + x.minutes, 0) : 0;
  const exact = TOPICS.map((t) => {
    const m = plan?.sequence.find((x) => x.topic === t.id)?.minutes;
    return plan && m && sum > 0 ? (m * target) / sum : target / TOPICS.length;
  });
  const base = exact.map((e) => Math.max(1, Math.floor(e)));
  let rest = target - base.reduce((a, b) => a + b, 0);
  const byFraction = exact.map((_e, i) => i).sort((a, b) => exact[b] - Math.floor(exact[b]) - (exact[a] - Math.floor(exact[a])) || a - b);
  for (let k = 0; rest > 0; k++, rest--) base[byFraction[k % byFraction.length]]++;
  while (rest < 0) {
    // Clamping to 1 overshot the target: take back from the largest topic.
    const i = base.indexOf(Math.max(...base));
    if (base[i] <= 1) break;
    base[i]--;
    rest++;
  }
  const out = {} as Record<TopicId, number>;
  TOPICS.forEach((t, i) => (out[t.id] = base[i]));
  return out;
}

/** What the page draws: topics with labels, statuses, completion, talk share, prep points and the meeting clock. */
/** The voices heard so far, each with the side it counts as: the seller's naming, else the model's majority vote, else the client. Anonymous ids, a first name only if the seller gave one. */
export function voiceList(state: StationState, named: Voices = {}) {
  const sides = voiceSides(state.segs, named);
  const ids = [...new Set([...sides.keys(), ...Object.keys(named)])].sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
  return ids.map((spk) => ({ spk, label: voiceLabel(spk), name: named[spk]?.name ?? "", side: sides.get(spk) ?? "client", side_set: Boolean(named[spk]?.side) }));
}

export type StationTopicView = {
  id: string;
  title: string;
  completion: number;
  have: number;
  total: number;
  covered: boolean;
  state: "done" | "active" | "open";
  points: string[];
  minutes: number | null;
  checks: { id: string; label: string; status: CheckStatus; note: string; manual: boolean; raw: boolean }[];
  questions: string[];
  talk: { seller_pct: number | null; ms: number };
};
export type StationView = {
  board_id: string;
  language: Lang;
  rtl: boolean;
  passes: number;
  last_pass: StationState["last_pass"];
  updated_at: string;
  talk: { seller_pct: number | null; seller_ms: number; client_ms: number };
  order: string[];
  intro: string[];
  meeting: Meeting;
  server_now: string;
  prep: { filename: string; created_at: string } | null;
  voices: ReturnType<typeof voiceList>;
  topics: StationTopicView[];
  /** The pack the view reads under, with the factors, weakest line, "Say next" list and stage gates it projects from the evidence. */
  method: { id: string; name: string; version: string };
  factors: ReturnType<typeof projectPack>["factors"];
  weakest: ReturnType<typeof projectPack>["weakest"];
  say_next: ReturnType<typeof projectPack>["say_next"];
  stages: ReturnType<typeof projectPack>["stages"];
};

/**
 * What the page draws. The station writes its checks into fixed slots (the AndesSelling checks, each filed under intents), and the pack
 * is a view over them: with `pack` of another method the topics, checks, questions and factors come from that pack, projected from the
 * same evidence. Per-topic talk time and the prep plan are kept by the slots, so another pack shows no per-topic talk and no plan points.
 */
export function stationView(state: StationState, prep: PrepInfo | null = null, named: Voices = {}, pack: MethodPack = ANDESSELLING): StationView {
  const lang = resolveLang(state.language);
  const projection = projectPack(pack, stationEvidence(state.checks, ANDESSELLING), lang);
  const method = { id: pack.id, name: pack.name, version: pack.version };
  const extras = { method, factors: projection.factors, weakest: projection.weakest, say_next: projection.say_next, stages: projection.stages };
  if (pack.id !== ANDESSELLING.id) return viewOfPack(state, prep, named, projection, extras);
  const share = (s: number, c: number) => (s + c > 0 ? Math.round((s / (s + c)) * 100) : null);
  const meeting: Meeting = { ...DEFAULT_MEETING, ...(state.meeting ?? {}) };
  const plan = prep?.plan ?? null;
  const minutes = plannedMinutes(meeting.length_min, plan);
  const order: TopicId[] = plan ? plan.sequence.map((x) => x.topic) : TOPICS.map((t) => t.id);
  const topics = order.map((id) => {
    const topic = TOPICS.find((t) => t.id === id)!;
    const checks = topic.checks.map((check) => {
      const c = state.checks[`${topic.id}.${check.id}`];
      return { id: check.id, label: check.label[lang], status: c.status, note: c.note, manual: Boolean(c.manual), raw: Boolean(c.raw) };
    });
    const have = checks.filter((c) => c.status === "have").length;
    const ask = checks.filter((c) => c.status === "ask").length;
    const talk = state.talk.by_topic[topic.id];
    const covered = have === checks.length;
    return {
      id: topic.id,
      title: topic.title[lang],
      completion: Math.round(((have + ask * 0.34) / checks.length) * 100),
      have,
      total: checks.length,
      covered,
      state: (covered ? "done" : have + ask > 0 ? "active" : "open") as "done" | "active" | "open",
      points: plan?.points[topic.id] ?? [],
      minutes: minutes[topic.id] as number | null,
      checks,
      questions: state.questions[topic.id] ?? (have < checks.length ? [OPENERS[topic.id][lang]] : []),
      talk: { seller_pct: share(talk.seller_ms, talk.client_ms), ms: talk.seller_ms + talk.client_ms },
    };
  });
  return {
    board_id: state.board_id,
    language: lang,
    rtl: LANGUAGES[lang].rtl,
    passes: state.passes,
    last_pass: state.last_pass,
    updated_at: state.updated_at,
    talk: { seller_pct: share(state.talk.seller_ms, state.talk.client_ms), seller_ms: state.talk.seller_ms, client_ms: state.talk.client_ms },
    order,
    intro: plan?.intro ?? [],
    meeting,
    server_now: new Date().toISOString(),
    prep: prep ? { filename: prep.filename, created_at: prep.created_at } : null,
    voices: voiceList(state, named),
    topics,
    ...extras,
  };
}

/** The same view for another pack: topics and checks are the pack's, with states projected from the evidence the slots hold. */
function viewOfPack(state: StationState, prep: PrepInfo | null, named: Voices, projection: ReturnType<typeof projectPack>, extras: Pick<StationView, "method" | "factors" | "weakest" | "say_next" | "stages">): StationView {
  const lang = resolveLang(state.language);
  const share = (s: number, c: number) => (s + c > 0 ? Math.round((s / (s + c)) * 100) : null);
  const meeting: Meeting = { ...DEFAULT_MEETING, ...(state.meeting ?? {}) };
  const topics = projection.topics.map((t) => {
    const have = t.checks.filter((c) => c.state === "have").length;
    const ask = t.checks.filter((c) => c.state === "ask").length;
    const covered = have === t.total;
    const open = t.checks.filter((c) => c.state !== "have").slice(0, 2);
    return {
      id: t.id,
      title: t.title,
      completion: Math.round(((have + ask * 0.34) / t.total) * 100),
      have,
      total: t.total,
      covered,
      state: (covered ? "done" : have + ask > 0 ? "active" : "open") as "done" | "active" | "open",
      points: [] as string[],
      minutes: null as number | null,
      checks: t.checks.map((c) => ({ id: c.id, label: c.label, status: c.state, note: c.note, manual: false, raw: false })),
      questions: covered ? [] : open.length ? open.map((c) => c.question) : [t.opener],
      talk: { seller_pct: null as number | null, ms: 0 },
    };
  });
  return {
    board_id: state.board_id,
    language: lang,
    rtl: LANGUAGES[lang].rtl,
    passes: state.passes,
    last_pass: state.last_pass,
    updated_at: state.updated_at,
    talk: { seller_pct: share(state.talk.seller_ms, state.talk.client_ms), seller_ms: state.talk.seller_ms, client_ms: state.talk.client_ms },
    order: topics.map((t) => t.id) as string[],
    intro: [] as string[],
    meeting,
    server_now: new Date().toISOString(),
    prep: prep ? { filename: prep.filename, created_at: prep.created_at } : null,
    voices: voiceList(state, named),
    topics,
    ...extras,
  };
}

/** The seller sets one check by hand. Returns false for an unknown key. Model passes leave it alone afterwards. */
export function setManualCheck(state: StationState, key: string, status: CheckStatus): boolean {
  if (!CHECK_KEYS.has(key)) return false;
  state.checks[key] = { ...state.checks[key], status, manual: true };
  const topic = key.split(".")[0];
  if (TOPICS.find((t) => t.id === topic)!.checks.every((c) => state.checks[`${topic}.${c.id}`].status === "have")) state.questions[topic] = [];
  return true;
}

export type MeetingAction = "start" | "pause" | "resume" | "reset";

function resume(m: Meeting, nowMs: number) {
  if (!m.paused_at) return;
  m.paused_ms += Math.max(0, nowMs - Date.parse(m.paused_at));
  m.paused_at = null;
}

/** Pure meeting-clock update. Wall-clock: it runs whether or not audio is recording. Returns null for invalid input. */
export function applyMeeting(m: Meeting, body: { length_min?: unknown; action?: unknown }, nowMs: number): Meeting | null {
  const next: Meeting = { ...DEFAULT_MEETING, ...m };
  if (body.length_min !== undefined) {
    const n = Number(body.length_min);
    if (!Number.isInteger(n) || n < 15 || n > 180) return null;
    next.length_min = n;
  }
  const action = body.action;
  if (action === undefined) return next;
  if (action === "start") {
    if (!next.started_at) Object.assign(next, { started_at: new Date(nowMs).toISOString(), paused_ms: 0, paused_at: null });
    else resume(next, nowMs);
  } else if (action === "pause") {
    if (next.started_at && !next.paused_at) next.paused_at = new Date(nowMs).toISOString();
  } else if (action === "resume") {
    resume(next, nowMs);
  } else if (action === "reset") {
    Object.assign(next, { started_at: null, paused_ms: 0, paused_at: null });
  } else return null;
  return next;
}

/**
 * Fit is the slowest topic to fill because its three checks need different evidence. fix_view had no hint at all,
 * and match / why_us asked for an explicit "yes" that clients rarely say aloud. This text says what counts for each.
 */
export const FIT_GUIDANCE = [
  "fit.fix_view = the client describes, in any words, what a fix must do or what the wanted future looks like (\"know before the shipment spoils\", \"the alert reaches the right person\"). have as soon as the client says it, no seller line needed.",
  "fit.match = something we offer was set against that need (the seller proposes it, or the client asks for it) and the client accepts it: says yes, repeats it back, or moves on as if it holds (asks how it works, what the setup or price is, how to start a pilot, or says it reassures them). Agreement can be implicit and can come lines later than the seller's point, so use the earlier lines. Not have if the client objected and nothing answered it, or only the seller spoke.",
  "fit.why_us = the seller names what is different from today's tool or the alternatives (a ready connector, other customers, a pilot that proves it), and the client does not reject it: they acknowledge it, are reassured, or build on it. A plain feature list with no client reaction is ask, not have.",
  "A Fit check stays ask only while the client has not yet reacted or the point is still open. Do not hold a check at ask once the conversation already contains it.",
].join(" ");

const SYSTEM = `You keep a seller's private live checklist during a sales conversation (AndesSelling).
You get the checklist with current statuses, some earlier lines for context, and NEW transcript lines with ids.
Call update_station once. Rules:
- For every NEW line give speaker (seller = the one selling, asking discovery questions or presenting; client = the buyer side) and topic (one of: objective, problems, fit, value, power, plan, other). If the line says it came from a mic channel it is the seller. A tab line is the call audio: normally the client side, but it may carry an anonymous voice id (tab spk_0, tab spk_1, ...) and one of those voices can be the seller's own colleague on the call, so judge each voice by what it says (selling, presenting, answering for the seller's company = seller; describing their own business, needs and buying = client). A line may carry an anonymous voice id (spk_0, spk_1, ...): the same id is the same person, so label it the same way every time. A "Voices the seller marked" line gives sides the seller set by hand: use them as given. Small talk and logistics are "other".
- checks: only checks whose status should CHANGE. have = the client has said it, even in one sentence, clearly enough to write down (a figure, a date, a name, their words). ask = it came up only vaguely, or the seller asked and the answer is still open. missing = not touched yet. Never move have back. When the client confirms a summary ("yes, that's right"), the summarised checks are have.
- Check hints: objective.timing = any deadline or date for the goal (why now is a bonus). objective.issue = what goes wrong with today's way. problems.tried = how they do it today or what they tried (a folder, phone calls, a workaround). ${FIT_GUIDANCE} value.metric = any number for the goal or the loss. value.cost_of_waiting = what happens or is lost if nothing changes. power.others = anyone else named with a role (owner, partner, foreman, users). power.process = budget limits, approval steps, how they buy. plan.timeline = dates for the next steps or the start. plan.concerns = any worry or doubt the client raises: ask while it is open, have once the seller answered it and the client accepts. note = at most 12 words in the conversation language, the client's point (no names of people or companies).
- questions: for each topic that is not complete, up to 2 short questions the seller could ask next, in the conversation language, open and in plain words, building on what the client just said. Do not ask for anything already have. Return questions for topics whose questions should change, and for any topic that has none yet once it comes up.
- Only use what is in the transcript. Do not guess.`;
export const STATION_PROMPT = SYSTEM;

const TOOL = {
  name: "update_station",
  description: "Update the live checklist. Always call this tool.",
  input_schema: {
    type: "object",
    properties: {
      lines: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "string" }, speaker: { type: "string", enum: ["seller", "client"] }, topic: { type: "string", enum: [...TOPIC_IDS, "other"] } },
          required: ["id", "speaker", "topic"],
        },
      },
      checks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            key: { type: "string", description: "topic.check, e.g. value.metric" },
            status: { type: "string", enum: ["have", "ask", "missing"] },
            note: { type: "string" },
            line_id: { type: "string" },
          },
          required: ["key", "status"],
        },
      },
      questions: {
        type: "array",
        items: {
          type: "object",
          properties: { topic: { type: "string", enum: TOPIC_IDS }, items: { type: "array", items: { type: "string" } } },
          required: ["topic", "items"],
        },
      },
    },
    required: ["lines", "checks", "questions"],
  },
} as const;

export type StationOutput = {
  lines?: { id: string; speaker: string; topic: string }[];
  /** raw = the note is a client's transcript words (the offline fallback), not a written summary. */
  checks?: { key: string; status: string; note?: string; line_id?: string; raw?: boolean }[];
  questions?: { topic: string; items: string[] }[];
};

export interface StationModel {
  name: string;
  /** voices = the sides the seller set by hand for a voice id (never names). */
  run(input: { language: string; state: StationState; earlier: Segment[]; fresh: Segment[]; voices?: Record<string, VoiceSide> }): Promise<StationOutput>;
}

function checklistText(state: StationState) {
  return TOPICS.map(
    (t) =>
      `${t.id}: ` +
      t.checks
        .map((c) => {
          const s = state.checks[`${t.id}.${c.id}`];
          return `${t.id}.${c.id} (${c.label.en}) = ${s.status}${s.note ? ` [${s.note}]` : ""}`;
        })
        .join("; ") +
      (state.questions[t.id]?.length ? ` | current questions: ${state.questions[t.id].join(" / ")}` : ""),
  ).join("\n") +
  `\n${writeEveryIn(state.language, null, true)}`;
}

const lineText = (s: Segment) =>
  `${s.id} [${s.channel === "mic" ? "mic" : s.channel === "tab" ? (isVoice(s.speaker) ? `tab ${s.speaker}` : "tab") : /^spk_/.test(s.speaker) ? s.speaker : "?"} ${Math.round((s.end_ms - s.start_ms) / 100) / 10}s]: ${s.text}`;

export function createStationModel(config: AppConfig): StationModel {
  if (!config.anthropicKey) return { name: "mock", run: async (input) => mockStation(input.fresh) };
  return {
    name: "claude",
    async run(input) {
      const marked = Object.entries(input.voices ?? {}).map(([spk, side]) => `${spk} = ${side === "seller" ? "seller's side" : "client side"}`);
      const user = [
        marked.length ? `Voices the seller marked: ${marked.join("; ")}` : "",
        `Checklist now:\n${checklistText(input.state)}`,
        input.earlier.length ? `Earlier lines (context only):\n${input.earlier.map(lineText).join("\n")}` : "",
        `NEW lines:\n${input.fresh.map(lineText).join("\n")}`,
      ]
        .filter(Boolean)
        .join("\n\n");
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal: AbortSignal.timeout(config.stationTimeoutMs),
        headers: { "content-type": "application/json", "x-api-key": config.anthropicKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model: config.stationModel,
          max_tokens: 1500,
          system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
          tools: [TOOL],
          tool_choice: { type: "tool", name: "update_station" },
          messages: [{ role: "user", content: user }],
        }),
      });
      if (!response.ok) throw new Error(`Claude ${response.status}: ${(await response.text()).slice(0, 300)}`);
      const payload = (await response.json()) as { content?: { type: string; name?: string; input?: StationOutput }[] };
      const tool = (payload.content ?? []).find((b) => b.type === "tool_use" && b.name === "update_station");
      if (!tool?.input) throw new Error("Claude did not call update_station");
      return tool.input;
    },
  };
}

/** Offline stand-in: keyword rules, enough for tests and local runs without keys. */
function mockStation(fresh: Segment[]): StationOutput {
  const rules: [RegExp, string, string][] = [
    [/(mål|goal|want to|\bvil\b)/i, "objective", "objective.goal"],
    [/\b(problem|vanskelig|hard|tar tid|takes)\b/i, "problems", "problems.cause"],
    [/\b(koster|cost|kroner|nok|\d+ ?%)/i, "value", "value.metric"],
    [/\b(bestemmer|decide|sjef|budget|budsjett)\b/i, "power", "power.decider"],
    [/\b(neste|next|fredag|friday|møte)\b/i, "plan", "plan.next_step"],
  ];
  const out: StationOutput = { lines: [], checks: [], questions: [] };
  for (const s of fresh) {
    const hit = rules.find(([re]) => re.test(s.text));
    const speaker = s.channel === "mic" || s.speaker === "seller" ? "seller" : "client";
    out.lines!.push({ id: s.id, speaker, topic: hit?.[1] ?? "other" });
    if (hit && speaker === "client") out.checks!.push({ key: hit[2], status: "have", note: s.text.slice(0, 60), line_id: s.id, raw: true });
  }
  return out;
}

/**
 * Talk share. The mic is exact (always the seller). A voice id, on the call audio or on one recorder, takes the side the seller
 * named it, else the majority of the model's per-line labels for that voice (see voices.ts). A call-audio line with no voice id is the client.
 */
export function talkFrom(segs: StationState["segs"], named: Voices = {}): StationState["talk"] {
  const sides = voiceSides(segs, named);
  const by_topic: StationState["talk"]["by_topic"] = {};
  for (const id of [...TOPIC_IDS, "other"]) by_topic[id] = { seller_ms: 0, client_ms: 0 };
  const talk = { seller_ms: 0, client_ms: 0, by_topic };
  for (const seg of Object.values(segs)) {
    const who = seg.spk && seg.channel !== "mic" ? (sides.get(seg.spk) ?? seg.speaker) : seg.speaker;
    const key = who === "seller" ? "seller_ms" : "client_ms";
    talk[key] += seg.ms;
    (by_topic[seg.topic] ?? by_topic.other)[key] += seg.ms;
  }
  return talk;
}

/** The side of one stored line, given the seller's names: what the live screen and the coach call it. */
export function segSide(state: StationState, seg: { id: string; speaker: string; channel?: string }, named: Voices = {}): VoiceSide {
  return lineSide(seg, voiceSides(state.segs, named));
}

const RANK: Record<CheckStatus, number> = { missing: 0, ask: 1, have: 2 };

/**
 * Apply one model result. Pure: returns the new state. Channel beats the model on speaker: the mic is the seller, and call audio
 * with no voice id is the client. A line with a voice id stores the model's label as that voice's vote; the voice's side is
 * the seller's naming, else the majority vote, else the client (voices.ts).
 */
export function applyStation(state: StationState, fresh: Segment[], out: StationOutput, named: Voices = {}): StationState {
  const next: StationState = structuredClone(state);
  const byId = new Map(fresh.map((s) => [s.id, s]));
  const labelled = new Map((out.lines ?? []).filter((l) => byId.has(l.id)).map((l) => [l.id, l]));
  for (const seg of fresh) {
    const l = labelled.get(seg.id);
    const speaker: "seller" | "client" =
      seg.channel === "mic" ? "seller" : seg.channel === "tab" && !isVoice(seg.speaker) ? "client" : l?.speaker === "seller" ? "seller" : l?.speaker === "client" ? "client" : seg.speaker === "seller" ? "seller" : "client";
    const topic = l && TOPIC_IDS.includes(l.topic) ? l.topic : "other";
    const ms = Math.max(0, seg.end_ms - seg.start_ms);
    next.segs[seg.id] = { speaker, topic, ms, spk: /^spk_/.test(seg.speaker) ? seg.speaker : undefined, channel: seg.channel };
  }
  next.talk = talkFrom(next.segs, named);
  for (const c of out.checks ?? []) {
    if (!CHECK_KEYS.has(c.key)) continue;
    const status = (["have", "ask", "missing"] as const).find((s) => s === c.status);
    if (!status) continue;
    const cur = next.checks[c.key];
    if (cur.manual) continue; // the seller's hand beats the model
    if (RANK[status] < RANK[cur.status] && cur.status === "have") continue; // never drop a have
    const seg = c.line_id ? byId.get(c.line_id) : undefined;
    next.checks[c.key] = {
      status,
      note: (c.note ?? cur.note ?? "").slice(0, 140),
      seg_id: seg?.id ?? cur.seg_id,
      at_ms: seg ? seg.end_ms : cur.at_ms,
    };
    // A note keeps the transcript-text flag only while it is the fallback's own words.
    if (c.note !== undefined ? c.raw : cur.raw) next.checks[c.key].raw = true;
  }
  for (const q of out.questions ?? []) {
    if (!TOPIC_IDS.includes(q.topic)) continue;
    next.questions[q.topic] = (q.items ?? []).map((t) => String(t).trim()).filter(Boolean).slice(0, 2);
  }
  // A topic with every check at have needs no questions.
  for (const topic of TOPICS) {
    if (topic.checks.every((c) => next.checks[`${topic.id}.${c.id}`].status === "have")) next.questions[topic.id] = [];
  }
  next.updated_at = new Date().toISOString();
  return next;
}

type Deps = {
  model: StationModel;
  load: (boardId: string) => StationState | null;
  save: (boardId: string, state: StationState) => void;
  segments: (sessionId: string, afterSeq: number) => Segment[];
  language: (boardId: string) => string;
  publish: (boardId: string, view: StationView) => void;
  prep?: (boardId: string) => PrepInfo | null;
  /** The names and sides the seller gave to voices in this meeting. */
  voices?: (boardId: string) => Voices;
  /** The method pack the board reads under (its deal, else its workspace, else the server default). */
  pack?: (boardId: string) => MethodPack;
  debounceMs: number;
  maxWaitMs: number;
  log?: (line: Record<string, unknown>) => void;
};

/**
 * Debounced, one-in-flight-per-board runner. A new line starts a short timer (debounceMs);
 * a steady stream still runs at least every maxWaitMs. Lines arriving during a pass trigger one follow-up pass.
 */
export class Station {
  private states = new Map<string, StationState>();
  private timers = new Map<string, { timer: NodeJS.Timeout; first: number }>();
  private running = new Set<string>();
  private again = new Set<string>();
  constructor(private deps: Deps) {}

  state(boardId: string): StationState {
    let s = this.states.get(boardId) ?? this.deps.load(boardId);
    if (!s) s = emptyStation(boardId, this.deps.language(boardId));
    if (!s.meeting) s.meeting = { ...DEFAULT_MEETING }; // states saved before the meeting clock
    const language = this.deps.language(boardId); // follows the board: a changed or detected language reaches labels at once
    if (language && s.language !== language) s.language = language;
    this.states.set(boardId, s);
    return s;
  }

  /** The canonical view: the AndesSelling slots, with prep merged in. Server-side readers (deals, notes, Ask, the CRM) read this one. */
  view(boardId: string) {
    return stationView(this.state(boardId), this.deps.prep?.(boardId) ?? null, this.deps.voices?.(boardId) ?? {});
  }

  /** The view the page draws: the same evidence read under the board's method pack. */
  pageView(boardId: string) {
    return stationView(this.state(boardId), this.deps.prep?.(boardId) ?? null, this.deps.voices?.(boardId) ?? {}, this.deps.pack?.(boardId));
  }

  /** Apply a seller edit, save at once and return the new view (the caller publishes it). */
  update(boardId: string, edit: (state: StationState) => void) {
    const state = this.state(boardId);
    edit(state);
    state.updated_at = new Date().toISOString();
    this.states.set(boardId, state);
    this.deps.save(boardId, state);
    return this.pageView(boardId);
  }

  /** The seller named a voice or set its side: talk share follows at once. Returns the new view (the caller publishes it). */
  relabel(boardId: string) {
    return this.update(boardId, (state) => {
      state.talk = talkFrom(state.segs, this.deps.voices?.(boardId) ?? {});
    });
  }

  reset(boardId: string) {
    this.states.delete(boardId);
    const t = this.timers.get(boardId);
    if (t) clearTimeout(t.timer);
    this.timers.delete(boardId);
  }

  schedule(boardId: string, sessionId: string) {
    const now = Date.now();
    const existing = this.timers.get(boardId);
    if (existing) {
      clearTimeout(existing.timer);
      const waited = now - existing.first;
      const delay = Math.max(0, Math.min(this.deps.debounceMs, this.deps.maxWaitMs - waited));
      existing.timer = setTimeout(() => this.fire(boardId, sessionId), delay);
      existing.timer.unref?.();
      return;
    }
    const timer = setTimeout(() => this.fire(boardId, sessionId), this.deps.debounceMs);
    timer.unref?.();
    this.timers.set(boardId, { timer, first: now });
  }

  dispose() {
    for (const t of this.timers.values()) clearTimeout(t.timer);
    this.timers.clear();
  }

  private fire(boardId: string, sessionId: string) {
    this.timers.delete(boardId);
    if (this.running.has(boardId)) {
      this.again.add(boardId);
      return;
    }
    void this.pass(boardId, sessionId);
  }

  async pass(boardId: string, sessionId: string): Promise<void> {
    this.running.add(boardId);
    const started = Date.now();
    let state = this.state(boardId);
    const through = state.through_seq[sessionId] ?? 0;
    const fresh = this.deps.segments(sessionId, through).slice(0, 40);
    try {
      if (!fresh.length) return;
      const earlier = this.deps.segments(sessionId, Math.max(0, through - 6)).filter((s) => s.seq <= through);
      let error: string | null = null;
      let out: StationOutput = {};
      try {
        const named = this.deps.voices?.(boardId) ?? {};
        const voices = Object.fromEntries(Object.entries(named).flatMap(([spk, v]) => (v.side ? [[spk, v.side]] : [])));
        out = await this.deps.model.run({ language: state.language, state, earlier, fresh, voices });
      } catch (e) {
        error = e instanceof Error ? e.message.slice(0, 200) : "station model failed";
      }
      state = this.state(boardId); // may have been reset meanwhile
      state = applyStation(state, fresh, out, this.deps.voices?.(boardId) ?? {});
      state.through_seq[sessionId] = fresh[fresh.length - 1].seq;
      state.passes += 1;
      state.last_pass = { ms: Date.now() - started, segments: fresh.length, at: new Date().toISOString(), error };
      this.states.set(boardId, state);
      this.deps.publish(boardId, this.pageView(boardId));
      this.deps.log?.({ stage: "station", board: boardId, ms: Date.now() - started, segments: fresh.length, error });
      const snapshot = state;
      setImmediate(() => {
        try {
          this.deps.save(boardId, snapshot);
        } catch (e) {
          this.deps.log?.({ stage: "station-save", error: e instanceof Error ? e.message : String(e) });
        }
      });
    } finally {
      this.running.delete(boardId);
      const more = this.deps.segments(sessionId, state.through_seq[sessionId] ?? 0).length > 0;
      if (this.again.delete(boardId) || more) this.schedule(boardId, sessionId);
    }
  }
}
