// The four guided demos. Each one is precomputed: a script, a timeline and captions. Nothing here calls a model or a speech
// service. The timeline stores the same objects the live screen and the Present window already draw (a business case, a Say next
// line, a projectCase view). scripts/build-live-demos.ts writes the folders. The shipped audio.mp3 files are ElevenLabs
// eleven_multilingual_v2. scripts/voice-demos.ts can build them again from the voice ids in meta.json.
import { finalize, type BusinessCase, type FactorKey, type Kpi, type Leaf, type Metric, type NextStep, type Row, type Source, type Status, type TackleItem } from "../src/business-case-model.ts";
import { assertPresentSafe, blankView, hasPrice, projectCase, type PresentPhase, type PresentPick, type PresentView } from "../src/case-present.ts";
import type { DemoCaption, DemoTimeline } from "../web/demo-core.js";

const DAY = "2026-11-18";
const PREP_DAY = "2026-11-01";

export const LIVE_DEMO_IDS = ["harbor-workshop", "en-discovery-calderwell", "nb-kickoff-fjellbro", "present-whole-case"] as const;

type Side = "seller" | "client";
type Speaker = { id: string; name: string; title: string; side: Side; eleven_voice: string; eleven_voice_id: string };
type Who = { name: string; title: string };
type Coach = { say: string; why: string; type: "open" | "probe" | "confirm" | "share" | "close"; alternatives: string[]; phase: string };
type Cap = { title: string; body: string; target: string; en?: { title: string; body: string } };
type Turn = {
  phase: string;
  who: string;
  text: string;
  /** Seconds from the start. Set on the short Present walk; the others are laid into phase windows. */
  at?: number;
  slot?: number;
  stage?: number;
  coach?: Coach;
  present?: { phase: PresentPick; hidden?: string[]; paused?: boolean; blank?: boolean; stage?: number };
  caption?: Cap;
};
type PhaseWin = { id: string; minutes: number };
type Laid = Turn & { start: number; end: number };

const r1 = (n: number) => Math.round(n * 10) / 10;
const noKpi = (): Kpi => ({ metric: "", baseline: "", target: "", by_when: "" });
const EN_TITLES = {
  corporate_objective: "Corporate objective",
  mission_critical_priorities: "Mission-critical priorities",
  power: "Power",
  plan: "Plan",
};
const NB_TITLES = {
  corporate_objective: "Mål for selskapet",
  mission_critical_priorities: "Prioriteringer",
  power: "Hvem som bestemmer",
  plan: "Planen",
};

function base(id: string, status: Status, quote: string, who: Who | null, kind: "meeting" | "prep"): { id: string; status: Status; sources: Source[]; last_confirmed_at: string | null } {
  const known = status === "confirmed" || status === "hypothesis";
  const source: Source | null = !known || !quote ? null : kind === "prep"
    ? { prep_case_id: "prep", quote, date: PREP_DAY, label: "Prep notes" }
    : { meeting_board_id: "demo", quote, date: DAY, ...(who ? { speaker: { name: who.name, title: who.title } } : {}) };
  return { id, status, sources: source ? [source] : [], last_confirmed_at: status === "confirmed" ? DAY : null };
}
function leaf(id: string, status: Status, text: string, quote = "", who: Who | null = null, kind: "meeting" | "prep" = "meeting"): Leaf {
  return { ...base(id, status, quote, who, kind), text: status === "unknown" ? "" : text };
}
const unknown = (id: string): Leaf => leaf(id, "unknown", "");

function seal(bc: BusinessCase, tackle: TackleItem[]): BusinessCase {
  const out = finalize(structuredClone(bc));
  out.tackle_next = tackle;
  return out;
}

function room(bc: BusinessCase, language: string, phase: PresentPick, opts?: { hidden?: string[]; paused?: boolean; blank?: boolean }): PresentView {
  if (opts?.blank) {
    const view = blankView(language, "live", "harbor");
    assertPresentSafe(view);
    return view;
  }
  const view = projectCase(bc, { language, brand: "harbor", mode: "live", phase, hidden: opts?.hidden });
  const out = opts?.paused ? { ...view, paused: true } : view;
  assertPresentSafe(out);
  return out;
}

function lay(turns: Turn[], phases: PhaseWin[], targetSec: number): { lines: Laid[]; durationSec: number } {
  if (turns.every((t) => typeof t.at === "number")) {
    const lines = turns.map((t) => {
      const start = t.at as number;
      const speech = Math.min((t.slot ?? 12) - 0.35, Math.max(2.1, t.text.length / 14));
      return { ...t, start: r1(start), end: r1(start + speech) };
    });
    return { lines, durationSec: targetSec };
  }
  const total = phases.reduce((a, p) => a + p.minutes, 0);
  let cursor = 0;
  const windows = phases.map((p) => {
    const dur = (p.minutes / total) * targetSec;
    const w = { id: p.id, start: cursor, end: cursor + dur };
    cursor += dur;
    return w;
  });
  const lines: Laid[] = [];
  for (const w of windows) {
    const group = turns.filter((t) => t.phase === w.id);
    if (!group.length) continue;
    const slot = (w.end - w.start) / group.length;
    group.forEach((t, i) => {
      const start = w.start + i * slot;
      const speech = Math.min(slot - 0.3, Math.max(2.1, t.text.length / 14));
      lines.push({ ...t, start: r1(start), end: r1(Math.min(w.end - 0.15, start + speech)) });
    });
  }
  return { lines, durationSec: targetSec };
}

const FIRST: PhaseWin[] = [
  { id: "purpose", minutes: 2 },
  { id: "introductions", minutes: 5 },
  { id: "discovery", minutes: 12 },
  { id: "show", minutes: 6 },
  { id: "next_step", minutes: 5 },
];
const WORKSHOP: PhaseWin[] = [
  { id: "objective", minutes: 10 },
  { id: "priorities", minutes: 12 },
  { id: "challenges", minutes: 25 },
  { id: "value", minutes: 15 },
  { id: "plan", minutes: 13 },
];

function scriptOf(id: string, lang: string, title: string, lines: Laid[]): string {
  const body = lines.map((l) => `[${l.start.toFixed(1)}-${l.end.toFixed(1)}] ${l.who}: ${l.text}`).join("\n");
  return `# id: ${id}\n# lang: ${lang}\n# title: ${title}\n\n${body}\n`;
}

type Built = {
  id: string;
  meta: Record<string, unknown>;
  script: string;
  prep: string;
  timeline: DemoTimeline;
  captions: DemoCaption[];
};

function pack(o: {
  id: string;
  lang: string;
  langLabel: string;
  title: string;
  industry: string;
  company: string;
  meetingType: string;
  slotMin: number;
  targetSec: number;
  phases: PhaseWin[];
  speakers: Speaker[];
  titles: Record<string, string>;
  turns: Turn[];
  caseAt: (stage: number) => BusinessCase;
  marksAt: (stage: number) => Record<string, string>;
  prep: string;
  blurb: string;
}): Built {
  const { lines, durationSec } = lay(o.turns, o.phases, o.targetSec);
  const events: DemoTimeline["events"] = [];
  const captions: DemoCaption[] = [];
  lines.forEach((line, index) => {
    const sp = o.speakers.find((s) => s.id === line.who);
    if (!sp) throw new Error(`${o.id}: unknown speaker ${line.who}`);
    const t = Math.round(line.start * 1000);
    events.push({
      t_ms: t,
      kind: "segment",
      data: {
        line: index + 1,
        speaker: sp.name,
        side: sp.side,
        text: line.text,
        lang: o.lang,
        voice: { spk: sp.id, side: sp.side, guess: false },
        start_ms: t,
        end_ms: Math.round(line.end * 1000),
      },
    });
    const stage = line.stage;
    if (stage != null) {
      const bc = o.caseAt(stage);
      events.push({ t_ms: t, kind: "case", data: { bc, marks: o.marksAt(stage), tackle: bc.tackle_next, titles: o.titles } });
    }
    if (line.coach) events.push({ t_ms: t, kind: "coach", data: line.coach });
    if (line.present) {
      const presentStage = line.present.stage ?? stage;
      if (presentStage == null) throw new Error(`${o.id}: present without a stage`);
      events.push({
        t_ms: t,
        kind: "present",
        data: room(o.caseAt(presentStage), o.lang, line.present.phase, line.present),
      });
    }
    if (line.caption) captions.push({ t_ms: t, ...line.caption });
  });
  captions.sort((a, b) => a.t_ms - b.t_ms);
  for (let i = 1; i < captions.length; i++) {
    if (captions[i].t_ms < captions[i - 1].t_ms + 4000) throw new Error(`${o.id}: captions closer than 4s at ${captions[i].t_ms}`);
  }
  if (captions.some((c) => c.t_ms >= durationSec * 1000)) throw new Error(`${o.id}: caption past the end`);
  const timeline: DemoTimeline = {
    id: o.id,
    lang: o.lang,
    lang_label: o.langLabel,
    display_lang: o.lang,
    title: o.title,
    industry: o.industry,
    duration_ms: Math.round(durationSec * 1000),
    meeting_min: Math.max(1, Math.round(durationSec / 60)),
    audio: false,
    surface: "live",
    llm: "precomputed",
    fictional: true,
    speakers: o.speakers.map((s) => ({ id: s.id, name: s.name, title: s.title, side: s.side, eleven_voice: s.eleven_voice, eleven_voice_id: s.eleven_voice_id })),
    meeting: { type: o.meetingType, slot_min: o.slotMin, compressed: true, company: o.company },
    prep: null,
    events,
  };
  const blob = JSON.stringify({ timeline, captions, prep: o.prep, script: lines.map((l) => l.text).join("\n") });
  if (hasPrice(blob)) throw new Error(`${o.id}: a price slipped into the demo`);
  const meta = {
    id: o.id,
    lang: o.lang,
    board: o.lang,
    title: o.title,
    industry: o.industry,
    duration_s: Math.round(durationSec),
    surface: "live",
    audio: "silent",
    note: "Fictional. No real client, no prices.",
    fictional: "Invented companies and people. Harbor is the seller. No real client and no prices.",
    blurb: o.blurb,
    voices: Object.fromEntries(o.speakers.map((s) => [s.id, { name: s.name, side: s.side, title: s.title, eleven_voice: s.eleven_voice, eleven_voice_id: s.eleven_voice_id }])),
    tts: {
      provider: "ElevenLabs",
      model: "eleven_multilingual_v2",
      status: "voiced",
      command: "ELEVENLABS_API_KEY=… npx tsx scripts/voice-demos.ts",
    },
  };
  return { id: o.id, meta, script: scriptOf(o.id, o.lang, o.title, lines), prep: o.prep, timeline, captions };
}

const coach = (say: string, why: string, type: Coach["type"], phase: string): Coach => ({ say, why, type, alternatives: [], phase });

// ---------- Harbor workshop: Myrvik Havn (fictional) ----------

const ELINE: Who = { name: "Eline Voss", title: "Harbour director, Myrvik Havn" };
const PETTER: Who = { name: "Petter Aune", title: "Operations lead, Myrvik Havn" };

const W_OBJ_PREP = "Berth time should fall before the summer season.";
const W_SUMMER = "Summer passenger staffing is the other programme we think they care about.";
const W_BUY = "A change like this goes to the harbour board after operations has seen it.";
const W_OBJ = "We need every berth turned around in a day, not three, before the summer season.";
const W_KPI = "Average stay is three days today, and it has to be one day by June.";
const W_PRI = "The crane programme has to succeed, or the ships wait anyway.";
const W_CH = "We only find a crane fault when a ship is already alongside.";
const W_IN = "We have talked about one fault log the shift leads fill in at handover, but the leads have not agreed it.";
const W_MUST = "A fix has to show the fault on the screen the shift lead already uses.";
const W_VAL = "Unplanned crane stops run at about six a month. Two a month would feel like a real change.";
const W_DM = "I recommend the change, and the harbour board signs. The chair is not in this room.";
const W_PLAN = "I will send the crane log sample by Friday, and Petter will bring the shift leads next time.";

function workshopRow(opts: { challenge: boolean; initiative: boolean; metric: boolean; must: boolean }): Row {
  return {
    id: "row1",
    mcp_id: "mcp1",
    challenge: opts.challenge
      ? { ...base("ch1", "confirmed", W_CH, PETTER, "meeting"), text: "Crane faults show up only when a ship is already alongside.", kpi: noKpi(), consequence_of_inaction: "Ships wait at the quay." }
      : { ...unknown("ch1"), text: "", kpi: noKpi(), consequence_of_inaction: "" },
    initiative: opts.initiative
      ? { ...base("in1", "hypothesis", W_IN, PETTER, "meeting"), name: "One fault log at handover", kpi: noKpi(), milestone: { text: "Shift leads try it for two weeks", date: "June" }, owner: "Petter Aune", timeline: "" }
      : { ...unknown("in1"), name: "", kpi: noKpi(), milestone: { text: "", date: "" }, owner: "", timeline: "" },
    our_resource_plan: unknown("res1"),
    anticipated_roi: unknown("roi1"),
    fix_picture: {
      must_do: opts.must ? leaf("must1", "confirmed", "Show the fault on the screen the shift lead already uses.", W_MUST, PETTER) : unknown("must1"),
      our_match: unknown("match1"),
      why_us: unknown("why1"),
    },
    value: {
      metrics: opts.metric ? [{ ...base("met1", "confirmed", W_VAL, PETTER, "meeting"), name: "Unplanned crane stops", baseline: "six a month", target: "two a month" } satisfies Metric] : [],
      figure: unknown("fig1"),
      personal_value: [],
    },
  };
}

function workshopCase(stage: number): BusinessCase {
  const objConf = stage >= 1;
  const crane = stage >= 2;
  const challenge = stage >= 3;
  const initiative = stage >= 3;
  const deep = stage >= 4;
  const plan = stage >= 5;
  const scores = {
    fit: deep ? 3 : 1,
    value: deep ? 3 : 1,
    power: plan ? 2 : 0,
    plan: plan ? 3 : 1,
    weakest: "power" as FactorKey,
  };
  const bc: BusinessCase = {
    corporate_objective: objConf
      ? { ...base("obj", "confirmed", W_OBJ, ELINE, "meeting"), text: "Every berth turned around in a day, not three, before the summer season.", flavour: "quality_reliability", kpi: { metric: "Average berth stay", baseline: "three days", target: "one day", by_when: "June" } }
      : { ...base("obj", "hypothesis", W_OBJ_PREP, null, "prep"), text: "Berth time falls before the summer season.", flavour: "", kpi: noKpi() },
    mission_critical_priorities: [
      ...(crane ? [{ ...base("mcp1", "confirmed", W_PRI, PETTER, "meeting"), name: "Winter maintenance of the quay cranes", owner_lob: "Operations", kpi: noKpi() }] : []),
      { ...base("mcp2", "hypothesis", W_SUMMER, null, "prep"), name: "Summer passenger staffing", owner_lob: "Harbour services", kpi: noKpi() },
    ],
    rows: challenge ? [workshopRow({ challenge, initiative, metric: deep, must: deep })] : [],
    power: {
      decision_maker: plan ? leaf("dm", "confirmed", "The harbour board signs. Eline recommends.", W_DM, ELINE) : unknown("dm"),
      budget_holder: unknown("bh"),
      influencers: [],
      blockers: [],
      how_they_buy: leaf("buy", "hypothesis", "Operations sees it, then the harbour board.", W_BUY, null, "prep"),
    },
    plan: {
      next_step: plan
        ? ({ ...base("next", "confirmed", W_PLAN, ELINE, "meeting"), text: "Eline sends the crane log sample by Friday. Petter brings the shift leads next time.", owner: "Eline Voss", date: "Friday" } satisfies NextStep)
        : ({ ...unknown("next"), owner: "", date: "" } as NextStep),
      mutual_plan: plan ? [leaf("mut1", "confirmed", "Shift leads sit with the fault log before the next workshop.", W_PLAN, ELINE)] : [],
      decision_timeline: unknown("when"),
    },
    people: [],
    scores,
    tackle_next: [],
  };
  const tackle: TackleItem[] = plan
    ? [
        { id: "tn1", level: "power", item_id: "bh", text: "Whose budget pays is still open.", question: "Whose budget would pay for a change like this?" },
        { id: "tn2", level: "challenge_initiative", item_id: "in1", text: "The fault log is still a hypothesis.", question: "What would the shift leads need before they agree the log?" },
        { id: "tn3", level: "mission_critical_priorities", item_id: "mcp2", text: "Summer staffing is still a draft from prep.", question: "Does summer staffing belong in this case, or not?" },
      ]
    : [
        { id: "tn1", level: "corporate_objective", item_id: "obj", text: objConf ? "The measure is in. The programmes are next." : "The objective is still our draft.", question: objConf ? "Which programme has to succeed for that to happen?" : "What do you answer for this year, in your words?" },
        { id: "tn2", level: "power", item_id: "dm", text: "Who signs is not known yet.", question: "Who signs a change like this?" },
        { id: "tn3", level: "plan", item_id: "next", text: "No next step yet.", question: "What will each of you do before we meet again?" },
      ];
  return seal(bc, tackle);
}

function workshopMarks(stage: number): Record<string, string> {
  const m: Record<string, string> = {};
  if (stage >= 1) m.obj = "confirmed";
  if (stage >= 2) m.mcp1 = "confirmed";
  if (stage >= 3) { m.ch1 = "confirmed"; m.in1 = "heard"; }
  if (stage >= 4) { m.met1 = "confirmed"; m.must1 = "confirmed"; }
  if (stage >= 5) { m.dm = "confirmed"; m.next = "confirmed"; m.mut1 = "confirmed"; }
  return m;
}

const WORKSHOP_SPEAKERS: Speaker[] = [
  { id: "sigrid", name: "Sigrid Holm", title: "Facilitator, Harbor", side: "seller", eleven_voice: "Alice - Clear, Engaging Educator", eleven_voice_id: "Xb7hH8MSUJpSbSDYk0k2" },
  { id: "eline", name: "Eline Voss", title: "Harbour director, Myrvik Havn", side: "client", eleven_voice: "Laura - Calm Warm British female", eleven_voice_id: "nLLW6LkVhmOg5RTpbnYS" },
  { id: "petter", name: "Petter Aune", title: "Operations lead, Myrvik Havn", side: "client", eleven_voice: "Archer - Conversational", eleven_voice_id: "Fahco4VZzobUeiPqni1S" },
];

function harborWorkshop(): Built {
  const show = (phase: PresentPhase | "all", stage: number): Turn["present"] => ({ phase, stage });
  const turns: Turn[] = [
    { phase: "objective", who: "sigrid", text: "Welcome to Myrvik. I am Sigrid from Harbor. Before we start, is it all right if a note-taker writes while we talk?", stage: 0, coach: coach("Ask Eline whether a written note of the session is all right, then stop and let her answer.", "Consent before anything else.", "open", "Their objective"), present: show("objective", 0), caption: { title: "Say next", body: "The coach offers one line for this moment. It is seeded from the case, and it changes as the room talks. Nothing here calls a model while you watch.", target: "#say" } },
    { phase: "objective", who: "eline", text: "Yes, that is fine. Please go ahead." },
    { phase: "objective", who: "sigrid", text: "Thank you. There is a draft objective on the screen, from your annual note. It is a hypothesis until you say it. Eline, what do you answer for this year?", caption: { title: "A hypothesis, from prep", body: "The dashed line is ours, from the prep notes. It is not confirmed. Only Eline's own words can make it solid.", target: "#casepane" } },
    { phase: "objective", who: "eline", text: W_OBJ, stage: 1, coach: coach("Say the measure back only after she names it. Ask what number moves, and by when.", "The objective is confirmed. The measure is still open.", "probe", "Their objective"), present: show("objective", 1), caption: { title: "Confirmed, in her words", body: "Eline said it plainly, so the objective turns solid. A nod from the room would not have done that.", target: "#casepane" } },
    { phase: "objective", who: "eline", text: W_KPI },
    { phase: "priorities", who: "sigrid", text: "Petter, which programme has to succeed for that objective to be real?" },
    { phase: "priorities", who: "petter", text: W_PRI, stage: 2, present: show("priorities", 2), coach: coach("Ask what gets in the way of the crane programme today. Stay on that one programme.", "One priority is confirmed. Summer staffing is still a draft.", "probe", "Priorities"), caption: { title: "The 75 minute plan", body: "This replay is about six minutes. The bar is the real workshop plan, compressed: objective, priorities, challenges, value, then the plan.", target: "#pulse" } },
    { phase: "challenges", who: "sigrid", text: "What gets in the way of that programme today?" },
    { phase: "challenges", who: "petter", text: W_CH, stage: 3, present: show("challenges", 3), coach: coach("He has not agreed the fault log. Leave it as a draft and ask what a fix must do for the shift lead.", "A challenge is confirmed. The initiative is only a hypothesis.", "confirm", "Challenges and initiatives"), caption: { title: "Present, for the room", body: "Present is the second screen. It shows this phase only, in their words. A draft asks 'is this right?'. Power, scores and prices stay off it.", target: "#present" } },
    { phase: "challenges", who: "sigrid", text: "Is there already something in motion against that?" },
    { phase: "challenges", who: "petter", text: W_IN },
    { phase: "challenges", who: "sigrid", text: "What must a fix do, in your words, for the shift lead to actually use it?" },
    { phase: "challenges", who: "petter", text: W_MUST },
    { phase: "value", who: "sigrid", text: "What number would tell you the programme is working?" },
    { phase: "value", who: "petter", text: W_VAL, stage: 4, present: show("value", 4), coach: coach("The value number is theirs now. Before a next step, ask who signs.", "Fit and Value moved because a client said what a fix must do, and which number moves.", "probe", "Value"), caption: { title: "Fit, Value, Power, Plan", body: "The four scores sit on the case. They cannot run ahead of the evidence: Fit and Value just moved, Power is still the weak one.", target: "#casepane .qstrip" } },
    { phase: "plan", who: "sigrid", text: "Eline, who signs a change like this?" },
    { phase: "plan", who: "eline", text: W_DM },
    { phase: "plan", who: "sigrid", text: "Then let us leave with a next step you both own." },
    { phase: "plan", who: "eline", text: W_PLAN, stage: 5, present: show("plan", 5), coach: coach("The next step has an owner and a day. Put the whole case up and ask them what is wrong.", "Plan is confirmed. One line is still a draft.", "close", "Plan") },
    { phase: "plan", who: "sigrid", text: "I am putting the whole case on the screen, including the line that is still a draft. Tell us what is not right.", present: { phase: "all", stage: 5 }, caption: { title: "Whole case", body: "Whole case stacks every phase. Empty phases would say 'Not heard yet'. Here the fault log and summer staffing are still drafts, shown dashed.", target: "#present .pr-whole" } },
    { phase: "plan", who: "petter", text: "The fault log is still a draft. Do not treat it as agreed." },
    { phase: "plan", who: "eline", text: "The rest is what we said. We have not really opened summer staffing." },
  ];
  return pack({
    id: "harbor-workshop",
    lang: "en",
    langLabel: "English",
    title: "Harbor workshop at Myrvik Havn (fictional)",
    industry: "Municipal harbour, fictional",
    company: "Myrvik Havn",
    meetingType: "workshop",
    slotMin: 75,
    targetSec: 360,
    phases: WORKSHOP,
    speakers: WORKSHOP_SPEAKERS,
    titles: EN_TITLES,
    turns,
    caseAt: workshopCase,
    marksAt: workshopMarks,
    blurb: "A 75 minute workshop, compressed to about six minutes. The case, Say next and the Present window, including Whole case, fill in as the room talks.",
    prep: `# Myrvik Havn

Fictional municipal harbour. Prep for a 75 minute workshop. No prices.

## Drafts to test with them
${W_OBJ_PREP}
${W_SUMMER}
${W_BUY}

## How we will run the room
Sigrid facilitates. The Present window shows one phase at a time, then the whole case. Only Eline's or Petter's own words confirm a line.
`,
  });
}

// ---------- English discovery: Calderwell Clinics (fictional), four voices ----------

const MARA: Who = { name: "Mara Ellison", title: "Account lead, Harbor" };
const JON: Who = { name: "Jon Park", title: "Clinic operations, Harbor" };
const HELEN: Who = { name: "Helen Crowe", title: "Chief operating officer, Calderwell Clinics" };
const ADEEL: Who = { name: "Adeel Rahman", title: "Head of clinic operations, Calderwell Clinics" };

const D_OBJ_PREP = "Same-day discharge for every day-surgery patient.";
const D_PRI_PREP = "Recovery rooms turn around faster between cases.";
const D_BUY = "A clinical change is reviewed by the board after operations has tried it on one ward.";
const D_OBJ = "Every day-surgery patient is home the same day, and the waiting list stops growing.";
const D_PRI = "The recovery rooms have to turn around faster between cases, or the list never moves.";
const D_CH = "Recovery notes sit in three systems, so the next patient waits while a nurse retypes them.";
const D_IN = "One recovery note the ward and the clinic both see.";
const D_MUST = "A fix has to work on the ward screens we already have. Staff will not learn another login.";
const D_VAL = "The median wait in recovery is forty minutes. Fifteen minutes would clear the list pressure.";
const D_DM = "I recommend, but the clinical board signs. Doctor Shah chairs it, and she is not on this call.";
const D_NEXT = "Jon visits one ward with Adeel next Tuesday, and I introduce Doctor Shah the week after.";

function discoveryRow(opts: { challenge: boolean; initiative: boolean; must: boolean; metric: boolean }): Row {
  return {
    id: "row1",
    mcp_id: "mcp1",
    challenge: opts.challenge
      ? { ...base("ch1", "confirmed", D_CH, ADEEL, "meeting"), text: "Recovery notes sit in three systems, so the next patient waits on a retype.", kpi: noKpi(), consequence_of_inaction: "The list keeps growing." }
      : { ...unknown("ch1"), text: "", kpi: noKpi(), consequence_of_inaction: "" },
    initiative: opts.initiative
      ? { ...base("in1", "hypothesis", D_IN, JON, "meeting"), name: "One recovery note for the ward and the clinic", kpi: noKpi(), milestone: { text: "", date: "" }, owner: "", timeline: "" }
      : { ...unknown("in1"), name: "", kpi: noKpi(), milestone: { text: "", date: "" }, owner: "", timeline: "" },
    our_resource_plan: unknown("res1"),
    anticipated_roi: unknown("roi1"),
    fix_picture: {
      must_do: opts.must ? leaf("must1", "confirmed", "Work on the ward screens they already have.", D_MUST, ADEEL) : unknown("must1"),
      our_match: unknown("match1"),
      why_us: unknown("why1"),
    },
    value: {
      metrics: opts.metric ? [{ ...base("met1", "confirmed", D_VAL, HELEN, "meeting"), name: "Median wait in recovery", baseline: "forty minutes", target: "fifteen minutes" } satisfies Metric] : [],
      figure: unknown("fig1"),
      personal_value: [],
    },
  };
}

function discoveryCase(stage: number): BusinessCase {
  const obj = stage >= 1;
  const pri = stage >= 2;
  const ch = stage >= 3;
  const shown = stage >= 4;
  const value = stage >= 5;
  const plan = stage >= 6;
  const bc: BusinessCase = {
    corporate_objective: obj
      ? { ...base("obj", "confirmed", D_OBJ, HELEN, "meeting"), text: "Every day-surgery patient home the same day, and the waiting list stops growing.", flavour: "quality_reliability", kpi: { metric: "Waiting list", baseline: "growing", target: "flat", by_when: "this year" } }
      : { ...base("obj", "hypothesis", D_OBJ_PREP, null, "prep"), text: "Same-day discharge for every day-surgery patient.", flavour: "", kpi: noKpi() },
    mission_critical_priorities: [
      pri
        ? { ...base("mcp1", "confirmed", D_PRI, ADEEL, "meeting"), name: "Faster turnaround of the recovery rooms", owner_lob: "Clinic operations", kpi: noKpi() }
        : { ...base("mcp1", "hypothesis", D_PRI_PREP, null, "prep"), name: "Faster turnaround of the recovery rooms", owner_lob: "Clinic operations", kpi: noKpi() },
    ],
    rows: ch ? [discoveryRow({ challenge: ch, initiative: shown, must: shown, metric: value })] : [],
    power: {
      decision_maker: plan ? leaf("dm", "confirmed", "The clinical board signs. Doctor Shah chairs it.", D_DM, HELEN) : unknown("dm"),
      budget_holder: unknown("bh"),
      influencers: [],
      blockers: [],
      how_they_buy: leaf("buy", "hypothesis", "The board reviews a change after one ward has tried it.", D_BUY, null, "prep"),
    },
    plan: {
      next_step: plan
        ? ({ ...base("next", "confirmed", D_NEXT, HELEN, "meeting"), text: "Jon visits one ward with Adeel next Tuesday. Helen introduces Doctor Shah the week after.", owner: "Helen Crowe", date: "next Tuesday" } satisfies NextStep)
        : ({ ...unknown("next"), owner: "", date: "" } as NextStep),
      mutual_plan: plan ? [leaf("mut1", "confirmed", "Adeel walks one ward with Jon before Doctor Shah is introduced.", D_NEXT, HELEN)] : [],
      decision_timeline: unknown("when"),
    },
    people: [],
    scores: { fit: shown ? 3 : 1, value: value ? 3 : 1, power: plan ? 2 : 0, plan: plan ? 3 : 1, weakest: "power" },
    tackle_next: [],
  };
  const tackle: TackleItem[] = [
    { id: "tn1", level: "power", item_id: plan ? "bh" : "dm", text: plan ? "Who pays is still open. Doctor Shah has not spoken." : "Who signs is still open.", question: plan ? "What does Doctor Shah need to see from the one ward?" : "Who signs a change like this?" },
    { id: "tn2", level: "challenge_initiative", item_id: "in1", text: shown ? "The shared note is still our hypothesis." : "The challenge is not in their words yet.", question: "Is one shared recovery note actually what you want?" },
    { id: "tn3", level: "plan", item_id: "next", text: plan ? "The visit is agreed. The decision date is not." : "No next step yet.", question: "When does the clinical board need to decide?" },
  ];
  return seal(bc, tackle);
}

function discoveryMarks(stage: number): Record<string, string> {
  const m: Record<string, string> = {};
  if (stage >= 1) m.obj = "confirmed";
  if (stage >= 2) m.mcp1 = "confirmed";
  if (stage >= 3) m.ch1 = "confirmed";
  if (stage >= 4) { m.in1 = "heard"; m.must1 = "confirmed"; }
  if (stage >= 5) m.met1 = "confirmed";
  if (stage >= 6) { m.dm = "confirmed"; m.next = "confirmed"; m.mut1 = "confirmed"; }
  return m;
}

function englishDiscovery(): Built {
  const turns: Turn[] = [
    { phase: "purpose", who: "mara", text: "Helen, Adeel, thank you. I am Mara Ellison from Harbor, and Jon Park is with me. May we keep a written note of this call?", stage: 0, coach: coach("Ask for a note of the call, then wait. Do not open the case until she answers.", "Start of a first meeting.", "open", "Purpose"), present: { phase: "objective", stage: 0 } },
    { phase: "purpose", who: "helen", text: "Yes, a note is fine." },
    { phase: "introductions", who: "mara", text: "I look after the account. Jon sits with clinic operations.", caption: { title: "Four voices, named and sided", body: "Each line is labelled with the person's name and a side: Our side or Client. Mara and Jon are Harbor. Helen and Adeel are Calderwell.", target: "#log" } },
    { phase: "introductions", who: "jon", text: "Jon Park. I will mostly listen until we get to how a ward actually runs." },
    { phase: "introductions", who: "helen", text: "Helen Crowe. I am chief operating officer for Calderwell Clinics." },
    { phase: "introductions", who: "adeel", text: "Adeel Rahman. I run clinic operations, the wards and the recovery rooms." },
    { phase: "discovery", who: "mara", text: "We drafted an objective from your public report. It stays a hypothesis until you say it. Helen, what does this year have to show?", caption: { title: "Hypothesis, then confirmed", body: "The case opens on our draft. When Helen says the objective in her own words, that line flips to Confirmed. Adeel's priority does the same. A seller's sentence never does.", target: "#casepane" } },
    { phase: "discovery", who: "helen", text: D_OBJ, stage: 1, present: { phase: "objective", stage: 1 }, coach: coach("The objective is hers now. Ask Adeel which programme has to move for the list to stop growing.", "Confirmed objective. Priority is still a hypothesis.", "probe", "Discovery") },
    { phase: "discovery", who: "adeel", text: D_PRI, stage: 2 },
    { phase: "discovery", who: "mara", text: "What makes that turnaround hard today?" },
    { phase: "discovery", who: "adeel", text: D_CH, stage: 3, coach: coach("Stay with the retype. Do not pitch. When he has finished, Jon can offer one reading and ask if it is right.", "The challenge is confirmed. Fit is still open.", "probe", "Discovery") },
    { phase: "show", who: "jon", text: "One recovery note the ward and the clinic both see. That is our reading, not yours yet.", stage: 4 },
    { phase: "show", who: "adeel", text: D_MUST, present: { phase: "challenges", stage: 4 }, caption: { title: "Fit moves on his words", body: "Adeel said what a fix must do. Fit can rise. Jon's line about one shared note stays a hypothesis, so the projector shows it dashed.", target: "#casepane .qstrip" } },
    { phase: "show", who: "helen", text: D_VAL, stage: 5, present: { phase: "value", stage: 5 }, coach: coach("She gave the number. Ask who signs before you propose the visit.", "Value is confirmed. Power is the weak score.", "probe", "Show"), caption: { title: "Value, in her number", body: "Helen named the wait, from forty minutes toward fifteen. Value moves. There is still no price anywhere in the case.", target: "#present" } },
    { phase: "next_step", who: "mara", text: "Who signs a change like this, and who else has to be in the room?" },
    { phase: "next_step", who: "helen", text: D_DM, stage: 6, caption: { title: "Power, still the weak one", body: "Helen confirmed that the clinical board signs, and that Doctor Shah is not here. Power moves, and it stays the weakest of the four until she has spoken.", target: "#casepane .qs.weak" } },
    { phase: "next_step", who: "mara", text: "Then the useful next step is a ward, not a proposal. What if Jon sits with Adeel on one ward, and you introduce Doctor Shah after that?" },
    { phase: "next_step", who: "helen", text: D_NEXT, coach: coach("She agreed the ward visit and the introduction. Confirm the owners and stop.", "Plan is confirmed. The decision date is still open.", "close", "Next step"), caption: { title: "Plan, with owners", body: "The next step is confirmed: Jon with Adeel next Tuesday, then Doctor Shah. Say next closes on that, and does not keep selling.", target: "#say" } },
  ];
  return pack({
    id: "en-discovery-calderwell",
    lang: "en",
    langLabel: "English",
    title: "Discovery call with Calderwell Clinics (fictional)",
    industry: "Day-surgery clinics, fictional",
    company: "Calderwell Clinics",
    meetingType: "first",
    slotMin: 30,
    targetSec: 330,
    phases: FIRST,
    speakers: [
      { id: "mara", ...MARA, side: "seller", eleven_voice: "Mel - Warm, Professional, Educational, Informative", eleven_voice_id: "S4nguEX1VTAu3fNbnGzT" },
      { id: "jon", ...JON, side: "seller", eleven_voice: "Chris - Charming, Down-to-Earth", eleven_voice_id: "iP95p4xoKVk53GoZ742B" },
      { id: "helen", ...HELEN, side: "client", eleven_voice: "Ria - Studio Quality", eleven_voice_id: "nVNTDFWUnYkCOXkCfwNc" },
      { id: "adeel", ...ADEEL, side: "client", eleven_voice: "Eric - Smooth, Trustworthy", eleven_voice_id: "cjVigY5qzO86Huf0OWal" },
    ],
    titles: EN_TITLES,
    turns,
    caseAt: discoveryCase,
    marksAt: discoveryMarks,
    blurb: "Four voices, two Harbor and two Calderwell. Names and sides are labelled. The case fills in live: Confirmed against Hypothesis, and Fit, Value, Power, Plan.",
    prep: `# Calderwell Clinics

Fictional group of day-surgery clinics. First meeting. No prices.

## Drafts to test
${D_OBJ_PREP}
${D_PRI_PREP}
${D_BUY}

Mara leads. Jon listens until the ward. Only Helen or Adeel can confirm a line.
`,
  });
}

// ---------- Norwegian kickoff: Fjellbro Meieri (fictional) ----------

const INGRID: Who = { name: "Ingrid Solberg", title: "Rådgiver, Harbor" };
const TORLEIF: Who = { name: "Torleif Moen", title: "Daglig leder, Fjellbro Meieri" };

const N_OBJ_PREP = "Færre uventede stopp i ysteriet før påske.";
const N_BUY = "En slik endring går til styret etter at produksjonen har sett den.";
const N_OBJ = "Vi må ha færre uventede stopp i ysteriet før påske.";
const N_PRI = "Skiftlederne må se feilen samme dag, ikke uken etter.";
const N_CH = "Feilmeldingene ligger i en perm og i hodet på den som var på vakt.";
const N_IN = "Ett skjema som begge skift fyller ut ved vaktskifte.";
const N_MUST = "Det må virke på tavlen i ysteriet. Ingen ny innlogging.";
const N_VAL = "Vi har rundt åtte uventede stopp i måneden. Tre ville vært et annet meieri.";
const N_DM = "Jeg anbefaler, men styret sier ja. Styreleder er ikke med i dag.";
const N_NEXT = "Jeg sender en uke med meldinger til Ingrid på fredag, og vi møtes igjen med skiftlederne.";

function norwegianRow(opts: { challenge: boolean; initiative: boolean; must: boolean; metric: boolean }): Row {
  return {
    id: "row1",
    mcp_id: "mcp1",
    challenge: opts.challenge
      ? { ...base("ch1", "confirmed", N_CH, TORLEIF, "meeting"), text: "Feilmeldingene ligger i en perm og i hodet på vakta.", kpi: noKpi(), consequence_of_inaction: "Linjen står et helt skift." }
      : { ...unknown("ch1"), text: "", kpi: noKpi(), consequence_of_inaction: "" },
    initiative: opts.initiative
      ? { ...base("in1", "hypothesis", N_IN, INGRID, "meeting"), name: "Ett skjema ved vaktskifte", kpi: noKpi(), milestone: { text: "", date: "" }, owner: "", timeline: "" }
      : { ...unknown("in1"), name: "", kpi: noKpi(), milestone: { text: "", date: "" }, owner: "", timeline: "" },
    our_resource_plan: unknown("res1"),
    anticipated_roi: unknown("roi1"),
    fix_picture: {
      must_do: opts.must ? leaf("must1", "confirmed", "Virk på tavlen i ysteriet, uten ny innlogging.", N_MUST, TORLEIF) : unknown("must1"),
      our_match: unknown("match1"),
      why_us: unknown("why1"),
    },
    value: {
      metrics: opts.metric ? [{ ...base("met1", "confirmed", N_VAL, TORLEIF, "meeting"), name: "Uventede stopp", baseline: "åtte i måneden", target: "tre i måneden" } satisfies Metric] : [],
      figure: unknown("fig1"),
      personal_value: [],
    },
  };
}

function norwegianCase(stage: number): BusinessCase {
  const obj = stage >= 1;
  const pri = stage >= 2;
  const ch = stage >= 3;
  const shown = stage >= 4;
  const plan = stage >= 5;
  const bc: BusinessCase = {
    corporate_objective: obj
      ? { ...base("obj", "confirmed", N_OBJ, TORLEIF, "meeting"), text: "Færre uventede stopp i ysteriet før påske.", flavour: "quality_reliability", kpi: { metric: "Uventede stopp", baseline: "for mange", target: "færre", by_when: "påske" } }
      : { ...base("obj", "hypothesis", N_OBJ_PREP, null, "prep"), text: "Færre uventede stopp før påske.", flavour: "", kpi: noKpi() },
    mission_critical_priorities: [
      pri
        ? { ...base("mcp1", "confirmed", N_PRI, TORLEIF, "meeting"), name: "Skiftlederne ser feilen samme dag", owner_lob: "Produksjon", kpi: noKpi() }
        : { ...base("mcp1", "hypothesis", N_PRI, null, "prep"), name: "Skiftlederne ser feilen samme dag", owner_lob: "Produksjon", kpi: noKpi() },
    ],
    rows: ch ? [norwegianRow({ challenge: ch, initiative: shown, must: shown, metric: shown })] : [],
    power: {
      decision_maker: plan ? leaf("dm", "confirmed", "Styret sier ja. Styreleder er ikke med i dag.", N_DM, TORLEIF) : unknown("dm"),
      budget_holder: unknown("bh"),
      influencers: [],
      blockers: [],
      how_they_buy: leaf("buy", "hypothesis", "Produksjonen ser endringen før den går til styret.", N_BUY, null, "prep"),
    },
    plan: {
      next_step: plan
        ? ({ ...base("next", "confirmed", N_NEXT, TORLEIF, "meeting"), text: "Torleif sender en uke med meldinger på fredag. Neste møte er med skiftlederne.", owner: "Torleif Moen", date: "fredag" } satisfies NextStep)
        : ({ ...unknown("next"), owner: "", date: "" } as NextStep),
      mutual_plan: plan ? [leaf("mut1", "confirmed", "Skiftlederne er med neste gang.", N_NEXT, TORLEIF)] : [],
      decision_timeline: unknown("when"),
    },
    people: [],
    scores: { fit: shown ? 3 : 1, value: shown ? 3 : 1, power: plan ? 2 : 0, plan: plan ? 3 : 1, weakest: "power" },
    tackle_next: [],
  };
  const tackle: TackleItem[] = [
    { id: "tn1", level: "power", item_id: plan ? "bh" : "dm", text: plan ? "Hvem som betaler er fortsatt åpent." : "Hvem som sier ja er ikke hørt ennå.", question: plan ? "Hva må styreleder se før et ja?" : "Hvem sier ja til en slik endring?" },
    { id: "tn2", level: "challenge_initiative", item_id: "in1", text: shown ? "Skjemaet ved vaktskifte er fortsatt vår hypotese." : "Utfordringen er ikke sagt med hans ord ennå.", question: "Er ett felles skjema det dere faktisk vil ha?" },
    { id: "tn3", level: "plan", item_id: "next", text: plan ? "Fredagen er avtalt. Dato for styret er ikke det." : "Ingen neste steg ennå.", question: "Når må styret ta stilling?" },
  ];
  return seal(bc, tackle);
}

function norwegianMarks(stage: number): Record<string, string> {
  const m: Record<string, string> = {};
  if (stage >= 1) m.obj = "confirmed";
  if (stage >= 2) m.mcp1 = "confirmed";
  if (stage >= 3) m.ch1 = "confirmed";
  if (stage >= 4) { m.in1 = "heard"; m.must1 = "confirmed"; m.met1 = "confirmed"; }
  if (stage >= 5) { m.dm = "confirmed"; m.next = "confirmed"; m.mut1 = "confirmed"; }
  return m;
}

const nb = (title: string, body: string, enTitle: string, enBody: string, target: string): Cap => ({ title, body, target, en: { title: enTitle, body: enBody } });

function norwegianKickoff(): Built {
  const turns: Turn[] = [
    { phase: "purpose", who: "ingrid", text: "Hei Torleif, Ingrid i Harbor. Takk for at du tok deg tid. Er det greit at jeg noterer mens vi snakker?", stage: 0, coach: coach("Spør om det er greit å notere, og vent på svaret hans.", "Åpning av et oppstartsmøte.", "open", "Formål"), present: { phase: "objective", stage: 0 }, caption: nb("Si det neste", "Coachen foreslår én setning, på norsk, ut fra saken. Den byttes ut etter hvert som samtalen går. Ingenting her kaller en modell mens du ser på.", "Say next", "The coach offers one line, in Norwegian, from the case. It changes as the call goes. Nothing calls a model while you watch.", "#say") },
    { phase: "purpose", who: "torleif", text: "Ja, det er helt greit at du noterer." },
    { phase: "introductions", who: "ingrid", text: "Jeg er rådgiver i Harbor. Du er daglig leder på Fjellbro, stemmer det?" },
    { phase: "introductions", who: "torleif", text: "Ja. Torleif Moen, daglig leder. Vi yster, og vi har for mange stopp." },
    { phase: "discovery", who: "ingrid", text: "Jeg har et utkast til mål fra det dere har sagt offentlig. Det er en hypotese til du sier det selv. Hva må være sant før påske?", caption: nb("Hypotese på tavlen", "Utkastet kommer fra forberedelsen. Det blir ikke bekreftet før Torleif sier det med egne ord.", "Hypothesis on the board", "The draft comes from prep. It is not confirmed until Torleif says it himself.", "#casepane") },
    { phase: "discovery", who: "torleif", text: N_OBJ, stage: 1, present: { phase: "objective", stage: 1 }, coach: coach("Målet er bekreftet. Spør hvilket program som må lykkes for at stoppene faktisk blir færre.", "Bekreftet mål. Prioriteringen er fortsatt en hypotese.", "probe", "Utforsking"), caption: nb("Bekreftet med hans ord", "Torleif sa målet rett ut. Punktet blir bekreftet. Et nikk ville ikke holdt.", "Confirmed in his words", "Torleif stated the objective plainly, so it is confirmed. A nod would not have done it.", "#casepane") },
    { phase: "discovery", who: "torleif", text: N_PRI, stage: 2 },
    { phase: "discovery", who: "ingrid", text: "Hva står i veien for det i dag?" },
    { phase: "discovery", who: "torleif", text: N_CH, stage: 3, coach: coach("Hold deg til permen. Ikke tilby løsningen før han har sagt hva en tavle må gjøre.", "Utfordringen er bekreftet.", "probe", "Utforsking") },
    { phase: "show", who: "ingrid", text: "Ett skjema som begge skift fyller ut ved vaktskifte. Det er min lesning, ikke din ennå.", stage: 4 },
    { phase: "show", who: "torleif", text: N_MUST },
    { phase: "show", who: "torleif", text: N_VAL, present: { phase: "value", stage: 4 }, caption: nb("Fit, Value, Power og Plan", "De fire poengene ligger på tavlen, med engelske navn, som i produktet. De kan ikke løpe foran det han har sagt. Skjemaet mitt er fortsatt en hypotese.", "Fit, Value, Power and Plan", "The four scores sit on the board, with the product's English names. They cannot run ahead of what he said. Ingrid's form is still a hypothesis.", "#casepane .qstrip") },
    { phase: "next_step", who: "ingrid", text: "Hvem sier ja til en slik endring?" },
    { phase: "next_step", who: "torleif", text: N_DM, stage: 5 },
    { phase: "next_step", who: "ingrid", text: "Da er neste steg en uke med meldinger, ikke et tilbud. Passer fredag, og et møte med skiftlederne etter det?" },
    { phase: "next_step", who: "torleif", text: N_NEXT, coach: coach("Han eier fredagen og neste møte. Bekreft det, og avslutt.", "Planen er bekreftet. Styredatoen er fortsatt åpen.", "close", "Neste steg"), caption: nb("Puls og neste steg", "Klokken er et vanlig oppstartsmøte på tretti minutter, presset sammen. Neste steg er bekreftet, med eier og dag.", "Pulse and the next step", "The clock is a normal thirty minute kickoff, compressed. The next step is confirmed, with an owner and a day.", "#pulse") },
  ];
  return pack({
    id: "nb-kickoff-fjellbro",
    lang: "nb",
    langLabel: "Norsk",
    title: "Oppstartsmøte med Fjellbro Meieri (fiktivt)",
    industry: "Meieri, fiktivt",
    company: "Fjellbro Meieri",
    meetingType: "first",
    slotMin: 30,
    targetSec: 300,
    phases: FIRST,
    speakers: [
      { id: "ingrid", ...INGRID, side: "seller", eleven_voice: "Nadia K", eleven_voice_id: "BRY5wALXFkJsxVM6sEOH" },
      { id: "torleif", ...TORLEIF, side: "client", eleven_voice: "Erik", eleven_voice_id: "EpYEY8MWJrUGskHBoNMA" },
    ],
    titles: NB_TITLES,
    turns,
    caseAt: norwegianCase,
    marksAt: norwegianMarks,
    blurb: "Et oppstartsmøte på norsk. Samme live-tavle og Si det neste som de engelske demoene. Tekstingen er på norsk, med engelsk under.",
    prep: `# Fjellbro Meieri

Fiktivt meieri. Oppstartsmøte. Ingen priser.

## Utkast å prøve
${N_OBJ_PREP}
${N_PRI}
${N_BUY}

Bare Torleifs egne ord kan bekrefte et punkt.
`,
  });
}

// ---------- Present the whole case: a short follow-on in the same harbour ----------

function presentCase(stage: number): BusinessCase {
  // 0: objective, priority, challenge, draft initiative. No value, no plan.
  // 1: value filled.
  // 2: plan filled.
  const baseStage = stage >= 2 ? 5 : stage >= 1 ? 4 : 3;
  const bc = workshopCase(baseStage);
  if (stage < 1) {
    bc.rows = bc.rows.map((r) => ({ ...r, value: { metrics: [], figure: unknown("fig1"), personal_value: [] }, fix_picture: { ...r.fix_picture, must_do: unknown("must1") } }));
    bc.scores = { ...bc.scores, fit: 1, value: 1 };
  }
  return seal(bc, bc.tackle_next);
}

function presentWalk(): Built {
  const turns: Turn[] = [
    { phase: "objective", who: "sigrid", at: 0, slot: 14, text: "Let us put what we heard on the screen, one part at a time. Tell us if a line is wrong.", stage: 0, present: { phase: "objective", stage: 0 }, coach: coach("Read the objective back and stop. Let Eline correct it.", "The projector is on the first phase.", "confirm", "Their objective"), caption: { title: "The Present window", body: "This is the room's screen, beside the seller's. It opens on one phase: their objective, solid, because Eline already said it.", target: "#present" } },
    { phase: "objective", who: "eline", at: 14, slot: 14, text: "The berth line is right. That is what I said." },
    { phase: "priorities", who: "sigrid", at: 28, slot: 14, text: "Next, your priorities. The crane programme, and a draft about summer staffing.", present: { phase: "priorities", stage: 0 }, caption: { title: "One phase at a time", body: "The seller moves the window. Priorities only. Summer staffing is still a draft, so it is dashed and asks if it is right.", target: "#present" } },
    { phase: "priorities", who: "eline", at: 42, slot: 14, text: "The cranes are ours. Summer staffing is your draft, not ours." },
    { phase: "challenges", who: "petter", at: 56, slot: 14, text: "The fault log is not agreed. Leave it as a draft.", present: { phase: "challenges", stage: 0 }, caption: { title: "A draft, asked back", body: "Petter's fault log stays dashed: 'Draft, is this right?' Hiding, pausing or a click cannot confirm it.", target: "#present .pr-item.draft" } },
    { phase: "value", who: "sigrid", at: 70, slot: 14, text: "Value is empty on purpose. Petter, what number would move?", present: { phase: "value", stage: 0 }, caption: { title: "Nothing in this phase yet", body: "Value has not been said, so the phase is honest about that. The seller does not fill it in.", target: "#present" } },
    { phase: "value", who: "petter", at: 84, slot: 14, text: W_VAL, stage: 1, present: { phase: "value", stage: 1 } },
    { phase: "plan", who: "sigrid", at: 98, slot: 14, text: "I am switching to the whole case. The plan has not been said, so you will see a gap.", present: { phase: "all", stage: 1 }, caption: { title: "Whole case, with a gap", body: "Whole case stacks all five phases. The plan says 'Not heard yet'. The number Petter just gave is in Value. The fault log is still dashed.", target: "#present .pr-whole" } },
    { phase: "plan", who: "eline", at: 112, slot: 14, text: W_PLAN, stage: 2, present: { phase: "all", stage: 2 }, coach: coach("The plan is hers now. The gap can close. The draft stays a draft.", "Whole case, plan just confirmed.", "confirm", "Plan") },
    { phase: "plan", who: "sigrid", at: 126, slot: 14, text: "I will hide the draft fault log. It stays in our notes. The room just does not see it.", present: { phase: "all", stage: 2, hidden: ["in1"] }, caption: { title: "Hide", body: "Hide takes one item off the room's screen. The case still holds it. Hiding is not a confirmation, and it is not a deletion.", target: "#present" } },
    { phase: "plan", who: "sigrid", at: 140, slot: 14, text: "Pausing the screen while we talk. What is up there stays put.", present: { phase: "all", stage: 2, hidden: ["in1"], paused: true }, caption: { title: "Pause", body: "Pause freezes the projector. The conversation continues. A pause does not confirm anything.", target: "#present .pr-paused" } },
    { phase: "plan", who: "sigrid", at: 154, slot: 14, text: "Blanking it for a moment, between segments.", present: { phase: "all", stage: 2, blank: true }, caption: { title: "Blank", body: "Blank is a clean screen with the wordmark only. Use it between segments. The case is unchanged.", target: "#present .pr-blank" } },
    { phase: "plan", who: "eline", at: 168, slot: 16, text: "Put it back. The whole case, without that draft.", present: { phase: "all", stage: 2, hidden: ["in1"] }, caption: { title: "Back to the whole case", body: "Resume shows the whole case again. The hidden draft stays off the room's screen until the seller shows it.", target: "#present .pr-whole" } },
  ];
  return pack({
    id: "present-whole-case",
    lang: "en",
    langLabel: "English",
    title: "Present the whole case at Myrvik Havn (fictional)",
    industry: "Municipal harbour, fictional",
    company: "Myrvik Havn",
    meetingType: "workshop",
    slotMin: 75,
    targetSec: 186,
    phases: WORKSHOP,
    speakers: WORKSHOP_SPEAKERS,
    titles: EN_TITLES,
    turns,
    caseAt: presentCase,
    marksAt: (stage) => workshopMarks(stage >= 2 ? 5 : stage >= 1 ? 4 : 3),
    blurb: "A short follow-on. The seller walks the Present window phase by phase, then Whole case, including a gap, Hide, Pause and Blank.",
    prep: `# Myrvik Havn, the projector

Same fictional harbour as the workshop. This short follow-on walks the Present window. No prices.

${W_OBJ_PREP}
${W_SUMMER}
`,
  });
}

export function buildLiveDemos(): Built[] {
  return [harborWorkshop(), englishDiscovery(), norwegianKickoff(), presentWalk()];
}
