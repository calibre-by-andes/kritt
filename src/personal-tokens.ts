// (hardening): parse the personal-token switch fail-closed, and log a refusal
// by token id, label and route only. Never log a token value, Authorization header, or URL query.

export type PersonalTokensMode = "allow" | "refuse";

const SOCKET_REFUSAL = "sign in required";

/** Generic close reason for a live socket that is refused (unknown token or a retired personal token). */
export const PERSONAL_TOKEN_SOCKET_REFUSAL = SOCKET_REFUSAL;

/**
 * KRITT_PERSONAL_TOKENS: unset or empty keeps today's "allow" behaviour (so a first deploy with the
 * switch unset does not change anything). "allow" and "refuse" are the only recognised values.
 * Any other value (a typo included) is treated as "refuse".
 */
export function parsePersonalTokens(value: string | undefined): PersonalTokensMode {
  const raw = (value ?? "").trim().toLowerCase();
  if (raw === "" || raw === "allow") return "allow";
  if (raw === "refuse") return "refuse";
  return "refuse";
}

export function requestRoute(req: { method?: string; url?: string }): string {
  const path = String(req.url || "/").split("?")[0] || "/";
  return `${String(req.method || "GET").toUpperCase()} ${path}`;
}

function safeLabel(label: string): string {
  return label.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

/** Log a refused personal token. Fields are id, label and route only. Never the token value. */
export function logPersonalTokenRefusal(info: { id: string; label: string; route: string }): void {
  console.warn(JSON.stringify({
    event: "personal_token_refused",
    id: info.id,
    label: safeLabel(info.label),
    route: info.route,
  }));
}
