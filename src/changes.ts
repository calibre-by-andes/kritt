// The change log: every write the agent makes, and the UI's stage and next-step writes, is recorded here with its before and after.
// Undo writes the "before" back, only for the person who made the change or the owner, for 30 days, and says so (409) when the
// record has changed since. Twenty stays the record; the log only remembers what Kritt itself wrote.
import { randomUUID } from "node:crypto";
import { currentActor } from "./actor.ts";
import { TwentyError, type DealPatch, type DealRef, type TwentyClient, type Workspace, isWorkspace } from "./crm-twenty.ts";
import { HttpError, type Store } from "./store.ts";

export const UNDO_DAYS = 30;
/** Writes to a prep case that are logged for the record but cannot be undone from the log. */
const CASE_FILE_OPS = new Set(["create_case", "add_file", "add_note", "delete_file", "delete_case", "set_owner", "case_note_add", "case_note_delete", "case_attendee_add", "case_attendee_edit", "case_attendee_remove", "case_attendee_move"]);
export type ChangeSource = "ask" | "ui" | "bot" | "service";
export type ChangeRecordType = "deal" | "board" | "note" | "company" | "case" | "postit" | "bot" | "shelf" | "person" | "salesforce";

export type ChangeRow = {
  id: string;
  user_id: string;
  workspace: string;
  record_type: ChangeRecordType;
  record_id: string;
  op: string;
  before: unknown;
  after: unknown;
  source: ChangeSource;
  /** The bot that made the change, when the source is a bot. */
  bot_id: string | null;
  request_id: string | null;
  created_at: string;
  undone_at: string | null;
};
export type ChangeInput = Omit<ChangeRow, "id" | "created_at" | "undone_at" | "request_id" | "bot_id"> & { request_id?: string | null; bot_id?: string | null };

type Raw = { id: string; user_id: string; workspace: string; record_type: string; record_id: string; op: string; before_json: string; after_json: string; source: string; bot_id: string | null; request_id: string | null; created_at: string; undone_at: string | null };
const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const fromRaw = (r: Raw): ChangeRow => ({ id: r.id, user_id: r.user_id, workspace: r.workspace, record_type: r.record_type as ChangeRecordType, record_id: r.record_id, op: r.op, before: parse(r.before_json), after: parse(r.after_json), source: r.source as ChangeSource, bot_id: r.bot_id ?? null, request_id: r.request_id, created_at: r.created_at, undone_at: r.undone_at });

/** The fields of a deal that one patch touches, read from the deal as it is now. */
export function dealFields(deal: DealRef, keys: (keyof DealPatch)[]): DealPatch {
  const have: Record<keyof DealPatch, unknown> = {
    name: deal.name,
    stage: deal.stage,
    amountMicros: deal.amountMicros,
    currencyCode: deal.currency,
    closeDate: deal.closeDate,
    nextStep: deal.nextStep,
    nextStepDate: deal.nextStepDate,
    pointOfContactId: deal.pointOfContactId,
  };
  return Object.fromEntries(keys.map((k) => [k, have[k] ?? null])) as DealPatch;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export type ChangeDeps = {
  undoSalesforce?: (userId: string, proposalId: string) => Promise<ChangeRow>;
  store: Store;
  /** The Twenty client for one user and workspace, or null when that workspace is not switched on for them. */
  clientFor: (userId: string, ws: Workspace) => TwentyClient | null;
  forget: (ws: Workspace) => void;
  isOwner: (userId: string) => boolean;
  now?: () => number;
};

export function createChanges(deps: ChangeDeps) {
  const { store } = deps;
  const now = deps.now ?? Date.now;

  function log(input: ChangeInput): ChangeRow {
    // A write made with a bot token is the bot's, whatever route it came through.
    const actor = currentActor();
    const row: ChangeRow = { ...input, source: actor ? "bot" : input.source, bot_id: actor?.bot_id ?? input.bot_id ?? null, request_id: input.request_id ?? null, id: randomUUID(), created_at: new Date(now()).toISOString(), undone_at: null };
    store
      .prepare("INSERT INTO change_log (id, user_id, workspace, record_type, record_id, op, before_json, after_json, source, request_id, created_at, bot_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.id, row.user_id, row.workspace, row.record_type, row.record_id, row.op, JSON.stringify(row.before ?? null), JSON.stringify(row.after ?? null), row.source, row.request_id, row.created_at, row.bot_id);
    // A deal a bot creates is owned by that bot.
    if (actor && row.op === "create_deal" && row.record_type === "deal") store.bots.setOwner("deal", `${row.workspace}:${row.record_id}`, actor.bot_id, row.user_id);
    return row;
  }

  const get = (id: string): ChangeRow | null => {
    const r = store.prepare("SELECT * FROM change_log WHERE id = ?").get(id) as Raw | undefined;
    return r ? fromRaw(r) : null;
  };

  function list(opts: { limit?: number; userId?: string; /** Only rows of these workspaces (a partner reads the log of their workspace). */ workspaces?: string[]; /** Keep only rows whose author passes this test (a held caller sees no private rows of someone outside spaces). */ author?: (userId: string) => boolean } = {}): ChangeRow[] {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
    if (opts.workspaces) {
      if (!opts.workspaces.length) return [];
      const q = opts.workspaces.map(() => "?").join(",");
      const all = store.prepare(`SELECT * FROM change_log WHERE workspace IN (${q}) ORDER BY created_at DESC, rowid DESC${opts.author ? "" : " LIMIT ?"}`).all(...opts.workspaces, ...(opts.author ? [] : [limit])) as Raw[];
      if (!opts.author) return all.map(fromRaw);
      const ok = new Map<string, boolean>();
      const keep = (uid: string) => ok.get(uid) ?? (ok.set(uid, opts.author!(uid)), ok.get(uid)!);
      return all.filter((r) => keep(r.user_id)).slice(0, limit).map(fromRaw);
    }
    const rows = (opts.userId
      ? store.prepare("SELECT * FROM change_log WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(opts.userId, limit)
      : store.prepare("SELECT * FROM change_log ORDER BY created_at DESC, rowid DESC LIMIT ?").all(limit)) as Raw[];
    return rows.map(fromRaw);
  }

  /** The deal fields a logged change touched, as they are in Twenty now. */
  async function dealNow(client: TwentyClient, row: ChangeRow) {
    return client.getDeal(row.record_id);
  }

  /** Why a deal Kritt created can no longer be removed: what has been attached to it since. Empty means it is still bare. */
  async function dealAttachments(client: TwentyClient, ws: string, id: string): Promise<string[]> {
    const out: string[] = [];
    const notes = (await client.noteLinks({ opportunityIds: [id] })).length;
    const boards = (store.prepare("SELECT COUNT(*) AS n FROM boards WHERE crm_workspace = ? AND crm_opportunity_id = ?").get(ws, id) as { n: number }).n;
    const cases = store.cases.countOnDeal(ws, id);
    const deal = await client.getDeal(id);
    if (notes) out.push(`${notes} note${notes === 1 ? "" : "s"}`);
    if (boards) out.push(`${boards} board${boards === 1 ? "" : "s"}`);
    if (cases) out.push(`${cases} prep case${cases === 1 ? "" : "s"}`);
    if (deal.pointOfContactId) out.push("a linked contact");
    return out;
  }

  async function companyAttachments(client: TwentyClient, id: string): Promise<string[]> {
    const out: string[] = [];
    const deals = (await client.listOpportunities(id)).length;
    const people = (await client.listPeople(id)).length;
    const notes = (await client.noteLinks({ companyIds: [id] })).length;
    if (deals) out.push(`${deals} deal${deals === 1 ? "" : "s"}`);
    if (people) out.push(`${people} ${people === 1 ? "person" : "people"}`);
    if (notes) out.push(`${notes} note${notes === 1 ? "" : "s"}`);
    return out;
  }

  async function personAttachments(client: TwentyClient, id: string): Promise<string[]> {
    const out: string[] = [];
    const deals = await client.countDealsOfContact(id);
    const notes = (await client.noteLinks({ personIds: [id] })).length;
    if (deals) out.push(`${deals} deal${deals === 1 ? "" : "s"}`);
    if (notes) out.push(`${notes} note${notes === 1 ? "" : "s"}`);
    return out;
  }

  /** A new record is removed only while it is still empty. Never forced: deleting data that others added is not an undo. */
  async function undoCreate(client: TwentyClient, row: ChangeRow, ws: string) {
    const after = (row.after ?? {}) as Record<string, unknown>;
    if (row.record_type === "company") {
      const left = await companyAttachments(client, row.record_id);
      if (left.length) throw new HttpError(409, `This company now has ${left.join(", ")}, so Kritt will not remove it. Delete it in Twenty if you want it gone.`);
      await client.deleteCompany(row.record_id);
      return;
    }
    const left = await dealAttachments(client, ws, row.record_id);
    if (left.length) throw new HttpError(409, `This deal now has ${left.join(", ")}, so Kritt will not remove it. Undo the link first, or delete the deal in Twenty.`);
    await client.deleteOpportunity(row.record_id);
    // A company created in the same step goes with it, but only if it is still empty. Otherwise it stays.
    const companyId = typeof after.company_id === "string" ? after.company_id : "";
    if (after.company_created === true && companyId) {
      try {
        if (!(await companyAttachments(client, companyId)).length) await client.deleteCompany(companyId);
      } catch {
        /* the deal is gone; a company left behind is harmless */
      }
    }
  }

  /**
   * Put the "before" back. Throws 404 (not yours, unknown, or the workspace is off), 410 (older than 30 days), 409 (already undone, or the
   * record changed since; pass force to overwrite). Returns the log row of the undo itself.
   */
  async function undo(me: { id: string; via?: string }, id: string, force = false): Promise<{ undone: ChangeRow; entry: ChangeRow }> {
    const row = get(id);
    if (!row || (row.user_id !== me.id && !deps.isOwner(me.id))) throw new HttpError(404, "Change not found.");
    // A bot may take back only what its own bot did.
    const actor = currentActor();
    if (actor && row.bot_id !== actor.bot_id) throw new HttpError(403, "A bot may undo only its own changes.");
    if (row.undone_at) throw new HttpError(409, "That change was already undone.");
    if (now() - Date.parse(row.created_at) > UNDO_DAYS * 86_400_000) throw new HttpError(410, `Changes can be undone for ${UNDO_DAYS} days.`);
    // A workspace owner or token cannot stand in for the seller. There is no force override.
    if (row.record_type === "salesforce") {
      if (!deps.undoSalesforce || actor || row.user_id !== me.id || me.via !== "session" || row.op.startsWith("undo:")) throw new HttpError(404, "Change not found.");
      const entry = await deps.undoSalesforce(me.id, row.record_id);
      return { undone: get(row.id)!, entry };
    }
    if (!isWorkspace(row.workspace)) throw new HttpError(404, "Change not found.");
    // Post-its, new prep cases, files and notes added to a case are not something Kritt can take back for you.
    if (row.record_type === "postit" || row.record_type === "shelf" || row.op === "set_owner" || row.op === "escalation_postit" || row.op === "report_activity" || (row.record_type === "case" && CASE_FILE_OPS.has(row.op))) throw new HttpError(409, "This kind of change cannot be undone here. Tick off the post-it or remove the case file yourself.");
    const ws = row.workspace;
    const client = deps.clientFor(me.id, ws);
    if (!client) throw new HttpError(404, "That CRM workspace is not switched on.");
    const before = (row.before ?? {}) as Record<string, unknown>;
    const after = (row.after ?? {}) as Record<string, unknown>;
    try {
      if (row.op === "delete_deal") {
        throw new HttpError(409, "A deleted deal is in Twenty's trash. Restore it there.");
      } else if (row.op === "create_person") {
        // A person Kritt added goes to Twenty's trash, where it can be restored, but only while nothing is attached to them.
        const left = await personAttachments(client, row.record_id);
        if (left.length) throw new HttpError(409, `This person now has ${left.join(", ")}, so Kritt will not remove them. Delete them in Twenty if you want them gone.`);
        await client.deletePerson(row.record_id);
      } else if (row.op === "create_deal" || row.op === "create_company") {
        await undoCreate(client, row, ws);
      } else if (row.record_type === "case") {
        const c = store.cases.forOwner(row.user_id, row.record_id);
        const current = { workspace: c.workspace, company_id: c.company_id, opportunity_id: c.opportunity_id };
        const was = { workspace: after.workspace ?? null, company_id: after.company_id ?? null, opportunity_id: after.opportunity_id ?? null };
        if (!force && !same(current, was)) throw new HttpError(409, "This case's deal link changed after Kritt wrote it. Undo anyway?");
        store.cases.setLink(c.id, { workspace: (before.workspace as string) ?? null, company_id: (before.company_id as string) ?? null, opportunity_id: (before.opportunity_id as string) ?? null, company_name: (before.company_name as string) ?? c.company_name });
      } else if (row.record_type === "deal") {
        const keys = Object.keys(after) as (keyof DealPatch)[];
        const current = dealFields(await dealNow(client, row), keys);
        if (!force && !same(current, after)) throw new HttpError(409, "This deal changed after Kritt wrote it. Undo anyway?");
        const patch = { ...before } as DealPatch;
        if (patch.stage === null) delete patch.stage;
        await client.updateOpportunity(row.record_id, patch);
      } else if (row.record_type === "board") {
        const board = store.boardFor(row.user_id, row.record_id);
        const current = { workspace: board.crm_workspace, company_id: board.crm_company_id, opportunity_id: board.crm_opportunity_id };
        if (!force && !same(current, after)) throw new HttpError(409, "This board's deal link changed after Kritt wrote it. Undo anyway?");
        store.setCrmLink(row.record_id, { workspace: (before.workspace as string) ?? null, company_id: (before.company_id as string) ?? null, opportunity_id: (before.opportunity_id as string) ?? null });
      } else {
        // A note Kritt added: removing it is the only way back. The note was created by this change, so nothing else is lost.
        await client.deleteNote(row.record_id);
      }
    } catch (error) {
      if (error instanceof TwentyError) throw new HttpError(error.status === 404 ? 404 : 502, error.status === 0 ? "Twenty did not answer. Try again in a moment." : error.message);
      throw error;
    }
    const at = new Date(now()).toISOString();
    store.prepare("UPDATE change_log SET undone_at = ? WHERE id = ?").run(at, row.id);
    deps.forget(ws);
    const entry = log({ user_id: me.id, workspace: row.workspace, record_type: row.record_type, record_id: row.record_id, op: `undo:${row.op}`, before: row.after, after: row.before, source: "ui", bot_id: null, request_id: row.request_id });
    return { undone: { ...row, undone_at: at }, entry };
  }

  return { log, get, list, undo };
}
export type Changes = ReturnType<typeof createChanges>;
