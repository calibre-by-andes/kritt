// The change operations Ask Kritt can propose. resolveOp() checks one operation against the live record and describes it
// (before and after) without writing anything. A card's write() is called only by the Apply endpoint, and it logs through the change log.
// There is no delete operation. Unlinking, the Lost stage and a new note are the furthest it goes. New companies and deals can be
// created; Undo removes one only while it is still empty (see changes.ts).
import { BOARD_STAGES, isCalendarDay } from "./deals.ts";
import { dealFields, type ChangeRecordType } from "./changes.ts";
import { isRecordId, isStage, normName, parseAmount, type DealPatch, type DealRef, type PersonRow, type TwentyClient } from "./crm-twenty.ts";
import { createdAfter, makeDeal, parseCompany, parseNewDeal, resolveCompany, summaryOf } from "./deal-create.ts";
import { HttpError, type Store } from "./store.ts";

export const OP_NAMES = ["set_stage", "set_amount", "set_close_date", "set_next_step", "link_person_to_deal", "unlink_person_from_deal", "link_board_to_deal", "add_note", "create_company", "create_deal", "link_case_to_deal"] as const;
export type OpName = (typeof OP_NAMES)[number];
export type AskOp = { op: OpName; deal_id?: string; stage?: string; amount?: number | string; currency?: string; date?: string; text?: string; person_id?: string; board_id?: string; title?: string; name?: string; company_id?: string; company_name?: string; domain?: string; case_id?: string; workspace?: string };

export type Card = { i: number; op: OpName; record_type: ChangeRecordType; record_id: string; record: string; field: string; before: string; after: string; editable: boolean };
export type Written = { record_type: ChangeRecordType; record_id: string; before: unknown; after: unknown };
export type Resolved = { card: Omit<Card, "i">; touch: string; write: () => Promise<Written> };

export type OpCtx = { userId: string; ws: string; client: TwentyClient; store: Store; twenty: <T>(work: () => Promise<T>) => Promise<T> };

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const money = (micros: number | null, cur: string | null) => (micros && cur ? `${new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(micros / 1e6).replace(/,/g, " ")} ${cur}` : "none");
const EDITABLE = new Set<OpName>(["set_stage", "set_amount", "set_close_date", "set_next_step", "add_note"]);

/** The seller changed the "after" value on a card. Only the single-value operations can be edited. */
export function withEdit(op: AskOp, value: string): AskOp {
  const v = value.trim();
  if (!v) throw new HttpError(400, "An edited value cannot be empty.");
  if (op.op === "set_stage") return { ...op, stage: v.toUpperCase() };
  if (op.op === "set_amount") {
    const parsed = parseAmount(v);
    if (!parsed) throw new HttpError(400, "Write the amount with its currency, for example 250000 NOK.");
    return { ...op, amount: parsed.amountMicros / 1e6, currency: parsed.currencyCode };
  }
  if (op.op === "set_close_date") return { ...op, date: v };
  if (op.op === "set_next_step") return { ...op, text: v };
  if (op.op === "add_note") return { ...op, text: v };
  throw new HttpError(400, "This change cannot be edited. Dismiss it and ask again.");
}

async function dealOf(ctx: OpCtx, id: unknown): Promise<DealRef> {
  if (!isRecordId(id)) throw new HttpError(400, "deal_id must be the id of a deal (a UUID from list_deals or get_deal).");
  // The space of the DEAL decides, for a person held to the wall (a partner included): a deal outside what they may write is not found.
  ctx.store.spaces.assertDeal(ctx.userId, ctx.ws, id, "write");
  return ctx.twenty(() => ctx.client.getDeal(id));
}

async function peopleAt(ctx: OpCtx, deal: DealRef): Promise<PersonRow[]> {
  return deal.companyId ? ctx.twenty(() => ctx.client.listPeople(deal.companyId as string)) : [];
}

const noNew = (what: string, name: string) => new HttpError(409, `${what} named "${name}" already exists. Use its id instead of creating another.`);

/** The create operations and the case link: they have no existing deal to read first. */
async function resolveCreate(ctx: OpCtx, o: AskOp): Promise<Resolved | null> {
  if (o.op !== "create_company" && o.op !== "create_deal" && o.op !== "link_case_to_deal") return null;
  if (o.workspace !== undefined && o.workspace !== ctx.ws) throw new HttpError(409, `Ask Kritt works in the ${ctx.ws} workspace at a time. Switch workspace, then ask again.`);
  if (o.op === "create_company") {
    const name = text(o.name ?? o.company_name, 200);
    if (name.length < 2) throw new HttpError(400, "name is the company name.");
    const domain = text(o.domain, 200);
    const found = await ctx.twenty(() => ctx.client.findCompany(name, domain));
    if (found) throw noNew("A company", found.name);
    return {
      card: { op: "create_company", record_type: "company", record_id: `new:${normName(name)}`, record: name, field: "New company", before: "none", after: domain ? `${name} (${domain})` : name, editable: false },
      touch: `company:new:${normName(name)}`,
      write: async () => {
        if (await ctx.twenty(() => ctx.client.findCompany(name, domain))) throw noNew("A company", name);
        const made = await ctx.twenty(() => ctx.client.createCompany(name, domain));
        return { record_type: "company", record_id: made.id, before: null, after: { name: made.name || name, domain: domain || null } };
      },
    };
  }
  if (o.op === "create_deal") {
    const spec = parseNewDeal({ name: o.name ?? o.title, stage: o.stage, amount: o.amount, currency: o.currency, close_date: o.date });
    const company = parseCompany({ company_id: o.company_id, company_name: o.company_name, domain: o.domain });
    const found = (await ctx.twenty(() => resolveCompany(ctx.client, company, false))).company;
    const twinOf = async (companyId: string) => (await ctx.twenty(() => ctx.client.listOpportunities(companyId))).find((d) => normName(d.name) === normName(spec.name));
    if (found) {
      const twin = await twinOf(found.id);
      if (twin) throw noNew("A deal", twin.name);
    }
    const companyName = found?.name ?? ("name" in company ? company.name : "");
    const key = `${found?.id ?? normName(companyName)}:${normName(spec.name)}`;
    return {
      card: { op: "create_deal", record_type: "deal", record_id: `new:${key}`, record: companyName, field: found ? "New deal" : "New company and deal", before: "none", after: `${spec.name} · ${summaryOf(spec)}`, editable: false },
      touch: `deal:new:${key}`,
      write: async () => {
        const { company: co, created } = await ctx.twenty(() => resolveCompany(ctx.client, company, true));
        if (!co) throw new HttpError(400, "Pick a company or give a name for a new one.");
        if (!created) {
          const twin = await twinOf(co.id);
          if (twin) throw noNew("A deal", twin.name);
        }
        const opp = await ctx.twenty(() => makeDeal(ctx.client, co.id, spec));
        return { record_type: "deal", record_id: opp.id, before: null, after: createdAfter(spec, opp.id, co, created) };
      },
    };
  }
  // link_case_to_deal
  const c = ctx.store.cases.forOwner(ctx.userId, text(o.case_id, 64));
  const d = await dealOf(ctx, o.deal_id);
  if (c.workspace && c.workspace !== ctx.ws) throw new HttpError(409, "That case belongs to the other workspace.");
  if (c.opportunity_id === d.id) throw new HttpError(400, "That case is already linked to this deal.");
  const companyName = d.companyId ? ((await ctx.twenty(() => ctx.client.companyNames([d.companyId as string]))).get(d.companyId)?.name ?? "") : "";
  const before = { workspace: c.workspace, company_id: c.company_id, opportunity_id: c.opportunity_id, company_name: c.company_name };
  const after = { workspace: ctx.ws, company_id: d.companyId, opportunity_id: d.id, company_name: companyName || c.company_name };
  return {
    card: { op: "link_case_to_deal", record_type: "case", record_id: c.id, record: c.title, field: "Deal", before: c.opportunity_id ? "another deal (replaced)" : "no deal", after: d.name, editable: false },
    touch: `case:${c.id}`,
    write: async () => {
      ctx.store.cases.setLink(c.id, after);
      return { record_type: "case", record_id: c.id, before, after };
    },
  };
}

export async function resolveOp(ctx: OpCtx, raw: unknown): Promise<Resolved> {
  const o = (raw && typeof raw === "object" ? raw : {}) as AskOp;
  if (!OP_NAMES.includes(o.op)) throw new HttpError(400, `Unknown operation. Use one of: ${OP_NAMES.join(", ")}.`);
  const created = await resolveCreate(ctx, o);
  if (created) return created;
  const deal = await dealOf(ctx, o.deal_id);
  const patchOp = (op: OpName, field: string, patch: DealPatch, before: string, after: string): Resolved => {
    const d = deal as DealRef;
    const keys = Object.keys(patch) as (keyof DealPatch)[];
    return {
      card: { op, record_type: "deal", record_id: d.id, record: d.name, field, before, after, editable: EDITABLE.has(op) },
      touch: `deal:${d.id}`,
      write: async () => {
        const fresh = await ctx.twenty(() => ctx.client.getDeal(d.id));
        await ctx.twenty(() => ctx.client.updateOpportunity(d.id, patch));
        return { record_type: "deal", record_id: d.id, before: dealFields(fresh, keys), after: patch };
      },
    };
  };

  switch (o.op) {
    case "set_stage": {
      const d = deal as DealRef;
      if (!isStage(o.stage)) throw new HttpError(400, `stage must be an upper-case Twenty stage such as ${BOARD_STAGES.join(", ")} or LOST.`);
      if (d.stage === o.stage) throw new HttpError(400, `The deal is already in ${o.stage}.`);
      return patchOp("set_stage", "Stage", { stage: o.stage }, d.stage ?? "none", o.stage);
    }
    case "set_amount": {
      const d = deal as DealRef;
      let amount = typeof o.amount === "number" ? o.amount : NaN;
      let currency = text(o.currency, 3).toUpperCase() || d.currency || "";
      if (typeof o.amount === "string") {
        const parsed = parseAmount(o.amount);
        if (parsed) {
          amount = parsed.amountMicros / 1e6;
          currency = parsed.currencyCode;
        } else amount = Number(o.amount.replace(/[\s,]/g, ""));
      }
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1e12) throw new HttpError(400, "amount must be a positive number.");
      if (!/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, "The deal has no currency yet. Pass a three-letter currency such as NOK.");
      const micros = Math.round(amount * 1e6);
      if (micros === d.amountMicros && currency === d.currency) throw new HttpError(400, "The deal already has that amount.");
      return patchOp("set_amount", "Amount", { amountMicros: micros, currencyCode: currency }, money(d.amountMicros, d.currency), money(micros, currency));
    }
    case "set_close_date": {
      const d = deal as DealRef;
      if (!isCalendarDay(o.date)) throw new HttpError(400, "date must be a real day, YYYY-MM-DD.");
      if (d.closeDate === o.date) throw new HttpError(400, "The deal already has that close date.");
      return patchOp("set_close_date", "Close date", { closeDate: o.date }, d.closeDate ?? "none", o.date);
    }
    case "set_next_step": {
      const d = deal as DealRef;
      const step = text(o.text, 400);
      if (!step) throw new HttpError(400, "text is the next step, in a few words.");
      if (o.date !== undefined && o.date !== "" && !isCalendarDay(o.date)) throw new HttpError(400, "date must be a real day, YYYY-MM-DD.");
      const patch: DealPatch = o.date ? { nextStep: step, nextStepDate: o.date } : { nextStep: step };
      const show = (t: string | null, day: string | null) => (t ? `${t}${day ? ` (${day})` : ""}` : "none");
      return patchOp("set_next_step", "Next step", patch, show(d.nextStep, d.nextStepDate), show(step, o.date || d.nextStepDate));
    }
    case "link_person_to_deal":
    case "unlink_person_from_deal": {
      const d = deal as DealRef;
      if (!isRecordId(o.person_id)) throw new HttpError(400, "person_id must be the id of a person (from get_deal or search_people).");
      const people = await peopleAt(ctx, d);
      const nameOf = (id: string | null) => (id ? (people.find((p) => p.id === id)?.name ?? "another contact") : "none");
      if (o.op === "link_person_to_deal") {
        if (!people.some((p) => p.id === o.person_id)) throw new HttpError(409, "That person is not at this deal's company. Add them in Twenty first.");
        if (d.pointOfContactId === o.person_id) throw new HttpError(400, "That person is already the linked contact.");
        return patchOp("link_person_to_deal", "Contact", { pointOfContactId: o.person_id }, nameOf(d.pointOfContactId), nameOf(o.person_id));
      }
      if (d.pointOfContactId !== o.person_id) throw new HttpError(409, "That person is not the linked contact on this deal, so there is nothing to unlink.");
      return patchOp("unlink_person_from_deal", "Contact", { pointOfContactId: null }, nameOf(o.person_id), "none");
    }
    case "link_board_to_deal": {
      const d = deal as DealRef;
      const board = ctx.store.boardFor(ctx.userId, text(o.board_id, 64));
      if (board.crm_workspace && board.crm_workspace !== ctx.ws) throw new HttpError(409, "That board belongs to the other workspace.");
      if (!d.companyId) throw new HttpError(409, "This deal has no company in Twenty. Link a company there first.");
      if (board.crm_opportunity_id === d.id) throw new HttpError(400, "That board is already on this deal.");
      const before = { workspace: board.crm_workspace, company_id: board.crm_company_id, opportunity_id: board.crm_opportunity_id };
      const after = { workspace: ctx.ws, company_id: d.companyId, opportunity_id: d.id };
      return {
        card: { op: "link_board_to_deal", record_type: "board", record_id: board.id, record: board.opportunity_name, field: "Deal", before: before.opportunity_id ? "another deal" : "no deal", after: d.name, editable: false },
        touch: `board:${board.id}`,
        write: async () => {
          ctx.store.setCrmLink(board.id, after);
          return { record_type: "board", record_id: board.id, before, after };
        },
      };
    }
    case "add_note": {
      const d = deal as DealRef;
      const body = typeof o.text === "string" ? o.text.trim().slice(0, 4000) : "";
      if (!body) throw new HttpError(400, "text is the note.");
      const title = text(o.title, 120) || "Kritt note";
      return {
        card: { op: "add_note", record_type: "note", record_id: d.id, record: d.name, field: "New note", before: "none", after: `${title}: ${body.length > 160 ? `${body.slice(0, 159)}…` : body}`, editable: true },
        touch: `deal:${d.id}`,
        write: async () => {
          const id = await ctx.twenty(() => ctx.client.createNote(title, body));
          await ctx.twenty(() => ctx.client.ensureNoteTargets(id, { companyId: d.companyId, opportunityId: d.id }));
          return { record_type: "note", record_id: id, before: null, after: { title, deal_id: d.id } };
        },
      };
    }
    default:
      throw new HttpError(400, `Unknown operation. Use one of: ${OP_NAMES.join(", ")}.`);
  }
}
