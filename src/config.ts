import path from "node:path";
import { parsePersonalTokens, type PersonalTokensMode } from "./personal-tokens.ts";
import { docusealFrom, type DocusealConfig } from "./docuseal.ts";
import { WORKSPACES, configureWorkspaces, loadWorkspaceDefs, workspaceDefs } from "./workspaces.ts";

export type AppConfig = {
  port: number;
  dbPath: string;
  anthropicKey: string;
  elevenKey: string;
  modelFast: string;
  modelStrong: string;
  scribeModel: string;
  scribeRealtimeModel: string;
  debounceMs: number;
  /** Hard cap on one board-extraction call, so a slow or stuck call never holds the per-board queue. */
  extractTimeoutMs: number;
  /** The same cap for a strong pass (uploads, the end of a meeting), which reads far more lines per call. EXTRACT_STRONG_TIMEOUT_MS. */
  extractStrongTimeoutMs: number;
  /** One extraction call reads at most this many lines and characters; longer transcripts are read in several calls. EXTRACT_BATCH_SEGMENTS, EXTRACT_BATCH_CHARS. */
  extractBatchSegments: number;
  /** How long one request may take to arrive in full, so a 30 MB upload on a weak mobile connection is not cut at Node's 300 s. UPLOAD_REQUEST_TIMEOUT_MS. */
  uploadRequestTimeoutMs: number;
  extractBatchChars: number;
  /** Conversation station (seller-only live checklist). */
  stationModel: string;
  stationDebounceMs: number;
  stationMaxWaitMs: number;
  stationTimeoutMs: number;
  /** Force a Scribe commit when one stretch of speech runs longer than this (0 = only voice-activity commits). */
  sttMaxSegmentMs: number;
  /** Scribe voice-activity silence before a commit, in seconds (empty = Scribe default). */
  sttVadSilenceSecs: string;
  /** Realtime model used with diarization for one-recorder audio (replay, room mic). Empty = no diarization. */
  sttDiarizeModel: string;
  /** Speech service switch: "azure" uses Azure AI Speech when configured; "elevenlabs" keeps Scribe. */
  sttProvider: "azure" | "elevenlabs";
  /** Azure AI Speech resource key, region (e.g. swedencentral) or full endpoint. Never logged. */
  azureSpeechKey: string;
  azureSpeechRegion: string;
  azureSpeechEndpoint: string;
  /** Azure locale for English boards. */
  azureEnLocale: string;
  /** Most speakers Azure separates in a whole-file transcript. */
  azureMaxSpeakers: number;
  /** Words to bias recognition toward (product names, customers). KRITT_STT_KEYTERMS, else ELEVENLABS_KEYTERMS. */
  sttKeyterms: string[];
  /** Log stage timings (no transcript text) as JSON lines. */
  timingLog: boolean;
  seedDemo: boolean;
  demoEmail: string;
  demoPassword: string;
  demoName: string;
  forceMock: boolean;
  /**
   * Password self-registration (only when password login is on). "open" = active account at once (local dev only),
   * "request" = a pending account that the owner must approve, "closed" = refused.
   */
  registration: "open" | "request" | "closed";
  /** Break-glass email + password sign-in. Off unless KRITT_PASSWORD_LOGIN=1. OIDC identity is the normal route. */
  passwordLogin: boolean;
  /** Owners: may use the admin page and are active on sign-in. KRITT_OWNER_EMAILS (comma list) plus KRITT_OWNER_EMAIL. */
  ownerEmails: string[];
  /** KRITT_OWN_DOMAINS: our own email domains, to tell our side from the client's on an invite. The owners' own non-free-mail domains count too. */
  ownDomains: string[];
  /** KRITT_OWN_DOMAINS_<WORKSPACE ID>, else the "ownDomains" of the workspace in the workspaces file: the own domains of one workspace. A workspace with none falls back to ownDomains. */
  ownDomainsByWorkspace: Record<string, string[]>;
  /** KRITT_SCOPE_ALL_HUMANS=1: every person who is not an owner is held to the space wall, not only people added to a space. Off by default (no change for existing second users). */
  scopeAllHumans: boolean;
  /** KRITT_REVIEWER_EMAILS (Gate 2): synthetic directory-reviewer sign-ins, exact addresses at reviewers.invalid only. They stay held to the space wall and may use /mcp/core (read-only) and nothing else of the connector. Empty by default. */
  reviewerEmails: string[];
  /** KRITT_SPACE_TWENTY_SYNC=1: would copy a deal's space to Twenty (src/space-twenty.ts). Off by default; no Twenty call is wired. */
  spaceTwentySync: boolean;
  /** OIDC identity (OIDC). Enabled when issuer and client id are set. */
  oidc: { issuer: string; clientId: string; clientSecret: string; redirectUri: string } | null;
  /** Public origin, e.g. https://kritt.example.com. Used for the OIDC callback. */
  publicUrl: string;
  /** Hosts that answer with a permanent redirect to publicUrl (e.g. the old kritt.example.com). */
  redirectHosts: string[];
  /**
   * Connector allow-list: OAuth redirect hosts that may register. Exact host or subdomain. Defaults to claude.ai, claude.com,
   * chatgpt.com and chat.openai.com; KRITT_MCP_REDIRECT_HOSTS replaces the defaults. Loopback http is always allowed.
   * An empty list (the override held no hosts) allows any https host in development and refuses registration in production.
   */
  mcpRedirectHosts: string[];
  /**
   * Exact redirect URIs allowed in addition to the hosts (full string match, any scheme), for clients that use a custom
   * scheme or a fixed path. Defaults to the Cursor and Grok callbacks; KRITT_MCP_REDIRECT_URIS replaces them. When
   * KRITT_MCP_REDIRECT_HOSTS is overridden, the default URIs are not applied.
   */
  mcpRedirectUris: string[];
  /** True when KRITT_PUBLIC_URL is https or NODE_ENV is production. */
  productionLike: boolean;
  /** Proxy hops in front of the server whose X-Forwarded-For entry is trusted (0 = ignore the header). KRITT_TRUST_PROXY; 1 when publicUrl is set. */
  trustProxy: number;
  /** Optional bootstrap owner account, created (or its password reset) at boot when both are set. */
  ownerEmail: string;
  ownerPassword: string;
  /** Directory service credential (KRITT_SERVICE_TOKEN, 32+ chars; empty = the /api/service routes answer 404) and the owner email the bots are created under. Never logged. */
  serviceToken: string;
  /** The previous service credential (KRITT_SERVICE_TOKEN_PREV, 32+ chars), accepted during a rotation window only. Empty = off. Never logged. */
  serviceTokenPrev?: string;
  serviceOwner: string;
  /**
   * API tokens made without a bot (POST /api/tokens, bot_id NULL) act as the person on every route, with no lane.
   * KRITT_PERSONAL_TOKENS: unset or "allow" keeps today's behaviour; "refuse" rejects such a token on the API, /mcp and the live
   * socket, and POST /api/tokens refuses to make one. Any other value is treated as "refuse" (fail closed). Bot tokens, browser
   * sessions and OAuth connector grants are not affected.
   */
  personalTokens: PersonalTokensMode;
  /** Stored person and case pages: how old one may be and still be served (KRITT_PAGES_MAX_AGE_HOURS, 36), and the Oslo hour after which the nightly rebuild runs (KRITT_PAGES_REBUILD_HOUR, 3; -1 = off). */
  pagesMaxAgeHours: number;
  pagesRebuildHour: number;
  signalsReal?: string;
  researchLive?: boolean; researchTestDeals?:string;
  researchKey?: string;
  researchWebhookKey?: string;
  researchRunCents?: number;
  researchDailyCents?: number;
  /**
   * Daily reconciliation (src/reconcile.ts). KRITT_RECONCILE_STALE_DAYS: an open deal or prep case with no visible event for this many days is stale (default 14, 1 to 365).
   * KRITT_RECONCILE_RENUDGE_DAYS: an unchanged group of gaps is posted again after this many days (default 7, 1 to 365).
   * KRITT_RECONCILE_LAPSED_DAYS: a caution that lapsed longer ago than this is left alone (default 30, 1 to 365).
   */
  reconcileStaleDays: number;
  reconcileRenudgeDays: number;
  reconcileLapsedDays: number;
  /**
   * Source pins (src/source-pins.ts). KRITT_PIN_SOURCE_PATTERN: a JavaScript regex source, case-insensitive; an event whose source matches it needs a pin
   * (default: a file under a digest or digests folder). KRITT_PIN_DUE_DAYS: a source not pinned after this many days is a pin_due gap (default 60, 1 to 89).
   */
  pinSourcePattern: string;
  pinDueDays: number;
  ownerName: string;
  /** Where 7-day recordings are written. Defaults to an "audio" folder next to the database. */
  audioDir: string;
  /** SQLite journal mode. WAL locally; DELETE is safer on a network share. */
  sqliteJournal: string;
  /** Twenty CRM, one entry per workspace. A workspace is on only when both its URL and key are set. */
  twenty: Record<string, { url: string; key: string }>;
  /** Twenty calls per minute per key before Kritt waits. KRITT_TWENTY_MAX_PER_MIN; 85 by default (Twenty refuses past 100). */
  twentyMaxPerMinute: number;
  /** Contracts and e-signature through DocuSeal (src/docuseal.ts). Null switches the feature off. */
  docuseal: DocusealConfig | null;
  /** Where signed contracts and audit logs are written. KRITT_CONTRACTS_DIR; a folder beside the database by default. */
  contractsDir: string;
};

/** A whole number of days from the environment, clamped to 1..365; unset or not a number is the default. */
const clampDays = (value: string | undefined, fallback: number): number => {
  const n = Math.floor(Number((value ?? "").trim() || NaN));
  return Number.isFinite(n) ? Math.min(365, Math.max(1, n)) : fallback;
};

function researchMoney(value:string|undefined,fallback:number) {
  if(value===undefined)return fallback;
  if(!/^\d{1,3}(?:\.\d{1,2})?$/.test(value))throw new Error("Invalid research budget.");
  const cents=Math.round(Number(value)*100);
  if(cents<1||cents>10000)throw new Error("Invalid research budget.");
  return cents;
}
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  configureWorkspaces(loadWorkspaceDefs(env));
  const forceMock = env.KRITT_FORCE_MOCK === "1";
  return {
    port: Number(env.PORT || 8787),
    dbPath: env.KRITT_DB || "./data/kritt.sqlite",
    anthropicKey: forceMock ? "" : (env.ANTHROPIC_API_KEY || "").trim(),
    elevenKey: forceMock ? "" : (env.ELEVENLABS_API_KEY || "").trim(),
    modelFast: env.ANTHROPIC_MODEL_FAST || "claude-haiku-5-5",
    modelStrong: env.ANTHROPIC_MODEL_STRONG || "claude-sonnet-5-5",
    scribeModel: env.ELEVENLABS_STT_MODEL || "scribe_v2",
    scribeRealtimeModel: env.ELEVENLABS_REALTIME_MODEL || "scribe_v2_realtime",
    debounceMs: Number(env.EXTRACT_DEBOUNCE_MS || 1500),
    extractTimeoutMs: Number(env.EXTRACT_TIMEOUT_MS || 25000),
    extractStrongTimeoutMs: Number(env.EXTRACT_STRONG_TIMEOUT_MS || 90000),
    extractBatchSegments: Number(env.EXTRACT_BATCH_SEGMENTS || 60),
    uploadRequestTimeoutMs: Number(env.UPLOAD_REQUEST_TIMEOUT_MS || 900000),
    extractBatchChars: Number(env.EXTRACT_BATCH_CHARS || 12000),
    stationModel: env.KRITT_STATION_MODEL || env.ANTHROPIC_MODEL_FAST || "claude-haiku-5-5",
    stationDebounceMs: Number(env.KRITT_STATION_DEBOUNCE_MS || 1200),
    stationMaxWaitMs: Number(env.KRITT_STATION_MAX_WAIT_MS || 5000),
    stationTimeoutMs: Number(env.KRITT_STATION_TIMEOUT_MS || 15000),
    sttMaxSegmentMs: Number(env.KRITT_STT_MAX_SEGMENT_MS ?? 20000),
    sttVadSilenceSecs: (env.KRITT_STT_VAD_SILENCE_SECS ?? "0.6").trim(),
    sttDiarizeModel: (env.KRITT_STT_DIARIZE_MODEL ?? "scribe_v3_live").trim(),
    sttProvider: (env.KRITT_STT_PROVIDER || "").trim().toLowerCase() === "azure" ? "azure" : "elevenlabs",
    azureSpeechKey: forceMock ? "" : (env.AZURE_SPEECH_KEY || "").trim(),
    azureSpeechRegion: (env.AZURE_SPEECH_REGION || "").trim(),
    azureSpeechEndpoint: (env.AZURE_SPEECH_ENDPOINT || "").trim(),
    azureEnLocale: (env.KRITT_AZURE_EN_LOCALE || "en-US").trim(),
    azureMaxSpeakers: Math.min(36, Math.max(2, Number(env.KRITT_AZURE_MAX_SPEAKERS || 4))),
    sttKeyterms: (env.KRITT_STT_KEYTERMS || env.ELEVENLABS_KEYTERMS || "").split(",").map((t) => t.trim()).filter(Boolean),
    timingLog: env.KRITT_TIMING === "1",
    seedDemo: env.KRITT_SEED_DEMO !== "0",
    demoEmail: (env.DEMO_EMAIL || "demo@kritt.local").toLowerCase(),
    demoPassword: env.DEMO_PASSWORD || "kritt-demo",
    demoName: env.DEMO_NAME || "Demo seller",
    forceMock,
    registration: registrationMode(env.KRITT_REGISTRATION),
    passwordLogin: env.KRITT_PASSWORD_LOGIN === "1",
    ownerEmails: [...new Set([...(env.KRITT_OWNER_EMAILS || "").split(","), env.KRITT_OWNER_EMAIL || ""].map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@")))],
    ownDomains: domainList(env.KRITT_OWN_DOMAINS),
    ownDomainsByWorkspace: ownDomainsFrom(env),
    scopeAllHumans: env.KRITT_SCOPE_ALL_HUMANS === "1",
    reviewerEmails: reviewerEmailList(env.KRITT_REVIEWER_EMAILS),
    spaceTwentySync: env.KRITT_SPACE_TWENTY_SYNC === "1",
    oidc: oidcFrom(env),
    publicUrl: (env.KRITT_PUBLIC_URL || "").trim().replace(/\/$/, ""),
    redirectHosts: (env.KRITT_REDIRECT_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
    mcpRedirectHosts: mcpRedirectHosts(env.KRITT_MCP_REDIRECT_HOSTS),
    mcpRedirectUris: mcpRedirectUris(env.KRITT_MCP_REDIRECT_URIS, env.KRITT_MCP_REDIRECT_HOSTS),
    productionLike: /^https:\/\//i.test((env.KRITT_PUBLIC_URL || "").trim()) || (env.NODE_ENV || "").toLowerCase() === "production",
    trustProxy: trustProxy(env.KRITT_TRUST_PROXY, Boolean((env.KRITT_PUBLIC_URL || "").trim())),
    ownerEmail: (env.KRITT_OWNER_EMAIL || "").trim().toLowerCase(),
    ownerPassword: env.KRITT_OWNER_PASSWORD || "",
    serviceToken: (env.KRITT_SERVICE_TOKEN || "").trim().length >= 32 ? (env.KRITT_SERVICE_TOKEN || "").trim() : "",
    serviceTokenPrev: (env.KRITT_SERVICE_TOKEN || "").trim().length >= 32 && (env.KRITT_SERVICE_TOKEN_PREV || "").trim().length >= 32 ? (env.KRITT_SERVICE_TOKEN_PREV || "").trim() : "",
    serviceOwner: (env.KRITT_SERVICE_OWNER || "").trim().toLowerCase(),
    personalTokens: parsePersonalTokens(env.KRITT_PERSONAL_TOKENS),
    pagesMaxAgeHours: Number(env.KRITT_PAGES_MAX_AGE_HOURS) > 0 ? Number(env.KRITT_PAGES_MAX_AGE_HOURS) : 36,
    pagesRebuildHour: env.KRITT_PAGES_REBUILD_HOUR !== undefined && /^-?\d+$/.test(env.KRITT_PAGES_REBUILD_HOUR.trim()) && Number(env.KRITT_PAGES_REBUILD_HOUR) >= -1 && Number(env.KRITT_PAGES_REBUILD_HOUR) <= 23 ? Number(env.KRITT_PAGES_REBUILD_HOUR) : 3,
    signalsReal: env.KRITT_SIGNALS_REAL,
    researchLive: env.KRITT_RESEARCH_LIVE==="1",
    researchKey: env.KRITT_RESEARCH_LIVE==="1"?(env.KRITT_RESEARCH_API_KEY||env.S2_ANTHROPIC_API_KEY||undefined):undefined,
    researchTestDeals: env.KRITT_RESEARCH_TEST_DEALS,
    researchWebhookKey: env.ANTHROPIC_WEBHOOK_SIGNING_KEY || undefined,
    researchRunCents: researchMoney(env.KRITT_RESEARCH_RUN_CAP_USD,300),
    researchDailyCents: researchMoney(env.KRITT_RESEARCH_DAILY_CAP_USD,1500),
    reconcileStaleDays: clampDays(env.KRITT_RECONCILE_STALE_DAYS, 14),
    reconcileRenudgeDays: clampDays(env.KRITT_RECONCILE_RENUDGE_DAYS, 7),
    reconcileLapsedDays: clampDays(env.KRITT_RECONCILE_LAPSED_DAYS, 30),
    pinSourcePattern: (env.KRITT_PIN_SOURCE_PATTERN || "").trim(),
    pinDueDays: Math.min(89, clampDays(env.KRITT_PIN_DUE_DAYS, 60)),
    ownerName: env.KRITT_OWNER_NAME || "Owner",
    audioDir: env.KRITT_AUDIO_DIR || path.join(path.dirname(env.KRITT_DB || "./data/kritt.sqlite"), "audio"),
    twenty: twentyFrom(env),
    twentyMaxPerMinute: Math.max(1, Number(env.KRITT_TWENTY_MAX_PER_MIN) || 85),
    docuseal: docusealFrom(env),
    contractsDir: env.KRITT_CONTRACTS_DIR || path.join(path.dirname(env.KRITT_DB || "./data/kritt.sqlite"), "contracts"),
    sqliteJournal: /^(WAL|DELETE|TRUNCATE|PERSIST)$/i.test(env.KRITT_SQLITE_JOURNAL || "") ? (env.KRITT_SQLITE_JOURNAL as string).toUpperCase() : "WAL",
  };
}

export const DEFAULT_MCP_REDIRECT_HOSTS = ["claude.ai", "claude.com", "chatgpt.com", "chat.openai.com"];

/**
 * Cursor desktop: the custom-scheme callback reported in Cursor's forum threads (Cursor's docs list only the https and
 * localhost callbacks). Cursor web agents: https://www.cursor.com/agents/mcp/oauth/callback (Cursor docs). Grok: the two
 * redirect_uris in xAI's published client metadata at https://grok.com/oauth/mcp-client.json.
 */
export const DEFAULT_MCP_REDIRECT_URIS: Record<string, string> = {
  "cursor://anysphere.cursor-mcp/oauth/callback": "Cursor (desktop app)",
  "https://www.cursor.com/agents/mcp/oauth/callback": "Cursor (web agents)",
  "https://grok.com/connectors-oauth-exchange-code/": "Grok",
  "https://console.x.ai/connectors-oauth-exchange-code/": "Grok",
};

function mcpRedirectUris(value: string | undefined, hostsOverride: string | undefined): string[] {
  if (value && value.trim()) return value.split(",").map((u) => u.trim()).filter(Boolean);
  return hostsOverride && hostsOverride.trim() ? [] : Object.keys(DEFAULT_MCP_REDIRECT_URIS);
}

function mcpRedirectHosts(value: string | undefined): string[] {
  if (!value || !value.trim()) return [...DEFAULT_MCP_REDIRECT_HOSTS];
  return value.split(",").map((h) => h.trim().toLowerCase()).filter((h) => h && h !== "none");
}

function trustProxy(value: string | undefined, hasPublicUrl: boolean): number {
  const raw = (value ?? "").trim();
  if (!raw) return hasPublicUrl ? 1 : 0;
  const hops = Number(raw);
  return Number.isInteger(hops) && hops >= 0 && hops <= 5 ? hops : 0;
}

function registrationMode(value: string | undefined): AppConfig["registration"] {
  const mode = (value || "open").trim().toLowerCase();
  return mode === "closed" ? "closed" : mode === "request" ? "request" : "open";
}

function oidcFrom(env: NodeJS.ProcessEnv): AppConfig["oidc"] {
  const issuer = (env.KRITT_OIDC_ISSUER || "").trim();
  const clientId = (env.KRITT_OIDC_CLIENT_ID || "").trim();
  if (!issuer || !clientId) return null;
  const base = (env.KRITT_PUBLIC_URL || "").trim().replace(/\/$/, "");
  const redirectUri = (env.KRITT_OIDC_REDIRECT_URI || (base ? `${base}/auth/callback` : "")).trim();
  if (!redirectUri) return null;
  return { issuer, clientId, clientSecret: (env.KRITT_OIDC_CLIENT_SECRET || "").trim(), redirectUri };
}

/** The environment variable suffix of a workspace: its id in upper case, dashes as underscores. */
const envSuffix = (id: string): string => id.toUpperCase().replace(/-/g, "_");

function ownDomainsFrom(env: NodeJS.ProcessEnv): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const w of workspaceDefs()) {
    const fromEnv = domainList(env[`KRITT_OWN_DOMAINS_${envSuffix(w.id)}`]);
    out[w.id] = fromEnv.length ? fromEnv : w.ownDomains;
  }
  return out;
}

function twentyFrom(env: NodeJS.ProcessEnv): AppConfig["twenty"] {
  const out: AppConfig["twenty"] = {};
  for (const ws of WORKSPACES) {
    const url = (env[`KRITT_TWENTY_URL_${envSuffix(ws)}`] || "").trim().replace(/\/+$/, "");
    const key = (env[`KRITT_TWENTY_KEY_${envSuffix(ws)}`] || "").trim();
    if (key && /^https?:\/\//i.test(url)) out[ws] = { url, key };
  }
  return out;
}

/** A comma list of email domains, lower case, with no leading @, each with a dot. */
/** Exact synthetic reviewer addresses, lower case, at reviewers.invalid only (a name that can never receive mail). Anything else is dropped. */
export function reviewerEmailList(v: string | undefined): string[] {
  return [...new Set((v || "").split(",").map((e) => e.trim().toLowerCase()).filter((e) => /^[a-z0-9][a-z0-9._-]{2,63}@reviewers\.invalid$/.test(e)))];
}

function domainList(v: string | undefined): string[] {
  return [...new Set((v || "").split(",").map((d) => d.trim().toLowerCase().replace(/^@/, "")).filter((d) => d.includes(".")))];
}
