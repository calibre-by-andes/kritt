// The DocuSeal client: the signing engine that runs beside Kritt (docs/contracts-docuseal.md). Kritt keeps the contract record, the files and the rules about who
// may send; DocuSeal only collects the signatures. Everything here goes through the small DocusealApi interface, so a test (or a later BankID provider) can replace it.
//
// Endpoints relied on, read from DocuSeal's own documentation on 2026-11-26 (all under the API path, KRITT_DOCUSEAL_API_PATH, default /api):
//   POST   /submissions               create a submission from a template (template_id, send_email, expire_at, message, submitters[] with name, role, email,
//                                     values{field name: value}). Answers an array of submitters with id, slug, embed_src, status, email, role.
//                                     https://www.docuseal.com/docs/api/create-a-submission.md
//                                     expire_at is sent as the page's example shows it: "2024-09-01 12:00:00 UTC", that is YYYY-MM-DD HH:MM:SS UTC.
//   GET    /submissions/{id}          status ("pending", "completed", "declined", "expired"), audit_log_url, combined_document_url, submitters[] (status,
//                                     completed_at, email, role), documents[] (name, url).  https://www.docuseal.com/docs/api/get-a-submission.md
//   GET    /submitters?external_id=   finds the submitters (and their submission_id) created with a given external_id; submitters.external_id is set on create
//                                     to "<contract id>:<n>", so a send that lost its answer is found again and adopted, never repeated.
//                                     https://www.docuseal.com/docs/api/create-a-submission.md and https://www.docuseal.com/docs/api/list-all-submitters.md
//   DELETE /submissions/{id}          archives the submission (used to void).  https://www.docuseal.com/docs/api (endpoint list)
//   GET    /templates/{id}            read once at send, for the template's name and update time (recorded in the log).  https://www.docuseal.com/docs/api
//   Auth: header X-Auth-Token with the API key.  https://www.docuseal.com/docs/api
//   Webhooks: a secret key and value set under the webhook's Security > Secret tab arrives as a request header; a second scheme signs every request
//   with HMAC-SHA256 in X-Docuseal-Signature as "[timestamp].[signature]" over "[timestamp].[raw body]", 5 minute tolerance.
//   https://www.docuseal.com/resources/use-webhooks . The payload has event_type, timestamp, data.
//   Document and audit log links are temporary (40 minutes by default), so only the submission id is kept and a fresh link is read when needed.
//   https://www.docuseal.com/guides/download-signed-documents
// A file link is never joined onto the base URL. It is parsed with new URL(link, base), must be http(s) with exactly the origin (scheme, host, port) of the configured
// base URL and no credentials, or it is refused. The API key is sent only to that origin. Redirects are never followed.
// Not confirmed without a real DocuSeal: the API path of the self-hosted server (default /api), the submission id field on a created submitter, the exact webhook
// secret header name (it is whatever is set in the DocuSeal screen, KRITT_DOCUSEAL_WEBHOOK_HEADER), and whether the HMAC key is the whsec_ value with or without
// its prefix (both are accepted).
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export type DocusealConfig = {
  baseUrl: string;
  /** The path DocuSeal serves its API under, for example /api. */
  apiPath: string;
  apiKey: string;
  webhookSecret: string;
  /** The header that carries the shared secret in the "secret key-value" scheme. */
  webhookHeader: string;
  /** Template ids by env suffix, lower case: partner_agreement, partner_agreement_summit ... */
  templateIds: Record<string, string>;
};

export type SubmitterInput = { name: string; email: string; role: string; values?: Record<string, string>; /** Our own key for this submitter: it is what a lost send is found by. */ externalId?: string };
export type SubmitterInfo = { id: string; email: string; role: string; status: string; slug: string | null; embed_src: string | null; completed_at: string | null };
export type DocLink = { name: string; url: string };
export type SubmissionInfo = { id: string; archived: boolean; status: "pending" | "completed" | "declined" | "expired" | "unknown"; raw_status: string; submitters: SubmitterInfo[]; documents: DocLink[]; combined_document_url: string | null; audit_log_url: string | null };
export type CreatedSubmission = { submission_id: string; submitters: SubmitterInfo[] };
export type SignedDocument = { name: string; bytes: Buffer; combined: boolean };

export interface DocusealApi {
  createSubmission(input: { templateId: string; submitters: SubmitterInput[]; sendEmail: boolean; expireAt?: string; message?: { subject?: string; body?: string } }): Promise<CreatedSubmission>;
  getSubmission(id: string): Promise<SubmissionInfo>;
  /** The ids of the submissions that hold a submitter with this external id, newest first. */
  findByReference(externalId: string): Promise<string[]>;
  /** The template's name and update time, or null when it cannot be read. */
  getTemplate(id: string): Promise<{ name: string; updated_at: string } | null>;
  /** Every signed document of the submission (the combined one first when DocuSeal made one). */
  downloadSigned(id: string): Promise<SignedDocument[]>;
  downloadAudit(id: string): Promise<Buffer>;
  voidSubmission(id: string): Promise<void>;
  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer, nowMs?: number): boolean;
}

export class DocusealError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
export const SUBMISSION_ID = /^[0-9]{1,18}$/;
const TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
export const PDF_MAX_BYTES = 25 * 1024 * 1024;
const JSON_MAX_BYTES = 1024 * 1024;
const HMAC_TOLERANCE_S = 300;
export const DOCS_MAX = 25;

/**
 * Checks the base URL: https only, no credentials, no query or fragment, a host. The one exception is plain http to a loopback
 * address, and only when allowLoopbackHttp is set (the test server). Returns the URL without a trailing slash.
 */
export function validateBaseUrl(value: string, allowLoopbackHttp = false): string {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new Error("KRITT_DOCUSEAL_URL is not a URL.");
  }
  if (u.username || u.password) throw new Error("KRITT_DOCUSEAL_URL must not carry credentials.");
  if (u.search || u.hash) throw new Error("KRITT_DOCUSEAL_URL must not have a query or a fragment.");
  const loopbackOk = allowLoopbackHttp && u.protocol === "http:" && LOOPBACK.has(u.hostname);
  if (u.protocol !== "https:" && !loopbackOk) throw new Error("KRITT_DOCUSEAL_URL must start with https://.");
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

/** The API path: a plain absolute path, no dot segments, no query. Default /api. */
export function validateApiPath(value: string | undefined): string {
  const v = (value ?? "").trim();
  if (v === "") return "/api";
  if (!/^\/[A-Za-z0-9._~\/-]*$/.test(v) || v.split("/").some((s) => s === "." || s === "..")) throw new Error("KRITT_DOCUSEAL_API_PATH must be a plain path such as /api.");
  return v.replace(/\/+$/, "");
}

/**
 * The DocuSeal settings from the environment. Null (feature off) unless the URL, the API key and the webhook secret are all set and valid.
 * A setting that cannot be used (an http:// address, a bad path) switches the feature off with a log line. It never stops the start.
 */
export function docusealFrom(env: NodeJS.ProcessEnv): DocusealConfig | null {
  const url = (env.KRITT_DOCUSEAL_URL || "").trim();
  const apiKey = (env.KRITT_DOCUSEAL_API_KEY || "").trim();
  const webhookSecret = (env.KRITT_DOCUSEAL_WEBHOOK_SECRET || "").trim();
  if (!url && !apiKey && !webhookSecret) return null;
  let baseUrl = "";
  let apiPath = "/api";
  try {
    baseUrl = url ? validateBaseUrl(url, env.KRITT_DOCUSEAL_ALLOW_LOOPBACK_HTTP === "1") : "";
    apiPath = validateApiPath(env.KRITT_DOCUSEAL_API_PATH);
  } catch (error) {
    console.error(`Contracts are off: ${error instanceof Error ? error.message : "bad DocuSeal settings"}`);
    return null;
  }
  if (!baseUrl || !apiKey || !webhookSecret) {
    console.warn("Contracts are off: KRITT_DOCUSEAL_URL, KRITT_DOCUSEAL_API_KEY and KRITT_DOCUSEAL_WEBHOOK_SECRET must all be set.");
    return null;
  }
  const templateIds: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    const m = /^KRITT_DOCUSEAL_TEMPLATE_([A-Z0-9_]+)$/.exec(k);
    if (m && typeof v === "string" && /^[0-9]{1,12}$/.test(v.trim())) templateIds[m[1].toLowerCase()] = v.trim();
  }
  const header = (env.KRITT_DOCUSEAL_WEBHOOK_HEADER || "X-Docuseal-Secret").trim();
  return { baseUrl, apiPath, apiKey, webhookSecret, webhookHeader: /^[A-Za-z0-9-]{1,64}$/.test(header) ? header : "X-Docuseal-Secret", templateIds };
}

const str = (v: unknown, max = 500): string => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Constant-time string comparison that does not leak the length of the secret. */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

/** The format DocuSeal's documentation shows for expire_at: YYYY-MM-DD HH:MM:SS UTC. */
/** Set on the submission, as the page shows it. */
export const docusealTime = (d: Date): string => `${d.toISOString().slice(0, 19).replace("T", " ")} UTC`;

function submitterInfo(raw: unknown): SubmitterInfo {
  const s = obj(raw);
  return { id: str(s.id, 32), email: str(s.email, 320).toLowerCase(), role: str(s.role, 200), status: str(s.status, 40), slug: str(s.slug, 64) || null, embed_src: str(s.embed_src, 500) || null, completed_at: str(s.completed_at, 40) || null };
}

export function createDocusealClient(cfg: DocusealConfig, opts: { fetchImpl?: typeof fetch } = {}): DocusealApi {
  const doFetch = opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const base = new URL(cfg.baseUrl);
  const apiPath = cfg.apiPath ?? "/api";

  /** One request to an absolute URL. Redirects are never followed (a redirect is an error). The caller has checked the origin. */
  async function send(method: string, url: string, init: { body?: unknown; timeoutMs?: number } = {}): Promise<Response> {
    const attempt = () => doFetch(url, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
      headers: { "X-Auth-Token": cfg.apiKey, accept: "application/json, application/pdf", ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    let res: Response;
    try {
      // A read is repeated once when a kept-alive connection was closed under it. A write (create, void) is never repeated.
      res = await attempt().catch((e) => (method === "GET" && e?.name !== "TimeoutError" ? attempt() : Promise.reject(e)));
    } catch {
      throw new DocusealError(0, "The signing service did not answer. Try again in a moment.");
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      throw new DocusealError(502, "The signing service answered with a redirect, which Kritt does not follow.");
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new DocusealError(res.status === 404 ? 404 : 502, res.status === 404 ? "The signing service does not know that item." : `The signing service refused the request (${res.status}).`);
    }
    return res;
  }
  const request = (method: string, path: string, init: { body?: unknown; timeoutMs?: number } = {}) => send(method, `${cfg.baseUrl}${apiPath}${path}`, init);

  async function readCapped(res: Response, limit: number): Promise<Buffer> {
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > limit) throw new DocusealError(502, "The signing service sent a file that is too large.");
    const chunks: Buffer[] = [];
    let size = 0;
    if (!res.body) return Buffer.alloc(0);
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > limit) throw new DocusealError(502, "The signing service sent a file that is too large.");
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  const json = async (res: Response): Promise<unknown> => {
    try {
      return JSON.parse((await readCapped(res, JSON_MAX_BYTES)).toString("utf8"));
    } catch (e) {
      if (e instanceof DocusealError) throw e;
      throw new DocusealError(502, "The signing service sent an answer Kritt cannot read.");
    }
  };
  const checkId = (id: string) => {
    if (!SUBMISSION_ID.test(id)) throw new DocusealError(400, "Not a submission id.");
    return id;
  };

  /** A link from DocuSeal, parsed against the base and accepted only on exactly the configured origin. Null when it is anywhere else. */
  function sameOrigin(link: string): URL | null {
    let u: URL;
    try {
      u = new URL(link, base);
    } catch {
      return null;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    return u.origin === base.origin ? u : null;
  }

  async function fetchFile(link: string): Promise<Buffer> {
    const u = sameOrigin(link);
    if (!u) {
      console.warn("A DocuSeal file link was refused: it is not on the configured origin.");
      throw new DocusealError(502, "The signing service named a file link outside its own address, so Kritt did not fetch it.");
    }
    const res = await send("GET", u.href, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
    const bytes = await readCapped(res, PDF_MAX_BYTES);
    if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new DocusealError(502, "The signing service sent a file that is not a PDF.");
    return bytes;
  }

  async function getSubmission(id: string): Promise<SubmissionInfo> {
    const o = obj(await json(await request("GET", `/submissions/${checkId(id)}`)));
    const raw = str(o.status, 40).toLowerCase();
    const status = raw === "completed" || raw === "declined" || raw === "expired" || raw === "pending" ? raw : "unknown";
    // Every entry is kept, usable or not: a set with a gap is refused whole when it is downloaded, never stored as a subset.
    const documents = Array.isArray(o.documents) ? o.documents.slice(0, DOCS_MAX + 1).map((d) => ({ name: str(obj(d).name, 200) || "document", url: str(obj(d).url, 1000) })) : [];
    return {
      id: str(o.id, 32) || id,
      archived: Boolean(o.archived_at),
      status,
      raw_status: raw,
      submitters: Array.isArray(o.submitters) ? o.submitters.slice(0, 20).map(submitterInfo) : [],
      documents,
      combined_document_url: str(o.combined_document_url, 1000) || null,
      audit_log_url: str(o.audit_log_url, 1000) || null,
    };
  }

  return {
    async createSubmission(input) {
      if (!/^[0-9]{1,12}$/.test(input.templateId)) throw new DocusealError(400, "Not a template id.");
      const body = {
        template_id: Number(input.templateId),
        send_email: input.sendEmail,
        ...(input.expireAt ? { expire_at: input.expireAt } : {}),
        ...(input.message ? { message: input.message } : {}),
        submitters: input.submitters.map((s) => ({ name: s.name, email: s.email, role: s.role, ...(s.externalId ? { external_id: s.externalId } : {}), ...(s.values && Object.keys(s.values).length ? { values: s.values } : {}) })),
      };
      const out = await json(await request("POST", "/submissions", { body }));
      const list = Array.isArray(out) ? out : Array.isArray(obj(out).submitters) ? (obj(out).submitters as unknown[]) : [];
      if (!list.length) throw new DocusealError(502, "The signing service did not return the submission.");
      const first = obj(list[0]);
      const id = str(first.submission_id, 32) || str(obj(first.submission).id, 32) || str(obj(out).id, 32);
      if (!SUBMISSION_ID.test(id)) throw new DocusealError(502, "The signing service did not name the submission.");
      return { submission_id: id, submitters: list.slice(0, 20).map(submitterInfo) };
    },
    getSubmission,
    async findByReference(externalId) {
      if (!/^[A-Za-z0-9_:-]{1,64}$/.test(externalId)) throw new DocusealError(400, "Not a reference.");
      const o = obj(await json(await request("GET", `/submitters?external_id=${encodeURIComponent(externalId)}&limit=100`)));
      const rows = Array.isArray(o.data) ? o.data : [];
      const ids = new Set<string>();
      for (const r of rows) {
        const row = obj(r);
        if (str(row.external_id, 80) !== externalId) continue;
        const id = str(row.submission_id, 32);
        if (SUBMISSION_ID.test(id)) ids.add(id);
      }
      return [...ids].sort((a, b) => Number(b) - Number(a));
    },
    async getTemplate(id) {
      if (!/^[0-9]{1,12}$/.test(id)) return null;
      try {
        const o = obj(await json(await request("GET", `/templates/${id}`)));
        return { name: str(o.name, 200), updated_at: str(o.updated_at, 40) };
      } catch {
        return null;
      }
    },
    async downloadSigned(id) {
      const s = await getSubmission(id);
      if (s.status !== "completed") throw new DocusealError(409, "The submission is not completed.");
      if (s.documents.length > DOCS_MAX) throw new DocusealError(502, `DocuSeal returned more than ${DOCS_MAX} documents`);
      if (s.documents.some((d) => !d.url)) throw new DocusealError(502, "a document entry has no usable link");
      const links: { name: string; url: string; combined: boolean }[] = [];
      if (s.combined_document_url) links.push({ name: "combined", url: s.combined_document_url, combined: true });
      for (const d of s.documents) links.push({ name: d.name, url: d.url, combined: false });
      if (!links.length) throw new DocusealError(502, "The signing service has no signed document for this submission.");
      const out: SignedDocument[] = [];
      for (const l of links) out.push({ name: l.name, combined: l.combined, bytes: await fetchFile(l.url) });
      return out;
    },
    async downloadAudit(id) {
      const s = await getSubmission(id);
      if (!s.audit_log_url) throw new DocusealError(502, "The signing service has no audit log for this submission.");
      return fetchFile(s.audit_log_url);
    },
    async voidSubmission(id) {
      const res = await request("DELETE", `/submissions/${checkId(id)}`);
      await res.body?.cancel().catch(() => {});
    },
    verifyWebhook(headers, rawBody, nowMs = Date.now()) {
      const one = (name: string) => {
        const v = headers[name.toLowerCase()];
        return typeof v === "string" ? v : Array.isArray(v) ? (v[0] ?? "") : "";
      };
      const sig = one("x-docuseal-signature");
      if (sig) {
        const dot = sig.indexOf(".");
        const ts = sig.slice(0, dot);
        const given = sig.slice(dot + 1);
        if (dot < 1 || !/^[0-9]{1,12}$/.test(ts) || !/^[0-9a-f]{64}$/i.test(given)) return false;
        if (Math.abs(nowMs / 1000 - Number(ts)) > HMAC_TOLERANCE_S) return false;
        // The key is the signing secret shown in DocuSeal; the whsec_ prefix is tried with and without.
        const keys = [cfg.webhookSecret, cfg.webhookSecret.replace(/^whsec_/, "")];
        return keys.some((k) => safeEqual(createHmac("sha256", k).update(`${ts}.`).update(rawBody).digest("hex"), given.toLowerCase()));
      }
      // The secret key-value scheme: the configured header carries the secret as its value.
      const given = one(cfg.webhookHeader);
      return given !== "" && safeEqual(given, cfg.webhookSecret);
    },
  };
}
