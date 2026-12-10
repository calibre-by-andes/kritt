// Creating a deal in Twenty for a prep case or for Ask Kritt: one validated spec, one write sequence, one "after" shape for the change log.
import { isRecordId, type CompanyRef, type TwentyClient } from "./crm-twenty.ts";
import { HttpError } from "./store.ts";

export type NewDealSpec = { name: string; stage: string; amountMicros: number | null; currency: string | null; closeDate: string | null };
export type CompanySpec = { id: string } | { name: string; domain: string };

export const NEW_STAGES = ["NEW", "SCREENING", "MEETING", "PROPOSAL", "CUSTOMER"];
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** A new deal's fields from request JSON (`close_date` or `closeDate`). Throws 400 with a plain message. */
export function parseNewDeal(raw: unknown): NewDealSpec {
  const d = obj(raw);
  const name = clean(d.name, 200);
  if (name.length < 2) throw new HttpError(400, "Give the new deal a name.");
  const stageRaw = d.stage === undefined || d.stage === "" || d.stage === null ? "SCREENING" : String(d.stage).toUpperCase();
  if (!NEW_STAGES.includes(stageRaw)) throw new HttpError(400, `A new deal starts in one of: ${NEW_STAGES.join(", ")}.`);
  const amount = d.amount === undefined || d.amount === "" || d.amount === null ? null : Number(d.amount);
  if (amount !== null && (!Number.isFinite(amount) || amount <= 0 || amount > 1e12)) throw new HttpError(400, "Amount must be a positive number.");
  const currency = clean(d.currency, 3).toUpperCase();
  if (amount !== null && !/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, "Give the amount a three-letter currency such as USD.");
  const close = clean(d.close_date ?? d.closeDate, 10);
  if (close && !isDay(close)) throw new HttpError(400, "Close date must look like 2026-12-31.");
  return { name, stage: stageRaw, amountMicros: amount === null ? null : Math.round(amount * 1e6), currency: amount === null ? null : currency, closeDate: close || null };
}

/** A company given by id, or by name (and optional domain) for a find-or-create. */
export function parseCompany(raw: { company_id?: unknown; new_company?: unknown; company_name?: unknown; domain?: unknown }): CompanySpec {
  if (raw.company_id !== undefined && raw.company_id !== null && raw.company_id !== "") {
    if (!isRecordId(raw.company_id)) throw new HttpError(400, "Pick a company from the list.");
    return { id: raw.company_id };
  }
  const n = obj(raw.new_company);
  const name = clean(n.name ?? raw.company_name, 200);
  if (name.length < 2) throw new HttpError(400, "Pick a company or give a name for a new one.");
  return { name, domain: clean(n.domain ?? raw.domain, 200) };
}

/** The company the spec points at. Existing ones are read (404 if gone); a named one is matched exactly first, and only created when nothing matches. */
export type CompanyGuard = { held: boolean; /** May this caller use this existing company? True only when a deal in a space they can read already points to it. */ allowed: (companyId: string) => Promise<boolean> };

export async function resolveCompany(client: TwentyClient, spec: CompanySpec, create: boolean, guard?: CompanyGuard): Promise<{ company: CompanyRef | null; created: boolean }> {
  if ("id" in spec) {
    if (guard?.held && !(await guard.allowed(spec.id))) throw new HttpError(404, "Company not found");
    return { company: await client.getCompany(spec.id), created: false };
  }
  // A person working in a space (or a bot bound to one) never matches a name to an existing company: that would attach someone else's
  // company, with its people, emails and notes, to their deal. A new company record is made instead. A duplicate name can exist; the owner merges it in Twenty.
  if (guard?.held) return create ? { company: await client.createCompany(spec.name, spec.domain), created: true } : { company: null, created: false };
  const found = await client.findCompany(spec.name, spec.domain);
  if (found) return { company: found, created: false };
  if (!create) return { company: null, created: false };
  return { company: await client.createCompany(spec.name, spec.domain), created: true };
}

/** Creates the deal, then sets the stage, amount and close date Twenty does not take on create. */
export async function makeDeal(client: TwentyClient, companyId: string, d: NewDealSpec) {
  const opp = await client.createOpportunity(companyId, d.name);
  const patch: { stage?: string; amountMicros?: number; currencyCode?: string; closeDate?: string } = {};
  if (d.stage !== "NEW") patch.stage = d.stage;
  if (d.amountMicros !== null && d.currency) Object.assign(patch, { amountMicros: d.amountMicros, currencyCode: d.currency });
  if (d.closeDate) patch.closeDate = d.closeDate;
  if (Object.keys(patch).length) {
    try {
      await client.updateOpportunity(opp.id, patch);
    } catch (error) {
      // Do not leave a half-made deal behind: it was created a moment ago and nothing points to it yet.
      await client.deleteOpportunity(opp.id).catch(() => undefined);
      throw error;
    }
  }
  return opp;
}

/** What the change log keeps about a created deal. Undo reads company_created and company_id from here. */
export const createdAfter = (d: NewDealSpec, dealId: string, company: CompanyRef, companyCreated: boolean) => ({ deal_id: dealId, name: d.name, stage: d.stage, amount_micros: d.amountMicros, currency: d.currency, close_date: d.closeDate, company_id: company.id, company_name: company.name, company_created: companyCreated });

export const summaryOf = (d: NewDealSpec) =>
  [d.stage, d.amountMicros && d.currency ? `${new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(d.amountMicros / 1e6).replace(/,/g, " ")} ${d.currency}` : "", d.closeDate ? `closes ${d.closeDate}` : ""].filter(Boolean).join(" · ");
