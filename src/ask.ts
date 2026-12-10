// Ask Kritt: a chat agent that answers about the records on the page you are on and proposes changes as cards.
// The model never writes. propose_change only builds cards (record, field, before, after). Only POST /api/ask/apply writes, through
// the change log. One workspace per request and that workspace's client only. Spend is recorded per call and capped (see capState).
import { randomUUID } from "node:crypto";
import type http from "node:http";
import { HttpError, type Store, type User } from "./store.ts";
import { isRecordId, isWorkspace, normName, type TwentyClient, type Workspace } from "./crm-twenty.ts";
import type { AppConfig } from "./config.ts";
import type { Authed } from "./bot-store.ts";
import type { Changes } from "./changes.ts";
import { resolveOp, withEdit, OP_NAMES, type AskOp, type Card, type Resolved } from "./ask-ops.ts";
import type { stationView } from "./station.ts";
import type { createDeals } from "./deals-routes.ts";

type View = ReturnType<typeof stationView>;
type Deals = ReturnType<typeof createDeals>;
type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

// ---- the model client (injected in tests) ----
type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> } | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
export type AskUsage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
export type AskResponse = { content: Block[]; stop_reason?: string; usage?: AskUsage };
export interface AskClient {
  create(body: Record<string, unknown>): Promise<AskResponse>;
}
export function createAnthropicClient(config: AppConfig): AskClient {
  return {
    async create(body) {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal: AbortSignal.timeout(60_000),
        headers: { "content-type": "application/json", "x-api-key": config.anthropicKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`Claude ${r.status}: ${(await r.text()).slice(0, 300)}`);
      return (await r.json()) as AskResponse;
    },
  };
}

// ---- prices and caps ----
/** USD per million tokens. Cache reads cost 0.10 for every model; a cache write is billed at 1.25 times the input price. */
export const PRICES = { haiku: { in: 0.1, out: 0.5 }, sonnet: { in: 2, out: 10 }, cacheRead: 0.1 } as const;
export const DEFAULT_MONTHLY_CAP = 20;
export const DEFAULT_DAILY_CAP = 2;
/** At 80% the panel warns; at 100% Haiku only; at 110% the model is not called any more (answers are refused, apply and undo still work). */
export const WARN_AT = 0.8;
export const HAIKU_ONLY_AT = 1;
export const REFUSE_AT = 1.1;
export type SpendMode = "ok" | "warn" | "haiku_only" | "refused";
/** What a spend row paid for. Ask Kritt answers, Prep Studio rehearsal turns and scorecards, karaoke script generation, the coach and business case builds share one log and one cap. */
export type SpendKind = "ask" | "rehearsal" | "script" | "coach" | "case";

export function callCost(tier: "haiku" | "sonnet", u: AskUsage): number {
  const p = PRICES[tier];
  const usd = ((u.input_tokens ?? 0) * p.in + (u.cache_creation_input_tokens ?? 0) * p.in * 1.25 + (u.cache_read_input_tokens ?? 0) * PRICES.cacheRead + (u.output_tokens ?? 0) * p.out) / 1e6;
  return Math.round(usd * 1e8) / 1e8;
}

const SYSTEM = `You are Ask Kritt, the assistant inside Kritt, a sales-meeting tool whose CRM records live in Twenty. You work for one seller in one CRM workspace.
Rules:
- The user message starts with the page context: what the seller is looking at. "this deal", "it" and "here" mean the records in that context. Use ids from the context or from tools; never invent an id.
- Answer questions directly and briefly, in plain words, from the context and the read tools. Say what is missing when something is missing.
- To change anything, call propose_change. You cannot write. The seller sees a card for each change and presses Apply. Never say a change is done; say it is proposed.
- Allowed changes: stage (including WON and LOST), amount, close date, next step (with an optional date), link or unlink a contact on a deal, link a board to a deal, add a note, create a company, create a deal (with a company id, or a company name that is created when it does not exist), link a prep case to a deal (case_id from the page context). There is no delete.
- If the request is ambiguous (two deals fit), ask one short question instead of guessing.
- Call escalate only for requests that need several records, real ambiguity, or strategy advice. Simple lookups and single changes do not need it.
- Keep every answer under 120 words. No headings.`;

const STRING = { type: "string" } as const;
const TOOLS = [
  { name: "list_deals", description: "List deals in this workspace (compact). Filter by stage or by a name or company text. At most 40 rows.", input_schema: { type: "object", properties: { stage: STRING, query: STRING, limit: { type: "integer" } } } },
  { name: "get_deal", description: "One deal in detail: people, coverage gaps, next steps, meetings, boards.", input_schema: { type: "object", properties: { deal_id: STRING }, required: ["deal_id"] } },
  { name: "get_board", description: "One Kritt board: name, linked deal, state.", input_schema: { type: "object", properties: { board_id: STRING }, required: ["board_id"] } },
  { name: "get_meeting_summary", description: "What a board has covered: topics, checks with status, open questions, next step.", input_schema: { type: "object", properties: { board_id: STRING }, required: ["board_id"] } },
  { name: "search_people", description: "People in this workspace whose first or last name contains the text.", input_schema: { type: "object", properties: { query: STRING }, required: ["query"] } },
  { name: "search_companies", description: "Companies in this workspace whose name contains the text.", input_schema: { type: "object", properties: { query: STRING }, required: ["query"] } },
  { name: "escalate", description: "Hand this request to the stronger model. Use only for complex or ambiguous requests.", input_schema: { type: "object", properties: { reason: STRING }, required: ["reason"] } },
  {
    name: "propose_change",
    description: "Propose changes for the seller to review. Nothing is written until they press Apply.",
    input_schema: {
      type: "object",
      properties: {
        summary: STRING,
        changes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: [...OP_NAMES] },
              deal_id: STRING,
              stage: { ...STRING, description: "Upper case: NEW, SCREENING, MEETING, PROPOSAL, CUSTOMER, WON or LOST" },
              amount: { type: "number" },
              currency: STRING,
              date: { ...STRING, description: "YYYY-MM-DD" },
              text: STRING,
              person_id: STRING,
              board_id: STRING,
              title: STRING,
              name: { ...STRING, description: "create_deal: the deal name. create_company: the company name." },
              company_id: STRING,
              company_name: STRING,
              domain: STRING,
              case_id: STRING,
              workspace: STRING,
            },
            required: ["op"],
          },
        },
      },
      required: ["changes"],
    },
  },
].map((t, i, all) => (i === all.length - 1 ? { ...t, cache_control: { type: "ephemeral" } } : t));
// cache_control sits on the last tool, so every tool definition is cached together with the system prompt before it.

export const MAX_ROUNDS = 4;
export const BULK_LIMIT = 10;
const MAX_PROPOSED = 25;
const PROPOSAL_TTL_MS = 3_600_000;
const clip = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");
const json = (v: unknown, max = 6000) => {
  const s = JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max)} …(cut)` : s;
};

export type AskDeps = {
  store: Store;
  config: AppConfig;
  deals: Deals;
  changes: Changes;
  view: (boardId: string) => View;
  workspaces: () => Workspace[];
  isOwner: (user: { email: string }) => boolean;
  client?: AskClient;
  now?: () => number;
};

type Proposal = { id: string; userId: string; ws: Workspace; ops: AskOp[]; requestId: string; at: number; applied: Map<number, string>; records: number };

export function createAsk(deps: AskDeps) {
  const { store, deals, changes } = deps;
  const now = deps.now ?? Date.now;
  const client = deps.client ?? (deps.config.anthropicKey ? createAnthropicClient(deps.config) : null);
  const proposals = new Map<string, Proposal>();

  // ---- spend ----
  const setting = (key: string, fallback: number) => {
    const row = store.prepare("SELECT value FROM ask_settings WHERE key = ?").get(key) as { value: string } | undefined;
    const n = Number(row?.value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const sumSince = (prefix: string) => (store.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS v FROM ask_usage WHERE created_at LIKE ?").get(`${prefix}%`) as { v: number }).v;

  function spend() {
    const iso = new Date(now()).toISOString();
    const month = sumSince(iso.slice(0, 7));
    const day = sumSince(iso.slice(0, 10));
    const monthlyCap = setting("monthly_cap_usd", DEFAULT_MONTHLY_CAP);
    const dailyCap = setting("daily_cap_usd", DEFAULT_DAILY_CAP);
    const ratio = Math.max(month / monthlyCap, day / dailyCap);
    const mode: SpendMode = ratio >= REFUSE_AT ? "refused" : ratio >= HAIKU_ONLY_AT ? "haiku_only" : ratio >= WARN_AT ? "warn" : "ok";
    const which = month / monthlyCap >= day / dailyCap ? "monthly" : "daily";
    const message =
      mode === "refused" ? `Ask Kritt has reached its ${which} budget. Answers resume ${which === "daily" ? "tomorrow" : "next month"}, or the owner can raise the cap on the Account page. Apply and Undo still work.`
      : mode === "haiku_only" ? `The ${which} budget is used up. Ask Kritt now uses the small model only.`
      : mode === "warn" ? `${Math.round(ratio * 100)}% of the ${which} budget is used.`
      : "";
    return { month_usd: round(month), day_usd: round(day), monthly_cap_usd: monthlyCap, daily_cap_usd: dailyCap, percent: Math.round(ratio * 100), mode, message, by_kind: byKind(iso) };
  }
  /** This month and today per kind, so the Account page can show rehearsal separately from Ask Kritt. */
  function byKind(iso: string) {
    const out: Record<SpendKind, { month_usd: number; day_usd: number; calls: number }> = { ask: { month_usd: 0, day_usd: 0, calls: 0 }, rehearsal: { month_usd: 0, day_usd: 0, calls: 0 }, script: { month_usd: 0, day_usd: 0, calls: 0 }, coach: { month_usd: 0, day_usd: 0, calls: 0 }, case: { month_usd: 0, day_usd: 0, calls: 0 } };
    const rows = store.prepare("SELECT kind, COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) AS n FROM ask_usage WHERE created_at LIKE ? GROUP BY kind").all(`${iso.slice(0, 7)}%`) as { kind: SpendKind; usd: number; n: number }[];
    for (const r of rows) if (out[r.kind]) Object.assign(out[r.kind], { month_usd: round(r.usd), calls: Number(r.n) });
    const days = store.prepare("SELECT kind, COALESCE(SUM(cost_usd), 0) AS usd FROM ask_usage WHERE created_at LIKE ? GROUP BY kind").all(`${iso.slice(0, 10)}%`) as { kind: SpendKind; usd: number }[];
    for (const r of days) if (out[r.kind]) out[r.kind].day_usd = round(r.usd);
    return out;
  }
  const round = (n: number) => Math.round(n * 10000) / 10000;

  function record(userId: string, ws: string, requestId: string, model: string, tier: "haiku" | "sonnet", u: AskUsage, kind: SpendKind = "ask") {
    const cost = callCost(tier, u);
    store
      .prepare("INSERT INTO ask_usage (id, user_id, workspace, request_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, created_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), userId, ws, requestId, model, u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0, cost, new Date(now()).toISOString(), kind);
    return cost;
  }

  function setCaps(body: Record<string, unknown>) {
    for (const [field, key] of [["monthly_cap_usd", "monthly_cap_usd"], ["daily_cap_usd", "daily_cap_usd"]] as const) {
      if (body[field] === undefined) continue;
      const n = Number(body[field]);
      if (!Number.isFinite(n) || n < 0.01 || n > 1000) throw new HttpError(400, "A cap is an amount in USD between 0.01 and 1000.");
      store.prepare("INSERT INTO ask_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(n));
    }
    return spend();
  }

  // ---- context and read tools ----
  const compactDeal = (d: Awaited<ReturnType<Deals["board"]>>["deals"][number]) => ({
    id: d.id, name: d.name, company: d.company?.name ?? null, stage: d.stage, amount: d.amount ? `${d.amount.amount} ${d.amount.currency}` : null, close_date: d.close_date,
    next_step: d.next_step?.text ?? null, last_meeting: d.last_meeting, stale: d.stale, covered: `${d.coverage.covered}/${d.coverage.total}`,
  });
  const dealRows = async (userId: string, ws: Workspace) => (await deals.board(userId, ws, false)).deals;

  function boardInfo(userId: string, ws: Workspace, boardId: string) {
    const b = store.boardFor(userId, clip(boardId, 64));
    if (b.crm_workspace && b.crm_workspace !== ws) throw new HttpError(409, "That board belongs to the other workspace.");
    return b;
  }

  function meetingSummary(userId: string, ws: Workspace, boardId: string) {
    const b = boardInfo(userId, ws, boardId);
    const v = deps.view(b.id);
    const facts = store.meetingFacts(b.id);
    return {
      board_id: b.id,
      name: b.opportunity_name,
      deal_id: b.crm_opportunity_id,
      topics: v.topics.map((t) => ({ id: t.id, title: t.title, covered: t.covered, checks: t.checks.map((c) => ({ check: c.label, status: c.status, note: c.raw ? "" : String(c.note).slice(0, 160) })) })),
      open_questions: v.topics.filter((t) => !t.covered).flatMap((t) => t.questions).slice(0, 6),
      next_step: facts.next_step ? facts.next_step.slice(0, 200) : null,
    };
  }

  async function dealDetail(userId: string, ws: Workspace, id: string) {
    if (!isRecordId(id)) throw new HttpError(400, "deal_id must be a deal id.");
    const d = await deals.detail(userId, ws, id, false);
    return {
      id: d.deal.id, name: d.deal.name, stage: d.deal.stage, amount: d.deal.amount ? `${d.deal.amount.amount} ${d.deal.amount.currency}` : null, close_date: d.deal.close_date,
      company: d.company?.name ?? null, contact_id: d.point_of_contact?.id ?? null,
      people: d.people.map((p) => ({ id: p.id, name: p.name, job_title: p.job_title, contact: p.point_of_contact, meetings: p.meetings })),
      last_meeting: d.last_meeting, stale: d.stale, meetings: d.meetings,
      covered: `${d.coverage.covered}/${d.coverage.total}`,
      gaps: d.coverage.gaps.slice(0, 14).map((g) => ({ topic: g.topic_title, check: g.label, status: g.status })),
      next_step: { crm: d.next_steps.crm, latest: d.next_steps.latest ? { text: d.next_steps.latest.text, date: d.next_steps.latest.date } : null },
      open_questions: d.next_steps.open_questions.slice(0, 5),
      boards: store.dealBoards(userId, ws, id).map((b) => ({ id: b.id, name: b.opportunity_name })),
      recent: d.timeline.slice(0, 4).map((e) => ({ date: e.date, title: e.kind === "kritt" ? e.name : e.title })),
    };
  }

  /** The page context the browser registered, resolved server-side to ids and key fields. Never transcripts. Ids that are not the caller's are dropped. */
  async function resolveContext(userId: string, ws: Workspace, raw: unknown) {
    const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const page = typeof c.page === "string" ? c.page.slice(0, 20) : "unknown";
    const out: Record<string, unknown> = { page, workspace: ws, today: new Date(now()).toISOString().slice(0, 10) };
    const ids = (v: unknown, ok: (s: string) => boolean) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && ok(x)))].slice(0, 60) : []);
    if (typeof c.filters === "string" && c.filters.trim()) out.filters = clip(c.filters, 200);
    if (page === "deal" && isRecordId(c.deal_id)) {
      out.deal = await dealDetail(userId, ws, c.deal_id);
    } else if (page === "deals" || page === "triage") {
      const want = new Set(ids(c.deal_ids, isRecordId));
      const rows = (await dealRows(userId, ws)).filter((d) => want.has(d.id));
      out.visible_deals = rows.slice(0, 40).map(compactDeal);
      if (rows.length > 40) out.visible_deals_more = rows.length - 40;
    } else if (page === "board" && typeof c.board_id === "string") {
      const b = boardInfo(userId, ws, c.board_id);
      out.board = { id: b.id, name: b.opportunity_name, deal_id: b.crm_opportunity_id };
      out.meeting = meetingSummary(userId, ws, b.id);
    } else if (page === "boards") {
      const mine = new Map(store.listBoards(userId).map((b) => [b.id, b]));
      out.visible_boards = ids(c.board_ids, (s) => s.length <= 64)
        .map((id) => mine.get(id))
        .filter((b): b is NonNullable<typeof b> => Boolean(b && (!b.crm_workspace || b.crm_workspace === ws)))
        .slice(0, 40)
        .map((b) => ({ id: b.id, name: b.opportunity_name, deal_id: b.crm_opportunity_id }));
    } else if (page === "prep" && typeof c.case_id === "string") {
      out.case_id = clip(c.case_id, 64);
      try {
        const k = store.cases.forOwner(userId, out.case_id as string);
        out.case = { id: k.id, title: k.title, company: k.company_name, workspace: k.workspace, deal_id: k.opportunity_id, linked: Boolean(k.opportunity_id) };
      } catch {
        /* not the caller's case: it stays out of the context */
      }
      if (isRecordId(c.deal_id)) out.deal = await dealDetail(userId, ws, c.deal_id);
    } else if (page === "station" && typeof c.board_id === "string") {
      out.board = { id: clip(c.board_id, 64) };
    }
    return out;
  }

  async function readTool(userId: string, ws: Workspace, name: string, input: Record<string, unknown>, tc: TwentyClient): Promise<string> {
    if (name === "list_deals") {
      const stage = typeof input.stage === "string" ? input.stage.toUpperCase() : "";
      const q = typeof input.query === "string" ? normName(input.query) : "";
      const limit = Math.min(Math.max(Number(input.limit) || 25, 1), 40);
      const rows = (await dealRows(userId, ws)).filter((d) => (!stage || d.stage === stage) && (!q || normName(`${d.name} ${d.company?.name ?? ""}`).includes(q)));
      return json({ total: rows.length, deals: rows.slice(0, limit).map(compactDeal) });
    }
    if (name === "get_deal") return json(await dealDetail(userId, ws, clip(input.deal_id, 64)));
    if (name === "get_board") {
      const b = boardInfo(userId, ws, clip(input.board_id, 64));
      return json({ id: b.id, name: b.opportunity_name, deal_id: b.crm_opportunity_id, workspace: b.crm_workspace, language: b.language });
    }
    if (name === "get_meeting_summary") return json(meetingSummary(userId, ws, clip(input.board_id, 64)));
    if (name === "search_people") return json((await deals.twenty(() => tc.searchPeople(clip(input.query, 80)))).map((p) => ({ id: p.id, name: p.name, job_title: p.jobTitle })));
    if (name === "search_companies") return json((await deals.twenty(() => tc.searchCompanies(clip(input.query, 80)))).map((c) => ({ id: c.id, name: c.name })));
    throw new HttpError(400, `Unknown tool ${name}.`);
  }

  // ---- the agent loop ----
  const tierOf = (model: string): "haiku" | "sonnet" => (model === deps.config.modelStrong ? "sonnet" : "haiku");

  function sanitizeHistory(raw: unknown): { role: "user" | "assistant"; content: string }[] {
    const turns = (Array.isArray(raw) ? raw : []).slice(-6).flatMap((t) => {
      const o = (t && typeof t === "object" ? t : {}) as { role?: unknown; text?: unknown };
      const text = clip(o.text, 1500).trim();
      return (o.role === "user" || o.role === "assistant") && text ? [{ role: o.role as "user" | "assistant", content: text }] : [];
    });
    const out: { role: "user" | "assistant"; content: string }[] = [];
    for (const t of turns) {
      if (!out.length && t.role !== "user") continue;
      if (out.at(-1)?.role === t.role) out[out.length - 1] = { role: t.role, content: `${out.at(-1)!.content}\n${t.content}` };
      else out.push(t);
    }
    return out.at(-1)?.role === "user" ? out.slice(0, -1) : out;
  }

  async function ask(me: User, body: Record<string, unknown>) {
    if (!client) throw new HttpError(503, "Ask Kritt is not switched on: this server has no Anthropic key.");
    const message = typeof body.message === "string" ? body.message.trim().slice(0, 2000) : "";
    if (!message) throw new HttpError(400, "Write a question or a request.");
    const c = (body.context && typeof body.context === "object" ? body.context : {}) as Record<string, unknown>;
    let wsRaw: unknown = c.workspace;
    if (c.page === "board" && typeof c.board_id === "string") wsRaw = store.boardFor(me.id, clip(c.board_id, 64)).crm_workspace ?? c.workspace;
    // A partner works in their own workspace only: a missing or foreign workspace falls back to theirs, and a named foreign one is refused.
    const reach = askWorkspaces(me);
    if (!isWorkspace(wsRaw)) wsRaw = reach[0] ?? deps.workspaces()[0];
    assertAskWorkspace(me, wsRaw);
    const { client: tc, ws } = deals.need(me.id, wsRaw);
    const before = spend();
    if (before.mode === "refused") throw new HttpError(429, before.message);
    const requestId = randomUUID();
    const context = await resolveContext(me.id, ws, c);
    let model = body.deeper === true && before.mode !== "haiku_only" ? deps.config.modelStrong : deps.config.modelFast;
    const messages: { role: "user" | "assistant"; content: unknown }[] = [...sanitizeHistory(body.history), { role: "user", content: `Page context: ${json(context, 5000)}\n\nRequest: ${message}` }];
    const ops: AskOp[] = [];
    const cards: Card[] = [];
    let answer = "";
    let escalated = model === deps.config.modelStrong;
    let rounds = 0;
    let cost = 0;
    const tokens = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
    const refusedDeeper = body.deeper === true && before.mode === "haiku_only";

    for (; rounds < MAX_ROUNDS; ) {
      rounds++;
      let res: AskResponse;
      try {
        res = await client.create({
          model,
          max_tokens: 1024,
          system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
          tools: TOOLS,
          tool_choice: { type: "auto" },
          messages,
        });
      } catch (error) {
        if (rounds === 1) throw new HttpError(502, "Ask Kritt could not reach the model. Try again in a moment.");
        answer = answer || "I lost the connection part way through. Nothing was changed.";
        void error;
        break;
      }
      const u = res.usage ?? {};
      cost += record(me.id, ws, requestId, model, tierOf(model), u);
      tokens.input += u.input_tokens ?? 0;
      tokens.output += u.output_tokens ?? 0;
      tokens.cache_read += u.cache_read_input_tokens ?? 0;
      tokens.cache_write += u.cache_creation_input_tokens ?? 0;
      const text = res.content.filter((b): b is Extract<Block, { type: "text" }> => b.type === "text").map((b) => b.text).join("\n").trim();
      const uses = res.content.filter((b): b is Extract<Block, { type: "tool_use" }> => b.type === "tool_use");
      if (text) answer = text;
      if (!uses.length) break;
      messages.push({ role: "assistant", content: res.content });
      const results: Block[] = [];
      for (const use of uses) {
        let content: string;
        let isError = false;
        try {
          if (use.name === "escalate") {
            if (tierOf(model) === "sonnet") content = "Already using the stronger model.";
            else if (spend().mode === "haiku_only" || spend().mode === "refused") content = "The stronger model is not available right now (budget). Do your best with what you have.";
            else {
              model = deps.config.modelStrong;
              escalated = true;
              content = "Escalated. The stronger model continues from here.";
            }
          } else if (use.name === "propose_change") {
            const list = Array.isArray(use.input.changes) ? (use.input.changes as unknown[]) : [];
            if (!list.length) throw new HttpError(400, "changes is empty.");
            if (ops.length + list.length > MAX_PROPOSED) throw new HttpError(400, `At most ${MAX_PROPOSED} changes in one request.`);
            const notes: string[] = [];
            let kept = 0;
            for (const [i, one] of list.entries()) {
              try {
                const r = await resolveOp({ userId: me.id, ws, client: tc, store, twenty: deals.twenty }, one);
                ops.push(one as AskOp);
                cards.push({ ...r.card, i: cards.length });
                kept++;
              } catch (error) {
                if (!(error instanceof HttpError)) throw error;
                notes.push(`change ${i + 1} rejected: ${error.message}`);
              }
            }
            content = `${kept} change(s) recorded for the seller to review. Nothing is written until they press Apply.${notes.length ? ` ${notes.join(" ")}` : ""}`;
            isError = kept === 0;
          } else content = await readTool(me.id, ws, use.name, use.input, tc);
        } catch (error) {
          if (!(error instanceof HttpError)) throw error;
          content = error.message;
          isError = true;
        }
        results.push({ type: "tool_result", tool_use_id: use.id, content, ...(isError ? { is_error: true } : {}) });
      }
      messages.push({ role: "user", content: results });
      if (rounds >= MAX_ROUNDS) answer = answer || `I stopped after ${MAX_ROUNDS} steps.`;
    }

    let proposal: { id: string; cards: Card[]; needs_bulk_confirm: boolean } | null = null;
    if (cards.length) {
      const id = randomUUID();
      for (const [k, p] of proposals) if (now() - p.at > PROPOSAL_TTL_MS) proposals.delete(k);
      const records = new Set(cards.map((k) => `${k.record_type}:${k.record_id}`)).size;
      proposals.set(id, { id, userId: me.id, ws, ops, requestId, at: now(), applied: new Map(), records });
      proposal = { id, cards, needs_bulk_confirm: records > BULK_LIMIT };
    }
    const after = spend();
    return {
      request_id: requestId,
      answer: answer || (cards.length ? "Here is what I would change." : "I have no answer for that."),
      model,
      escalated,
      note: refusedDeeper ? "The stronger model is paused by the budget, so the small model answered." : undefined,
      proposal,
      usage: { rounds, ...tokens, cost_usd: Math.round(cost * 1e6) / 1e6 },
      // Platform-wide spend is the owner's: a held caller (a partner included) learns only the mode and the message.
      spend: heldPerson(me) ? { mode: after.mode, message: after.message } : after,
    };
  }

  // ---- who may ask, and where ----
  /** A person held to the wall who is not an owner of the platform. A person NOT held (an owner, or a legacy account) keeps today's Ask in full. */
  const heldPerson = (me: User) => !deps.isOwner(me) && store.spaces.scoped(me.id);
  /** The workspaces this person may ask about: every switched-on one unless they are held; a held person has the ones they are a partner of. */
  const askWorkspaces = (me: User): Workspace[] => (heldPerson(me) ? ((me as Authed).bot ? [] : (store.spaces.partnerWorkspaces(me.id).filter((w) => deps.workspaces().includes(w as Workspace)) as Workspace[])) : deps.workspaces());
  const OWNER_ONLY = "This is for the owner. Your account works inside the spaces you belong to.";
  /** The workspace comes from the request or the proposal, and is checked against the seat every time: removing a partner ends Ask for them at once. */
  function assertAskWorkspace(me: User, ws: unknown) {
    if (!isWorkspace(ws) || !askWorkspaces(me).includes(ws)) throw new HttpError(403, OWNER_ONLY);
  }

  // ---- apply ----
  async function apply(me: User, body: Record<string, unknown>) {
    const p = typeof body.proposal_id === "string" ? proposals.get(body.proposal_id) : undefined;
    if (!p || p.userId !== me.id) throw new HttpError(404, "That proposal expired. Ask again.");
    assertAskWorkspace(me, p.ws);
    const { client: tc } = deals.need(me.id, p.ws);
    const edits = (body.edits && typeof body.edits === "object" ? body.edits : {}) as Record<string, unknown>;
    const wanted = Array.isArray(body.indexes) ? body.indexes.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < p.ops.length) : p.ops.map((_, i) => i);
    const todo = [...new Set(wanted)].filter((i) => !p.applied.has(i));
    const ctx = { userId: me.id, ws: p.ws, client: tc, store, twenty: deals.twenty };
    const plan: { i: number; r?: Resolved; error?: string }[] = [];
    for (const i of todo) {
      try {
        const edited = typeof edits[String(i)] === "string" ? withEdit(p.ops[i], edits[String(i)] as string) : p.ops[i];
        plan.push({ i, r: await resolveOp(ctx, edited) });
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        plan.push({ i, error: error.message });
      }
    }
    // The guard counts the whole proposal, so applying a big proposal one card at a time does not get around it.
    const touched = Math.max(p.records, new Set(plan.flatMap((x) => (x.r ? [x.r.touch] : []))).size);
    if (touched > BULK_LIMIT && body.confirm_bulk !== true) return { needs_confirm: true as const, records: touched, error: `This changes ${touched} records. Confirm once more to apply them.` };
    const results: { i: number; ok: boolean; change_id?: string; error?: string; card?: Card }[] = [];
    let down = false;
    for (const x of plan) {
      if (!x.r) {
        results.push({ i: x.i, ok: false, error: x.error });
        continue;
      }
      if (down) {
        results.push({ i: x.i, ok: false, error: "Not tried: Twenty did not answer." });
        continue;
      }
      try {
        const w = await x.r.write();
        const row = changes.log({ user_id: me.id, workspace: p.ws, record_type: w.record_type, record_id: w.record_id, op: p.ops[x.i].op, before: w.before, after: w.after, source: "ask", request_id: p.requestId });
        p.applied.set(x.i, row.id);
        results.push({ i: x.i, ok: true, change_id: row.id, card: { ...x.r.card, i: x.i } });
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        if (error.status === 502) down = true;
        results.push({ i: x.i, ok: false, error: error.message });
      }
    }
    if (results.some((r) => r.ok)) deals.forget(p.ws);
    return { applied: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    requireOwner: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, requireOwner, readJson, send } = h;
    const body = (req: http.IncomingMessage) => readJson<Record<string, unknown>>(req);
    on("POST", "/api/ask", async (req, res, _u, _p, user) => send(res, 200, await ask(requireUser(user), await body(req))));
    on("POST", "/api/ask/apply", async (req, res, _u, _p, user) => {
      const out = await apply(requireUser(user), await body(req));
      send(res, "needs_confirm" in out ? 409 : 200, out);
    });
    on("GET", "/api/ask/usage", async (_req, res, _u, _p, user) => {
      const me = requireUser(user);
      send(res, 200, { ...spend(), enabled: Boolean(client), owner: deps.isOwner(me) });
    });
    on("POST", "/api/ask/settings", async (req, res, _u, _p, user) => {
      requireOwner(user);
      send(res, 200, setCaps(await body(req)));
    });
    on("GET", "/api/changes", async (_req, res, url, _p, user) => {
      const limit = Number(url.searchParams.get("limit")) || 100;
      const me = requireUser(user);
      // The owner reads the whole log. A partner reads the log of their own workspace only; nobody else reads it.
      if (heldPerson(me)) {
        const mine = askWorkspaces(me);
        if (!mine.length) throw new HttpError(403, OWNER_ONLY);
        send(res, 200, { changes: changes.list({ limit, workspaces: mine, author: (uid) => uid === me.id || store.spaces.sharesSpaces(uid) }) });
        return;
      }
      requireOwner(user);
      send(res, 200, { changes: changes.list({ limit }) });
    });
    on("POST", "/api/changes/:id/undo", async (req, res, _u, p, user) => {
      const me = requireUser(user);
      // A partner takes back their own changes in their own workspace, read off the change itself.
      if (heldPerson(me)) assertAskWorkspace(me, changes.get(p.id)?.workspace);
      const opts = await readJson<Record<string, unknown>>(req).catch(() => ({}) as Record<string, unknown>);
      const out = await changes.undo(me, p.id, opts.force === true);
      send(res, 200, { undone: out.undone.id, change_id: out.entry.id });
    });
  }

  /** For Prep Studio: the same model client, spend gate and spend log. */
  return { mount, ask, apply, spend, setCaps, resolveContext, meter: record, client };
}
export type Ask = ReturnType<typeof createAsk>;
