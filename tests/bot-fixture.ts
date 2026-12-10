// Shared setup for the bot, mandate and rota tests: one app with two Twenty stubs, an owner, a second seller, and helpers that
// call the API either with a browser cookie or with a bot token.
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { legacyUsers } from "./legacy-users.ts";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };

export async function setup(opts: { /** Make users legacy seats (the pre-spaces world). Default true; space-wall turns it off to test the held default. */ legacy?: boolean; localOnly?: boolean; now?: () => number; mcp?: boolean; /** Extra environment for this app (config). */ env?: Record<string, string>; /** Extra createApp overrides, for example personSources. */ overrides?: Record<string, unknown> } = {}) {
  const summit = await startStub("summit-key", "summit");
  const harbor = await startStub("harbor-key", "harbor");
  const db = path.join(mkdtempSync(path.join(tmpdir(), "kritt-bots-")), "t.sqlite");
  const env = {
    ...(opts.localOnly?{}:process.env), KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
    KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
    KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
  };
  // /mcp needs KRITT_PUBLIC_URL, so find a free port first and put it in the public URL.
  const port = opts.mcp ? await new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); }) : 0;
  Object.assign(env, opts.env ?? {});
  if (opts.mcp) Object.assign(env, { KRITT_PUBLIC_URL: `http://127.0.0.1:${port}`, KRITT_MCP_REDIRECT_HOSTS: "" });
  const extra = { ...(opts.now ? { now: opts.now } : {}), ...(opts.overrides ?? {}) };
  const app = createApp(loadConfig(env), Object.keys(extra).length ? (extra as never) : undefined);
  if (opts.legacy !== false) legacyUsers(app.store);
  const base = `http://127.0.0.1:${await app.listen(port,opts.localOnly?"127.0.0.1":undefined)}`;
  const close = async () => { await app.close(); await summit.close(); await harbor.close(); };

  async function signUp(email: string) {
    // The form refuses a configured owner address (the server's bootstrap owns it), so an owner in a test is made through the store.
    if (loadConfig(env).ownerEmails.includes(email.toLowerCase()) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
    await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
    const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
    await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
    return cookie;
  }
  /** One call, with a cookie ("kritt_session=...") or a bot token ("kritt_..."). */
  async function call(who: string, p: string, method = "GET", body?: unknown, raw?: { headers?: Record<string, string>; bytes?: Buffer }) {
    const auth: Record<string, string> = who.startsWith("kritt_session=") ? { cookie: who } : who ? { authorization: `Bearer ${who}` } : {};
    const send = () => fetch(base + p, { method, headers: { ...auth, ...(body !== undefined ? json : {}), ...(raw?.headers ?? {}) }, body: raw?.bytes ? new Uint8Array(raw.bytes) : body !== undefined ? JSON.stringify(body) : undefined });
    // A keep-alive socket the server closed while the test was busy is reset on first use: send once more on a fresh one.
    const r = await send().catch(() => send());
    const text = await r.text();
    try { return { status: r.status, json: JSON.parse(text) as any, text }; } catch { return { status: r.status, json: text as any, text }; }
  }
  /** A bot for this person (by cookie) with one token. */
  async function makeBot(cookie: string, name: string) {
    const bot = (await call(cookie, "/api/bots", "POST", { name })).json;
    const tok = (await call(cookie, `/api/bots/${bot.id}/tokens`, "POST", {})).json;
    return { id: bot.id as string, name, token: tok.token as string, token_id: tok.id as string };
  }
  const company = { id: randomUUID(), name: "Northwind" };
  summit.data.companies.push({ id: company.id, name: company.name, domainName: { primaryLinkUrl: "northwind.example" } });
  harbor.data.companies.push({ id: randomUUID(), name: "Harbor Co", domainName: { primaryLinkUrl: "harbor.example" } });
  const addDeal = (ws: "summit" | "harbor", name: string, stage = "NEW") => {
    const id = randomUUID();
    (ws === "summit" ? summit : harbor).data.opportunities.push({ id, name, stage, amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: ws === "summit" ? company.id : null, pointOfContactId: null, ownerId: null });
    return id;
  };
  const changes = (where = "1=1", ...args: unknown[]) => app.store.prepare(`SELECT * FROM change_log WHERE ${where} ORDER BY rowid`).all(...(args as never[])) as any[];
  return { app, store: app.store, base, summit, harbor, signUp, call, makeBot, addDeal, company, changes, close };
}
