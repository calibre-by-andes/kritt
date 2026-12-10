import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";

const dir = mkdtempSync(path.join(tmpdir(), "kritt-closed-"));
const env = {
  ...process.env,
  KRITT_DB: path.join(dir, "kritt.sqlite"),
  KRITT_SEED_DEMO: "0",
  KRITT_FORCE_MOCK: "1",
  KRITT_REGISTRATION: "closed",
  KRITT_PASSWORD_LOGIN: "1",
  KRITT_OWNER_EMAIL: "Owner@Example.com",
  KRITT_OWNER_PASSWORD: "first-owner-password",
  KRITT_AUDIO_DIR: "",
  KRITT_SQLITE_JOURNAL: "DELETE",
};

async function post(base: string, pathname: string, body: unknown) {
  const res = await fetch(`${base}${pathname}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, cookie: res.headers.get("set-cookie") || "", json: await res.json() };
}

test("closed registration, bootstrap owner, password reset from config", async () => {
  const config = loadConfig(env);
  assert.equal(config.audioDir, path.join(dir, "audio"));
  assert.equal(config.sqliteJournal, "DELETE");
  let app = createApp(config);
  let base = `http://127.0.0.1:${await app.listen(0)}`;
  const reg = await post(base, "/api/auth/register", { email: "stranger@example.com", password: "long-password" });
  assert.equal(reg.status, 403);
  const me = await (await fetch(`${base}/api/auth/me`)).json();
  assert.equal(me.adapters.registration, "closed");
  const login = await post(base, "/api/auth/login", { email: "owner@example.com", password: "first-owner-password" });
  assert.equal(login.status, 200);
  const stranger = await post(base, "/api/auth/login", { email: "stranger@example.com", password: "long-password" });
  assert.equal(stranger.status, 401);
  await app.close();
  assert.ok(!existsSync(path.join(dir, "kritt.sqlite-wal")));

  app = createApp(loadConfig({ ...env, KRITT_OWNER_PASSWORD: "second-owner-password" }));
  base = `http://127.0.0.1:${await app.listen(0)}`;
  assert.equal((await post(base, "/api/auth/login", { email: "owner@example.com", password: "first-owner-password" })).status, 401);
  assert.equal((await post(base, "/api/auth/login", { email: "owner@example.com", password: "second-owner-password" })).status, 200);
  await app.close();
});
