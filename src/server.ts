import { heartbeat, withHeartbeat } from "./heartbeat.ts";
import { clearCompanyScope } from "./space-company.ts";
import { normEmail } from "./ids.ts";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import type { AppConfig } from "./config.ts";
import { logPersonalTokenRefusal, PERSONAL_TOKEN_SOCKET_REFUSAL, requestRoute } from "./personal-tokens.ts";
import { listFixtures, loadFixture } from "./fixtures.ts";
import type { Llm } from "./llm.ts";
import { createLlm } from "./llm.ts";
import { createBatchStt, openLiveStt, type LiveStt, type TranscriptLine } from "./stt.ts";
import { HttpError, openStore, type Store, type User } from "./store.ts";
import { createCrmFields, type CrmFieldsSource } from "./crm-fields.ts";
import { createCrm } from "./crm-routes.ts";
import { createCases } from "./cases.ts";
import { legacyRedirect } from "./legacy-routes.ts";
import type { ListenDeps } from "./case-listener.ts";
import { createCaseRoutes } from "./case-routes.ts";
import { createDealShareRoutes } from "./deal-share-routes.ts";
import type { CaseCaller } from "./business-case.ts";
import { ensureFindings } from "./meeting-findings.ts";
import { createRehearse } from "./rehearse.ts";
import { createLive, type LiveApi } from "./live.ts";
import { createMeetingBrief } from "./meeting-brief.ts";
import { ACK_EVERY, createLiveResume, JUMP_MS, parseFrame, type Channel, type ParsedFrame } from "./live-resume.ts";
import { createPresentRoutes } from "./present-routes.ts";
import { createCoach } from "./coach.ts";
import { createSellProfileRoutes } from "./sell-profile-routes.ts";
import { runAs } from "./actor.ts";
import { createSpaceRoutes } from "./space-routes.ts";
import { createSpaceGate } from "./space-gate.ts";
import { botBound, botScopeRefusal, isBotWriteRoute, makeEnforce, refuseScope, refuseUnlisted } from "./lane-guard.ts";
import type { Authed } from "./bot-store.ts";
import { createBotRoutes } from "./bot-routes.ts";
import { createServiceRoutes } from "./service-routes.ts";
import { createReconcileRoutes } from "./reconcile-routes.ts";
import { createSignalRoutes } from "./signal-routes.ts";
import { createSignalJob } from "./signals/fetch-job.ts";
import { createSpaceFeedRoutes } from "./space-feed.ts";
import { createPinRoutes } from "./pin-routes.ts";
import { createContractRoutes } from "./contract-routes.ts";
import { createErasureRoutes } from "./erasure-routes.ts";
import { createMandateRoutes } from "./mandate-routes.ts";
import { createMethodRoutes } from "./method-routes.ts";
import { createShelfRoutes } from "./shelf-routes.ts";
import { createSkillRoutes } from "./skill-routes.ts";
import { loadSkill } from "./skill.ts";
import { createRotaRoutes } from "./rota-routes.ts";
import { createProposalRoutes } from "./proposal-routes.ts";
import { ScriptStore } from "./rehearse-store.ts";
import { createScript, type Script } from "./script.ts";
import type { CaseBuilder } from "./case-builder.ts";
import { boardsSummary } from "./boards-summary.ts";
import { createDeals } from "./deals-routes.ts";
import { createBoardOps } from "./board-ops-routes.ts";
import { createWorkstreamRoutes } from "./workstream-routes.ts";
import { proposeWorkstreams, type WorkModels } from "./workstream-listener.ts";
import { createChanges } from "./changes.ts";
import { createAsk, type AskClient } from "./ask.ts";
import { createIntake, type Ingest } from "./intake-routes.ts";
import { enabledWorkspaces } from "./crm-twenty.ts";
import { createBotTools, type BotTools } from "./bot-tools.ts";
import { createPages } from "./page-builder.ts";
import { twentySources, type PersonSources } from "./person-lookup.ts";
import { mountMcp } from "./mcp.ts";
import { clientIp, isMachineEndpoint, mountOauth } from "./oauth.ts";
import { createSalesforce, prepareMergeRevocation } from "./salesforce.ts";
import { createSalesforceRoutes, asSalesforceError } from "./salesforce-routes.ts";
import { OauthStore } from "./oauth-store.ts";
import { authorizeUrl, decodeFlow, encodeFlow, exchangeCode, FLOW_COOKIE, FLOW_MAX_AGE_S, metadata, newFlow, safeNext, sameValue, verifyIdToken } from "./oidc.ts";
import { buildZip } from "./zip.ts";
import { displayLang, isAuto } from "./i18n.ts";
import { detectLanguage } from "./langdetect.ts";
import { createPrepPlanner, extractPrepText, PREP_MAX_BYTES, seedQuestions, unseedQuestions } from "./prep.ts";
import { handleDemo, scanDemos } from "./demos.ts";
import { AudioTooLongError } from "./stt-azure.ts";
import { applyMeeting, createStationModel, segSide, setManualCheck, Station, type CheckStatus, type StationState } from "./station.ts";

/** Bump when the privacy notice changes in a way people must accept again. */
export const PRIVACY_VERSION = "2026-11-18";
import type { OwnerOp, Segment } from "./types.ts";
import { batchSegments, type BatchLimits } from "./extract-batches.ts";
import { countMerge, mergeUsers, resolveMerge } from "./user-merge.ts";
import { isScannerProbe } from "./scanner-trap.ts";
import { UPLOAD_MAX_BYTES } from "../web/upload-kinds.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(ROOT, "web");

type Sub = {
  res: http.ServerResponse;
  kind: "internal" | "client";
  token?: string;
  /** Who opened this stream, for a seller's own board stream: closed when their access to the workspace is taken away. */
  user?: string;
  /** A seller's own Present window (workshop mode). It gets `present` events only, never board or share views. */
  present?: boolean;
};

class Hub {
  private rooms = new Map<string, Set<Sub>>();
  constructor(private viewFor: (token: string) => unknown) {}

  add(boardId: string, sub: Sub) {
    let set = this.rooms.get(boardId);
    if (!set) {
      set = new Set();
      this.rooms.set(boardId, set);
    }
    set.add(sub);
    sub.res.on("close", () => set!.delete(sub));
  }

  /** Closes every seller stream one person opened (a partner whose seat was removed keeps no live view). */
  drop(userId: string) {
    for (const set of this.rooms.values()) for (const sub of [...set]) if (sub.user === userId) { set.delete(sub); sub.res.end(); }
  }

  board(boardId: string) {
    this.write(boardId, "idle");
  }

  /** Seller-only station view. Internal subscribers only, never client share links. */
  station(boardId: string, view: unknown) {
    const set = this.rooms.get(boardId);
    if (!set) return;
    const data = JSON.stringify(view);
    for (const sub of set) if (sub.kind === "internal") sub.res.write(`event: station\ndata: ${data}\n\n`);
  }

  /** The workshop window's view, pushed to the seller's own Present windows on this meeting. Never to share links. */
  present(boardId: string, view: unknown) {
    const set = this.rooms.get(boardId);
    if (!set) return;
    const data = JSON.stringify(view);
    for (const sub of set) if (sub.kind === "client" && sub.present) sub.res.write("event: present\n" + "data: " + data + "\n\n");
  }

  /** A transcript line or partial, pushed at once so the seller sees speech without waiting for the board. */
  line(boardId: string, payload: unknown) {
    const set = this.rooms.get(boardId);
    if (!set) return;
    const data = JSON.stringify(payload);
    for (const sub of set) if (sub.kind === "internal") sub.res.write(`event: line\ndata: ${data}\n\n`);
  }

  status(boardId: string, phase: string, detail?: string) {
    this.write(boardId, phase, detail);
  }

  /** Upload transcription progress ("processing", "done" or "error"). Internal subscribers only. */
  transcription(boardId: string, payload: { session_id: string; status: "processing" | "done" | "error"; error?: string | null; extract_error?: string | null; segments?: number }) {
    const set = this.rooms.get(boardId);
    if (!set) return;
    const data = JSON.stringify(payload);
    for (const sub of set) if (sub.kind === "internal") sub.res.write(`event: transcription
data: ${data}

`);
  }

  ping() {
    for (const set of this.rooms.values()) {
      for (const sub of set) sub.res.write(`: ping\n\n`);
    }
  }

  private write(boardId: string, phase: string, detail?: string) {
    const set = this.rooms.get(boardId);
    if (!set) return;
    for (const sub of set) {
      if (sub.kind === "internal") {
        sub.res.write(`event: board\ndata: ${JSON.stringify({ phase, detail: detail ?? null })}\n\n`);
      } else if (sub.token) {
        const view = this.viewFor(sub.token);
        if (view) sub.res.write(`event: view\ndata: ${JSON.stringify(view)}\n\n`);
      }
    }
  }
}

/** How a pass ended. `error` is set when a batch failed (after its one retry); the lines before it stay read, the rest stay unread. */
export type PassResult = { error: string | null };

class Extractor {
  private timers = new Map<string, NodeJS.Timeout>();
  private chain = new Map<string, Promise<PassResult>>();
  constructor(
    private store: Store,
    private llm: Llm,
    private hub: Hub,
    private debounceMs: number,
    private log: (line: Record<string, unknown>) => void = () => {},
    private limits: BatchLimits = { maxSegments: 60, maxChars: 12000 },
  ) {}

  schedule(boardId: string, sessionId: string) {
    if (this.timers.has(boardId)) return;
    const timer = setTimeout(() => {
      this.timers.delete(boardId);
      void this.run(boardId, sessionId, "fast");
    }, this.debounceMs);
    timer.unref?.();
    this.timers.set(boardId, timer);
  }

  run(boardId: string, sessionId: string, tier: "fast" | "strong"): Promise<PassResult> {
    const prev = this.chain.get(boardId) ?? Promise.resolve({ error: null });
    const next = prev.then(() => this.pass(boardId, sessionId, tier));
    this.chain.set(boardId, next);
    return next;
  }

  dispose() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private async pass(boardId: string, sessionId: string, tier: "fast" | "strong"): Promise<PassResult> {
    const pending = this.timers.get(boardId);
    if (pending) {
      clearTimeout(pending);
      this.timers.delete(boardId);
    }
    const session = this.store.session(sessionId);
    if (!session || !session.consent_checkbox || session.consent_declined) return { error: null };
    let fresh = this.store.segmentsAfter(sessionId, session.extracted_through_seq);
    if (!fresh.length && tier === "strong") {
      const floor = Math.max(0, this.store.maxSegmentSeq(sessionId) - 40);
      fresh = this.store.segmentsAfter(sessionId, floor);
    }
    if (!fresh.length) return { error: null };
    // A long transcript is read in bounded batches, each with the items so far and the lines just before it. A live meeting is one batch.
    const batches = batchSegments(fresh, this.limits);
    for (let i = 0; i < batches.length; i++) {
      const readThrough = i === 0 ? session.extracted_through_seq : batches[i][0].seq - 1;
      const error = await this.batch(boardId, sessionId, tier, batches[i], readThrough, i === batches.length - 1);
      if (error) return { error };
    }
    return { error: null };
  }

  /** One model call over one batch. A strong pass tries a failed call once more. Returns the error text, or null when the batch is applied. */
  private async batch(boardId: string, sessionId: string, tier: "fast" | "strong", fresh: Segment[], readThrough: number, last: boolean): Promise<string | null> {
    const startedAt = new Date().toISOString();
    heartbeat();
    this.hub.status(boardId, "extracting");
    const earlier = this.store
      .segmentsAfter(sessionId, 0)
      .filter((segment) => segment.seq <= readThrough)
      .slice(-12)
      .map((segment) => ({ id: segment.id, speaker: segment.speaker, text: segment.text }));
    let response: Awaited<ReturnType<Llm["extract"]>> | null = null;
    for (let attempt = 1; attempt <= (tier === "strong" ? 2 : 1); attempt++) {
      const compact = this.store.compact(boardId);
      const llmStarted = Date.now();
      response = await this.llm.extract({
        tier,
        language: displayLang(compact.board),
        offerNotes: compact.board.offer_notes,
        items: compact.items,
        earlier,
        fresh,
      });
      this.log({ stage: "extract", tier, ms: Date.now() - llmStarted, segments: fresh.length, attempt, error: response.error ? response.error.slice(0, 120) : null });
      if (!response.error) break;
    }
    if (!response || response.error) {
      const error = response?.error ?? "Extraction failed";
      this.store.recordRun({ boardId, sessionId, tier, adapter: response?.adapter ?? "claude", startedAt, applied: 0, rejected: 0, error });
      this.hub.status(boardId, "error", error);
      return error;
    }
    const result = this.store.applyModelOps(boardId, response.ops, { modelRunId: null });
    this.store.setExtractedThrough(sessionId, last ? this.store.maxSegmentSeq(sessionId) : fresh[fresh.length - 1].seq);
    this.store.recordRun({
      boardId,
      sessionId,
      tier,
      adapter: response.adapter,
      startedAt,
      applied: result.events.length,
      rejected: result.rejected.length,
      error: result.rejected[0]?.error ?? null,
    });
    this.hub.board(boardId);
    return null;
  }
}

export type App = ReturnType<typeof createApp>;

/** overrides: tests inject a CRM-fields source instead of the model call. */
export function createApp(config: AppConfig, overrides: { now?: () => number; personSources?: PersonSources; reconcile?: { sources?: PersonSources; now?: () => number }; crmFields?: CrmFieldsSource; demosDir?: string; caseBuilder?: CaseBuilder; askClient?: AskClient; businessCaseCaller?: CaseCaller; listenerModels?: ListenDeps["models"]; workModels?: (who: { userId: string; ws: string }) => WorkModels; llm?: Llm; resume?: { graceMs?: number; now?: () => number }; /** Test hooks for the Salesforce connector: the fetch that stands in for Salesforce, the clock and the log. */ salesforce?: { fetch?: typeof fetch; now?: () => number; log?: (line: string) => void } } = {}) {
  /** Guided demos: folders found at start. The demo routes read only these, never the database. */
  const demos = scanDemos(overrides.demosDir ?? path.join(ROOT, "demos"));
  const store = openStore(config.dbPath, config.sqliteJournal);
  if (config.seedDemo) store.seedDemo(config.demoEmail, config.demoPassword, config.demoName);
  if (config.ownerEmail && config.ownerPassword) store.ensureOwner(config.ownerEmail, config.ownerPassword, config.ownerName);
  // Spaces: who counts as an owner of the platform, and whether every non-owner person is held to the space wall.
  store.spaces.isPlatformOwner = (userId) => {
    const u = store.userById(userId);
    return Boolean(u && config.ownerEmails.includes(u.email.toLowerCase()));
  };
  store.spaces.scopeAll = config.scopeAllHumans;
  store.spaces.reviewerEmails = new Set(config.reviewerEmails);
  store.spaces.onAccessChange = () => clearCompanyScope(store);
  const spaceGate = createSpaceGate({ store });
  const sweepAudio = () => {
    for (const expired of store.expiredAudio()) {
      try {
        if (existsSync(expired.audio_path)) unlinkSync(expired.audio_path);
      } catch (error) {
        console.error("audio cleanup failed", error instanceof Error ? error.message : error);
        continue;
      }
      store.clearAudio(expired.id);
    }
  };
  sweepAudio();
  const sweeper = setInterval(sweepAudio, 3600_000);
  sweeper.unref?.();
  const llm = overrides.llm ?? createLlm(config);
  const batch = createBatchStt(config);
  const hub = new Hub((token) => store.clientView(token)?.view ?? null);
  // No transcription survives a restart; let the owner retry any that were running.
  store.failInterruptedTranscriptions();
  const transcribing = new Set<Promise<void>>();
  const timing = (line: Record<string, unknown>) => {
    if (config.timingLog) console.log(JSON.stringify({ t: new Date().toISOString(), ...line }));
  };
  const planPrep = createPrepPlanner(config);
  const extractor = new Extractor(store, llm, hub, config.debounceMs, timing, { maxSegments: config.extractBatchSegments, maxChars: config.extractBatchChars });
  const station = new Station({
    model: createStationModel(config),
    load: (boardId) => store.station(boardId) as StationState | null,
    save: (boardId, state) => store.saveStation(boardId, state),
    segments: (sessionId, afterSeq) => store.segmentsAfter(sessionId, afterSeq),
    language: (boardId) => store.contentLanguage(boardId),
    publish: (boardId, view) => hub.station(boardId, view),
    prep: (boardId) => store.prep(boardId),
    voices: (boardId) => store.voices.get(boardId),
    pack: (boardId) => store.methods.forBoard(boardId).pack,
    debounceMs: config.stationDebounceMs,
    maxWaitMs: config.stationMaxWaitMs,
    log: timing,
  });
  /**
   * Which side a line is on. A line with no voice id keeps the station's own label for it. A line with a voice id (call audio or one
   * recorder) takes the side the seller named that voice, else the majority of the model's labels for it, else the client.
   */
  const sideOf = (boardId: string, seg: { id: string; speaker: string; channel: string }): "seller" | "client" => {
    const state = station.state(boardId);
    const own = state.segs[seg.id];
    if (own && !own.spk) return own.speaker;
    return segSide(state, seg, store.voices.get(boardId));
  };
  /** The seller named a voice: talk share and the voice list follow at once, on the seller's own screens. */
  const relabelVoices = (boardId: string) => hub.station(boardId, station.relabel(boardId));
  /** New transcript lines: the board extraction and the station both pick them up, each debounced. */
  const afterLines = (boardId: string, sessionId: string) => {
    extractor.schedule(boardId, sessionId);
    station.schedule(boardId, sessionId);
  };
  const beat = setInterval(() => hub.ping(), 15000);
  beat.unref?.();
  // A live session that dropped may come back for a few minutes (src/live-resume.ts). Only after that is its meeting finalized.
  const resume = createLiveResume(overrides.resume);
  let liveApi: LiveApi | undefined;
  const resumeSweeper = setInterval(() => void sweepResume(), 15000);
  resumeSweeper.unref?.();

  const server = http.createServer((req, res) => {
    if (isScannerProbe(req.url)) {
      res.writeHead(404, { connection: "close", "content-length": "0" });
      res.end();
      return;
    }
    void handle(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof HttpError ? error.message : "Something went wrong";
      if (status === 500) console.error(error instanceof Error ? error.message : error);
      send(res, status, { error: message });
    });
  });

  // headersTimeout stays at Node's default; only the whole-request limit is raised for slow uploads.
  if (config.uploadRequestTimeoutMs > 0) server.requestTimeout = config.uploadRequestTimeoutMs;
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname !== "/api/live") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onLive(ws, req));
  });

  function adapters() {
    return {
      llm: llm.name,
      stt: batch.name,
      /** ElevenLabs takes over when Azure Speech fails, so the notice must name it as the backup. */
      stt_backup: batch.name === "azure" && Boolean(config.elevenKey) ? "scribe" : "",
      registration: config.passwordLogin ? config.registration : "closed",
      password_login: config.passwordLogin,
      oidc_identity: Boolean(config.oidc),
      /** CRM workspaces switched on (names only). Empty hides the feature. */
      crm: enabledWorkspaces(config),
      /** Contracts and e-signature (src/contract-routes.ts): off unless DocuSeal is configured. The deal page draws nothing and asks nothing when this is false. */
      contracts: Boolean(config.docuseal),
    };
  }

  const isOwner = (user: { email: string } | null | undefined) => Boolean(user && config.ownerEmails.includes(user.email.toLowerCase()));

  /** Remove audio files, but only inside the configured audio folder. */
  function unlinkAudio(paths: string[], sessionIds: string[] = []) {
    const root = path.resolve(config.audioDir);
    let removed = 0;
    const targets = new Set(paths.map((file) => path.resolve(file)));
    if (sessionIds.length && existsSync(root)) {
      for (const name of readdirSync(root)) {
        if (sessionIds.some((id) => name.startsWith(`${id}-`))) targets.add(path.join(root, name));
      }
    }
    for (const file of targets) {
      if (!file.startsWith(root + path.sep)) continue;
      try {
        if (existsSync(file)) {
          unlinkSync(file);
          removed += 1;
        }
      } catch (error) {
        console.error("audio delete failed", error instanceof Error ? error.message : error);
      }
    }
    return removed;
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url || "/", "http://localhost");
    const pathname = decodeURIComponent(url.pathname);
    if (req.method === "GET" && pathname === "/api/health") {
      send(res, 200, { ok: true, ...adapters() });
      return;
    }
    const host = String(req.headers.host || "").toLowerCase().replace(/:\d+$/, "");
    if (config.publicUrl && config.redirectHosts.includes(host)) {
      res.writeHead(308, { location: `${config.publicUrl}${req.url || "/"}`, "cache-control": "no-store" });
      res.end();
      return;
    }
    // Public guided demos: answered before any session or database lookup.
    if (handleDemo(req, res, pathname, demos, path.join(WEB, "demo.html"), streamFile)) return;
    if (!isRead(req.method) && !isMachineEndpoint(pathname) && !sameOrigin(req)) {
      send(res, 403, { error: "Cross-origin write blocked" });
      return;
    }

    const user = currentUser(req);
    const match = route(req.method || "GET", pathname);

    if (match) {
      // A request made with a bot token runs as that bot, so every write it causes is logged under the bot.
      const bot = user?.bot ?? null;
      if (bot && !isRead(req.method) && !isBotWriteRoute(req.method || "", pathname)) refuseUnlisted(store, bot, req.method || "", pathname);
      // a bot reaches only the workspaces its LOCKED lane names (none while unlocked or empty), for reads as well as writes.
      if (bot) {
        const enabled = crm.workspaces();
        // An unlocked bot's writes are refused by its handler with the lane_not_locked reason (and the action); reads are refused here.
        const unlockedWrite = !isRead(req.method) && store.mandate.lane(bot.id).version === 0;
        const scope = unlockedWrite ? null : botScopeRefusal(req.method || "", pathname, botBound(store, bot, enabled), enabled, { query: url.searchParams, caseWorkspace: (id) => { try { return store.cases.forOwner(user!.id, id).workspace ?? null; } catch { return null; } } });
        if (scope) refuseScope(store, bot, req.method || "", pathname, scope);
      }
      // The lane's space (if any) and the request's mode travel with the request, so every accessor applies the space rule.
      const laneSpace = bot ? store.mandate.lane(bot.id).value.space_id ?? null : null;
      await runAs(
        bot ? { bot_id: bot.id, bot_name: bot.name, space_id: laneSpace, enforce: makeEnforce(store, bot, () => crm.workspaces(), () => Date.now()) } : null,
        () => {
          spaceGate.check(user, req.method || "GET", match.pattern, match.params);
          return match.fn(req, res, url, match.params, user);
        },
        { write: !isRead(req.method) },
      );
      return;
    }
    if (req.method === "GET") {
      const owned = user;
      const moved = legacyRedirect(pathname, url.searchParams, owned ? (caseId) => {
        try {
          const c = store.cases.forOwner(owned.id, caseId);
          return c.workspace && c.opportunity_id ? { ws: c.workspace, deal: c.opportunity_id } : null;
        } catch {
          return null;
        }
      } : undefined, owned ? (boardId) => {
        try {
          const b = store.boardFor(owned.id, boardId);
          return b.crm_workspace && b.crm_opportunity_id ? { ws: b.crm_workspace, deal: b.crm_opportunity_id } : "board";
        } catch {
          return null;
        }
      } : undefined);
      if (moved) {
        res.writeHead(302, { location: moved, "cache-control": "no-store" });
        res.end();
        return;
      }
    }
    if (req.method === "GET" && pathname.startsWith("/c/")) {
      return streamFile(res, path.join(WEB, "client.html"));
    }
    if (req.method === "GET" && (pathname.startsWith("/w/") || /^\/case\/[^/]+\/[^/]+\/present\/?$/.test(pathname))) {
      return streamFile(res, path.join(WEB, "present.html"));
    }
    const sellerPage = (file: string) => streamFile(res, path.join(WEB, file));
    if (req.method === "GET" && /^\/case\/[^/]+\/[^/]+\/live\/?$/.test(pathname)) {
      return sellerPage("live.html");
    }
    if (req.method === "GET" && pathname === "/spaces") {
      return sellerPage("spaces.html");
    }
    if (req.method === "GET" && pathname === "/rota") {
      return sellerPage("rota.html");
    }
    if (req.method === "GET" && pathname === "/mandate") {
      return sellerPage("mandate.html");
    }
    if (req.method === "GET" && pathname === "/sell") {
      return sellerPage("sell.html");
    }
    if (req.method === "GET" && (pathname === "/cases" || pathname.startsWith("/case/"))) {
      return sellerPage("case.html");
    }
    if (req.method === "GET" && (pathname === "/deals" || pathname.startsWith("/deals/"))) {
      return sellerPage("deals.html");
    }
    if (req.method === "GET" && /^\/prep\/[^/]+\/script\/?$/.test(pathname)) {
      return sellerPage("script.html");
    }
    if (req.method === "GET" && (pathname === "/prep" || pathname.startsWith("/prep/"))) {
      return sellerPage("prep-studio.html");
    }
    if (req.method === "GET" && /^\/rehearse\/[^/]+\/?$/.test(pathname)) {
      return sellerPage("rehearse.html");
    }
    if (req.method === "GET" && pathname === "/privacy") {
      return streamFile(res, path.join(WEB, "privacy.html"));
    }
    if (req.method === "GET") {
      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\//, "");
      const full = path.normalize(path.join(WEB, rel));
      if (full.startsWith(WEB) && existsSync(full) && statSync(full).isFile()) return streamFile(res, full);
      if (!pathname.startsWith("/api/") && !path.extname(pathname)) return streamFile(res, path.join(WEB, "index.html"));
    }
    send(res, 404, { error: "Not found" });
  }

  /** Signed in, any access state (for the request page, consent, export and delete). */
  function requireSignedIn(user: ReturnType<typeof currentUser>) {
    if (!user) throw new HttpError(401, "Sign in required");
    return user;
  }

  /**
   * The person in their own browser session, in any access state: a declined or paused account may still take its data and leave.
   * The full export and the account deletion cover every workspace, so no token of any kind (bot, service-issued or personal) gets them.
   */
  function requireOwnSession(user: ReturnType<typeof currentUser>) {
    const me = requireSignedIn(user);
    if (me.via !== "session" || me.bot) throw new HttpError(403, "Sign in as yourself. A token cannot do this.");
    return me;
  }

  /** Signed in, approved, and has accepted the current privacy notice. Every data route goes through this. */
  function requireUser(user: ReturnType<typeof currentUser>) {
    const me = requireSignedIn(user);
    if (me.status !== "active") throw new HttpError(403, "Access is not approved for this account.");
    if (me.consent_version !== PRIVACY_VERSION) throw new HttpError(403, "Accept the privacy notice first.");
    return me;
  }

  function requireOwner(user: ReturnType<typeof currentUser>) {
    const me = requireSignedIn(user);
    if (me.status !== "active" || !isOwner(me)) throw new HttpError(403, "Owner only");
    if (me.bot) throw new HttpError(403, "A bot cannot do this.");
    return me;
  }

  /** Signed in, approved and not a bot: a person, whether by browser session or by their own personal token. */
  function requireHuman(user: ReturnType<typeof currentUser>) {
    const me = requireUser(user);
    if (me.bot) throw new HttpError(403, "A bot cannot do this.");
    return me;
  }

  function requireOwnerSession(user: ReturnType<typeof currentUser>) {
    const me = requireOwner(user);
    if (me.via !== "session") throw new HttpError(403, "Sign in as yourself. A token cannot do this.");
    return me;
  }

  /** A person signed in with the browser session. A token, bot or not, is refused: tokens cannot make bots, mint tokens or edit mandates. */
  function requireSession(user: ReturnType<typeof currentUser>) {
    const me = requireUser(user);
    if (me.via !== "session" || me.bot) throw new HttpError(403, "Sign in as yourself. A token cannot do this.");
    return me;
  }


  function describe(user: User | null) {
    if (!user) return null;
    return { ...user, owner: isOwner(user), consent_required: user.consent_version !== PRIVACY_VERSION, privacy_version: PRIVACY_VERSION };
  }

  function redirect(res: http.ServerResponse, location: string, cookies: string[] = []) {
    const headers: Record<string, string | string[]> = { location, "cache-control": "no-store", "referrer-policy": "no-referrer" };
    if (cookies.length) headers["set-cookie"] = cookies;
    res.writeHead(302, headers);
    res.end();
  }

  type CtxUser = ReturnType<typeof currentUser>;
  type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: CtxUser) => Promise<void>;
  const routes: { method: string; pattern: string; re: RegExp; keys: string[]; fn: Fn }[] = [];
  const on = (method: string, pattern: string, fn: Fn) => {
    const keys: string[] = [];
    const re = new RegExp(`^${pattern.replace(/:([A-Za-z_]+)/g, (_m, key) => { keys.push(key); return "([^/]+)"; })}$`);
    routes.push({ method, pattern, re, keys, fn });
  };
  const route = (method: string, pathname: string) => {
    for (const entry of routes) {
      if (entry.method !== method) continue;
      const found = entry.re.exec(pathname);
      if (!found) continue;
      const params: Record<string, string> = {};
      entry.keys.forEach((key, index) => {
        params[key] = decodeURIComponent(found[index + 1]);
      });
      return { fn: entry.fn, params, pattern: entry.pattern };
    }
    return null;
  };

  // Connector for Claude and ChatGPT: OAuth 2.1 endpoints and the /mcp server (src/oauth.ts, src/mcp.ts).
  const oauth = new OauthStore(store);
  const crmFieldsSource = overrides.crmFields ?? createCrmFields(config);
  mountOauth({ on, store, oauth, config, privacyVersion: PRIVACY_VERSION });
  // OpenAI Apps domain verification: a public challenge string, not a secret. Plain text, no session needed.
  const openaiAppsChallenge: Fn = async (req, res) => {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "content-length": Buffer.byteLength(OPENAI_APPS_CHALLENGE), "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(req.method === "HEAD" ? undefined : OPENAI_APPS_CHALLENGE);
  };
  on("GET", "/.well-known/openai-apps-challenge", openaiAppsChallenge);
  on("HEAD", "/.well-known/openai-apps-challenge", openaiAppsChallenge);
  /** The bot tools (whoami, check_opportunity, report_activity, lookup_person) need the CRM routes, which are built further down. */
  let botTools: BotTools | null = null;
  // Salesforce (read-only by default, src/salesforce.ts), off unless KRITT_SF_ENABLED=1 and complete. Only an active owner of this server may link and use it, on their own
  // seat: never a directory reviewer or a person held to the space wall (the same walls /mcp applies). Eligibility is asked again on every use.
  if (config.salesforce.offReason) console.log(`salesforce connector is off: ${config.salesforce.offReason}`);
  const salesforceEligible = (userId: string): boolean => {
    const person = store.userById(userId);
    if (!person || person.status !== "active" || person.consent_version !== PRIVACY_VERSION || !isOwner(person)) return false;
    return !store.spaces.isReviewer(userId) && !store.spaces.scoped(userId);
  };
  const salesforce = config.salesforce.enabled && config.secretsKey
    ? createSalesforce({
        cfg: config.salesforce,
        publicUrl: config.publicUrl,
        db: store.database,
        key: config.secretsKey,
        eligible: salesforceEligible,
        journal: (input): import("./changes.ts").ChangeRow => changes.log(input),
        fetch: overrides.salesforce?.fetch,
        now: overrides.salesforce?.now,
        log: overrides.salesforce?.log,
      })
    : null;
  // A person removed from KRITT_OWNER_EMAILS since the last start loses their link now, and Kritt asks Salesforce to revoke it.
  void salesforce?.sweep().catch(() => undefined);
  mountMcp({ on, store, oauth, config, privacyVersion: PRIVACY_VERSION, stationView: (boardId) => station.view(boardId), changed: (boardId) => hub.board(boardId), crmFields: crmFieldsSource, botTools: () => botTools, salesforce: () => salesforce });
  createSalesforceRoutes({ salesforce, clientIp: (req) => clientIp(req, config), log: overrides.salesforce?.log }).mount({ on, requireSession, send, redirect });

  /** The meeting findings of the business case are read once per meeting, as soon as it ends. Set below, once the model plumbing exists. */
  let afterMeeting: (userId: string, boardId: string) => void = () => {};
  /** An uploaded meeting (transcript or recording) is read and on its deal: read its findings, then build the business case when the uploader may. Set below. */
  let afterUpload: (userId: string, boardId: string) => void = () => {};
  /** Text pipeline for imports (scripts/twenty-backfill.ts and transcript intake): board, consented session, transcript lines, extraction and station passes. */
  const ingest: Ingest = async (userId, input) => {
    input.onStep?.("Creating the board");
    const board = store.createBoard(userId, { opportunity_name: input.alias, language: input.language, space_id: input.spaceId ?? null });
    input.onBoard?.(board.id);
    const session = store.createSession(userId, board.id, input.kind ?? "backfill");
    store.setConsent(userId, session.id, { checkbox: true, spoken_line: input.consentLine ?? "Imported by the owner (backfill)" });
    let t = 0;
    store.addSegments(
      userId,
      session.id,
      input.lines.map((l) => {
        const start = l.start_ms != null && l.start_ms >= t ? l.start_ms : t + 4000;
        t = start;
        return { speaker: l.speaker, start_ms: start, end_ms: start + 3000, text: l.text, channel: "mixed" as const };
      }),
    );
    input.onStep?.("Reading the meeting");
    const read = await extractor.run(board.id, session.id, "strong");
    input.onStep?.("Filling the station");
    for (let guard = 0; guard < 200 && (station.state(board.id).through_seq[session.id] ?? 0) < store.maxSegmentSeq(session.id); guard++) await station.pass(board.id, session.id);
    if (input.startedAt) store.setSessionTimes(session.id, input.startedAt, new Date(Date.parse(input.startedAt) + (input.durationMs && input.durationMs > 0 ? input.durationMs : t + 3000)).toISOString());
    else store.endSession(userId, session.id);
    afterUpload(userId, board.id);
    return { boardId: board.id, sessionId: session.id, extractError: read.error };
  };

  const crm = createCrm({ store, config, view: (boardId) => station.view(boardId), fields: crmFieldsSource, logChange: (i) => changes.log(i), forget: (ws) => deals.forget(ws) });
  crm.mount({ on, requireUser, readJson, send });
  const changes = createChanges({
    undoSalesforce: async (userId, id) => {
      if (!salesforce?.proposals) throw new HttpError(404, "Change not found.");
      try {
        return await salesforce.proposals.undo(userId, id);
      } catch (error) {
        throw asSalesforceError(error);
      }
    },
    store,
    clientFor: (userId, ws) => crm.clientFor(userId, null, ws),
    forget: (ws) => deals.forget(ws),
    isOwner: (userId) => isOwner(store.userById(userId)),
  });
  const deals = createDeals({ store, crm, view: (boardId) => station.view(boardId), changes });
  deals.mount({ on, requireUser, readJson, send });
  createBoardOps({ store, deals, crm, changes }).mount({ on, requireUser, readJson, send });
  // Account workstreams: the work done between meetings, and the proposals a person confirms (src/workstream-routes.ts).
  createWorkstreamRoutes({ store, deals }).mount({ on, requireUser, readJson, send });
  const signalJob = createSignalJob(store.signals,{env:{KRITT_SIGNALS_REAL:config.signalsReal},now:overrides.now,
    log:(host,status)=>console.info("Signal source",host,status)});
  createSignalRoutes({store,deals,enabled:signalJob.enabled,refresh:signalJob.refresh,refreshState:signalJob.refreshState}).mount({on,requireUser,readJson,send});
  const signalsTimer = setInterval(()=>void signalJob.tick().catch(()=>{}),15*60_000);
  signalsTimer?.unref();
  createBotRoutes({ store, deals, changes }).mount({ on, requireUser, requireSession, readJson, send });
  // Stored person and case pages: rebuilt every night, served while current (src/page-builder.ts). The timer is cleared on close; hour -1 switches it off.
  const pageSources = overrides.personSources ?? twentySources(deals, overrides.now);
  const pages = createPages({ store, sources: pageSources, workspaces: () => crm.workspaces(), now: overrides.now, maxAgeHours: config.pagesMaxAgeHours, rebuildHour: config.pagesRebuildHour });
  const pagesTimer = config.pagesRebuildHour >= 0 ? setInterval(() => void pages.tick().catch((error) => console.error(`nightly page tick failed: ${error instanceof Error ? error.name : "error"}`)), 15 * 60_000) : null;
  pagesTimer?.unref?.();
  const service = createServiceRoutes({ store, changes, config, pages, workspaces: () => crm.workspaces() });
  service.mount({ on, readJson, send });
  createSpaceFeedRoutes({ db: store.database, authorize: service.authorize }).mount({ on, send });
  createReconcileRoutes({ store, config, deals, workspaces: () => crm.workspaces(), authorize: service.authorize, sources: overrides.reconcile?.sources, now: overrides.reconcile?.now }).mount({ on, readJson, send });
  createPinRoutes({ store, config, workspaces: () => crm.workspaces(), authorize: service.authorize, now: overrides.reconcile?.now }).mount({ on, readJson, send });
  createErasureRoutes({ store, workspaces: () => crm.workspaces(), now: overrides.now }).mount({ on, requireOwnerSession, readJson, send });
  const rota = createRotaRoutes({ store, deals, workspaces: () => crm.workspaces(), changes });
  rota.mount({ on, requireUser, requireSession, readJson, send });
  const skill = loadSkill();
  const shelf = createShelfRoutes({ store, workspaces: () => crm.workspaces(), changes });
  shelf.mount({ on, requireUser, requireSession, readJson, send });
  createSkillRoutes({ skill }).mount({ on, requireUser, send });
  const mandate = createMandateRoutes({ store, workspaces: () => crm.workspaces(), deals, changes, skill, standardsOf: shelf.standardsOf });
  mandate.mount({ on, requireUser, requireSession, requireOwnerSession, readJson, send });
  createMethodRoutes({ store, workspaces: () => crm.workspaces() }).mount({ on, requireUser, requireOwnerSession, readJson, send });
  botTools = createBotTools({ store, deals, workspaces: () => crm.workspaces(), skill, mandate, rota, now: overrides.now, personSources: pageSources, pages, rerunIngestion: (userId, ws, dealId) => caseRoutes.rerun(userId, ws, dealId), addCaseNote: (userId, ws, dealId, input) => caseRoutes.noteTo(userId, ws, dealId, input), canWriteDeal: (userId, ws, dealId) => { const u = store.userById(userId); return Boolean(u && u.status === "active" && (isOwner(u) || (store.spaces.scoped(u.id) && store.spaces.mayDeal(u.id, ws, dealId, "write")))); }, canRerun: (userId) => { const u = store.userById(userId); return Boolean(u && u.status === "active" && isOwner(u)); } });
  createProposalRoutes({ store, workspaces: () => crm.workspaces(), isOwner: (userId) => isOwner(store.userById(userId)) }).mount({ on, requireUser, requireSession, requireOwnerSession, readJson, send });
  const askApi = createAsk({ store, config, deals, changes, view: (boardId) => station.view(boardId), workspaces: () => crm.workspaces(), isOwner, client: overrides.askClient });
  askApi.mount({ on, requireUser, requireOwner, readJson, send });
  // Prep Studio: karaoke script and text rehearsal. Both spend through Ask Kritt's log and caps (kinds "script" and "rehearsal").
  const prepAi = { store, config, spend: askApi.spend, meter: askApi.meter, client: askApi.client };
  createScript(prepAi).mount({ on, requireUser, readJson, send });
  const scriptStore = new ScriptStore(store.database);
  const coachApi = createCoach({
    ...prepAi,
    view: (boardId) => station.view(boardId),
    speakerOf: sideOf,
    scriptOf: (caseId) => (scriptStore.get(caseId)?.script as Script | undefined) ?? null,
  });
  coachApi.mount({ on, requireUser, readJson, send });
  const rehearseApi = createRehearse({
    ...prepAi,
    coach: coachApi,
    view: (boardId) => station.view(boardId),
    onLines: afterLines,
    flush: async (boardId, sessionId) => {
      for (let guard = 0; guard < 50 && (station.state(boardId).through_seq[sessionId] ?? 0) < store.maxSegmentSeq(sessionId); guard++) await station.pass(boardId, sessionId);
    },
    changed: (boardId) => hub.board(boardId),
    forget: (boardId) => station.reset(boardId),
  });
  rehearseApi.mount({ on, requireUser, readJson, send });
  createCases({ store, crm, config, view: (boardId) => station.view(boardId), builder: overrides.caseBuilder, changes, forget: (ws) => deals.forget(ws) }).mount({ on, requireUser, readJson, readRaw, send });
  /**
   * Our own email domains for one workspace: its own list, else the shared one. Nothing is read from the owners' addresses: an owner address does not say which
   * workspace its domain is meant for, so the lists in the environment are the only source.
   */
  const ownDomainsOf = (ws: string) => {
    const own = config.ownDomainsByWorkspace[ws] ?? [];
    return own.length ? own : config.ownDomains;
  };
  const caseRoutes = createCaseRoutes({
    store,
    crm,
    changes,
    ai: prepAi,
    caller: overrides.businessCaseCaller,
    listenModels: overrides.listenerModels,
    ownDomains: (ws) => ownDomainsOf(ws),
    mayCreditClient: (userId, ws) => { const u = store.userById(userId); return Boolean(u && u.status === "active" && (isOwner(u) || store.spaces.isPartner(userId, ws))); },
    canRebuild: (userId) => {
      const u = store.userById(userId);
      return Boolean(u && u.status === "active" && (isOwner(u) || store.spaces.scoped(u.id)));
    },
  });
  caseRoutes.mount({ on, requireUser, requireOwner, readJson, send });
  createContractRoutes({ store, config, crm, now: overrides.now ? () => new Date(overrides.now!()) : undefined }).mount({ on, requireHuman, requireSession, readJson, readRaw, send });
  // Who may be named originator of a deal in a workspace: an active owner, partner or member there with a role that writes. Never a held account with no space there.
  const canOriginate = (userId: string, ws: string) => { const u = store.userById(userId); return Boolean(u && u.status === "active" && (isOwner(u) || store.spaces.mine(userId).some((sp) => sp.workspace === ws && sp.role !== "viewer"))); };
  // Who originated a deal and how its sale is shared: read by anyone who reads the deal, written by the owner and the partners of the workspace (src/deal-share-routes.ts).
  createDealShareRoutes({
    store,
    ensureCase: (userId, ws, dealId) => caseRoutes.ensureFor(userId, ws, dealId),
    mayWrite: (userId, ws) => { const u = store.userById(userId); return Boolean(u && u.status === "active" && (isOwner(u) || store.spaces.isPartner(userId, ws))); },
    canOriginate,
    isOwner: (u) => isOwner(u),
    now: overrides.now ? () => new Date(overrides.now!()) : undefined,
  }).mount({ on, requireUser, requireSession, readJson, send });
  createSellProfileRoutes({ store, workspaces: () => crm.workspaces() }).mount({ on, requireUser, requireOwner, requireOwnerSession, readJson, send });
  // Workshop mode: the projected case on a second screen, and its snapshot link (src/present-routes.ts).
  const present = createPresentRoutes({ store, push: (boardId, view) => hub.present(boardId, view), subscribe: (boardId, res, userId) => hub.add(boardId, { res, kind: "client", present: true, user: userId }), startStream: sse });
  present.mount({ on, requireUser, readJson, send });
  // A meeting run from inside a Case, real or simulated (src/live.ts). It reuses the coach, the rehearsal and the CRM send.
  liveApi = createLive({
    ...prepAi,
    onCase: (row, bc) => present.onCase(row, bc),
    listenModels: overrides.listenerModels,
    wholeMeeting: (userId, dc, boardId) => caseRoutes.wholeMeeting(userId, dc, boardId),
    proposeWork: (userId, dc, boardId, meetingId) => proposeWorkstreams({ ai: prepAi, models: overrides.workModels }, userId, dc, boardId, meetingId),
    note: (userId, ws, dealId, input, opts) => caseRoutes.noteTo(userId, ws, dealId, input, opts),
    mayCreditClient: (userId, ws) => { const u = store.userById(userId); return Boolean(u && u.status === "active" && (isOwner(u) || store.spaces.isPartner(userId, ws))); },
    canWrite: (userId, ws, dealId) => { const u = store.userById(userId); return Boolean(u && u.status === "active" && (isOwner(u) || (store.spaces.scoped(u.id) && store.spaces.mayDeal(u.id, ws, dealId, "write")))); },
    relabel: relabelVoices,
    crm,
    ensureCase: caseRoutes.ensureCase,
    coach: coachApi,
    rehearse: rehearseApi,
    view: (boardId) => station.view(boardId),
    speakerOf: sideOf,
    scriptOf: (caseId) => (scriptStore.get(caseId)?.script as Script | undefined) ?? null,
  });
  liveApi.mount({ on, requireUser, readJson, send });
  // "Who you're meeting": the one-page brief per attendee on the live screen (src/meeting-brief.ts).
  createMeetingBrief({ ...prepAi, crm }).mount({ on, requireUser, readJson, send });
  afterMeeting = (userId, boardId) => {
    // Only a meeting on a deal feeds a business case. Fire and forget: a failure is retried by the next case build.
    try {
      if (!store.boardFor(userId, boardId).crm_opportunity_id) return;
    } catch {
      return;
    }
    void ensureFindings(prepAi, userId, boardId).catch(() => {});
  };
  afterUpload = (userId, boardId) => {
    afterMeeting(userId, boardId);
    // A failed start is not fatal: the Case page still offers Rebuild.
    void caseRoutes.autoBuild(userId, boardId).catch((error) => console.error("business case auto-build did not start", error instanceof Error ? error.message.slice(0, 200) : "error"));
  };
  const intake = createIntake({
    store,
    crm,
    ingest,
    forget: (ws) => deals.forget(ws),
    deleteBoard: (userId, boardId) => {
      const sessionIds = store.sessionIdsForBoard(boardId);
      unlinkAudio(store.deleteBoard(userId, boardId), sessionIds);
      station.reset(boardId);
    },
  });
  intake.mount({ on, requireUser, readJson, readRaw, send });
  createSpaceRoutes({
    store,
    syncEnabled: config.spaceTwentySync,
    workspaces: () => crm.workspaces(),
    dealExists: async (userId, ws, dealId) => {
      const { client } = deals.need(userId, ws);
      try {
        await client.getDeal(dealId);
      } catch {
        throw new HttpError(404, "Deal not found");
      }
    },
    jobRunning: (ws, dealId) => caseRoutes.busy(ws, dealId) || intake.busy(ws, dealId) || store.transcribingOnDeal(ws, dealId),
    isOwnerEmail: (email) => config.ownerEmails.includes(normEmail(email)),
    dropStreams: (userId) => {
      hub.drop(userId);
      void salesforce?.dropIfIneligible(userId);
    },
  }).mount({ on, requireUser, requireOwnerSession, readJson, send });

  on("POST", "/api/auth/register", async (req, res) => {
    if (!config.passwordLogin || config.registration === "closed") throw new HttpError(403, "Registration is closed on this server.");
    const body = await readJson<{ email?: string; name?: string; password?: string }>(req);
    // An owner address is claimed by the server's own bootstrap and by OIDC sign-in, never by a form anyone can fill in.
    if (config.ownerEmails.includes(normEmail(body.email || ""))) throw new HttpError(409, "That email is already registered.");
    const user = store.createUser(body.email || "", body.name || "", body.password || "", config.registration === "open" ? "active" : "pending");
    const session = store.login(user.email, body.password || "");
    if (!session) throw new HttpError(500, "Could not start a session");
    res.setHeader("set-cookie", sessionCookie(session.sessionId));
    send(res, 201, { user: describe(user) });
  });

  on("POST", "/api/auth/login", async (req, res) => {
    if (!config.passwordLogin) throw new HttpError(403, "Password sign-in is turned off. Use Sign in.");
    const body = await readJson<{ email?: string; password?: string }>(req);
    const session = store.login(body.email || "", body.password || "");
    if (!session) throw new HttpError(401, "Email or password is wrong");
    res.setHeader("set-cookie", sessionCookie(session.sessionId));
    send(res, 200, { user: describe(session.user) });
  });

  on("POST", "/api/auth/logout", async (req, res) => {
    const cookie = readCookie(req, "kritt_session");
    if (cookie) store.logout(cookie);
    res.setHeader("set-cookie", `kritt_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${process.env.KRITT_COOKIE_SECURE === "1" ? "; Secure" : ""}`);
    send(res, 200, { ok: true });
  });

  on("GET", "/api/auth/me", async (_req, res, _url, _params, user) => {
    // A bot sees only the CRM workspaces its locked lane binds it to; a person sees every switched-on one.
    const adapt = adapters();
    const asBot = (user as Authed | null)?.bot ?? null;
    if (asBot) adapt.crm = botBound(store, asBot, adapt.crm) as typeof adapt.crm;
    // A person who works in spaces sees only the workspaces they have a space in.
    const held = Boolean(user && !asBot && store.spaces.scoped(user.id));
    if (held && user) adapt.crm = adapt.crm.filter((w) => store.spaces.readableSpaces(user.id, w).length > 0) as typeof adapt.crm;
    send(res, 200, { user: user ? { ...describe(user), scoped: held, ...(held && user ? { partner_of: store.spaces.partnerWorkspaces(user.id) } : {}) } : null, adapters: adapt, pending_count: isOwner(user) && user?.status === "active" ? store.pendingCount() : undefined, proposal_count: user && user.status === "active" ? store.laneProposals.pendingCount(user.id) : undefined });
  });

  // OIDC identity sign-in (OIDC, PKCE S256). next = where to land afterwards (/ or /request).
  on("GET", "/auth/login", async (_req, res, url) => {
    if (!config.oidc) throw new HttpError(503, "OIDC sign-in is not switched on yet.");
    const meta = await metadata(config.oidc);
    const flow = newFlow(safeNext(url.searchParams.get("next")));
    redirect(res, authorizeUrl(meta, config.oidc, flow), [flowCookie(encodeFlow(flow), FLOW_MAX_AGE_S)]);
  });

  on("GET", "/auth/callback", async (req, res, url) => {
    const clear = flowCookie("", 0);
    const flow = decodeFlow(readCookie(req, FLOW_COOKIE));
    const fail = (why: string) => redirect(res, `/?signin=${why}`, [clear]);
    if (!config.oidc) return fail("failed");
    if (url.searchParams.get("error")) return fail(url.searchParams.get("error") === "access_denied" ? "cancelled" : "failed");
    const code = url.searchParams.get("code") || "";
    if (!flow || !code || !sameValue(url.searchParams.get("state") || "", flow.state)) return fail("failed");
    let identity;
    try {
      const meta = await metadata(config.oidc);
      const idToken = await exchangeCode(meta, config.oidc, code, flow);
      identity = await verifyIdToken(idToken, meta, config.oidc, flow.nonce);
    } catch (error) {
      console.error("OIDC sign-in failed:", error instanceof Error ? error.message : "unknown");
      return fail("failed");
    }
    let user = store.upsertOidcUser({ ...identity, isOwner: config.ownerEmails.includes(identity.email) });
    // An owner's invite to a space is the approval: the issuer has verified this email (email_verified), so the first sign-in
    // with an invited address becomes a member of the invited spaces and, if it was waiting, becomes active. Nobody else is activated here.
    if (store.spaces.hasInvite(identity.email)) {
      store.spaces.consumeInvites(user.id, identity.email);
      if (user.status === "new" || user.status === "pending") user = store.decideAccess(user.id, "approve", "space invite");
    }
    const sessionId = store.startSession(user.id);
    const next = user.status === "active" ? flow.next : "/request";
    redirect(res, next, [clear, sessionCookie(sessionId)]);
  });

  // Access requests: a signed-in person without access asks; only an owner can approve.
  on("POST", "/api/access/request", async (req, res, _url, _params, user) => {
    const me = requireSignedIn(user);
    const body = await readJson<{ note?: string }>(req);
    const updated = store.requestAccess(me.id, String(body.note || ""));
    if (updated.status === "pending") console.log(`access request pending: ${updated.id}`);
    send(res, 200, { user: describe(updated) });
  });

  on("GET", "/api/admin/access", async (_req, res, _url, _params, user) => {
    requireOwner(user);
    const users = store.listAccess().map((row) => ({ ...row, owner: isOwner(row) }));
    send(res, 200, { pending_count: store.pendingCount(), users });
  });

  on("POST", "/api/admin/access/:id", async (req, res, _url, params, user) => {
    const me = requireOwner(user);
    const body = await readJson<{ decision?: string }>(req);
    const decision = body.decision;
    if (decision !== "approve" && decision !== "decline" && decision !== "revoke") throw new HttpError(400, "decision must be approve, decline or revoke");
    const target = store.userById(params.id);
    if (!target) throw new HttpError(404, "Account not found");
    if (isOwner(target) && decision !== "approve") throw new HttpError(409, "Owners are set in the server config and cannot be revoked here.");
    send(res, 200, { user: store.decideAccess(params.id, decision, me.email), pending_count: store.pendingCount() });
  });

  // Owner-only: move everything one account owns to another (src/user-merge.ts). Without confirm it is a dry run (409 + counts).
  on("POST", "/api/admin/users/merge", async (req, res, _url, _params, user) => {
    const me = requireOwnerSession(user);
    const body = await readJson<{ from_email?: string; to_email?: string; confirm?: boolean }>(req);
    const { fromUser, toUser } = resolveMerge(store, body.from_email, body.to_email);
    if (body.confirm !== true) {
      send(res, 409, { error: "Confirm to merge. Nothing has moved yet.", dry_run: true, from_email: fromUser.email, to_email: toUser.email, ...countMerge(store.database, fromUser.id) });
      return;
    }
    // Revoke only the source seller's grant, after explicit confirmation. A busy link must finish first.
    let revocation: boolean | null = null;
    if (salesforce) {
      try {
        revocation = (await salesforce.disconnect(fromUser.id)).revocation_confirmed;
      } catch (error) {
        throw asSalesforceError(error);
      }
    }
    const revoke = salesforce ? null : prepareMergeRevocation(fromUser.id, {
      cfg: config.salesforce, db: store.database, key: config.secretsKey, fetch: overrides.salesforce?.fetch,
    });
    const result = mergeUsers(store, me.email, fromUser.id, toUser.id, canOriginate);
    if (!salesforce && result.revoked.salesforce_links) revocation = revoke ? await revoke() : false;
    console.log(`accounts merged by owner: ${fromUser.id} -> ${toUser.id}`);
    send(res, 200, { merged: true, from_email: fromUser.email, to_email: toUser.email, salesforce_revocation_confirmed: revocation, ...result });
  });

  // First-login privacy consent.
  on("POST", "/api/me/consent", async (req, res, _url, _params, user) => {
    const me = requireOwnSession(user);
    const body = await readJson<{ accept?: boolean; version?: string }>(req);
    if (body.accept !== true || body.version !== PRIVACY_VERSION) throw new HttpError(400, "Tick that you have read the privacy notice.");
    send(res, 200, { user: describe(store.acceptPrivacy(me.id, PRIVACY_VERSION)) });
  });

  // Personal export: a zip with export.json (account, boards, notes, transcripts, history) and any kept audio.
  on("GET", "/api/me/export", async (_req, res, _url, _params, user) => {
    const me = requireOwnSession(user);
    const data = store.exportUser(me.id);
    const entries = [
      {
        name: "README.txt",
        data: Buffer.from(
          [
            "Kritt personal export",
            `Account: ${me.email}`,
            `Made: ${new Date().toISOString()}`,
            "",
            "export.json  Your account, boards, notes (items), transcripts (segments), sessions with consent records,",
            "             change history (events), suggestions, share link metadata (no link tokens) and API token labels.",
            "audio/       Recordings kept with the 7-day option that have not expired yet (if any).",
            "",
          ].join("\n"),
        ),
      },
      { name: "export.json", data: Buffer.from(JSON.stringify({ format: "kritt-export-v1", privacy_version: PRIVACY_VERSION, ...data }, null, 2)) },
    ];
    const root = path.resolve(config.audioDir);
    for (const audio of data.audio) {
      const file = path.resolve(audio.audio_path);
      if (file.startsWith(root + path.sep) && existsSync(file)) entries.push({ name: `audio/${path.basename(file)}`, data: readFileSync(file) });
    }
    const zip = buildZip(entries);
    res.writeHead(200, {
      "content-type": "application/zip",
      "content-length": zip.length,
      "content-disposition": `attachment; filename="kritt-export-${new Date().toISOString().slice(0, 10)}.zip"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(zip);
  });

  // Delete everything: confirm with the account email. Hard delete of rows and audio files.
  on("DELETE", "/api/me", async (req, res, _url, _params, user) => {
    const me = requireOwnSession(user);
    const body = await readJson<{ confirm?: string }>(req);
    if (String(body.confirm || "").trim().toLowerCase() !== me.email.toLowerCase()) throw new HttpError(400, "Type your email to confirm.");
    const sessionIds = store.sessionIdsForUser(me.id);
    // Ask Salesforce to revoke a linked token first; the row itself goes with the account either way.
    await salesforce?.disconnect(me.id).catch(() => undefined);
    const paths = store.deleteUserData(me.id);
    const files = unlinkAudio(paths, sessionIds);
    res.setHeader("set-cookie", `kritt_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${process.env.KRITT_COOKIE_SECURE === "1" ? "; Secure" : ""}`);
    send(res, 200, { deleted: true, audio_files_removed: files });
  });

  on("GET", "/api/fixtures", async (_req, res, _url, _params, user) => {
    requireUser(user);
    send(res, 200, {
      fixtures: listFixtures().map((fixture) => ({ id: fixture.id, lang: fixture.lang, title: fixture.title, lines: fixture.lines.length })),
    });
  });

  on("GET", "/api/fixtures/:id", async (_req, res, _url, params, user) => {
    requireUser(user);
    send(res, 200, loadFixture(params.id));
  });

  on("GET", "/api/tokens", async (_req, res, _url, _params, user) => {
    const me = requireSession(user);
    send(res, 200, { tokens: store.listTokens(me.id) });
  });

  on("POST", "/api/tokens", async (req, res, _url, _params, user) => {
    const me = requireSession(user);
    if (config.personalTokens === "refuse") throw new HttpError(403, "Personal tokens are retired. Make a bot under Bots and lock its lane.");
    const body = await readJson<{ label?: string }>(req);
    send(res, 201, store.createToken(me.id, body.label || "bot"));
  });

  on("DELETE", "/api/tokens/:id", async (_req, res, _url, params, user) => {
    const me = requireSession(user);
    store.deleteToken(me.id, params.id);
    send(res, 200, { ok: true });
  });

  on("GET", "/api/boards", async (_req, res, _url, _params, user) => {
    const me = requireUser(user);
    send(res, 200, { boards: store.listBoards(me.id) });
  });

  // Before /api/boards/:id so "summary" is never read as a board id.
  on("GET", "/api/boards/summary", async (_req, res, _url, _params, user) => {
    const me = requireUser(user);
    send(res, 200, await boardsSummary(me.id, { store, view: (boardId) => station.view(boardId), directory: deals.directory, workspaces: () => crm.workspaces(), now: () => Date.now() }));
  });

  on("POST", "/api/boards", async (req, res, _url, _params, user) => {
    const me = requireUser(user);
    const body = await readJson<{ opportunity_name?: string; language?: string; language2?: string | null; offer_notes?: string; space_id?: string }>(req);
    // A person in a space (or a bot bound to one) opens the meeting in a space they may write in; an owner may name one.
    const space_id = store.spaces.spaceForNew(me.id, null, body.space_id);
    send(
      res,
      201,
      store.createBoard(me.id, { opportunity_name: body.opportunity_name || "", language: body.language, language2: body.language2, offer_notes: body.offer_notes, space_id }),
    );
  });

  on("GET", "/api/boards/:id", async (_req, res, _url, params, user) => {
    const me = requireUser(user);
    send(res, 200, { ...store.bundle(me.id, params.id), adapters: adapters() });
  });

  on("DELETE", "/api/boards/:id", async (_req, res, _url, params, user) => {
    const me = requireUser(user);
    const sessionIds = store.sessionIdsForBoard(params.id);
    store.boardFor(me.id, params.id);
    const files = unlinkAudio(store.deleteBoard(me.id, params.id), sessionIds);
    station.reset(params.id);
    send(res, 200, { deleted: true, audio_files_removed: files });
  });

  // Conversation station: seller-only live checklist, questions and talk share. Never on client links.
  on("GET", "/api/boards/:id/station", async (_req, res, _url, params, user) => {
    const me = requireUser(user);
    store.boardFor(me.id, params.id);
    send(res, 200, station.pageView(params.id));
  });

  /** Reset clears checks and live questions. Prep and the whole meeting clock stay, and prep questions seed again. */
  on("POST", "/api/boards/:id/station/reset", async (_req, res, _url, params, user) => {
    const me = requireUser(user);
    store.boardFor(me.id, params.id);
    const meeting = { ...station.state(params.id).meeting };
    station.reset(params.id);
    store.clearStation(params.id);
    const view = station.update(params.id, (s) => {
      s.meeting = meeting;
      seedQuestions(s, store.prep(params.id)?.plan ?? null);
    });
    hub.station(params.id, view);
    send(res, 200, view);
  });

  on("POST", "/api/boards/:id/station/check", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    store.boardFor(me.id, params.id);
    const body = await readJson<{ key?: unknown; status?: unknown }>(req);
    const status = (["have", "ask", "missing"] as const).find((s) => s === body.status);
    if (typeof body.key !== "string" || !status) throw new HttpError(400, "Send a check key and a status of have, ask or missing.");
    let ok = false;
    const view = station.update(params.id, (s) => {
      ok = setManualCheck(s, body.key as string, status as CheckStatus);
    });
    if (!ok) throw new HttpError(400, "Unknown check");
    hub.station(params.id, view);
    send(res, 200, view);
  });

  on("POST", "/api/boards/:id/station/meeting", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    store.boardFor(me.id, params.id);
    const body = await readJson<{ length_min?: unknown; action?: unknown }>(req);
    if (applyMeeting(station.state(params.id).meeting, body, Date.now()) === null) {
      throw new HttpError(400, "Length is 15 to 180 minutes; action is start, pause, resume or reset.");
    }
    const view = station.update(params.id, (s) => {
      s.meeting = applyMeeting(s.meeting, body, Date.now())!;
    });
    hub.station(params.id, view);
    send(res, 200, view);
  });

  // Meeting prep: a document or pasted text becomes a plan (points, opening questions, order). Seller-only, never on client links.
  on("POST", "/api/boards/:id/prep", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    store.boardFor(me.id, params.id);
    const bytes = await readRaw(req, PREP_MAX_BYTES);
    const header = req.headers["x-filename"];
    let name: string | null = null;
    if (typeof header === "string" && header) {
      try {
        name = decodeURIComponent(header);
      } catch {
        name = header;
      }
    }
    const doc = await extractPrepText(name, String(req.headers["content-type"] ?? ""), bytes);
    // Auto: the prep document's language is the board's display language, unless one is already set.
    const guess = detectLanguage(doc.text);
    if (guess && guess.confidence >= 0.2 && store.setDetectedLanguage(params.id, guess.lang)) hub.board(params.id);
    const board = store.compact(params.id).board;
    let plan;
    const earlier = await crm.contextText(me.id, params.id); // earlier meetings from this board's own CRM workspace, or null
    try {
      plan = await planPrep({ language: displayLang(board), text: doc.text, earlier });
    } catch {
      throw new HttpError(502, "Could not draft the prep plan right now. Try again in a moment.");
    }
    store.savePrep(params.id, doc.filename, doc.text, plan);
    const info = store.prep(params.id)!;
    const view = station.update(params.id, (s) => seedQuestions(s, plan));
    hub.station(params.id, view);
    send(res, 200, { prep: { filename: info.filename, created_at: info.created_at }, view });
  });

  on("GET", "/api/boards/:id/prep", async (_req, res, _url, params, user) => {
    const me = requireUser(user);
    store.boardFor(me.id, params.id);
    const info = store.prep(params.id);
    if (!info) throw new HttpError(404, "No prep for this board");
    send(res, 200, info);
  });

  on("DELETE", "/api/boards/:id/prep", async (_req, res, _url, params, user) => {
    const me = requireUser(user);
    store.boardFor(me.id, params.id);
    store.deletePrep(params.id);
    const view = station.update(params.id, (s) => unseedQuestions(s));
    hub.station(params.id, view);
    send(res, 200, { deleted: true, view });
  });

  on("GET", "/api/boards/:id/at/:seq", async (_req, res, _url, params, user) => {
    const me = requireUser(user);
    send(res, 200, { ...store.bundle(me.id, params.id, Number(params.seq)), adapters: adapters() });
  });

  on("PATCH", "/api/boards/:id", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    const body = await readJson<{ opportunity_name?: string; language?: string; language2?: string | null; offer_notes?: string; anxiety_enabled?: boolean; detected_language?: string | null }>(req);
    store.updateBoard(me.id, params.id, body);
    hub.board(params.id);
    send(res, 200, store.bundle(me.id, params.id));
  });

  on("GET", "/api/boards/:id/preview", async (_req, res, _url, params, user) => {
    const me = requireUser(user);
    send(res, 200, store.preview(me.id, params.id));
  });

  on("GET", "/api/boards/:id/events", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    store.boardFor(me.id, params.id);
    sse(res);
    res.write(`event: board\ndata: ${JSON.stringify({ phase: "ready" })}\n\n`);
    hub.add(params.id, { res, kind: "internal", user: me.id });
    req.on("close", () => res.end());
  });

  on("POST", "/api/boards/:id/sessions", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    const body = await readJson<{ kind?: string }>(req);
    const kind = body.kind || "upload";
    // Replay of the owner's own recordings, streamed at 1x through the live path. Owner only.
    if (kind === "replay" && !isOwner(me)) throw new HttpError(403, "Replay is for the owner only.");
    send(res, 201, store.createSession(me.id, params.id, kind));
  });

  on("POST", "/api/boards/:id/shares", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    const body = await readJson<{ mode?: "live" | "snapshot"; days?: number }>(req);
    const mode = body.mode === "snapshot" ? "snapshot" : "live";
    const share = store.createShare(me.id, params.id, mode, body.days || 14);
    hub.board(params.id);
    send(res, 201, share);
  });

  on("POST", "/api/boards/:id/sharing", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    const body = await readJson<{ paused?: boolean }>(req);
    store.setPaused(me.id, params.id, Boolean(body.paused));
    hub.board(params.id);
    send(res, 200, store.bundle(me.id, params.id));
  });

  on("POST", "/api/boards/:id/share-field", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    const body = await readJson<{ field?: string; shared?: boolean }>(req);
    if (!body.field) throw new HttpError(400, "Missing field");
    store.shareField(me.id, params.id, body.field, Boolean(body.shared));
    hub.board(params.id);
    send(res, 200, store.bundle(me.id, params.id));
  });

  on("POST", "/api/shares/:id/revoke", async (_req, res, _url, params, user) => {
    const me = requireUser(user);
    store.revokeShare(me.id, params.id);
    send(res, 200, { ok: true });
  });

  on("POST", "/api/sessions/:id/consent", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    const body = await readJson<{ checkbox?: boolean; declined?: boolean; spoken_line?: string; audio_retention?: "none" | "7d" }>(req);
    const session = store.setConsent(me.id, params.id, { ...body, checkbox: Boolean(body.checkbox) });
    send(res, 200, session);
  });

  on("POST", "/api/sessions/:id/segments", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    const body = await readJson<{ segments?: TranscriptLine[] }>(req);
    const session = store.sessionFor(me.id, params.id);
    const inserted = store.addSegments(me.id, params.id, body.segments || []);
    afterLines(session.board_id, session.id);
    hub.board(session.board_id);
    send(res, 201, { segments: inserted });
  });

  on("POST", "/api/sessions/:id/audio", async (req, res, url, params, user) => {
    const me = requireUser(user);
    const session = store.sessionFor(me.id, params.id);
    const filename = url.searchParams.get("filename") || "audio.wav";
    // Consent gate: nothing is stored or sent to speech-to-text until the seller has recorded the client's yes.
    if (!session.consent_checkbox || session.consent_declined) {
      req.resume();
      throw new HttpError(409, "Consent is not recorded. Tick the checkbox after the client says yes, or stay in typing mode.");
    }
    // One upload per session: a running one blocks a second (409), a finished one is never transcribed again.
    if (session.transcribe_status === "processing") {
      req.resume();
      throw new HttpError(409, "This session is already transcribing.");
    }
    if (session.transcribe_status === "done") {
      req.resume();
      send(res, 200, { status: "done", board: store.bundle(me.id, session.board_id) });
      return;
    }
    const bytes = await readRaw(req, UPLOAD_MAX_BYTES);
    // The per-deal guard: an upload does not start while its deal is being moved to another space, and a move waits for it.
    const upBoard = store.boardFor(me.id, session.board_id);
    const releaseDeal = upBoard.crm_workspace && upBoard.crm_opportunity_id ? store.spaces.beginJob(upBoard.crm_workspace, upBoard.crm_opportunity_id) : () => {};
    const claim = store.claimTranscription(session.id);
    if (claim === "processing") {
      releaseDeal();
      throw new HttpError(409, "This session is already transcribing.");
    }
    if (claim === "done") {
      releaseDeal();
      send(res, 200, { status: "done", board: store.bundle(me.id, session.board_id) });
      return;
    }
    if (session.audio_retention === "7d") {
      try {
        const dir = config.audioDir;
        mkdirSync(dir, { recursive: true });
        const filePath = path.join(dir, `${session.id}-${path.basename(filename)}`);
        writeFileSync(filePath, bytes);
        store.setAudioPath(session.id, filePath, new Date(Date.now() + 7 * 86400000).toISOString());
      } catch (error) {
        store.finishTranscription(session.id, "The audio could not be saved. Try the upload again.");
        releaseDeal();
        throw error;
      }
    }
    const board = store.boardFor(me.id, session.board_id);
    // Return at once; a long file can take a long time. Lines and the end state arrive over the board event stream.
    hub.transcription(session.board_id, { session_id: session.id, status: "processing" });
    hub.board(session.board_id);
    const beat = () => {
      store.touchTranscription(session.id);
      if (upBoard.crm_workspace && upBoard.crm_opportunity_id) store.spaces.beat(upBoard.crm_workspace, upBoard.crm_opportunity_id);
    };
    const job = withHeartbeat(beat, () => (async () => {
      try {
        const transcript = await batch.transcribe({ bytes, filename, language: board.language, language2: board.language2 });
        const inserted = store.addSegments(me.id, session.id, transcript.segments);
        station.schedule(session.board_id, session.id);
        const read = await extractor.run(session.board_id, session.id, "strong");
        // The text is saved either way. A board that could not be read says so; it never looks like a finished upload.
        store.finishTranscription(session.id);
        afterUpload(me.id, session.board_id);
        hub.transcription(session.board_id, { session_id: session.id, status: "done", segments: inserted.length, extract_error: read.error ? "The recording was transcribed, but the board could not be filled. Open the meeting and press Extract to try again." : null });
      } catch (error) {
        console.error("upload transcription failed", error instanceof Error ? error.message.slice(0, 200) : "unknown error");
        const shown = error instanceof AudioTooLongError ? error.message : "Transcription failed. Try the upload again.";
        try {
          store.finishTranscription(session.id, shown);
          hub.transcription(session.board_id, { session_id: session.id, status: "error", error: shown });
        } catch {
          // The store is closed (shutdown).
        }
      }
      releaseDeal();
      try {
        hub.board(session.board_id);
      } catch {
        // Shutdown.
      }
    })());
    transcribing.add(job);
    void job.finally(() => transcribing.delete(job));
    send(res, 202, { status: "processing", session_id: session.id });
  });

  on("POST", "/api/sessions/:id/extract", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    const session = store.sessionFor(me.id, params.id);
    const body = await readJson<{ tier?: "fast" | "strong" }>(req).catch(() => ({ tier: "strong" as const }));
    await extractor.run(session.board_id, session.id, body.tier === "fast" ? "fast" : "strong");
    send(res, 200, store.bundle(me.id, session.board_id));
  });

  on("POST", "/api/sessions/:id/end", async (_req, res, _url, params, user) => {
    const me = requireUser(user);
    const session = store.sessionFor(me.id, params.id);
    store.endSession(me.id, params.id);
    await extractor.run(session.board_id, session.id, "strong");
    afterMeeting(me.id, session.board_id);
    hub.board(session.board_id);
    send(res, 200, store.bundle(me.id, session.board_id));
  });

  on("POST", "/api/items", async (req, res, _url, _params, user) => {
    const me = requireUser(user);
    const body = await readJson<{ board_id?: string; field?: string; text?: string; label?: string }>(req);
    if (!body.board_id || !body.field || !body.text) throw new HttpError(400, "board_id, field and text are required");
    store.applyOwnerOp(me.id, body.board_id, { op: "owner_add", field: body.field, text: body.text, label: body.label });
    hub.board(body.board_id);
    send(res, 201, store.bundle(me.id, body.board_id));
  });

  on("PATCH", "/api/items/:id", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    const body = await readJson<{ board_id?: string; text?: string; shared?: boolean; share_quotes?: boolean; client_text?: string | null; locked?: boolean }>(req);
    if (!body.board_id) throw new HttpError(400, "board_id is required");
    const ops: OwnerOp[] = [];
    if (typeof body.text === "string") ops.push({ op: "owner_edit", item_id: params.id, text: body.text });
    if (typeof body.locked === "boolean") ops.push({ op: "set_lock", item_id: params.id, locked: body.locked });
    if (typeof body.shared === "boolean" || body.client_text !== undefined || typeof body.share_quotes === "boolean") {
      ops.push({
        op: "set_share",
        item_id: params.id,
        shared: Boolean(body.shared),
        share_quotes: body.share_quotes,
        client_text: body.client_text,
      });
    }
    for (const op of ops) store.applyOwnerOp(me.id, body.board_id, op);
    hub.board(body.board_id);
    send(res, 200, store.bundle(me.id, body.board_id));
  });

  on("POST", "/api/proposals/:id/accept", async (_req, res, _url, params, user) => {
    const me = requireUser(user);
    const result = store.acceptProposal(me.id, params.id);
    const boardId = result.events[0]?.board_id;
    if (boardId) hub.board(boardId);
    send(res, 200, { ok: true });
  });

  on("POST", "/api/proposals/:id/reject", async (_req, res, _url, params, user) => {
    requireUser(user);
    store.rejectProposal(requireUser(user).id, params.id);
    send(res, 200, { ok: true });
  });

  on("POST", "/api/suggestions/:id", async (req, res, _url, params, user) => {
    const me = requireUser(user);
    const body = await readJson<{ status?: "asked" | "dismissed" }>(req);
    if (body.status !== "asked" && body.status !== "dismissed") throw new HttpError(400, "status must be asked or dismissed");
    store.setSuggestionStatus(me.id, params.id, body.status);
    send(res, 200, { ok: true });
  });

  on("GET", "/api/share/:token", async (_req, res, _url, params) => {
    const found = store.clientView(params.token);
    if (!found) throw new HttpError(404, "This link is closed");
    send(res, 200, found.view);
  });

  on("GET", "/api/share/:token/events", async (req, res, _url, params) => {
    const found = store.clientView(params.token);
    if (!found) throw new HttpError(404, "This link is closed");
    sse(res);
    res.write(`event: view\ndata: ${JSON.stringify(found.view)}\n\n`);
    hub.add(found.boardId, { res, kind: "client", token: params.token });
    req.on("close", () => res.end());
  });

  on("POST", "/api/share/:token/feedback", async (req, res, _url, params) => {
    const body = await readJson<{ item_id?: string; verdict?: "yes" | "not_quite"; note?: string }>(req);
    if (!body.item_id || (body.verdict !== "yes" && body.verdict !== "not_quite")) {
      throw new HttpError(400, "item_id and verdict are required");
    }
    store.clientFeedback(params.token, body.item_id, body.verdict, body.note);
    const found = store.clientView(params.token);
    if (found) hub.board(found.boardId);
    send(res, 200, found?.view ?? { ok: true });
  });

  function currentUser(req: http.IncomingMessage): Authed | null {
    const header = req.headers.authorization || "";
    if (header.startsWith("Bearer ")) {
      const auth = store.authByToken(header.slice(7).trim());
      // a token without a bot is refused when KRITT_PERSONAL_TOKENS=refuse (it would otherwise be the person, with no lane).
      if (auth && !auth.bot && config.personalTokens === "refuse") {
        logPersonalTokenRefusal({ id: auth.token_id, label: auth.token_label, route: requestRoute(req) });
        return null;
      }
      return auth ? { ...auth.user, bot: auth.bot, via: "token" } : null;
    }
    const cookie = readCookie(req, "kritt_session");
    const user = cookie ? store.userBySession(cookie) : null;
    return user ? { ...user, bot: null, via: "session" } : null;
  }

  /** Finalize the meetings of sessions whose resume window ended: the phone never came back, so the meeting ends as if the seller pressed End. */
  async function sweepResume() {
    for (const { sessionId, owner } of resume.expired()) {
      try {
        const user = store.userById(owner);
        const session = store.session(sessionId);
        if (!user || !session) continue;
        const row = store.live.byBoard(owner, session.board_id);
        if (!row || row.status !== "running" || row.mode !== "real") continue;
        // The end-of-meeting passes are a job like the others: the per-deal guard keeps a move out until they are done, and they show life.
        let release: (() => void) | null = null;
        for (let attempt = 0; attempt < 12 && !release; attempt++) {
          try {
            release = store.spaces.beginJob(row.workspace, row.opportunity_id);
          } catch {
            await new Promise((r) => setTimeout(r, 5000)); // the deal is being moved: wait for it, never skip the end
          }
        }
        if (!release) {
          console.error("ending a dropped meeting: the deal stayed busy, it will be ended by hand");
          continue;
        }
        try {
          await withHeartbeat(() => store.spaces.beat(row.workspace, row.opportunity_id), () => liveApi!.end(user, row));
        } finally {
          release();
        }
      } catch (error) {
        console.error("ending a dropped meeting failed", error instanceof Error ? error.message.slice(0, 200) : "error");
      }
    }
  }

  function onLive(ws: WebSocket, req: http.IncomingMessage) {
    const url = new URL(req.url || "/", "http://localhost");
    const token = url.searchParams.get("token");
    const liveAuth = token ? store.authByToken(token) : null;
    const liveBot = liveAuth?.bot ?? null;
    if (liveAuth && !liveBot && config.personalTokens === "refuse") {
      logPersonalTokenRefusal({ id: liveAuth.token_id, label: liveAuth.token_label, route: requestRoute(req) });
      ws.close(4401, PERSONAL_TOKEN_SOCKET_REFUSAL);
      return;
    }
    const user = token ? liveAuth?.user ?? null : currentUser(req);
    if (user && liveBot) {
      const enabled = crm.workspaces();
      const bound = botBound(store, liveBot, enabled);
      if (!enabled.every((w) => bound.includes(w))) {
        ws.close(4403, "bot is not bound to every workspace");
        return;
      }
      // A live socket is not a request the space rule can ride on: a bot bound to one space does not open one.
      if (store.mandate.lane(liveBot.id).value.space_id) {
        ws.close(4403, "bot is bound to a space");
        return;
      }
    }
    const sessionId = url.searchParams.get("session") || "";
    if (!user) {
      ws.close(4401, "sign in required");
      return;
    }
    if (user.status !== "active" || user.consent_version !== PRIVACY_VERSION) {
      ws.close(4403, "access not approved");
      return;
    }
    let session;
    try {
      session = store.sessionFor(user.id, sessionId);
    } catch {
      ws.close(4404, "session not found");
      return;
    }
    // A live meeting that has ended (from this screen, another tab or the case page) is a read-only record: no more audio reaches it.
    const meetingEnded = () => store.live.byBoard(user.id, session.board_id)?.status === "ended";
    if (meetingEnded()) {
      resume.forget(session.id);
      ws.close(4409, "meeting ended");
      return;
    }
    // Resuming: the same session, the same owner, inside the grace window. A newer socket replaces a half-open older one.
    const attached = resume.attach(session.id, user.id, () => ws.close(4408, "replaced by a newer connection"));
    if (!attached.ok) {
      ws.close(attached.reason === "owner" ? 4404 : 4410, attached.reason === "owner" ? "session not found" : "resume window ended");
      return;
    }
    // A replay is the owner's own test run: its drop is never an abandoned meeting.
    let clean = session.kind === "replay";
    const closeEnded = () => {
      clean = true;
      resume.forget(session.id);
      ws.close(4409, "meeting ended");
    };
    let fixtureId: string | null = null;
    /** One speech run: where it starts on the session clock, and a shift that keeps its voice ids apart from earlier runs. */
    type Run = { base: number; shift: number; pushedMs: number };
    const lives = new Map<string, LiveStt>();
    const runs = new Map<Channel, Run>();
    // Acknowledgements count on from what the server already held when this socket attached.
    const ackedAt = new Map<Channel, number>(Object.entries(attached.acked) as [Channel, number][]);
    // Consent gate for speech-to-text: re-read the session on every audio frame, so audio is never forwarded
    // before the seller records the client's yes (or after a decline).
    let warned = false;
    const consentOk = () => {
      if (meetingEnded()) {
        ws.send(JSON.stringify({ type: "error", message: "This meeting has ended. Audio was not sent." }));
        closeEnded();
        return false;
      }
      const current = store.session(session.id);
      const ok = Boolean(current && current.consent_checkbox && !current.consent_declined);
      if (!ok && !warned) {
        warned = true;
        ws.send(JSON.stringify({ type: "error", message: "Consent is not recorded. Audio was not sent." }));
      }
      return ok;
    };
    let voiceBase: number | undefined; // this session's voice id offset, fixed for the connection
    const ensure = (channel: Channel, run: Run) => {
      const existing = lives.get(channel);
      if (existing) return existing;
      const live = openLiveStt({
        config,
        language: store.boardFor(user.id, session.board_id).language,
        language2: store.boardFor(user.id, session.board_id).language2,
        channel,
        fixtureId,
        onPartial: (text) => {
          ws.send(JSON.stringify({ type: "partial", channel, text }));
          hub.line(session.board_id, { type: "partial", channel, text });
        },
        onSegment: (raw) => {
          try {
            // A reconnect restarts the service's voice ids; offset them so a name never moves to another voice.
            const spk = /^spk_(\d+)$/.exec(raw.speaker);
            const shifted = spk ? { ...raw, speaker: `spk_${Math.min(999, Number(spk[1]) + (voiceBase ??= store.voiceOffset(session.board_id, session.id)) + run.shift)}` } : raw;
            // The speech service counts from the start of its own run; the session clock counts from the start of the meeting.
            const line = run.base ? { ...shifted, start_ms: shifted.start_ms + run.base, end_ms: shifted.end_ms + run.base } : shifted;
            const writeStarted = Date.now();
            const wasDetected = store.boardFor(user.id, session.board_id).detected_language;
            const inserted = store.addSegments(user.id, session.id, [line]);
            const writeMs = Date.now() - writeStarted;
            if (isAuto(store.boardFor(user.id, session.board_id).language) && !wasDetected && store.boardFor(user.id, session.board_id).detected_language) hub.board(session.board_id);
            ws.send(JSON.stringify({ type: "segment", segment: inserted[0] ?? null }));
            if (inserted[0]) hub.line(session.board_id, { type: "segment", segment: inserted[0] });
            afterLines(session.board_id, session.id);
            timing({ stage: "segment", write_ms: writeMs, audio_end_ms: line.end_ms, audio_ms: line.end_ms - line.start_ms });
          } catch (error) {
            const message = error instanceof Error ? error.message : "could not save speech";
            ws.send(JSON.stringify({ type: "error", message }));
          }
        },
        onError: (message) => ws.send(JSON.stringify({ type: "error", message })),
      });
      lives.set(channel, live);
      return live;
    };
    const legacyRun: Run = { base: 0, shift: 0, pushedMs: 0 };
    /**
     * One audio frame. A framed one carries its sequence and its place on the session clock: a repeat is dropped, and a hole in the
     * recording (the phone was away) starts a new speech run at the right time instead of squeezing the speech together.
     */
    const pushFrame = (frame: ParsedFrame) => {
      if (!frame.framed) {
        ensure(frame.channel, legacyRun).pushAudio(frame.pcm, 16000);
        return;
      }
      if (resume.accept(session.id, frame.channel, frame.seq) === "duplicate") return;
      let run = runs.get(frame.channel);
      if (!run || !lives.has(frame.channel) || Math.abs(frame.offsetMs - (run.base + run.pushedMs)) > JUMP_MS) {
        lives.get(frame.channel)?.close();
        lives.delete(frame.channel);
        run = { base: frame.offsetMs, shift: resume.nextRun(session.id, frame.channel) * 10, pushedMs: 0 };
        runs.set(frame.channel, run);
      }
      run.pushedMs += (frame.pcm.length / 2 / 16000) * 1000;
      ensure(frame.channel, run).pushAudio(frame.pcm, 16000);
      if (frame.seq - (ackedAt.get(frame.channel) ?? 0) >= ACK_EVERY) {
        ackedAt.set(frame.channel, frame.seq);
        ws.send(JSON.stringify({ type: "ack", channel: frame.channel, seq: frame.seq }));
      }
    };
    ws.send(JSON.stringify({ type: "status", ...adapters(), session_id: session.id }));
    ws.send(JSON.stringify({ type: "resumed", resumed: attached.resumed, acked: attached.acked }));
    // The socket outlives the request that opened it, so the space rule is read again while it runs: a member removed (or made a viewer, or the
    // space archived) mid-meeting loses the socket within five seconds. The same check runs at every resume, because a resume is a new socket.
    let lastAccessCheck = Date.now();
    const stillMay = () => {
      if (Date.now() - lastAccessCheck < 5000) return true;
      lastAccessCheck = Date.now();
      try {
        store.sessionFor(user.id, session.id);
        return true;
      } catch {
        return false;
      }
    };
    ws.on("message", (data, isBinary) => {
      if (!stillMay()) {
        clean = true;
        resume.forget(session.id);
        ws.close(4403, "no longer allowed in this space");
        return;
      }
      if (isBinary) {
        const frame = parseFrame(Buffer.from(data as Buffer));
        if (!frame) return;
        if (!consentOk()) return;
        pushFrame(frame);
        return;
      }
      let message: {
        type?: string;
        channel?: "mic" | "tab";
        audio_base_64?: string;
        sample_rate?: number;
        id?: string;
        speaker?: string;
        start_ms?: number;
        end_ms?: number;
        text?: string;
        lang?: string;
        reason?: string;
      };
      try {
        message = JSON.parse(String(data)) as typeof message;
      } catch {
        return;
      }
      if (message.type === "arm_fixture" && message.id) {
        fixtureId = message.id;
        for (const live of lives.values()) live.close();
        lives.clear();
        runs.clear();
        ws.send(JSON.stringify({ type: "status", fixture: fixtureId, ...adapters() }));
        return;
      }
      if (message.type === "audio" && message.audio_base_64) {
        if (!consentOk()) return;
        const channel = message.channel === "tab" ? "tab" : "mic";
        ensure(channel, legacyRun).pushAudio(Buffer.from(message.audio_base_64, "base64"), message.sample_rate || 16000);
        return;
      }
      // A stretch nobody heard (screen lock, a call on the phone, a network drop longer than the buffer). Kept as a range on the session
      // clock, shown in the transcript, and acknowledged so the browser stops resending it.
      if (message.type === "gap") {
        if (meetingEnded()) return;
        const added = store.gaps.add(session.id, { start_ms: message.start_ms, end_ms: message.end_ms, reason: message.reason });
        if (!added) return;
        if (added.fresh) hub.line(session.board_id, { type: "gap", gap: added.gap });
        ws.send(JSON.stringify({ type: "gap_ack", start_ms: added.gap.start_ms, end_ms: added.gap.end_ms }));
        return;
      }
      if (message.type === "segment" && message.text) {
        if (meetingEnded()) {
          ws.send(JSON.stringify({ type: "error", message: "This meeting has ended. The line was not saved." }));
          return;
        }
        try {
          const inserted = store.addSegments(user.id, session.id, [
            {
              speaker: message.speaker || "client-1",
              channel: message.channel || "mixed",
              start_ms: message.start_ms || 0,
              end_ms: message.end_ms || 0,
              text: message.text,
              lang: message.lang,
            },
          ]);
          afterLines(session.board_id, session.id);
          ws.send(JSON.stringify({ type: "segment", segment: inserted[0] }));
        } catch (error) {
          ws.send(JSON.stringify({ type: "error", message: error instanceof Error ? error.message : "segment rejected" }));
        }
      }
      if (message.type === "stop") {
        // The seller stopped the audio on purpose: nothing to resume, and the close that follows must not start a grace window.
        clean = true;
        for (const live of lives.values()) live.close();
        lives.clear();
        runs.clear();
        ws.send(JSON.stringify({ type: "status", listening: false }));
      }
    });
    ws.on("close", () => {
      for (const live of lives.values()) live.close();
      // An unexpected close (network, locked screen, killed tab) opens the grace window; the meeting is finalized only after it ends.
      resume.detach(session.id, attached.generation, clean);
    });
  }

  return {
    server,
    store,
    crm,
    adapters: adapters(),
    /** One check of the nightly page rebuild, as the 15-minute timer runs it. Tests call it with an injected clock. */
    pagesTick: () => pages.tick(),
    /** One check of the resume windows, as the 15-second timer runs it: meetings whose phone never came back are finalized. */
    resumeTick: () => sweepResume(),
    ingestText: ingest,
    /** Every route the server answers, in registration order. tests/space-wall.test.ts walks it. */
    routes: () => routes.map((r) => ({ method: r.method, pattern: r.pattern })),
    listen(port = config.port,host="0.0.0.0") {
      return new Promise<number>((resolve) => {
        server.listen(port, host, () => {
          const address = server.address();
          resolve(typeof address === "object" && address ? address.port : port);
        });
      });
    },
    close() {
      return new Promise<void>((resolve) => {
        clearInterval(beat);
        clearInterval(resumeSweeper);
        clearInterval(sweeper);
        if (pagesTimer) clearInterval(pagesTimer);
        if (signalsTimer) clearInterval(signalsTimer);
        extractor.dispose();
        station.dispose();
        wss.close();
        server.close(() => {
          void Promise.allSettled([...transcribing]).then(() => {
            store.close();
            resolve();
          });
        });
      });
    },
  };
}

const OPENAI_APPS_CHALLENGE = "RGlYq29_yUFN6CqiLlUWvB2oytUM3NJdLTpgCefO-f0";

function send(res: http.ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  res.end(data);
}

function sse(res: http.ServerResponse) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
}

function sessionCookie(id: string) {
  const secure = process.env.KRITT_COOKIE_SECURE === "1" ? "; Secure" : "";
  return `kritt_session=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${14 * 86400}${secure}`;
}

function flowCookie(value: string, maxAge: number) {
  const secure = process.env.KRITT_COOKIE_SECURE === "1" ? "; Secure" : "";
  return `${FLOW_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=${maxAge}${secure}`;
}

function readCookie(req: http.IncomingMessage, name: string): string | null {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

function sameOrigin(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function isRead(method?: string) {
  return method === "GET" || method === "HEAD" || method === "OPTIONS";
}

function readJson<T>(req: http.IncomingMessage): Promise<T> {
  return readRaw(req, 1_500_000).then((buf) => {
    if (!buf.length) return {} as T;
    return JSON.parse(buf.toString("utf8")) as T;
  });
}

function readRaw(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (over) return;
      if (size > limit) {
        over = true;
        chunks.length = 0;
        reject(new HttpError(413, `Upload is too large. The limit is ${Math.round((limit / 1024 / 1024) * 10) / 10} MB.`));
        // Let the 413 reach the client before the socket goes; the rest of the body is dropped.
        const kill = setTimeout(() => req.destroy(), 2000);
        kill.unref?.();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".webmanifest": "application/manifest+json",
};

function streamFile(res: http.ServerResponse, file: string) {
  const type = TYPES[path.extname(file)] || "application/octet-stream";
  res.writeHead(200, { "content-type": type, "cache-control": "no-cache", "x-content-type-options": "nosniff" });
  createReadStream(file).pipe(res);
}
