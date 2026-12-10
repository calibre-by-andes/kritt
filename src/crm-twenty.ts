// Small typed client for Twenty's REST API (docs: docs.twenty.com/developers/extend/api, twentyhq/twenty).
// One client per workspace. It is built from that workspace's URL and key only, so it cannot reach the other workspace:
// Two workspaces never mix. The key lives in the closure and is never logged or returned.
//
// API shapes used. Checked against live Twenty v2.58.2 on 2026-11-15 (see docs/TWENTY-CRM-SPEC.md):
//   GET    /rest/<objects>?filter=<field>[<cmp>]:<value>&limit=&order_by=&starting_after=   -> { data: { <objects>: [...] }, totalCount, pageInfo }
//          limit max 200 (default 60). Quoted and bare filter values both work; quotes stay for safety. id[in]:["a","b"].
//   GET    /rest/<objects>/<id>       -> { data: { <object>: {...} } }
//   POST   /rest/<objects>            -> 201 { data: { create<Object>: {...} } }
//   PATCH  /rest/<objects>/<id>       -> { data: { update<Object>: {...} } }
//   DELETE /rest/<objects>/<id>       -> { data: { delete<Object>: { id } } }, permanent unless ?soft_delete=true
//   Opportunity stage enum: NEW, SCREENING, MEETING, PROPOSAL, CUSTOMER, LOST, and WON (added 2026-11-16 through the metadata API in both workspaces; any other value is a 400 with messages[]). Opportunity fields nextStep (text) and nextStepDate (date) exist in both workspaces.
//   Notes: bodyV2 { markdown } is accepted without blocknote; Twenty derives tiptap. Note links: noteTargets { noteId, targetCompanyId | targetOpportunityId | targetPersonId }.
//   Company domainName.primaryLinkUrl comes back without its scheme. Record URL in the app: <base>/object/<object>/<id>.
//   Auth:  Authorization: Bearer <api key>
import type { AppConfig } from "./config.ts";
import { backoffMs, createThrottle, type Clock } from "./throttle.ts";

// Which workspaces exist is configuration (src/workspaces.ts); re-exported here for the modules that already import it from the client.
export { WORKSPACES, isWorkspace, type Workspace } from "./workspaces.ts";
import { WORKSPACES, type Workspace } from "./workspaces.ts";

export class TwentyError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "TwentyError";
  }
}

export type CompanyRef = { id: string; name: string; domain: string | null };
export type OpportunityRef = { id: string; name: string; stage: string | null; amount: string | null; closeDate: string | null };
export type PersonRef = { id: string; created: boolean; warnings?: string[] };
const CITY_WARNING = "city not saved: this workspace has no city field";
/** Workspaces (by url and key) whose person object has no `city` field, learned from Twenty's own 400 so the next create skips the failed try. */
const noCityWorkspaces = new Map<string, number>();
const NO_CITY_TTL_MS = 10 * 60_000;
/** Forget what was learned about missing person fields (tests, and a workspace that adds the field). */
export const forgetPersonFields = (): void => noCityWorkspaces.clear();
/** A deal as the board shows it: every field the board needs, nothing else. */
export type DealRef = { id: string; name: string; stage: string | null; amountMicros: number | null; currency: string | null; closeDate: string | null; companyId: string | null; pointOfContactId: string | null; ownerId: string | null; nextStep: string | null; nextStepDate: string | null; createdAt: string; updatedAt: string };
export type PersonRow = { id: string; name: string; jobTitle: string; email: string | null; /** The LinkedIn address Twenty already stores for the person (linkedinLink.primaryLinkUrl). Present only when Twenty holds one; Kritt never looks one up. */ linkedin?: string };
/** A person with the company they belong to, for lookups across the whole workspace. */
export type PersonFull = PersonRow & { companyId: string | null };
/** What one paged read of a list returns at most (pageAll: 10 pages of 200). */
export const PAGED_READ_MAX = 2000;
export type NoteFull = { id: string; title: string; createdAt: string; markdown: string };
/** One link from a note to a record. Exactly one of the three ids is set. */
export type NoteLink = { noteId: string; opportunityId: string | null; companyId: string | null; personId: string | null };
export type NoteRef = { id: string; title: string; excerpt: string; createdAt: string };
/** One logged call: what ran, never what it carried. */
export type CallLog = { method: string; object: string; ids: string[]; ok: boolean; status: number };
export type DealPatch = { name?: string; stage?: string; amountMicros?: number | null; currencyCode?: string | null; closeDate?: string | null; nextStep?: string | null; nextStepDate?: string | null; pointOfContactId?: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRecordId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const STAGE = /^[A-Z][A-Z0-9_]{1,39}$/;
export const isStage = (value: unknown): value is string => typeof value === "string" && STAGE.test(value);

/** A filter value in quotes. Characters that the filter grammar uses are replaced, so a value cannot add a clause. */
const lit = (value: string) => `"${value.replace(/["\\%(),\[\]]/g, " ").replace(/\s+/g, " ").trim()}"`;
const like = (value: string) => `"%${value.replace(/["\\%(),\[\]_]/g, " ").replace(/\s+/g, " ").trim()}%"`;
const str = (v: unknown, max = 400) => (typeof v === "string" ? v.slice(0, max) : "");
/** The stored LinkedIn address of a person record, as a spread so a person without one carries no key. */
const linkedinOf = (p: Record<string, unknown>) => {
  const u = str((p.linkedinLink as Record<string, unknown> | undefined)?.primaryLinkUrl, 300).trim();
  return u ? { linkedin: /^https?:\/\//i.test(u) ? u : `https://${u}` } : {};
};

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});

/** The records of a list response: data.<objects>, else the first array under data. */
function listOf(body: unknown, key: string): Json[] {
  const data = obj(obj(body).data);
  const direct = data[key];
  const found = Array.isArray(direct) ? direct : Object.values(data).find(Array.isArray);
  return (Array.isArray(found) ? found : []).map(obj);
}

/** The record of a create or update response: data.<create|update><Object>, else the first object under data. */
function recordOf(body: unknown, key: string): Json {
  const data = obj(obj(body).data);
  return obj(data[key] ?? Object.values(data).find((v) => v && typeof v === "object" && !Array.isArray(v)) ?? data);
}

const domainOf = (company: Json): string | null => {
  const url = str(obj(company.domainName).primaryLinkUrl, 200);
  return url ? url.replace(/^https?:\/\//i, "").replace(/\/+$/, "") : null;
};
const companyRef = (r: Json): CompanyRef => ({ id: str(r.id, 64), name: str(r.name, 200), domain: domainOf(r) });

const amountText = (amount: unknown): string | null => {
  const a = obj(amount);
  const micros = Number(a.amountMicros);
  if (!Number.isFinite(micros) || micros <= 0) return null;
  return `${(micros / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })} ${str(a.currencyCode, 8)}`.trim();
};
const oppRef = (r: Json): OpportunityRef => ({
  id: str(r.id, 64),
  name: str(r.name, 200),
  stage: str(r.stage, 40) || null,
  amount: amountText(r.amount),
  closeDate: str(r.closeDate, 40).slice(0, 10) || null,
});

const dealRef = (r: Json): DealRef => {
  const a = obj(r.amount);
  const micros = Number(a.amountMicros);
  return {
    id: str(r.id, 64), name: str(r.name, 200), stage: str(r.stage, 40) || null,
    amountMicros: Number.isFinite(micros) && micros > 0 ? micros : null, currency: str(a.currencyCode, 8) || null,
    closeDate: str(r.closeDate, 40).slice(0, 10) || null, companyId: str(r.companyId, 64) || null,
    pointOfContactId: str(r.pointOfContactId, 64) || null, ownerId: str(r.ownerId, 64) || null, nextStep: str(r.nextStep, 400) || null, nextStepDate: str(r.nextStepDate, 40).slice(0, 10) || null,
    createdAt: str(r.createdAt, 40), updatedAt: str(r.updatedAt, 40),
  };
};
const inList = (ids: string[]) => `[${ids.map(lit).join(",")}]`;
const chunks = <T,>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));

export function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.replace(/\s+/g, " ").trim().split(" ");
  return { firstName: parts[0] ?? "", lastName: parts.slice(1).join(" ") };
}

/** Twenty allows 100 calls a minute per key. Stay under 90 (85), shared by every client built for the same URL and key. */
const MAX_PER_MINUTE = 85;
const throttles = new Map<string, () => Promise<void>>();
const throttleFor = (base: string, key: string, perMinute: number, clock?: Clock) => {
  if (clock) return createThrottle(perMinute, 60_000, clock);
  const id = `${base}|${key}|${perMinute}`;
  let t = throttles.get(id);
  if (!t) throttles.set(id, (t = createThrottle(perMinute, 60_000)));
  return t;
};

/** A name as a person would compare it: no accents, no punctuation, lower case. Garbled characters become spaces on both sides. */
export const normName = (v: string) => v.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export type TwentyClient = ReturnType<typeof createTwentyClient>;

export function createTwentyClient(
  workspace: Workspace,
  cfg: { url: string; key: string },
  opts: { fetchImpl?: typeof fetch; onCall?: (call: CallLog) => void; timeoutMs?: number; maxPerMinute?: number; clock?: Clock; maxRetries?: number } = {},
) {
  const doFetch = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const base = cfg.url.replace(/\/+$/, "");
  const key = cfg.key;
  const acquire = throttleFor(base, key, opts.maxPerMinute ?? MAX_PER_MINUTE, opts.clock);
  const sleep = opts.clock?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxRetries = opts.maxRetries ?? 6;

  async function call(method: string, path: string, object: string, init: { query?: Record<string, string | number>; body?: unknown } = {}): Promise<unknown> {
    const url = new URL(`${base}/rest/${path}`);
    for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, String(v));
    let status = 0;
    let json: unknown = null;
    for (let attempt = 0; ; attempt++) {
      await acquire();
      let retryAfter: string | null = null;
      try {
        const res = await doFetch(url, {
          method,
          signal: AbortSignal.timeout(opts.timeoutMs ?? 15000),
          headers: { authorization: `Bearer ${key}`, accept: "application/json", ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        });
        status = res.status;
        retryAfter = res.headers?.get?.("retry-after") ?? null;
        const text = await res.text();
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
      } catch {
        opts.onCall?.({ method, object, ids: [], ok: false, status: 0 });
        throw new TwentyError(0, "Twenty did not answer.");
      }
      // A 429 means the request was refused, so it is safe to repeat, writes included.
      if (status === 429 && attempt < maxRetries) {
        opts.onCall?.({ method, object, ids: [], ok: false, status });
        await sleep(backoffMs(retryAfter, attempt, opts.clock?.now() ?? Date.now()));
        continue;
      }
      break;
    }
    const ok = status >= 200 && status < 300;
    const data = obj(obj(json).data);
    const ids = [...Object.values(data)].flatMap((v) => (Array.isArray(v) ? v : [v])).map((v) => str(obj(v).id, 64)).filter(Boolean).slice(0, 20);
    opts.onCall?.({ method, object, ids, ok, status });
    if (!ok) {
      const err = obj(json);
      const message = str(Array.isArray(err.messages) ? err.messages[0] : err.message ?? err.error, 160);
      throw new TwentyError(status, `Twenty answered ${status}${message ? `: ${message}` : ""}`);
    }
    return json;
  }

  /** Every row of a list, page by page (200 a page, at most 10 pages). Stops when a page adds nothing new. */
  async function pageAll(object: string, key: string, filter?: string, order?: string): Promise<Json[]> {
    const rows: Json[] = [];
    const seen = new Set<string>();
    let cursor = "";
    for (let page = 0; page < 10; page++) {
      const query: Record<string, string | number> = { limit: 200 };
      if (filter) query.filter = filter;
      if (order) query.order_by = order;
      if (cursor) query.starting_after = cursor;
      const body = await call("GET", object, key, { query });
      const got = listOf(body, object).filter((r) => !seen.has(str(r.id, 64)));
      got.forEach((r) => seen.add(str(r.id, 64)));
      rows.push(...got);
      const info = obj(obj(body).pageInfo);
      if (!got.length || !info.hasNextPage || !str(info.endCursor, 64)) break;
      cursor = str(info.endCursor, 64);
    }
    return rows;
  }

  return {
    workspace,
    /** Link to a record in the Twenty app. */
    recordUrl: (type: "company" | "person" | "opportunity" | "note", id: string) => `${base}/object/${type}/${id}`,

    async searchCompanies(q: string): Promise<CompanyRef[]> {
      const text = q.trim();
      const query: Record<string, string | number> = { limit: 10, order_by: "name[AscNullsLast]" };
      if (text) query.filter = `name[ilike]:${like(text)}`;
      return listOf(await call("GET", "companies", "company", { query }), "companies").map(companyRef).filter((c) => c.id);
    },
    /** An existing company: exact name first (case, accents and punctuation ignored), then the domain. Never creates. Null when neither matches or the name is ambiguous. */
    async findCompany(name: string, domain?: string | null): Promise<CompanyRef | null> {
      const want = normName(name);
      const named = want ? (await this.searchCompanies(name)).filter((c) => normName(c.name) === want) : [];
      if (named.length === 1) return named[0];
      if (named.length > 1) return null;
      const host = (domain || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
      if (!host) return null;
      const query = { filter: `domainName.primaryLinkUrl[ilike]:${like(host)}`, limit: 20 };
      const hits = listOf(await call("GET", "companies", "company", { query }), "companies")
        .map(companyRef)
        .filter((c) => c.id && (c.domain ?? "").toLowerCase().replace(/^www\./, "") === host);
      return hits.length === 1 ? hits[0] : null;
    },
    async getCompany(id: string): Promise<CompanyRef> {
      if (!isRecordId(id)) throw new TwentyError(400, "Not a company id.");
      return companyRef(recordOf(await call("GET", `companies/${id}`, "company"), "company"));
    },
    async createCompany(name: string, domain?: string | null): Promise<CompanyRef> {
      const body: Json = { name: name.trim().slice(0, 200) };
      const host = (domain || "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
      if (host) body.domainName = { primaryLinkUrl: `https://${host}` };
      return companyRef(recordOf(await call("POST", "companies", "company", { body }), "createCompany"));
    },

    async listOpportunities(companyId: string): Promise<OpportunityRef[]> {
      if (!isRecordId(companyId)) throw new TwentyError(400, "Not a company id.");
      const query = { filter: `companyId[eq]:${lit(companyId)}`, limit: 50, order_by: "createdAt[DescNullsLast]" };
      return listOf(await call("GET", "opportunities", "opportunity", { query }), "opportunities").map(oppRef).filter((o) => o.id);
    },
    async createOpportunity(companyId: string, name: string): Promise<OpportunityRef> {
      if (!isRecordId(companyId)) throw new TwentyError(400, "Not a company id.");
      const body = { name: name.trim().slice(0, 200), companyId };
      return oppRef(recordOf(await call("POST", "opportunities", "opportunity", { body }), "createOpportunity"));
    },
    /** Soft delete: the record goes to Twenty's trash and can be restored there. Used only to undo a deal Kritt itself created. */
    async deleteOpportunity(id: string): Promise<void> {
      if (!isRecordId(id)) throw new TwentyError(400, "Not an opportunity id.");
      await call("DELETE", `opportunities/${id}`, "opportunity", { query: { soft_delete: "true" } });
    },
    async deleteCompany(id: string): Promise<void> {
      if (!isRecordId(id)) throw new TwentyError(400, "Not a company id.");
      await call("DELETE", `companies/${id}`, "company", { query: { soft_delete: "true" } });
    },
    async getOpportunity(id: string): Promise<OpportunityRef & { companyId: string | null }> {
      if (!isRecordId(id)) throw new TwentyError(400, "Not an opportunity id.");
      const r = recordOf(await call("GET", `opportunities/${id}`, "opportunity"), "opportunity");
      return { ...oppRef(r), companyId: str(r.companyId, 64) || null };
    },
    async updateOpportunity(id: string, patch: DealPatch): Promise<void> {
      if (!isRecordId(id)) throw new TwentyError(400, "Not an opportunity id.");
      const body: Json = {};
      if (patch.name) body.name = patch.name.trim().slice(0, 200);
      if (patch.stage) body.stage = patch.stage;
      if (patch.amountMicros === null) body.amount = { amountMicros: null, currencyCode: null };
      else if (patch.amountMicros !== undefined && patch.currencyCode) body.amount = { amountMicros: patch.amountMicros, currencyCode: patch.currencyCode };
      if (patch.closeDate !== undefined) body.closeDate = patch.closeDate;
      if (patch.pointOfContactId !== undefined) body.pointOfContactId = patch.pointOfContactId;
      if (patch.nextStep !== undefined) body.nextStep = patch.nextStep;
      if (patch.nextStepDate !== undefined) body.nextStepDate = patch.nextStepDate;
      if (!Object.keys(body).length) return;
      await call("PATCH", `opportunities/${id}`, "opportunity", { body });
    },

    /**
     * People already in Twenty at one company that match the given full names (accents and punctuation ignored). A name matches
     * when exactly one person at that company has it. Never creates a person. Names that match nothing, or more than one person, come back unmatched.
     */
    async matchPeople(companyId: string, names: string[]): Promise<{ matched: { name: string; id: string; twentyName: string }[]; unmatched: string[] }> {
      if (!isRecordId(companyId)) throw new TwentyError(400, "Not a company id.");
      const rows: Json[] = [];
      let cursor = "";
      for (let page = 0; page < 10; page++) {
        const query: Record<string, string | number> = { filter: `companyId[eq]:${lit(companyId)}`, limit: 200 };
        if (cursor) query.starting_after = cursor;
        const body = await call("GET", "people", "person", { query });
        rows.push(...listOf(body, "people"));
        const info = obj(obj(body).pageInfo);
        if (!info.hasNextPage || !str(info.endCursor, 64)) break;
        cursor = str(info.endCursor, 64);
      }
      const byName = new Map<string, { id: string; twentyName: string }[]>();
      for (const p of rows) {
        const n = obj(p.name);
        const full = `${str(n.firstName)} ${str(n.lastName)}`.replace(/\s+/g, " ").trim();
        const key = normName(full);
        if (key && str(p.id, 64)) byName.set(key, [...(byName.get(key) ?? []), { id: str(p.id, 64), twentyName: full }]);
      }
      const matched: { name: string; id: string; twentyName: string }[] = [];
      const unmatched: string[] = [];
      for (const name of names) {
        const hits = byName.get(normName(name)) ?? [];
        if (hits.length === 1 && !matched.some((m) => m.id === hits[0].id)) matched.push({ name, ...hits[0] });
        else unmatched.push(name);
      }
      return { matched, unmatched };
    },

    /** Match on email first, then on name within the company. Creates the person only when neither matches. */
    /** `only`: for a caller held to the space wall, the ids of the people it may match (contacts of readable deals). Anyone else is never matched or returned: a new person is made. */
    async ensurePerson(input: { name: string; role?: string; email?: string | null; companyId: string; only?: Set<string> }): Promise<PersonRef> {
      const email = (input.email || "").trim().toLowerCase();
      if (email) {
        const query = { filter: `emails.primaryEmail[eq]:${lit(email)}`, limit: 1 };
        const hit = listOf(await call("GET", "people", "person", { query }), "people")[0];
        if (hit && str(hit.id, 64) && (!input.only || input.only.has(str(hit.id, 64)))) return { id: str(hit.id, 64), created: false };
      }
      const { firstName, lastName } = splitName(input.name);
      const clauses = [`name.firstName[ilike]:${lit(firstName)}`, `companyId[eq]:${lit(input.companyId)}`];
      if (lastName) clauses.splice(1, 0, `name.lastName[ilike]:${lit(lastName)}`);
      const named = listOf(await call("GET", "people", "person", { query: { filter: `and(${clauses.join(",")})`, limit: 5 } }), "people");
      const exact = named.find((p) => {
        const n = obj(p.name);
        return str(n.firstName).toLowerCase() === firstName.toLowerCase() && str(n.lastName).toLowerCase() === lastName.toLowerCase() && (!input.only || input.only.has(str(p.id, 64)));
      });
      if (exact && str(exact.id, 64)) return { id: str(exact.id, 64), created: false };
      const body: Json = { name: { firstName, lastName }, companyId: input.companyId };
      if (input.role?.trim()) body.jobTitle = input.role.trim().slice(0, 120);
      if (email) body.emails = { primaryEmail: email };
      const made = recordOf(await call("POST", "people", "person", { body }), "createPerson");
      if (!str(made.id, 64)) throw new TwentyError(502, "Twenty did not return the new person.");
      return { id: str(made.id, 64), created: true };
    },

    /** A new person on one company, with the fields the person gave. Always creates; the caller checks for a duplicate first. */
    async createPersonAt(companyId: string, p: { firstName: string; lastName: string; jobTitle: string; email: string; linkedin: string; phone: string; city: string }): Promise<PersonRef> {
      if (!isRecordId(companyId)) throw new TwentyError(400, "Not a company id.");
      const body: Json = { name: { firstName: p.firstName, lastName: p.lastName }, companyId };
      if (p.jobTitle) body.jobTitle = p.jobTitle;
      if (p.email) body.emails = { primaryEmail: p.email };
      if (p.linkedin) body.linkedinLink = { primaryLinkUrl: p.linkedin };
      if (p.phone) body.phones = { primaryPhoneNumber: p.phone };
      let warnings: string[] | undefined;
      const noCityKey = `${base}|${key}`;
      const learnedAt = noCityWorkspaces.get(noCityKey);
      const knownNoCity = learnedAt !== undefined && Date.now() - learnedAt < NO_CITY_TTL_MS;
      if (p.city && !knownNoCity) body.city = p.city;
      else if (p.city) warnings = [CITY_WARNING];
      let made: Json;
      try {
        made = recordOf(await call("POST", "people", "person", { body }), "createPerson");
      } catch (error) {
        // Some workspaces have no `city` field on person. Remember it, and save the person without the city rather than fail the create.
        if (!(body.city !== undefined && error instanceof TwentyError && error.status === 400 && /doesn't have any "city" field/i.test(error.message))) throw error;
        noCityWorkspaces.set(noCityKey, Date.now());
        delete body.city;
        warnings = [CITY_WARNING];
        made = recordOf(await call("POST", "people", "person", { body }), "createPerson");
      }
      if (!str(made.id, 64)) throw new TwentyError(502, "Twenty did not return the new person.");
      return { id: str(made.id, 64), created: true, ...(warnings ? { warnings } : {}) };
    },
    /** Soft delete: the person goes to Twenty's trash. Used only to undo a person Kritt itself added. */
    async deletePerson(id: string): Promise<void> {
      if (!isRecordId(id)) throw new TwentyError(400, "Not a person id.");
      await call("DELETE", `people/${id}`, "person", { query: { soft_delete: "true" } });
    },

    async createNote(title: string, markdown: string): Promise<string> {
      const body = { title: title.slice(0, 200), bodyV2: { markdown } };
      const id = str(recordOf(await call("POST", "notes", "note", { body }), "createNote").id, 64);
      if (!id) throw new TwentyError(502, "Twenty did not return the new note.");
      return id;
    },
    async updateNote(id: string, title: string, markdown: string): Promise<void> {
      if (!isRecordId(id)) throw new TwentyError(404, "Not a note id.");
      await call("PATCH", `notes/${id}`, "note", { body: { title: title.slice(0, 200), bodyV2: { markdown } } });
    },
    async deleteNote(id: string): Promise<void> {
      if (!isRecordId(id)) throw new TwentyError(404, "Not a note id.");
      await call("DELETE", `notes/${id}`, "note");
    },
    /** Link the note to the company, the opportunity and any people, adding only the links that are missing. */
    async ensureNoteTargets(noteId: string, targets: { companyId: string | null; opportunityId: string | null; personIds?: string[] }): Promise<void> {
      const have = listOf(await call("GET", "noteTargets", "noteTarget", { query: { filter: `noteId[eq]:${lit(noteId)}`, limit: 20 } }), "noteTargets");
      const hasCompany = have.some((t) => str(t.targetCompanyId, 64) === targets.companyId);
      const hasOpp = have.some((t) => str(t.targetOpportunityId, 64) === targets.opportunityId);
      if (targets.companyId && !hasCompany) await call("POST", "noteTargets", "noteTarget", { body: { noteId, targetCompanyId: targets.companyId } });
      if (targets.opportunityId && !hasOpp) await call("POST", "noteTargets", "noteTarget", { body: { noteId, targetOpportunityId: targets.opportunityId } });
      for (const personId of targets.personIds ?? []) {
        if (!have.some((t) => str(t.targetPersonId, 64) === personId)) await call("POST", "noteTargets", "noteTarget", { body: { noteId, targetPersonId: personId } });
      }
    },

    /** Read-only, for the deal board. All deals, newest first. */
    async listDeals(): Promise<DealRef[]> {
      return (await pageAll("opportunities", "opportunity", undefined, "createdAt[DescNullsLast]")).map(dealRef).filter((d) => d.id);
    },
    async getDeal(id: string): Promise<DealRef> {
      if (!isRecordId(id)) throw new TwentyError(400, "Not an opportunity id.");
      return dealRef(recordOf(await call("GET", `opportunities/${id}`, "opportunity"), "opportunity"));
    },
    async companyNames(ids: string[]): Promise<Map<string, CompanyRef>> {
      const out = new Map<string, CompanyRef>();
      for (const part of chunks([...new Set(ids.filter(isRecordId))], 40)) {
        for (const r of await pageAll("companies", "company", `id[in]:${inList(part)}`)) out.set(str(r.id, 64), companyRef(r));
      }
      return out;
    },
    /** Names of workspace members, for deal owners. Best effort: an unreadable list gives an empty map. */
    async memberNames(ids: string[]): Promise<Map<string, string>> {
      const out = new Map<string, string>();
      const want = [...new Set(ids.filter(isRecordId))];
      if (!want.length) return out;
      try {
        for (const r of await pageAll("workspaceMembers", "workspaceMember", `id[in]:${inList(want)}`)) {
          const n = obj(r.name);
          out.set(str(r.id, 64), `${str(n.firstName)} ${str(n.lastName)}`.trim());
        }
      } catch {
        /* owner names are a label */
      }
      return out;
    },
    /** Links from notes to deals (when asked by deal ids) or to anything (when asked by note ids). */
    async noteLinks(by: { opportunityIds?: string[]; noteIds?: string[]; companyIds?: string[]; personIds?: string[] }): Promise<NoteLink[]> {
      const field = by.opportunityIds ? "targetOpportunityId" : by.companyIds ? "targetCompanyId" : by.personIds ? "targetPersonId" : "noteId";
      const ids = [...new Set((by.opportunityIds ?? by.companyIds ?? by.personIds ?? by.noteIds ?? []).filter(isRecordId))];
      const out: NoteLink[] = [];
      for (const part of chunks(ids, 40)) {
        for (const t of await pageAll("noteTargets", "noteTarget", `${field}[in]:${inList(part)}`)) {
          out.push({ noteId: str(t.noteId, 64), opportunityId: str(t.targetOpportunityId, 64) || null, companyId: str(t.targetCompanyId, 64) || null, personId: str(t.targetPersonId, 64) || null });
        }
      }
      return out.filter((l) => l.noteId);
    },
    /** How many deals name this person as their point of contact. */
    async countDealsOfContact(personId: string): Promise<number> {
      if (!isRecordId(personId)) throw new TwentyError(400, "Not a person id.");
      return (await pageAll("opportunities", "opportunity", `pointOfContactId[eq]:${lit(personId)}`)).length;
    },
    async notesById(ids: string[]): Promise<NoteFull[]> {
      const out: NoteFull[] = [];
      for (const part of chunks([...new Set(ids.filter(isRecordId))], 50)) {
        for (const n of await pageAll("notes", "note", `id[in]:${inList(part)}`)) {
          out.push({ id: str(n.id, 64), title: str(n.title, 200), createdAt: str(n.createdAt, 40), markdown: str(obj(n.bodyV2).markdown, 100000) });
        }
      }
      return out;
    },
    /** People anywhere in the workspace whose first or last name contains the text. At most 20. */
    async searchPeople(q: string): Promise<PersonRow[]> {
      const text = q.trim().slice(0, 80);
      if (!text) return [];
      const found = new Map<string, PersonRow>();
      for (const field of ["name.firstName", "name.lastName"]) {
        for (const p of await pageAll("people", "person", `${field}[ilike]:${like(text)}`)) {
          const n = obj(p.name);
          const id = str(p.id, 64);
          if (id) found.set(id, { id, name: `${str(n.firstName)} ${str(n.lastName)}`.replace(/\s+/g, " ").trim(), jobTitle: str(p.jobTitle, 160), email: str(obj(p.emails).primaryEmail, 254) || null });
        }
      }
      return [...found.values()].slice(0, 20);
    },
    /** Every person in the workspace, up to one paged read (2,000). `truncated` says the workspace holds more than that. */
    async allPeople(): Promise<{ people: PersonFull[]; truncated: boolean }> {
      const rows = await pageAll("people", "person");
      const people = rows.map((p) => {
        const n = obj(p.name);
        return { id: str(p.id, 64), name: `${str(n.firstName)} ${str(n.lastName)}`.replace(/\s+/g, " ").trim(), jobTitle: str(p.jobTitle, 160), email: str(obj(p.emails).primaryEmail, 254) || null, companyId: str(p.companyId, 64) || null, ...linkedinOf(p) };
      }).filter((p) => p.id && p.name);
      return { people, truncated: rows.length >= PAGED_READ_MAX };
    },
    async listPeople(companyId: string): Promise<PersonRow[]> {
      if (!isRecordId(companyId)) throw new TwentyError(400, "Not a company id.");
      return (await pageAll("people", "person", `companyId[eq]:${lit(companyId)}`)).map((p) => {
        const n = obj(p.name);
        return { id: str(p.id, 64), name: `${str(n.firstName)} ${str(n.lastName)}`.replace(/\s+/g, " ").trim(), jobTitle: str(p.jobTitle, 160), email: str(obj(p.emails).primaryEmail, 254) || null, ...linkedinOf(p) };
      }).filter((p) => p.id);
    },

    /** The company's latest notes (title and the start of the text) and its open opportunities, for meeting prep. */
    async companyContext(companyId: string, notes = 10, excerpt = 800): Promise<{ notes: NoteRef[]; opportunities: OpportunityRef[] }> {
      if (!isRecordId(companyId)) throw new TwentyError(400, "Not a company id.");
      const targets = listOf(
        await call("GET", "noteTargets", "noteTarget", { query: { filter: `targetCompanyId[eq]:${lit(companyId)}`, limit: 60, order_by: "createdAt[DescNullsLast]" } }),
        "noteTargets",
      );
      const ids = [...new Set(targets.map((t) => str(t.noteId, 64)).filter(isRecordId))].slice(0, 60);
      let rows: Json[] = [];
      if (ids.length) rows = listOf(await call("GET", "notes", "note", { query: { filter: `id[in]:[${ids.map(lit).join(",")}]`, limit: 60 } }), "notes");
      const recent = rows
        .map((n) => ({ id: str(n.id, 64), title: str(n.title, 200), excerpt: str(obj(n.bodyV2).markdown, 100000).slice(0, excerpt), createdAt: str(n.createdAt, 40) }))
        .filter((n) => n.id)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, notes);
      const opps = (await this.listOpportunities(companyId)).filter((o) => o.stage !== "CUSTOMER");
      return { notes: recent, opportunities: opps };
    },
  };
}

/** The client for one workspace, or null when that workspace is not configured. Reads only that workspace's entry. */
export function twentyFor(config: AppConfig, workspace: Workspace, opts: Parameters<typeof createTwentyClient>[2] = {}) {
  const cfg = config.twenty[workspace];
  return cfg ? createTwentyClient(workspace, cfg, { maxPerMinute: config.twentyMaxPerMinute, ...opts }) : null;
}

export const enabledWorkspaces = (config: AppConfig): Workspace[] => WORKSPACES.filter((w) => config.twenty[w]);

/** Amount as someone said it ("NOK 1.2 million", "250k USD", "kr 800 000") to micros and an ISO currency, or null when unclear. */
export function parseAmount(text: string): { amountMicros: number; currencyCode: string } | null {
  const t = text.toLowerCase();
  const codes: [RegExp, string][] = [
    [/\b(nok|kr|kroner|krone)\b|\bnkr\b/, "NOK"], [/\b(usd)\b|\$|dollar/, "USD"], [/\b(eur)\b|€|euro/, "EUR"], [/\b(gbp)\b|£|pound/, "GBP"],
    [/\b(sek)\b/, "SEK"], [/\b(dkk)\b/, "DKK"], [/\b(chf)\b/, "CHF"],
  ];
  const currency = codes.find(([re]) => re.test(t))?.[1];
  if (!currency) return null;
  const m = t.match(/(\d{1,3}(?:[ ,.\u00a0]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)/);
  if (!m) return null;
  let raw = m[1].replace(/[\s\u00a0]/g, "");
  const lastSep = Math.max(raw.lastIndexOf(","), raw.lastIndexOf("."));
  if (lastSep >= 0) {
    const tail = raw.length - lastSep - 1;
    raw = tail === 3 && /^\d{1,3}([.,]\d{3})+$/.test(raw) ? raw.replace(/[.,]/g, "") : raw.slice(0, lastSep).replace(/[.,]/g, "") + "." + raw.slice(lastSep + 1);
  }
  let value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  if (/\b(million|mill|mio|m|mnok|msek)\b|\dm\b/.test(t.slice(m.index! + m[0].length - 1))) value *= 1e6;
  else if (/\b(billion|bn|mrd|milliard)\b/.test(t)) value *= 1e9;
  else if (/\b(thousand|k|tusen|tkr)\b|\dk\b/.test(t.slice(m.index! + m[0].length - 1))) value *= 1e3;
  return { amountMicros: Math.round(value * 1e6), currencyCode: currency };
}
