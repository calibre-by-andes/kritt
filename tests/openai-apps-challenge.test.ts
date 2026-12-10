import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";

const CHALLENGE = "RGlYq29_yUFN6CqiLlUWvB2oytUM3NJdLTpgCefO-f0";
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

test("the OpenAI Apps challenge is served as plain text without a session", async () => {
  const res = await fetch(`${base}/.well-known/openai-apps-challenge`);
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("content-type")?.startsWith("text/plain"));
  const body = await res.text();
  assert.equal(body, CHALLENGE);
  assert.equal(body.length, 43);
});

test("HEAD on the OpenAI Apps challenge answers 200 with no body", async () => {
  const res = await fetch(`${base}/.well-known/openai-apps-challenge`, { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("content-type")?.startsWith("text/plain"));
  assert.equal(res.headers.get("content-length"), "43");
});
