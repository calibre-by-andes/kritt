// The three MCP tools a bot uses to work inside its mandate: whoami, check_opportunity and report_activity.
// None of them has business logic of its own. The check is the one behind POST /api/mandate/check, the report is the one behind
// POST /api/activity, and the rota is the one behind GET /api/rota. What they add is the shape an assistant reads, and the wall:
// a bot is bound only to the workspaces its LOCKED lane names (none while the lane is unlocked), and nothing here reads or writes
// outside them. Every function takes the authenticated caller; a caller without a bot gets whoami and nothing else.
import type { Authed } from "./bot-store.ts";
import type { EventInput } from "./case-events-store.ts";
import type { Workspace } from "./crm-twenty.ts";
import type { createDeals } from "./deals-routes.ts";
import { createPages, type Pages } from "./page-builder.ts";
import { createPersonLookup, personRef, twentySources, type LookupResult, type PersonSources } from "./person-lookup.ts";
import { renderLookup, renderPersonPage, type CaseLine } from "./person-page.ts";
import type { CautionLine } from "./person-lookup.ts";
import { LANE_NOT_LOCKED } from "./proposal-model.ts";
import { boundWorkspaces, evaluate,mandateText, norm, osloDay, type Floor, type Lane } from "./mandate.ts";
import type { createMandateRoutes } from "./mandate-routes.ts";
import type { createRotaRoutes } from "./rota-routes.ts";
import type { Skill } from "./skill.ts";
import { HttpError, type Store } from "./store.ts";
import { enforceLane } from "./actor.ts";
import type { NoteResult } from "./case-notes.ts";
import { workspaceHas } from "./workspaces.ts";

type Deals = ReturnType<typeof createDeals>;
type ResearchRequest=(me:Authed,ws:string,deal:string,bot:string,awaiting:boolean)=>Promise<unknown>;
type Mandate = ReturnType<typeof createMandateRoutes>;
type Rota = ReturnType<typeof createRotaRoutes>;

/** What a bot may say it did, and the activity kind Kritt counts it as. Email and calls can be either a first touch or a follow-up: a routine id decides. */
export const ACTIVITY_TYPES = {
  email_sent: "first_touch",
  call: "follow_up",
  research: "research",
  tender_logged: "tender_scan",
  reply: "reply",
  meeting_booked: "meeting_booked",
  first_touch: "first_touch",
  follow_up: "follow_up",
  tender_scan: "tender_scan",
  other: "other",
} as const;
export type ActivityType = keyof typeof ACTIVITY_TYPES;
const EITHER_TOUCH: ActivityType[] = ["email_sent", "call"];

export type BotToolsDeps = { store: Store; deals: Deals; workspaces: () => string[]; skill: Skill; mandate: Mandate; rota: Rota; now?: () => number; /** Where lookup_person reads people from. Defaults to Twenty; tests pass a stand-in. */ personSources?: PersonSources; /** The stored pages service. Defaults to one built from the same sources; the server passes the one its nightly timer uses. */ pages?: Pages; /** Starts a re-run of the case tree's ingestion for a deal (src/case-routes.ts). Unset: the tool is refused. */ rerunIngestion?: (userId: string, ws: Workspace, dealId: string) => Promise<{ status: "done" | "running" | "error"; job_id: string; result: unknown; error: string | null }>; /** True when this user may rebuild a case: the same check as the Rebuild button. */ canRerun?: (userId: string) => boolean; /** Adds a note to a deal's case (src/case-notes.ts). Unset: the tool is refused. */ addCaseNote?: (userId: string, ws: Workspace, dealId: string, input: { text: string; board_id?: string | null }) => Promise<NoteResult>; /** True when this user may edit the case of this deal: the owner, or a writer in the deal's space. */ canWriteDeal?: (userId: string, ws: Workspace, dealId: string) => boolean };
/** A workstream a bot proposes (a new one, or with workstream_id a change to one). `note` is why: a line or two, never message text. */
export type ProposeWorkstreamInput = { deal_id: string; workspace?: string; workstream_id?: string; title?: string; kind?: string; status?: string; owner_us?: string; owner_them?: string; next_step?: string; due?: string; proof_ref?: string; note?: string };
export type AddCaseNoteInput = { deal_id: string; workspace?: string; text: string; meeting_id?: string };
export type CheckOpportunityInput = { description: string; workspace?: string; organisation?: string; value?: number; deadline?: string; is_tender?: boolean; country?: string; sector?: string; buyer_type?: string; offering?: string; size_band?: string; deal_id?: string };
/** The optional `event` of a report: the step of a case it records. Validated again by parseEvent, so a caller outside MCP cannot widen it. */
export type ReportEventInput = Partial<Omit<EventInput, "people">> & { people?: { twenty_id?: string | null; name_as_typed: string }[] };
export type LookupPersonInput = { query: string; workspace?: string; /** "page" adds the person page (or the list to choose from) as Markdown. Default "json". */ format?: "json" | "page" };
export type RerunIngestionInput = { deal_id: string; workspace?: string };
export type CasePageInput = { deal_id?: string; case_id?: string; workspace?: string };
export type CasePageOutput = { workspace: string; ref: string; events: CaseLine[]; open_cautions: CautionLine[]; retracted: number; page: string; page_source: "stored" | "built"; page_built_at: string };
export type ReportActivityInput = { type: ActivityType; count?: number; deal_id?: string; case_id?: string; workspace?: string; note?: string; occurred_at?: string; refs?: string[]; routine_id?: string; event?: ReportEventInput };

const TENDER_WORDS = /\b(tender|anbud|doffin|rfp|rfq|rfi|invitation to tender|konkurranse)\b/i;

export function createBotTools(deps: BotToolsDeps & {requestResearch?:ResearchRequest}) {
  const { store } = deps;
  const now = deps.now ?? Date.now;

  /** The workspaces a bot may touch: its locked lane's, switched on. An unlocked lane is bound to nothing. */
  function bound(me: Authed): string[] {
    const locked = store.mandate.lane(me.bot!.id);
    return locked.version === 0 ? [] : boundWorkspaces(locked.value, deps.workspaces());
  }
  /**
   * A bot whose lane is bound to a space works inside it only: a deal or case it names must sit in that space (a 404 otherwise, so ids cannot be
   * probed). A bot bound to a workspace only is unchanged. The request carries the bound space (src/actor.ts); the stores apply it to every list.
   */
  function inLaneSpace(me: Authed, ws: string | undefined, dealId?: string, caseId?: string) {
    if (!store.spaces.boundSpace()) return;
    if (dealId) {
      const w = ws ?? bound(me)[0];
      if (!w) throw new HttpError(400, "Name the workspace of that deal.");
      store.spaces.assertDeal(me.id, w, dealId, "write");
    }
    if (caseId) store.cases.forOwner(me.id, caseId);
  }
  const needBot = (me: Authed, tool: string): NonNullable<Authed["bot"]> => {
    if (!me.bot) throw new HttpError(400, `${tool} works for a Kritt bot: connect with a bot token. Your own account has no lane to apply.`);
    return me.bot;
  };

  function floorSummary(f: Floor, version: number) {
    return {
      version,
      intent: f.intent.map((i) => i.line),
      no: f.no.map((r) => `${r.kind} ${r.value}`),
      walk_away: f.walk_away.map((r) => r.text),
      needs_owner: f.needs_owner,
      do_not_contact: f.do_not_contact.map((s) => (s.until ? `${s.name} (until ${s.until})` : s.name)),
    };
  }

  /** Today's rota items for one bot: each routine with today's planned and done and the week's totals. Observed work and reported work stay apart. */
  function rotaItems(me: Authed, workspaces: string[]) {
    const r = deps.rota.rotaFor(me.id, null, null, { botIds: [me.bot!.id], workspaces });
    const mine = r.bots[0];
    if (!mine) return { today: r.today, routines: [], escalations: 0, overdue: 0 };
    return {
      today: r.today,
      routines: mine.routines.map((x) => {
        const cell = x.cells.find((c) => c && c.date === r.today) ?? null;
        return { id: x.id, kind: x.kind, label: x.label, source: x.source, period: x.period, target: x.target, cap: x.cap, today: cell ? { planned: cell.planned, done: cell.done, unverified: cell.completed.unverified, state: cell.state } : null, week: x.week };
      }),
      escalations: mine.escalations.length,
      overdue: mine.overdue.length,
    };
  }

  function whoami(me: Authed) {
    const enabled = deps.workspaces();
    const skill = { version: deps.skill.version, url: "/api/skill" };
    if (!me.bot) return { kind: "user", user: { id: me.id, name: me.name, email: me.email }, bot: null, owner: null, workspaces: enabled, lane: null, skill, note: "This is a person's account. Lanes, the check and activity reports belong to a Kritt bot token." };
    const bot = me.bot;
    const locked = store.mandate.lane(bot.id);
    const base = { kind: "bot", user: null, bot: { id: bot.id, name: bot.name }, owner: { name: me.name }, skill };
    if (locked.version === 0) {
      const pending = store.laneProposals.listForBot(bot.id).find((p) => p.kind === "lane" && p.status === "pending");
      return { ...base, workspaces: [], lane: "unlocked", lane_note: `Your lane is not locked yet. You are bound to no workspace, and check_opportunity and report_activity are refused until the owner locks it. Propose it with POST /api/lane/proposals${pending ? " (a proposal is waiting for the owner)" : ""}.`, mandate: null, rota: null };
    }
    const ws = boundWorkspaces(locked.value, enabled);
    const fs = ws.map((w) => ({ workspace: w, ...store.mandate.floor(w) }));
    const lane = locked.value;
    return {
      ...base,
      workspaces: ws,
      lane: { status: "locked", version: locked.version, purpose: lane.purpose, why: lane.why, allowed_actions: lane.allowed_actions, max_stage: lane.max_stage, needs_owner: lane.needs_owner, caps: lane.caps, tender: lane.tender },
      mandate: {
        floors: Object.fromEntries(fs.map((f) => [f.workspace, floorSummary(f.value, f.version)])),
        lane_no: lane.no.map((r) => `${r.kind} ${r.value}`),
        lane_yes: lane.yes.map((y) => `${y.kind}: ${y.values.join(", ")}`),
        lane_walk_away: lane.walk_away.map((r) => r.text),
        prompt: mandateText({ bot: bot.name, lane, laneVersion: locked.version, floors: fs.map((f) => ({ workspace: f.workspace, version: f.version, floor: f.value as Floor })) }),
      },
      rota: rotaItems(me, ws),
    };
  }

  /** The named stops and ruled-out organisations of the workspaces in play, so an organisation named only in the description is still caught. */
  function organisationInText(me: Authed, workspaces: string[], text: string): string | null {
    const lane = store.mandate.lane(me.bot!.id).value;
    const hay = norm(text);
    const names = [
      ...lane.no.filter((r) => r.kind === "organisation").map((r) => r.value),
      ...workspaces.flatMap((w) => {
        const f = store.mandate.floor(w).value;
        return [...f.do_not_contact.map((s) => s.name), ...f.no.filter((r) => r.kind === "organisation").map((r) => r.value)];
      }),
    ];
    return names.find((n) => norm(n).length >= 4 && hay.includes(norm(n))) ?? null;
  }

  /** An org or deal already in the workspace: advisory, read from the same cached directory the Boards page uses. A failed lookup says so and never changes the verdict. */
  async function existing(me: Authed, ws: string, organisation: string | undefined) {
    const dir = await deps.deals.directory(me.id, ws as Workspace, []);
    if (!dir) return { workspace: ws, lookup: "unavailable" as const, organisations: [], deals: [] };
    const want = norm(organisation);
    const orgIds = want ? [...dir.companies].filter(([, name]) => norm(name) && (norm(name) === want || (want.length >= 4 && norm(name).includes(want)) || (norm(name).length >= 4 && want.includes(norm(name))))).map(([id]) => id) : [];
    const hits = want ? [...dir.deals.values()].filter((d) => (d.companyId && orgIds.includes(d.companyId)) || (want.length >= 4 && norm(d.name).includes(want))) : [];
    return {
      workspace: ws,
      lookup: "ok" as const,
      organisations: orgIds.slice(0, 5).map((id) => ({ id, name: dir.companies.get(id) ?? "" })),
      deals: hits.slice(0, 5).map((d) => ({ id: d.id, name: d.name, stage: d.stage, close_date: d.closeDate, href: `/case/${ws}/${d.id}` })),
    };
  }

  async function checkOpportunity(me: Authed, input: CheckOpportunityInput) {
    const bot = needBot(me, "check_opportunity");
    inLaneSpace(me, input.workspace, input.deal_id);
    const locked = store.mandate.lane(bot.id);
    const inLane = locked.version === 0 ? [] : bound(me);
    const named = input.workspace ?? null;
    // The text is read, never stored: only the cleaned facts are logged by the check.
    const play = named ? [named] : inLane;
    const org = input.organisation?.trim() || organisationInText(me, play.filter((w) => inLane.includes(w)), input.description) || undefined;
    const isTender = input.is_tender ?? TENDER_WORDS.test(input.description);
    const facts: Record<string, unknown> = { ...(org ? { organisation: org } : {}), ...(input.value !== undefined ? { value: input.value } : {}), ...(isTender ? { is_tender: true } : {}) };
    for (const k of ["country", "sector", "buyer_type", "offering", "size_band"] as const) if (input[k]) facts[k] = input[k];
    const { body, workspaces } = await deps.mandate.check(me, { action: "create_deal", workspace: named, deal_id: input.deal_id, facts });
    const today = osloDay(now());
    const warnings: string[] = [];
    if (input.deadline) warnings.push(input.deadline < today ? `The deadline ${input.deadline} has passed.` : input.deadline === today ? "The deadline is today." : `Deadline ${input.deadline}.`);
    if (isTender && !input.is_tender) warnings.push("The description reads as a tender, so tender rules were applied. Send is_tender false if it is not one.");
    // Duplicates are looked up only in the workspaces the check ran against, and kept apart per workspace.
    const found = await Promise.all(workspaces.filter((w) => inLane.includes(w)).map((w) => existing(me, w, org)));
    const verdict = body.decision === "go" ? "go" : body.decision === "no_go" || body.decision === "refused" ? "no-go" : "needs-owner";
    return {
      verdict,
      decision: body.decision,
      reasons: body.reasons,
      questions: body.questions,
      needs_owner: body.needs_owner,
      may_prepare: body.may_prepare,
      warnings,
      workspaces,
      existing: found,
      check_id: body.check_id,
      floor_version: body.floor_version,
      lane_version: body.lane_version,
    };
  }

  async function reportActivity(me: Authed, input: ReportActivityInput) {
    const bot = needBot(me, "report_activity");
    const inLane = bound(me);
    inLaneSpace(me, input.workspace, input.deal_id, input.case_id);
    let kind: string = ACTIVITY_TYPES[input.type];
    if (input.routine_id && EITHER_TOUCH.includes(input.type)) {
      const r = store.mandate.lane(bot.id).value.routines.find((x: Lane["routines"][number]) => x.id === input.routine_id);
      if (r && (r.kind === "first_touch" || r.kind === "follow_up")) kind = r.kind;
    }
    // A deal needs its workspace: with one bound workspace that is the one.
    const workspace = input.workspace ?? (input.deal_id && inLane.length === 1 ? inLane[0] : undefined);
    const out = await deps.rota.report(me, { kind, count: input.count, refs: input.refs, routine_id: input.routine_id, workspace, deal_id: input.deal_id, occurred_at: input.occurred_at }, { case_id: input.case_id, note: input.note, event: input.event });
    const rota = rotaItems(me, bound(me)).routines.filter((r) => r.kind === kind).map((r) => ({ id: r.id, label: r.label, today: r.today, week: r.week }));
    return { ...out, kind, on: { deal_id: input.deal_id ?? null, case_id: input.case_id ?? null }, rota };
  }

  const sources = deps.personSources ?? twentySources(deps.deals, now);
  const personLookup = createPersonLookup({ store, sources, now });
  const pages = deps.pages ?? createPages({ store, sources, workspaces: deps.workspaces, now });

  /** The workspace of a read tool, from the lane only: a locked lane is required, a named workspace must be bound, one bound workspace resolves itself. */
  function laneWorkspace(me: Authed, tool: string, named: string | undefined): { ws: string | undefined; inLane: string[] } {
    const bot = needBot(me, tool);
    if (store.mandate.lane(bot.id).version === 0) throw new HttpError(403, LANE_NOT_LOCKED);
    const inLane = bound(me);
    if (!inLane.length) throw new HttpError(403, "This bot's lane binds no workspace that is switched on.");
    if (named !== undefined && !inLane.includes(named)) throw new HttpError(403, `This bot is not bound to the ${named} workspace.`);
    return { ws: named ?? (inLane.length === 1 ? inLane[0] : undefined), inLane };
  }

  /**
   * Who is this person, and where do we stand with them. Read-only. The workspace comes only from the lane: a locked lane is required, a named
   * workspace must be one it binds, and with one bound workspace it resolves by itself (with two the bot must say which).
   * With format "page" and one clear match, the stored page is served while it is current (page_source "stored"); otherwise the page is built
   * now and stored (page_source "built"). The stored copy is the match at full confidence, so a looser match is built and not served from it.
   */
  async function lookupPerson(me: Authed, input: LookupPersonInput): Promise<LookupResult & { page?: string; page_source?: "stored" | "built"; page_built_at?: string }> {
    const { ws } = laneWorkspace(me, "lookup_person", input.workspace);
    // People and their events are read across the whole workspace, which a bot bound to one space may not see.
    if (store.spaces.boundSpace()) throw new HttpError(403, "lookup_person reads people across the whole workspace. A bot bound to a space does not have it.");
    if (!ws) throw new HttpError(400, "Your lane names more than one workspace: say which one to look in.");
    const query = input.query.replace(/\s+/g, " ").trim();
    if (!query || query.length > 80) throw new HttpError(400, "query is a name, 1 to 80 characters.");
    const mark = store.caseEvents.mark(me.id, ws);
    const erasures = store.caseEvents.erasures(me.id, ws);
    const result = await personLookup.lookup(me.id, ws as Workspace, query);
    if (input.format !== "page") return result;
    if (result.status !== "match") return { ...result, page: renderLookup(result) };
    const hit = result.candidates[0];
    const ref = personRef(hit);
    const stored = pages.fresh(me.id, ws, "person", ref, mark);
    if (stored && hit.confidence === 1) return { ...result, page: stored.markdown, page_source: "stored", page_built_at: stored.built_at };
    if (stored) return { ...result, page: renderLookup(result), page_source: "built", page_built_at: new Date(now()).toISOString() };
    // The events in `result` were read before the Twenty await: if an erasure committed since, the page is returned but never stored.
    if (store.caseEvents.erasures(me.id, ws) !== erasures) {
      const built = new Date(now()).toISOString();
      return { ...result, page: hit.confidence === 1 ? renderPersonPage({ ...hit, confidence: 1 }, ws) : renderLookup(result), page_source: "built", page_built_at: built };
    }
    const saved = pages.save(me.id, ws, "person", ref, renderPersonPage({ ...hit, confidence: 1 }, ws), { twenty: result.sources.twenty, hit: { ...hit, confidence: 1 } }, mark);
    return { ...result, page: hit.confidence === 1 ? saved.markdown : renderLookup(result), page_source: "built", page_built_at: saved.built_at };
  }

  /**
   * The page of one deal or prep case: timeline of visible steps, open cautions, people involved. Read-only, same lane rules as lookup_person.
   * A prep case must be the owner's and sit in a bound workspace, as report_activity checks. A deal or case with no events returns a page saying so.
   */
  async function casePage(me: Authed, input: CasePageInput): Promise<CasePageOutput> {
    if (Boolean(input.deal_id) === Boolean(input.case_id)) throw new HttpError(400, "Send exactly one of deal_id or case_id.");
    const { ws: lane, inLane } = laneWorkspace(me, "case_page", input.workspace);
    inLaneSpace(me, input.workspace, input.deal_id, input.case_id);
    let ws = lane;
    if (input.case_id) {
      const c = store.cases.forOwner(me.id, input.case_id);
      if (!c.workspace || !inLane.includes(c.workspace)) throw new HttpError(403, "That prep case is outside the workspaces this bot is bound to.");
      if (input.workspace && input.workspace !== c.workspace) throw new HttpError(400, "The case and the workspace named do not match.");
      ws = c.workspace;
    }
    if (!ws) throw new HttpError(400, "Your lane names more than one workspace: say which one the deal is in.");
    const out = await pages.casePage(me.id, ws, input.deal_id ? { deal_id: input.deal_id } : { case_id: input.case_id });
    return { workspace: ws, ref: out.ref, events: out.view.events, open_cautions: out.view.open_cautions, retracted: out.view.retracted, page: out.page, page_source: out.page_source, page_built_at: out.page_built_at };
  }

  function customerSignals(me:Authed,input:{deal_id:string;workspace?:string;feed?:"news"|"hires"|"jobs"|"data";limit?:number}) {
    const {ws}=laneWorkspace(me,"customer_signals",input.workspace);
    if(!ws) throw new HttpError(400,"Name the workspace of that deal.");
    inLaneSpace(me,ws,input.deal_id);
    const signals=store.signals.list(me.id,ws,input.deal_id,{feed:input.feed,limit:Math.max(1,Math.min(input.limit??20,20))});
    return {signals:signals.map(({published_at,fetched_at,feed,kind,title,source_host,url,state,synthetic})=>
      ({at:published_at??fetched_at,feed,kind,title,source_host,url,state,synthetic:Boolean(synthetic)}))};
  }
  async function requestDealResearch(me:Authed,input:{deal_id:string;workspace?:string;reason:string}) {
    const bot=needBot(me,"request_deal_research"),{ws}=laneWorkspace(me,"request_deal_research",input.workspace);
    if(!ws||!workspaceHas(ws,"research"))throw new HttpError(404,"Research not available.");
    inLaneSpace(me,ws,input.deal_id);
    const lane=store.mandate.lane(bot.id).value;
    if(!lane.allowed_actions.includes("request_research"))throw new HttpError(403,"Research is not allowed in this lane.");
    enforceLane(ws,"request_research");
    if(!deps.requestResearch)throw new HttpError(503,"Research unavailable.");
    const {client}=deps.deals.need(me.id,ws);
    const record=await deps.deals.twenty(()=>client.getDeal(input.deal_id));
    const companyId=record.companyId;
    const organisation=companyId?(await deps.deals.twenty(()=>client.companyNames([companyId]))).get(companyId)?.name:undefined;
    const floor=store.mandate.floor(ws).value;
    // Twenty supplies an organisation but no sector here. Do not auto-approve around an unknown sector.
    const result=evaluate(floor,lane,{action:"request_research",facts:{organisation}},{today:osloDay(now())});
    if(result.decision==="no_go")throw new HttpError(403,"This research is refused by the mandate.");
    return deps.requestResearch(me,ws,input.deal_id,bot.id,result.decision!=="go"||!organisation||[...floor.no,...lane.no].some(rule=>rule.kind==="sector"));
  }

  /**
   * Re-reads a deal's stored meetings with the two-step listener and saves a NEW version of the case tree (the old one stays). Same permission
   * as the Rebuild button (the owner's), and the same wall as the other tools: a locked lane, and a workspace that lane binds. The deal is looked up
   * only through that workspace's own CRM client, so a deal of another workspace is not found. Starts the run and waits a few seconds: a long run
   * answers status running with the job id, and calling again returns the same run.
   */
  async function rerunIngestionTool(me: Authed, input: RerunIngestionInput) {
    const { ws } = laneWorkspace(me, "rerun_ingestion", input.workspace);
    if (!ws) throw new HttpError(400, "Your lane names more than one workspace: say which one the deal is in.");
    // A bot bound to a space re-runs only a deal of that space (404 otherwise).
    inLaneSpace(me, input.workspace, input.deal_id);
    if (!deps.rerunIngestion || !deps.canRerun?.(me.id)) throw new HttpError(403, "Only the owner can re-run ingestion, the same as the Rebuild button.");
    const out = await deps.rerunIngestion(me.id, ws as Workspace, input.deal_id);
    return { workspace: ws, deal_id: input.deal_id, ...out };
  }

  /**
   * Adds a note to a deal's case: the model reads it and places the facts on the case tree (or says nothing new). The same wall as re_run: a locked
   * lane that binds the workspace, a space-bound bot stays in its space, the lane must allow add_case_note (its own action, off in every lane until the owner switches it on), and the bot's owner must be
   * able to edit that case. The note carries the bot's name as its author.
   */
  async function addCaseNoteTool(me: Authed, input: AddCaseNoteInput) {
    const { ws } = laneWorkspace(me, "add_case_note", input.workspace);
    if (!ws) throw new HttpError(400, "Your lane names more than one workspace: say which one the deal is in.");
    inLaneSpace(me, input.workspace, input.deal_id);
    enforceLane(ws, "add_case_note");
    if (!deps.addCaseNote || !deps.canWriteDeal?.(me.id, ws as Workspace, input.deal_id)) throw new HttpError(403, "Only a person who may edit this case can have a note added to it.");
    const out = await deps.addCaseNote(me.id, ws as Workspace, input.deal_id, { text: input.text, board_id: input.meeting_id ?? null });
    return { workspace: ws, deal_id: input.deal_id, note_id: out.note.id, classification: out.classification, added: out.added, people_added: out.attendees.length, unchanged: out.unchanged, summary: out.summary };
  }

  /**
   * Proposes a workstream on a deal (or a change to one): the work done for the account between meetings. It only PROPOSES: nothing is written to the
   * account's workstreams until a person who may edit the deal confirms it with one click. Same wall as add_case_note: a locked lane that binds the
   * workspace and lists propose_workstream (off by default), a space-bound bot stays in its space, the deal must exist in that workspace's CRM, and the
   * bot's owner must be able to edit the deal.
   */
  async function proposeWorkstreamTool(me: Authed, input: ProposeWorkstreamInput) {
    const { ws } = laneWorkspace(me, "propose_workstream", input.workspace);
    if (!ws) throw new HttpError(400, "Your lane names more than one workspace: say which one the deal is in.");
    inLaneSpace(me, input.workspace, input.deal_id);
    enforceLane(ws, "propose_workstream");
    if (!deps.canWriteDeal?.(me.id, ws as Workspace, input.deal_id)) throw new HttpError(403, "Only a person who may edit this deal can have a workstream proposed on it.");
    const { client } = deps.deals.need(me.id, ws);
    await deps.deals.twenty(() => client.getDeal(input.deal_id));
    const { deal_id, workspace: _workspace, workstream_id, note, ...fields } = input;
    const out = store.workstreams.propose(me.id, ws, deal_id, { workstream_id: workstream_id ?? null, raw: fields }, { by: "bot", quote: note });
    return { workspace: ws, deal_id, proposal_id: out.proposal.id, kind: out.proposal.kind, status: out.proposal.status, created: out.created, summary: out.created ? "Proposed. A person confirms it on the case page." : "That proposal was already made and still waits for a person." };
  }

  return { whoami, checkOpportunity, reportActivity, lookupPerson, casePage, customerSignals,requestDealResearch, rerunIngestion: rerunIngestionTool, addCaseNote: addCaseNoteTool, proposeWorkstream: proposeWorkstreamTool };
}

export type BotTools = ReturnType<typeof createBotTools>;
