// Salesforce connector (read-only by default): which settings it reads, and when it is on.
// On only when KRITT_SF_ENABLED=1 with an External Client App key and secret, at least one allowed org id, KRITT_PUBLIC_URL
// (the callback is its origin + /salesforce/callback) and KRITT_SECRETS_KEY (it encrypts the stored refresh tokens). Secret values are never logged.

export const SF_CALLBACK_PATH = "/salesforce/callback";
export const SF_SCOPE = "api refresh_token";
export const DEFAULT_SF_LOGIN_URL = "https://login.salesforce.com";
export const DEFAULT_SF_API_VERSION = "v65.0";

export type SalesforceConfig = {
  enabled: boolean;
  /** A second opt-in. Only a person in Kritt can approve a proposed change. */
  writesEnabled: boolean;
  /** Why the connector is off when KRITT_SF_ENABLED=1 was asked for (no secret text). Empty when on or not asked for. */
  offReason: string;
  clientId: string;
  clientSecret: string;
  /** Allowed Salesforce organisation ids, as 15-character prefixes (an 18-character id matches its 15-character form). */
  orgIds: readonly string[];
  /** The OAuth host: login.salesforce.com, test.salesforce.com or a My Domain host. https, origin only. */
  loginUrl: string;
  /** REST version, for example v65.0. */
  apiVersion: string;
  /** sf_* tool calls per person per minute (Salesforce meters the org's API calls). KRITT_SF_CALLS_PER_MIN, 8 by default, 1..600. */
  callsPerMinute: number;
};

export const sfOrigin = (s: string): boolean => {
  try {
    const u = new URL(s);
    return u.protocol === "https:" && u.origin === s && u.port === "" && (u.hostname === "login.salesforce.com" || u.hostname === "test.salesforce.com" || u.hostname.endsWith(".my.salesforce.com"));
  } catch {
    return false;
  }
};
export const isInstanceOrigin = (s: string): boolean => sfOrigin(s) && new URL(s).hostname.endsWith(".my.salesforce.com");
const ORG = /^00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

export function salesforceFrom(env: NodeJS.ProcessEnv, ctx: { publicUrl: string; secretsKey: Buffer | null }): SalesforceConfig {
  const asked = (env.KRITT_SF_ENABLED || "").trim() === "1";
  const clientId = (env.KRITT_SF_CLIENT_ID || "").trim();
  // The public app ID pins stored grants. Confirmed merges still need it to revoke a source grant while the connector is off.
  const validClientId = clientId.length > 0 && clientId.length <= 200 && !/\s/.test(clientId);
  const clientSecret = (env.KRITT_SF_CLIENT_SECRET || "").trim();
  const orgs = (env.KRITT_SF_ORG_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const loginUrl = (env.KRITT_SF_LOGIN_URL || DEFAULT_SF_LOGIN_URL).trim().replace(/\/$/, "");
  const apiVersion = (env.KRITT_SF_API_VERSION || DEFAULT_SF_API_VERSION).trim();
  let offReason = "";
  if (asked) {
    if (!validClientId) offReason = "KRITT_SF_CLIENT_ID is missing";
    else if (!clientSecret || clientSecret.length > 200) offReason = "KRITT_SF_CLIENT_SECRET is missing";
    else if (!orgs.length || orgs.length > 20 || orgs.some((o) => !ORG.test(o))) offReason = "KRITT_SF_ORG_IDS must list one or more Salesforce org ids (00D...)";
    else if (!sfOrigin(loginUrl)) offReason = "KRITT_SF_LOGIN_URL must be https://login.salesforce.com, https://test.salesforce.com or an https My Domain origin";
    else if (!/^v\d{2,3}\.0$/.test(apiVersion)) offReason = "KRITT_SF_API_VERSION must look like v65.0";
    else if (!/^(https:\/\/[^/]+|http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?)$/.test(ctx.publicUrl)) offReason = "KRITT_PUBLIC_URL must be an https origin (it is the callback origin)";
    else if (!ctx.secretsKey) offReason = "KRITT_SECRETS_KEY is not set (it encrypts the stored Salesforce tokens)";
  }
  const enabled = asked && offReason === "";
  return { enabled, writesEnabled: enabled && env.KRITT_SF_WRITES_ENABLED === "1", offReason, clientId: validClientId ? clientId : "", clientSecret: enabled ? clientSecret : "", orgIds: enabled ? [...new Set(orgs.map((o) => o.slice(0, 15)))] : [], loginUrl, apiVersion, callsPerMinute: Math.min(600, Math.max(1, Math.floor(Number(env.KRITT_SF_CALLS_PER_MIN)) || 8)) };
}
