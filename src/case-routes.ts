// One case per deal, step 1: the read-only Business case view and its routes. A seller reads only their own deal cases and boards.
// Rebuild and the migration are owner only and metered (kind "case"). Nothing here reaches a client or share page.
import { businessCaseEvidence, projectPack } from "./methodology/project.ts";
import { heartbeat, withHeartbeat } from "./heartbeat.ts";
import type http from "node:http";
import { boardDate } from "./deals.ts";
import { allItems, LEVEL_TITLES, meetingsAdded, type BusinessCase } from "./business-case-model.ts";
import { randomUUID } from "node:crypto";
import { buildBusinessCase, createCaseCaller, isBuilding, type CaseCaller, type Deps } from "./business-case.ts";
import { isIngesting, rerunIngestion, type ListenDeps } from "./case-listener.ts";
import { currentActor } from "./actor.ts";
import { addNote, mutatePeople, removeNote, type AddNoteInput, type NoteContext, type NoteResult } from "./case-notes.ts";
import type { NoteRow } from "./case-notes-store.ts";
import type { createChanges } from "./changes.ts";
import { migrateCases } from "./case-migrate.ts";
import { addLink, addNode, editNode, moveNode, removeLink, repair } from "./case-tree.ts";
import type { PrepAi } from "./prep-ai.ts";
import type { Crm } from "./crm-routes.ts";
import { isRecordId, isWorkspace, TwentyError, type TwentyClient, type Workspace } from "./crm-twenty.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;
type DealCaseRow = ReturnType<Store["dealCases"]["list"]>[number];

/** A build runs in the background so a big deal never waits on the proxy. Jobs live in memory: a restart forgets them, and the next build starts clean. */
export type Job = { id: string; user_id: string; kind: "rebuild" | "migrate" | "ingest"; deal_case_id: string | null; status: "running" | "done" | "error"; error: string | null; result: unknown; started_at: string; finished_at: string | null };
const JOB_KEEP = 50;
const JOB_TTL_MS = 3_600_000;

export function createCaseRoutes(deps: { store: Store; crm: Crm; ai: PrepAi; caller?: CaseCaller; now?: () => Date; canRebuild?: (userId: string) => boolean; /** The workspace's own email domains, to tell our side from the client's on an invite. */ ownDomains?: (workspace: string) => string[]; /** May this person make someone the client's: the owner, or a partner of the workspace. Only they can, by hand, by a text or by the "Said by" choice. */ mayCreditClient?: (userId: string, workspace: string) => boolean; /** The change log: who added, edited or removed a note or a person on a case. */ changes?: ReturnType<typeof createChanges>; /** Tests replace the two listener steps; production uses the model. */ listenModels?: ListenDeps["models"] }) {
  const { store, crm } = deps;
  /** Each model call of a build is a sign of life for the per-deal guard (src/heartbeat.ts). */
  const beating = (inner: CaseCaller): CaseCaller => (async (...args: Parameters<CaseCaller>) => {
    heartbeat();
    const out = await inner(...args);
    heartbeat();
    return out;
  }) as CaseCaller;
  const buildDeps: Deps = { store, ai: deps.ai, caller: beating(deps.caller ?? createCaseCaller(deps.ai)), now: deps.now, clientFor: (userId, ws) => (crm.enabled() ? crm.clientFor(userId, null, ws) : null) };

  const listenDeps: ListenDeps = { ai: deps.ai, models: deps.listenModels };
  const noteDeps = { ...listenDeps, now: deps.now };
  const own = (ws: string) => deps.ownDomains?.(ws) ?? [];
  const mayCredit = (userId: string, ws: string) => Boolean(deps.mayCreditClient?.(userId, ws));
  /** Every note and every person written to a case is in the change log, with who did it (a bot's name when a bot did). Not undoable from the log. */
  const logCase = (userId: string, ws: string, dealCaseId: string, op: string, before: unknown, after: unknown) => {
    if (isWorkspace(ws)) deps.changes?.log({ user_id: userId, workspace: ws, record_type: "case", record_id: dealCaseId, op, before, after, source: "ui" });
  };
  const jobs = new Map<string, Job>();
  const nowMs = () => (deps.now?.() ?? new Date()).getTime();
  /** Starts the work now and answers at once. A failure ends up on the job, never as an unhandled rejection. */
  function startJob(userId: string, kind: Job["kind"], dealCaseId: string | null, work: () => Promise<unknown>): Job {
    for (const [id, j] of jobs) if (j.status !== "running" && nowMs() - Date.parse(j.finished_at ?? j.started_at) > JOB_TTL_MS) jobs.delete(id);
    while (jobs.size >= JOB_KEEP) {
      const oldest = [...jobs.values()].find((j) => j.status !== "running");
      if (!oldest) break;
      jobs.delete(oldest.id);
    }
    const job: Job = { id: randomUUID(), user_id: userId, kind, deal_case_id: dealCaseId, status: "running", error: null, result: null, started_at: new Date(nowMs()).toISOString(), finished_at: null };
    jobs.set(job.id, job);
    void work().then(
      (result) => Object.assign(job, { status: "done", result, finished_at: new Date(nowMs()).toISOString() }),
      (error) => Object.assign(job, { status: "error", error: error instanceof HttpError ? error.message : "The build failed. Try again in a moment.", finished_at: new Date(nowMs()).toISOString() }),
    );
    return job;
  }
  /** The latest build of this case, when it failed: the page says so and offers Rebuild. A later good build clears it. */
  const lastFailure = (dealCaseId: string) => {
    const latest = [...jobs.values()].filter((j) => j.deal_case_id === dealCaseId && j.kind === "rebuild").sort((a, b) => (a.started_at < b.started_at ? 1 : -1))[0];
    return latest?.status === "error" ? { error: latest.error, at: latest.finished_at } : null;
  };
  const runningFor = (dealCaseId: string) => [...jobs.values()].find((j) => j.deal_case_id === dealCaseId && j.status === "running") ?? null;
  const publicJob = (j: Job) => ({ id: j.id, kind: j.kind, status: j.status, error: j.error, result: j.status === "done" ? j.result : null, started_at: j.started_at, finished_at: j.finished_at });

  const need = (userId: string, ws: unknown): { client: TwentyClient; ws: Workspace } => {
    if (!isWorkspace(ws)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
    const client = crm.enabled() ? crm.clientFor(userId, null, ws) : null;
    if (!client) throw new HttpError(404, "That CRM workspace is not switched on.");
    return { client, ws };
  };
  async function twenty<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof TwentyError) throw new HttpError(error.status === 404 ? 404 : 502, error.status === 0 ? "Twenty did not answer. Try again in a moment." : error.message);
      throw error;
    }
  }

  /** What the page needs: the deal, the case, its latest business case with resolved source links, the meetings and the prep cases. */
  async function view(userId: string, ws: Workspace, client: TwentyClient, dealId: string, isOwner: boolean) {
    const found = store.dealCases.byDeal(ws, dealId);
    const dc = found && store.dealCases.may(userId, found, "read") ? found : null;
    let deal: Record<string, unknown> | null = null;
    try {
      const d = await client.getDeal(dealId);
      const company = d.companyId ? ((await client.companyNames([d.companyId])).get(d.companyId) ?? null) : null;
      deal = { id: d.id, name: d.name, stage: d.stage, close_date: d.closeDate, company: company ? { id: company.id, name: company.name, url: client.recordUrl("company", company.id) } : null, url: client.recordUrl("opportunity", d.id) };
    } catch {
      deal = null;
    }
    const row = dc ? store.dealCases.latest(dc.id) : null;
    const bc = row ? (row.json as BusinessCase) : null;
    const reachable = (id: string) => {
      try {
        return [store.boardFor(userId, id)];
      } catch {
        return [];
      }
    };
    const boards = (dc ? store.dealCases.boardIds(dc.id).flatMap(reachable) : store.dealBoards(userId, ws, dealId)).filter((b) => !b.rehearsal_case_id);
    const added = bc ? meetingsAdded(bc) : new Map();
    const meetings = boards
      .map((b) => {
        const facts = store.meetingFacts(b.id);
        const mine = (added.get(b.id) ?? []) as { level: keyof typeof LEVEL_TITLES | "people"; text: string; status: string }[];
        const lv = store.live.byBoard(userId, b.id);
        const live = lv ? { id: lv.id, status: lv.status, goal: lv.goal, started_at: lv.created_at, ended_at: lv.ended_at, url: `/case/${lv.workspace}/${lv.opportunity_id}/live?mode=${lv.mode}&m=${lv.id}` } : null;
        return { board_id: b.id, name: b.opportunity_name, date: boardDate(facts.sessions, b.created_at), live, held: facts.sessions.some((s) => s.started_at || s.ended_at), url: `/#/b/${b.id}`, added: mine.map((a) => ({ ...a, level_title: a.level === "people" ? "People" : LEVEL_TITLES[a.level] })) };
      })
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    const prepIds = dc ? store.dealCases.prepCaseIds(dc.id) : store.cases.list(userId, { workspace: ws, opportunity_id: dealId }).map((c) => c.id);
    const prep_cases = prepIds.flatMap((id) => {
      try {
        return [store.cases.forOwner(userId, id)];
      } catch {
        return [];
      }
    }).map((c) => ({ id: c.id, title: c.title, url: `/case/${ws}/${dealId}#prep` }));
    // Where each source id leads. Only this seller's boards and prep cases get a link.
    const urls: Record<string, string> = {};
    for (const m of meetings) urls[m.board_id] = m.url;
    for (const p of prep_cases) urls[p.id] = p.url;
    if (bc) for (const { item } of allItems(bc)) for (const s of item.sources) if (s.twenty_note_id) urls[s.twenty_note_id] = client.recordUrl("note", s.twenty_note_id);
    const writer = isOwner || (store.spaces.scoped(userId) && store.spaces.mayDeal(userId, ws, dealId, "write"));
    const methodOf = (w: string, d: string, tree: Parameters<typeof businessCaseEvidence>[0] | null) => {
      const choice = store.methods.forDeal(w, d);
      const p = projectPack(choice.pack, tree ? businessCaseEvidence(tree) : [], "en");
      return { source: choice.source, pack: p.pack, factors: p.factors, weakest: p.weakest, say_next: p.say_next, stages: p.stages, topics: p.topics };
    };
    return {
      workspace: ws,
      deal,
      notes: dc ? store.caseNotes.notes(dc.id).map((n) => noteView(n, userId, isOwner)) : [],
      attendees: dc ? store.caseNotes.attendees(dc.id).map(attendeeView) : [],
      can_note: writer,
      can_credit_client: writer && mayCredit(userId, ws),
      deal_case: dc ? { id: dc.id, title: dc.title, created_at: dc.created_at, updated_at: dc.updated_at } : null,
      business_case: row ? { version: row.version, created_by: row.created_by, created_at: row.created_at, case: bc } : null,
      /** The same version as a tree (src/case-tree.ts). `business_case.case` stays as the old shape for readers of it. */
      tree: row ? row.tree : null,
      versions: dc ? store.dealCases.versions(dc.id) : [],
      level_titles: LEVEL_TITLES,
      /** The pack this deal reads under, and the business case read through it: factors, checks, "Say next" and stage gates over the same evidence. */
      method: methodOf(ws, dealId, bc),
      meetings,
      prep_cases,
      urls,
      can_rebuild: isOwner || (store.spaces.scoped(userId) && store.spaces.mayDeal(userId, ws, dealId, "write")),
      can_rerun: isOwner || (store.spaces.scoped(userId) && store.spaces.mayDeal(userId, ws, dealId, "write")),
      /** What we sell: the offerings on offer in this workspace and the ones this case has in play (empty means all). */
      offerings: (store.sell.latest(ws)?.profile.offerings ?? []).map((o) => ({ id: o.id, name: o.name })),
      offering_ids: dc ? store.sell.offeringIds(dc.id) : [],
      building: dc && (runningFor(dc.id) || isBuilding(dc.id) || isIngesting(dc.id)) ? { job_id: runningFor(dc.id)?.id ?? null } : null,
      build_error: dc ? lastFailure(dc.id) : null,
      deal_page: `/case/${ws}/${dealId}`,
    };
  }

  /** A note as the page lists it. The raw text is the author's own words and stays on the case; it is clipped here. */
  const noteView = (n: NoteRow, userId: string, isOwner: boolean) => ({ id: n.id, author_name: n.by_bot ?? n.author_name, by_bot: n.by_bot, created_at: n.created_at, kind: n.kind, filename: n.filename, classification: n.classification, board_id: n.board_id, text: n.text.slice(0, 2000), added: n.added, can_delete: isOwner || n.author_user_id === userId });
  const attendeeView = (a: ReturnType<Store["caseNotes"]["attendees"]>[number]) => ({ id: a.id, board_id: a.board_id, name: a.name, email: a.email, org: a.org, role: a.role, side: a.side, origin: a.origin, note_id: a.note_id });

  /** The people and domains an invite is read against: the workspace's own domains and the deal's company. Best effort: Twenty not answering only means fewer sides are known. */
  async function noteContext(userId: string, name: string, bot: string | null, client: TwentyClient, dc: DealCaseRow): Promise<NoteContext> {
    let company = "";
    let companyDomain: string | null = null;
    try {
      const d = await client.getDeal(dc.opportunity_id);
      const c = d.companyId ? (await client.companyNames([d.companyId])).get(d.companyId) : undefined;
      company = c?.name ?? "";
      companyDomain = c?.domain ?? null;
    } catch {
      /* the sides stay unknown */
    }
    return { author: { userId, name, bot }, ownDomains: own(dc.workspace), companyDomain, deal: dc.title, company };
  }

  /** Adds a note to the case of a deal: the one path behind the page, the live screen and the bot tool. The caller has passed the permission check. */
  async function noteTo(userId: string, ws: Workspace, dealId: string, input: AddNoteInput & { said_by?: string | null }, opts: { read: boolean } = { read: true }): Promise<NoteResult> {
    const client = crm.enabled() ? crm.clientFor(userId, null, ws) : null;
    if (!client) throw new HttpError(404, "That CRM workspace is not switched on.");
    const dc = await ensureCase(userId, client, ws, dealId);
    // One reading of the tree at a time, said before any model is called, on every path (the page, the live screen, a bot).
    if (opts.read && (runningFor(dc.id) || isBuilding(dc.id) || isIngesting(dc.id))) throw new HttpError(409, "This case is already being read or built. Wait for it to finish.");
    const user = store.userById(userId);
    const release = store.spaces.beginJob(dc.workspace, dc.opportunity_id);
    try {
      const ctxNote = await noteContext(userId, user?.name || user?.email || "Seller", currentActor() ? currentActor()!.bot_name || "Bot" : null, client, dc);
      const out = await addNote(noteDeps, dc, input, ctxNote, { read: opts.read, said_by: input.said_by ?? null, mayCreditClient: !ctxNote.author.bot && mayCredit(userId, ws) });
      logCase(userId, ws, dc.id, "case_note_add", null, { note_id: out.note.id, opportunity_id: dc.opportunity_id, kind: out.note.kind, classification: out.classification, meeting: out.note.board_id, added: out.added.length, people: out.attendees.length });
      return out;
    } finally {
      release();
    }
  }

  function summary(c: DealCaseRow) {
    const row = store.dealCases.latest(c.id);
    const bc = row?.json as BusinessCase | undefined;
    return { id: c.id, workspace: c.workspace, opportunity_id: c.opportunity_id, title: c.title, updated_at: c.updated_at, meetings: store.dealCases.boardIds(c.id).length, prep_cases: store.dealCases.prepCaseIds(c.id).length, version: row?.version ?? 0, scores: bc?.scores ?? null, page: `/case/${c.workspace}/${c.opportunity_id}` };
  }

  /** Finds or creates the case for a deal (from Twenty) and links its boards and prep cases. */
  async function ensureCase(userId: string, client: TwentyClient, ws: Workspace, dealId: string) {
    const deal = await twenty(() => client.getDeal(dealId));
    const made = store.dealCases.ensure(userId, { workspace: ws, opportunity_id: dealId, company_id: deal.companyId, title: deal.name });
    if (!made) throw new HttpError(409, "This deal's case belongs to another seller.");
    store.dealCases.linkBoards(made.row);
    store.dealCases.linkPrepCases(made.row);
    return made.row;
  }

  /** One follow-up build per case: an upload that lands during a build asks for it, and it starts when that build ends. */
  const pending = new Map<string, string>();
  const startRebuild = (userId: string, dc: DealCaseRow, by: "user" | "auto", afterBoard?: string): Job => {
    // The per-deal guard (src/spaces-store.ts): a build does not start while the deal is being moved to another space, and a move waits for it.
    const release = store.spaces.beginJob(dc.workspace, dc.opportunity_id);
    const job = startJob(userId, "rebuild", dc.id, () => withHeartbeat(() => store.spaces.beat(dc.workspace, dc.opportunity_id), async () => {
      try {
        const out = await buildBusinessCase(buildDeps, userId, dc, by === "auto" ? "meeting" : "user");
        if ("skipped" in out) throw new HttpError(409, out.skipped);
        // After an upload: one pass over the whole meeting with the two-step listener re-checks the structure. A failure here never fails the build.
        if (afterBoard) await wholeMeeting(userId, dc, afterBoard);
        return { version: out.version, by: out.by, cost_usd: out.cost_usd };
      } finally {
        release();
        const next = pending.get(dc.id);
        pending.delete(dc.id);
        if (next) {
          setImmediate(() => {
            try {
              if (!runningFor(dc.id) && !isBuilding(dc.id)) startRebuild(next, dc, "auto");
            } catch (error) {
              // The deal is being moved (the guard answered 409): the follow-up build is not started. It must never take the process down.
              console.error("follow-up build not started", error instanceof Error ? error.message.slice(0, 120) : "error");
            }
          });
        }
      }
    }));
    return job;
  };

  /** The whole-meeting pass: at the end of a meeting and after an upload. Saves a version only when the tree changed. Best effort. */
  async function wholeMeeting(userId: string, dc: DealCaseRow, boardId: string) {
    try {
      return await rerunIngestion(listenDeps, userId, dc, { board_id: boardId, by: "meeting" });
    } catch (error) {
      if (!(error instanceof HttpError)) console.error("whole-meeting pass failed", error instanceof Error ? error.name : "error");
      return null;
    }
  }

  /** Re-run ingestion for a case: starts it as a job, or returns the one already running. The caller has checked permission. */
  async function startIngest(userId: string, dc: DealCaseRow, boardId?: string): Promise<Job> {
    const going = [...jobs.values()].find((j) => j.deal_case_id === dc.id && j.kind === "ingest" && j.status === "running");
    if (going) return going;
    if (runningFor(dc.id) || isBuilding(dc.id) || isIngesting(dc.id)) throw new HttpError(409, "This case is already being read or built. Wait for it to finish.");
    // The per-deal guard (src/spaces-store.ts): a re-run does not start while the deal is being moved, and a move waits for it.
    const release = store.spaces.beginJob(dc.workspace, dc.opportunity_id);
    return startJob(userId, "ingest", dc.id, () => withHeartbeat(() => store.spaces.beat(dc.workspace, dc.opportunity_id), async () => {
      try {
        return await rerunIngestion(listenDeps, userId, dc, { board_id: boardId, by: "user" });
      } finally {
        release();
      }
    }));
  }

  /** After an uploaded meeting is read: builds the business case in the background, the same way the Rebuild button does, when this user may rebuild it. */
  async function autoBuild(userId: string, boardId: string): Promise<"started" | "busy" | "not_allowed" | "no_deal"> {
    if (!deps.canRebuild?.(userId)) return "not_allowed";
    const board = store.boardFor(userId, boardId);
    const ws = board.crm_workspace;
    const client = isWorkspace(ws) && board.crm_opportunity_id && crm.enabled() ? crm.clientFor(userId, null, ws) : null;
    if (!client || !isWorkspace(ws) || !board.crm_opportunity_id) return "no_deal";
    const dc = await ensureCase(userId, client, ws, board.crm_opportunity_id);
    if (runningFor(dc.id) || isBuilding(dc.id) || isIngesting(dc.id)) {
      pending.set(dc.id, userId);
      return "busy";
    }
    startRebuild(userId, dc, "auto", boardId);
    return "started";
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    requireOwner: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, requireOwner, readJson, send } = h;
    const isOwnerUser = (u: User | null) => {
      try {
        requireOwner(u);
        return true;
      } catch {
        return false;
      }
    };
    on("GET", "/api/deal-cases", async (_req, res, url, _p, user) => {
      const me = requireUser(user);
      const ws = url.searchParams.get("ws") || undefined;
      send(res, 200, { cases: store.dealCases.list(me.id, ws).map(summary) });
    });
    on("GET", "/api/deal-cases/:ws/:id", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      const { client, ws } = need(me.id, p.ws);
      if (!isRecordId(p.id)) throw new HttpError(400, "Not a deal id.");
      send(res, 200, await view(me.id, ws, client, p.id, isOwnerUser(user)));
    });
    on("PUT", "/api/deal-cases/:ws/:id/offerings", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      const { client, ws } = need(me.id, p.ws);
      if (!isRecordId(p.id)) throw new HttpError(400, "Not a deal id.");
      const body = await readJson<Record<string, unknown>>(req);
      const ids = Array.isArray(body.offering_ids) ? body.offering_ids : null;
      if (!ids || ids.length > 20 || ids.some((x) => typeof x !== "string")) throw new HttpError(400, "offering_ids is a list of up to 20 offering ids.");
      const known = new Set((store.sell.latest(ws)?.profile.offerings ?? []).map((o) => o.id));
      const picked = [...new Set(ids as string[])];
      if (picked.some((x) => !known.has(x))) throw new HttpError(400, "One of those offerings is not in the profile for this workspace.");
      const dc = await ensureCase(me.id, client, ws, p.id);
      store.sell.setOfferingIds(dc.id, picked);
      send(res, 200, { offering_ids: picked });
    });
    on("POST", "/api/deal-cases/:ws/:id/rebuild", async (_req, res, _url, p, user) => {
      // The owner, or a person who works in the deal's space with a role that writes (the space gate has checked the deal; a viewer is refused there).
      const me = store.spaces.scoped(requireUser(user).id) ? requireUser(user) : requireOwner(user);
      store.spaces.assertDeal(me.id, p.ws, p.id, "write");
      const { client, ws } = need(me.id, p.ws);
      if (!isRecordId(p.id)) throw new HttpError(400, "Not a deal id.");
      const dc = await ensureCase(me.id, client, ws, p.id);
      if (runningFor(dc.id) || isBuilding(dc.id)) throw new HttpError(409, "This business case is already being built.");
      send(res, 202, { job: publicJob(startRebuild(me.id, dc, "user")) });
    });
    on("POST", "/api/deal-cases/:ws/:id/rerun-ingestion", async (req, res, _url, p, user) => {
      // Decided like Rebuild: the owner, or a person who works in the deal's space with a writing role (a viewer is refused by the gate).
      const me = store.spaces.scoped(requireUser(user).id) ? requireUser(user) : requireOwner(user);
      store.spaces.assertDeal(me.id, p.ws, p.id, "write");
      const { client, ws } = need(me.id, p.ws);
      if (!isRecordId(p.id)) throw new HttpError(400, "Not a deal id.");
      const body = await readJson<Record<string, unknown>>(req).catch(() => ({}) as Record<string, unknown>);
      if (body.board_id !== undefined && typeof body.board_id !== "string") throw new HttpError(400, "board_id is a meeting id.");
      const dc = await ensureCase(me.id, client, ws, p.id);
      if (runningFor(dc.id) || isBuilding(dc.id) || isIngesting(dc.id)) throw new HttpError(409, "This case is already being read or built. Wait for it to finish.");
      send(res, 202, { job: publicJob(await startIngest(me.id, dc, body.board_id as string | undefined)) });
    });
    /** Who may add to a case: decided like Rebuild and Re-run, the owner or a writer in the deal's space. A viewer is refused by the gate. */
    /** said_by is an attendee id (text) or nothing; anything else is a 400. */
    const saidBy = (v: unknown): string | null => {
      if (v === undefined || v === null || v === "") return null;
      if (typeof v !== "string") throw new HttpError(400, "said_by is an attendee id.");
      return v;
    };
    const writerFor = (user: User | null, p: Record<string, string>) => {
      const me = store.spaces.scoped(requireUser(user).id) ? requireUser(user) : requireOwner(user);
      store.spaces.assertDeal(me.id, p.ws, p.id, "write");
      if (!isWorkspace(p.ws)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
      if (!isRecordId(p.id)) throw new HttpError(400, "Not a deal id.");
      return me;
    };
    /**
     * Who was in a meeting, and on which side, is the owner's and a partner's feature (a "crediting" author), because a client attendee is what lets a note count as
     * the client's. Nobody else can create, change, move or delete a person by any path: these routes answer 403 to them. (Their notes and invites still add facts to
     * the case, as our side; the people part of such a note is ignored.)
     */
    const NEED_PARTNER = "Only the owner or a partner of the workspace can set who was in the meeting.";
    const crediting = (userId: string, ws: string) => mayCredit(userId, ws);
    const requireRight = (userId: string, ws: string) => {
      if (!crediting(userId, ws)) throw new HttpError(403, NEED_PARTNER);
    };
    const caseOf = (ws: string, id: string) => {
      const dc = store.dealCases.byDeal(ws, id);
      if (!dc) throw new HttpError(404, "There is no case on this deal yet.");
      return dc;
    };
    on("GET", "/api/deal-cases/:ws/:id/notes", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      need(me.id, p.ws);
      if (!isRecordId(p.id)) throw new HttpError(400, "Not a deal id.");
      const dc = store.dealCases.byDeal(p.ws, p.id);
      if (!dc || !store.dealCases.may(me.id, dc, "read")) throw new HttpError(404, "Case not found");
      send(res, 200, { notes: store.caseNotes.notes(dc.id).map((n) => noteView(n, me.id, isOwnerUser(user))), attendees: store.caseNotes.attendees(dc.id).map(attendeeView) });
    });
    on("POST", "/api/deal-cases/:ws/:id/notes", async (req, res, _url, p, user) => {
      const me = writerFor(user, p);
      need(me.id, p.ws);
      const body = await readJson<Record<string, unknown>>(req).catch(() => ({}) as Record<string, unknown>);
      if (body.board_id !== undefined && body.board_id !== null && typeof body.board_id !== "string") throw new HttpError(400, "board_id is a meeting id.");
      const found = store.dealCases.byDeal(p.ws, p.id);
      if (found && (runningFor(found.id) || isBuilding(found.id) || isIngesting(found.id))) throw new HttpError(409, "This case is already being read or built. Wait for it to finish.");
      send(res, 200, await noteTo(me.id, p.ws as Workspace, p.id, { text: body.text, filename: body.filename, board_id: (body.board_id as string | null | undefined) ?? null, said_by: saidBy(body.said_by) }));
    });
    on("DELETE", "/api/deal-cases/:ws/:id/notes/:nid", async (_req, res, _url, p, user) => {
      const me = writerFor(user, p);
      const dc = caseOf(p.ws, p.id);
      if (!store.dealCases.may(me.id, dc, "write")) throw new HttpError(404, "Case not found");
      const note = store.caseNotes.note(dc.id, p.nid);
      if (!note) throw new HttpError(404, "Note not found");
      if (note.author_user_id !== me.id && !isOwnerUser(user)) throw new HttpError(403, "Only the person who added a note, or the owner, can delete it.");
      if (runningFor(dc.id) || isBuilding(dc.id) || isIngesting(dc.id)) throw new HttpError(409, "This case is already being read or built. Wait for it to finish.");
      const gone = removeNote(noteDeps, dc, note);
      logCase(me.id, p.ws, dc.id, "case_note_delete", { note_id: note.id, author: note.by_bot ?? note.author_name, meeting: note.board_id }, null);
      send(res, 200, gone);
    });
    /** Who is on a meeting, by hand: add a person, change a role or a side, remove one, or move people to the meeting an invite belongs to. */
    const boardOf = (dcId: string, v: unknown): string | null => {
      if (v === undefined || v === null || v === "") return null;
      if (typeof v !== "string" || !store.dealCases.boardIds(dcId).includes(v)) throw new HttpError(404, "That meeting is not on this case.");
      return v;
    };
    on("POST", "/api/deal-cases/:ws/:id/attendees", async (req, res, _url, p, user) => {
      const me = writerFor(user, p);
      const dc = caseOf(p.ws, p.id);
      if (!store.dealCases.may(me.id, dc, "write")) throw new HttpError(404, "Case not found");
      const b = await readJson<Record<string, unknown>>(req);
      requireRight(me.id, p.ws);
      const board = boardOf(dc.id, b.board_id);
      const row = mutatePeople(noteDeps, dc, () => store.caseNotes.upsert(dc.id, board, b as { name: unknown }, "manual").row);
      logCase(me.id, p.ws, dc.id, "case_attendee_add", null, attendeeView(row));
      send(res, 200, { attendee: attendeeView(row) });
    });
    on("POST", "/api/deal-cases/:ws/:id/attendees/move", async (req, res, _url, p, user) => {
      const me = writerFor(user, p);
      const dc = caseOf(p.ws, p.id);
      if (!store.dealCases.may(me.id, dc, "write")) throw new HttpError(404, "Case not found");
      const b = await readJson<Record<string, unknown>>(req);
      const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === "string").slice(0, 60) : [];
      if (!ids.length || ids.some((i) => !store.caseNotes.attendee(dc.id, i))) throw new HttpError(404, "That person is not on this case.");
      requireRight(me.id, p.ws);
      const to = boardOf(dc.id, b.board_id);
      mutatePeople(noteDeps, dc, () => store.caseNotes.moveTo(dc.id, ids, to));
      logCase(me.id, p.ws, dc.id, "case_attendee_move", { ids }, { ids, meeting: to });
      send(res, 200, { attendees: store.caseNotes.attendees(dc.id).map(attendeeView) });
    });
    on("PATCH", "/api/deal-cases/:ws/:id/attendees/:aid", async (req, res, _url, p, user) => {
      const me = writerFor(user, p);
      const dc = caseOf(p.ws, p.id);
      if (!store.dealCases.may(me.id, dc, "write")) throw new HttpError(404, "Case not found");
      const was = store.caseNotes.attendee(dc.id, p.aid);
      if (!was) throw new HttpError(404, "That person is not on this case.");
      const b = await readJson<Record<string, unknown>>(req);
      requireRight(me.id, p.ws);
      const row = mutatePeople(noteDeps, dc, () => store.caseNotes.update(dc.id, p.aid, b));
      logCase(me.id, p.ws, dc.id, "case_attendee_edit", attendeeView(was), attendeeView(row));
      send(res, 200, { attendee: attendeeView(row) });
    });
    on("DELETE", "/api/deal-cases/:ws/:id/attendees/:aid", async (_req, res, _url, p, user) => {
      const me = writerFor(user, p);
      const dc = caseOf(p.ws, p.id);
      if (!store.dealCases.may(me.id, dc, "write")) throw new HttpError(404, "Case not found");
      const was = store.caseNotes.attendee(dc.id, p.aid);
      requireRight(me.id, p.ws);
      mutatePeople(noteDeps, dc, () => store.caseNotes.remove(dc.id, p.aid));
      if (was) logCase(me.id, p.ws, dc.id, "case_attendee_remove", attendeeView(was), null);
      send(res, 200, { ok: true });
    });
    /** The seller's own changes to the tree: move, place, link, unlink, edit, add. Their own case only. The result is a version the seller owns. */
    on("POST", "/api/deal-cases/:ws/:id/tree", async (req, res, _url, p, user) => {
      const me = requireUser(user);
      const { ws } = need(me.id, p.ws);
      if (!isRecordId(p.id)) throw new HttpError(400, "Not a deal id.");
      const dc = store.dealCases.byDeal(ws, p.id);
      if (!dc || !store.dealCases.may(me.id, dc, "write")) throw new HttpError(404, "Case not found");
      if (runningFor(dc.id) || isBuilding(dc.id) || isIngesting(dc.id)) throw new HttpError(409, "The case is being read or built. Try again when it is done.");
      const row = store.dealCases.latest(dc.id);
      if (!row) throw new HttpError(404, "There is no case to change yet.");
      const b = await readJson<Record<string, unknown>>(req);
      const doc = row.tree;
      switch (b.op) {
        case "move":
        case "place": {
          if (typeof b.id !== "string") throw new HttpError(400, "Say which item.");
          if (b.parent_id !== null && typeof b.parent_id !== "string") throw new HttpError(400, "Say where it goes.");
          moveNode(doc, b.id, b.parent_id as string | null, "seller");
          break;
        }
        case "link":
          addLink(doc, String(b.from ?? ""), String(b.to ?? ""), b.type, "seller");
          break;
        case "unlink":
          removeLink(doc, String(b.link_id ?? ""));
          break;
        case "edit":
          editNode(doc, String(b.id ?? ""), { text: b.text, owner: b.owner });
          break;
        case "add":
          addNode(doc, { kind: b.kind, parent_id: b.parent_id, text: b.text });
          break;
        default:
          throw new HttpError(400, "op is move, place, link, unlink, edit or add.");
      }
      repair(doc);
      const saved = store.dealCases.saveEdit(dc.id, doc);
      send(res, 200, { version: saved.version, tree: saved.tree });
    });
    on("GET", "/api/case-jobs/:id", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      const job = jobs.get(p.id);
      if (!job || job.user_id !== me.id) throw new HttpError(404, "Job not found");
      send(res, 200, { job: publicJob(job) });
    });
    on("POST", "/api/admin/cases/migrate", async (req, res, _url, _p, user) => {
      const me = requireOwner(user);
      const body = await readJson<Record<string, unknown>>(req);
      const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
      const build = body.build === true ? true : str(body.build);
      if (build && build !== "all" && build !== true && !isRecordId(build)) throw new HttpError(400, "build is true, all, or a deal id.");
      if (body.deal !== undefined && !isRecordId(body.deal)) throw new HttpError(400, "deal must be a deal id.");
      if (body.workspace !== undefined && !isWorkspace(body.workspace)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
      const opts = { workspace: str(body.workspace), deal: str(body.deal), apply: body.apply === true, build };
      // Reading and linking are quick. Building reads transcripts and can run for minutes, so it answers 202 with a job to poll.
      if (!build) return send(res, 200, await migrateCases(buildDeps, me.id, opts));
      if (!opts.apply) throw new HttpError(400, "Building needs apply: a business case hangs off a deal case.");
      send(res, 202, { job: publicJob(startJob(me.id, "migrate", null, () => migrateCases(buildDeps, me.id, opts))) });
    });
  }

  /** For the bot tool: the same start as the button, for a deal in a named workspace. The owner check is the caller's. Waits briefly for a quick result. */
  async function rerun(userId: string, ws: Workspace, dealId: string, waitMs = 20_000): Promise<{ status: "done" | "running" | "error"; job_id: string; result: unknown; error: string | null }> {
    const client = crm.enabled() ? crm.clientFor(userId, null, ws) : null;
    if (!client) throw new HttpError(404, "That CRM workspace is not switched on.");
    const dc = await ensureCase(userId, client, ws, dealId);
    const job = await startIngest(userId, dc);
    const end = Date.now() + waitMs;
    while (job.status === "running" && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    return { status: job.status, job_id: job.id, result: job.status === "done" ? job.result : null, error: job.error };
  }

  /** For the deal share routes: finds or creates the case of a deal in a named workspace (the first person to do so is recorded as the originator). */
  async function ensureFor(userId: string, ws: Workspace, dealId: string) {
    const client = crm.enabled() ? crm.clientFor(userId, null, ws) : null;
    if (!client) throw new HttpError(404, "That CRM workspace is not switched on.");
    return ensureCase(userId, client, ws, dealId);
  }

  /** Is a business-case build or a re-run of the ingestion running for this deal? */
  const busy = (ws: string, dealId: string) => {
    const dc = store.dealCases.byDeal(ws, dealId);
    return Boolean(dc && (runningFor(dc.id) || isBuilding(dc.id) || isIngesting(dc.id)));
  };
  return { mount, view, ensureCase, ensureFor, buildDeps, autoBuild, rerun, wholeMeeting, listenDeps, busy, noteTo };
}
