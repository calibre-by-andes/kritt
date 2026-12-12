// Connector storage: OAuth clients, one-time codes, grants, hashed tokens and the MCP audit log.
// Tokens and codes are stored as SHA-256 hashes only. The audit table has no content columns.
import { createHash, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { nid, secret, sha256 } from "./ids.ts";
import type { Bot } from "./bot-store.ts";
import type { Store, User } from "./store.ts";

export const SCOPES = ["kritt.read", "kritt.write"] as const;
/** Bump when the Salesforce permissions disclosed on the connector change. Zero means Kritt-only writes. */
export const SF_CONSENT_VERSION = 1;
export type Scope = (typeof SCOPES)[number];
export const ACCESS_TTL_S = 3600;
export const REFRESH_TTL_S = 30 * 86400;
/** An authorization code is exchanged within seconds of the redirect. */
export const CODE_TTL_S = 60;
/** How long a spent code is remembered, so a replay can revoke the grant it produced. */
const SPENT_CODE_KEEP_S = 86400;
export const REQUEST_TTL_S = 600;
/** A grant ends this long after consent, however often it is refreshed. */
export const GRANT_MAX_S = 90 * 86400;
/**
 * A refresh token that was just rotated is still accepted once for this long. A client that lost the response to its
 * refresh (a dropped connection, a retry) then recovers instead of tripping reuse detection.
 */
export const REFRESH_GRACE_S = 30;
/** Registered clients that never got a grant are dropped after this long, and never exceed this many. */
const UNUSED_CLIENT_TTL_S = 86400;
export const MAX_UNUSED_CLIENTS = 1000;

export type OauthClient = { id: string; name: string; redirect_uris: string[]; secret_hash: string | null; created_at: string };
export type PendingRequest = { id: string; client_id: string; redirect_uri: string; challenge: string; scope: string; state: string | null; resource: string };
type GrantInput = { client_id: string; user_id: string; scope: string; resource: string; sf_consent_version?: number };
export type CodeRow = GrantInput & { redirect_uri: string; challenge: string };
export type TokenPair = { access_token: string; refresh_token: string; expires_in: number; scope: string };
/**
 * `bot` is set when the caller used a bot token: the tools then apply that bot's locked lane.
 * `scopes` is what /mcp enforces (parseScopes always includes kritt.read).
 * `grantedScopes` is what the grant or bot token actually names, with no implicit scope. /mcp/core requires kritt.read here.
 */
export type Principal = { user: User; scopes: Scope[]; grantedScopes: Scope[]; client: string; key: string; resource: string | null; bot?: Bot | null; sfConsentVersion?: number };

/** Scopes named in a grant, with no implicit kritt.read. Unknown names are dropped. Order follows SCOPES. */
export function namedScopes(value: string | null | undefined): Scope[] {
  const asked = new Set((value || "").split(/\s+/).filter(Boolean));
  return SCOPES.filter((name) => asked.has(name));
}

const iso = (ms: number) => new Date(ms).toISOString();

/** Parse a scope string. Returns null when it names an unknown scope. kritt.read is always included. */
export function parseScopes(value: string | null | undefined): Scope[] | null {
  const asked = (value || "").split(/\s+/).filter(Boolean);
  const out = new Set<Scope>(["kritt.read"]);
  for (const name of asked) {
    if (!(SCOPES as readonly string[]).includes(name)) return null;
    out.add(name as Scope);
  }
  return SCOPES.filter((name) => out.has(name));
}

export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const actual = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export class OauthStore {
  private db: DatabaseSync;
  constructor(
    store: Store,
    private clock: () => number = Date.now,
    private maxUnusedClients = MAX_UNUSED_CLIENTS,
  ) {
    this.db = store.database;
  }

  // Clients -----------------------------------------------------------------
  registerClient(name: string, redirectUris: string[], clientSecret: string | null): OauthClient {
    // Clients that never finished a connection are dropped after a day, and the unused ones are capped overall.
    const unused = "id NOT IN (SELECT client_id FROM oauth_grants) AND id NOT IN (SELECT client_id FROM oauth_requests)";
    this.db.prepare(`DELETE FROM oauth_clients WHERE created_at < ? AND ${unused}`).run(iso(this.clock() - UNUSED_CLIENT_TTL_S * 1000));
    this.db
      .prepare(`DELETE FROM oauth_clients WHERE ${unused} AND id IN (SELECT id FROM oauth_clients WHERE ${unused} ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)`)
      .run(Math.max(0, this.maxUnusedClients - 1));
    const client: OauthClient = { id: nid("cli"), name, redirect_uris: redirectUris, secret_hash: clientSecret ? sha256(clientSecret) : null, created_at: iso(this.clock()) };
    this.db
      .prepare("INSERT INTO oauth_clients (id, name, redirect_uris, secret_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(client.id, client.name, JSON.stringify(client.redirect_uris), client.secret_hash, client.created_at);
    return client;
  }

  client(id: string): OauthClient | null {
    const row = this.db.prepare("SELECT * FROM oauth_clients WHERE id = ?").get(id) as Record<string, string | null> | undefined;
    if (!row) return null;
    return { id: String(row.id), name: String(row.name), redirect_uris: JSON.parse(String(row.redirect_uris)) as string[], secret_hash: row.secret_hash, created_at: String(row.created_at) };
  }

  // Pending authorization requests (kept while the person signs in and decides) --
  createRequest(input: Omit<PendingRequest, "id">): string {
    this.db.prepare("DELETE FROM oauth_requests WHERE expires_at < ?").run(iso(this.clock()));
    const id = secret(24);
    this.db
      .prepare("INSERT INTO oauth_requests (id, client_id, redirect_uri, challenge, scope, state, resource, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, input.client_id, input.redirect_uri, input.challenge, input.scope, input.state, input.resource, iso(this.clock() + REQUEST_TTL_S * 1000));
    return id;
  }

  request(id: string): PendingRequest | null {
    const row = this.db.prepare("SELECT * FROM oauth_requests WHERE id = ?").get(id) as (PendingRequest & { expires_at: string }) | undefined;
    if (!row || row.expires_at < iso(this.clock())) return null;
    const { expires_at: _expires, ...rest } = row;
    return rest;
  }

  /** Tie the new disclosure to this page, person and version. A form left open across rollout has no proof. */
  offerSalesforceConsent(id: string, userId: string): string {
    const nonce = secret();
    this.db.prepare("UPDATE oauth_requests SET sf_consent_hash = ? WHERE id = ?").run(this.consentHash(id, userId, nonce), id);
    return nonce;
  }

  private consentHash(id: string, userId: string, nonce: string) {
    return sha256(JSON.stringify([id, userId, SF_CONSENT_VERSION, nonce]));
  }

  consumeRequest(id: string, userId: string, nonce: string | null) {
    const row = this.db.prepare("DELETE FROM oauth_requests WHERE id = ? AND expires_at >= ? RETURNING sf_consent_hash")
      .get(id, iso(this.clock())) as { sf_consent_hash: string | null } | undefined;
    // A legacy form has no nonce. A mismatched one can mean the signed-in account changed since the page opened.
    if (!row || (nonce !== null && row.sf_consent_hash !== this.consentHash(id, userId, nonce))) return null;
    return { salesforceOffered: nonce !== null };
  }

  // Codes -------------------------------------------------------------------
  createCode(input: CodeRow): string {
    const code = secret(32);
    this.db.prepare("DELETE FROM oauth_codes WHERE expires_at < ? AND (used_at IS NULL OR used_at < ?)").run(iso(this.clock()), iso(this.clock() - SPENT_CODE_KEEP_S * 1000));
    this.db
      .prepare("INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, challenge, scope, resource, expires_at, sf_consent_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(sha256(code), input.client_id, input.user_id, input.redirect_uri, input.challenge, input.scope, input.resource, iso(this.clock() + CODE_TTL_S * 1000), input.sf_consent_version ?? 0);
    return code;
  }

  /**
   * A code works once. It is spent whether or not the caller then passes the other checks. Presenting a spent code again
   * revokes the grant that was issued from it (RFC 6749 section 4.1.2) and fails.
   */
  redeemCode(code: string): CodeRow | null {
    const hash = sha256(code);
    const row = this.db.prepare("SELECT * FROM oauth_codes WHERE code_hash = ?").get(hash) as (CodeRow & { expires_at: string; used_at: string | null; grant_id: string | null }) | undefined;
    if (!row) return null;
    if (row.used_at) {
      if (row.grant_id) this.deleteGrant(row.grant_id);
      return null;
    }
    this.db.prepare("UPDATE oauth_codes SET used_at = ? WHERE code_hash = ?").run(iso(this.clock()), hash);
    if (row.expires_at < iso(this.clock())) return null;
    const { expires_at: _expires, used_at: _used, grant_id: _grant, ...rest } = row;
    return rest;
  }

  /** Remember which grant a code produced, so a replay of the code can revoke it. */
  linkCodeGrant(code: string, grantId: string) {
    this.db.prepare("UPDATE oauth_codes SET grant_id = ? WHERE code_hash = ?").run(grantId, sha256(code));
  }

  // Grants and tokens -------------------------------------------------------
  createGrant(input: GrantInput): string {
    const id = nid("grt");
    this.db
      .prepare("INSERT INTO oauth_grants (id, client_id, user_id, scope, resource, created_at, sf_consent_version) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, input.client_id, input.user_id, input.scope, input.resource, iso(this.clock()), input.sf_consent_version ?? 0);
    return id;
  }

  grant(id: string) {
    return this.db.prepare("SELECT id, client_id, user_id, scope, resource FROM oauth_grants WHERE id = ?").get(id) as
      | { id: string; client_id: string; user_id: string; scope: string; resource: string }
      | undefined;
  }

  /** True when the grant is past its absolute lifetime. The grant is deleted as a side effect. */
  private grantExpired(grantId: string): boolean {
    const row = this.db.prepare("SELECT created_at FROM oauth_grants WHERE id = ?").get(grantId) as { created_at: string } | undefined;
    if (!row) return true;
    if (Date.parse(row.created_at) + GRANT_MAX_S * 1000 > this.clock()) return false;
    this.deleteGrant(grantId);
    return true;
  }

  issueTokens(grantId: string, scope: string): TokenPair {
    const access = `kma_${secret(32)}`;
    const refresh = `kmr_${secret(32)}`;
    const insert = this.db.prepare("INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at) VALUES (?, ?, ?, ?)");
    // Drop tokens that already expired, so the table does not grow.
    this.db.prepare("DELETE FROM oauth_tokens WHERE grant_id = ? AND expires_at < ?").run(grantId, iso(this.clock()));
    const created = this.db.prepare("SELECT created_at FROM oauth_grants WHERE id = ?").get(grantId) as { created_at: string } | undefined;
    const end = created ? Date.parse(created.created_at) + GRANT_MAX_S * 1000 : this.clock();
    insert.run(sha256(access), grantId, "access", iso(Math.min(end, this.clock() + ACCESS_TTL_S * 1000)));
    insert.run(sha256(refresh), grantId, "refresh", iso(Math.min(end, this.clock() + REFRESH_TTL_S * 1000)));
    return { access_token: access, refresh_token: refresh, expires_in: ACCESS_TTL_S, scope };
  }

  /**
   * Rotate a refresh token. Returns the grant id on success. A refresh token that was already used means a copy leaked,
   * so the whole grant is revoked and the call fails. The one exception is a single replay within REFRESH_GRACE_S of
   * the rotation: it succeeds (the caller issues a fresh pair), and any further replay revokes the grant.
   */
  rotateRefresh(token: string): { grantId: string } | null {
    const hash = sha256(token);
    const row = this.db.prepare("SELECT grant_id, expires_at, used_at, grace_used FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh'").get(hash) as
      | { grant_id: string; expires_at: string; used_at: string | null; grace_used: number }
      | undefined;
    if (!row) return null;
    if (row.used_at) {
      const inGrace = Date.parse(row.used_at) + REFRESH_GRACE_S * 1000 > this.clock() && !Number(row.grace_used);
      if (inGrace && !this.grantExpired(row.grant_id) && row.expires_at >= iso(this.clock())) {
        this.db.prepare("UPDATE oauth_tokens SET grace_used = 1 WHERE token_hash = ?").run(hash);
        return { grantId: row.grant_id };
      }
      this.deleteGrant(row.grant_id);
      return null;
    }
    if (this.grantExpired(row.grant_id) || row.expires_at < iso(this.clock())) return null;
    this.db.prepare("UPDATE oauth_tokens SET used_at = ? WHERE token_hash = ?").run(iso(this.clock()), hash);
    return { grantId: row.grant_id };
  }

  /** Resolve a bearer access token to its user, scopes and client. Null when unknown or expired. */
  lookupAccess(token: string): Principal | null {
    const row = this.db
      .prepare(
        `SELECT t.expires_at, g.id AS grant_id, g.user_id, g.scope, g.resource, g.sf_consent_version, c.name AS client_name
         FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id JOIN oauth_clients c ON c.id = g.client_id
         WHERE t.token_hash = ? AND t.kind = 'access'`,
      )
      .get(sha256(token)) as { expires_at: string; grant_id: string; user_id: string; scope: string; resource: string; sf_consent_version: number; client_name: string } | undefined;
    if (!row || this.grantExpired(row.grant_id) || row.expires_at < iso(this.clock())) return null;
    const user = this.db
      .prepare("SELECT u.id, u.email, u.name, u.created_at, u.status, u.consent_version, u.consent_at FROM users u WHERE u.id = ?")
      .get(row.user_id) as User | undefined;
    if (!user) return null;
    this.db.prepare("UPDATE oauth_grants SET last_used_at = ? WHERE id = ?").run(iso(this.clock()), row.grant_id);
    return { user, scopes: parseScopes(row.scope) ?? ["kritt.read"], grantedScopes: namedScopes(row.scope), client: row.client_name, key: row.grant_id, resource: row.resource, sfConsentVersion: row.sf_consent_version };
  }

  /** Revoke the grant behind an access or refresh token (RFC 7009). Unknown tokens are ignored. */
  revokeByToken(token: string, clientId: string | null) {
    const row = this.db
      .prepare("SELECT t.grant_id, g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.token_hash = ?")
      .get(sha256(token)) as { grant_id: string; client_id: string } | undefined;
    if (row && (!clientId || row.client_id === clientId)) this.deleteGrant(row.grant_id);
  }

  deleteGrant(id: string) {
    this.db.prepare("DELETE FROM oauth_tokens WHERE grant_id = ?").run(id);
    this.db.prepare("DELETE FROM oauth_grants WHERE id = ?").run(id);
  }

  listGrants(userId: string) {
    return this.db
      .prepare(
        `SELECT g.id, c.name AS client_name, g.scope, g.created_at, g.last_used_at FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
         WHERE g.user_id = ? ORDER BY g.created_at DESC`,
      )
      .all(userId) as { id: string; client_name: string; scope: string; created_at: string; last_used_at: string | null }[];
  }

  revokeGrant(userId: string, id: string): boolean {
    const owned = this.db.prepare("SELECT id FROM oauth_grants WHERE id = ? AND user_id = ?").get(id, userId);
    if (!owned) return false;
    this.deleteGrant(id);
    return true;
  }

  // Account switch and audit ------------------------------------------------
  transcriptsAllowed(userId: string): boolean {
    const row = this.db.prepare("SELECT mcp_transcripts AS v FROM users WHERE id = ?").get(userId) as { v: number } | undefined;
    return Number(row?.v) === 1;
  }

  setTranscripts(userId: string, allowed: boolean) {
    this.db.prepare("UPDATE users SET mcp_transcripts = ? WHERE id = ?").run(allowed ? 1 : 0, userId);
  }

  /** One row per call: who, which client, which tool, which board, when. Never the arguments or the result. */
  audit(userId: string, client: string, tool: string, boardId: string | null, ok: boolean) {
    this.db
      .prepare("INSERT INTO mcp_audit (at, user_id, client, tool, board_id, ok) VALUES (?, ?, ?, ?, ?, ?)")
      .run(iso(this.clock()), userId, client.slice(0, 80), tool, boardId, ok ? 1 : 0);
    // Keep the last 500 rows per user.
    this.db.prepare("DELETE FROM mcp_audit WHERE user_id = ? AND id <= (SELECT id FROM mcp_audit WHERE user_id = ? ORDER BY id DESC LIMIT 1 OFFSET 500)").run(userId, userId);
  }

  recentAudit(userId: string, limit = 20) {
    return this.db.prepare("SELECT at, client, tool, board_id, ok FROM mcp_audit WHERE user_id = ? ORDER BY id DESC LIMIT ?").all(userId, limit) as {
      at: string;
      client: string;
      tool: string;
      board_id: string | null;
      ok: number;
    }[];
  }
}
