// Production import of earlier recorded calls: intake without a deal, API-token sign-in, and registering a note that already exists in
// Twenty as a board's own note so the deal board counts the call once. Registering writes nothing to Twenty.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-adopt-")), name);
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const app = createApp(loadConfig({
  ...process.env, KRITT_DB: tmp("a.sqlite"), KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
}));
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await harbor.close(); await summit.close(); });

async function signUp(email: string) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: "Sam Seller", password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(auth: Record<string, string>, p: string, method = "GET", body?: unknown) {
  const r = await fetch(base + p, { method, headers: { ...auth, ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}
async function waitFor(auth: Record<string, string>, jobId: string) {
  for (let i = 0; i < 100; i++) {
    const j = (await call(auth, `/api/intake/jobs/${jobId}`)).json;
    if (j.status !== "running") return j;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the intake job did not finish");
}

const cookie = await signUp("adopt-seller@example.com");
const tokenOut = (await call({ cookie }, "/api/tokens", "POST", { label: "import" })).json;
const bearer = { authorization: `Bearer ${tokenOut.token}` };
const other = { cookie: await signUp("adopt-other@example.com") };

const company = { id: randomUUID(), name: "Northwind", createdAt: new Date().toISOString() };
summit.data.companies.push(company);
const opp = { id: randomUUID(), name: "Northwind renewal", stage: "MEETING", companyId: company.id, createdAt: new Date().toISOString() };
summit.data.opportunities.push(opp);
const note = { id: randomUUID(), title: "Kritt: Northwind recorded call (2026-08-10)", createdAt: new Date().toISOString(), bodyV2: { markdown: "# Kritt\n\n**Recorded call, 2026-08-10, transcribed automatically; quality rough.**" } };
summit.data.notes.push(note);
summit.data.noteTargets.push({ id: randomUUID(), noteId: note.id, targetCompanyId: company.id }, { id: randomUUID(), noteId: note.id, targetOpportunityId: opp.id });
const stray = { id: randomUUID(), title: "Unrelated", createdAt: new Date().toISOString(), bodyV2: { markdown: "x" } };
summit.data.notes.push(stray);

const TEXT = "We talked about the renewal and the licence count. They want a benchmark pack before the budget round.";

test("intake with an API token: a board on a deal, dated to the call, then the Twenty note is registered and the call counts once", async () => {
  const made = await call(bearer, "/api/intake/boards", "POST", { workspace: "summit", text: TEXT, title: "Northwind recorded call", meeting_at: "2026-08-10T09:00:00.000Z", language: "en", company: { id: company.id }, deal: { id: opp.id } });
  assert.equal(made.status, 202, JSON.stringify(made.json));
  const job = await waitFor(bearer, made.json.job_id);
  assert.equal(job.status, "done", job.error);
  const before = (await call(bearer, `/api/crm/summit/deals/${opp.id}`)).json;
  assert.equal(before.meetings.total, 2, "board and note both show until the note is registered");
  summit.reset();
  const adopted = await call(bearer, `/api/boards/${job.board_id}/crm/note`, "POST", { workspace: "summit", note_id: note.id });
  assert.equal(adopted.status, 200, JSON.stringify(adopted.json));
  assert.equal(adopted.json.adopted.note_id, note.id);
  assert.equal(summit.writes().length, 0, "nothing was written to Twenty");
  assert.equal(adopted.json.sent.length, 1);
  const again = await call(bearer, `/api/boards/${job.board_id}/crm/note`, "POST", { note_id: note.id });
  assert.equal(again.status, 200, "registering twice is fine");
  const after = (await call(bearer, `/api/crm/summit/deals/${opp.id}?refresh=1`)).json;
  assert.equal(after.meetings.total, 1, "the call counts once");
  assert.deepEqual([after.meetings.kritt, after.meetings.notes], [1, 0]);
  assert.equal(after.timeline[0].date, "2026-08-10");
  const swap = await call(bearer, `/api/boards/${job.board_id}/crm/note`, "POST", { note_id: stray.id });
  assert.equal(swap.status, 409, "a session keeps its one note");
});

test("register guards: unknown note, a note off the board's company and deal, other sellers, the wrong workspace, bad ids", async () => {
  const made = await call(bearer, "/api/intake/boards", "POST", { workspace: "summit", text: `${TEXT} Second.`, title: "Northwind second", company: { id: company.id }, deal: { id: opp.id } });
  const job = await waitFor(bearer, made.json.job_id);
  const url = `/api/boards/${job.board_id}/crm/note`;
  assert.equal((await call(bearer, url, "POST", { note_id: randomUUID() })).status, 404);
  assert.equal((await call(bearer, url, "POST", { note_id: stray.id })).status, 400, "the stray note is on neither the company nor the deal");
  assert.equal((await call(bearer, url, "POST", { note_id: "nope" })).status, 400);
  assert.equal((await call(bearer, url, "POST", { workspace: "harbor", note_id: note.id })).status, 400);
  assert.equal((await call(other, url, "POST", { note_id: note.id })).status, 404, "another seller's board does not exist");
  assert.equal((await call({}, url, "POST", { note_id: note.id })).status, 401);
  assert.equal(harbor.calls.length, 0, "Harbor was never touched");
});

test("intake without a deal: the board sits on the company alone, a title is required, and the same text is not filed twice", async () => {
  const body = { workspace: "summit", text: "A short call with no deal yet. Pricing came up.", company: { id: company.id }, no_deal: true };
  assert.equal((await call(bearer, "/api/intake/boards", "POST", body)).status, 400, "no title");
  const made = await call(bearer, "/api/intake/boards", "POST", { ...body, title: "Northwind no deal", meeting_at: "2026-07-01T09:00:00.000Z" });
  assert.equal(made.status, 202, JSON.stringify(made.json));
  assert.equal(made.json.deal, null);
  const job = await waitFor(bearer, made.json.job_id);
  assert.equal(job.status, "done", job.error);
  const board = (await call(bearer, `/api/boards/${job.board_id}`)).json.board;
  assert.deepEqual([board.crm_workspace, board.crm_company_id, board.crm_opportunity_id], ["summit", company.id, null]);
  const dup = await call(bearer, "/api/intake/boards", "POST", { ...body, title: "Northwind no deal again" });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.duplicate.board_id, job.board_id);
  assert.equal((await call(bearer, `/api/boards/${job.board_id}/crm/note`, "POST", { note_id: note.id })).status, 200, "the note is on the company");
  const withDeal = await call(bearer, "/api/intake/boards", "POST", { ...body, title: "x", deal: { name: "" } });
  assert.equal(withDeal.status, 400, "naming a deal switches no_deal off, and an empty deal name is refused");
});
