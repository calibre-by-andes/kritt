// Sealed secrets at rest: AES-256-GCM under KRITT_SECRETS_KEY (32 bytes as base64, read in src/config.ts).
// Stored as "v1:<iv>:<tag>:<ciphertext>", each part base64url, with a fresh random IV per value.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** The 32-byte key from its base64 text, or null when it is unset or not 32 bytes. */
export function secretsKeyFrom(raw: string | undefined): Buffer | null {
  const text = (raw || "").trim();
  if (!text) return null;
  const key = Buffer.from(text, "base64");
  return key.length === 32 ? key : null;
}

/** Seals one value. `aad` (optional) binds the value to its owner: it must match on open. */
export function sealSecret(plain: string, key: Buffer, aad?: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  if (aad !== undefined) cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(":");
}

/** The plain value, or null when the key or the aad is wrong or the value was changed (GCM authenticates it). */
export function openSecret(sealed: string, key: Buffer, aad?: string): string | null {
  const [v, iv, tag, body] = sealed.split(":");
  if (v !== "v1" || !iv || !tag || !body) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    if (aad !== undefined) decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
