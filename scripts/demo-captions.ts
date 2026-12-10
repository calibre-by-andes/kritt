// First draft of captions.json for a recorded demo: rules over the timeline, text in the demo's language with English beside it.
// A person edits the draft afterwards. The text for ar and nb needs a native-speaker pass before it goes to a customer.
import { behind, topicState } from "../web/timer-math.js";
import { Replayer, meetingView, type DemoCaption, type DemoTimeline } from "../web/demo-core.js";
import { STATION } from "../src/i18n-station.ts";
import { TOPICS } from "../src/station.ts";

type Strings = Record<"opening" | "active" | "covered" | "points" | "overrun" | "ask" | "banner" | "board", [title: string, body: string]>;

const EN: Strings = {
  opening: ["Your opening card", "Before the call, Kritt turns your prep notes into opening questions and a topic order."],
  active: ["Now: {topic}", "The card lights up when the client starts on this topic. Half-filled dots mean partly covered."],
  covered: ["{topic}: covered", "Every check is green, so the card folds. Tap it to open it again."],
  points: ["Talking points from your prep", "Each card carries the points you wrote in your notes. Open one when you need it."],
  overrun: ["Running over time", "This topic is past its time window and not covered yet. The clock turns amber."],
  ask: ["Ask next", "Kritt suggests the next question for the checks that are still open, so you keep the thread."],
  banner: ["Five minutes left", "A banner warns you before the meeting ends, so you can steer to a next step."],
  board: ["The board fills in", "In parallel, Kritt writes the client's own words into the board: goals, problems, who decides."],
};
const NB: Strings = {
  opening: ["Åpningskortet ditt", "Før samtalen gjør Kritt forberedelsene dine om til åpningsspørsmål og en rekkefølge på temaene."],
  active: ["Nå: {topic}", "Kortet lyser opp når kunden kommer inn på temaet. Halvfylte prikker betyr delvis dekket."],
  covered: ["{topic}: dekket", "Alle punktene er grønne, så kortet foldes sammen. Trykk for å åpne det igjen."],
  points: ["Samtalepunkter fra forberedelsen", "Hvert kort har punktene du skrev i notatene dine. Åpne dem når du trenger dem."],
  overrun: ["Over tiden", "Temaet har brukt opp tiden sin uten å være dekket. Klokken blir gul."],
  ask: ["Spør neste", "Kritt foreslår neste spørsmål for punktene som fortsatt er åpne, så du holder tråden."],
  banner: ["Fem minutter igjen", "Et banner varsler deg før møtet er over, slik at du kan styre mot et neste steg."],
  board: ["Tavlen fylles ut", "Samtidig skriver Kritt kundens egne ord inn på tavlen: mål, problemer og hvem som bestemmer."],
};
const AR: Strings = {
  opening: ["بطاقة الافتتاح", "قبل المكالمة، يحوّل Kritt ملاحظات التحضير إلى أسئلة افتتاحية وترتيب للمحاور."],
  active: ["الآن: {topic}", "تُضاء البطاقة عندما يبدأ العميل في هذا المحور. النقاط نصف المملوءة تعني تغطية جزئية."],
  covered: ["{topic}: تمت التغطية", "كل البنود خضراء، فتُطوى البطاقة. اضغط عليها لفتحها من جديد."],
  points: ["نقاط الحديث من تحضيرك", "تحمل كل بطاقة النقاط التي كتبتها في ملاحظاتك. افتحها عندما تحتاج إليها."],
  overrun: ["تجاوز الوقت", "تجاوز هذا المحور نافذته الزمنية ولم تتم تغطيته بعد. تتحول الساعة إلى اللون الكهرماني."],
  ask: ["السؤال التالي", "يقترح Kritt السؤال التالي للبنود التي ما زالت مفتوحة حتى لا تفقد الخيط."],
  banner: ["بقيت خمس دقائق", "ينبّهك شريط قبل نهاية الاجتماع لتوجّه الحديث نحو خطوة تالية."],
  board: ["اللوحة تمتلئ", "في الوقت نفسه يكتب Kritt كلمات العميل نفسه في اللوحة: الأهداف والمشكلات وصاحب القرار."],
};
const TABLES: Record<string, Strings> = { en: EN, nb: NB, ar: AR };

const GAP_MS = 4500;
type Draft = { t_ms: number; prio: number; kind: keyof Strings; topic?: string; target: string };

const fill = (s: string, topic: string) => s.replace("{topic}", topic);
const topicIndex = (id: string) => TOPICS.findIndex((t) => t.id === id);
const titleIn = (lang: string, id: string) => (STATION as Record<string, { topics: string[] }>)[lang]?.topics[topicIndex(id)] ?? STATION.en.topics[topicIndex(id)];

/** Draft captions from a timeline. Deterministic: the same timeline gives the same captions. */
export function draftCaptions(timeline: DemoTimeline): DemoCaption[] {
  const lang = String(timeline.display_lang || "en");
  const strings = TABLES[lang] ?? EN;
  const drafts: Draft[] = [];
  const events = timeline.events.filter((e) => e.kind === "station");
  const first = events[0]?.data;

  if (first?.intro?.length) drafts.push({ t_ms: 400, prio: 0, kind: "opening", target: "#opening" });

  const active = new Set<string>();
  const covered = new Set<string>();
  let pointsDone = false;
  let askDone = false;
  const firstQuestion: Record<string, string | undefined> = Object.fromEntries((first?.topics ?? []).map((t: any) => [t.id, t.questions?.[0]]));
  for (const e of events) {
    for (const t of e.data.topics ?? []) {
      const state = topicState(t);
      if (state === "active" && !active.has(t.id) && !covered.has(t.id)) {
        active.add(t.id);
        drafts.push({ t_ms: e.t_ms, prio: 3, kind: "active", topic: t.id, target: t.id });
      }
      if (state === "done" && !covered.has(t.id)) {
        covered.add(t.id);
        active.add(t.id);
        drafts.push({ t_ms: e.t_ms, prio: 4, kind: "covered", topic: t.id, target: t.id });
      }
      if (!pointsDone && state === "active" && t.points?.length) {
        pointsDone = true;
        drafts.push({ t_ms: e.t_ms + 1, prio: 5, kind: "points", topic: t.id, target: `.box[data-topic="${t.id}"] details.pts` });
      }
      if (!askDone && state === "active" && t.questions?.length && t.questions[0] !== firstQuestion[t.id]) {
        askDone = true;
        drafts.push({ t_ms: e.t_ms + 2, prio: 6, kind: "ask", topic: t.id, target: `.box[data-topic="${t.id}"] .qs` });
      }
    }
  }

  const board = timeline.events.find((e) => e.kind === "board" && e.data?.items?.length);
  if (board) drafts.push({ t_ms: board.t_ms + 3, prio: 7, kind: "board", target: "#boardsum" });

  // The clock: the first moment the topic in progress is past its window and not covered.
  const replay = new Replayer(timeline);
  for (let t = 0; t <= timeline.duration_ms; t += 1000) {
    const view = meetingView(replay.advance(t).view, timeline);
    if (view && behind(view, t)) {
      drafts.push({ t_ms: t, prio: 2, kind: "overrun", target: "#clock" });
      break;
    }
  }
  const bannerAt = ((Number(timeline.meeting_min) || 45) - 5) * 60000;
  if (bannerAt > 0 && bannerAt < timeline.duration_ms - 2000) drafts.push({ t_ms: bannerAt, prio: 1, kind: "banner", target: "#banner5" });

  drafts.sort((a, b) => a.t_ms - b.t_ms || a.prio - b.prio);
  const out: DemoCaption[] = [];
  let last = -Infinity;
  for (const d of drafts) {
    const t_ms = Math.max(d.t_ms, last + GAP_MS);
    if (t_ms > timeline.duration_ms - 1500) continue;
    last = t_ms;
    const [title, body] = strings[d.kind];
    const caption: DemoCaption = { t_ms, title: fill(title, d.topic ? titleIn(lang, d.topic) : ""), body: fill(body, d.topic ? titleIn(lang, d.topic) : ""), target: d.target };
    if (lang !== "en") caption.en = { title: fill(EN[d.kind][0], d.topic ? titleIn("en", d.topic) : ""), body: fill(EN[d.kind][1], d.topic ? titleIn("en", d.topic) : "") };
    out.push(caption);
  }
  return out;
}
