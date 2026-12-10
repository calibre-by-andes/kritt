// Contracts and e-signature on a deal (docs/contracts-docuseal.md). DocuSeal collects the signatures; Kritt keeps the record, the files and the rules.
//   GET    /api/deal-cases/:ws/:id/contracts              The templates, the contracts of this deal and whether the caller may send. 404 when the feature is off.
//   POST   /api/deal-cases/:ws/:id/contracts              Make a draft from a template: the fields are filled from the deal and the person, the signers are named.
//   PATCH  /api/deal-cases/:ws/:id/contracts/:cid         Edit a draft (title, signers, fields). Refused while it is being sent and after it was sent.
//   GET    /api/deal-cases/:ws/:id/contracts/:cid         One contract with its log. A contract still open after ten minutes is checked against DocuSeal (rate limited).
//   POST   /api/deal-cases/:ws/:id/contracts/:cid/send    Send it for signature, carrying the version and hash the sender saw. Owner of the platform and partner of the workspace, browser session.
//   POST   /api/deal-cases/:ws/:id/contracts/:cid/check   Check the status at DocuSeal now. Same people.
//   POST   /api/deal-cases/:ws/:id/contracts/:cid/void    Withdraw it, unless DocuSeal says it is already closed. Same people.
//   GET    /api/deal-cases/:ws/:id/contracts/:cid/pdf     A signed PDF (?doc=N for the Nth document), streamed from the data share. Same read rule as the deal.
//   GET    /api/deal-cases/:ws/:id/contracts/:cid/audit   The audit log PDF.
//   POST   /api/contracts/webhook                         DocuSeal's webhook. Open route that authenticates itself with the shared secret.
// The workspace wall holds in both directions: every read names the workspace, the deal and the contract id together, and a bot is refused on every route.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import type http from "node:http";
import path from "node:path";
import type { AppConfig } from "./config.ts";
import { ContractStore, TERMINAL, type ContractRow, type ContractStatus, type RemoteNote, type Signer, type StoredDoc } from "./contract-store.ts";
import { applyOverrides, clean, fillFields, readDealShare, templateByKey, templateId, TEMPLATES, valuesForRole, type DealFacts, type OriginatorState, type PersonFacts, type TemplateDef } from "./contract-templates.ts";
import type { Crm } from "./crm-routes.ts";
import { isRecordId, isWorkspace, TwentyError, type TwentyClient, type Workspace } from "./crm-twenty.ts";
import { createDocusealClient, docusealTime, DocusealError, SUBMISSION_ID, type DocusealApi, type SubmissionInfo } from "./docuseal.ts";
import { normEmail } from "./ids.ts";
import { HttpError, type Store, type User } from "./store.ts";
import { workspaceList } from "./workspaces.ts";

type Caller = User & { bot?: unknown; via?: string };
type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

export const WEBHOOK_MAX_BYTES = 256 * 1024;
const EXPIRES_DAYS = 30;
const MAX_SIGNERS = 5;
/** One plain address: ASCII letters, digits and the usual local-part signs, a dotted domain. No comma, space, quote, angle bracket, semicolon or control character. */
const EMAIL = /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;
export const validEmail = (v: unknown): v is string => typeof v === "string" && v.length <= 254 && EMAIL.test(v) && !v.includes("..") && !v.startsWith(".") && !v.includes(".@");
const CONTRACT_ID = /^ct_[A-Za-z0-9]{12}$/;
const STALE_MS = 10 * 60_000;
/** Check status: one call per contract in 30 seconds, and twenty per person in ten minutes. */
const CHECK_GAP_MS = 30_000;
const CHECK_USER_MAX = 20;
const CHECK_USER_WINDOW_MS = 10 * 60_000;
/** The expiry is the end of the day (UTC) thirty days on, so the summary the sender saw and the send agree unless midnight passes between them. */
export const expireAtFor = (ms: number): string => {
  const d = new Date(ms + EXPIRES_DAYS * 86_400_000);
  d.setUTCHours(23, 59, 59, 0);
  return docusealTime(d);
};
/** A request body that is not a JSON object (null, a list, a number, a string) is a 400. */
const asObject = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, "The body must be a JSON object.");
  return v as Record<string, unknown>;
};

/** The directory of one contract under the contracts folder, or throws. Only a known workspace and an id of our own shape reach the file system. */
export function contractDir(root: string, workspace: string, id: string): string {
  if (!isWorkspace(workspace) || !CONTRACT_ID.test(id)) throw new HttpError(400, "Not a contract.");
  const base = path.resolve(root);
  const dir = path.join(base, workspace, id);
  const rel = path.relative(base, dir);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new HttpError(400, "Not a contract.");
  return dir;
}

/** A stored relative path, resolved and held inside the contracts folder. Null when it points anywhere else. */
export function insideRoot(root: string, stored: string | null): string | null {
  if (!stored) return null;
  const base = path.resolve(root);
  const full = path.resolve(base, stored);
  const rel = path.relative(base, full);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? full : null;
}

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const line = (v: string) => v.replace(/\r?\n+/g, " ").replace(/^([#>*\-+])/, "\\$1").trim();
const sorted = (o: Record<string, string>) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));

/**
 * What goes to DocuSeal, built the same way for the preview and for the send, and its hash. One signer per role, values only to the role they belong to.
 * The hash is over Kritt's canonical JSON of {template_id, send_email, expire_at, submitters} (keys in a fixed order), not over the bytes sent on the wire.
 */
export function buildPayload(def: TemplateDef, c: Pick<ContractRow, "signers" | "fields">, tid: string, expireAt: string): { template_id: string; send_email: true; expire_at: string; submitters: { name: string; email: string; role: string; values: Record<string, string> }[]; missing_roles: string[]; hash: string } {
  const missing_roles = def.roles.filter((r) => !c.signers.some((s) => s.role === r));
  const submitters = def.roles.flatMap((role, i) => {
    const s = c.signers.find((x) => x.role === role);
    return s ? [{ name: s.name, email: s.email, role, values: sorted(valuesForRole(def, c.fields, i)) }] : [];
  });
  return { template_id: tid, send_email: true, expire_at: expireAt, submitters, missing_roles, hash: sha256(JSON.stringify({ template_id: tid, send_email: true, expire_at: expireAt, submitters })) };
}

export function createContractRoutes(deps: { store: Store; config: AppConfig; crm: Crm; api?: DocusealApi; now?: () => Date }) {
  const { store, config, crm } = deps;
  const cfg = config.docuseal;
  const api: DocusealApi | null = deps.api ?? (cfg ? createDocusealClient(cfg) : null);
  const contracts = new ContractStore(store.database);
  const nowIso = () => (deps.now?.() ?? new Date()).toISOString();
  const nowMs = () => (deps.now?.() ?? new Date()).getTime();
  const enabled = Boolean(cfg && api);
  /** One send, void or edit decision per contract at a time. */
  const busy = new Set<string>();
  const locks = new Map<string, Promise<unknown>>();
  const lastCheck = new Map<string, number>();
  const manualCheck = new Map<string, number>();
  const userChecks = new Map<string, number[]>();

  const needOn = (): DocusealApi => {
    if (!enabled || !api) throw new HttpError(404, "Contracts are not switched on.");
    return api;
  };
  const wsOf = (value: unknown, id?: unknown): { ws: Workspace; deal: string } => {
    if (!isWorkspace(value)) throw new HttpError(400, `Workspace must be ${workspaceList()}.`);
    if (!isRecordId(id)) throw new HttpError(400, "Not a deal id.");
    return { ws: value, deal: id };
  };
  /** The log keeps the opaque id of the person who acted; the name is looked up when it is read, and is gone with the account. */
  const actorLabel = (actor: string): string => {
    if (actor === "docuseal" || actor === "kritt") return actor;
    const u = store.userById(actor);
    return u ? u.name || u.email : "[erased]";
  };
  const via = (me: Caller) => (me.via === "session" ? "session" : "token");

  /** May this caller send, void or check: the owner of the platform, or a partner of this workspace, signed in with the browser. */
  const maySend = (me: Caller, ws: string) => me.via === "session" && !me.bot && me.status === "active" && (store.spaces.isPlatformOwner(me.id) || store.spaces.isPartner(me.id, ws));

  /**
   * The contract as it goes out: an originator field always holds the originator that is CONFIRMED on the deal right now, or nothing. A claim waiting for the
   * owner, no originator, a rejected claim, or an originator changed since the draft: the stored value is never used. Also says which of the three it is.
   */
  const effective = (c: ContractRow): { c: ContractRow; originator: OriginatorState | null } => {
    const def = templateByKey(c.template_key);
    const fields = def?.fields.filter((f) => f.source === "deal.originator") ?? [];
    if (!def || !fields.length || !c.deal_id) return { c, originator: null };
    const share = readDealShare(store.database, c.workspace, c.deal_id);
    const next = { ...c.fields };
    for (const f of fields) {
      if (share.originator) next[f.name] = share.originator;
      else delete next[f.name];
    }
    return { c: { ...c, fields: next }, originator: share.originator_state };
  };

  const preview = (c0: ContractRow) => {
    const { c, originator } = effective(c0);
    const def = templateByKey(c.template_key);
    const tid = def ? templateId(cfg?.templateIds ?? {}, def.key, c.workspace) : null;
    if (c.status !== "draft" || !def || !tid) return null;
    const p = buildPayload(def, c, tid, expireAtFor(nowMs()));
    return { originator, template_id: p.template_id, send_email: p.send_email, expire_at: p.expire_at, submitters: p.submitters, missing_roles: p.missing_roles, payload_hash: p.hash };
  };

  const view = (c: ContractRow) => ({
    id: c.id, workspace: c.workspace, deal_id: c.deal_id, person: c.person_name || c.person_email ? { name: c.person_name, email: c.person_email } : null, template_key: c.template_key,
    template_label: templateByKey(c.template_key)?.label ?? c.template_key, title: c.title, status: c.status, signers: c.signers, fields: c.fields, rev: c.rev, preview: preview(c),
    created_at: c.created_at, updated_at: c.updated_at, sent_at: c.sent_at, completed_at: c.completed_at,
    remote_note: c.remote_note, files: c.status === "signed" && c.signed_path ? { signed_sha256: c.signed_sha256, audit_sha256: c.audit_sha256, has_audit: Boolean(c.audit_path), documents: c.documents.map((d) => ({ name: d.name, sha256: d.sha256 })) } : null,
  });

  function client(userId: string, ws: Workspace): TwentyClient | null {
    return crm.enabled() ? crm.clientFor(userId, null, ws) : null;
  }

  async function dealFacts(userId: string, ws: Workspace, dealId: string): Promise<DealFacts> {
    const c = client(userId, ws);
    if (!c) throw new HttpError(404, "That CRM workspace is not switched on.");
    try {
      const d = await c.getDeal(dealId);
      const company = d.companyId ? ((await c.companyNames([d.companyId])).get(d.companyId)?.name ?? "") : "";
      const share = readDealShare(store.database, ws, dealId);
      return { name: d.name, company, originator: share.originator, shareLines: share.lines };
    } catch (error) {
      if (error instanceof TwentyError) throw new HttpError(error.status === 404 ? 404 : 502, error.status === 0 ? "Twenty did not answer. Try again in a moment." : error.message);
      throw error;
    }
  }

  function parseSigners(def: TemplateDef, value: unknown): Signer[] {
    if (!Array.isArray(value)) throw new HttpError(400, "signers is a list.");
    if (value.length > MAX_SIGNERS) throw new HttpError(400, `At most ${MAX_SIGNERS} signers.`);
    const seen = new Set<string>();
    return value.map((raw) => {
      const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const name = clean(o.name, 120);
      const email = typeof o.email === "string" ? normEmail(o.email.trim()) : "";
      const role = clean(o.role, 100);
      if (!name) throw new HttpError(400, "Each signer needs a name.");
      if (!validEmail(email)) throw new HttpError(400, "Each signer needs one plain email address.");
      if (!def.roles.includes(role)) throw new HttpError(400, `A signer's role is one of: ${def.roles.join(", ")}.`);
      if (seen.has(role)) throw new HttpError(400, "Each role has one signer.");
      seen.add(role);
      return { name, email, role, signed_at: null };
    });
  }

  function parsePerson(value: unknown): { facts: PersonFacts | null; name: string | null; email: string | null } {
    if (value === undefined || value === null) return { facts: null, name: null, email: null };
    const o = typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    if (!o) throw new HttpError(400, "person is an object with a name and an email.");
    const name = clean(o.name, 120);
    const rawEmail = typeof o.email === "string" ? o.email.trim() : "";
    const email = rawEmail ? normEmail(rawEmail) : "";
    if (email && !validEmail(email)) throw new HttpError(400, "The person's email is not one plain email address.");
    return { facts: { name, email, tier: clean(o.tier, 60), title: clean(o.title, 120) }, name: name || null, email: email || null };
  }

  // ---- files on the data share ----

  /** Writes under the contract's own folder, through a temporary name. Returns the path relative to the contracts folder. */
  function writeFile(dir: string, name: string, bytes: Buffer): string {
    mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${name}.tmp`);
    writeFileSync(tmp, bytes, { mode: 0o640 });
    renameSync(tmp, path.join(dir, name));
    return path.relative(path.resolve(config.contractsDir), path.join(dir, name)).split(path.sep).join("/");
  }

  // ---- bringing a contract in line with DocuSeal ----

  const statusFrom = (info: SubmissionInfo, cur: ContractStatus): ContractStatus => {
    if (info.status === "completed") return "signed";
    if (info.status === "declined") return "declined";
    if (info.status === "expired") return "expired";
    if (info.status === "pending" && info.submitters.some((s) => s.status && !["sent", "awaiting", "pending"].includes(s.status.toLowerCase()))) return "viewed";
    return cur === "viewed" ? "viewed" : "sent";
  };
  const mergeSigners = (own: Signer[], info: SubmissionInfo): Signer[] =>
    own.map((s) => {
      const hit = info.submitters.find((x) => x.email === s.email && (!x.role || x.role === s.role)) ?? info.submitters.find((x) => x.email === s.email);
      return { ...s, signed_at: s.signed_at ?? (hit?.completed_at || null) };
    });

  /** The note on the Twenty deal when a contract is signed. Best effort: a failure is written to the log of the contract and never undoes the signature. */
  async function noteOnDeal(c: ContractRow): Promise<void> {
    const ws = c.workspace as Workspace;
    const tw = isWorkspace(ws) && c.deal_id ? client(c.created_by, ws) : null;
    if (!tw || !c.deal_id) {
      contracts.log(c.id, c.workspace, "twenty_note_skipped", null, "kritt", "system", nowIso(), { reason: "no deal or CRM workspace off" });
      return;
    }
    try {
      const deal = await tw.getDeal(c.deal_id);
      const signers = c.signers.map((s) => `- ${line(s.name)} (${line(s.role)}): ${s.signed_at ?? "signed"}`).join("\n");
      const md = [`Contract signed: ${line(c.title)}`, "", `Template: ${line(templateByKey(c.template_key)?.label ?? c.template_key)}`, "Signers:", signers, "", `SHA-256 of the signed PDF: ${c.signed_sha256}`, `SHA-256 of the audit log: ${c.audit_sha256}`, "The signed copy is kept in Kritt."].join("\n");
      const noteId = await tw.createNote(`Contract signed: ${c.title}`, md);
      await tw.ensureNoteTargets(noteId, { companyId: deal.companyId, opportunityId: c.deal_id });
      contracts.log(c.id, c.workspace, "twenty_note", null, "kritt", "system", nowIso(), { note_id: noteId });
    } catch (error) {
      contracts.log(c.id, c.workspace, "twenty_note_failed", null, "kritt", "system", nowIso(), { error: error instanceof Error ? error.message.slice(0, 200) : "error" });
    }
  }

  /** One job at a time per contract: a sync, a void. The work gets no second lock, so it must not call withLock again. */
  function withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const prev = locks.get(key) ?? Promise.resolve();
    const mine = prev.catch(() => {}).then(work);
    locks.set(key, mine);
    return mine.finally(() => {
      if (locks.get(key) === mine) locks.delete(key);
    });
  }

  /** The signing service no longer has this submission: the contract is withdrawn here, with the reason in the log. */
  function goneAtDocuseal(c: ContractRow, actor: string, channel: string, reason: string): ContractRow {
    const t = nowIso();
    if (contracts.advance(c.workspace, c.id, "voided", c.signers, t)) {
      contracts.setRemoteNote(c.workspace, c.id, null);
      contracts.log(c.id, c.workspace, "voided", "voided", actor, channel, t, { reason });
    }
    return contracts.get(c.workspace, c.id) ?? c;
  }
  const setNote = (c: ContractRow, note: RemoteNote | null) => {
    if (JSON.stringify(c.remote_note) !== JSON.stringify(note)) contracts.setRemoteNote(c.workspace, c.id, note);
  };

  /**
   * Reads the submission from DocuSeal and brings the contract in line with it. The status always comes from DocuSeal, never from the caller. A repeat changes
   * nothing. When the submission is complete every signed document and the audit log are downloaded, written under the contracts folder and hashed, before the
   * status moves; if any of that fails nothing is stored and the contract stays as it was, with the reason on it. The caller holds the lock.
   */
  async function syncInner(c0: ContractRow, actor: string, channel: string): Promise<ContractRow> {
    const api2 = needOn();
    const c = contracts.get(c0.workspace, c0.id);
    if (!c || !c.docuseal_submission_id || TERMINAL.includes(c.status)) return c ?? c0;
    let info: SubmissionInfo;
    try {
      info = await api2.getSubmission(c.docuseal_submission_id);
    } catch (error) {
      // Not found there: the submission is gone, and so is the contract.
      if (error instanceof DocusealError && error.status === 404) return goneAtDocuseal(c, actor, channel, "not found at the signing service");
      throw error;
    }
    if (info.archived && info.status === "pending") return goneAtDocuseal(c, actor, channel, "archived at the signing service");
    const signers = mergeSigners(c.signers, info);
    const next = statusFrom(info, c.status);
    const t = nowIso();
    if (info.status === "unknown") {
      // A status word Kritt does not know: the status stays, the word is shown and logged once, and nothing is blocked.
      if (c.remote_note?.kind !== "unknown_status" || c.remote_note.raw !== info.raw_status) contracts.log(c.id, c.workspace, "unknown_status", null, actor, channel, t, { raw: info.raw_status.slice(0, 40) });
      setNote(c, { kind: "unknown_status", raw: info.raw_status.slice(0, 40) });
    }
    if (next === "signed") {
      try {
        const docs = await api2.downloadSigned(c.docuseal_submission_id);
        const audit = await api2.downloadAudit(c.docuseal_submission_id);
        const dir = contractDir(config.contractsDir, c.workspace, c.id);
        const stored: StoredDoc[] = docs.map((d, i) => ({ name: d.name, combined: d.combined, sha256: sha256(d.bytes), path: writeFile(dir, i === 0 ? "signed.pdf" : `document-${i + 1}.pdf`, d.bytes) }));
        const audit_path = writeFile(dir, "audit.pdf", audit);
        const moved = contracts.advance(c.workspace, c.id, "signed", signers, t, { signed_path: stored[0].path, audit_path, signed_sha256: stored[0].sha256, audit_sha256: sha256(audit), documents: stored });
        if (moved) {
          contracts.setRemoteNote(c.workspace, c.id, null);
          contracts.log(c.id, c.workspace, "signed", "signed", actor, channel, t, { documents: stored.map((d) => ({ name: d.name, sha256: d.sha256 })), audit_sha256: sha256(audit) });
          await noteOnDeal(contracts.get(c.workspace, c.id)!);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message.slice(0, 200) : "error";
        setNote(c, { kind: "completion_failed", reason });
        contracts.log(c.id, c.workspace, "completion_failed", null, actor, channel, t, { reason });
        throw new DocusealError(502, `Completion could not be stored: ${reason}`);
      }
    } else if (next !== c.status) {
      if (contracts.advance(c.workspace, c.id, next, signers, t)) contracts.log(c.id, c.workspace, next, next, actor, channel, t);
      if (info.status !== "unknown") contracts.setRemoteNote(c.workspace, c.id, null);
    } else {
      if (JSON.stringify(signers) !== JSON.stringify(c.signers)) contracts.setSigners(c.workspace, c.id, signers, t);
      if (info.status !== "unknown") setNote(c, null);
    }
    return contracts.get(c.workspace, c.id) ?? c;
  }
  const sync = (c0: ContractRow, actor: string, channel: string): Promise<ContractRow> => withLock(c0.id, () => syncInner(c0, actor, channel));

  const docuseal = <T>(work: () => Promise<T>): Promise<T> =>
    work().catch((error) => {
      if (error instanceof DocusealError) throw new HttpError(error.status === 400 || error.status === 409 ? error.status : error.status === 404 ? 404 : 502, error.message);
      throw error;
    });

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireHuman: (user: User | null) => User;
    requireSession: (user: User | null) => User;
    readJson: <T>(req: http.IncomingMessage) => Promise<T>;
    readRaw: (req: http.IncomingMessage, limit: number) => Promise<Buffer>;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    const { on, requireHuman, requireSession, readJson, readRaw, send } = h;
    const person = (user: User | null) => requireHuman(user) as Caller;
    const found = (ws: string, deal: string, cid: string): ContractRow => {
      const c = contracts.forDeal(ws, deal, cid);
      if (!c) throw new HttpError(404, "Contract not found");
      return c;
    };

    on("GET", "/api/deal-cases/:ws/:id/contracts", async (_req, res, _url, p, user) => {
      const me = person(user);
      needOn();
      const { ws, deal } = wsOf(p.ws, p.id);
      const ids = cfg!.templateIds;
      send(res, 200, {
        enabled: true,
        can_send: maySend(me, ws),
        templates: TEMPLATES.map((t) => ({ key: t.key, label: t.label, roles: t.roles, fields: t.fields.map((f) => ({ name: f.name, label: f.label })), configured: templateId(ids, t.key, ws) !== null })),
        contracts: contracts.listForDeal(ws, deal).map(view),
      });
    });

    on("POST", "/api/deal-cases/:ws/:id/contracts", async (req, res, _url, p, user) => {
      const me = person(user);
      needOn();
      const { ws, deal } = wsOf(p.ws, p.id);
      const body = asObject(await readJson<unknown>(req));
      const def = templateByKey(body.template_key);
      if (!def) throw new HttpError(400, `template_key is one of: ${TEMPLATES.map((t) => t.key).join(", ")}.`);
      const who1 = parsePerson(body.person);
      const facts = await dealFacts(me.id, ws, deal);
      const filled = fillFields(def, facts, who1.facts);
      const fields = applyOverrides(def, filled.values, body.fields);
      let signers = body.signers === undefined ? [] : parseSigners(def, body.signers);
      // The counterparty is the person, unless the caller named signers.
      if (body.signers === undefined && who1.name && who1.email && def.roles[1]) signers = [{ name: who1.name, email: who1.email, role: def.roles[1], signed_at: null }];
      const title = clean(body.title, 200) || `${def.label} - ${facts.name}`.slice(0, 200);
      const c = contracts.create({ workspace: ws, deal_id: deal, person_name: who1.name, person_email: who1.email, template_key: def.key, title, signers, fields, created_by: me.id, now: nowIso() });
      contracts.log(c.id, ws, "created", "draft", me.id, via(me), nowIso(), { template: def.key, missing: filled.missing });
      send(res, 201, { contract: view(c), missing: filled.missing });
    });

    on("GET", "/api/deal-cases/:ws/:id/contracts/:cid", async (_req, res, _url, p, user) => {
      person(user);
      needOn();
      const { ws, deal } = wsOf(p.ws, p.id);
      let c = found(ws, deal, p.cid);
      // Opened while still waiting after ten minutes: look at DocuSeal, in case the webhook never came. At most once in ten minutes per contract.
      if ((c.status === "sent" || c.status === "viewed") && c.sent_at && nowMs() - Date.parse(c.sent_at) > STALE_MS && nowMs() - (lastCheck.get(c.id) ?? 0) > STALE_MS) {
        lastCheck.set(c.id, nowMs());
        try {
          c = await sync(c, "kritt", "open");
        } catch {
          /* the page still shows what Kritt knows */
        }
      }
      send(res, 200, { contract: view(c), events: contracts.events(ws, c.id).map((e) => ({ id: e.id, event: e.event, status: e.status, actor: actorLabel(e.actor), via: e.via, at: e.at })) });
    });

    on("PATCH", "/api/deal-cases/:ws/:id/contracts/:cid", async (req, res, _url, p, user) => {
      const me = person(user);
      needOn();
      const { ws, deal } = wsOf(p.ws, p.id);
      const body = asObject(await readJson<unknown>(req));
      // From here to the write there is no await: a send that starts takes its lock and reads the row before or after this block, never between.
      if (busy.has(p.cid)) throw new HttpError(409, "This contract is being sent. It cannot be changed now.");
      const c = found(ws, deal, p.cid);
      const def = templateByKey(c.template_key);
      if (!def) throw new HttpError(409, "This contract's template is gone.");
      const patch: Parameters<ContractStore["updateDraft"]>[2] = {};
      if (body.title !== undefined) patch.title = clean(body.title, 200) || c.title;
      if (body.signers !== undefined) patch.signers = parseSigners(def, body.signers);
      if (body.fields !== undefined) patch.fields = applyOverrides(def, c.fields, body.fields);
      if (body.person !== undefined) {
        const w = parsePerson(body.person);
        patch.person_name = w.name;
        patch.person_email = w.email;
      }
      if (!contracts.updateDraft(ws, c.id, patch, nowIso())) throw new HttpError(409, "Only a draft can be changed.");
      contracts.log(c.id, ws, "edited", "draft", me.id, via(me), nowIso(), { changed: Object.keys(patch) });
      send(res, 200, { contract: view(contracts.get(ws, c.id)!) });
    });

    on("POST", "/api/deal-cases/:ws/:id/contracts/:cid/send", async (req, res, _url, p, user) => {
      const me = requireSession(user) as Caller;
      needOn();
      const { ws, deal } = wsOf(p.ws, p.id);
      if (!maySend(me, ws)) throw new HttpError(403, "Only the owner and the partners of this workspace send contracts.");
      const body = asObject(await readJson<unknown>(req));
      if (busy.has(p.cid)) throw new HttpError(409, "This contract is being sent.");
      busy.add(p.cid);
      try {
        const c = found(ws, deal, p.cid);
        if (c.status !== "draft") throw new HttpError(409, "This contract was already sent.");
        const def = templateByKey(c.template_key);
        const tid = def ? templateId(cfg!.templateIds, def.key, ws) : null;
        if (!def || !tid) throw new HttpError(409, "This template is not set up for this workspace yet.");
        const payload = buildPayload(def, effective(c).c, tid, expireAtFor(nowMs()));
        if (payload.missing_roles.length) throw new HttpError(400, `Name a signer for every role first. Missing: ${payload.missing_roles.join(", ")}.`);
        if (typeof body.version !== "number" || typeof body.payload_hash !== "string") throw new HttpError(400, "Send the version and the hash of the summary you were shown.");
        if (body.version !== c.rev || body.payload_hash !== payload.hash) throw new HttpError(409, "This contract changed after you looked at it. Open it again and check it before sending.");
        // Each submitter carries our reference (the contract id and its place). A send whose answer was lost is found again by it, never repeated.
        const ref = (i: number) => `${c.id}:${i}`;
        const existing = async (): Promise<string | null> => {
          for (const id of await api!.findByReference(ref(0))) {
            const info = await api!.getSubmission(id).catch(() => null);
            if (info && !info.archived) return id;
          }
          return null;
        };
        let submissionId = await docuseal(existing); // a lookup that fails stops the send: nothing is created on a guess
        let adopted = Boolean(submissionId);
        let tplInfo: { name: string; updated_at: string } | null = null;
        if (!submissionId) {
          tplInfo = await api!.getTemplate(tid);
          try {
            const out = await docuseal(() => api!.createSubmission({ templateId: tid, sendEmail: true, expireAt: payload.expire_at, submitters: payload.submitters.map((s, i) => ({ ...s, externalId: ref(i) })) }));
            submissionId = out.submission_id;
          } catch (error) {
            // No answer, or a server error: it may have been created anyway. Look once more before giving up.
            const lost = error instanceof HttpError && (error.status >= 500 || error.status === 502);
            const again = lost ? await existing().catch(() => null) : null;
            if (!again) {
              contracts.log(c.id, ws, "send_failed", "draft", me.id, "session", nowIso(), { error: error instanceof Error ? error.message.slice(0, 200) : "error" });
              throw error;
            }
            submissionId = again;
            adopted = true;
          }
        }
        const t = nowIso();
        const signers = payload.submitters.map((s) => ({ name: s.name, email: s.email, role: s.role, signed_at: null }));
        if (!contracts.markSent(ws, c.id, c.rev, submissionId!, signers, payload.hash, t)) {
          if (!adopted) await api!.voidSubmission(submissionId!).catch(() => {});
          throw new HttpError(409, "This contract changed while it was being sent. The submission was withdrawn.");
        }
        // The record of exactly what went out: it is in the append-only log and cannot be edited.
        contracts.log(c.id, ws, "sent", "sent", me.id, "session", t, { submission_id: submissionId, adopted, template_id: tid, template_name: tplInfo?.name ?? null, template_updated_at: tplInfo?.updated_at ?? null, send_email: payload.send_email, expire_at: payload.expire_at, submitters: payload.submitters, payload_hash: payload.hash, hash_over: "Kritt's canonical JSON of {template_id, send_email, expire_at, submitters}, not the wire bytes" });
      } finally {
        busy.delete(p.cid);
      }
      send(res, 200, { contract: view(contracts.get(ws, p.cid)!) });
    });

    on("POST", "/api/deal-cases/:ws/:id/contracts/:cid/check", async (_req, res, _url, p, user) => {
      const me = requireSession(user) as Caller;
      needOn();
      const { ws, deal } = wsOf(p.ws, p.id);
      if (!maySend(me, ws)) throw new HttpError(403, "Only the owner and the partners of this workspace check contracts.");
      const c = found(ws, deal, p.cid);
      // One call per contract in 30 seconds, twenty per person in ten minutes.
      const now = nowMs();
      if (now - (manualCheck.get(c.id) ?? 0) < CHECK_GAP_MS) throw new HttpError(429, "This contract was checked a moment ago. Try again in half a minute.");
      const mine = (userChecks.get(me.id) ?? []).filter((x) => now - x < CHECK_USER_WINDOW_MS);
      if (mine.length >= CHECK_USER_MAX) throw new HttpError(429, "Too many status checks. Try again in a few minutes.");
      manualCheck.set(c.id, now);
      userChecks.set(me.id, [...mine, now]);
      lastCheck.set(c.id, now);
      const before = c.status;
      const after = await docuseal(() => sync(c, me.id, "session"));
      send(res, 200, { contract: view(after), changed: after.status !== before });
    });

    on("POST", "/api/deal-cases/:ws/:id/contracts/:cid/void", async (_req, res, _url, p, user) => {
      const me = requireSession(user) as Caller;
      needOn();
      const { ws, deal } = wsOf(p.ws, p.id);
      if (!maySend(me, ws)) throw new HttpError(403, "Only the owner and the partners of this workspace void contracts.");
      const first = found(ws, deal, p.cid);
      if (TERMINAL.includes(first.status)) throw new HttpError(409, "This contract is closed.");
      if (busy.has(first.id)) throw new HttpError(409, "This contract is being changed.");
      busy.add(first.id);
      let answer: { status: number; body: unknown } = { status: 200, body: null };
      try {
        // Inside the contract's lock, the same one a sync takes: a completion cannot land between the look and the archive.
        await withLock(first.id, async () => {
          const c = found(ws, deal, p.cid);
          if (TERMINAL.includes(c.status)) throw new HttpError(409, "This contract is closed.");
          const closedHere = async (why: string) => {
            const after = await docuseal(() => syncInner(c, me.id, "session"));
            answer = { status: 409, body: { error: why, contract: view(after) } };
          };
          if (c.docuseal_submission_id) {
            const sid = c.docuseal_submission_id;
            // DocuSeal is asked first. Already signed (or declined, or expired) there: it is recorded as it is and never archived.
            let info: SubmissionInfo;
            try {
              info = await docuseal(() => api!.getSubmission(sid));
            } catch (error) {
              if (error instanceof HttpError && error.status === 404) {
                goneAtDocuseal(c, me.id, "session", "not found at the signing service");
                answer = { status: 200, body: { contract: view(contracts.get(ws, c.id)!) } };
                return;
              }
              throw error;
            }
            if (info.status === "completed") return closedHere("This contract was already signed. It is now recorded as signed and cannot be voided.");
            if (info.status === "declined" || info.status === "expired") return closedHere("This contract is already closed at the signing service. It was brought up to date and not voided.");
            // Pending, or a status word Kritt does not know: the void goes ahead.
            try {
              await docuseal(() => api!.voidSubmission(sid));
            } catch (error) {
              if (!(error instanceof HttpError && error.status === 404)) throw error;
            }
            // And look again: a signature may have landed between the first look and the archive.
            const again = await api!.getSubmission(sid).catch(() => null);
            if (again && again.status === "completed") return closedHere("This contract was signed while it was being voided. It is recorded as signed, not voided.");
          }
          const t = nowIso();
          if (!contracts.advance(ws, c.id, "voided", c.signers, t)) throw new HttpError(409, "This contract is closed.");
          contracts.log(c.id, ws, "voided", "voided", me.id, "session", t);
          answer = { status: 200, body: { contract: view(contracts.get(ws, c.id)!) } };
        });
      } finally {
        busy.delete(first.id);
      }
      send(res, answer.status, answer.body);
    });

    const download = (kind: "signed" | "audit") => async (_req: http.IncomingMessage, res: http.ServerResponse, url: URL, p: Record<string, string>, user: User | null) => {
      const me = person(user);
      needOn();
      const { ws, deal } = wsOf(p.ws, p.id);
      const c = found(ws, deal, p.cid);
      let stored: string | null = kind === "audit" ? c.audit_path : c.signed_path;
      let want: string | null = kind === "audit" ? c.audit_sha256 : c.signed_sha256;
      let name = `${c.id}-${kind}.pdf`;
      if (kind === "signed" && url.searchParams.has("doc")) {
        const n = Number(url.searchParams.get("doc"));
        const d = Number.isInteger(n) && n >= 1 ? c.documents[n - 1] : undefined;
        if (!d) throw new HttpError(404, "There is no such document.");
        stored = d.path;
        want = d.sha256;
        name = `${c.id}-signed-${n}.pdf`;
      }
      const file = c.status === "signed" ? insideRoot(config.contractsDir, stored) : null;
      if (!file || !want || !existsSync(file)) throw new HttpError(404, "There is no signed file for this contract.");
      // The stored hash is checked before a byte leaves: a file changed on the share is refused, not served.
      const hash = createHash("sha256");
      await new Promise<void>((ok, bad) => createReadStream(file).on("data", (d) => hash.update(d)).on("end", () => ok()).on("error", bad));
      if (hash.digest("hex") !== want) throw new HttpError(500, "The stored file does not match its hash. It was not sent.");
      contracts.log(c.id, ws, `download_${kind}`, null, me.id, via(me), nowIso());
      res.writeHead(200, { "content-type": "application/pdf", "content-length": statSync(file).size, "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
      createReadStream(file).pipe(res);
    };
    on("GET", "/api/deal-cases/:ws/:id/contracts/:cid/pdf", download("signed"));
    on("GET", "/api/deal-cases/:ws/:id/contracts/:cid/audit", download("audit"));

    on("POST", "/api/contracts/webhook", async (req, res) => {
      const api2 = needOn();
      const raw = await readRaw(req, WEBHOOK_MAX_BYTES);
      if (!api2.verifyWebhook(req.headers, raw, nowMs())) throw new HttpError(401, "Not accepted.");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString("utf8"));
      } catch {
        throw new HttpError(400, "Not JSON.");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "The body must be a JSON object.");
      const body = parsed as Record<string, unknown>;
      const data = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? (body.data as Record<string, unknown>) : {};
      const sub = data.submission && typeof data.submission === "object" && !Array.isArray(data.submission) ? (data.submission as Record<string, unknown>) : null;
      const event = typeof body.event_type === "string" ? body.event_type : "";
      const rawId = sub ? sub.id : event.startsWith("submission.") ? data.id : undefined;
      const sid = typeof rawId === "number" || typeof rawId === "string" ? String(rawId) : "";
      const c = SUBMISSION_ID.test(sid) ? contracts.bySubmission(sid) : null;
      if (!c) {
        send(res, 200, { ok: true, ignored: true });
        return;
      }
      // The body only says which submission to look at. The status is read from DocuSeal.
      try {
        await sync(c, "docuseal", "webhook");
      } catch (error) {
        if (error instanceof DocusealError || error instanceof HttpError) {
          contracts.log(c.id, c.workspace, "sync_failed", null, "docuseal", "webhook", nowIso(), { error: error.message.slice(0, 200) });
          throw new HttpError(502, "The submission could not be read. DocuSeal may try again.");
        }
        throw error;
      }
      send(res, 200, { ok: true });
    });
  }

  return { mount, enabled: () => enabled, store: contracts, sync };
}
