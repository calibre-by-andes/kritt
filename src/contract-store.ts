// Contracts and their append-only log. A contract belongs to one workspace and, usually, one deal; every read here names the workspace (and the deal)
// so a record of one workspace is never reached with the path of another. Additive only: CREATE TABLE IF NOT EXISTS, nothing altered, nothing deleted.
// The files of a signed contract live on the data share (src/contract-routes.ts); this table keeps their paths and SHA-256 hashes.
import type { DatabaseSync } from "node:sqlite";
import { nid } from "./ids.ts";

export const CONTRACT_STATUSES = ["draft", "sent", "viewed", "signed", "declined", "expired", "voided"] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];
export const TERMINAL: ContractStatus[] = ["signed", "declined", "expired", "voided"];

const EVENT_TRIGGERS = `CREATE TRIGGER IF NOT EXISTS contract_events_no_update BEFORE UPDATE ON contract_events BEGIN SELECT RAISE(ABORT, 'contract_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS contract_events_no_delete BEFORE DELETE ON contract_events BEGIN SELECT RAISE(ABORT, 'contract_events is append-only'); END;`;

export const CONTRACTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  deal_id TEXT,
  person_name TEXT,
  person_email TEXT,
  template_key TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','sent','viewed','signed','declined','expired','voided')),
  signers_json TEXT NOT NULL DEFAULT '[]',
  fields_json TEXT NOT NULL DEFAULT '{}',
  docuseal_submission_id TEXT,
  signed_path TEXT,
  audit_path TEXT,
  signed_sha256 TEXT,
  audit_sha256 TEXT,
  documents_json TEXT NOT NULL DEFAULT '[]',
  sent_payload_hash TEXT,
  remote_note_json TEXT,
  rev INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS contracts_deal ON contracts(workspace, deal_id);
CREATE UNIQUE INDEX IF NOT EXISTS contracts_submission ON contracts(docuseal_submission_id) WHERE docuseal_submission_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS contract_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contract_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  event TEXT NOT NULL,
  status TEXT,
  actor TEXT NOT NULL,
  via TEXT NOT NULL,
  at TEXT NOT NULL,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS contract_events_contract ON contract_events(contract_id, id);
${EVENT_TRIGGERS}
`;

export type Signer = { name: string; email: string; role: string; signed_at: string | null };
export type ContractRow = {
  id: string; workspace: string; deal_id: string | null; person_name: string | null; person_email: string | null; template_key: string; title: string; status: ContractStatus;
  signers: Signer[]; fields: Record<string, string>; docuseal_submission_id: string | null; signed_path: string | null; audit_path: string | null; signed_sha256: string | null; audit_sha256: string | null;
  documents: StoredDoc[]; sent_payload_hash: string | null; remote_note: RemoteNote | null; rev: number;
  created_by: string; created_at: string; updated_at: string; sent_at: string | null; completed_at: string | null;
};
export type ContractEvent = { id: number; contract_id: string; event: string; status: string | null; actor: string; via: string; at: string; detail: unknown };

/** Something the page shows next to a contract that could not be brought in line with DocuSeal. Cleared by the next clean read. */
export type RemoteNote = { kind: "unknown_status"; raw: string } | { kind: "completion_failed"; reason: string };
export type StoredDoc = { name: string; path: string; sha256: string; combined: boolean };
type Raw = Omit<ContractRow, "signers" | "fields" | "documents" | "remote_note"> & { signers_json: string; fields_json: string; documents_json: string; remote_note_json: string | null };
const parse = <T>(text: string, fallback: T): T => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};
const shape = (r: Raw): ContractRow => {
  const { signers_json, fields_json, documents_json, remote_note_json, ...rest } = r;
  return { ...rest, remote_note: remote_note_json ? parse<RemoteNote | null>(remote_note_json, null) : null, documents: parse<StoredDoc[]>(documents_json, []), signers: parse<Signer[]>(signers_json, []), fields: parse<Record<string, string>>(fields_json, {}) };
};

export class ContractStore {
  constructor(private db: DatabaseSync) {
    db.exec(CONTRACTS_SCHEMA);
  }

  create(input: { workspace: string; deal_id: string | null; person_name: string | null; person_email: string | null; template_key: string; title: string; signers: Signer[]; fields: Record<string, string>; created_by: string; now: string }): ContractRow {
    const id = `ct_${nid("x").slice(2).replace(/[^A-Za-z0-9]/g, "x")}`; // twelve letters and digits: safe as a folder name
    this.db.prepare("INSERT INTO contracts (id, workspace, deal_id, person_name, person_email, template_key, title, status, signers_json, fields_json, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)")
      .run(id, input.workspace, input.deal_id, input.person_name, input.person_email, input.template_key, input.title, JSON.stringify(input.signers), JSON.stringify(input.fields), input.created_by, input.now, input.now);
    return this.get(input.workspace, id)!;
  }

  /** One contract, by workspace and id. Null in any other workspace. */
  get(workspace: string, id: string): ContractRow | null {
    const r = this.db.prepare("SELECT * FROM contracts WHERE workspace = ? AND id = ?").get(workspace, id) as Raw | undefined;
    return r ? shape(r) : null;
  }

  /** One contract of one deal: the workspace, the deal and the id must all match. */
  forDeal(workspace: string, dealId: string, id: string): ContractRow | null {
    const r = this.db.prepare("SELECT * FROM contracts WHERE workspace = ? AND deal_id = ? AND id = ?").get(workspace, dealId, id) as Raw | undefined;
    return r ? shape(r) : null;
  }

  listForDeal(workspace: string, dealId: string): ContractRow[] {
    return (this.db.prepare("SELECT * FROM contracts WHERE workspace = ? AND deal_id = ? ORDER BY created_at DESC, id").all(workspace, dealId) as Raw[]).map(shape);
  }

  /** The contract a DocuSeal submission belongs to. The submission id is unique across workspaces. */
  bySubmission(submissionId: string): ContractRow | null {
    const r = this.db.prepare("SELECT * FROM contracts WHERE docuseal_submission_id = ?").get(submissionId) as Raw | undefined;
    return r ? shape(r) : null;
  }

  /** Edits a draft. Returns false when the contract is no longer a draft. */
  updateDraft(workspace: string, id: string, patch: { title?: string; signers?: Signer[]; fields?: Record<string, string>; person_name?: string | null; person_email?: string | null }, now: string): boolean {
    const cur = this.get(workspace, id);
    if (!cur || cur.status !== "draft") return false;
    const r = this.db.prepare("UPDATE contracts SET title = ?, signers_json = ?, fields_json = ?, person_name = ?, person_email = ?, updated_at = ?, rev = rev + 1 WHERE workspace = ? AND id = ? AND status = 'draft'")
      .run(patch.title ?? cur.title, JSON.stringify(patch.signers ?? cur.signers), JSON.stringify(patch.fields ?? cur.fields), patch.person_name === undefined ? cur.person_name : patch.person_name, patch.person_email === undefined ? cur.person_email : patch.person_email, now, workspace, id);
    return Number(r.changes) === 1;
  }

  /** Draft to sent, once: false when it was not a draft (a second send changes nothing). */
  markSent(workspace: string, id: string, rev: number, submissionId: string, signers: Signer[], payloadHash: string, now: string): boolean {
    // Only the version that was sent: an edit that landed in between makes this fail, and the caller withdraws the submission.
    const r = this.db.prepare("UPDATE contracts SET status = 'sent', docuseal_submission_id = ?, signers_json = ?, sent_payload_hash = ?, sent_at = ?, updated_at = ?, rev = rev + 1 WHERE workspace = ? AND id = ? AND status = 'draft' AND rev = ?").run(submissionId, JSON.stringify(signers), payloadHash, now, now, workspace, id, rev);
    return Number(r.changes) === 1;
  }

  /** Moves the status on, never back: a terminal status is final, and viewed does not replace a later one. */
  advance(workspace: string, id: string, to: ContractStatus, signers: Signer[], now: string, extra: { signed_path?: string; audit_path?: string; signed_sha256?: string; audit_sha256?: string; documents?: StoredDoc[] } = {}): boolean {
    const cur = this.get(workspace, id);
    if (!cur || TERMINAL.includes(cur.status)) return false;
    if (CONTRACT_STATUSES.indexOf(to) < CONTRACT_STATUSES.indexOf(cur.status)) return false;
    const done = TERMINAL.includes(to);
    const r = this.db.prepare("UPDATE contracts SET status = ?, signers_json = ?, signed_path = COALESCE(?, signed_path), audit_path = COALESCE(?, audit_path), signed_sha256 = COALESCE(?, signed_sha256), audit_sha256 = COALESCE(?, audit_sha256), documents_json = COALESCE(?, documents_json), completed_at = CASE WHEN ? THEN ? ELSE completed_at END, updated_at = ? WHERE workspace = ? AND id = ? AND status = ?")
      .run(to, JSON.stringify(signers), extra.signed_path ?? null, extra.audit_path ?? null, extra.signed_sha256 ?? null, extra.audit_sha256 ?? null, extra.documents ? JSON.stringify(extra.documents) : null, done ? 1 : 0, now, now, workspace, id, cur.status);
    return Number(r.changes) === 1;
  }

  setRemoteNote(workspace: string, id: string, note: RemoteNote | null): void {
    this.db.prepare("UPDATE contracts SET remote_note_json = ? WHERE workspace = ? AND id = ?").run(note ? JSON.stringify(note) : null, workspace, id);
  }

  /** Updates only the signers (a signature seen while the contract is still open). */
  setSigners(workspace: string, id: string, signers: Signer[], now: string): void {
    this.db.prepare("UPDATE contracts SET signers_json = ?, updated_at = ? WHERE workspace = ? AND id = ?").run(JSON.stringify(signers), now, workspace, id);
  }

  log(contractId: string, workspace: string, event: string, status: string | null, actor: string, via: string, now: string, detail?: unknown): void {
    this.db.prepare("INSERT INTO contract_events (contract_id, workspace, event, status, actor, via, at, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(contractId, workspace, event, status, actor, via, now, detail === undefined ? null : JSON.stringify(detail));
  }

  events(workspace: string, contractId: string): ContractEvent[] {
    return (this.db.prepare("SELECT id, contract_id, event, status, actor, via, at, detail_json FROM contract_events WHERE workspace = ? AND contract_id = ? ORDER BY id").all(workspace, contractId) as (Omit<ContractEvent, "detail"> & { detail_json: string | null })[]).map(({ detail_json, ...e }) => ({ ...e, detail: detail_json ? parse<unknown>(detail_json, null) : null }));
  }
}

/**
 * An account is deleted. Drafts it made go, and so do contracts it made and withdrew before they were ever sent: nothing was signed and nothing left Kritt.
 * Every other contract is a record of an agreement and stays, with its signers, files and hashes; the creator becomes "[erased]". On the events that remain, the
 * person's id as actor becomes "[erased]" too. The log is append-only for everyone else: this is the one place that lifts its triggers, inside the caller's
 * transaction, to remove a person from it (as src/erasure.ts does for case events). Safe to call when the tables do not exist yet.
 */
export function eraseUserContracts(db: DatabaseSync, userId: string): void {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'contracts'").get()) return;
  const drop = (db.prepare("SELECT id FROM contracts WHERE created_by = ? AND (status = 'draft' OR (status = 'voided' AND docuseal_submission_id IS NULL))").all(userId) as { id: string }[]).map((r) => r.id);
  db.exec("DROP TRIGGER IF EXISTS contract_events_no_update; DROP TRIGGER IF EXISTS contract_events_no_delete;");
  try {
    for (const id of drop) {
      db.prepare("DELETE FROM contract_events WHERE contract_id = ?").run(id);
      db.prepare("DELETE FROM contracts WHERE id = ?").run(id);
    }
    db.prepare("UPDATE contracts SET created_by = '[erased]' WHERE created_by = ?").run(userId);
    db.prepare("UPDATE contract_events SET actor = '[erased]' WHERE actor = ?").run(userId);
  } finally {
    db.exec(EVENT_TRIGGERS);
  }
}

/** An account merge: contracts and the actor on log events move to the account that stays. Lifts the append-only triggers inside the caller's transaction. */
export function moveUserContracts(db: DatabaseSync, fromId: string, toId: string): { contracts: number; events: number } {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'contracts'").get()) return { contracts: 0, events: 0 };
  db.exec("DROP TRIGGER IF EXISTS contract_events_no_update;");
  try {
    const c = db.prepare("UPDATE contracts SET created_by = ? WHERE created_by = ?").run(toId, fromId);
    const e = db.prepare("UPDATE contract_events SET actor = ? WHERE actor = ?").run(toId, fromId);
    return { contracts: Number(c.changes), events: Number(e.changes) };
  } finally {
    db.exec(EVENT_TRIGGERS);
  }
}

export function countUserContracts(db: DatabaseSync, userId: string): { contracts: number; events: number } {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'contracts'").get()) return { contracts: 0, events: 0 };
  const n = (sql: string) => Number((db.prepare(sql).get(userId) as { n: number }).n);
  return { contracts: n("SELECT COUNT(*) AS n FROM contracts WHERE created_by = ?"), events: n("SELECT COUNT(*) AS n FROM contract_events WHERE actor = ?") };
}
