import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  applyPatch,
  assertClientSafe,
  factorCheck,
  isConsentUtterance,
  projectClient,
  suggestFromGaps,
} from "./domain.ts";
import { CASES_SCHEMA, CaseStore } from "./cases-store.ts";
import { DEAL_CASES_SCHEMA, DealCaseStore } from "./deal-cases-store.ts";
import { migratePostits, POSTIT_SCHEMA, PostitStore } from "./postit-store.ts";
import { LIVE_SCHEMA, LiveStore, migrateLive } from "./live-store.ts";
import { WORKSTREAM_SCHEMA, WorkstreamStore } from "./workstream-store.ts";
import { SIGNAL_SCHEMA, SignalStore } from "./signal-store.ts";
import { GAP_SCHEMA, GapStore } from "./gap-store.ts";
import { VOICE_SCHEMA, VoiceStore } from "./voices.ts";
import { CaseNoteStore, NOTES_SCHEMA, likeNote } from "./case-notes-store.ts";
import { dropNote } from "./case-notes-drop.ts";
import { SELL_PROFILE_SCHEMA, SellProfileStore } from "./sell-profile-store.ts";
import { currentActor } from "./actor.ts";
import { ACTIVITY_SCHEMA, ActivityStore } from "./activity-store.ts";
import { CASE_EVENTS_SCHEMA, CaseEventStore } from "./case-events-store.ts";
import { PAGES_SCHEMA, PageStore } from "./page-store.ts";
import { PROPOSAL_SCHEMA, ProposalStore } from "./proposal-store.ts";
import { RECONCILE_SCHEMA, ReconcileStore } from "./reconcile-store.ts";
import { ERASURE_SCHEMA, ErasureStore } from "./erasure-store.ts";
import { PINS_SCHEMA, PinStore } from "./source-pins.ts";
import { SHELF_SCHEMA, ShelfStore } from "./shelf-store.ts";
import { eraseUserContracts } from "./contract-store.ts";
import { MANDATE_SCHEMA, MandateStore, migrateHardLines } from "./mandate-store.ts";
import { migrateFactorKeys } from "./migrate-keys.ts";
import { MethodStore, METHOD_SCHEMA, migrateIntents } from "./method-store.ts";
import { intentsFor, type Intent } from "./methodology/intents.ts";
import { BOT_SCHEMA, BotStore, migrateBots, type Bot } from "./bot-store.ts";
import { SPACES_SCHEMA, SpaceStore } from "./spaces-store.ts";
import { DEAL_SHARE_SCHEMA, DealShareStore, prepareDealShare } from "./deal-share-store.ts";
import { REHEARSE_SCHEMA, exportRehearsal, purgeRehearsalRows, rehearsalCounts } from "./rehearse-store.ts";
import { checkPassword, hashPassword, nid, normEmail, secret, sha256 } from "./ids.ts";
import type { PrepPlan } from "./prep.ts";
import { AUTO, displayLang, isAuto, isLang, isValidBoardLanguage, type Lang } from "./i18n.ts";
import {
  FIELD_META,
  type BoardEvent,
  type ClientView,
  type FactorCheck,
  type Item,
  type Label,
  type ModelOp,
  type OwnerOp,
  type Proposal,
  type Segment,
  type Suggestion,
} from "./types.ts";
import { SHARED_BRAND, isWorkspace } from "./workspaces.ts";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export type UserStatus = "new" | "pending" | "active" | "declined" | "revoked" | "suspended";
export type User = {
  id: string;
  email: string;
  name: string;
  created_at: string;
  status: UserStatus;
  consent_version: string | null;
  consent_at: string | null;
};
export type AccessUser = User & {
  request_note: string | null;
  requested_at: string | null;
  decided_at: string | null;
  decided_by: string | null;
  last_login_at: string | null;
  board_count: number;
};
const USER_COLS = "u.id, u.email, u.name, u.created_at, u.status, u.consent_version, u.consent_at";
export type Board = {
  id: string;
  owner_id: string;
  opportunity_name: string;
  /** A language code, "auto", or the old "mixed". */
  language: string;
  /** Optional second language the board listens for. */
  language2: string | null;
  /** On Auto: the display language, set by the prep document, the first confident line, or the seller. Kept when Auto stays on. */
  detected_language: string | null;
  offer_notes: string;
  anxiety_enabled: boolean;
  sharing_paused: boolean;
  paused_json: string | null;
  /** Twenty CRM link. The workspace is "harbor" or "summit" (never both); the ids are records in that workspace only. */
  crm_workspace: string | null;
  crm_company_id: string | null;
  crm_opportunity_id: string | null;
  /** Set on a practice board made by Prep Studio rehearsal. Such a board never reaches the CRM, the deal board or the boards list. */
  rehearsal_case_id: string | null;
  /** The space this meeting sits in when it is on no deal. On a deal, the deal's space decides (src/spaces-store.ts rowSpace). */
  space_id: string | null;
  created_at: string;
  updated_at: string;
};
export type SessionRow = {
  id: string;
  board_id: string;
  kind: string;
  status: string;
  started_at: string | null;
  ended_at: string | null;
  consent_checkbox: boolean;
  consent_declined: boolean;
  consent_quote: string | null;
  consent_segment_id: string | null;
  consent_at: string | null;
  speakers: { id: string; label: string; side: string }[];
  audio_retention: string;
  audio_delete_at: string | null;
  audio_path: string | null;
  extracted_through_seq: number;
  /** Upload transcription: null (never uploaded), "processing", "done" or "error". */
  transcribe_status: "processing" | "done" | "error" | null;
  transcribe_error: string | null;
  created_at: string;
};

type ShareRow = {
  id: string;
  board_id: string;
  token: string;
  mode: "live" | "snapshot";
  snapshot_json: string | null;
  snapshot_seq: number | null;
  expires_at: string;
  revoked: boolean;
  created_at: string;
  /** "board" is a board share (client view). "case" is a workshop snapshot of the projected business case (src/case-present.ts). */
  kind: "board" | "case";
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS boards (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  opportunity_name TEXT NOT NULL,
  language TEXT NOT NULL,
  offer_notes TEXT NOT NULL DEFAULT '',
  anxiety_enabled INTEGER NOT NULL DEFAULT 0,
  sharing_paused INTEGER NOT NULL DEFAULT 0,
  paused_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  consent_checkbox INTEGER NOT NULL DEFAULT 0,
  consent_declined INTEGER NOT NULL DEFAULT 0,
  consent_quote TEXT,
  consent_segment_id TEXT,
  consent_at TEXT,
  speakers_json TEXT NOT NULL DEFAULT '[]',
  audio_retention TEXT NOT NULL DEFAULT 'none',
  audio_delete_at TEXT,
  audio_path TEXT,
  extracted_through_seq INTEGER NOT NULL DEFAULT 0,
  transcribe_status TEXT,
  transcribe_error TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS crm_notes (
  board_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  note_id TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (board_id, session_id, workspace)
);
CREATE TABLE IF NOT EXISTS intake_imports (
  board_id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  opportunity_id TEXT,
  text_hash TEXT NOT NULL,
  speakers_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS crm_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user_id TEXT NOT NULL,
  board_id TEXT,
  workspace TEXT NOT NULL,
  method TEXT NOT NULL,
  record_type TEXT NOT NULL,
  record_ids TEXT NOT NULL,
  ok INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS crm_audit_board ON crm_audit(board_id);
CREATE INDEX IF NOT EXISTS crm_audit_user ON crm_audit(user_id);
CREATE TABLE IF NOT EXISTS station_state (
  board_id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS board_prep (
  board_id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  text TEXT NOT NULL,
  plan TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS segments (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  speaker TEXT NOT NULL,
  channel TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  text TEXT NOT NULL,
  lang TEXT NOT NULL,
  stt_confidence REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  field TEXT NOT NULL,
  text TEXT NOT NULL,
  client_text TEXT,
  label TEXT NOT NULL,
  confidence REAL NOT NULL,
  quote_ids_json TEXT NOT NULL,
  stakeholder_id TEXT,
  attrs_json TEXT NOT NULL,
  intents_json TEXT,
  status TEXT NOT NULL,
  locked_by_owner INTEGER NOT NULL,
  shared INTEGER NOT NULL,
  share_quotes INTEGER NOT NULL,
  previous_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board_seq INTEGER NOT NULL,
  board_id TEXT NOT NULL,
  item_id TEXT,
  at TEXT NOT NULL,
  session_time_ms INTEGER,
  actor TEXT NOT NULL,
  op TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  quote_ids_json TEXT,
  model_run_id TEXT
);
CREATE TABLE IF NOT EXISTS suggestions (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  type TEXT NOT NULL,
  text TEXT NOT NULL,
  targets TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  item_id TEXT,
  op_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS share_links (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL,
  snapshot_json TEXT,
  snapshot_seq INTEGER,
  expires_at TEXT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  session_id TEXT,
  tier TEXT NOT NULL,
  adapter TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  applied INTEGER,
  rejected INTEGER,
  error TEXT
);
CREATE TABLE IF NOT EXISTS oauth_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  secret_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  state TEXT,
  resource TEXT NOT NULL,
  sf_consent_hash TEXT,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  grant_id TEXT,
  sf_consent_version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS oauth_grants (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  sf_consent_version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  grace_used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS mcp_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user_id TEXT NOT NULL,
  client TEXT NOT NULL,
  tool TEXT NOT NULL,
  board_id TEXT,
  ok INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_audit (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  from_email TEXT NOT NULL,
  to_email TEXT NOT NULL,
  counts_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens(grant_id);
CREATE INDEX IF NOT EXISTS oauth_grants_user ON oauth_grants(user_id);
CREATE INDEX IF NOT EXISTS mcp_audit_user ON mcp_audit(user_id, id);
CREATE INDEX IF NOT EXISTS segments_session ON segments(session_id, seq);
CREATE INDEX IF NOT EXISTS items_board ON items(board_id);
CREATE INDEX IF NOT EXISTS events_board ON events(board_id, board_seq);
CREATE TABLE IF NOT EXISTS change_log (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  op TEXT NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('ask', 'ui', 'bot')),
  request_id TEXT,
  created_at TEXT NOT NULL,
  undone_at TEXT,
  bot_id TEXT
);
CREATE INDEX IF NOT EXISTS change_log_time ON change_log(created_at);
CREATE INDEX IF NOT EXISTS change_log_user ON change_log(user_id, created_at);
CREATE TABLE IF NOT EXISTS ask_usage (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  request_id TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cost_usd REAL NOT NULL,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'ask'
);
CREATE INDEX IF NOT EXISTS ask_usage_time ON ask_usage(created_at);
CREATE TABLE IF NOT EXISTS ask_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- The linked Salesforce of one Kritt user (src/salesforce-store.ts). refresh_enc is AES-256-GCM under KRITT_SECRETS_KEY, bound to every other column.
CREATE TABLE IF NOT EXISTS salesforce_links (
  user_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  sf_user TEXT NOT NULL,
  instance_origin TEXT NOT NULL,
  refresh_enc TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

export function openStore(dbPath: string, journal = "WAL"): Store {
  if (dbPath !== ":memory:") mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`PRAGMA journal_mode = ${/^(WAL|DELETE|TRUNCATE|PERSIST)$/.test(journal) ? journal : "WAL"}`);
  } catch {
    /* memory databases ignore wal */
  }
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA secure_delete = ON");
  db.exec(SCHEMA);
  db.exec(CASES_SCHEMA);
  db.exec(DEAL_CASES_SCHEMA);
  db.exec(POSTIT_SCHEMA);
  db.exec(REHEARSE_SCHEMA);
  db.exec(LIVE_SCHEMA);
  db.exec(GAP_SCHEMA);
  db.exec(VOICE_SCHEMA);
  db.exec(NOTES_SCHEMA);
  db.exec(SELL_PROFILE_SCHEMA);
  db.exec(BOT_SCHEMA);
  db.exec(MANDATE_SCHEMA);
  db.exec(ACTIVITY_SCHEMA);
  db.exec(CASE_EVENTS_SCHEMA);
  db.exec(PAGES_SCHEMA);
  db.exec(RECONCILE_SCHEMA);
  db.exec(ERASURE_SCHEMA);
  db.exec(PINS_SCHEMA);
  db.exec(PROPOSAL_SCHEMA);
  db.exec(SHELF_SCHEMA);
  db.exec(SPACES_SCHEMA);
  db.exec(WORKSTREAM_SCHEMA);
  db.exec(SIGNAL_SCHEMA);
  db.exec(METHOD_SCHEMA);
  prepareDealShare(db);
  db.exec(DEAL_SHARE_SCHEMA);
  migratePostits(db);
  migrate(db);
  migrateBots(db);
  migrateHardLines(db);
  migrateFactorKeys(db);
  migrateIntents(db);
  const store = new Store(db);
  // Spaces: one default per workspace, then every existing row that names a workspace lands in it (additive, idempotent).
  store.spaces.init();
  // An account that no longer exists is not named in the deal share (a deletion made by an earlier build, or after a rollback).
  store.dealShare.anonymiseOrphans();
  return store;
}

/** Additive column migrations for databases created before access control. */
function migrate(db: DatabaseSync) {
  const boardCols = new Set((db.prepare("PRAGMA table_info(boards)").all() as { name: string }[]).map((row) => row.name));
  const hadLanguageColumns = boardCols.has("language2") && boardCols.has("detected_language");
  for (const name of ["crm_workspace", "crm_company_id", "crm_opportunity_id"]) if (!boardCols.has(name)) db.exec(`ALTER TABLE boards ADD COLUMN ${name} TEXT`);
  for (const name of ["language2", "detected_language", "rehearsal_case_id"]) if (!boardCols.has(name)) db.exec(`ALTER TABLE boards ADD COLUMN ${name} TEXT`);
  // One case per deal (docs/ONE-CASE-DESIGN.md): meetings and prep cases point at their deal case. Null means standalone.
  if (!boardCols.has("deal_case_id")) db.exec("ALTER TABLE boards ADD COLUMN deal_case_id TEXT");
  const prepCaseCols = new Set((db.prepare("PRAGMA table_info(cases)").all() as { name: string }[]).map((row) => row.name));
  if (!prepCaseCols.has("deal_case_id")) db.exec("ALTER TABLE cases ADD COLUMN deal_case_id TEXT");
  // The pulse: a meeting's guessed type and its slot length in minutes (src/live.ts).
  migrateLive(db);
  // A share link is a board share ("board") or a workshop snapshot of the projected case ("case"). Old rows are board shares.
  const shareCols = new Set((db.prepare("PRAGMA table_info(share_links)").all() as { name: string }[]).map((row) => row.name));
  if (!shareCols.has("kind")) db.exec("ALTER TABLE share_links ADD COLUMN kind TEXT NOT NULL DEFAULT 'board'");
  // Spaces (src/spaces-store.ts): a space stamp on meetings, prep cases and deal cases, and the seat that marks a person held to the space wall.
  if (!shareCols.has("created_by")) db.exec("ALTER TABLE share_links ADD COLUMN created_by TEXT");
  if (!boardCols.has("space_id")) db.exec("ALTER TABLE boards ADD COLUMN space_id TEXT");
  if (!prepCaseCols.has("space_id")) db.exec("ALTER TABLE cases ADD COLUMN space_id TEXT");
  const dealCaseCols = new Set((db.prepare("PRAGMA table_info(deal_cases)").all() as { name: string }[]).map((row) => row.name));
  if (!dealCaseCols.has("space_id")) db.exec("ALTER TABLE deal_cases ADD COLUMN space_id TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS boards_deal_case ON boards(deal_case_id)");
  db.exec("CREATE INDEX IF NOT EXISTS cases_deal_case ON cases(deal_case_id)");
  const usageCols = new Set((db.prepare("PRAGMA table_info(ask_usage)").all() as { name: string }[]).map((row) => row.name));
  const turnCols = new Set((db.prepare("PRAGMA table_info(rehearsal_turns)").all() as { name: string }[]).map((c) => c.name));
  if (!turnCols.has("autoplay")) db.exec("ALTER TABLE rehearsal_turns ADD COLUMN autoplay INTEGER NOT NULL DEFAULT 0");
  if (!usageCols.has("kind")) db.exec("ALTER TABLE ask_usage ADD COLUMN kind TEXT NOT NULL DEFAULT 'ask'");
  // Before these columns "auto" meant Norwegian plus English, which is now "mixed". Only new boards get the new Auto.
  if (!hadLanguageColumns) db.exec("UPDATE boards SET language = 'mixed' WHERE language = 'auto'");
  const cols = new Set((db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).map((row) => row.name));
  const add: [string, string][] = [
    ["status", "TEXT NOT NULL DEFAULT 'active'"],
    ["oidc_sub", "TEXT"],
    ["request_note", "TEXT"],
    ["requested_at", "TEXT"],
    ["decided_at", "TEXT"],
    ["decided_by", "TEXT"],
    ["consent_version", "TEXT"],
    ["consent_at", "TEXT"],
    ["last_login_at", "TEXT"],
    ["mcp_transcripts", "INTEGER NOT NULL DEFAULT 0"],
    ["seat", "TEXT"],
  ];
  for (const [name, type] of add) if (!cols.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
  const codeCols = new Set((db.prepare("PRAGMA table_info(oauth_codes)").all() as { name: string }[]).map((row) => row.name));
  if (!codeCols.has("used_at")) db.exec("ALTER TABLE oauth_codes ADD COLUMN used_at TEXT");
  if (!codeCols.has("grant_id")) db.exec("ALTER TABLE oauth_codes ADD COLUMN grant_id TEXT");
  // Existing codes and grants predate the Salesforce write disclosure. Never upgrade them on exchange or refresh.
  const requestCols = new Set((db.prepare("PRAGMA table_info(oauth_requests)").all() as { name: string }[]).map((row) => row.name));
  if (!requestCols.has("sf_consent_hash")) db.exec("ALTER TABLE oauth_requests ADD COLUMN sf_consent_hash TEXT");
  if (!codeCols.has("sf_consent_version")) db.exec("ALTER TABLE oauth_codes ADD COLUMN sf_consent_version INTEGER NOT NULL DEFAULT 0");
  const grantCols = new Set((db.prepare("PRAGMA table_info(oauth_grants)").all() as { name: string }[]).map((row) => row.name));
  if (!grantCols.has("sf_consent_version")) db.exec("ALTER TABLE oauth_grants ADD COLUMN sf_consent_version INTEGER NOT NULL DEFAULT 0");
  const sessionCols = new Set((db.prepare("PRAGMA table_info(sessions)").all() as { name: string }[]).map((row) => row.name));
  for (const name of ["transcribe_status", "transcribe_error"]) if (!sessionCols.has(name)) db.exec(`ALTER TABLE sessions ADD COLUMN ${name} TEXT`);
  if (!sessionCols.has("transcribe_at")) db.exec("ALTER TABLE sessions ADD COLUMN transcribe_at INTEGER");
  const tokenCols = new Set((db.prepare("PRAGMA table_info(oauth_tokens)").all() as { name: string }[]).map((row) => row.name));
  if (!tokenCols.has("grace_used")) db.exec("ALTER TABLE oauth_tokens ADD COLUMN grace_used INTEGER NOT NULL DEFAULT 0");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_oidc_sub ON users(oidc_sub) WHERE oidc_sub IS NOT NULL");
  db.exec("CREATE INDEX IF NOT EXISTS boards_owner ON boards(owner_id)");
  db.exec("CREATE INDEX IF NOT EXISTS sessions_board ON sessions(board_id)");
}

/** The channels a line can arrive on from outside. "typed" is the note module's alone. */
const OUTSIDE_CHANNELS = new Set(["mic", "tab", "mixed"]);

export class Store {
  /** Meeting prep cases (src/cases-store.ts). */
  readonly cases: CaseStore;
  /** One case per deal and its business case (src/deal-cases-store.ts). */
  readonly dealCases: DealCaseStore;
  /** The next-step post-its per deal (src/postit-store.ts). */
  readonly postits: PostitStore;
  /** Meetings run from inside a Case, real or simulated (src/live-store.ts). */
  readonly live: LiveStore;
  readonly gaps: GapStore;
  readonly voices: VoiceStore;
  /** Notes added to a deal case and who is on each meeting (src/case-notes-store.ts). */
  readonly caseNotes: CaseNoteStore;
  /** The "What we sell" profile per workspace, versioned (src/sell-profile-store.ts). */
  readonly sell: SellProfileStore;
  /** Bots, their tokens, and who owns a deal or a case (src/bot-store.ts). */
  readonly bots: BotStore;
  /** The floor per workspace, the lane per bot and the check log (src/mandate-store.ts). */
  readonly mandate: MandateStore;
  readonly methods: MethodStore;
  /** What bots report through POST /api/activity (src/activity-store.ts). */
  readonly activity: ActivityStore;
  /** The case event log: one row per step of a case, written through report_activity (src/case-events-store.ts). */
  readonly caseEvents: CaseEventStore;
  /** The nightly copies of person and case pages, and the nightly run record (src/page-store.ts). */
  readonly pages: PageStore;
  /** What the daily reconciliation nudge last posted, per workspace and bot (src/reconcile-store.ts). */
  readonly reconcile: ReconcileStore;
  /** Erasure of one person on request, and its audit log (src/erasure-store.ts). */
  readonly erasure: ErasureStore;
  /** Source pins: a hash and a durable copy for events whose source will expire (src/source-pins.ts). */
  readonly pins: PinStore;
  /** Lane and floor proposals bots write and the owner locks or rejects (src/proposal-store.ts). */
  readonly laneProposals: ProposalStore;
  /** What bots use to make deliverables, curated by their owner (src/shelf-store.ts). */
  readonly shelf: ShelfStore;
  /** Spaces inside a workspace, their members, and where a deal lives (src/spaces-store.ts). */
  readonly spaces: SpaceStore;
  /** Who originated each deal and how its sale is shared (src/deal-share-store.ts). */
  readonly dealShare: DealShareStore;
  /** Account workstreams, their change log and the proposals waiting for a person (src/workstream-store.ts). */
  readonly workstreams: WorkstreamStore;
  readonly signals: SignalStore;
  constructor(private db: DatabaseSync) {
    this.spaces = new SpaceStore(db);
    this.cases = new CaseStore(db);
    this.dealCases = new DealCaseStore(db);
    this.cases.access = this.spaces;
    this.dealCases.access = this.spaces;
    this.postits = new PostitStore(db);
    this.live = new LiveStore(db);
    this.live.access = this.spaces;
    this.gaps = new GapStore(db);
    this.voices = new VoiceStore(db);
    this.caseNotes = new CaseNoteStore(db);
    this.sell = new SellProfileStore(db);
    this.bots = new BotStore(db);
    this.mandate = new MandateStore(db);
    this.methods = new MethodStore(db);
    this.activity = new ActivityStore(db);
    this.caseEvents = new CaseEventStore(db);
    this.pages = new PageStore(db);
    this.reconcile = new ReconcileStore(db);
    this.erasure = new ErasureStore(db, this.caseEvents);
    this.erasure.notes = this.caseNotes;
    this.erasure.dealCases = this.dealCases;
    this.pins = new PinStore(db);
    this.laneProposals = new ProposalStore(db);
    this.shelf = new ShelfStore(db);
    this.dealShare = new DealShareStore(db);
    this.workstreams = new WorkstreamStore(db);
    this.workstreams.access = this.spaces;
    this.signals = new SignalStore(db,this.spaces);
    // A case a bot creates is owned by that bot.
    this.cases.afterCreate = (c) => {
      const actor = currentActor();
      if (actor) this.bots.setOwner("case", c.id, actor.bot_id, c.owner_id);
    };
    this.cases.onPurge = (caseId) => {
      for (const id of purgeRehearsalRows(db, caseId)) this.purgeBoardRows(id);
    };
  }

  /** The SQLite handle, for the connector tables (src/oauth-store.ts). */
  get database(): DatabaseSync {
    return this.db;
  }

  /** Remove every connector grant, token and audit row of one user, and the Salesforce link kept for them (the stored refresh token goes; revoke the grant in Salesforce too). */
  purgeConnector(userId: string) {
    this.db.prepare("DELETE FROM salesforce_links WHERE user_id = ?").run(userId);
    this.db.prepare("DELETE FROM oauth_tokens WHERE grant_id IN (SELECT id FROM oauth_grants WHERE user_id = ?)").run(userId);
    this.db.prepare("DELETE FROM oauth_grants WHERE user_id = ?").run(userId);
    this.db.prepare("DELETE FROM oauth_codes WHERE user_id = ?").run(userId);
  }

  close() {
    this.db.close();
  }

  seedDemo(email: string, password: string, name: string) {
    if (this.userByEmail(email)) return;
    this.createUser(email, name, password);
  }

  /** Create the bootstrap owner, or reset its password to the configured one. */
  /** Records that this row was made or taken over by the server's own bootstrap (the configured owner password), so its break-glass password may outlive an OIDC link. */
  private markBootstrapOwner(email: string) {
    const u = this.db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: string } | undefined;
    if (u) this.db.prepare("INSERT OR IGNORE INTO space_meta (key, value) VALUES (?, ?)").run(`bootstrap_owner:${u.id}`, now());
  }

  ensureOwner(email: string, password: string, name: string) {
    const clean = email.trim().toLowerCase();
    if (!this.userByEmail(clean)) {
      this.createUser(clean, name, password);
      this.markBootstrapOwner(clean);
      return;
    }
    this.markBootstrapOwner(clean);
    const row = this.db.prepare("SELECT password_hash FROM users WHERE email = ?").get(clean) as { password_hash: string } | undefined;
    if (row && (!row.password_hash || !checkPassword(password, row.password_hash))) {
      if (password.length < 8) throw new HttpError(400, "Owner password must be at least 8 characters.");
      this.db.prepare("UPDATE users SET password_hash = ? WHERE email = ?").run(hashPassword(password), clean);
    }
  }

  createUser(email: string, name: string, password: string, status: UserStatus = "active"): User {
    const clean = email.trim().toLowerCase();
    if (!clean.includes("@") || password.length < 8) throw new HttpError(400, "Use an email and a password of at least 8 characters.");
    if (this.userByEmail(clean)) throw new HttpError(409, "That email is already registered.");
    const created_at = now();
    const id = nid("usr");
    this.db
      .prepare("INSERT INTO users (id, email, name, password_hash, created_at, status, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, clean, name.trim() || clean, hashPassword(password), created_at, status, status === "pending" ? created_at : null);
    return this.userById(id)!;
  }

  /** Prepared statement for modules that own their own tables (change log, Ask Kritt spend). */
  prepare(sql: string) {
    return this.db.prepare(sql);
  }

  userById(id: string): User | null {
    const row = this.db.prepare(`SELECT ${USER_COLS} FROM users u WHERE u.id = ?`).get(id) as User | undefined;
    return row ?? null;
  }

  /**
   * Find or create the account for a verified OIDC identity sign-in. Matches the identity subject first, then a
   * verified email (so the bootstrap owner row keeps its boards). New people start as "new": signed in, no access.
   * Owners (configured list) are active. Nobody else is ever activated here.
   */
  upsertOidcUser(input: { sub: string; email: string; name: string; isOwner: boolean }): User {
    const email = normEmail(input.email);
    const bySub = this.db.prepare("SELECT id FROM users WHERE oidc_sub = ?").get(input.sub) as { id: string } | undefined;
    const byEmail = this.db.prepare("SELECT id, oidc_sub FROM users WHERE email = ?").get(email) as { id: string; oidc_sub: string | null } | undefined;
    let id = bySub?.id;
    if (!id && byEmail && (!byEmail.oidc_sub || byEmail.oidc_sub === input.sub)) id = byEmail.id;
    const at = now();
    if (!id) {
      if (byEmail) throw new HttpError(409, "That email is linked to another OIDC identity.");
      id = nid("usr");
      this.db
        .prepare("INSERT INTO users (id, email, name, password_hash, created_at, status, oidc_sub, last_login_at) VALUES (?, ?, ?, '', ?, ?, ?, ?)")
        .run(id, email, input.name.trim() || email, at, input.isOwner ? "active" : "new", input.sub, at);
    } else {
      // Linking an account that had no OIDC identity: whoever registered this address by password has not proved they own it, so that
      // login, its sessions, tokens and connector grants are cut. Only a row the server's own owner bootstrap made keeps its break-glass password.
      if (!bySub && byEmail && !byEmail.oidc_sub && !(input.isOwner && this.db.prepare("SELECT 1 FROM space_meta WHERE key = ?").get(`bootstrap_owner:${byEmail.id}`))) {
        this.db.prepare("UPDATE users SET password_hash = '' WHERE id = ?").run(id);
        this.db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(id);
        this.db.prepare("DELETE FROM api_tokens WHERE user_id = ?").run(id);
        this.purgeConnector(id);
      }
      this.db.prepare("UPDATE users SET oidc_sub = ?, email = ?, last_login_at = ? WHERE id = ?").run(input.sub, email, at, id);
      if (input.isOwner) this.db.prepare("UPDATE users SET status = 'active' WHERE id = ? AND status != 'suspended'").run(id);
    }
    return this.userById(id)!;
  }

  /** Start a sign-in session for an already verified user (OIDC). */
  startSession(userId: string): string {
    const sessionId = secret(32);
    const expires = new Date(Date.now() + 14 * 86400000).toISOString();
    this.db.prepare("INSERT INTO auth_sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)").run(sessionId, userId, expires, now());
    return sessionId;
  }

  requestAccess(userId: string, note: string): User {
    const user = this.userById(userId);
    if (!user) throw new HttpError(404, "Account not found");
    if (user.status === "suspended") throw new HttpError(403, "This account was merged into another account.");
    if (user.status === "active") return user;
    this.db
      .prepare("UPDATE users SET status = 'pending', request_note = ?, requested_at = ?, decided_at = NULL, decided_by = NULL WHERE id = ?")
      .run(note.trim().slice(0, 500) || null, now(), userId);
    return this.userById(userId)!;
  }

  listAccess(): AccessUser[] {
    return this.db
      .prepare(
        `SELECT ${USER_COLS}, u.request_note, u.requested_at, u.decided_at, u.decided_by, u.last_login_at,
           (SELECT COUNT(*) FROM boards b WHERE b.owner_id = u.id) AS board_count
         FROM users u ORDER BY CASE u.status WHEN 'pending' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, COALESCE(u.requested_at, u.created_at) DESC`,
      )
      .all() as AccessUser[];
  }

  pendingCount(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM users WHERE status = 'pending'").get() as { n: number }).n);
  }

  /** Owner decision. approve: pending|new|declined|revoked -> active; decline: pending|new -> declined; revoke: active -> revoked. */
  decideAccess(targetId: string, decision: "approve" | "decline" | "revoke", ownerEmail: string): User {
    const user = this.userById(targetId);
    if (!user) throw new HttpError(404, "Account not found");
    if (user.status === "suspended") throw new HttpError(409, "This account was merged into another account.");
    const next = decision === "approve" ? "active" : decision === "decline" ? "declined" : "revoked";
    if (decision === "revoke" && user.status !== "active") throw new HttpError(409, "Only active users can be revoked.");
    if (decision === "decline" && user.status === "active") throw new HttpError(409, "Use revoke for an active user.");
    this.db.prepare("UPDATE users SET status = ?, decided_at = ?, decided_by = ? WHERE id = ?").run(next, now(), ownerEmail, targetId);
    if (next !== "active") {
      this.db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(targetId);
      this.db.prepare("DELETE FROM api_tokens WHERE user_id = ?").run(targetId);
      this.purgeConnector(targetId);
    }
    return this.userById(targetId)!;
  }

  acceptPrivacy(userId: string, version: string): User {
    this.db.prepare("UPDATE users SET consent_version = ?, consent_at = ? WHERE id = ?").run(version, now(), userId);
    return this.userById(userId)!;
  }

  /** Everything one user owns, for the export. Share-link tokens and secrets are left out. */
  exportUser(userId: string) {
    const user = this.db
      .prepare(`SELECT ${USER_COLS}, u.request_note, u.requested_at, u.decided_at, u.last_login_at FROM users u WHERE u.id = ?`)
      .get(userId) as Record<string, unknown> | undefined;
    if (!user) throw new HttpError(404, "Account not found");
    const boards = this.listOwnBoards(userId, true).map((board) => ({
      board,
      sessions: this.sessions(board.id),
      // A line a person typed is exported as a note by its typist, not by its raw speaker.
      segments: this.segmentsForBoard(board.id).map((s) => (s.channel === "typed" ? { ...s, speaker: `Note · ${this.caseNotes.byId(s.speaker.split(":")[1] ?? "")?.by_bot ?? this.caseNotes.byId(s.speaker.split(":")[1] ?? "")?.author_name ?? ""}`.trim() } : s)),
      gaps: this.gaps.forBoard(board.id),
      items: this.items(board.id),
      events: this.events(board.id),
      suggestions: this.suggestions(board.id),
      proposals: this.proposals(board.id),
      share_links: (this.db
        .prepare("SELECT id, mode, snapshot_seq, expires_at, revoked, created_at FROM share_links WHERE board_id = ? ORDER BY created_at")
        .all(board.id) as Record<string, unknown>[]),
      runs: this.db.prepare("SELECT id, session_id, tier, adapter, started_at, finished_at, applied, rejected, error FROM runs WHERE board_id = ? ORDER BY started_at").all(board.id),
      station: this.station(board.id),
      prep: this.prepExport(board.id),
      crm_notes: this.crmNotes(board.id),
      crm_audit: this.crmAuditFor(board.id),
    }));
    const audio = (this.db
      .prepare(
        `SELECT s.id AS session_id, s.audio_path, s.audio_delete_at FROM sessions s JOIN boards b ON b.id = s.board_id
         WHERE b.owner_id = ? AND s.audio_path IS NOT NULL`,
      )
      .all(userId) as { session_id: string; audio_path: string; audio_delete_at: string | null }[]);
    return { user, api_tokens: this.listTokens(userId), boards, audio, cases: this.cases.exportFor(userId), deal_cases: this.dealCases.exportFor(userId), deal_postits: this.postits.exportFor(userId), ...this.workstreams.exportFor(userId), bots: this.bots.exportFor(userId), mandate_checks: this.mandate.exportFor(userId), bot_activity: this.activity.exportFor(userId), case_events: this.caseEvents.exportFor(userId), derived_pages: this.pages.exportFor(userId), reconcile_posts: this.reconcile.exportFor(userId), erasure_log: this.erasure.exportFor(userId), event_source_pins: this.pins.exportFor(userId), pin_removals: this.pins.exportRemovalsFor(userId), lane_proposals: this.laneProposals.exportFor(userId), shelf: this.shelf.exportFor(userId), rehearsal: exportRehearsal(this.db, userId), live_meetings: this.live.exportFor(userId), person_corrections: this.db.prepare("SELECT id, workspace, person_ref, deal_id, field, value, created_at FROM person_corrections WHERE owner_id = ? ORDER BY created_at").all(userId), meeting_voices: this.voices.exportFor(userId), ...this.caseNotes.exportFor(userId) };
  }

  /** Audio files on disk that belong to this user's sessions (for delete). */
  audioPathsForUser(userId: string): string[] {
    return (this.db
      .prepare("SELECT s.audio_path FROM sessions s JOIN boards b ON b.id = s.board_id WHERE b.owner_id = ? AND s.audio_path IS NOT NULL")
      .all(userId) as { audio_path: string }[]).map((row) => row.audio_path);
  }

  sessionIdsForUser(userId: string): string[] {
    return (this.db.prepare("SELECT s.id FROM sessions s JOIN boards b ON b.id = s.board_id WHERE b.owner_id = ?").all(userId) as { id: string }[]).map(
      (row) => row.id,
    );
  }

  /**
   * Speech services number voices from spk_0 again in every live session. A later session on the same board starts its
   * voice ids 10 higher per earlier diarized session, so a name given to a voice never jumps to someone else after a reconnect.
   */
  voiceOffset(boardId: string, sessionId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(DISTINCT s.id) AS n FROM sessions s JOIN segments g ON g.session_id = s.id WHERE s.board_id = ? AND s.id <> ? AND substr(g.speaker, 1, 4) = 'spk_'")
      .get(boardId, sessionId) as { n: number };
    return Math.min(90, Number(row.n) * 10);
  }

  sessionIdsForBoard(boardId: string): string[] {
    return (this.db.prepare("SELECT id FROM sessions WHERE board_id = ?").all(boardId) as { id: string }[]).map((row) => row.id);
  }

  /** Is an upload still being transcribed on a meeting of this deal? */
  transcribingOnDeal(workspace: string, opportunityId: string): boolean {
    // A transcription "processing" for longer than the guard timeout (30 minutes) is a hung job, not a reason to block a move for ever.
    return Boolean(this.db.prepare("SELECT 1 FROM sessions s JOIN boards b ON b.id = s.board_id WHERE b.crm_workspace = ? AND b.crm_opportunity_id = ? AND s.transcribe_status = 'processing' AND COALESCE(s.transcribe_at, ?) > ? LIMIT 1").get(workspace, opportunityId, Date.now(), Date.now() - SpaceStore.GUARD_TIMEOUT_MS));
  }

  /** Hard delete one board and every row hanging off it. Returns audio paths the caller must unlink. */
  deleteBoard(userId: string, boardId: string): string[] {
    this.boardFor(userId, boardId);
    const paths = (this.db.prepare("SELECT audio_path FROM sessions WHERE board_id = ? AND audio_path IS NOT NULL").all(boardId) as { audio_path: string }[]).map(
      (row) => row.audio_path,
    );
    this.tx(() => this.purgeBoardRows(boardId));
    return paths;
  }

  /** Hard delete the account and everything it owns. Returns audio paths the caller must unlink. */
  deleteUserData(userId: string): string[] {
    const paths = this.audioPathsForUser(userId);
    this.tx(() => {
      for (const board of this.listOwnBoards(userId, true)) this.purgeBoardRows(board.id);
      this.live.deleteFor(userId);
      this.cases.deleteFor(userId);
      this.caseNotes.blankAuthor(userId);
      this.dealCases.deleteFor(userId);
      // The deal share keeps the record and drops the person: the originator becomes "Former member" and a short id (src/deal-share-store.ts).
      this.dealShare.anonymiseUser(userId);
      this.postits.deleteFor(userId);
      this.workstreams.deleteFor(userId);
      this.signals.deleteFor(userId);
      this.activity.deleteFor(userId);
      this.caseEvents.deleteFor(userId);
      this.pages.deleteFor(userId);
      this.reconcile.deleteFor(userId);
      this.erasure.deleteFor(userId);
      this.pins.deleteFor(userId);
      eraseUserContracts(this.db, userId);
      this.laneProposals.deleteFor(userId);
      this.shelf.deleteFor(userId);
      this.mandate.deleteFor(userId);
      this.bots.deleteFor(userId);
      this.db.prepare("DELETE FROM api_tokens WHERE user_id = ?").run(userId);
      this.purgeConnector(userId);
      this.db.prepare("DELETE FROM mcp_audit WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM crm_audit WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(userId);
      // The meeting briefs read by this account and the person corrections it made (src/meeting-brief-store.ts).
      this.db.prepare("DELETE FROM meeting_briefs WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM person_corrections WHERE owner_id = ?").run(userId);
      // The seat goes with the account: a person who signs in again starts with no space, never with an old membership or invite.
      const gone = this.userById(userId);
      this.db.prepare("DELETE FROM space_members WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM workspace_partners WHERE user_id = ?").run(userId);
      if (gone) this.db.prepare("DELETE FROM space_invites WHERE email = ?").run(normEmail(gone.email));
      if (gone) this.db.prepare("DELETE FROM workspace_partner_invites WHERE email = ?").run(normEmail(gone.email));
      this.db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    });
    return paths;
  }

  /** Row counts that reference this user, for delete verification and tests. */
  countForUser(userId: string): Record<string, number> {
    const one = (sql: string) => Number((this.db.prepare(sql).get(userId) as { n: number }).n);
    const viaBoard = (table: string) => one(`SELECT COUNT(*) AS n FROM ${table} t JOIN boards b ON b.id = t.board_id WHERE b.owner_id = ?`);
    return {
      users: one("SELECT COUNT(*) AS n FROM users WHERE id = ?"),
      boards: one("SELECT COUNT(*) AS n FROM boards WHERE owner_id = ?"),
      auth_sessions: one("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?"),
      api_tokens: one("SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?"),
      sessions: viaBoard("sessions"),
      items: viaBoard("items"),
      events: viaBoard("events"),
      station_state: viaBoard("station_state"),
      board_prep: viaBoard("board_prep"),
      crm_notes: viaBoard("crm_notes"),
      crm_audit: viaBoard("crm_audit"),
      ...this.cases.countFor(userId),
      ...this.dealCases.countFor(userId),
      ...this.caseNotes.countFor(userId),
      ...this.postits.countFor(userId),
      ...this.workstreams.countFor(userId),
      ...this.bots.countFor(userId),
      ...this.mandate.countFor(userId),
      ...this.activity.countFor(userId),
      ...this.caseEvents.countFor(userId),
      ...this.pages.countFor(userId),
      ...this.reconcile.countFor(userId),
      ...this.erasure.countFor(userId),
      ...this.pins.countFor(userId),
      ...this.laneProposals.countFor(userId),
      ...this.shelf.countFor(userId),
      ...rehearsalCounts(this.db, userId),
      ...this.live.countFor(userId),
    };
  }

  /** Rows left in board-scoped tables for a set of board ids (after delete these must be zero). */
  orphanCount(boardIds: string[]): number {
    if (!boardIds.length) return 0;
    const marks = boardIds.map(() => "?").join(",");
    let total = 0;
    for (const table of ["boards", "sessions", "items", "events", "suggestions", "proposals", "share_links", "runs", "crm_notes", "crm_audit", "intake_imports", "meeting_findings", "meeting_voices", "live_meetings", "case_attendees", "case_notes"]) {
      const col = table === "boards" ? "id" : "board_id";
      total += Number((this.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} IN (${marks})`).get(...boardIds) as { n: number }).n);
    }
    return total;
  }

  segmentCount(sessionIds: string[]): number {
    if (!sessionIds.length) return 0;
    const marks = sessionIds.map(() => "?").join(",");
    return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM segments WHERE session_id IN (${marks})`).get(...sessionIds) as { n: number }).n);
  }

  private purgeBoardRows(boardId: string) {
    this.gaps.deleteForBoard(boardId);
    // Notes typed into this meeting go with it, and so do the facts they put on the case tree.
    for (const note of this.caseNotes.notesOfBoard(boardId)) {
      const prev = this.dealCases.latest(note.deal_case_id)?.tree;
      if (prev) {
        const texts = (this.db.prepare("SELECT text FROM segments WHERE channel = 'typed' AND (speaker = ? OR speaker LIKE ? ESCAPE '\\')").all(`note:${note.id}`, likeNote(note.id)) as { text: string }[]).map((r) => r.text);
        const doc = dropNote(structuredClone(prev), note.id, { boardId, texts });
        if (JSON.stringify([prev.nodes, prev.power, prev.plan, prev.people]) !== JSON.stringify([doc.nodes, doc.power, doc.plan, doc.people])) this.dealCases.save(note.deal_case_id, doc, "user");
      }
      this.caseNotes.deleteNote(note.deal_case_id, note.id);
    }
    this.db.prepare("DELETE FROM segments WHERE session_id IN (SELECT id FROM sessions WHERE board_id = ?)").run(boardId);
    this.db.prepare("DELETE FROM present_controls WHERE meeting_id IN (SELECT id FROM live_meetings WHERE board_id = ?)").run(boardId);
    this.db.prepare("DELETE FROM meeting_briefs WHERE meeting_id IN (SELECT id FROM live_meetings WHERE board_id = ?)").run(boardId);
    for (const table of ["sessions", "items", "events", "suggestions", "proposals", "share_links", "runs", "station_state", "board_prep", "crm_notes", "crm_audit", "intake_imports", "meeting_findings", "meeting_voices", "live_meetings", "case_attendees"]) {
      this.db.prepare(`DELETE FROM ${table} WHERE board_id = ?`).run(boardId);
    }
    this.db.prepare("DELETE FROM boards WHERE id = ?").run(boardId);
  }

  login(email: string, password: string): { user: User; sessionId: string } | null {
    const row = this.db.prepare("SELECT id, password_hash, status FROM users WHERE email = ?").get(email.trim().toLowerCase()) as
      | { id: string; password_hash: string; status: string }
      | undefined;
    if (!row || row.status === "suspended" || !row.password_hash || !checkPassword(password, row.password_hash)) return null;
    this.db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(now(), row.id);
    return { user: this.userById(row.id)!, sessionId: this.startSession(row.id) };
  }

  logout(sessionId: string) {
    this.db.prepare("DELETE FROM auth_sessions WHERE id = ?").run(sessionId);
  }

  userBySession(sessionId: string): User | null {
    const row = this.db
      .prepare(`SELECT ${USER_COLS}, s.expires_at FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`)
      .get(sessionId) as (User & { expires_at: string }) | undefined;
    if (!row || row.expires_at < now()) return null;
    const { expires_at: _expires, ...user } = row;
    return user;
  }

  userByEmail(email: string): User | null {
    const row = this.db.prepare(`SELECT ${USER_COLS} FROM users u WHERE u.email = ?`).get(email) as User | undefined;
    return row ?? null;
  }

  createToken(userId: string, label: string, botId: string | null = null): { id: string; token: string; label: string; created_at: string } {
    const token = `kritt_${secret(24)}`;
    const id = nid("tok");
    const created_at = now();
    this.db
      .prepare("INSERT INTO api_tokens (id, user_id, token_hash, label, created_at, bot_id) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, userId, sha256(token), label.trim() || "bot", created_at, botId);
    return { id, token, label: label.trim() || "bot", created_at };
  }

  listTokens(userId: string) {
    return this.db
      .prepare("SELECT id, label, created_at FROM api_tokens WHERE user_id = ? AND bot_id IS NULL ORDER BY created_at")
      .all(userId) as { id: string; label: string; created_at: string }[];
  }

  deleteToken(userId: string, id: string) {
    this.db.prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ?").run(id, userId);
  }

  /** The user and, for a bot token, the bot. A retired bot's token is already deleted, so it never resolves. Token id and label are for refusal logs; the raw value is never returned. */
  authByToken(token: string): { user: User; bot: Bot | null; token_id: string; token_label: string } | null {
    const row = this.db.prepare("SELECT t.bot_id AS bot_id, t.id AS token_id, t.label AS token_label FROM api_tokens t WHERE t.token_hash = ?").get(sha256(token)) as { bot_id: string | null; token_id: string; token_label: string } | undefined;
    const user = this.userByToken(token);
    if (!row || !user) return null;
    if (!row.bot_id) return { user, bot: null, token_id: row.token_id, token_label: row.token_label };
    const bot = this.bots.get(row.bot_id);
    return bot && !bot.retired_at && bot.owner_id === user.id ? { user, bot, token_id: row.token_id, token_label: row.token_label } : null;
  }

  userByToken(token: string): User | null {
    const row = this.db
      .prepare(`SELECT ${USER_COLS} FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?`)
      .get(sha256(token)) as User | undefined;
    return row ?? null;
  }

  createBoard(userId: string, input: { opportunity_name: string; language?: string; language2?: string | null; offer_notes?: string; space_id?: string | null }): Board {
    const name = input.opportunity_name.trim();
    if (name.length < 2) throw new HttpError(400, "Name the opportunity with an alias, not a person's name.");
    const language = input.language || AUTO;
    const language2 = checkLanguages(language, input.language2);
    const created_at = now();
    const board: Board = {
      id: nid("brd"),
      owner_id: userId,
      opportunity_name: name,
      language,
      language2,
      detected_language: null,
      offer_notes: input.offer_notes?.trim() || "",
      anxiety_enabled: false,
      sharing_paused: false,
      paused_json: null,
      crm_workspace: null,
      crm_company_id: null,
      crm_opportunity_id: null,
      rehearsal_case_id: null,
      space_id: input.space_id ?? null,
      created_at,
      updated_at: created_at,
    };
    this.db
      .prepare(
        `INSERT INTO boards (id, owner_id, opportunity_name, language, language2, offer_notes, anxiety_enabled, sharing_paused, paused_json, space_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, ?)`,
      )
      .run(board.id, board.owner_id, board.opportunity_name, board.language, board.language2, board.offer_notes, board.space_id, board.created_at, board.updated_at);
    return board;
  }

  /** The seller's boards. Practice boards from Prep Studio rehearsal are left out unless `withRehearsal` is true (export and delete). */
  listBoards(userId: string, withRehearsal = false): Board[] {
    const sql = this.spaces.seesOthers(userId) ? "SELECT * FROM boards ORDER BY updated_at DESC" : "SELECT * FROM boards WHERE owner_id = ? ORDER BY updated_at DESC";
    const rows = (this.spaces.seesOthers(userId) ? this.db.prepare(sql).all() : this.db.prepare(sql).all(userId)) as Record<string, unknown>[];
    // Beyond the caller's own boards, only the ones in a space they can read: the owner sees every space, an associate their own.
    return rows
      .map(boardFromRow)
      .filter((b) => withRehearsal || !b.rehearsal_case_id)
      .filter((b) => this.mayBoard(userId, b, "read"));
  }

  /** The caller's own boards and nothing else: for the personal export and for deleting an account. */
  listOwnBoards(userId: string, withRehearsal = false): Board[] {
    return (this.db.prepare("SELECT * FROM boards WHERE owner_id = ? ORDER BY updated_at DESC").all(userId) as Record<string, unknown>[]).map(boardFromRow).filter((b) => withRehearsal || !b.rehearsal_case_id);
  }

  /** The space rule for one meeting (src/spaces-store.ts mayRow): its deal's space, or its own stamp. */
  mayBoard(userId: string, b: Board, mode?: "read" | "write"): boolean {
    return this.spaces.mayRow(userId, { owner_id: b.owner_id, workspace: b.crm_workspace, opportunity_id: b.crm_opportunity_id, space_id: b.space_id }, mode);
  }

  /** Mark a freshly made board as a rehearsal practice board of one case. */
  markRehearsal(boardId: string, caseId: string) {
    this.db.prepare("UPDATE boards SET rehearsal_case_id = ? WHERE id = ?").run(caseId, boardId);
  }

  /** Remember a transcript intake: a fingerprint of the text (never the text) and who the seller said each speaker was. */
  saveIntake(boardId: string, input: { workspace: string; opportunity_id: string | null; text_hash: string; speakers: Record<string, { role: string; name?: string; title?: string }> }) {
    this.db
      .prepare("INSERT OR REPLACE INTO intake_imports (board_id, workspace, opportunity_id, text_hash, speakers_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(boardId, input.workspace, input.opportunity_id, input.text_hash, JSON.stringify(input.speakers), now());
  }
  intakeSpeakers(boardId: string): Record<string, { role: string; name?: string; title?: string }> {
    const row = this.db.prepare("SELECT speakers_json FROM intake_imports WHERE board_id = ?").get(boardId) as { speakers_json: string } | undefined;
    try {
      return row ? JSON.parse(row.speakers_json) : {};
    } catch {
      return {};
    }
  }
  /** An earlier intake of the same text on the same deal, among this owner's boards. */
  findIntake(userId: string, workspace: string, opportunityId: string | null, textHash: string): Board | null {
    const row = this.db
      .prepare("SELECT i.board_id FROM intake_imports i JOIN boards b ON b.id = i.board_id WHERE b.owner_id = ? AND i.workspace = ? AND i.opportunity_id IS ? AND i.text_hash = ? LIMIT 1")
      .get(userId, workspace, opportunityId, textHash) as { board_id: string } | undefined;
    return row ? this.board(row.board_id) : null;
  }

  /** The boards linked to a deal in one workspace (all deals when no id is given), oldest first: the caller's own, plus every board in a space they can read when they are an owner or an associate. */
  dealBoards(userId: string, workspace: string, opportunityId?: string): Board[] {
    return this.listBoards(userId)
      .filter((b) => b.crm_workspace === workspace && b.crm_opportunity_id && (!opportunityId || b.crm_opportunity_id === opportunityId))
      .sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  }

  /** What a deal view needs from a board without its transcript: session timing and the newest next-step note. */
  meetingFacts(boardId: string): { sessions: { kind: string; status: string; started_at: string | null; ended_at: string | null; created_at: string }[]; next_step: string | null } {
    const sessions = this.sessions(boardId).map((s) => ({ kind: s.kind, status: s.status, started_at: s.started_at, ended_at: s.ended_at, created_at: s.created_at }));
    const pick = (field: string) =>
      (this.db.prepare("SELECT text FROM items WHERE board_id = ? AND field = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1").get(boardId, field) as { text: string } | undefined)?.text;
    return { sessions, next_step: pick("next_advance") ?? pick("plan") ?? null };
  }

  boardFor(userId: string, boardId: string): Board {
    const board = this.board(boardId);
    if (!board || !this.mayBoard(userId, board)) throw new HttpError(404, "Board not found");
    return board;
  }

  /** boardFor with one uniform answer, for routes that reach a board through another id (a link, a session, a proposal): a missing id and a foreign one read the same. */
  private reach(userId: string, boardId: string): Board {
    try {
      return this.boardFor(userId, boardId);
    } catch {
      throw new HttpError(404, "Not found");
    }
  }

  updateBoard(
    userId: string,
    boardId: string,
    patch: { opportunity_name?: string; language?: string; language2?: string | null; offer_notes?: string; anxiety_enabled?: boolean; detected_language?: string | null },
  ) {
    const board = this.boardFor(userId, boardId);
    const language = patch.language || board.language;
    const language2 = checkLanguages(language, patch.language2 === undefined ? board.language2 : patch.language2);
    // Picking Auto again starts detection over; keeping it leaves the detected language alone.
    let detected = isAuto(language) && language === board.language ? board.detected_language : null;
    // The seller can set the display language on an Auto board; detection stays on.
    if (patch.detected_language !== undefined && patch.detected_language !== null) {
      if (!isLang(patch.detected_language)) throw new HttpError(400, "Unknown language. Pick one from the list.");
      if (!isAuto(language)) throw new HttpError(400, "A detected language only applies on an Auto board.");
      detected = patch.detected_language;
    }
    const next = {
      name: patch.opportunity_name?.trim() || board.opportunity_name,
      notes: patch.offer_notes !== undefined ? patch.offer_notes : board.offer_notes,
      anxiety: patch.anxiety_enabled !== undefined ? patch.anxiety_enabled : board.anxiety_enabled,
    };
    this.db
      .prepare("UPDATE boards SET opportunity_name = ?, language = ?, language2 = ?, detected_language = ?, offer_notes = ?, anxiety_enabled = ?, updated_at = ? WHERE id = ?")
      .run(next.name, language, language2, detected, next.notes, next.anxiety ? 1 : 0, now(), boardId);
    // The notes, questions and factor lines follow the display language.
    if (displayLang(board) !== displayLang({ language, detected_language: detected })) this.refreshGaps(boardId);
    return this.board(boardId)!;
  }

  /** Backfill only: the real dates of an imported meeting. */
  setSessionTimes(sessionId: string, startedAt: string, endedAt: string) {
    this.db.prepare("UPDATE sessions SET started_at = ?, ended_at = ?, status = 'ended' WHERE id = ?").run(startedAt, endedAt, sessionId);
  }

  /** Set the board's CRM link. Callers decide what may change; this only writes. Null clears a field. */
  setCrmLink(boardId: string, link: { workspace: string | null; company_id: string | null; opportunity_id: string | null }) {
    const before = this.board(boardId);
    if (before?.rehearsal_case_id) throw new HttpError(409, "A rehearsal board is practice only and cannot be linked to the CRM.");
    this.db.prepare("UPDATE boards SET crm_workspace = ?, crm_company_id = ?, crm_opportunity_id = ?, updated_at = ? WHERE id = ?").run(link.workspace, link.company_id, link.opportunity_id, now(), boardId);
    // Linked to a deal, the meeting takes the deal's space. Unlinking keeps the stamp, so a meeting never jumps space by losing its deal.
    if (link.workspace && link.opportunity_id) this.db.prepare("UPDATE boards SET space_id = ? WHERE id = ?").run(this.spaces.dealSpaceId(link.workspace, link.opportunity_id), boardId);
    else if (link.workspace && before && before.crm_workspace && before.crm_workspace !== link.workspace) this.db.prepare("UPDATE boards SET space_id = ? WHERE id = ?").run(this.spaces.defaultFor(link.workspace)?.id ?? null, boardId);
    else if (link.workspace) this.db.prepare("UPDATE boards SET space_id = COALESCE(space_id, ?) WHERE id = ?").run(this.spaces.defaultFor(link.workspace)?.id ?? null, boardId);
    this.dealCases.syncBoard(boardId);
  }

  /** Notes sent from this board to a CRM workspace, one per session. */
  crmNotes(boardId: string): { board_id: string; session_id: string; workspace: string; note_id: string; sent_at: string }[] {
    return this.db.prepare("SELECT board_id, session_id, workspace, note_id, sent_at FROM crm_notes WHERE board_id = ? ORDER BY sent_at").all(boardId) as never;
  }

  crmNote(boardId: string, sessionId: string, workspace: string): string | null {
    const row = this.db.prepare("SELECT note_id FROM crm_notes WHERE board_id = ? AND session_id = ? AND workspace = ?").get(boardId, sessionId, workspace) as { note_id: string } | undefined;
    return row?.note_id ?? null;
  }

  saveCrmNote(boardId: string, sessionId: string, workspace: string, noteId: string) {
    this.db
      .prepare(
        `INSERT INTO crm_notes (board_id, session_id, workspace, note_id, sent_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(board_id, session_id, workspace) DO UPDATE SET note_id = excluded.note_id, sent_at = excluded.sent_at`,
      )
      .run(boardId, sessionId, workspace, noteId, now());
  }

  dropCrmNote(boardId: string, sessionId: string, workspace: string) {
    this.db.prepare("DELETE FROM crm_notes WHERE board_id = ? AND session_id = ? AND workspace = ?").run(boardId, sessionId, workspace);
  }

  /** One logged CRM call: workspace, method, record type and ids. Never content. */
  crmAudit(entry: { user_id: string; board_id: string | null; workspace: string; method: string; record_type: string; record_ids: string[]; ok: boolean }) {
    this.db
      .prepare("INSERT INTO crm_audit (at, user_id, board_id, workspace, method, record_type, record_ids, ok) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(now(), entry.user_id, entry.board_id, entry.workspace, entry.method, entry.record_type, JSON.stringify(entry.record_ids.slice(0, 20)), entry.ok ? 1 : 0);
  }

  crmAuditFor(boardId: string) {
    return this.db.prepare("SELECT at, workspace, method, record_type, record_ids, ok FROM crm_audit WHERE board_id = ? ORDER BY id").all(boardId) as Record<string, unknown>[];
  }

  /** The language content is written in for a board: its choice, or on Auto what was detected (English until then). */
  contentLanguage(boardId: string): Lang {
    const board = this.board(boardId);
    return board ? displayLang(board) : "en";
  }

  /** Store the detected language on an Auto board that has none yet. True when it was stored. */
  setDetectedLanguage(boardId: string, lang: string): boolean {
    const board = this.board(boardId);
    if (!board || !isAuto(board.language) || board.detected_language || !isLang(lang)) return false;
    this.db.prepare("UPDATE boards SET detected_language = ?, updated_at = ? WHERE id = ?").run(lang, now(), boardId);
    this.refreshGaps(boardId);
    return true;
  }

  createSession(userId: string, boardId: string, kind: string): SessionRow {
    this.boardFor(userId, boardId);
    const created_at = now();
    const session: SessionRow = {
      id: nid("ses"),
      board_id: boardId,
      kind,
      status: "consent",
      started_at: null,
      ended_at: null,
      consent_checkbox: false,
      consent_declined: false,
      consent_quote: null,
      consent_segment_id: null,
      consent_at: null,
      speakers: [
        { id: "seller", label: "Seller", side: "seller" },
        { id: "client-1", label: "Client", side: "client" },
      ],
      audio_retention: "none",
      audio_delete_at: null,
      audio_path: null,
      extracted_through_seq: 0,
      transcribe_status: null,
      transcribe_error: null,
      created_at,
    };
    this.insertSession(session);
    return session;
  }

  setConsent(
    userId: string,
    sessionId: string,
    input: { checkbox: boolean; declined?: boolean; spoken_line?: string; audio_retention?: "none" | "7d" },
  ): SessionRow {
    const session = this.sessionFor(userId, sessionId);
    const declined = Boolean(input.declined);
    const checkbox = Boolean(input.checkbox) && !declined;
    const retention = input.audio_retention === "7d" ? "7d" : "none";
    const spoken = input.spoken_line?.trim() || session.consent_quote;
    this.db
      .prepare(
        `UPDATE sessions SET consent_checkbox = ?, consent_declined = ?, consent_quote = ?, consent_at = ?,
         status = ?, started_at = COALESCE(started_at, ?), audio_retention = ? WHERE id = ?`,
      )
      .run(
        checkbox ? 1 : 0,
        declined ? 1 : 0,
        spoken || null,
        checkbox || declined ? now() : null,
        declined ? "typing" : checkbox ? "live" : "consent",
        checkbox ? now() : null,
        retention,
        sessionId,
      );
    return this.session(sessionId)!;
  }

  addSegments(
    userId: string,
    sessionId: string,
    lines: {
      speaker: string;
      channel?: string;
      start_ms: number;
      end_ms: number;
      text: string;
      lang?: string;
      stt_confidence?: number;
    }[],
  ): Segment[] {
    // Whatever writes lines from outside (the transcript routes, the audio socket, an import, a backfill) goes through here. It may write recorded audio and
    // nothing else: the channel "typed" and speakers that start with "note:" belong to the note module alone (addTypedLines), so a typed line cannot be forged.
    for (const line of lines) {
      if (!OUTSIDE_CHANNELS.has(line.channel || "mixed")) throw new HttpError(400, "A line's channel is mic, tab or mixed.");
      if (/^\s*note:/i.test(String(line.speaker ?? ""))) throw new HttpError(400, "A speaker cannot be called note:...");
    }
    const session = this.sessionFor(userId, sessionId);
    if (!session.consent_checkbox || session.consent_declined) {
      throw new HttpError(409, "Consent is not recorded. Tick the checkbox after the client says yes, or stay in typing mode.");
    }
    const board = this.board(session.board_id)!;
    const inserted: Segment[] = [];
    const base = Number(
      (this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM segments WHERE session_id = ?").get(sessionId) as { n: number }).n,
    );
    const insert = this.db.prepare(
      `INSERT INTO segments (id, session_id, seq, speaker, channel, start_ms, end_ms, text, lang, stt_confidence)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const rawLangs: (string | undefined)[] = [];
    this.tx(() => lines.forEach((line, index) => {
      const text = line.text?.trim() ?? "";
      if (!text) return;
      rawLangs.push(line.lang);
      const segment: Segment = {
        id: nid("seg"),
        session_id: sessionId,
        seq: base + inserted.length + 1,
        speaker: line.speaker || "client-1",
        channel: line.channel || "mixed",
        start_ms: Math.max(0, Math.round(line.start_ms || 0)),
        end_ms: Math.max(0, Math.round(line.end_ms || line.start_ms || 0)),
        text,
        lang: line.lang || displayLang(board),
        stt_confidence: line.stt_confidence ?? 0.9,
      };
      void index;
      insert.run(
        segment.id,
        segment.session_id,
        segment.seq,
        segment.speaker,
        segment.channel,
        segment.start_ms,
        segment.end_ms,
        segment.text,
        segment.lang,
        segment.stt_confidence,
      );
      inserted.push(segment);
    }));
    this.linkConsent(session, inserted, board);
    // Auto: the first confident line sets the board's display language. Later lines never flip it. Only the language
    // the transcriber reported counts: the fallback that fills an empty lang above is a guess, never a detection.
    if (isAuto(board.language) && !board.detected_language) {
      const first = inserted.find((seg, i) => isLang(rawLangs[i]) && seg.stt_confidence >= 0.6 && seg.text.split(/\s+/).length >= 3);
      if (first) this.setDetectedLanguage(board.id, first.lang);
    }
    if (session.status === "live" || session.status === "consent") {
      this.db.prepare("UPDATE sessions SET status = 'live', started_at = COALESCE(started_at, ?) WHERE id = ?").run(now(), sessionId);
    }
    return inserted;
  }

  /** Seller-only conversation station state for a board (null until the first pass). */
  station(boardId: string): unknown {
    const row = this.db.prepare("SELECT json FROM station_state WHERE board_id = ?").get(boardId) as { json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.json);
    } catch {
      return null;
    }
  }

  saveStation(boardId: string, state: unknown) {
    if (!this.board(boardId)) return;
    this.db
      .prepare("INSERT INTO station_state (board_id, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(board_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at")
      .run(boardId, JSON.stringify(state), now());
  }

  clearStation(boardId: string) {
    this.db.prepare("DELETE FROM station_state WHERE board_id = ?").run(boardId);
  }

  /** Seller-only meeting prep for a board: filename, plan and date. The document text stays out (see prepExport). */
  prep(boardId: string): { filename: string; created_at: string; plan: PrepPlan } | null {
    const row = this.db.prepare("SELECT filename, plan, created_at FROM board_prep WHERE board_id = ?").get(boardId) as
      | { filename: string; plan: string; created_at: string }
      | undefined;
    if (!row) return null;
    try {
      return { filename: row.filename, created_at: row.created_at, plan: JSON.parse(row.plan) as PrepPlan };
    } catch {
      return null;
    }
  }

  savePrep(boardId: string, filename: string, text: string, plan: PrepPlan) {
    if (!this.board(boardId)) return;
    this.db
      .prepare(
        `INSERT INTO board_prep (board_id, filename, text, plan, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(board_id) DO UPDATE SET filename = excluded.filename, text = excluded.text, plan = excluded.plan, created_at = excluded.created_at`,
      )
      .run(boardId, filename, text, JSON.stringify(plan), now());
  }

  deletePrep(boardId: string) {
    this.db.prepare("DELETE FROM board_prep WHERE board_id = ?").run(boardId);
  }

  private prepExport(boardId: string) {
    const row = this.db.prepare("SELECT filename, text, plan, created_at FROM board_prep WHERE board_id = ?").get(boardId) as
      | { filename: string; text: string; plan: string; created_at: string }
      | undefined;
    if (!row) return null;
    let plan: unknown = null;
    try {
      plan = JSON.parse(row.plan);
    } catch {
      /* keep the text even if the plan is unreadable */
    }
    return { filename: row.filename, text: row.text, plan, created_at: row.created_at };
  }

  endSession(userId: string, sessionId: string): SessionRow {
    this.sessionFor(userId, sessionId);
    this.db.prepare("UPDATE sessions SET status = 'ended', ended_at = ? WHERE id = ?").run(now(), sessionId);
    return this.session(sessionId)!;
  }

  /**
   * Atomically claim an upload for transcription. "claimed" when this call started it, "processing" when another
   * upload is running, "done" when the session was already transcribed. A failed earlier attempt can be retried.
   */
  claimTranscription(sessionId: string): "claimed" | "processing" | "done" {
    const result = this.db
      .prepare("UPDATE sessions SET transcribe_status = 'processing', transcribe_error = NULL, transcribe_at = ? WHERE id = ? AND (transcribe_status IS NULL OR transcribe_status = 'error')")
      .run(Date.now(), sessionId);
    if (Number(result.changes) === 1) return "claimed";
    return this.session(sessionId)?.transcribe_status === "done" ? "done" : "processing";
  }

  finishTranscription(sessionId: string, error?: string) {
    this.db.prepare("UPDATE sessions SET transcribe_status = ?, transcribe_error = ? WHERE id = ?").run(error ? "error" : "done", error ?? null, sessionId);
  }

  /** At start-up no transcription can still be running; mark leftovers as interrupted so the owner can retry. */
  /** A sign of life from a running transcription (src/heartbeat.ts): the 30 minute clock of a stuck one starts again. */
  touchTranscription(sessionId: string) {
    this.db.prepare("UPDATE sessions SET transcribe_at = ? WHERE id = ? AND transcribe_status = 'processing'").run(Date.now(), sessionId);
  }

  failInterruptedTranscriptions() {
    this.db.prepare("UPDATE sessions SET transcribe_status = 'error', transcribe_error = 'Transcription was interrupted. Upload the file again.' WHERE transcribe_status = 'processing'").run();
  }

  setAudioPath(sessionId: string, filePath: string, deleteAt: string | null) {
    this.db.prepare("UPDATE sessions SET audio_path = ?, audio_delete_at = ? WHERE id = ?").run(filePath, deleteAt, sessionId);
  }

  expiredAudio(): { id: string; audio_path: string }[] {
    // Called at start and hourly by the server.
    return this.db
      .prepare("SELECT id, audio_path FROM sessions WHERE audio_path IS NOT NULL AND audio_delete_at IS NOT NULL AND audio_delete_at < ?")
      .all(now()) as { id: string; audio_path: string }[];
  }

  clearAudio(sessionId: string) {
    this.db.prepare("UPDATE sessions SET audio_path = NULL, audio_delete_at = NULL, audio_retention = 'none' WHERE id = ?").run(sessionId);
  }

  setExtractedThrough(sessionId: string, seq: number) {
    this.db.prepare("UPDATE sessions SET extracted_through_seq = ? WHERE id = ? AND extracted_through_seq < ?").run(seq, sessionId, seq);
  }

  segmentsAfter(sessionId: string, seq: number): Segment[] {
    // A line the seller typed (a note) is read by the case listener only: the board extraction and the station never see it.
    return (this.db.prepare("SELECT * FROM segments WHERE session_id = ? AND seq > ? AND channel != 'typed' ORDER BY seq").all(sessionId, seq) as Record<string, unknown>[]).map(
      segmentFromRow,
    );
  }

  /**
   * Puts a line the seller typed into the transcript of a meeting, in order, at the moment it was typed. It is no recording, so no consent is
   * needed. Its speaker is `note:<note id>`, which the transcript shows as a note and the case listener reads as our side's statement.
   */
  addTypedLines(userId: string, boardId: string, noteId: string, lines: { text: string; /** The client attendee the sentence says spoke it: written only when the note is the kind allowed to attribute. */ attendee?: string | null }[]): Segment[] {
    const board = this.boardFor(userId, boardId);
    const found = this.db.prepare("SELECT * FROM sessions WHERE board_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(boardId) as Record<string, unknown> | undefined;
    const session = found ? { id: String(found.id), started_at: found.started_at ? String(found.started_at) : null } : { id: this.createSession(userId, boardId, "note").id, started_at: null };
    const last = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS n, COALESCE(MAX(end_ms), 0) AS e FROM segments WHERE session_id = ?").get(session.id) as { n: number; e: number };
    const at = Math.max(0, Math.round(session.started_at ? Math.max(Number(last.e), Date.now() - Date.parse(session.started_at)) : Number(last.e)));
    const out: Segment[] = [];
    const insert = this.db.prepare("INSERT INTO segments (id, session_id, seq, speaker, channel, start_ms, end_ms, text, lang, stt_confidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    lines.forEach((l, i) => {
      const segment: Segment = { id: nid("seg"), session_id: session.id, seq: Number(last.n) + 1 + i, speaker: l.attendee ? `note:${noteId}:${l.attendee}` : `note:${noteId}`, channel: "typed", start_ms: at, end_ms: at, text: l.text, lang: displayLang(board), stt_confidence: 1 };
      insert.run(segment.id, segment.session_id, segment.seq, segment.speaker, segment.channel, segment.start_ms, segment.end_ms, segment.text, segment.lang, segment.stt_confidence);
      out.push(segment);
    });
    return out;
  }

  /** What a note typed into its meeting, line by line. */
  typedTexts(noteId: string): string[] {
    return (this.db.prepare("SELECT text FROM segments WHERE channel = 'typed' AND (speaker = ? OR speaker LIKE ? ESCAPE '\\') ORDER BY seq").all(`note:${noteId}`, likeNote(noteId)) as { text: string }[]).map((r) => r.text);
  }

  deleteTypedLine(noteId: string) {
    this.db.prepare("DELETE FROM segments WHERE channel = 'typed' AND (speaker = ? OR speaker LIKE ? ESCAPE '\\')").run(`note:${noteId}`, likeNote(noteId));
  }

  maxSegmentSeq(sessionId: string): number {
    return Number((this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM segments WHERE session_id = ?").get(sessionId) as { n: number }).n);
  }

  session(sessionId: string): SessionRow | null {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId) as Record<string, unknown> | undefined;
    return row ? sessionFromRow(row) : null;
  }

  sessionFor(userId: string, sessionId: string): SessionRow {
    const session = this.session(sessionId);
    if (!session) throw new HttpError(404, "Not found");
    this.reach(userId, session.board_id);
    return session;
  }

  applyModelOps(boardId: string, ops: ModelOp[], meta: { modelRunId?: string | null } = {}) {
    return this.tx(() => {
      const board = this.board(boardId);
      if (!board) throw new HttpError(404, "Board not found");
      const result = applyPatch({
        boardId,
        items: this.items(boardId),
        segments: this.segmentsForBoard(boardId),
        actor: "model",
        ops,
        now: now(),
        nextSeq: this.nextSeq(boardId),
        anxietyEnabled: board.anxiety_enabled,
        modelRunId: meta.modelRunId ?? null,
        newId: nid,
      });
      this.writeState(boardId, result.items, result.events, result.proposals);
      const suggestions =
        result.suggestions ??
        suggestFromGaps(result.items, displayLang(board), board.anxiety_enabled, now(), boardId, nid);
      this.replaceNewSuggestions(boardId, suggestions);
      this.touch(boardId);
      return result;
    });
  }

  applyOwnerOp(userId: string, boardId: string, op: OwnerOp) {
    this.boardFor(userId, boardId);
    return this.tx(() => {
      const board = this.board(boardId)!;
      const result = applyPatch({
        boardId,
        items: this.items(boardId),
        segments: this.segmentsForBoard(boardId),
        actor: "owner",
        ops: [op],
        now: now(),
        nextSeq: this.nextSeq(boardId),
        anxietyEnabled: board.anxiety_enabled,
        newId: nid,
      });
      if (result.rejected.length) throw new HttpError(400, result.rejected[0].error);
      this.writeState(boardId, result.items, result.events, result.proposals);
      this.touch(boardId);
      return result;
    });
  }

  acceptProposal(userId: string, proposalId: string) {
    const proposal = this.proposal(proposalId);
    if (!proposal || proposal.status !== "pending") throw new HttpError(404, "Not found");
    this.reach(userId, proposal.board_id);
    return this.tx(() => {
      const board = this.board(proposal.board_id)!;
      const result = applyPatch({
        boardId: board.id,
        items: this.items(board.id),
        segments: this.segmentsForBoard(board.id),
        actor: "owner_accept",
        ops: [proposal.op],
        now: now(),
        nextSeq: this.nextSeq(board.id),
        anxietyEnabled: board.anxiety_enabled,
        newId: nid,
      });
      if (result.rejected.length) throw new HttpError(400, result.rejected[0].error);
      this.writeState(board.id, result.items, result.events, result.proposals);
      this.db.prepare("UPDATE proposals SET status = 'accepted' WHERE id = ?").run(proposalId);
      this.refreshGaps(board.id);
      this.touch(board.id);
      return result;
    });
  }

  rejectProposal(userId: string, proposalId: string) {
    const proposal = this.proposal(proposalId);
    if (!proposal || proposal.status !== "pending") throw new HttpError(404, "Not found");
    this.reach(userId, proposal.board_id);
    this.db.prepare("UPDATE proposals SET status = 'rejected' WHERE id = ?").run(proposalId);
  }

  setSuggestionStatus(userId: string, id: string, status: "asked" | "dismissed") {
    const row = this.db.prepare("SELECT board_id FROM suggestions WHERE id = ?").get(id) as { board_id: string } | undefined;
    if (!row) throw new HttpError(404, "Not found");
    this.reach(userId, row.board_id);
    this.db.prepare("UPDATE suggestions SET status = ? WHERE id = ?").run(status, id);
  }

  shareField(userId: string, boardId: string, field: string, shared: boolean) {
    const board = this.boardFor(userId, boardId);
    const items = this.items(boardId).filter((item) => item.field === field && item.status === "active");
    return this.tx(() => {
      const result = applyPatch({
        boardId,
        items: this.items(boardId),
        segments: this.segmentsForBoard(boardId),
        actor: "owner",
        ops: items.map((item) => ({ op: "set_share" as const, item_id: item.id, shared })),
        now: now(),
        nextSeq: this.nextSeq(boardId),
        anxietyEnabled: board.anxiety_enabled,
        newId: nid,
      });
      this.writeState(boardId, result.items, result.events, result.proposals);
      this.touch(boardId);
      return result;
    });
  }

  createShare(userId: string, boardId: string, mode: "live" | "snapshot", days = 14) {
    this.boardFor(userId, boardId);
    const view = this.composeView(boardId, mode, false);
    const row = {
      id: nid("shr"),
      token: secret(24),
      expires_at: new Date(Date.now() + days * 86400000).toISOString(),
      created_at: now(),
    };
    this.db
      .prepare(
        `INSERT INTO share_links (id, board_id, token, mode, snapshot_json, snapshot_seq, expires_at, revoked, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        row.id,
        boardId,
        row.token,
        mode,
        mode === "snapshot" ? JSON.stringify(view) : null,
        mode === "snapshot" ? view.seq : null,
        row.expires_at,
        row.created_at,
      );
    this.db.prepare("UPDATE share_links SET created_by = ? WHERE id = ?").run(userId, row.id);
    return { ...row, mode, path: `/c/${row.token}` };
  }

  revokeShare(userId: string, shareId: string) {
    const row = this.db.prepare("SELECT board_id FROM share_links WHERE id = ?").get(shareId) as { board_id: string } | undefined;
    if (!row) throw new HttpError(404, "Not found");
    this.reach(userId, row.board_id);
    this.db.prepare("UPDATE share_links SET revoked = 1 WHERE id = ?").run(shareId);
  }

  setPaused(userId: string, boardId: string, paused: boolean) {
    this.boardFor(userId, boardId);
    if (paused) {
      const view = this.composeView(boardId, "live", false);
      this.db.prepare("UPDATE boards SET sharing_paused = 1, paused_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(view), now(), boardId);
    } else {
      this.db.prepare("UPDATE boards SET sharing_paused = 0, paused_json = NULL, updated_at = ? WHERE id = ?").run(now(), boardId);
    }
  }

  clientView(token: string): { view: ClientView; boardId: string } | null {
    const link = this.shareByToken(token);
    if (!link) return null;
    if (link.mode === "snapshot" && link.snapshot_json) {
      const view = JSON.parse(link.snapshot_json) as ClientView;
      view.mode = "snapshot";
      view.paused = false;
      // The brand stored at creation stays; an older snapshot without one takes the board's current deal workspace.
      if (view.brand === undefined || view.brand === SHARED_BRAND || !isWorkspace(view.brand)) {
        const brand = this.brandFor(this.board(link.board_id) ?? { crm_workspace: null });
        if (brand) view.brand = brand;
        else delete view.brand;
      }
      try {
        assertClientSafe(view);
      } catch {
        return { boardId: link.board_id, view: emptyView(link, view.language, view.title) };
      }
      return { boardId: link.board_id, view };
    }
    return { boardId: link.board_id, view: this.composeView(link.board_id, "live", true) };
  }

  clientFeedback(token: string, itemId: string, verdict: "yes" | "not_quite", note?: string) {
    const link = this.shareByToken(token);
    if (!link) throw new HttpError(404, "Link not found");
    const current = link.mode === "snapshot" && link.snapshot_json ? (JSON.parse(link.snapshot_json) as ClientView) : this.composeView(link.board_id, "live", true);
    const visible = current.sections.some((section) => section.items.some((item) => item.id === itemId));
    if (!visible) throw new HttpError(404, "That line is not on the shared board");
    const items = this.items(link.board_id);
    const item = items.find((candidate) => candidate.id === itemId);
    if (!item) throw new HttpError(404, "That line is not on the shared board");
    const before = { ...item, quote_ids: [...item.quote_ids], attrs: { ...item.attrs } };
    if (verdict === "yes") {
      const rank = ["GUESS", "MENTIONED", "CONFIRMED", "EVIDENCED", "CO_OWNED"];
      if (rank.indexOf(item.label) < rank.indexOf("CONFIRMED")) item.label = "CONFIRMED";
    } else {
      item.attrs = { ...item.attrs, client_correction: note?.trim() || "Not quite" };
    }
    item.updated_at = now();
    const event: BoardEvent = {
      seq: this.nextSeq(link.board_id),
      board_id: link.board_id,
      item_id: item.id,
      at: now(),
      session_time_ms: null,
      actor: "client_view",
      op: verdict === "yes" ? "raise_label" : "contradiction",
      before,
      after: { ...item, quote_ids: [...item.quote_ids], attrs: { ...item.attrs } },
      reason: verdict === "yes" ? "The client ticked yes on the shared view" : "The client said: not quite",
      quote_ids: [],
      model_run_id: null,
    };
    this.tx(() => {
      this.writeState(link.board_id, items.map((candidate) => (candidate.id === item.id ? item : candidate)), [event], []);
      this.refreshGaps(link.board_id);
      this.touch(link.board_id);
    });
  }

  preview(userId: string, boardId: string) {
    const board = this.boardFor(userId, boardId);
    const built = projectClient({
      title: board.opportunity_name,
      language: displayLang(board),
      items: this.items(boardId),
      segments: this.segmentsForBoard(boardId),
      seq: this.nextSeq(boardId) - 1,
      mode: "live",
      paused: false,
    });
    assertClientSafe(built.view);
    return built;
  }

  bundle(userId: string, boardId: string, atSeq?: number) {
    const board = this.boardFor(userId, boardId);
    const events = this.events(boardId);
    const typists = new Map<string, string>();
    // A typed line says who typed it, so every reader can show it as a note and none can mistake it for a spoken line.
    const segments = this.segmentsForBoard(boardId).map((s) => {
      if (s.channel !== "typed" || !s.speaker.startsWith("note:")) return s;
      const id = s.speaker.split(":")[1] ?? "";
      if (!typists.has(id)) typists.set(id, this.caseNotes.byId(id)?.by_bot ?? this.caseNotes.byId(id)?.author_name ?? "");
      return { ...s, typist: typists.get(id) };
    });
    const items = atSeq ? replayItems(events, atSeq) : this.items(boardId);
    const factors: FactorCheck = factorCheck(items, displayLang(board));
    return {
      board,
      historical: atSeq != null,
      at_seq: atSeq ?? null,
      sessions: this.sessions(boardId),
      segments,
      items: items.map((item) => decorateItem(item, segments, events)),
      suggestions: atSeq != null ? [] : this.suggestions(boardId),
      proposals: atSeq != null ? [] : this.proposals(boardId).filter((proposal) => proposal.status === "pending"),
      events: events.slice(-300),
      shares: this.shares(boardId),
      factors,
      field_meta: FIELD_META,
      seq: events.length ? events[events.length - 1].seq : 0,
    };
  }

  recordRun(input: {
    boardId: string;
    sessionId: string | null;
    tier: string;
    adapter: string;
    startedAt: string;
    applied: number;
    rejected: number;
    error?: string | null;
  }) {
    this.db
      .prepare(
        `INSERT INTO runs (id, board_id, session_id, tier, adapter, started_at, finished_at, applied, rejected, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(nid("run"), input.boardId, input.sessionId, input.tier, input.adapter, input.startedAt, now(), input.applied, input.rejected, input.error ?? null);
  }

  compact(boardId: string) {
    const board = this.board(boardId)!;
    const items = this.items(boardId)
      .filter((item) => item.status === "active")
      .map((item) => ({
        id: item.id,
        field: item.field,
        text: item.text,
        label: item.label,
        quote_ids: item.quote_ids,
        locked_by_owner: item.locked_by_owner,
      }));
    return { board, items };
  }

  /** The brand of the board's deal workspace, or undefined for a board that is not linked to a deal. */
  private brandFor(board: { crm_workspace: string | null }): ClientView["brand"] {
    return isWorkspace(board.crm_workspace) ? board.crm_workspace : undefined;
  }

  private composeView(boardId: string, mode: "live" | "snapshot", honorPause: boolean): ClientView {
    const board = this.board(boardId)!;
    const brand = this.brandFor(board);
    const branded = (view: ClientView): ClientView => (brand ? { ...view, brand } : view);
    if (honorPause && board.sharing_paused && board.paused_json) {
      const frozen = JSON.parse(board.paused_json) as ClientView;
      frozen.paused = true;
      return branded(frozen);
    }
    const built = projectClient({
      title: board.opportunity_name,
      language: displayLang(board),
      items: this.items(boardId),
      segments: this.segmentsForBoard(boardId),
      seq: Math.max(0, this.nextSeq(boardId) - 1),
      mode,
      paused: false,
    });
    try {
      assertClientSafe(built.view);
      return branded(built.view);
    } catch {
      return branded({
        title: board.opportunity_name,
        language: displayLang(board),
        paused: false,
        mode,
        seq: built.view.seq,
        sections: [],
      });
    }
  }

  private shareByToken(token: string): ShareRow | null {
    const row = this.db.prepare("SELECT * FROM share_links WHERE token = ? AND kind = 'board'").get(token) as Record<string, unknown> | undefined;
    if (!row) return null;
    const link = shareFromRow(row);
    if (link.revoked || link.expires_at < now()) return null;
    return link;
  }

  /** A workshop snapshot: the projected case (already an allowlist, src/case-present.ts) stored as it was, readable by token until it expires or is revoked. */
  createCaseShare(userId: string, boardId: string, view: unknown, days = 14) {
    this.boardFor(userId, boardId);
    const row = {
      id: nid("shr"),
      token: secret(24),
      expires_at: new Date(Date.now() + Math.min(Math.max(Math.round(days) || 14, 1), 14) * 86400000).toISOString(),
      created_at: now(),
    };
    this.db
      .prepare("INSERT INTO share_links (id, board_id, token, mode, snapshot_json, snapshot_seq, expires_at, revoked, created_at, kind) VALUES (?, ?, ?, 'snapshot', ?, NULL, ?, 0, ?, 'case')")
      .run(row.id, boardId, row.token, JSON.stringify(view), row.expires_at, row.created_at);
    this.db.prepare("UPDATE share_links SET created_by = ? WHERE id = ?").run(userId, row.id);
    return { ...row, mode: "snapshot" as const, path: `/w/${row.token}` };
  }

  /** The workshop snapshots on this board that are still open (not expired, not revoked), newest first, for the seller's panel. */
  caseSharesFor(userId: string, boardId: string) {
    this.boardFor(userId, boardId);
    const rows = this.db.prepare("SELECT id, token, expires_at, created_at FROM share_links WHERE board_id = ? AND kind = 'case' AND revoked = 0 AND expires_at > ? ORDER BY created_at DESC").all(boardId, now()) as { id: string; token: string; expires_at: string; created_at: string }[];
    return rows.map((r) => ({ id: r.id, path: `/w/${r.token}`, expires_at: r.expires_at, created_at: r.created_at }));
  }

  /** The stored snapshot for a token, or null when the token is unknown, revoked, expired or not a case snapshot. */
  caseShareJson(token: string): string | null {
    const row = this.db.prepare("SELECT * FROM share_links WHERE token = ? AND kind = 'case'").get(token) as Record<string, unknown> | undefined;
    if (!row) return null;
    const link = shareFromRow(row);
    if (link.revoked || link.expires_at < now() || !link.snapshot_json) return null;
    return link.snapshot_json;
  }

  private refreshGaps(boardId: string) {
    const board = this.board(boardId);
    if (!board) return;
    this.replaceNewSuggestions(boardId, suggestFromGaps(this.items(boardId), displayLang(board), board.anxiety_enabled, now(), boardId, nid));
  }

  private replaceNewSuggestions(boardId: string, suggestions: Suggestion[]) {
    this.db.prepare("DELETE FROM suggestions WHERE board_id = ? AND status = 'new'").run(boardId);
    const insert = this.db.prepare(
      "INSERT INTO suggestions (id, board_id, type, text, targets, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const suggestion of suggestions) {
      insert.run(suggestion.id, suggestion.board_id, suggestion.type, suggestion.text, suggestion.targets, suggestion.status, suggestion.created_at);
    }
  }

  private writeState(boardId: string, items: Item[], events: BoardEvent[], proposals: Proposal[]) {
    this.db.prepare("DELETE FROM items WHERE board_id = ?").run(boardId);
    const insertItem = this.db.prepare(
      `INSERT INTO items (id, board_id, field, text, client_text, label, confidence, quote_ids_json, stakeholder_id, attrs_json, intents_json, status, locked_by_owner, shared, share_quotes, previous_text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const item of items) {
      insertItem.run(
        item.id,
        item.board_id,
        item.field,
        item.text,
        item.client_text,
        item.label,
        item.confidence,
        JSON.stringify(item.quote_ids),
        item.stakeholder_id,
        JSON.stringify(item.attrs),
        JSON.stringify(intentsFor(item.field, item.text)),
        item.status,
        item.locked_by_owner ? 1 : 0,
        item.shared ? 1 : 0,
        item.share_quotes ? 1 : 0,
        item.previous_text,
        item.created_at,
        item.updated_at,
      );
    }
    const insertEvent = this.db.prepare(
      `INSERT INTO events (board_seq, board_id, item_id, at, session_time_ms, actor, op, before_json, after_json, reason, quote_ids_json, model_run_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const event of events) {
      insertEvent.run(
        event.seq,
        event.board_id,
        event.item_id,
        event.at,
        event.session_time_ms,
        event.actor,
        event.op,
        event.before ? JSON.stringify(event.before) : null,
        event.after ? JSON.stringify(event.after) : null,
        event.reason,
        JSON.stringify(event.quote_ids),
        event.model_run_id,
      );
    }
    const insertProposal = this.db.prepare(
      "INSERT INTO proposals (id, board_id, item_id, op_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const proposal of proposals) {
      insertProposal.run(proposal.id, proposal.board_id, proposal.item_id, JSON.stringify(proposal.op), proposal.status, proposal.created_at);
    }
  }

  private linkConsent(session: SessionRow, segments: Segment[], board: Board) {
    if (session.consent_segment_id) return;
    const hit = segments.find((segment) =>
      isConsentUtterance(segment.text, session.consent_quote, { speaker: segment.speaker, seq: segment.seq, language: board.language, language2: board.language2 }),
    );
    if (!hit) return;
    this.db
      .prepare("UPDATE sessions SET consent_segment_id = ?, consent_quote = ?, consent_at = COALESCE(consent_at, ?) WHERE id = ?")
      .run(hit.id, hit.text, now(), session.id);
  }

  private insertSession(session: SessionRow) {
    this.db
      .prepare(
        `INSERT INTO sessions (id, board_id, kind, status, started_at, ended_at, consent_checkbox, consent_declined, consent_quote, consent_segment_id, consent_at, speakers_json, audio_retention, audio_delete_at, audio_path, extracted_through_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.board_id,
        session.kind,
        session.status,
        session.started_at,
        session.ended_at,
        session.consent_checkbox ? 1 : 0,
        session.consent_declined ? 1 : 0,
        session.consent_quote,
        session.consent_segment_id,
        session.consent_at,
        JSON.stringify(session.speakers),
        session.audio_retention,
        session.audio_delete_at,
        session.audio_path,
        session.extracted_through_seq,
        session.created_at,
      );
  }

  private board(id: string): Board | null {
    const row = this.db.prepare("SELECT * FROM boards WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? boardFromRow(row) : null;
  }

  private items(boardId: string): Item[] {
    return (this.db.prepare("SELECT * FROM items WHERE board_id = ?").all(boardId) as Record<string, unknown>[]).map(itemFromRow);
  }

  /** The newest transcript lines of a board the user owns, oldest first. */
  recentSegments(userId: string, boardId: string, n: number): Segment[] {
    this.boardFor(userId, boardId);
    return this.segmentsForBoard(boardId).slice(-n);
  }

  private segmentsForBoard(boardId: string): Segment[] {
    return (
      this.db
        .prepare(
          `SELECT g.* FROM segments g JOIN sessions s ON s.id = g.session_id
           WHERE s.board_id = ? ORDER BY g.start_ms, g.seq`,
        )
        .all(boardId) as Record<string, unknown>[]
    ).map(segmentFromRow);
  }

  private events(boardId: string): BoardEvent[] {
    return (this.db.prepare("SELECT * FROM events WHERE board_id = ? ORDER BY board_seq").all(boardId) as Record<string, unknown>[]).map(eventFromRow);
  }

  private suggestions(boardId: string): Suggestion[] {
    return (this.db.prepare("SELECT * FROM suggestions WHERE board_id = ? ORDER BY created_at").all(boardId) as Record<string, unknown>[]).map(
      (row) => ({
        id: String(row.id),
        board_id: String(row.board_id),
        type: row.type as Suggestion["type"],
        text: String(row.text),
        targets: row.targets ? String(row.targets) : null,
        status: row.status as Suggestion["status"],
        created_at: String(row.created_at),
      }),
    );
  }

  private proposals(boardId: string): Proposal[] {
    return (this.db.prepare("SELECT * FROM proposals WHERE board_id = ? ORDER BY created_at").all(boardId) as Record<string, unknown>[]).map(
      proposalFromRow,
    );
  }

  private proposal(id: string): Proposal | null {
    const row = this.db.prepare("SELECT * FROM proposals WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? proposalFromRow(row) : null;
  }

  private sessions(boardId: string): SessionRow[] {
    return (this.db.prepare("SELECT * FROM sessions WHERE board_id = ? ORDER BY created_at").all(boardId) as Record<string, unknown>[]).map(sessionFromRow);
  }

  private shares(boardId: string) {
    return (this.db.prepare("SELECT * FROM share_links WHERE board_id = ? AND kind = 'board' ORDER BY created_at DESC").all(boardId) as Record<string, unknown>[]).map(
      (row) => {
        const link = shareFromRow(row);
        return {
          id: link.id,
          mode: link.mode,
          expires_at: link.expires_at,
          revoked: link.revoked,
          created_at: link.created_at,
          path: `/c/${link.token}`,
        };
      },
    );
  }

  private nextSeq(boardId: string): number {
    const row = this.db.prepare("SELECT COALESCE(MAX(board_seq), 0) AS n FROM events WHERE board_id = ?").get(boardId) as { n: number };
    return Number(row.n) + 1;
  }

  private touch(boardId: string) {
    this.db.prepare("UPDATE boards SET updated_at = ? WHERE id = ?").run(now(), boardId);
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

function now(): string {
  return new Date().toISOString();
}

function bool(value: unknown): boolean {
  return Number(value) === 1;
}

function json<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function boardFromRow(row: Record<string, unknown>): Board {
  return {
    id: String(row.id),
    owner_id: String(row.owner_id),
    opportunity_name: String(row.opportunity_name),
    language: String(row.language),
    language2: row.language2 ? String(row.language2) : null,
    detected_language: row.detected_language ? String(row.detected_language) : null,
    offer_notes: String(row.offer_notes ?? ""),
    anxiety_enabled: bool(row.anxiety_enabled),
    sharing_paused: bool(row.sharing_paused),
    paused_json: row.paused_json ? String(row.paused_json) : null,
    crm_workspace: row.crm_workspace ? String(row.crm_workspace) : null,
    crm_company_id: row.crm_company_id ? String(row.crm_company_id) : null,
    crm_opportunity_id: row.crm_opportunity_id ? String(row.crm_opportunity_id) : null,
    rehearsal_case_id: row.rehearsal_case_id ? String(row.rehearsal_case_id) : null,
    space_id: row.space_id ? String(row.space_id) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function sessionFromRow(row: Record<string, unknown>): SessionRow {
  return {
    id: String(row.id),
    board_id: String(row.board_id),
    kind: String(row.kind),
    status: String(row.status),
    started_at: row.started_at ? String(row.started_at) : null,
    ended_at: row.ended_at ? String(row.ended_at) : null,
    consent_checkbox: bool(row.consent_checkbox),
    consent_declined: bool(row.consent_declined),
    consent_quote: row.consent_quote ? String(row.consent_quote) : null,
    consent_segment_id: row.consent_segment_id ? String(row.consent_segment_id) : null,
    consent_at: row.consent_at ? String(row.consent_at) : null,
    speakers: json(row.speakers_json, []),
    audio_retention: String(row.audio_retention ?? "none"),
    audio_delete_at: row.audio_delete_at ? String(row.audio_delete_at) : null,
    audio_path: row.audio_path ? String(row.audio_path) : null,
    extracted_through_seq: Number(row.extracted_through_seq ?? 0),
    transcribe_status: row.transcribe_status === "processing" || row.transcribe_status === "done" || row.transcribe_status === "error" ? row.transcribe_status : null,
    transcribe_error: row.transcribe_error ? String(row.transcribe_error) : null,
    created_at: String(row.created_at),
  };
}

function segmentFromRow(row: Record<string, unknown>): Segment {
  return {
    id: String(row.id),
    session_id: String(row.session_id),
    seq: Number(row.seq),
    speaker: String(row.speaker),
    channel: String(row.channel),
    start_ms: Number(row.start_ms),
    end_ms: Number(row.end_ms),
    text: String(row.text),
    lang: String(row.lang),
    stt_confidence: Number(row.stt_confidence),
  };
}

function itemFromRow(row: Record<string, unknown>): Item {
  return {
    id: String(row.id),
    board_id: String(row.board_id),
    field: row.field as Item["field"],
    text: String(row.text),
    client_text: row.client_text ? String(row.client_text) : null,
    label: row.label as Label,
    confidence: Number(row.confidence),
    quote_ids: json<string[]>(row.quote_ids_json, []),
    stakeholder_id: row.stakeholder_id ? String(row.stakeholder_id) : null,
    attrs: json(row.attrs_json, {}),
    intents: json<Intent[]>(row.intents_json, intentsFor(String(row.field), String(row.text))),
    status: row.status as Item["status"],
    locked_by_owner: bool(row.locked_by_owner),
    shared: bool(row.shared),
    share_quotes: bool(row.share_quotes),
    previous_text: row.previous_text ? String(row.previous_text) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function eventFromRow(row: Record<string, unknown>): BoardEvent {
  return {
    seq: Number(row.board_seq),
    board_id: String(row.board_id),
    item_id: row.item_id ? String(row.item_id) : null,
    at: String(row.at),
    session_time_ms: row.session_time_ms == null ? null : Number(row.session_time_ms),
    actor: row.actor as BoardEvent["actor"],
    op: String(row.op),
    before: json<Item | null>(row.before_json, null),
    after: json<Item | null>(row.after_json, null),
    reason: row.reason ? String(row.reason) : null,
    quote_ids: json<string[]>(row.quote_ids_json, []),
    model_run_id: row.model_run_id ? String(row.model_run_id) : null,
  };
}

function proposalFromRow(row: Record<string, unknown>): Proposal {
  return {
    id: String(row.id),
    board_id: String(row.board_id),
    item_id: row.item_id ? String(row.item_id) : null,
    op: json<ModelOp>(row.op_json, { op: "suggest_questions", items: [] }),
    status: row.status as Proposal["status"],
    created_at: String(row.created_at),
  };
}

function shareFromRow(row: Record<string, unknown>): ShareRow {
  return {
    id: String(row.id),
    board_id: String(row.board_id),
    token: String(row.token),
    mode: row.mode === "snapshot" ? "snapshot" : "live",
    snapshot_json: row.snapshot_json ? String(row.snapshot_json) : null,
    snapshot_seq: row.snapshot_seq == null ? null : Number(row.snapshot_seq),
    expires_at: String(row.expires_at),
    revoked: bool(row.revoked),
    created_at: String(row.created_at),
    kind: row.kind === "case" ? "case" : "board",
  };
}

function decorateItem(item: Item, segments: Segment[], events: BoardEvent[]) {
  const byId = new Map(segments.map((segment) => [segment.id, segment]));
  return {
    ...item,
    quotes: item.quote_ids
      .map((id) => byId.get(id))
      .filter((segment): segment is Segment => Boolean(segment))
      .map((segment) => ({
        id: segment.id,
        text: segment.text,
        start_ms: segment.start_ms,
        end_ms: segment.end_ms,
        speaker: segment.speaker,
      })),
    history: events
      .filter((event) => event.item_id === item.id)
      .slice(-8)
      .map((event) => ({
        seq: event.seq,
        at: event.at,
        actor: event.actor,
        op: event.op,
        reason: event.reason,
        previous_text: event.before?.text ?? null,
        session_time_ms: event.session_time_ms,
      })),
  };
}

function replayItems(events: BoardEvent[], upto: number): Item[] {
  const map = new Map<string, Item>();
  for (const event of events) {
    if (event.seq > upto) break;
    if (event.item_id && event.after) map.set(event.item_id, event.after);
  }
  return [...map.values()];
}

function emptyView(link: ShareRow, language: string, title: string): ClientView {
  return { title, language, paused: false, mode: link.mode, seq: 0, sections: [] };
}

/** Check a board's languages. Unknown codes are a 400. Returns the second language to store, or null. */
function checkLanguages(language: string, language2: string | null | undefined): string | null {
  if (!isValidBoardLanguage(language)) throw new HttpError(400, "Unknown language. Pick one from the list.");
  if (language2 === undefined || language2 === null || language2 === "") return null;
  if (!isLang(language2)) throw new HttpError(400, "Unknown second language. Pick one from the list.");
  return isAuto(language) || language2 === language ? null : language2;
}
