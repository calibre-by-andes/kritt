// Transcript intake: paste or upload a transcript, pick the workspace, company and deal, and get a Kritt board built by the real text
// pipeline (the same one the backfill script uses). Seller-only. Company and deal lists come only from the chosen workspace's client.
// Transcript text is never logged and never stored beyond the board's own transcript rows; the duplicate check keeps a fingerprint only.
import { withHeartbeat } from "./heartbeat.ts";
import type http from "node:http";
import { randomUUID } from "node:crypto";
import { INTAKE_MAX_CHARS, INTAKE_MAX_LINES, parseIntake, textHash, toSegments } from "./intake.ts";
import type { Crm } from "./crm-routes.ts";
import { isRecordId, isStage, isWorkspace, TwentyError, type TwentyClient, type Workspace } from "./crm-twenty.ts";
import { docxText } from "./prep.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { UPLOAD_MAX_BYTES } from "../web/upload-kinds.js";
import { workspaceList } from "./workspaces.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;
type Role = { role: "seller" | "client"; name?: string; title?: string };
export type Ingest = (userId: string, input: {
  alias: string;
  /** The space the new board is stamped with (a person in a space files into it). */
  spaceId?: string | null;
  language?: string;
  lines: { speaker: string; text: string; start_ms?: number | null }[];
  startedAt?: string;
  durationMs?: number;
  kind?: string;
  consentLine?: string;
  onBoard?: (boardId: string) => void;
  onStep?: (step: string) => void;
}) => Promise<{ boardId: string; sessionId: string; /** Set when the board could not be read after a retry; the text is saved. */ extractError?: string | null }>;

type Job = { user_id: string; status: "running" | "done" | "error"; step: string; board_id: string | null; error: string | null; at: number; ws?: string; deal?: string | null };
const UNREAD = "The transcript was saved, but Kritt could not read it into the board. Open the meeting and press Extract to try again.";
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function createIntake(deps: { store: Store; crm: Crm; ingest: Ingest; forget: (ws: Workspace) => void; deleteBoard: (userId: string, boardId: string) => void }) {
  const { store, crm } = deps;
  const jobs = new Map<string, Job>();

  function need(userId: string, ws: unknown): { client: TwentyClient; ws: Workspace } {
    if (!isWorkspace(ws)) throw new HttpError(400, `Pick a workspace: ${workspaceList()}.`);
    const client = crm.clientFor(userId, null, ws);
    if (!client) throw new HttpError(404, "That CRM workspace is not switched on.");
    return { client, ws };
  }
  async function twenty<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof TwentyError) throw new HttpError(error.status === 400 ? 400 : error.status === 404 ? 404 : 502, error.status === 0 ? "Twenty did not answer. Try again in a moment." : error.message);
      throw error;
    }
  }

  function speakerRoles(input: unknown, labels: string[]): Record<string, Role> {
    const given = obj(input);
    const out: Record<string, Role> = {};
    for (const label of labels) {
      const r = obj(given[label]);
      const role = r.role === "seller" ? "seller" : "client";
      out[label] = { role, ...(role === "client" && clean(r.name, 120) ? { name: clean(r.name, 120) } : {}), ...(role === "client" && clean(r.title, 120) ? { title: clean(r.title, 120) } : {}) };
    }
    return out;
  }

  /** Company and deal, resolved in the chosen workspace only. Creates in Twenty only what the seller asked to create. */
  async function resolveRecords(userId: string, ws: Workspace, client: TwentyClient, body: Record<string, unknown>, noDeal = false) {
    const c = obj(body.company);
    const d = obj(body.deal);
    let companyId: string;
    if (c.id !== undefined) {
      if (!isRecordId(c.id)) throw new HttpError(400, "Pick a company from the list.");
      if (crm.isHeld(userId, ws) && !(await crm.companyGuard(userId, ws).allowed(c.id as string))) throw new HttpError(404, "Company not found");
      companyId = (await twenty(() => client.getCompany(c.id as string))).id;
    } else if (clean(c.name, 200).length >= 2) {
      const name = clean(c.name, 200);
      const domain = clean(c.domain, 200);
      companyId = (await twenty(async () => (crm.isHeld(userId, ws) ? null : await client.findCompany(name, domain)) ?? (await client.createCompany(name, domain)))).id;
    } else throw new HttpError(400, "Pick a company or give a name for a new one.");
    if (noDeal) return { companyId, deal: null };

    if (d.id !== undefined) {
      if (!isRecordId(d.id)) throw new HttpError(400, "Pick a deal from the list.");
      const deal = await twenty(() => client.getDeal(d.id as string));
      if (deal.companyId !== companyId) throw new HttpError(400, "That deal belongs to another company.");
      return { companyId, deal: { id: deal.id, name: deal.name, created: false } };
    }
    const name = clean(d.name, 200);
    if (name.length < 2) throw new HttpError(400, "Pick a deal or give a name for a new one.");
    const stage = d.stage === undefined || d.stage === "" ? null : d.stage;
    if (stage !== null && !isStage(stage)) throw new HttpError(400, "Stage must be an upper-case Twenty stage such as MEETING.");
    const amount = d.amount === undefined || d.amount === "" || d.amount === null ? null : Number(d.amount);
    if (amount !== null && (!Number.isFinite(amount) || amount <= 0 || amount > 1e12)) throw new HttpError(400, "Amount must be a positive number.");
    const currency = clean(d.currency, 3).toUpperCase();
    if (amount !== null && !/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, "Give the amount a three-letter currency such as USD.");
    const close = clean(d.close_date, 10);
    if (close && !/^\d{4}-\d{2}-\d{2}$/.test(close)) throw new HttpError(400, "Close date must look like 2026-12-31.");
    const made = await twenty(async () => {
      const opp = await client.createOpportunity(companyId, name);
      const patch: { stage?: string; amountMicros?: number; currencyCode?: string; closeDate?: string } = {};
      if (stage && stage !== "NEW") patch.stage = stage;
      if (amount !== null) Object.assign(patch, { amountMicros: Math.round(amount * 1e6), currencyCode: currency });
      if (close) patch.closeDate = close;
      if (Object.keys(patch).length) await client.updateOpportunity(opp.id, patch);
      return opp;
    });
    return { companyId, deal: { id: made.id, name: made.name || name, created: true } };
  }

  async function start(userId: string, body: Record<string, unknown>) {
    const { client, ws } = need(userId, body.workspace);
    // A person in a space (or a bot bound to one) files only on a deal they can write, or on a new deal in a space of theirs.
    const sp = store.spaces;
    const named = obj(body.deal).id;
    let boardSpace: string | null = null;
    if (typeof named === "string" && isRecordId(named)) {
      sp.assertDeal(userId, ws, named, "write");
      boardSpace = sp.dealSpaceId(ws, named);
    } else boardSpace = sp.spaceForNew(userId, ws, body.space_id);
    const text = typeof body.text === "string" ? body.text : "";
    if (!text.trim()) throw new HttpError(400, "Paste or upload a transcript first.");
    if (text.length > INTAKE_MAX_CHARS) throw new HttpError(413, `The transcript is over ${INTAKE_MAX_CHARS.toLocaleString("en-US")} characters. Split it into parts.`);
    const parsed = parseIntake(text);
    if (!parsed.lines.length) throw new HttpError(400, "No readable lines in that transcript.");
    if (parsed.lines.length > INTAKE_MAX_LINES) throw new HttpError(413, "That transcript has too many lines for one board. Split it into parts.");
    const roles = speakerRoles(body.speakers, parsed.speakers.map((s) => s.label));
    if (parsed.has_speakers && !Object.values(roles).some((r) => r.role === "seller")) throw new HttpError(400, "Mark which speaker is you.");
    const when = typeof body.meeting_at === "string" && body.meeting_at ? new Date(body.meeting_at) : new Date();
    if (Number.isNaN(when.getTime())) throw new HttpError(400, "The meeting date and time look wrong.");
    const hash = textHash(text);

    // `no_deal: true` (API only, no deal given) files the board on the company alone. It needs an explicit title.
    const noDeal = body.no_deal === true && body.deal === undefined;
    if (noDeal && clean(body.title, 120).length < 2) throw new HttpError(400, "Give the meeting a title when there is no deal.");
    // Duplicate: the same text already on the same existing deal (or already filed without one). Warn before creating a second board.
    const dealId = obj(body.deal).id;
    if (body.force !== true && (noDeal || (typeof dealId === "string" && isRecordId(dealId)))) {
      const dup = store.findIntake(userId, ws, noDeal ? null : (dealId as string), hash);
      if (dup) throw new DuplicateError(dup.id, dup.opportunity_name);
    }
    const rec = await resolveRecords(userId, ws, client, body, noDeal);
    if ((rec.deal && rec.deal.created) || obj(body.company).id === undefined) deps.forget(ws);
    if (rec.deal?.created && boardSpace) sp.placeDeal(ws, rec.deal.id, boardSpace, userId);

    const date = when.toISOString().slice(0, 10);
    const alias = clean(body.title, 120) || `${(rec.deal?.name ?? "").slice(0, 90)} · ${date}`;
    if (alias.length < 2) throw new HttpError(400, "Give the meeting a title.");
    const language = typeof body.language === "string" && body.language ? body.language : "auto";
    const segments = toSegments(parsed, roles);
    const id = randomUUID();
    for (const [k, j] of jobs) if (Date.now() - j.at > 3_600_000) jobs.delete(k);
    // The per-deal guard: an import does not start while its deal is being moved to another space, and a move waits for it.
    const releaseDeal = rec.deal ? store.spaces.beginJob(ws, rec.deal.id) : () => {};
    const job: Job = { user_id: userId, status: "running", step: "Creating the board", board_id: null, error: null, at: Date.now(), ws, deal: rec.deal?.id ?? null };
    jobs.set(id, job);
    void withHeartbeat(() => { if (rec.deal) store.spaces.beat(ws, rec.deal.id); }, async () => {
      try {
        const out = await deps.ingest(userId, {
          alias,
          spaceId: boardSpace,
          language,
          lines: segments,
          startedAt: when.toISOString(),
          durationMs: parsed.duration_ms ?? undefined,
          kind: "intake",
          consentLine: "Imported by the owner (transcript intake)",
          // The deal link is set as soon as the board exists, so the post-meeting step (findings, business case) sees the deal.
          onBoard: (b) => {
            job.board_id = b;
            store.setCrmLink(b, { workspace: ws, company_id: rec.companyId, opportunity_id: rec.deal?.id ?? null });
            store.saveIntake(b, { workspace: ws, opportunity_id: rec.deal?.id ?? null, text_hash: hash, speakers: roles });
          },
          onStep: (s) => (job.step = s),
        });
        job.board_id = out.boardId;
        // A board that could not be read is kept (the text is in it) but reported as a failure, never as a finished import.
        job.status = out.extractError ? "error" : "done";
        job.error = out.extractError ? UNREAD : null;
        job.step = out.extractError ? "Not read" : "Done";
      } catch {
        if (job.board_id) {
          try {
            deps.deleteBoard(userId, job.board_id);
          } catch {
            /* nothing left to clean */
          }
        }
        job.board_id = null;
        job.status = "error";
        job.error = "Could not read the transcript right now. Nothing was kept. Try again in a moment.";
      }
      releaseDeal();
      job.at = Date.now();
    });
    return { job_id: id, deal: rec.deal, company_id: rec.companyId };
  }

  class DuplicateError extends HttpError {
    constructor(public boardId: string, public name: string) {
      super(409, "This transcript is already on that deal.");
    }
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    readRaw: (req: http.IncomingMessage, limit: number) => Promise<Buffer>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, readJson, readRaw, send } = h;
    const off = () => {
      if (!crm.enabled()) throw new HttpError(404, "Not found");
    };
    /** Reads the text, parses it, and says what it found. A .docx comes as bytes; everything else as JSON text. */
    on("POST", "/api/intake/parse", async (req, res, _url, _p, user) => {
      requireUser(user);
      off();
      let text: string;
      let returned = false;
      if (/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) text = String((await readJson<{ text?: unknown }>(req)).text ?? "");
      else {
        const bytes = await readRaw(req, UPLOAD_MAX_BYTES);
        let name = "";
        try {
          name = decodeURIComponent(String(req.headers["x-filename"] ?? ""));
        } catch {
          name = "";
        }
        if (!/\.docx$/i.test(name)) throw new HttpError(415, "Send a .txt, .md, .vtt, .srt or .docx file, or paste the text.");
        try {
          text = docxText(bytes);
        } catch {
          throw new HttpError(422, "That .docx could not be read.");
        }
        returned = true;
      }
      if (!text.trim()) throw new HttpError(400, "There is no text in that.");
      if (text.length > INTAKE_MAX_CHARS) throw new HttpError(413, `The transcript is over ${INTAKE_MAX_CHARS.toLocaleString("en-US")} characters. Split it into parts.`);
      const p = parseIntake(text);
      send(res, 200, { format: p.format, chars: text.length, line_count: p.lines.length, speakers: p.speakers, has_speakers: p.has_speakers, duration_ms: p.duration_ms, too_many_lines: p.lines.length > INTAKE_MAX_LINES, text_hash: textHash(text), ...(returned ? { text } : {}) });
    });
    on("POST", "/api/intake/boards", async (req, res, _url, _p, user) => {
      const me = requireUser(user);
      off();
      try {
        send(res, 202, await start(me.id, await readJson<Record<string, unknown>>(req)));
      } catch (error) {
        if (error instanceof DuplicateError) return send(res, 409, { error: error.message, duplicate: { board_id: error.boardId, name: error.name } });
        throw error;
      }
    });
    on("GET", "/api/intake/jobs/:id", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      off();
      const job = jobs.get(p.id);
      if (!job || job.user_id !== me.id) throw new HttpError(404, "Not found");
      send(res, 200, { status: job.status, step: job.step, board_id: job.status === "done" || (job.status === "error" && job.error === UNREAD) ? job.board_id : null, error: job.error });
    });
    on("GET", "/api/crm/:ws/companies/:cid/people", async (_req, res, _url, p, user) => {
      const me = requireUser(user);
      off();
      const { client } = need(me.id, p.ws);
      if (!isRecordId(p.cid)) throw new HttpError(400, "Not a company id.");
      send(res, 200, { people: (await twenty(() => client.listPeople(p.cid))).map((x) => ({ id: x.id, name: x.name, job_title: x.jobTitle })) });
    });
  }

  /** Is a transcript import still running on this deal? */
  const busy = (ws: string, deal: string) => [...jobs.values()].some((j) => j.status === "running" && j.ws === ws && j.deal === deal);
  return { mount, busy };
}
