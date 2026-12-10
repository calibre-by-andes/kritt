// OIDC identity sign-in: OpenID Connect authorization code flow with PKCE (S256), run on the server.
// Confidential client: the secret is sent with client_secret_post when KRITT_OIDC_CLIENT_SECRET is set.
// The ID token is verified here (RS256 against the issuer JWKS; iss, aud, azp, exp, iat, nonce, email_verified).
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";

export type OidcSettings = { issuer: string; clientId: string; clientSecret: string; redirectUri: string };
export type FlowState = { state: string; nonce: string; verifier: string; next: string; createdAt: number };
export type Metadata = { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string };
export type Identity = { sub: string; email: string; name: string };

export const FLOW_COOKIE = "kritt_oidc";
export const FLOW_MAX_AGE_S = 600;

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function safeNext(value: string | null | undefined): string {
  return value && /^\/[A-Za-z0-9/_#-]*$/.test(value) && !value.startsWith("//") ? value : "/";
}

export function newFlow(next: string, now = Date.now()): FlowState {
  return { state: randomToken(), nonce: randomToken(), verifier: randomToken(48), next: safeNext(next), createdAt: now };
}

export function encodeFlow(flow: FlowState): string {
  return Buffer.from(JSON.stringify(flow)).toString("base64url");
}

export function decodeFlow(value: string | null | undefined, now = Date.now()): FlowState | null {
  if (!value) return null;
  try {
    const flow = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as FlowState;
    if (typeof flow.state !== "string" || typeof flow.nonce !== "string" || typeof flow.verifier !== "string") return null;
    if (typeof flow.createdAt !== "number" || now - flow.createdAt > FLOW_MAX_AGE_S * 1000 || flow.createdAt > now + 60_000) return null;
    return { ...flow, next: safeNext(flow.next) };
  } catch {
    return null;
  }
}

export function sameValue(a: string, b: string): boolean {
  const left = Buffer.from(a || "");
  const right = Buffer.from(b || "");
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

type Fetcher = typeof fetch;
const metaCache = new Map<string, { at: number; meta: Metadata }>();
const jwksCache = new Map<string, { at: number; keys: Record<string, unknown>[] }>();

export function resetOidcCache() {
  metaCache.clear();
  jwksCache.clear();
}

export async function metadata(settings: OidcSettings, fetcher: Fetcher = fetch): Promise<Metadata> {
  const hit = metaCache.get(settings.issuer);
  if (hit && Date.now() - hit.at < 600_000) return hit.meta;
  const base = settings.issuer.endsWith("/") ? settings.issuer : `${settings.issuer}/`;
  const res = await fetcher(`${base}.well-known/openid-configuration`, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error("identity metadata unavailable");
  const meta = (await res.json()) as Metadata;
  if (meta.issuer !== settings.issuer) throw new Error("identity metadata issuer mismatch");
  const origin = new URL(settings.issuer).origin;
  for (const url of [meta.authorization_endpoint, meta.token_endpoint, meta.jwks_uri]) {
    if (typeof url !== "string" || new URL(url).origin !== origin) throw new Error("identity endpoint mismatch");
  }
  metaCache.set(settings.issuer, { at: Date.now(), meta });
  return meta;
}

export function authorizeUrl(meta: Metadata, settings: OidcSettings, flow: FlowState): string {
  const url = new URL(meta.authorization_endpoint);
  url.search = new URLSearchParams({
    client_id: settings.clientId,
    redirect_uri: settings.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: pkceChallenge(flow.verifier),
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

export async function exchangeCode(meta: Metadata, settings: OidcSettings, code: string, flow: FlowState, fetcher: Fetcher = fetch): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: settings.redirectUri,
    client_id: settings.clientId,
    code_verifier: flow.verifier,
  });
  if (settings.clientSecret) body.set("client_secret", settings.clientSecret);
  const res = await fetcher(meta.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: body.toString(),
  });
  const data = (await res.json().catch(() => ({}))) as { id_token?: string };
  if (!res.ok || typeof data.id_token !== "string") throw new Error("code exchange failed");
  return data.id_token;
}

async function signingKey(meta: Metadata, kid: string | undefined, fetcher: Fetcher, refresh = false) {
  let hit = jwksCache.get(meta.jwks_uri);
  if (!hit || refresh || Date.now() - hit.at > 600_000) {
    const res = await fetcher(meta.jwks_uri, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error("identity keys unavailable");
    const keys = ((await res.json()) as { keys?: Record<string, unknown>[] }).keys ?? [];
    hit = { at: Date.now(), keys };
    jwksCache.set(meta.jwks_uri, hit);
  }
  return hit.keys.find((key) => key.kty === "RSA" && (!kid || key.kid === kid) && (!key.use || key.use === "sig"));
}

export async function verifyIdToken(
  idToken: string,
  meta: Metadata,
  settings: OidcSettings,
  nonce: string,
  fetcher: Fetcher = fetch,
  now = Date.now(),
): Promise<Identity> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("malformed id token");
  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as { alg?: string; kid?: string };
  if (header.alg !== "RS256") throw new Error("unexpected id token algorithm");
  let jwk = await signingKey(meta, header.kid, fetcher);
  if (!jwk) jwk = await signingKey(meta, header.kid, fetcher, true);
  if (!jwk) throw new Error("unknown id token key");
  const key = createPublicKey({ key: jwk as never, format: "jwk" });
  const ok = verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"));
  if (!ok) throw new Error("bad id token signature");
  const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
  const seconds = Math.floor(now / 1000);
  if (claims.iss !== settings.issuer) throw new Error("id token issuer mismatch");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(settings.clientId)) throw new Error("id token audience mismatch");
  if (aud.length > 1 && claims.azp !== settings.clientId) throw new Error("id token azp mismatch");
  if (claims.azp !== undefined && claims.azp !== settings.clientId) throw new Error("id token azp mismatch");
  if (typeof claims.exp !== "number" || claims.exp < seconds - 60) throw new Error("id token expired");
  if (typeof claims.iat !== "number" || claims.iat > seconds + 120) throw new Error("id token from the future");
  if (typeof claims.nonce !== "string" || !sameValue(claims.nonce, nonce)) throw new Error("id token nonce mismatch");
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("id token has no subject");
  if (typeof claims.email !== "string" || !claims.email.includes("@")) throw new Error("id token has no email");
  if (claims.email_verified !== true) throw new Error("email is not verified");
  const name = typeof claims.name === "string" ? claims.name : "";
  return { sub: claims.sub, email: claims.email.toLowerCase(), name };
}
