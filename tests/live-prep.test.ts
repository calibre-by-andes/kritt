// Start meeting, Simulate with no prep: people named in the business case and in Twenty are enough to play; a prep dossier added from
// the case links to this deal and lets Simulate start; the dialog shows its message once and keeps Start off while it applies.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { evidenceSource, normalizeBusinessCase } from "../src/business-case-model.ts";
import { loadConfig } from "../src/config.ts";
import { MISSING, modelFromBusinessCase, namedInCase } from "../src/live-persona.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { startState } from "../web/case-start-model.js";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const summit = await startStub("summit-key", "summit");
const harbor = await startStub("harbor-key", "harbor");
const env = (db: string) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
});
const mock = { async create() { throw new Error("no model call expected"); } };
const app = createApp(loadConfig(env(path.join(mkdtempSync(path.join(tmpdir(), "kritt-lp-")), "t.sqlite"))), { askClient: mock as never });
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await summit.close(); await harbor.close(); });
const store = app.store;

async function signUp(email: string) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, p: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
  const raw = body instanceof Uint8Array;
  const r = await fetch(base + p, { method, headers: { cookie, ...(body && !raw ? json : {}), ...headers }, body: body ? (raw ? Buffer.from(body as Uint8Array) : JSON.stringify(body)) : undefined });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, json: parsed };
}
const seller = await signUp("seller@example.com");
const sellerId = store.userByEmail("seller@example.com")!.id;
const co = randomUUID();
summit.data.companies.push({ id: co, name: "Telvik", domainName: { primaryLinkUrl: "telvik.no" } });
const deal = (name: string, companyId: string | null = co) => {
  const id = randomUUID();
  summit.data.opportunities.push({ id, name, stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId, pointOfContactId: null, ownerId: null });
  return id;
};
const PREP = (): any => ({ prep_case_id: "p1", quote: "" });
const noPeople = (tackle = true) => {
  const bc = normalizeBusinessCase(
    { corporate_objective: { text: "Secure the network", status: "hypothesis", sources: [PREP()] }, scores: { fit: 1, value: 1, power: 1, plan: 1 }, tackle_next: [] },
    { evidence: new Map([["p1", evidenceSource("prep", "Prep", "2026-10-01", ["x"])]]) },
  );
  bc.tackle_next = tackle ? [{ id: "tn1", level: "corporate_objective", item_id: "", text: "The corporate objective is still our hypothesis. Ask Petter Hereng (CIO), or find the annual report.", question: "What matters most?" }, ...bc.tackle_next.slice(0, 2)] : [];
  return bc;
};
const save = (id: string, title: string, tackle = true, companyId: string | null = co) => {
  const row = store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: id, company_id: companyId, title })!.row;
  store.dealCases.save(row.id, noPeople(tackle), "user");
  return row;
};
const opts = async (id: string) => (await call(seller, `/api/deal-cases/summit/${id}/live/options`)).json;

test("people named in open items are found, with their title", () => {
  const bc = noPeople();
  assert.deepEqual(namedInCase(bc).map((n) => [n.name, n.title]), [["Petter Hereng", "CIO"]]);
  assert.deepEqual(modelFromBusinessCase(bc, "Telvik", [{ name: "Kari Nord", title: "CISO" }]).stakeholders.map((s) => s.name), ["Petter Hereng", "Kari Nord"]);
});

test("persona fallback: a person named in the business case's items is enough to play", async () => {
  const D = deal("Telvik Norway CISO Security Seat");
  save(D, "Telvik Norway CISO Security Seat");
  const o = await opts(D);
  assert.equal(o.sim.ready, true);
  assert.equal(o.sim.source, "business_case");
  assert.deepEqual(o.sim.stakeholders.map((s: any) => s.name), ["Petter Hereng"]);
});

test("persona fallback: people at the deal's company in Twenty are used when the case names nobody", async () => {
  const D = deal("Telvik second seat");
  save(D, "Telvik second seat", false);
  assert.equal((await opts(D)).sim.ready, false, "no Twenty people yet: the empty message applies");
  summit.data.people.push({ id: randomUUID(), name: { firstName: "Ida", lastName: "Vik" }, jobTitle: "Head of Security", companyId: co, emails: { primaryEmail: "" } });
  const o = await opts(D);
  assert.equal(o.sim.ready, true);
  assert.deepEqual(o.sim.stakeholders.map((s: any) => [s.name, s.role]), [["Ida Vik", "Head of Security"]]);
});

test("empty everywhere: the message, with the dossier offered", async () => {
  const lonely = randomUUID();
  summit.data.companies.push({ id: lonely, name: "Lonely", domainName: { primaryLinkUrl: "l.no" } });
  const D = deal("Nobody known", lonely);
  save(D, "Nobody known", false, lonely);
  const sim = (await opts(D)).sim;
  assert.deepEqual([sim.ready, sim.missing, sim.needs_dossier], [false, MISSING, true]);
  assert.match(MISSING, /Add a prep dossier/);
});

test("the dialog shows the message once and keeps Start off while it applies", () => {
  const missing = { sim: { ready: false, missing: MISSING, needs_dossier: true } };
  assert.deepEqual(startState(missing, "sim", 0), { message: MISSING, canStart: false, dossier: true });
  assert.deepEqual(startState(missing, "real", 0), { message: "", canStart: true, dossier: false }, "a real meeting never needs a persona");
  const ready = { sim: { ready: true, max_panel: 3 } };
  assert.equal(startState(ready, "sim", 0).canStart, false, "nobody picked");
  assert.equal(startState(ready, "sim", 1).canStart, true);
  assert.equal(startState(ready, "sim", 4).canStart, false);
  assert.equal(startState(ready, "sim", 1).message, "");
  assert.equal(startState(null, "sim", 1).canStart, false, "not loaded yet");
});

test("a dossier added from the case becomes a prep case on this deal only, and the dialog can find it again", async () => {
  const D = deal("Dossier deal");
  const row = store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: D, company_id: co, title: "Dossier deal" })!.row;
  // The same calls the dialog makes: create linked to the deal, add a file and notes, build.
  const made = await call(seller, "/api/cases", "POST", { workspace: "summit", opportunity_id: D });
  assert.equal(made.status, 201);
  const id = made.json.case.id;
  assert.equal(made.json.case.workspace, "summit");
  assert.equal(made.json.case.opportunity_id, D);
  const file = new TextEncoder().encode("Stakeholders: Petter Hereng, CIO, decides. Anna Dal, CISO, sponsor.");
  assert.equal((await call(seller, `/api/cases/${id}/files`, "POST", file, { "x-filename": "brief.md", "content-type": "application/octet-stream" })).status, 201);
  assert.equal((await call(seller, `/api/cases/${id}/notes`, "POST", { title: "Pasted notes", text: "Anna Dal worries about vendor lock-in." })).status, 201);
  assert.equal((await call(seller, `/api/cases/${id}/build`, "POST", {})).status, 200);
  assert.deepEqual(store.cases.list(sellerId, { workspace: "summit", opportunity_id: D }).map((c) => c.id), [id]);
  assert.equal(store.cases.list(sellerId, { workspace: "harbor", opportunity_id: D }).length, 0, "not in the other workspace");
  assert.equal((await call(seller, `/api/cases?ws=summit&deal=${D}`)).json.cases[0].id, id, "a retry adds to this case");
  store.dealCases.linkPrepCases(row);
  assert.ok((await call(seller, `/api/deal-cases/summit/${D}`)).json.prep_cases.some((p: any) => p.id === id), "the Case page lists it");
  assert.ok((await opts(D)).sim.ready, "Simulate can start from the dossier, the case or Twenty");
});
