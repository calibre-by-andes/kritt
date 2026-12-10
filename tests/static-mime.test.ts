import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";

const dbPath = path.join(mkdtempSync(path.join(tmpdir(), "kritt-")), "kritt.sqlite");
const app = createApp(
  loadConfig({
    ...process.env,
    KRITT_DB: dbPath,
    KRITT_SEED_DEMO: "0",
    KRITT_FORCE_MOCK: "1",
    KRITT_PASSWORD_LOGIN: "1",
    KRITT_REGISTRATION: "open",
    ANTHROPIC_API_KEY: "",
    ELEVENLABS_API_KEY: "",
  }),
);
const base = `http://127.0.0.1:${await app.listen(0)}`;

test.after(async () => {
  await app.close();
});

test("icon files are served with their image and manifest Content-Type", async () => {
  const expected: Record<string, string> = {
    "/icon-512.png": "image/png",
    "/icon-192.png": "image/png",
    "/favicon-32.png": "image/png",
    "/apple-touch-icon.png": "image/png",
    "/favicon.ico": "image/x-icon",
    "/icon.svg": "image/svg+xml",
    "/manifest.webmanifest": "application/manifest+json",
  };
  for (const [pathname, type] of Object.entries(expected)) {
    const res = await fetch(`${base}${pathname}`);
    assert.equal(res.status, 200, pathname);
    assert.equal(res.headers.get("content-type"), type, pathname);
    await res.arrayBuffer();
  }
});