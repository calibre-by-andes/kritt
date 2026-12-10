// The deal board: Twenty stays the record, Kritt reads it and joins it to the seller's own boards.
// Every Twenty call goes through the client for the chosen workspace (crm-routes.ts clientFor), so a board or a deal never mixes workspaces.
// Twenty data is cached for about a minute per workspace; the Kritt side (boards, coverage) is read fresh on every request.
import { enforceLane } from "./actor.ts";
import { createHash } from "node:crypto";
import type http from "node:http";
import { agoText, aggregateCoverage, BOARD_STAGES, boardDate, boardMinutes, excerptOf, isCalendarDay, isClosedStage, isStale, isTriageStage, daysBetween, meetingCounts, mergeTimeline, noteDate, parseNextStep, parseOpenQuestion, pickNextStep, triageGuess, type KrittMeeting, type NoteMeeting } from "./deals.ts";
import type { Crm } from "./crm-routes.ts";
import { isRecordId, isStage, isWorkspace, normName, TwentyError, type DealPatch, type DealRef, type NoteFull, type NoteLink, type PersonRow, type TwentyClient, type Workspace } from "./crm-twenty.ts";
import type { stationView, TopicId } from "./station.ts";
import { HttpError, type Board, type Store, type User } from "./store.ts";
import { dealFields, type Changes } from "./changes.ts";
import { visibleEvents } from "./case-events-store.ts";
import { changeEntry } from "./account-history.ts";
import { nextDue } from "./workstream-model.ts";
import { workstreamView } from "./workstream-store.ts";
import { workspaceList } from "./workspaces.ts";

/** The most steps the deal read lists. */
const STEPS_MAX = 50;

type View = ReturnType<typeof stationView>;
type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

const TTL_MS = 60_000;
/** A refresh button cannot hammer Twenty: a cache younger than this answers even when a refresh is asked for. */
const REFRESH_AFTER_MS = 5_000;
/** The Boards page waits this long for Twenty names, then shows labels. The read keeps going and warms the cache. */
const NAMES_WAIT_MS = 4_000;
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const today = (now: number) => new Date(now).toISOString().slice(0, 10);

type BoardData = { deals: DealRef[]; companies: Map<string, { id: string; name: string }>; owners: Map<string, string>; notes: Map<string, NoteFull>; dealNotes: Map<string, string[]> };
type DetailData = { deal: DealRef; company: { id: string; name: string } | null; notes: Map<string, NoteFull>; noteIds: string[]; links: NoteLink[]; people: PersonRow[]; companyNotes: NoteFull[] };

export function createDeals(deps: { store: Store; crm: Crm; view: (boardId: string) => View; now?: () => number; changes?: Changes }) {
  const { store, crm } = deps;
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { at: number; value: Promise<unknown> }>();

  /** One cached read per key. Concurrent callers share one fetch. A failed fetch is not kept. */
  async function cached<T>(key: string, refresh: boolean, load: () => Promise<T>): Promise<{ value: T; at: number; hit: boolean }> {
    const hit = cache.get(key);
    const age = hit ? now() - hit.at : Infinity;
    if (hit && (age < REFRESH_AFTER_MS || (age < TTL_MS && !refresh))) return { value: (await hit.value) as T, at: hit.at, hit: true };
    const entry = { at: now(), value: load() };
    cache.set(key, entry);
    try {
      return { value: await entry.value, at: entry.at, hit: false };
    } catch (error) {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    }
  }
  const forget = (ws: Workspace, id?: string) => {
    cache.delete(`board:${ws}`);
    for (const k of [...cache.keys()]) if (k.startsWith(`names:${ws}:`)) cache.delete(k);
    if (id) cache.delete(`deal:${ws}:${id}`);
    else for (const k of [...cache.keys()]) if (k.startsWith(`deal:${ws}:`)) cache.delete(k);
  };

  const need = (userId: string, ws: unknown): { client: TwentyClient; ws: Workspace } => {
    if (!isWorkspace(ws)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
    const client = crm.clientFor(userId, null, ws);
    if (!client) throw new HttpError(404, "That CRM workspace is not switched on.");
    return { client, ws };
  };
  async function twenty<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof TwentyError) throw new HttpError(error.status === 400 ? 400 : error.status === 404 ? 404 : 502, error.status === 0 ? "Twenty did not answer. Try again in a moment." : error.message);
      throw error;
    }
  }

  /** The note ids Kritt itself wrote for this seller's boards in a workspace. Those are the boards, not separate meetings. */
  function sentNoteIds(userId: string, ws: Workspace): Set<string> {
    const ids = new Set<string>();
    for (const b of store.listBoards(userId)) if (b.crm_workspace === ws) for (const n of store.crmNotes(b.id)) if (n.workspace === ws) ids.add(n.note_id);
    return ids;
  }

  function krittMeeting(board: Board): KrittMeeting {
    const facts = store.meetingFacts(board.id);
    const view = deps.view(board.id);
    const checks: KrittMeeting["checks"] = {};
    for (const t of view.topics) for (const c of t.checks) checks[`${t.id}.${c.id}`] = { status: c.status, note: c.raw ? "" : c.note };
    const held = facts.sessions.some((s) => s.started_at || s.ended_at) || view.passes > 0;
    return {
      kind: "kritt",
      board_id: board.id,
      name: board.opportunity_name,
      date: boardDate(facts.sessions, board.created_at),
      held,
      sent: store.crmNotes(board.id).some((n) => n.workspace === board.crm_workspace),
      length_min: boardMinutes(facts.sessions),
      planned_min: view.meeting.length_min,
      covered: view.topics.filter((t) => t.covered).map((t) => t.id as TopicId),
      checks,
      next_step: facts.next_step ? facts.next_step.replace(/\s+/g, " ").trim().slice(0, 300) : null,
      questions: view.topics.filter((t) => !t.covered).flatMap((t) => t.questions.map((text) => ({ topic: t.title, text }))),
    };
  }

  const noteMeeting = (client: TwentyClient, n: NoteFull, people: string[] = []): NoteMeeting => ({
    kind: "note",
    id: n.id,
    title: n.title,
    date: noteDate(n.title, n.markdown, n.createdAt),
    excerpt: excerptOf(n.markdown),
    url: client.recordUrl("note", n.id),
    person_ids: people,
    next_step: parseNextStep(n.markdown),
  });

  // ---- the board ----

  async function loadBoard(client: TwentyClient): Promise<BoardData> {
    const deals = await client.listDeals();
    const [companies, owners, links] = await Promise.all([
      client.companyNames(deals.map((d) => d.companyId ?? "")),
      client.memberNames(deals.map((d) => d.ownerId ?? "")),
      client.noteLinks({ opportunityIds: deals.map((d) => d.id) }),
    ]);
    const noteIds = [...new Set(links.map((l) => l.noteId))];
    const notes = new Map((await client.notesById(noteIds)).map((n) => [n.id, n]));
    const dealNotes = new Map<string, string[]>();
    for (const l of links) if (l.opportunityId && notes.has(l.noteId)) dealNotes.set(l.opportunityId, [...new Set([...(dealNotes.get(l.opportunityId) ?? []), l.noteId])]);
    return { deals, companies, owners, notes, dealNotes };
  }

  const amountOf = (d: DealRef) => (d.amountMicros && d.currency ? { micros: d.amountMicros, amount: d.amountMicros / 1e6, currency: d.currency } : null);

  /** `owner`: empty for every deal, "me" for deals no bot owns, or one of the viewer's bot ids. */
  async function board(userId: string, wsParam: unknown, refresh: boolean, owner = "", space = "") {
    const { client, ws } = need(userId, wsParam);
    const { value, at, hit } = await cached(`board:${ws}`, refresh, () => twenty(() => loadBoard(client)));
    const sent = sentNoteIds(userId, ws);
    const mine = store.dealBoards(userId, ws);
    const day = today(now());
    const stages = [...BOARD_STAGES];
    for (const d of value.deals) if (d.stage && !stages.includes(d.stage)) stages.push(d.stage);
    const botOwners = store.bots.dealOwners(ws);
    if (owner && owner !== "me" && store.bots.get(owner)?.owner_id !== userId) throw new HttpError(404, "Bot not found");
    // A person in a space (or a bot bound to one) sees only the deals sitting in a space they can read.
    const visible = store.spaces?.dealFilter(userId, ws) ?? (() => true);
    const shown = value.deals.filter((d) => visible(d.id)).filter((d) => !space || store.spaces.dealSpaceId(ws, d.id) === space).filter((d) => !owner || (owner === "me" ? !botOwners.has(d.id) : botOwners.get(d.id) === owner));
    const deals = shown.map((d) => {
      const kritt = mine.filter((b) => b.crm_opportunity_id === d.id).map(krittMeeting);
      const notes = (value.dealNotes.get(d.id) ?? []).filter((id) => !sent.has(id)).map((id) => noteMeeting(client, value.notes.get(id)!));
      const held = [...kritt.filter((m) => m.held).map((m) => m.date), ...notes.map((n) => n.date)].sort();
      const last = held.at(-1) ?? null;
      const cov = aggregateCoverage(kritt);
      const next = pickNextStep(kritt, notes);
      return {
        id: d.id,
        name: d.name,
        stage: d.stage,
        company: d.companyId ? { id: d.companyId, name: value.companies.get(d.companyId)?.name ?? "" } : null,
        amount: amountOf(d),
        close_date: d.closeDate,
        owner: d.ownerId ? (value.owners.get(d.ownerId) ?? null) : null,
        owner_bot: store.bots.chip(userId, botOwners.get(d.id) ?? null),
        crm_next: d.nextStep || d.nextStepDate ? { text: d.nextStep, date: d.nextStepDate } : null,
        next_step: next ? { text: next.text, owner: next.owner, by: next.by, date: next.date, source: next.source } : d.nextStep ? { text: d.nextStep, owner: null, by: null, date: null, source: "crm" as const } : null,
        last_meeting: last,
        days_since_meeting: daysBetween(last, day),
        stale: isStale(last, day),
        meetings: meetingCounts(kritt, notes.length),
        coverage: { topics: cov.topics.map((t) => ({ id: t.id, title: t.title, state: t.state })), covered: cov.covered, total: cov.total, gaps: cov.covered < cov.total },
        url: client.recordUrl("opportunity", d.id),
        ...workOf(userId, ws, d.id),
      };
    });
    return { workspace: ws, workspaces: crm.workspaces(), bots: store.bots.list(userId).map((b) => ({ id: b.id, name: b.name })), stages, today: day, fetched_at: new Date(at).toISOString(), cached: hit, deals };
  }

  // ---- one deal ----

  async function loadDeal(client: TwentyClient, id: string): Promise<DetailData> {
    const deal = await client.getDeal(id);
    const [company, links, people] = await Promise.all([
      deal.companyId ? client.companyNames([deal.companyId]) : Promise.resolve(new Map()),
      client.noteLinks({ opportunityIds: [id] }),
      deal.companyId ? client.listPeople(deal.companyId) : Promise.resolve([] as PersonRow[]),
    ]);
    const noteIds = [...new Set(links.map((l) => l.noteId))];
    const notes = new Map((await client.notesById(noteIds)).map((n) => [n.id, n]));
    const allLinks = noteIds.length ? await client.noteLinks({ noteIds }) : [];
    // Notes on the company that sit on no deal at all. Shown apart from the deal's own meetings, never counted as them.
    let companyNotes: NoteFull[] = [];
    if (deal.companyId) {
      const onCompany = [...new Set((await client.noteLinks({ companyIds: [deal.companyId] })).map((l) => l.noteId))].filter((n) => !notes.has(n));
      if (onCompany.length) {
        const onDeals = new Set((await client.noteLinks({ noteIds: onCompany })).filter((l) => l.opportunityId).map((l) => l.noteId));
        companyNotes = (await client.notesById(onCompany.filter((n) => !onDeals.has(n)))).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 40);
      }
    }
    return { deal, company: deal.companyId ? (company.get(deal.companyId) ?? { id: deal.companyId, name: "" }) : null, notes, noteIds: noteIds.filter((n) => notes.has(n)), links: allLinks, people, companyNotes };
  }

  /** Kritt boards and Twenty notes on one deal, merged. Shared by the deal page and the board header. */
  function meetingsOn(userId: string, ws: Workspace, client: TwentyClient, id: string, data: DetailData | null) {
    const sent = sentNoteIds(userId, ws);
    const kritt = store.dealBoards(userId, ws, id).map(krittMeeting);
    const notes = (data?.noteIds ?? []).filter((n) => !sent.has(n)).map((n) => noteMeeting(client, data!.notes.get(n)!, data!.links.filter((l) => l.noteId === n && l.personId).map((l) => l.personId as string)));
    return { kritt, notes, timeline: mergeTimeline(kritt, notes) };
  }

  /**
   * The steps logged on a deal that this caller may read, newest first, with every withdrawn one and the retraction rows left out (the case page's own rule).
   * Case logs never cross owners: every caller reads the steps written by bots whose locked lane is bound to this deal's space (the forge bot and the agent),
   * and a caller not held to a space also reads the steps its own bots wrote. The deal page's Steps and the account history both read it here, so they never differ.
   */
  function eventsOf(userId: string, ws: Workspace, id: string) {
    const heldCaller = crm.isHeld(userId, ws);
    const dealSpace = store.spaces.dealSpaceId(ws, id);
    const laneSpace = new Map<string, string | null>();
    const spaceBots = (botId: string, space: string | null) => {
      if (space === null) return false;
      if (!laneSpace.has(botId)) {
        const lane = store.mandate.lane(botId);
        laneSpace.set(botId, lane.version > 0 ? (lane.value.space_id ?? null) : null);
      }
      return laneSpace.get(botId) === space;
    };
    return visibleEvents(store.caseEvents.forDeal(ws, id)).filter((e) => spaceBots(e.actor.bot_id, dealSpace) || (!heldCaller && e.actor.owner_id === userId));
  }

  /**
   * Workstreams of one deal and their append-only log, in the same shape the dedicated workstream routes use.
   * A deal the caller may not read yields empty lists (the board already hides it; this is a second wall, not a probe).
   * Never includes proposals: those stay on GET .../workstreams for a person, and are omitted for a bot.
   */
  function workOf(userId: string, ws: Workspace, dealId: string) {
    const empty = { workstreams: [] as ReturnType<typeof workstreamView>[], workstream_history: [] as ReturnType<typeof changeEntry>[], open_count: 0, next_due: null as ReturnType<typeof workstreamView> | null };
    if (!store.workstreams?.mayRead(userId, ws, dealId)) return empty;
    const rows = store.workstreams.list(userId, ws, dealId);
    const nameOf = (botId: string | null) => (botId ? (store.bots.get(botId)?.name ?? "") : "");
    const next = nextDue(rows);
    return {
      workstreams: rows.map(workstreamView),
      workstream_history: store.workstreams.changes(userId, ws, dealId).map((c) => changeEntry(c, nameOf(c.bot_id))),
      open_count: rows.filter((r) => workstreamView(r).open).length,
      next_due: next ? workstreamView(next) : null,
    };
  }

  async function detail(userId: string, wsParam: unknown, id: string, refresh: boolean, asBot = false, via: string | undefined = undefined) {
    const { client, ws } = need(userId, wsParam);
    if (!isRecordId(id)) throw new HttpError(400, "Not a deal id.");
    const { value: data, at, hit } = await cached(`deal:${ws}:${id}`, refresh, () => twenty(() => loadDeal(client, id)));
    const { kritt, notes, timeline } = meetingsOn(userId, ws, client, id, data);
    const cov = aggregateCoverage(kritt);
    const day = today(now());
    const latest = [...kritt].sort((a, b) => (a.date < b.date ? 1 : -1)).find((m) => m.held) ?? [...kritt].sort((a, b) => (a.date < b.date ? 1 : -1))[0] ?? null;
    const next = pickNextStep(kritt, notes);
    const d = data.deal;
    const noteCount = (personId: string) => notes.filter((n) => n.person_ids.includes(personId)).length;
    const powerPlan = cov.topics.filter((t) => t.id === "power" || t.id === "plan").flatMap((t) => t.checks.filter((c) => c.note && c.status !== "missing").map((c) => ({ topic: t.title, label: c.label, status: c.status, note: c.note, meeting: c.meeting })));
    // A person working in a space sees the deal's own contact only, not everyone at the company, and no notes that sit on the company alone.
    const heldCaller = crm.isHeld(userId, ws);
    const visiblePeople = heldCaller ? data.people.filter((p) => p.id === d.pointOfContactId) : data.people;
    const people = visiblePeople.map((p) => {
      const key = normName(p.name);
      const last = key.split(" ").pop() ?? "";
      const mine = powerPlan.filter((n) => key && (normName(n.note).includes(key) || (last.length >= 4 && normName(n.note).split(" ").includes(last))));
      return { id: p.id, name: p.name, job_title: p.jobTitle, email: p.email, meetings: noteCount(p.id), url: client.recordUrl("person", p.id), point_of_contact: p.id === d.pointOfContactId, notes: mine };
    });
    const stages = [...BOARD_STAGES];
    if (d.stage && !stages.includes(d.stage)) stages.push(d.stage);
    const held = [...kritt.filter((m) => m.held).map((m) => m.date), ...notes.map((n) => n.date)].sort();
    const poc = people.find((p) => p.point_of_contact);
    const matched = new Set(people.flatMap((p) => p.notes.map((n) => n.note)));
    return {
      workspace: ws,
      cached: hit,
      fetched_at: new Date(at).toISOString(),
      deal: { id: d.id, name: d.name, stage: d.stage, stages, amount: amountOf(d), close_date: d.closeDate, url: client.recordUrl("opportunity", d.id), crm_next_step: d.nextStep, crm_next_step_date: d.nextStepDate },
      company: data.company ? { ...data.company, url: client.recordUrl("company", data.company.id) } : null,
      point_of_contact: poc ? { id: poc.id, name: poc.name, job_title: poc.job_title } : null,
      today: day,
      last_meeting: held.at(-1) ?? null,
      stale: isStale(held.at(-1) ?? null, day),
      meetings: meetingCounts(kritt, notes.length),
      coverage: cov,
      timeline,
      company_notes: (heldCaller ? [] : data.companyNotes).map((n) => noteMeeting(client, n)).sort((a, b) => (a.date < b.date ? 1 : -1)).map(({ id, title, date, excerpt, url }) => ({ id, title, date, excerpt, url })),
      people,
      power_plan_notes: powerPlan.filter((n) => !matched.has(n.note)),
      // The steps logged on this deal, newest first, with every withdrawn one and the retraction rows left out (the case page's own rule).
      // Case logs never cross owners: every caller reads the steps written by bots whose locked lane is bound to this deal's space (the forge bot and the agent), and a caller not held to a space also reads the steps its own bots wrote.
      ...(asBot ? {} : { events: eventsOf(userId, ws, id).slice(0, STEPS_MAX).map((e) => ({ event_id: e.event_id, ts: e.ts, kind: e.kind, by: store.bots.get(e.actor.bot_id)?.name ?? "", summary: e.summary, source: e.source })) }),
      // Only the platform owner's own browser session sees which space the deal sits in: the space control on the page is theirs. A bot never does.
      ...(!asBot && via === "session" && store.spaces.isPlatformOwner(userId) ? { space_id: store.spaces.dealSpaceId(ws, id) } : {}),
      ...workOf(userId, ws, id),
      next_steps: {
        crm: d.nextStep,
        latest: next ? { text: next.text, owner: next.owner, by: next.by, date: next.date, source: next.source, board_id: next.board_id, note_id: next.note_id } : null,
        plan_from: latest ? { board_id: latest.board_id, name: latest.name, date: latest.date } : null,
        open_questions: latest ? latest.questions.slice(0, 12) : [],
      },
    };
  }

  /** Stage change: asks first, writes only after confirm is true. */
  async function changeStage(userId: string, wsParam: unknown, id: string, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
    const { client, ws } = need(userId, wsParam);
    if (!isRecordId(id)) throw new HttpError(400, "Not a deal id.");
    if (!isStage(body.stage)) throw new HttpError(400, "Stage must be an upper-case Twenty stage such as MEETING.");
    const to = body.stage;
    enforceLane(ws, "move_stage", { stage_to: to });
    const deal = await twenty(() => client.getDeal(id));
    if (deal.stage === to) throw new HttpError(400, "The deal is already in that stage.");
    if (body.confirm !== true) return { status: 409, body: { error: "Confirm the stage change. It is written to Twenty.", would: { deal: deal.name, from: deal.stage, to } } };
    await twenty(() => client.updateOpportunity(id, { stage: to }));
    deps.changes?.log({ user_id: userId, workspace: ws, record_type: "deal", record_id: id, op: "set_stage", before: { stage: deal.stage }, after: { stage: to }, source: "ui" });
    forget(ws);
    return { status: 200, body: { id, name: deal.name, from: deal.stage, stage: to } };
  }

  // ---- triage: every open deal, oldest activity first, Kritt's guess beside it ----

  /** Read-only. Plain text from what Twenty and the boards already hold; no model call. */
  async function triage(userId: string, wsParam: unknown, refresh: boolean) {
    const { client, ws } = need(userId, wsParam);
    const { value, at, hit } = await cached(`board:${ws}`, refresh, () => twenty(() => loadBoard(client)));
    const sent = sentNoteIds(userId, ws);
    const mine = store.dealBoards(userId, ws);
    const day = today(now());
    const visible = store.spaces?.dealFilter(userId, ws) ?? (() => true);
    const rows = value.deals
      .filter((d) => visible(d.id))
      .filter((d) => isTriageStage(d.stage))
      .map((d) => {
        const kritt = mine.filter((b) => b.crm_opportunity_id === d.id).map(krittMeeting);
        const noteIds = (value.dealNotes.get(d.id) ?? []).filter((id) => !sent.has(id));
        const notes = noteIds.map((id) => noteMeeting(client, value.notes.get(id)!));
        const last = [...kritt.filter((m) => m.held).map((m) => m.date), ...notes.map((n) => n.date)].sort().at(-1) ?? null;
        const next = pickNextStep(kritt, notes);
        const nextText = d.nextStep ?? next?.text ?? null;
        const nextDate = d.nextStepDate ?? (next?.by && isCalendarDay(next.by) ? next.by : null);
        const seen = [
          ...kritt.filter((m) => m.held).map((m) => ({ date: m.date, question: m.questions[0] ? `${m.questions[0].topic}: ${m.questions[0].text}` : null, excerpt: null as string | null })),
          ...noteIds.map((id) => {
            const n = value.notes.get(id)!;
            return { date: noteDate(n.title, n.markdown, n.createdAt), question: parseOpenQuestion(n.markdown), excerpt: excerptOf(n.markdown, 1, 200)[0] ?? null };
          }),
        ].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
        const newest = seen[0];
        const where = [
          nextText ? `Next step: ${nextText}${nextDate ? ` (${nextDate})` : ""}` : "No next step recorded.",
          newest?.question ? `Open question: ${newest.question}` : newest?.excerpt ? `Last note: ${newest.excerpt}` : "No open question recorded.",
        ];
        const days = daysBetween(last, day);
        return {
          id: d.id,
          name: d.name,
          company: d.companyId ? (value.companies.get(d.companyId)?.name ?? "") : "",
          stage: d.stage,
          last_activity: last,
          days_since: days,
          ago: agoText(days),
          meetings: kritt.length + notes.length,
          where,
          next_step: nextText ? { text: nextText, date: nextDate } : null,
          guess: triageGuess(last, day, nextDate),
          url: client.recordUrl("opportunity", d.id),
        };
      })
      .sort((a, b) => (a.last_activity === b.last_activity ? a.name.localeCompare(b.name) : a.last_activity === null ? -1 : b.last_activity === null ? 1 : a.last_activity < b.last_activity ? -1 : 1));
    const counts = { live: 0, stale: 0, dead: 0 };
    for (const r of rows) counts[r.guess]++;
    return { workspace: ws, workspaces: crm.workspaces(), today: day, fetched_at: new Date(at).toISOString(), cached: hit, counts, deals: rows };
  }

  type Change = { id: string; action: "live" | "lost" | "won" | "restore"; text: string; date: string; stage: string };
  const MAX_CHANGES = 400;

  /**
   * Writes a batch of triage decisions, one PATCH per changed deal, one after the other (the client throttles to Twenty's limit).
   * Lost needs confirm: true once for the whole batch. Restore puts a Lost deal back in a stage, for the undo list.
   * Each deal is read first, so a deal id from the other workspace is a 404 for that deal and nothing is written for it.
   */
  async function applyTriage(userId: string, wsParam: unknown, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
    const { client, ws } = need(userId, wsParam);
    if (!Array.isArray(body.changes) || !body.changes.length) throw new HttpError(400, "Send at least one change.");
    if (body.changes.length > MAX_CHANGES) throw new HttpError(400, `At most ${MAX_CHANGES} changes in one batch.`);
    const seen = new Set<string>();
    const changes: Change[] = body.changes.map((raw: unknown) => {
      const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      if (!isRecordId(c.id)) throw new HttpError(400, "Every change needs a deal id.");
      if (c.action !== "live" && c.action !== "lost" && c.action !== "won" && c.action !== "restore") throw new HttpError(400, "Action must be live, lost, won or restore.");
      if (seen.has(c.id)) throw new HttpError(400, "A deal appears twice in the batch.");
      seen.add(c.id);
      if (c.action === "restore" && !(isStage(c.stage) && !isClosedStage(c.stage))) throw new HttpError(400, "Restore needs the stage to go back to.");
      return { id: c.id, action: c.action, text: clean(c.next_step, 400), date: typeof c.next_step_date === "string" ? c.next_step_date.trim() : "", stage: typeof c.stage === "string" ? c.stage : "" };
    });
    // A bot's triage is checked change by change before anything is written: closing is refused, a next step is a post-it, a restore is a stage move.
    for (const c of changes) enforceLane(ws, c.action === "live" ? "add_postit" : "move_stage", { stage_to: c.action === "lost" ? "LOST" : c.action === "won" ? "WON" : c.stage });
    const lost = changes.filter((c) => c.action === "lost").length;
    const won = changes.filter((c) => c.action === "won").length;
    if ((lost || won) && body.confirm !== true) return { status: 409, body: { error: "Confirm once for the whole batch. Lost and Won deals are written to Twenty.", would: { lost, won, workspace: ws } } };
    const results: { id: string; name: string | null; action: string; ok: boolean; from?: string | null; error?: string }[] = [];
    let down = false;
    for (const c of changes) {
      if (down) {
        results.push({ id: c.id, name: null, action: c.action, ok: false, error: "Not tried: Twenty did not answer." });
        continue;
      }
      try {
        // A deal the caller may not write is a 404 for that deal, whoever asked: the space of the DEAL decides, not the caller's say-so.
        store.spaces.assertDeal(userId, ws, c.id, "write");
        if (c.action === "live" && !c.text && !c.date) throw new HttpError(400, "Nothing to write: add a next step or a date.");
        if (c.date && !isCalendarDay(c.date)) throw new HttpError(400, "The date must be a real day, YYYY-MM-DD.");
        const deal = await twenty(() => client.getDeal(c.id));
        const record = (op: string, patch: DealPatch) => deps.changes?.log({ user_id: userId, workspace: ws, record_type: "deal", record_id: c.id, op, before: dealFields(deal, Object.keys(patch) as (keyof DealPatch)[]), after: patch, source: "ui" });
        if (c.action === "restore") {
          if (!isClosedStage(deal.stage)) throw new HttpError(409, "The deal is no longer closed.");
          await twenty(() => client.updateOpportunity(c.id, { stage: c.stage }));
          record("set_stage", { stage: c.stage });
        } else if (deal.stage === "CUSTOMER") throw new HttpError(409, "Customer deals are not triaged.");
        else if (c.action === "lost" || c.action === "won") {
          const to = c.action === "lost" ? "LOST" : "WON";
          const word = c.action === "lost" ? "Lost" : "Won";
          if (deal.stage === to) throw new HttpError(409, `The deal is already ${word}.`);
          if (isClosedStage(deal.stage)) throw new HttpError(409, `The deal is ${deal.stage === "LOST" ? "Lost" : "Won"}; restore it first.`);
          await twenty(() => client.updateOpportunity(c.id, { stage: to }));
          record("set_stage", { stage: to });
        } else {
          if (isClosedStage(deal.stage)) throw new HttpError(409, `The deal is ${deal.stage === "LOST" ? "Lost" : "Won"}; restore it first.`);
          const patch: DealPatch = { ...(c.text ? { nextStep: c.text } : {}), nextStepDate: c.date || null };
          await twenty(() => client.updateOpportunity(c.id, patch));
          record("set_next_step", patch);
        }
        results.push({ id: c.id, name: deal.name, action: c.action, ok: true, from: deal.stage });
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        if (error.status === 502) down = true;
        results.push({ id: c.id, name: null, action: c.action, ok: false, error: error.message });
      }
    }
    if (results.some((r) => r.ok)) forget(ws);
    return { status: 200, body: { workspace: ws, applied: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results } };
  }

  /**
   * Deal and company names for the Boards page: one batched read per workspace (deals, then their companies), cached about a minute.
   * Reuses the deal board's cache when it is warm. Never throws and never waits long: null means "names unavailable", and the list falls back to labels.
   */
  async function directory(userId: string, wsParam: Workspace, companyIds: string[]): Promise<{ deals: Map<string, DealRef>; companies: Map<string, string> } | null> {
    let client: TwentyClient;
    try {
      client = need(userId, wsParam).client;
    } catch {
      return null;
    }
    const warm = cache.get(`board:${wsParam}`);
    const load = async () => {
      if (warm && now() - warm.at < TTL_MS) {
        try {
          const b = (await warm.value) as BoardData;
          const missing = companyIds.filter((id) => !b.companies.has(id));
          const extra = missing.length ? await client.companyNames(missing) : new Map();
          return { deals: new Map(b.deals.map((d) => [d.id, d])), companies: new Map([...b.companies, ...extra].map(([id, c]) => [id, c.name])) };
        } catch {
          /* fall through to a fresh read */
        }
      }
      const deals = await twenty(() => client.listDeals());
      const names = await twenty(() => client.companyNames([...deals.map((d) => d.companyId ?? ""), ...companyIds]));
      return { deals: new Map(deals.map((d) => [d.id, d])), companies: new Map([...names].map(([id, c]) => [id, c.name])) };
    };
    const key = `names:${wsParam}:${createHash("sha1").update([...new Set(companyIds)].sort().join(",")).digest("hex").slice(0, 12)}`;
    try {
      const pending = cached(key, false, load).then((r) => r.value);
      const all = await Promise.race([pending, new Promise<null>((resolve) => setTimeout(() => resolve(null), NAMES_WAIT_MS).unref())]);
      if (!all) return null;
      // The names are workspace wide and cached once: a person in a space (or a bot bound to one) gets only the deals of their space,
      // and only the company names those deals (or the ids they asked about) point to.
      const visible = store.spaces?.dealFilter(userId, wsParam) ?? (() => true);
      const deals = new Map([...all.deals].filter(([id]) => visible(id)));
      if (deals.size === all.deals.size) return all;
      const keepCompany = new Set([...deals.values()].map((d) => d.companyId ?? "").concat(companyIds));
      return { deals, companies: new Map([...all.companies].filter(([id]) => keepCompany.has(id))) };
    } catch {
      return null;
    }
  }

  /** A new Kritt board linked to this deal and its company, in the same workspace. */
  async function newMeeting(userId: string, wsParam: unknown, id: string, body: Record<string, unknown>) {
    const { client, ws } = need(userId, wsParam);
    if (!isRecordId(id)) throw new HttpError(400, "Not a deal id.");
    const deal = await twenty(() => client.getDeal(id));
    if (!deal.companyId) throw new HttpError(409, "This deal has no company in Twenty. Link a company there first.");
    const count = store.dealBoards(userId, ws, id).length;
    const name = clean(body.name, 120) || `${deal.name.slice(0, 90)} · meeting ${count + 1}`;
    const created = store.createBoard(userId, { opportunity_name: name, language: typeof body.language === "string" ? body.language : undefined });
    store.setCrmLink(created.id, { workspace: ws, company_id: deal.companyId, opportunity_id: id });
    return { board_id: created.id, name, workspace: ws };
  }

  /** Header of a board: which deal it is on and where it sits among that deal's meetings. Degrades to Kritt-only counts when Twenty is down. */
  async function boardDeal(userId: string, boardId: string) {
    const b = store.boardFor(userId, boardId);
    const ws = b.crm_workspace;
    if (!isWorkspace(ws) || !b.crm_opportunity_id) return { linked: false };
    const client = crm.clientFor(userId, boardId, ws);
    if (!client) return { linked: false };
    const id = b.crm_opportunity_id;
    let name: string | null = null;
    let data: DetailData | null = null;
    try {
      data = (await cached(`deal:${ws}:${id}`, false, () => twenty(() => loadDeal(client, id)))).value;
      name = data.deal.name;
    } catch {
      /* label only */
    }
    const { timeline } = meetingsOn(userId, ws, client, id, data);
    const here = timeline.find((e) => e.kind === "kritt" && e.board_id === boardId);
    return { linked: true, workspace: ws, deal: { id, name, page: `/deals/${ws}/${id}`, url: client.recordUrl("opportunity", id) }, n: here?.no ?? null, m: timeline.length, twenty: Boolean(data) };
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, readJson, send } = h;
    const off = () => {
      if (!crm.enabled()) throw new HttpError(404, "Not found");
    };
    on("GET", "/api/crm/:ws/deals", async (_req, res, url, p, user) => {
      const me = requireUser(user);
      off();
      send(res, 200, await board(me.id, p.ws, url.searchParams.get("refresh") === "1", url.searchParams.get("owner") ?? "", url.searchParams.get("space") ?? ""));
    });
    // Fixed paths before /deals/:id so "triage" is never read as a deal id.
    on("GET", "/api/crm/:ws/deals/triage", async (_req, res, url, p, user) => {
      const me = requireUser(user);
      off();
      send(res, 200, await triage(me.id, p.ws, url.searchParams.get("refresh") === "1"));
    });
    on("POST", "/api/crm/:ws/deals/triage/apply", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      off();
      const out = await applyTriage(me.id, p.ws, await readJson<Record<string, unknown>>(req));
      send(res, out.status, out.body);
    });
    on("GET", "/api/crm/:ws/deals/:id", async (_req, res, url, p, user) => {
      const me = requireUser(user);
      off();
      send(res, 200, await detail(me.id, p.ws, p.id, url.searchParams.get("refresh") === "1", Boolean((user as { bot?: unknown } | null)?.bot), (user as { via?: string } | null)?.via));
    });
    on("PATCH", "/api/crm/:ws/deals/:id", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      off();
      const out = await changeStage(me.id, p.ws, p.id, await readJson<Record<string, unknown>>(req));
      send(res, out.status, out.body);
    });
    on("POST", "/api/crm/:ws/deals/:id/boards", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      off();
      send(res, 201, await newMeeting(me.id, p.ws, p.id, await readJson<Record<string, unknown>>(req)));
    });
    on("GET", "/api/boards/:id/deal", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      off();
      send(res, 200, await boardDeal(me.id, p.id));
    });
  }

  return { mount, board, detail, forget, directory, need, twenty, eventsOf };
}
