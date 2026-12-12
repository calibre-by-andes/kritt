// OAuth 2.1 authorization server for the /mcp connector (Claude and ChatGPT custom connectors).
// Sign-in reuses Kritt's existing OIDC identity session; this file adds discovery, dynamic client registration (RFC 7591),
// a consent page, and the code (PKCE S256) and refresh grants. Tokens live in oauth-store.ts, hashed.
import type http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { DEFAULT_MCP_REDIRECT_URIS, type AppConfig } from "./config.ts";
import { secret } from "./ids.ts";
import { MCP_CORE_PROFILE } from "./mcp-profile.ts";
import { OauthStore, parseScopes, pkceMatches, SF_CONSENT_VERSION, type Scope } from "./oauth-store.ts";
import { HttpError, type Store, type User } from "./store.ts";

export type Handler = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;
export type On = (method: string, pattern: string, fn: Handler) => void;
export type OauthDeps = { on: On; store: Store; oauth: OauthStore; config: AppConfig; privacyVersion: string };

/** Endpoints called by connector servers, not by a page: the cross-origin write guard does not apply to them. */
export function isMachineEndpoint(pathname: string): boolean {
  return pathname === "/mcp" || pathname === MCP_CORE_PROFILE.path || pathname === "/oauth/token" || pathname === "/oauth/register" || pathname === "/oauth/revoke";
}

/** The issuer and resource come from configuration only. A Host header is attacker-controlled and is never used. */
export function origin(_req: http.IncomingMessage, config: AppConfig): string {
  return config.publicUrl;
}
export const resourceUrl = (req: http.IncomingMessage, config: AppConfig) => `${origin(req, config)}/mcp`;

/**
 * The caller's address for rate limits. With trusted proxies, the X-Forwarded-For entry that the nearest trusted proxy
 * appended (the rightmost one for a single proxy); entries further left are client-supplied and ignored.
 */
export function clientIp(req: http.IncomingMessage, config: Pick<AppConfig, "trustProxy">): string {
  const remote = String(req.socket.remoteAddress || "unknown");
  if (config.trustProxy < 1) return remote;
  const chain = String(req.headers["x-forwarded-for"] || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!chain.length) return remote;
  return chain[Math.max(0, chain.length - config.trustProxy)].slice(0, 64);
}

/** Routes that only work once KRITT_PUBLIC_URL is set; until then they answer 503 with the reason. */
export function gated(on: On, config: AppConfig): On {
  return (method, pattern, fn) =>
    on(method, pattern, async (req, res, url, params, user) => {
      if (!config.publicUrl) {
        return sendJson(res, 503, { error: "temporarily_unavailable", error_description: "The connector is not configured on this server. Set KRITT_PUBLIC_URL to enable /mcp and /oauth." }, {}, true);
      }
      return fn(req, res, url, params, user);
    });
}

/** Fixed-window counter. Used for token rate limits and for registration. */
export class Limiter {
  private hits = new Map<string, { start: number; count: number }>();
  constructor(
    private limit: number,
    private windowMs: number,
  ) {}
  /** Returns 0 when allowed, otherwise the seconds to wait. */
  take(key: string, now = Date.now()): number {
    const hit = this.hits.get(key);
    if (!hit || now - hit.start >= this.windowMs) {
      if (this.hits.size > 5000) for (const [k, v] of this.hits) if (now - v.start >= this.windowMs) this.hits.delete(k);
      this.hits.set(key, { start: now, count: 1 });
      return 0;
    }
    hit.count += 1;
    return hit.count > this.limit ? Math.max(1, Math.ceil((hit.start + this.windowMs - now) / 1000)) : 0;
  }
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, accept",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-expose-headers": "www-authenticate, mcp-session-id",
};

/** JSON reply. CORS headers are added only when cors is true (public OAuth, metadata and bearer-token endpoints). */
export function sendJson(res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}, cors = false) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...(cors ? CORS : {}),
    ...extra,
  });
  res.end(data);
}

export async function readBody(req: http.IncomingMessage, limit = 200_000): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "Request body is too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const esc = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const isLoopback = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/** Exact host or a subdomain of it, compared on the parsed host name, never as a substring. */
export function hostAllowed(host: string, allowedHosts: string[]): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  return allowedHosts.some((allowed) => name === allowed || name.endsWith(`.${allowed}`));
}

/** https, or http on loopback. No fragment, no credentials. With an allow-list set, https hosts must be on it. */
export function validRedirect(value: unknown, allowedHosts: string[], exactUris: string[] = []): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  if (exactUris.includes(value)) return value; // an exact entry, not "any custom scheme"
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.hash || url.username || url.password) return null;
  if (url.protocol === "http:" && isLoopback(url.hostname)) return value;
  if (url.protocol !== "https:") return null;
  if (allowedHosts.length && !hostAllowed(url.hostname, allowedHosts)) return null;
  return value;
}

function cookieSession(req: http.IncomingMessage): string | null {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === "kritt_session") return decodeURIComponent(rest.join("="));
  }
  return null;
}

/** The signed-in person, from the browser session cookie only (a bot token can never approve a connection). */
export function sessionUser(req: http.IncomingMessage, store: Store): User | null {
  const id = cookieSession(req);
  return id ? store.userBySession(id) : null;
}

function page(res: http.ServerResponse, status: number, title: string, body: string, referrerPolicy = "no-referrer") {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;background:#f6f4ef;color:#1d1d1b;margin:0;padding:2rem 1rem}main{max-width:34rem;margin:0 auto;background:#fff;border-radius:12px;padding:1.5rem 1.75rem;box-shadow:0 1px 3px #0002}
h1{font-size:1.35rem;margin:.2rem 0 1rem}ul{padding-left:1.2rem}li{margin:.4rem 0}.hint{color:#5c5a54;font-size:.9rem}.row{display:flex;gap:.75rem;margin-top:1.25rem}
button,a.btn{font:inherit;padding:.55rem 1.1rem;border-radius:8px;border:1px solid #1d1d1b;background:#fff;cursor:pointer;text-decoration:none;color:inherit}button.primary{background:#1d1d1b;color:#fff}code{background:#eee;padding:0 .25rem;border-radius:4px}</style></head>
<body><main>${body}</main></body></html>`;
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-frame-options": "DENY",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    "referrer-policy": referrerPolicy,
    "x-content-type-options": "nosniff",
  });
  res.end(html);
}

function bounce(res: http.ServerResponse, uri: string, params: Record<string, string | null>) {
  const url = new URL(uri);
  for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
  res.writeHead(302, { location: url.toString(), "cache-control": "no-store", "referrer-policy": "no-referrer" });
  res.end();
}

const oauthError = (res: http.ServerResponse, status: number, error: string, description: string) =>
  sendJson(res, status, { error, error_description: description }, status === 401 ? { "www-authenticate": 'Basic realm="kritt"' } : {}, true);

export const SCOPE_TEXT: Record<Scope, string> = {
  "kritt.read": "Read your boards: meeting summaries, notes, the board cards and the CRM update draft.",
  "kritt.write": "Add notes to your boards. Nothing else is changed or deleted.",
};

export function mountOauth(deps: OauthDeps) {
  const { store, oauth, config, privacyVersion } = deps;
  const on = gated(deps.on, config);
  const registrations = new Limiter(60, 3600_000);
  const authorizations = new Limiter(30, 60_000);
  const issuer = (req: http.IncomingMessage) => origin(req, config);

  const preflight: Handler = async (_req, res) => {
    res.writeHead(204, { ...CORS, "access-control-max-age": "600" });
    res.end();
  };
  for (const route of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", `/.well-known/oauth-protected-resource${MCP_CORE_PROFILE.resourcePath}`, "/oauth/register", "/oauth/token", "/oauth/revoke", "/mcp", MCP_CORE_PROFILE.path]) {
    on("OPTIONS", route, preflight);
  }

  // Discovery (RFC 9728 and RFC 8414) --------------------------------------------
  const resourceMeta: Handler = async (req, res) => {
    sendJson(res, 200, {
      resource: resourceUrl(req, config),
      authorization_servers: [issuer(req)],
      scopes_supported: ["kritt.read", "kritt.write"],
      bearer_methods_supported: ["header"],
      resource_name: "Kritt",
    }, {}, true);
  };
  on("GET", "/.well-known/oauth-protected-resource", resourceMeta);
  on("GET", "/.well-known/oauth-protected-resource/mcp", resourceMeta);
  // Core profile: its own resource and only the scopes MCP_CORE_PROFILE names (kritt.read). /mcp's document above is unchanged.
  on("GET", `/.well-known/oauth-protected-resource${MCP_CORE_PROFILE.resourcePath}`, async (req, res) => {
    const base = issuer(req);
    sendJson(res, 200, {
      resource: `${base}${MCP_CORE_PROFILE.resourcePath}`,
      authorization_servers: [base],
      scopes_supported: [...MCP_CORE_PROFILE.scopes],
      bearer_methods_supported: ["header"],
      resource_name: "Kritt (read-only)",
    }, {}, true);
  });
  on("GET", "/.well-known/oauth-authorization-server", async (req, res) => {
    const base = issuer(req);
    sendJson(res, 200, {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      revocation_endpoint: `${base}/oauth/revoke`,
      scopes_supported: ["kritt.read", "kritt.write"],
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    }, {}, true);
  });

  // Dynamic client registration (RFC 7591) ---------------------------------------
  on("POST", "/oauth/register", async (req, res) => {
    const wait = registrations.take(clientIp(req, config));
    if (wait) return sendJson(res, 429, { error: "temporarily_unavailable", error_description: "Too many registrations. Try again later." }, { "retry-after": String(wait) }, true);
    if (config.productionLike && !config.mcpRedirectHosts.length && !config.mcpRedirectUris.length) {
      return sendJson(res, 403, { error: "access_denied", error_description: "Registration is closed: this server has no allowed redirect hosts." }, {}, true);
    }
    let body: Record<string, unknown>;
    try {
      body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
    } catch {
      return sendJson(res, 400, { error: "invalid_client_metadata", error_description: "Body must be JSON." }, {}, true);
    }
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    const checked = uris.map((uri) => validRedirect(uri, config.mcpRedirectHosts, config.mcpRedirectUris));
    if (!uris.length || uris.length > 10 || checked.some((uri) => uri === null)) {
      return sendJson(res, 400, { error: "invalid_redirect_uri", error_description: "redirect_uris must be https (or http on localhost)" + (config.mcpRedirectHosts.length || config.mcpRedirectUris.length ? " on an allowed host or an allowed app address." : ".") }, {}, true);
    }
    const method = typeof body.token_endpoint_auth_method === "string" ? body.token_endpoint_auth_method : "none";
    if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) {
      return sendJson(res, 400, { error: "invalid_client_metadata", error_description: "Unsupported token_endpoint_auth_method." }, {}, true);
    }
    const grants = Array.isArray(body.grant_types) ? body.grant_types : ["authorization_code", "refresh_token"];
    if (grants.some((g) => g !== "authorization_code" && g !== "refresh_token")) {
      return sendJson(res, 400, { error: "invalid_client_metadata", error_description: "Only authorization_code and refresh_token are supported." }, {}, true);
    }
    const name = (typeof body.client_name === "string" ? body.client_name : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80) || "AI assistant";
    const clientSecret = method === "none" ? null : secret(32);
    const client = oauth.registerClient(name, checked as string[], clientSecret);
    sendJson(res, 201, {
      client_id: client.id,
      client_id_issued_at: Math.floor(Date.parse(client.created_at) / 1000),
      client_name: client.name,
      redirect_uris: client.redirect_uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: method,
      scope: "kritt.read kritt.write",
      ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
    }, {}, true);
  });

  // Authorization: validate, park the request, sign in, ask for consent -----------
  on("GET", "/oauth/authorize", async (req, res, url) => {
    const wait = authorizations.take(clientIp(req, config));
    if (wait) {
      res.setHeader("retry-after", String(wait));
      return page(res, 429, "Too many requests", `<h1>Too many connection attempts</h1><p>Wait a minute, then add the connector again.</p>`);
    }
    const q = url.searchParams;
    const client = oauth.client(q.get("client_id") || "");
    const redirectUri = q.get("redirect_uri") || "";
    // Without a trusted client and redirect we must not redirect anywhere.
    if (!client || !client.redirect_uris.includes(redirectUri)) {
      return page(res, 400, "Cannot connect", `<h1>This connection request is not valid</h1><p>The assistant sent an unknown client or redirect address. Go back to the assistant and add the connector again.</p>`);
    }
    const state = q.get("state");
    const fail = (error: string, description: string) => bounce(res, redirectUri, { error, error_description: description, state, iss: issuer(req) });
    if (q.get("response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");
    const challenge = q.get("code_challenge") || "";
    if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
    const parsed = parseScopes(q.get("scope"));
    if (!parsed) return fail("invalid_scope", "Supported scopes: kritt.read, kritt.write.");
    // Two audiences: /mcp (the default, as before) and /mcp/core (the read-only profile). A request that names the core
    // resource gets a core-audience grant limited to the profile's scopes, so it can never carry kritt.write and the
    // consent page never offers it. Any other resource is refused.
    const legacyResource = resourceUrl(req, config);
    const coreResource = `${origin(req, config)}${MCP_CORE_PROFILE.resourcePath}`;
    const asked = (q.get("resource") || "").replace(/\/$/, "");
    if (asked && asked !== legacyResource && asked !== coreResource) return fail("invalid_target", "Unknown resource.");
    const forCore = asked === coreResource;
    const resource = forCore ? coreResource : legacyResource;
    const scopes: Scope[] = forCore ? [...MCP_CORE_PROFILE.scopes] : parsed;
    const id = oauth.createRequest({ client_id: client.id, redirect_uri: redirectUri, challenge, scope: scopes.join(" "), state, resource });
    res.writeHead(302, { location: `/oauth/consent/${id}`, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    res.end();
  });

  const isCoreResource = (resource: string | null | undefined) => typeof resource === "string" && resource.endsWith(MCP_CORE_PROFILE.resourcePath);
  // A held person has no use for the connector, except a configured directory reviewer asking for the read-only core audience (Gate 2).
  const eligible = (user: User, resource?: string | null) =>
    user.status === "active" && user.consent_version === privacyVersion && (!store.spaces.scoped(user.id) || (isCoreResource(resource) && store.spaces.isReviewer(user.id)));

  on("GET", "/oauth/consent/:id", async (req, res, url) => {
    const id = decodeURIComponent(url.pathname.split("/").pop() || "");
    const pending = oauth.request(id);
    if (!pending) return page(res, 400, "Request expired", `<h1>This request has expired</h1><p>Go back to the assistant and add the connector again.</p>`);
    const user = sessionUser(req, store);
    if (!user) {
      if (config.oidc) {
        res.writeHead(302, { location: `/auth/login?next=${encodeURIComponent(`/oauth/consent/${id}`)}`, "cache-control": "no-store" });
        return void res.end();
      }
      return page(res, 401, "Sign in", `<h1>Sign in to Kritt first</h1><p>Open <a href="/">Kritt</a> in this browser, sign in, then reload this page.</p>`);
    }
    if (!eligible(user, pending.resource)) {
      if (isCoreResource(pending.resource)) {
        return page(res, 403, "Kritt access needed", `<h1>Kritt access needed</h1>
<p>The Kritt connector is for existing Kritt customers with an approved account that can connect assistants. Signing in does not grant workspace access.</p>
<p>If you already have access, <a href="/">open Kritt</a>, accept the privacy notice if prompted, then return here and try again.</p>
<p>If you do not have access or your account cannot connect assistants, <a href="https://kritt.example.com/support">contact Kritt support to request access</a>.</p>`);
      }
      return page(res, 403, "Access needed", `<h1>Your Kritt account is not ready</h1><p>Your access must be approved, you must accept the privacy notice, and the connector is for the owner (an account that works inside spaces cannot connect one). <a href="/">Open Kritt</a>, then reload this page.</p>`);
    }
    const client = oauth.client(pending.client_id)!;
    const host = new URL(pending.redirect_uri).host;
    const app = DEFAULT_MCP_REDIRECT_URIS[pending.redirect_uri] ?? host;
    const scopes = parseScopes(pending.scope) ?? ["kritt.read"];
    const salesforce = pending.resource === resourceUrl(req, config) && config.salesforce.writesEnabled && scopes.includes("kritt.write");
    const disclosure = salesforce ? `<input type="hidden" name="sf_consent" value="${oauth.offerSalesforceConsent(id, user.id)}">` : "";
    const writeText = salesforce
      ? "Add notes to your boards. Propose Salesforce activities, tasks and opportunity changes for your approval in Kritt."
      : SCOPE_TEXT["kritt.write"];
    const items = scopes.map((s) => `<li>${esc(s === "kritt.write" ? writeText : SCOPE_TEXT[s])}${s === "kritt.write" ? ` <label class="hint"><input type="checkbox" name="write" value="1"> Allow</label>` : ""}</li>`).join("");
    page(
      res,
      200,
      "Connect Kritt",
      `<h1>Allow <em>${esc(app)}</em> to read your Kritt boards?</h1>
<p>Signed in as ${esc(user.email)}. After you allow this, the app that returns to <code>${esc(pending.redirect_uri.length > 80 ? host : pending.redirect_uri)}</code> can:</p>
<form method="post" action="/oauth/consent/${esc(id)}">${disclosure}<ul>${items}</ul>
<p class="hint">The app says it is "${esc(client.name)}". Kritt has not verified that name; only the address above is checked.</p>
<p class="hint">It cannot read transcripts unless you switch that on at your Kritt account page. ${salesforce ? "Only you can approve a Salesforce write in Account." : "It never changes a CRM through Kritt."} You can disconnect at any time on the same page.</p>
<p class="hint">If you connect Kritt to an AI assistant (for example Claude or ChatGPT), the data you let it read is sent to that assistant's provider under your account with them.</p>
<div class="row"><button class="primary" type="submit" name="decision" value="allow">Allow</button><button type="submit" name="decision" value="deny">Deny</button></div></form>`,
      // A browser sends "Origin: null" on a form POST from a page served with no-referrer, which the same-origin write guard
      // refuses. "same-origin" lets this page's own POST carry its real Origin and still sends no Referer to any other site.
      "same-origin",
    );
  });

  on("POST", "/oauth/consent/:id", async (req, res, url) => {
    const id = decodeURIComponent(url.pathname.split("/").pop() || "");
    const pending = oauth.request(id);
    if (!pending) return page(res, 400, "Request expired", `<h1>This request has expired</h1><p>Go back to the assistant and add the connector again.</p>`);
    const user = sessionUser(req, store);
    if (!user || !eligible(user, pending.resource)) return page(res, 403, "Not allowed", `<h1>Not allowed</h1><p>Sign in with an approved Kritt account that has accepted the privacy notice.</p>`);
    const form = new URLSearchParams(await readBody(req));
    const consent = oauth.consumeRequest(id, user.id, form.get("sf_consent"));
    if (!consent) return page(res, 400, "Request expired", `<h1>This request has expired</h1><p>Go back to the assistant and add the connector again.</p>`);
    const iss = issuer(req);
    if (form.get("decision") !== "allow") return bounce(res, pending.redirect_uri, { error: "access_denied", error_description: "The user denied the request.", state: pending.state, iss });
    const scopes = (parseScopes(pending.scope) ?? ["kritt.read"]).filter((s) => s !== "kritt.write" || form.get("write") === "1");
    const salesforce = consent.salesforceOffered && pending.resource === resourceUrl(req, config) && config.salesforce.writesEnabled && scopes.includes("kritt.write");
    const code = oauth.createCode({
      client_id: pending.client_id, user_id: user.id, redirect_uri: pending.redirect_uri, challenge: pending.challenge,
      scope: scopes.join(" "), resource: pending.resource, sf_consent_version: salesforce ? SF_CONSENT_VERSION : 0,
    });
    bounce(res, pending.redirect_uri, { code, state: pending.state, iss });
  });

  // Token endpoint -----------------------------------------------------------------
  /** Client authentication: secret clients must present it (post or basic); public clients are identified by client_id. */
  function authenticate(req: http.IncomingMessage, form: URLSearchParams) {
    let id = form.get("client_id") || "";
    let presented = form.get("client_secret") || "";
    const basic = /^Basic (.+)$/i.exec(String(req.headers.authorization || ""));
    if (basic) {
      try {
        const [user, ...rest] = Buffer.from(basic[1], "base64").toString("utf8").split(":");
        id = decodeURIComponent(user);
        presented = decodeURIComponent(rest.join(":"));
      } catch {
        return null; // malformed percent-encoding: the client is not authenticated
      }
    }
    const client = id ? oauth.client(id) : null;
    if (!client) return null;
    if (client.secret_hash) {
      const actual = createHash("sha256").update(presented).digest();
      const expected = Buffer.from(client.secret_hash, "hex");
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    }
    return client;
  }

  on("POST", "/oauth/token", async (req, res) => {
    const raw = await readBody(req);
    let form: URLSearchParams;
    if (String(req.headers["content-type"] || "").includes("json")) {
      try {
        const obj = JSON.parse(raw || "{}") as Record<string, unknown>;
        form = new URLSearchParams(Object.entries(obj).map(([k, v]) => [k, String(v)]));
      } catch {
        return oauthError(res, 400, "invalid_request", "Body must be form-encoded.");
      }
    } else form = new URLSearchParams(raw);
    const client = authenticate(req, form);
    if (!client) return oauthError(res, 401, "invalid_client", "Unknown client or wrong secret.");
    const grantType = form.get("grant_type");

    if (grantType === "authorization_code") {
      const row = oauth.redeemCode(form.get("code") || "");
      if (!row || row.client_id !== client.id || row.redirect_uri !== (form.get("redirect_uri") || "")) return oauthError(res, 400, "invalid_grant", "The code is invalid or expired.");
      if (!pkceMatches(form.get("code_verifier") || "", row.challenge)) return oauthError(res, 400, "invalid_grant", "PKCE verification failed.");
      const asked = form.get("resource");
      if (asked && asked.replace(/\/$/, "") !== row.resource) return oauthError(res, 400, "invalid_target", "Unknown resource.");
      const user = store.userById(row.user_id);
      if (!user || !eligible(user, row.resource)) return oauthError(res, 400, "invalid_grant", "The account no longer has access.");
      const grant = oauth.createGrant(row);
      oauth.linkCodeGrant(form.get("code") || "", grant);
      return sendJson(res, 200, { token_type: "Bearer", ...oauth.issueTokens(grant, row.scope) }, {}, true);
    }

    if (grantType === "refresh_token") {
      const rotated = oauth.rotateRefresh(form.get("refresh_token") || "");
      const grant = rotated ? oauth.grant(rotated.grantId) : undefined;
      if (!grant || grant.client_id !== client.id) return oauthError(res, 400, "invalid_grant", "The refresh token is invalid or expired.");
      const user = store.userById(grant.user_id);
      if (!user || !eligible(user, grant.resource)) return oauthError(res, 400, "invalid_grant", "The account no longer has access.");
      return sendJson(res, 200, { token_type: "Bearer", ...oauth.issueTokens(grant.id, grant.scope) }, {}, true);
    }
    oauthError(res, 400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  });

  // Revocation (RFC 7009): always 200, so the endpoint does not reveal which tokens exist.
  on("POST", "/oauth/revoke", async (req, res) => {
    const form = new URLSearchParams(await readBody(req));
    const client = authenticate(req, form);
    if (!client) return oauthError(res, 401, "invalid_client", "Unknown client or wrong secret.");
    const token = form.get("token");
    if (token) oauth.revokeByToken(token, client.id);
    sendJson(res, 200, {}, {}, true);
  });
}
