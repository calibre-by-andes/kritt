// Prep Studio, phase 1: the meeting prep case per deal (or company only), its files, optional Twenty and board context,
// the strong-model case model and its versioned editor. Owner-only: every route goes through store.cases.forOwner.
// A case reads Twenty only from its own workspace (crm.clientFor with the case's workspace). Document text is never logged.
import { ANDESSELLING } from "./methodology/andesselling.ts";
import { projectPack, stationEvidence } from "./methodology/project.ts";
import { readableCompany, readablePeople } from "./space-company.ts";
import { enforceLane } from "./actor.ts";
import type http from "node:http";
import { CASE_MAX_BYTES, CASE_MAX_CHARS, CASE_MAX_FILES, extractCaseFile, safeName, uniqueName } from "./case-extract.ts";
import { createCaseBuilder, type BuildInput, type CaseBuilder } from "./case-builder.ts";
import { CHECKLIST_KEYS, gapsOf, normalizeModel, type CaseModel } from "./case-model.ts";
import type { CaseRow } from "./cases-store.ts";
import type { Changes } from "./changes.ts";
import { createdAfter, makeDeal, parseCompany, parseNewDeal, resolveCompany, type CompanySpec, type NewDealSpec } from "./deal-create.ts";
import type { AppConfig } from "./config.ts";
import type { Crm } from "./crm-routes.ts";
import { isRecordId, isWorkspace, TwentyError, type TwentyClient, type Workspace } from "./crm-twenty.ts";
import { isValidBoardLanguage } from "./i18n.ts";
import { isDerivedCase } from "./live-persona.ts";
import type { stationView } from "./station.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type View = ReturnType<typeof stationView>;
type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const NOTES_PER_CASE = 15;

/** Re-linking a case replaces its deal, so the seller must say yes first. Sent as 409 with needs_confirm. */
class ConfirmError extends HttpError {}

export function createCases(deps: { store: Store; crm: Crm; config: AppConfig; view: (boardId: string) => View; builder?: CaseBuilder; changes: Changes; forget: (ws: Workspace) => void }) {
  const { store, crm } = deps;
  const builder = deps.builder ?? createCaseBuilder(deps.config);
  const cases = store.cases;
  const building = new Set<string>();

  async function twenty<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof TwentyError) throw new HttpError(error.status === 400 ? 400 : error.status === 404 ? 404 : 502, error.status === 0 ? "Twenty did not answer. Try again in a moment." : error.message);
      throw error;
    }
  }

  /** The client for the case's own workspace, or null. Never another workspace's. */
  const clientOf = (userId: string, c: CaseRow): TwentyClient | null => (isWorkspace(c.workspace) && crm.enabled() ? crm.clientFor(userId, null, c.workspace) : null);

  function summary(c: CaseRow) {
    const v = cases.versions(c.id)[0];
    const m = v ? (cases.model(c.id, v.version)!.model as CaseModel) : null;
    const u = cases.usage(c.id);
    return {
      id: c.id,
      title: c.title,
      company_name: c.company_name,
      workspace: c.workspace,
      opportunity_id: c.opportunity_id,
      language: c.language,
      owner_bot: store.bots.chip(c.owner_id, store.bots.ownerOf("case", c.id)),
      updated_at: c.updated_at,
      files: u.files,
      version: v?.version ?? 0,
      stakeholders: m?.stakeholders.length ?? 0,
      gaps: m ? gapsOf(m).length : null,
    };
  }

  function payload(userId: string, c: CaseRow, extra: Record<string, unknown> = {}) {
    const files = cases.files(c.id);
    const row = cases.model(c.id);
    // Versions saved before a field existed read back with its default.
    const latest = row ? { ...row, model: normalizeModel(row.model, { trust: true }) } : null;
    const client = clientOf(userId, c);
    return {
      case: { id: c.id, title: c.title, company_name: c.company_name, workspace: c.workspace, company_id: c.company_id, opportunity_id: c.opportunity_id, language: c.language, use_crm: c.use_crm, use_boards: c.use_boards, created_at: c.created_at, updated_at: c.updated_at, owner_bot: store.bots.chip(userId, store.bots.ownerOf("case", c.id)), deal_page: c.workspace && c.opportunity_id ? `/deals/${c.workspace}/${c.opportunity_id}` : null, deal_url: client && c.opportunity_id ? client.recordUrl("opportunity", c.opportunity_id) : null },
      files: files.map(({ case_id: _c, ...f }) => f),
      usage: cases.usage(c.id),
      limits: { files: CASE_MAX_FILES, bytes: CASE_MAX_BYTES, chars: CASE_MAX_CHARS },
      model: latest ? { version: latest.version, created_by: latest.created_by, created_at: latest.created_at, model: latest.model, gaps: gapsOf(latest.model as CaseModel) } : null,
      versions: cases.versions(c.id),
      meta: { checklist: CHECKLIST_KEYS, method: latest ? methodView(store, c, latest.model as CaseModel) : null },
      ...extra,
    };
  }

  // ---- deals: create and link ----

  /** Company (found or created) and a new deal on it, written to Twenty and logged so Undo can take them back while the deal is still empty. */
  async function provision(userId: string, ws: Workspace, client: TwentyClient, companySpec: CompanySpec, dealSpec: NewDealSpec) {
    const { company, created } = await twenty(() => resolveCompany(client, companySpec, true, crm.companyGuard(userId, ws)));
    if (!company) throw new HttpError(400, "Pick a company or give a name for a new one.");
    const deal = await twenty(() => makeDeal(client, company.id, dealSpec));
    const change = deps.changes.log({ user_id: userId, workspace: ws, record_type: "deal", record_id: deal.id, op: "create_deal", before: null, after: createdAfter(dealSpec, deal.id, company, created), source: "ui" });
    deps.forget(ws);
    return { company, deal: { id: deal.id, name: deal.name || dealSpec.name }, change_id: change.id };
  }

  /**
   * Link a case to a deal: an existing one, or a new one (with an existing or new company). A case already in a workspace stays in it.
   * An unlinked case takes the workspace chosen here. Re-linking needs confirm. Everything is validated before Twenty is written to.
   */
  async function linkDeal(userId: string, c: CaseRow, body: Record<string, unknown>) {
    if (!isWorkspace(body.workspace)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
    const ws: Workspace = body.workspace;
    if (c.workspace && c.workspace !== ws) throw new HttpError(409, `This case belongs to the ${c.workspace} workspace. A case links only to deals in its own workspace.`);
    const client = crm.enabled() ? crm.clientFor(userId, null, ws) : null;
    if (!client) throw new HttpError(404, "That CRM workspace is not switched on.");
    const existing = body.opportunity_id !== undefined && body.opportunity_id !== null && body.opportunity_id !== "" ? body.opportunity_id : null;
    if (existing !== null && !isRecordId(existing)) throw new HttpError(400, "Not a deal id.");
    if (existing === null && (body.new_deal === undefined || body.new_deal === null)) throw new HttpError(400, "Pick a deal, or give a new deal to create.");
    if (existing !== null && c.opportunity_id === existing) throw new HttpError(400, "This case is already linked to that deal.");
    const companySpec = existing === null ? parseCompany(body) : null;
    const dealSpec = existing === null ? parseNewDeal(body.new_deal) : null;
    if (c.opportunity_id && body.confirm !== true) throw new ConfirmError(409, "This case is already linked to a deal. Linking another one replaces it. Confirm to continue.");
    // A deal outside the caller's spaces is a 404, and a new deal needs a space to land in: both before Twenty is written to.
    if (existing !== null) store.spaces.assertDeal(userId, ws, existing, "write");
    const newDealSpace = existing === null ? store.spaces.spaceForNew(userId, ws, body.space_id) : null;

    const changeIds: string[] = [];
    let link: { company_id: string | null; opportunity_id: string; company_name: string };
    if (existing !== null) {
      const deal = await twenty(() => client.getDeal(existing));
      const company = deal.companyId ? (await twenty(() => client.companyNames([deal.companyId as string]))).get(deal.companyId)?.name ?? "" : "";
      link = { company_id: deal.companyId, opportunity_id: deal.id, company_name: company || c.company_name };
    } else {
      const made = await provision(userId, ws, client, companySpec!, dealSpec!);
      if (newDealSpace) store.spaces.placeDeal(ws, made.deal.id, newDealSpace, userId);
      changeIds.push(made.change_id);
      link = { company_id: made.company.id, opportunity_id: made.deal.id, company_name: made.company.name };
    }
    const before = { workspace: c.workspace, company_id: c.company_id, opportunity_id: c.opportunity_id, company_name: c.company_name };
    const after = { workspace: ws, ...link };
    cases.setLink(c.id, after);
    changeIds.push(deps.changes.log({ user_id: userId, workspace: ws, record_type: "case", record_id: c.id, op: "link_case", before, after, source: "ui" }).id);
    return payload(userId, cases.forOwner(userId, c.id), { change_ids: changeIds });
  }

  // ---- create ----

  async function create(userId: string, body: Record<string, unknown>) {
    const language = body.language === undefined ? "auto" : body.language;
    if (typeof language !== "string" || !isValidBoardLanguage(language)) throw new HttpError(400, "Pick a language from the list.");
    if (body.opportunity_id !== undefined && body.opportunity_id !== null && body.opportunity_id !== "") {
      if (!isWorkspace(body.workspace)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
      if (!isRecordId(body.opportunity_id)) throw new HttpError(400, "Not a deal id.");
      const ws: Workspace = body.workspace;
      const client = crm.enabled() ? crm.clientFor(userId, null, ws) : null;
      if (!client) throw new HttpError(404, "That CRM workspace is not switched on.");
      // A deal outside the caller's spaces is a 404 here, before Twenty is asked about it.
      store.spaces.assertDeal(userId, ws, body.opportunity_id as string, "write");
      const deal = await twenty(() => client.getDeal(body.opportunity_id as string));
      const company = deal.companyId ? (await twenty(() => client.companyNames([deal.companyId as string]))).get(deal.companyId)?.name ?? "" : "";
      return cases.create(userId, { workspace: ws, company_id: deal.companyId, opportunity_id: deal.id, title: clean(body.title, 120) || deal.name.slice(0, 120), company_name: company, language });
    }
    if (body.new_deal !== undefined && body.new_deal !== null) {
      if (!isWorkspace(body.workspace)) throw new HttpError(400, "Pick a workspace to create the deal in.");
      const ws: Workspace = body.workspace;
      const client = crm.enabled() ? crm.clientFor(userId, null, ws) : null;
      if (!client) throw new HttpError(404, "That CRM workspace is not switched on.");
      // The space is chosen before anything is written to Twenty: a person with no space to work in is refused first.
      const space = store.spaces.spaceForNew(userId, ws, body.space_id);
      const made = await provision(userId, ws, client, parseCompany(body), parseNewDeal(body.new_deal));
      if (space) store.spaces.placeDeal(ws, made.deal.id, space, userId);
      return cases.create(userId, { workspace: ws, company_id: made.company.id, opportunity_id: made.deal.id, title: clean(body.title, 120) || made.deal.name.slice(0, 120), company_name: made.company.name, language });
    }
    const company = clean(body.company_name, 120);
    if (company.length < 2) throw new HttpError(400, "Give the company a name, or pick a deal.");
    const wsName = isWorkspace(body.workspace) ? body.workspace : null;
    return cases.create(userId, { workspace: wsName, company_id: null, opportunity_id: null, title: clean(body.title, 120) || company, company_name: company, language, space_id: store.spaces.spaceForNew(userId, wsName, body.space_id) });
  }

  /** Logs a write to a prep case (new case, file, note, removal) so the rota can count what a bot prepared. Never the file text. */
  const logCase = (userId: string, c: CaseRow, op: string, before: unknown, after: unknown) =>
    deps.changes.log({ user_id: userId, workspace: c.workspace ?? "-", record_type: "case", record_id: c.id, op, before, after, source: "ui" });

  // ---- files ----

  /** Adds one extracted file after the case limits (files, bytes, characters) are checked. */
  async function addUpload(c: CaseRow, name: string, bytes: Buffer) {
    const used = cases.usage(c.id);
    if (used.files >= CASE_MAX_FILES) throw new HttpError(409, `A case holds at most ${CASE_MAX_FILES} files. Remove one first.`);
    if (used.bytes + bytes.length > CASE_MAX_BYTES) throw new HttpError(413, `A case holds at most ${CASE_MAX_BYTES / 1024 / 1024} MB of files.`);
    const room = CASE_MAX_CHARS - used.chars;
    if (room <= 0) throw new HttpError(413, `A case holds at most ${CASE_MAX_CHARS.toLocaleString("en")} characters of text. Remove a file first.`);
    const doc = await extractCaseFile(name, bytes, room);
    if (doc.text.length > room) throw new HttpError(413, `This file would pass the ${CASE_MAX_CHARS.toLocaleString("en")} character limit of the case. Split it or remove another file.`);
    const taken = cases.files(c.id).map((f) => f.filename);
    return cases.addFile(c.id, { filename: uniqueName(doc.filename, taken), type: doc.type, size: bytes.length, text: doc.text });
  }

  function addNote(c: CaseRow, body: Record<string, unknown>) {
    const text = typeof body.text === "string" ? body.text.replace(/\u0000/g, "").trim() : "";
    if (!text) throw new HttpError(400, "Paste some notes first.");
    const used = cases.usage(c.id);
    if (used.files >= CASE_MAX_FILES) throw new HttpError(409, `A case holds at most ${CASE_MAX_FILES} files. Remove one first.`);
    if (used.chars + text.length > CASE_MAX_CHARS) throw new HttpError(413, `A case holds at most ${CASE_MAX_CHARS.toLocaleString("en")} characters of text.`);
    const size = Buffer.byteLength(text);
    if (used.bytes + size > CASE_MAX_BYTES) throw new HttpError(413, "A case holds at most 25 MB of files.");
    const title = safeName(clean(body.title, 80)) || "Pasted notes";
    const taken = cases.files(c.id).map((f) => f.filename);
    return cases.addFile(c.id, { filename: uniqueName(title, taken), type: "note", size, text });
  }

  // ---- context ----

  /** The deal's Twenty notes and the company's people, from the case's own workspace. Names only, no emails. */
  async function crmContext(userId: string, c: CaseRow): Promise<{ sections: BuildInput["context"]; state: "used" | "none" | "unavailable" }> {
    const client = clientOf(userId, c);
    if (!c.use_crm || !client || !c.opportunity_id) return { sections: [], state: "none" };
    try {
      const deal = await client.getDeal(c.opportunity_id);
      const links = await client.noteLinks({ opportunityIds: [deal.id] });
      const noteIds = [...new Set(links.map((l) => l.noteId))];
      const notes = (await client.notesById(noteIds)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, NOTES_PER_CASE);
      // A person working in a space gets the contacts of readable deals only, not everyone at a company two spaces share.
      const people = readablePeople(deal.companyId ? await client.listPeople(deal.companyId) : [], deal.companyId ? await readableCompany(store, client, userId, c.workspace as string, deal.companyId) : null);
      const sections: BuildInput["context"] = [];
      if (notes.length) sections.push({ name: "Twenty notes", text: notes.map((n) => `### ${n.title}${n.createdAt ? ` (${n.createdAt.slice(0, 10)})` : ""}\n${n.markdown.slice(0, 2500)}`).join("\n\n") });
      if (people.length) sections.push({ name: "Twenty people", text: people.slice(0, 60).map((p) => `- ${p.name}${p.jobTitle ? `, ${p.jobTitle}` : ""}`).join("\n") });
      return { sections, state: sections.length ? "used" : "none" };
    } catch {
      return { sections: [], state: "unavailable" };
    }
  }

  /** Earlier Kritt boards on this deal (same seller, same workspace): what is covered and what is still open. */
  function boardsContext(userId: string, c: CaseRow): { sections: BuildInput["context"]; count: number } {
    if (!c.use_boards || !c.workspace || !c.opportunity_id) return { sections: [], count: 0 };
    const boards = store.dealBoards(userId, c.workspace, c.opportunity_id);
    const out = boards.map((b) => {
      const v = deps.view(b.id);
      const covered = v.topics.filter((t) => t.covered).map((t) => t.title);
      const open = v.topics.flatMap((t) => t.checks.filter((k) => k.status !== "have").map((k) => `${t.title}: ${k.label}${k.status === "ask" ? " (to ask)" : ""}`));
      const notes = v.topics.flatMap((t) => t.checks.filter((k) => k.status === "have" && k.note && !k.raw).map((k) => `${k.label}: ${k.note}`)).slice(0, 12);
      const questions = v.topics.filter((t) => !t.covered).flatMap((t) => t.questions).slice(0, 6);
      return [`### ${b.opportunity_name} (${b.created_at.slice(0, 10)})`, `Covered: ${covered.join(", ") || "none"}`, `Open gaps: ${open.join("; ") || "none"}`, ...(notes.length ? [`What is known: ${notes.join("; ")}`] : []), ...(questions.length ? [`Open questions: ${questions.join(" | ")}`] : [])].join("\n");
    });
    return { sections: out.length ? [{ name: "Earlier boards", text: out.join("\n\n") }] : [], count: out.length };
  }

  // ---- build ----

  async function build(userId: string, c: CaseRow, body: Record<string, unknown>) {
    const patch: { use_crm?: boolean; use_boards?: boolean } = {};
    if (typeof body.use_crm === "boolean") patch.use_crm = body.use_crm;
    if (typeof body.use_boards === "boolean") patch.use_boards = body.use_boards;
    if (Object.keys(patch).length) c = cases.update(userId, c.id, patch);
    const files = cases.filesWithText(c.id);
    if (!files.length) throw new HttpError(400, "Add at least one file or paste notes first.");
    if (building.has(c.id)) throw new HttpError(409, "This case is already being built.");
    building.add(c.id);
    try {
      const crmCtx = await crmContext(userId, c);
      const boardCtx = boardsContext(userId, c);
      let out;
      try {
        out = await builder({ language: c.language, title: c.title, company: c.company_name, files: files.map((f) => ({ filename: f.filename, text: f.text })), context: [...crmCtx.sections, ...boardCtx.sections] });
      } catch {
        throw new HttpError(502, "Could not build the case right now. Try again in a moment.");
      }
      cases.saveModel(c.id, out.model, out.by);
      return payload(userId, cases.forOwner(userId, c.id), { context: { crm: crmCtx.state, boards: boardCtx.count } });
    } finally {
      building.delete(c.id);
    }
  }

  function saveEdit(userId: string, c: CaseRow, body: Record<string, unknown>) {
    const base = body.base_version;
    if (typeof base !== "number" || !Number.isInteger(base) || base < 0) throw new HttpError(400, "Send base_version, the version you edited.");
    if (!body.model || typeof body.model !== "object") throw new HttpError(400, "Send the model.");
    const model = normalizeModel(body.model, { trust: true });
    cases.saveModel(c.id, model, "seller", base);
    return payload(userId, cases.forOwner(userId, c.id));
  }

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    readRaw: (req: http.IncomingMessage, limit: number) => Promise<Buffer>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireUser, readJson, readRaw, send } = h;
    const mine = (user: User | null, id: string) => {
      const me = requireUser(user);
      return { me, c: cases.forOwner(me.id, id) };
    };
    on("GET", "/api/cases", async (_req, res, url, _p, user) => {
      const me = requireUser(user);
      const ws = url.searchParams.get("ws") ?? undefined;
      const deal = url.searchParams.get("deal") ?? undefined;
      send(res, 200, { cases: cases.list(me.id, { workspace: ws || undefined, opportunity_id: deal || undefined }).filter((c) => !isDerivedCase(c)).map(summary) });
    });
    on("POST", "/api/cases", async (req, res, _url, _p, user) => {
      const me = requireUser(user);
      const input = await readJson<Record<string, unknown>>(req);
      const inWs = isWorkspace(input.workspace) ? input.workspace : null;
      enforceLane(inWs, "upload_prep");
      if (input.new_deal !== undefined && input.new_deal !== null) enforceLane(inWs, "create_deal");
      const c = await create(me.id, input);
      logCase(me.id, c, "create_case", null, { title: c.title, opportunity_id: c.opportunity_id });
      send(res, 201, payload(me.id, c));
    });
    on("GET", "/api/cases/:id", async (_req, res, _url, p, user) => {
      const { me, c } = mine(user, p.id);
      send(res, 200, payload(me.id, c));
    });
    on("PATCH", "/api/cases/:id", async (req, res, _url, p, user) => {
      const { me, c } = mine(user, p.id);
      enforceLane(c.workspace, "upload_prep");
      const body = await readJson<Record<string, unknown>>(req);
      const patch: Partial<Pick<CaseRow, "title" | "language" | "use_crm" | "use_boards">> = {};
      if (body.title !== undefined) {
        const t = clean(body.title, 120);
        if (t.length < 1) throw new HttpError(400, "Give the case a title.");
        patch.title = t;
      }
      if (body.language !== undefined) {
        if (typeof body.language !== "string" || !isValidBoardLanguage(body.language)) throw new HttpError(400, "Pick a language from the list.");
        patch.language = body.language;
      }
      if (typeof body.use_crm === "boolean") patch.use_crm = body.use_crm;
      if (typeof body.use_boards === "boolean") patch.use_boards = body.use_boards;
      send(res, 200, payload(me.id, cases.update(me.id, c.id, patch)));
    });
    on("POST", "/api/cases/:id/deal", async (req, res, _url, p, user) => {
      const { me, c } = mine(user, p.id);
      try {
        const input = await readJson<Record<string, unknown>>(req);
        enforceLane(isWorkspace(input.workspace) ? input.workspace : c.workspace, input.new_deal !== undefined && input.new_deal !== null ? "create_deal" : "upload_prep");
        send(res, 200, await linkDeal(me.id, c, input));
      } catch (error) {
        if (error instanceof ConfirmError) return send(res, 409, { error: error.message, needs_confirm: true });
        throw error;
      }
    });
    on("DELETE", "/api/cases/:id", async (_req, res, _url, p, user) => {
      const { me, c } = mine(user, p.id);
      enforceLane(c.workspace, "delete_case");
      cases.remove(me.id, c.id);
      logCase(me.id, c, "delete_case", { title: c.title }, null);
      send(res, 200, { deleted: true });
    });
    on("POST", "/api/cases/:id/files", async (req, res, _url, p, user) => {
      const { me, c } = mine(user, p.id);
      enforceLane(c.workspace, "upload_prep");
      const bytes = await readRaw(req, CASE_MAX_BYTES);
      const header = req.headers["x-filename"];
      let name = "";
      if (typeof header === "string" && header) {
        try {
          name = decodeURIComponent(header);
        } catch {
          name = header;
        }
      }
      await addUpload(c, name, bytes);
      logCase(me.id, c, "add_file", null, { size: bytes.length });
      send(res, 201, payload(me.id, cases.forOwner(me.id, c.id)));
    });
    on("POST", "/api/cases/:id/notes", async (req, res, _url, p, user) => {
      const { me, c } = mine(user, p.id);
      enforceLane(c.workspace, "upload_prep");
      const note = await readJson<Record<string, unknown>>(req);
      addNote(c, note);
      logCase(me.id, c, "add_note", null, { chars: typeof note.text === "string" ? note.text.length : 0 });
      send(res, 201, payload(me.id, cases.forOwner(me.id, c.id)));
    });
    on("DELETE", "/api/cases/:id/files/:fid", async (_req, res, _url, p, user) => {
      const { me, c } = mine(user, p.id);
      enforceLane(c.workspace, "delete_file");
      if (!cases.removeFile(c.id, p.fid)) throw new HttpError(404, "File not found");
      logCase(me.id, c, "delete_file", { file_id: p.fid }, null);
      send(res, 200, payload(me.id, cases.forOwner(me.id, c.id)));
    });
    on("POST", "/api/cases/:id/build", async (req, res, _url, p, user) => {
      const { me, c } = mine(user, p.id);
      send(res, 200, await build(me.id, c, await readJson<Record<string, unknown>>(req)));
    });
    on("PUT", "/api/cases/:id/model", async (req, res, _url, p, user) => {
      const { me, c } = mine(user, p.id);
      send(res, 200, saveEdit(me.id, c, await readJson<Record<string, unknown>>(req)));
    });
    on("GET", "/api/cases/:id/model/:version", async (_req, res, _url, p, user) => {
      const { c } = mine(user, p.id);
      const row = cases.model(c.id, Number(p.version));
      if (!row) throw new HttpError(404, "Version not found");
      const model = normalizeModel(row.model, { trust: true });
      send(res, 200, { version: row.version, created_by: row.created_by, created_at: row.created_at, model, gaps: gapsOf(model) });
    });
  }

  return { mount, create, linkDeal, build, addUpload, addNote, crmContext, boardsContext, payload };
}

export type Cases = ReturnType<typeof createCases>;

/**
 * The case checklist read under the pack of the case's deal. The checklist itself is stored in the fixed slots (the AndesSelling checks, each
 * filed under intents); the pack decides which checks, factors and questions the seller sees over them.
 */
function methodView(store: Store, c: CaseRow, model: CaseModel) {
  const choice = store.methods.forDeal(c.workspace ?? null, c.opportunity_id ?? null);
  const slots = Object.fromEntries(model.checklist.map((k) => [k.key, { status: k.status, note: k.note }]));
  const p = projectPack(choice.pack, stationEvidence(slots, ANDESSELLING), c.language ?? "en");
  return { source: choice.source, pack: p.pack, topics: p.topics, factors: p.factors, weakest: p.weakest, say_next: p.say_next, stages: p.stages };
}
