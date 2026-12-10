import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export function nid(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString("base64url")}`;
}

export function secret(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

export function checkPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const actual = scryptSync(password, salt, 32);
  const expected = Buffer.from(hash, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** The one way two email addresses are compared for invites and members: NFKC, trimmed, lower case. */
export const normEmail = (email: string): string => String(email ?? "").normalize("NFKC").trim().toLowerCase();
