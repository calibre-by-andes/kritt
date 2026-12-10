/**
 * Run a meeting from inside a Case, real or simulated, on one live screen (/case/:ws/:deal/live).
 * Real: a board linked to the deal; audio comes through the existing session, consent and live socket routes.
 * Simulated: a rehearsal on a practice board against the synthetic prospect. It never reaches the CRM, the business case or
 * deal coverage: the board is a rehearsal board, so every one of those paths already refuses it.
 * Spend stays on the existing kinds (coach, rehearsal, case). There are no background loops: every call comes from the page.
 * Text is never logged.
 */
import { withHeartbeat } from "./heartbeat.ts";
import { readableCompany, readablePeople } from "./space-company.ts";
import type http from "node:http";
import type { Crm } from "./crm-routes.ts";
import { isRecordId, isWorkspace, type TwentyClient, type Workspace } from "./crm-twenty.ts";
import type { CoachApi, CoachResult, CoachTurn, CoachContext } from "./coach.ts";
import { COACH_MIN_GAP_MS, COACH_WINDOW } from "./coach.ts";
import { normalizeModel, type CaseModel } from "./case-model.ts";
import type { DealCaseRow } from "./deal-cases-store.ts";
import { AUTO, isValidBoardLanguage } from "./i18n.ts";
import { coachContext, liveOverlay, summarize, type MeetingSummary, type Overlay } from "./live-overlay.ts";
import { harvestContext, harvestIntros, INTRO_WINDOW, withHarvest, type Harvested } from "./intro-harvest.ts";
import { forgetLiveTree, liveTree, type ListenDeps, type Mark } from "./case-listener.ts";
import type { CaseTreeDoc } from "./case-tree.ts";
import type { DealCaseRow as DealCase } from "./deal-cases-store.ts";
import { transcriptLines } from "./meeting-findings.ts";
import { guessMeetingType } from "../web/meeting-type.js";
import { cleanGoal } from "./goal-text.ts";
import { assessGoal, type GoalEvidence } from "./meeting-goal.ts";
import { coachWorkstreams } from "./workstream-model.ts";
import { clampSlot, DEFAULT_SLOT_MIN, defaultSlotFor, isMeetingType } from "../web/phase-templates.js";
import { ensureDerivedCase, pickPersonaSource, isDerivedCase, MISSING, type Named } from "./live-persona.ts";
import type { LiveRow } from "./live-store.ts";
import { LEVEL_TITLES, type BusinessCase } from "./business-case-model.ts";
import { clip, type PrepAi } from "./prep-ai.ts";
import { DIFFICULTIES, MAX_PANEL, type RehearseApi } from "./rehearse.ts";
import { RehearsalStore } from "./rehearse-store.ts";
import type { Script } from "./script.ts";
import type { stationView } from "./station.ts";
import { HttpError, type User } from "./store.ts";
import { isTypedNote, isVoice, typedAttendeeId, typedNoteId, voiceName } from "./voices.ts";
import { addedBy, summaryText, type AddNoteInput, type NoteResult } from "./case-notes.ts";
import { workspaceList } from "./workspaces.ts";

type View = ReturnType<typeof stationView>;
type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

/** The page refreshes the case pane after each finished client turn; the server answers from cache inside this window. */
export const CASE_REFRESH_MS = 15_000;
const TRANSCRIPT_MAX = 300;

export type LiveDeps = PrepAi & {
  crm: Crm;
  ensureCase: (userId: string, client: TwentyClient, ws: Workspace, dealId: string) => Promise<DealCaseRow>;
  coach: CoachApi;
  rehearse: RehearseApi;
  view: (boardId: string) => View;
  speakerOf: (boardId: string, seg: { id: string; speaker: string; channel: string }) => "seller" | "client";
  scriptOf: (caseId: string) => Script | null;
  /** Called with the case each time the live screen's refresh finishes. Workshop mode sends it to the Present window. */
  onCase?: (row: LiveRow, bc: BusinessCase) => void;
  /** The seller named a voice: refresh talk share and push the new voice list to the seller's screens. */
  relabel?: (boardId: string) => void;
  /** Tests replace the two listener steps; production uses the model. */
  listenModels?: ListenDeps["models"];
  /** Adds a note to the case of this meeting's deal (src/case-notes.ts). With read false the tree is left to the live listener. */
  note?: (userId: string, ws: Workspace, dealId: string, input: AddNoteInput, opts: { read: boolean }) => Promise<NoteResult>;
  /** May this person edit the case of this deal: the same rule as the case page's note route (the owner, or a writer in the deal's space). */
  canWrite?: (userId: string, ws: Workspace, dealId: string) => boolean;
  /** May this person make someone the client's (the owner, or a partner of the workspace). */
  mayCreditClient?: (userId: string, workspace: string) => boolean;
  /** When a real meeting ends: the whole-meeting pass over its transcript (src/case-listener.ts). Best effort, in the background. */
  wholeMeeting?: (userId: string, dc: DealCase, boardId: string) => Promise<unknown>;
  /** When a real meeting ends: proposals about the account's workstreams, read from the transcript (src/workstream-listener.ts). Best effort, in the background. */
  proposeWork?: (userId: string, dc: DealCase, boardId: string, meetingId: string) => Promise<unknown>;
};

const body = (req: http.IncomingMessage, readJson: <T>(r: http.IncomingMessage) => Promise<T>) => readJson<Record<string, unknown>>(req).catch(() => ({}) as Record<string, unknown>);
const GENERIC = /^(client|buyer|other|unknown|spk\d*|speaker\d*)(-\d+)?$/i;

export function createLive(deps: LiveDeps) {
  const { store } = deps;
  const rehearsals = new RehearsalStore(store.database);
  /** Per meeting: the last case refresh and any one in flight, and the last coach call. In memory; a restart forgets them. */
  type Live = Overlay & { harvest?: Harvested[]; tree?: CaseTreeDoc; tree_marks?: Record<string, Mark>; tree_focus?: string | null };
  const refresh = new Map<string, { at: number; result?: Live; running?: Promise<Live> }>();
  const coached = new Map<string, { at: number; result?: CoachResult; running?: boolean }>();
  /** One start at a time per deal case, so two tabs that both answer "start a new meeting" cannot end each other's new meeting. */
  const starting = new Map<string, Promise<unknown>>();
  /** An end already under way: a second call waits for it instead of summarizing the meeting twice. */
  const ending = new Map<string, Promise<ReturnType<typeof state>>>();

  function need(userId: string, ws: unknown): { client: TwentyClient; ws: Workspace } {
    if (!isWorkspace(ws)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
    const client = deps.crm.enabled() ? deps.crm.clientFor(userId, null, ws) : null;
    if (!client) throw new HttpError(404, "That CRM workspace is not switched on.");
    return { client, ws };
  }
  const dealId = (v: string) => {
    if (!isRecordId(v)) throw new HttpError(400, "Not a deal id.");
    return v;
  };
  const savedCase = (dc: DealCaseRow): BusinessCase | null => (store.dealCases.latest(dc.id)?.json as BusinessCase | undefined) ?? null;
  const caseOf = (me: User, row: LiveRow) => store.dealCases.forOwner(me.id, row.deal_case_id);

  /** The deal's prep case to read facts, hard lines and the script from: with a case model, preferring one with a script. */
  function prepFor(me: User, ws: string, opportunityId: string): string | null {
    const mine = store.cases.list(me.id, { workspace: ws, opportunity_id: opportunityId }).filter((c) => !isDerivedCase(c) && store.cases.model(c.id));
    return (mine.find((c) => deps.scriptOf(c.id)) ?? mine[0])?.id ?? null;
  }

  /** The deal's contact and the people at its company in Twenty, best effort: a Twenty hiccup only means fewer names. */
  async function twentyPeople(client: TwentyClient, dc: DealCaseRow, userId: string): Promise<Named[]> {
    try {
      // A held caller gets the contacts of readable deals only, not everyone at a company two spaces share.
      const list = readablePeople(dc.company_id ? await client.listPeople(dc.company_id) : [], dc.company_id ? await readableCompany(store, client, userId, dc.workspace, dc.company_id) : null);
      const poc = (await client.getDeal(dc.opportunity_id)).pointOfContactId;
      return [...list.filter((p) => p.id === poc), ...list.filter((p) => p.id !== poc)].filter((p) => p.name).slice(0, 8).map((p) => ({ name: p.name, title: p.jobTitle }));
    } catch {
      return [];
    }
  }

  // ---- options and create ----

  async function options(me: User, ws: unknown, id: string) {
    const w = need(me.id, ws);
    const found = store.dealCases.byDeal(w.ws, dealId(id));
    const dc = found && store.dealCases.may(me.id, found, "read") ? found : null;
    const running = dc ? store.live.running(me.id, dc.id) : null;
    let sim: Record<string, unknown>;
    if (!deps.client) sim = { ready: false, missing: "Simulating needs the model, and this server has no Anthropic key." };
    else if (!dc) sim = { ready: false, missing: MISSING, needs_dossier: true };
    else {
      const pick = pickPersonaSource(store, me.id, dc, (caseId) => Boolean(deps.scriptOf(caseId)), await twentyPeople(w.client, dc, me.id));
      sim = pick.ok
        ? { ready: true, source: pick.value.source, source_title: pick.value.title, stakeholders: pick.value.model.stakeholders.map((s) => ({ id: s.id, name: s.name, role: s.role, objections: s.objections.length })), difficulties: DIFFICULTIES, max_panel: MAX_PANEL }
        : { ready: false, missing: pick.missing, needs_dossier: true };
    }
    const prep = dc ? prepFor(me, w.ws, dc.opportunity_id) : null;
    const prepModel = prep ? store.cases.model(prep) : null;
    const slot = clampSlot(normalizeModel(prepModel?.model, { trust: true }).slot_min || DEFAULT_SLOT_MIN);
    const meetings = dc ? store.live.forDeal(me.id, dc.id).map((m) => ({ id: m.id, mode: m.mode, status: m.status, created_at: m.created_at, ended_at: m.ended_at, url: pageUrl(m) })) : [];
    return { workspace: w.ws, deal_id: id, real: { ready: true }, sim, running: running ? { id: running.id, mode: running.mode, created_at: running.created_at, url: pageUrl(running) } : null, meetings, pulse: await pulseHint(me, w, id, dc, slot), script_segments: scriptView(prep)?.segments.map((g) => ({ id: g.id, title: g.title })) ?? [] };
  }

  /** What the Start meeting dialog shows for the type guess: facts from the Case and Twenty, best effort, and the slot to offer. */
  async function pulseHint(me: User, w: { client: TwentyClient; ws: Workspace }, id: string, dc: DealCaseRow | null, slot: number) {
    const boards = dc ? store.dealBoards(me.id, w.ws, dc.opportunity_id).filter((b) => store.meetingFacts(b.id).sessions.some((x) => x.started_at || x.status === "ended")) : [];
    const seen = new Set<string>();
    for (const b of boards) for (const l of transcriptLines(store, me.id, b.id)) if (l.side === "client" && l.name) seen.add(l.name.trim().toLowerCase());
    const bc = dc ? savedCase(dc) : null;
    const fresh = (bc?.people ?? []).filter((p) => !p.sources.some((s) => s.meeting_board_id) && !seen.has(p.name.trim().toLowerCase())).length;
    let stage: string | null = null;
    let won = 0;
    try {
      stage = (await w.client.getDeal(id)).stage;
      if (dc?.company_id) {
        // A held caller counts only deals of readable spaces (src/space-company.ts).
        const scope = await readableCompany(store, w.client, me.id, dc.workspace, dc.company_id);
        won = (await w.client.listOpportunities(dc.company_id)).filter((o) => o.id !== id && (o.stage === "CUSTOMER" || o.stage === "WON") && (!scope || scope.dealIds.has(o.id))).length;
      }
    } catch {
      /* a Twenty hiccup only means a weaker guess */
    }
    // The open workstreams of the account turn the guess to delivery (web/meeting-type.js). A caller outside the deal's space counts none.
    const openWorkstreams = store.workstreams.agreedCount(me.id, w.ws, id);
    const guess = guessMeetingType({ priorMeetings: boards.length, newPeople: fresh, stage, wonDeals: won, openWorkstreams });
    return { ...guess, prior_meetings: boards.length, new_people: fresh, stage, won_deals: won, open_workstreams: store.workstreams.openCount(me.id, w.ws, id), agreed_workstreams: openWorkstreams, slot_min: slot, calendar_min: null as number | null };
  }

  const pageUrl = (r: { workspace: string; opportunity_id: string; mode: string; id: string }) => `/case/${r.workspace}/${r.opportunity_id}/live?mode=${r.mode}&m=${r.id}`;

  /** A prep case the seller picked on this deal (the Prep tab's Practice), when it is theirs, on this deal, and has people in its model. */
  function personaFor(me: User, dc: DealCaseRow, caseId: unknown) {
    if (typeof caseId !== "string" || !caseId) return null;
    const c = store.cases.list(me.id, { workspace: dc.workspace, opportunity_id: dc.opportunity_id }).find((x) => x.id === caseId && !isDerivedCase(x));
    const row = c ? store.cases.model(c.id) : null;
    const model = row ? normalizeModel(row.model, { trust: true }) : null;
    return c && model?.stakeholders.length ? ({ ok: true, value: { source: "prep", case_id: c.id, title: c.title, model } } as const) : null;
  }

  async function create(me: User, ws: unknown, id: string, b: Record<string, unknown>) {
    const mode = b.mode === "sim" ? "sim" : b.mode === "real" ? "real" : null;
    if (!mode) throw new HttpError(400, "Mode is real or sim.");
    const w = need(me.id, ws);
    const language = b.language === undefined || b.language === "" ? AUTO : b.language;
    if (typeof language !== "string" || !isValidBoardLanguage(language)) throw new HttpError(400, "Pick a language from the list.");
    const dc = await deps.ensureCase(me.id, w.client, w.ws, dealId(id));
    const prev = starting.get(dc.id) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => startOn(me, w, dc, mode, language, b));
    starting.set(dc.id, run);
    try {
      return await run;
    } finally {
      if (starting.get(dc.id) === run) starting.delete(dc.id);
    }
  }

  async function startOn(me: User, w: ReturnType<typeof need>, dc: DealCaseRow, mode: "real" | "sim", language: string, b: Record<string, unknown>) {
    // `new: true` is the seller's answer to "Resume or start a new meeting": the open meeting ends (read-only from then on) and a fresh one starts.
    // `replace` names the meeting the seller saw. If it already ended (another tab got there first), nothing more ends and the newer meeting resumes.
    const open = b.new === true ? store.live.open(me.id, dc.id) : [];
    const seen = typeof b.replace === "string" && b.replace ? b.replace : null;
    if (!seen || open.some((m) => m.id === seen)) for (const m of open) await end(me, m);
    const again = store.live.running(me.id, dc.id);
    if (again) {
      if (again.mode !== mode) throw new HttpError(409, "A meeting is already running on this deal. Resume it, or end it and start a new one.");
      return state(me, again);
    }
    const prep = prepFor(me, w.ws, dc.opportunity_id);
    const type = isMeetingType(b.meeting_type) ? b.meeting_type : "first";
    const pulse = { goal: cleanGoal(b.goal), meeting_type: type, slot_min: b.slot_min === undefined || b.slot_min === "" || b.slot_min === null ? defaultSlotFor(type) : clampSlot(b.slot_min) };
    if (mode === "real") {
      const stamp = new Date().toISOString().slice(0, 10);
      const board = store.createBoard(me.id, { opportunity_name: `${dc.title} · ${stamp}`.slice(0, 160), language });
      store.setCrmLink(board.id, { workspace: w.ws, company_id: dc.company_id, opportunity_id: dc.opportunity_id });
      return state(me, store.live.create({ owner_id: me.id, workspace: w.ws, opportunity_id: dc.opportunity_id, deal_case_id: dc.id, mode, board_id: board.id, prep_case_id: prep, ...pulse }));
    }
    if (!deps.client) throw new HttpError(503, "Simulating needs the model, and this server has no Anthropic key.");
    const pick = personaFor(me, dc, b.case_id) ?? pickPersonaSource(store, me.id, dc, (caseId) => Boolean(deps.scriptOf(caseId)), await twentyPeople(w.client, dc, me.id));
    if (!pick.ok) throw new HttpError(409, pick.missing);
    const caseId = pick.value.case_id ?? ensureDerivedCase(store, me.id, dc, pick.value.model);
    const made = deps.rehearse.create(me, caseId, { stakeholder_ids: b.stakeholder_ids, difficulty: b.difficulty, language: b.language || undefined, start_segment: b.start_segment || undefined }) as { rehearsal: { id: string; board_id: string } };
    return state(me, store.live.create({ owner_id: me.id, workspace: w.ws, opportunity_id: dc.opportunity_id, deal_case_id: dc.id, mode, board_id: made.rehearsal.board_id, rehearsal_id: made.rehearsal.id, prep_case_id: pick.value.case_id ? prep : null, ...pulse }));
  }

  // ---- state ----

  function transcript(me: User, row: LiveRow) {
    const named = store.voices.get(row.board_id);
    return store
      .bundle(me.id, row.board_id)
      .segments.slice(-TRANSCRIPT_MAX)
      .map((s) => {
        // A line the seller typed: our side's statement, marked as a note.
        if (isTypedNote(s)) {
          const n = store.caseNotes.byId(typedNoteId(s.speaker));
          const aid = typedAttendeeId(s.speaker);
          const who = aid ? store.caseNotes.forBoard(row.board_id).find((a) => a.id === aid) : undefined;
          return { id: s.id, side: "seller" as const, speaker: `Note · ${n?.by_bot ?? n?.author_name ?? ""}${who ? ` · said by ${who.name}` : ""}`.trim(), typed: true, text: s.text };
        }
        const side = deps.speakerOf(row.board_id, s);
        // A voice shows the first name the seller gave it, else "Speaker N". Only the mic and a labelled seller line are "You".
        const speaker = isVoice(s.speaker) ? voiceName(s.speaker, named) : side === "seller" ? "You" : GENERIC.test(s.speaker) ? "Client" : s.speaker;
        return { id: s.id, side, speaker, ...(isVoice(s.speaker) ? { spk: s.speaker } : {}), text: s.text };
      });
  }

  /**
   * Stretches nobody heard (screen lock, a call on the phone, a network drop longer than the browser's buffer), each placed before the
   * first line that starts after it, so the transcript shows "not recorded" where it happened. null = after the last line.
   */
  function gaps(me: User, row: LiveRow) {
    const segs = store.recentSegments(me.id, row.board_id, TRANSCRIPT_MAX);
    return store.gaps.forBoard(row.board_id).map((g) => ({ id: g.id, start_ms: g.start_ms, end_ms: g.end_ms, reason: g.reason, before_id: segs.find((x) => x.start_ms >= g.end_ms)?.id ?? null }));
  }

  /** The seller names a voice and says which side it is on. Their own meeting only. Refreshes the case so a voice moved to our side stops counting. */
  function setVoice(row: LiveRow, b: Record<string, unknown>) {
    store.voices.set(row.board_id, { spk: b.spk, name: b.name, side: b.side });
    refresh.delete(row.id);
    deps.relabel?.(row.board_id);
    return { voices: deps.view(row.board_id).voices };
  }

  /** The first lines of the meeting, the introductions window, as the harvest reads them. */
  const harvestOf = (me: User, row: LiveRow): Harvested[] =>
    harvestIntros(
      store.bundle(me.id, row.board_id).segments.filter((s) => s.channel !== "typed").slice(0, INTRO_WINDOW).map((s) => {
        const side = deps.speakerOf(row.board_id, s);
        return { side, speaker: side === "seller" ? "You" : s.speaker, text: s.text };
      }),
    );

  const scriptView = (caseId: string | null) => {
    const script = caseId ? deps.scriptOf(caseId) : null;
    return script?.segments.length ? { segments: script.segments.map((s) => ({ id: s.id, title: s.title, topic: s.topic, kind: s.kind, minutes: s.minutes, questions: s.questions.map((q) => q.primary), lines: s.lines.slice(0, 4) })) } : null;
  };

  function state(me: User, row: LiveRow) {
    const dc = caseOf(me, row);
    const bc = savedCase(dc);
    const reh = row.rehearsal_id ? rehearsals.get(me.id, row.rehearsal_id) : null;
    const model = reh ? normalizeModel(store.cases.model(reh.case_id, reh.case_version)?.model, { trust: true }) : null;
    const sent = row.mode === "real" ? store.crmNotes(row.board_id).map((n) => ({ workspace: n.workspace, sent_at: n.sent_at })) : [];
    return {
      meeting: { id: row.id, mode: row.mode, status: row.status, board_id: row.board_id, created_at: row.created_at, ended_at: row.ended_at, url: pageUrl(row), type: row.meeting_type, slot_min: row.slot_min, goal: row.goal },
      deal: { id: dc.opportunity_id, workspace: dc.workspace, title: dc.title, case_url: `/case/${dc.workspace}/${dc.opportunity_id}` },
      business_case: bc,
      tree: store.dealCases.latest(dc.id)?.tree ?? null,
      level_titles: LEVEL_TITLES,
      tackle_next: bc?.tackle_next ?? [],
      script: scriptView(row.prep_case_id),
      transcript: transcript(me, row),
      gaps: gaps(me, row),
      harvest: harvestOf(me, row),
      voices: deps.view(row.board_id).voices,
      attendees: store.caseNotes.forBoard(row.board_id).map((a) => ({ id: a.id, name: a.name, role: a.role, org: a.org, side: a.side })),
      can_credit_client: Boolean(deps.mayCreditClient?.(me.id, row.workspace)),
      sim: reh && model ? { stakeholders: reh.stakeholder_ids.map((sid) => model.stakeholders.find((s) => s.id === sid)?.name ?? sid), difficulty: reh.difficulty } : null,
      scorecard: reh?.scorecard ?? null,
      summary: row.summary as MeetingSummary | null,
      can_send: row.mode === "real" && row.status === "ended",
      sent,
      practice_note: row.mode === "sim" ? "Practice: nothing here is saved to the case, sent to Twenty or counted in the deal." : "",
    };
  }

  // ---- a note typed while the meeting runs ----

  /** Waits for a listener tick in flight, then reads again: a note is read in the same queue as the spoken lines, never beside it. */
  async function settle(me: User, row: LiveRow): Promise<Live | null> {
    const slot = refresh.get(row.id);
    if (slot?.running) await slot.running.catch(() => undefined);
    return caseNow(me, row, true).catch(() => null);
  }

  /**
   * A note on this meeting: a typed line in its transcript (in order, with the time it was typed), people from a pasted invite, and the facts placed on
   * the tree by the same listener that reads the spoken lines. A running meeting reads it on the next listener pass, which this call waits for;
   * an ended meeting reads it straight onto the saved case. Audio is refused on an ended meeting; notes are not.
   */
  /** said_by is an attendee id (text) or nothing; anything else is a 400. */
  function saidBy(v: unknown): string | null {
    if (v === undefined || v === null || v === "") return null;
    if (typeof v !== "string") throw new HttpError(400, "said_by is an attendee id.");
    return v;
  }
  async function addLiveNote(me: User, row: LiveRow, b: Record<string, unknown>) {
    if (row.mode !== "real") throw new HttpError(409, "A practice meeting takes no notes: nothing in it is saved to the case.");
    if (!deps.note) throw new HttpError(503, "Notes are not switched on.");
    if (store.spaces.scoped(me.id)) store.spaces.assertDeal(me.id, row.workspace, row.opportunity_id, "write");
    if (!deps.canWrite?.(me.id, row.workspace as Workspace, row.opportunity_id)) throw new HttpError(403, "Only the owner, or a person who works in the deal's space with a role that writes, can add a note.");
    const input = { text: b.text, filename: b.filename, board_id: row.board_id, said_by: saidBy(b.said_by) };
    const ws = row.workspace as Workspace;
    if (row.status !== "running") {
      const done = await deps.note(me.id, ws, row.opportunity_id, input, { read: true });
      return { ...done, transcript: transcript(me, row) };
    }
    const before = (await settle(me, row))?.tree ?? null;
    const done = await deps.note(me.id, ws, row.opportunity_id, input, { read: false });
    const after = (await settle(me, row))?.tree ?? null;
    const facts = after ? addedBy(before, after, done.note.id) : [];
    const people = done.attendees.map((p) => ({ what: "attendee" as const, kind: p.side, text: `${p.name}${p.role ? `, ${p.role}` : ""}`, state: p.side, existing: false }));
    store.caseNotes.setAdded(done.note.id, [...facts, ...people]);
    return { ...done, added: facts, unchanged: !facts.length, summary: summaryText(done.classification, facts, done.attendees.length, !facts.length), tree: after, transcript: transcript(me, row) };
  }

  // ---- the business case while the meeting runs ----

  function caseNow(me: User, row: LiveRow, force = false): Promise<Live> {
    const slot = refresh.get(row.id) ?? { at: 0 };
    refresh.set(row.id, slot);
    if (slot.running) return slot.running;
    if (!force && slot.result && Date.now() - slot.at < CASE_REFRESH_MS) return Promise.resolve(slot.result);
    slot.running = liveOverlay(deps, me.id, caseOf(me, row), row.board_id)
      .then((base) => withHarvest(base, harvestOf(me, row), row.board_id, new Date().toISOString().slice(0, 10)))
      .then(async (o): Promise<Live> => {
        // The tree: the saved one with the meeting listened into it, in memory. A model hiccup or a spent budget only leaves the tree where it was.
        const dc = caseOf(me, row);
        const saved = store.dealCases.latest(dc.id);
        try {
          const t = await liveTree({ ai: deps, models: deps.listenModels }, me.id, dc, row.board_id, saved ? { version: saved.version, tree: saved.tree } : null);
          return { ...o, tree: t.tree, tree_marks: t.marks, tree_focus: t.focus };
        } catch {
          return o;
        }
      })
      .then((o) => {
        slot.result = o;
        slot.at = Date.now();
        try {
          deps.onCase?.(row, o.case);
        } catch {
          /* the second screen never breaks the live screen */
        }
        return o;
      })
      .finally(() => {
        slot.running = undefined;
      });
    return slot.running;
  }

  async function caseRefresh(me: User, row: LiveRow) {
    const o = await caseNow(me, row);
    return { case: o.case, marks: o.marks, tackle_next: o.case.tackle_next, level_titles: LEVEL_TITLES, by: o.by, harvest: o.harvest ?? [], tree: o.tree ?? store.dealCases.latest(row.deal_case_id)?.tree ?? null, tree_marks: o.tree_marks ?? {}, tree_focus: o.tree_focus ?? null };
  }

  // ---- say next ----

  async function coach(me: User, row: LiveRow, b: Record<string, unknown>): Promise<CoachResult> {
    const off = deps.coach.gate();
    if (off) return off;
    const slot = coached.get(row.id) ?? { at: 0 };
    coached.set(row.id, slot);
    // A real meeting holds the coach's 8 second gap. A rehearsal is paced by the seller's own typing, so only one call at a time.
    if (slot.running || (row.mode === "real" && slot.result && Date.now() - slot.at < COACH_MIN_GAP_MS)) {
      return slot.result && !slot.result.off ? { ...slot.result, throttled: true } : { off: false, throttled: true, suggestion: null, segment_id: "", cost_usd: 0 };
    }
    const dc = caseOf(me, row);
    const prepModel = row.prep_case_id ? store.cases.model(row.prep_case_id) : null;
    const model: CaseModel | null = prepModel ? normalizeModel(prepModel.model, { trust: true }) : null;
    const script = row.prep_case_id ? deps.scriptOf(row.prep_case_id) : null;
    const turns: CoachTurn[] = store.recentSegments(me.id, row.board_id, COACH_WINDOW).filter((s) => s.channel !== "typed").map((s) => {
      const seller = deps.speakerOf(row.board_id, s) === "seller";
      return { who: seller ? "seller" : "them", speaker: seller ? "seller" : "Client", text: clip(s.text, 600) };
    });
    const segmentId = script?.segments.some((s) => s.id === b.segment_id) ? String(b.segment_id) : (script?.segments[0]?.id ?? "");
    const last = refresh.get(row.id)?.result;
    const said = last ? Object.keys(last.marks).length && summarize(last, row.board_id, row.mode === "sim").confirmed.map((c) => `${c.level_title}: ${c.text}`).join("\n") : "";
    const harvested = harvestOf(me, row);
    const note = [said, harvestContext(harvested)].filter(Boolean).join("\n");
    slot.running = true;
    try {
      const bc = savedCase(dc);
      // The goal is the next-step target. The account's open workstreams due within 30 days go in (all of them in a delivery meeting). Practice reads them too: they only inform the coach.
      const delivery = row.meeting_type === "delivery";
      const workstreams = store.workstreams.mayRead(me.id, dc.workspace, dc.opportunity_id) ? coachWorkstreams(store.workstreams.list(me.id, dc.workspace, dc.opportunity_id), new Date().toISOString().slice(0, 10), delivery) : [];
      const context: CoachContext = { model, script, language: store.contentLanguage(row.board_id), meetingType: [dc.title, model?.goal].filter(Boolean).join(". "), caseContext: coachContext(bc), businessCase: bc, harvested, sell: store.sell.contextFor(dc.workspace, dc.id), meetingKind: row.meeting_type, goal: row.goal ?? undefined, workstreams };
      // A real meeting runs on the clock; a practice meeting runs on seller turns, because its clock means nothing.
      const clock = row.mode === "real" ? ({ mode: "real", startedAt: Date.parse(row.created_at) || Date.now(), slotMin: row.slot_min } as const) : ({ mode: "turns", slotMin: row.slot_min } as const);
      const out = await deps.coach.suggest({ userId: me.id, ws: dc.workspace, context, view: deps.view(row.board_id), segmentId, turns, note: note || undefined, key: `live:${row.id}`, clock });
      if (!out.off) Object.assign(slot, { at: Date.now(), result: out });
      return out;
    } finally {
      slot.running = false;
    }
  }

  // ---- sim turn, end, send ----

  async function turn(me: User, row: LiveRow, b: Record<string, unknown>) {
    if (row.mode !== "sim" || !row.rehearsal_id) throw new HttpError(409, "A real meeting takes audio. Use the mic or the call tab.");
    if (row.status === "ended") throw new HttpError(409, "This meeting has ended.");
    return deps.rehearse.turn(me, row.rehearsal_id, { text: b.text });
  }

  /** The goal result for the summary: the model reads the end of the transcript, a plain rule backs it (src/meeting-goal.ts). Never throws. */
  async function goalFor(me: User, row: LiveRow, summary: MeetingSummary) {
    let lines: GoalEvidence[] = [];
    try {
      lines = transcriptLines(store, me.id, row.board_id).map((l) => ({ text: l.text, side: l.side === "client" ? ("client" as const) : l.note ? ("note" as const) : l.side }));
    } catch {
      /* no transcript: the rule reads the confirmed items and the next step only */
    }
    return assessGoal(deps, { userId: me.id, ws: row.workspace, goal: row.goal!, lines, confirmed: summary.confirmed.map((c) => c.text), nextStep: summary.next_step });
  }

  function end(me: User, row: LiveRow) {
    const fresh = store.live.get(me.id, row.id);
    if (fresh.status === "ended") return Promise.resolve(state(me, fresh));
    const busy = ending.get(row.id);
    if (busy) return busy;
    const run = endNow(me, fresh).finally(() => ending.delete(row.id));
    ending.set(row.id, run);
    return run;
  }

  async function endNow(me: User, row: LiveRow) {
    // The end-of-meeting passes are a job like the others: a move of the deal waits for them (and for the whole-meeting pass that outlives this call).
    const release = store.spaces.beginJob(row.workspace, row.opportunity_id);
    let handedOver = false;
    try {
      return await withHeartbeat(() => store.spaces.beat(row.workspace, row.opportunity_id), () => endBody(me, row, () => { handedOver = true; return release; }));
    } finally {
      if (!handedOver) release();
    }
  }

  async function endBody(me: User, row: LiveRow, takeRelease: () => () => void) {
    const practice = row.mode === "sim";
    if (practice && row.rehearsal_id) await deps.rehearse.end(me, row.rehearsal_id);
    if (!practice) for (const s of store.bundle(me.id, row.board_id).sessions) if (s.status !== "ended") store.endSession(me.id, s.id);
    let summary: MeetingSummary;
    try {
      summary = summarize(await caseNow(me, row, true), row.board_id, practice);
    } catch (error) {
      // A spent budget or a model hiccup still lets the meeting end. The next case build reads this meeting in full.
      if (!(error instanceof HttpError)) throw error;
      const bc = savedCase(caseOf(me, row));
      summary = { practice, confirmed: [], changed: [], next_step: "", open: (bc?.tackle_next ?? []).slice(0, 3).map((t) => ({ text: t.text, question: t.question })), note: "The business case could not be read just now. Rebuild it from the case page to fold this meeting in." };
    }
    // Practice makes no goal call: its summary is practice only and nothing in it is kept.
    if (row.goal && !practice) summary = { ...summary, goal: await goalFor(me, row, summary) };
    store.live.finish(row.id, summary);
    refresh.delete(row.id);
    forgetLiveTree(row.board_id);
    // A real meeting that has ended gets one pass over the whole transcript to re-check the structure. Practice never touches the case.
    if (!practice) {
      const dcase = caseOf(me, row);
      const passes = [deps.wholeMeeting?.(me.id, dcase, row.board_id), deps.proposeWork?.(me.id, dcase, row.board_id, row.id)].filter((p): p is Promise<unknown> => Boolean(p));
      const pass = passes.length ? Promise.allSettled(passes) : null;
      if (pass) {
        const release = takeRelease();
        void withHeartbeat(() => store.spaces.beat(row.workspace, row.opportunity_id), () => pass).catch(() => {}).finally(release);
      }
    }
    coached.delete(row.id);
    deps.coach.forget(`live:${row.id}`);
    return state(me, store.live.get(me.id, row.id));
  }

  /** The pulse bar's one-click change of type or slot. */
  function setPulse(me: User, row: LiveRow, b: Record<string, unknown>) {
    if (row.status === "ended") throw new HttpError(409, "This meeting has ended.");
    if (b.meeting_type !== undefined && !isMeetingType(b.meeting_type)) throw new HttpError(400, "Pick a meeting type from the list.");
    store.live.setPulse(row.id, { meeting_type: b.meeting_type as string | undefined, slot_min: b.slot_min === undefined ? undefined : clampSlot(b.slot_min), goal: b.goal === undefined ? undefined : cleanGoal(b.goal) });
    return state(me, store.live.get(me.id, row.id));
  }

  /** Practice only: Kritt plays the seller's side for one turn (the rehearsal engine's autoplay). */
  async function autoplay(me: User, row: LiveRow, b: Record<string, unknown>) {
    if (row.mode !== "sim" || !row.rehearsal_id) throw new HttpError(409, "Autoplay is for practice meetings.");
    if (row.status === "ended") throw new HttpError(409, "This meeting has ended.");
    return deps.rehearse.autoplay(me, row.rehearsal_id, b);
  }

  /** One click: the meeting's note, through the same idempotent send as the board page. A practice meeting is refused here and by the board itself. */
  async function sendToTwenty(me: User, row: LiveRow) {
    if (row.mode === "sim") throw new HttpError(409, "A practice meeting is never sent to Twenty.");
    if (row.status !== "ended") throw new HttpError(409, "End the meeting first.");
    const out = await deps.crm.send(me.id, row.board_id, {});
    return { note_id: out.note_id, note_url: out.note_url, workspace: out.workspace, updated: out.updated };
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, readJson, send } = h;
    const mine = (user: User | null, id: string) => {
      const me = requireUser(user);
      return { me, row: store.live.get(me.id, id) };
    };
    on("GET", "/api/deal-cases/:ws/:id/live/options", async (_req, res, _url, p, user) => send(res, 200, await options(requireUser(user), p.ws, p.id)));
    on("POST", "/api/deal-cases/:ws/:id/live", async (req, res, _url, p, user) => send(res, 201, await create(requireUser(user), p.ws, p.id, await body(req, readJson))));
    on("GET", "/api/live/:id", async (_req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      send(res, 200, state(me, row));
    });
    on("POST", "/api/live/:id/voices", async (req, res, _url, p, user) => {
      const { row } = mine(user, p.id);
      send(res, 200, setVoice(row, await body(req, readJson)));
    });
    on("POST", "/api/live/:id/notes", async (req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      send(res, 200, await addLiveNote(me, row, await body(req, readJson)));
    });
    on("POST", "/api/live/:id/case", async (_req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      send(res, 200, await caseRefresh(me, row));
    });
    on("POST", "/api/live/:id/coach", async (req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      send(res, 200, await coach(me, row, await body(req, readJson)));
    });
    on("POST", "/api/live/:id/turn", async (req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      send(res, 200, await turn(me, row, await body(req, readJson)));
    });
    on("POST", "/api/live/:id/pulse", async (req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      send(res, 200, setPulse(me, row, await body(req, readJson)));
    });
    on("POST", "/api/live/:id/autoplay", async (req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      send(res, 200, await autoplay(me, row, await body(req, readJson)));
    });
    on("POST", "/api/live/:id/end", async (_req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      send(res, 200, await end(me, row));
    });
    on("POST", "/api/live/:id/send", async (_req, res, _url, p, user) => {
      const { me, row } = mine(user, p.id);
      send(res, 200, await sendToTwenty(me, row));
    });
  }

  return { mount, options, create, state, caseRefresh, coach, turn, autoplay, setPulse, end, sendToTwenty };
}
export type LiveApi = ReturnType<typeof createLive>;
