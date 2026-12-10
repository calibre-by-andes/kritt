// Workshop mode end to end: the Present window and its controls, the live push to the seller's own window only, and the snapshot
// link (14 days, revocable, no feedback route, no seller data). The seller's own meeting only; another seller sees a missing one.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { allText, seeded } from "./present-fixture.ts";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-workshop-")), name);
const summit = await startStub("summit-key", "summit");
const harbor = await startStub("harbor-key", "harbor");
const env = (db: string) => ({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_OWNER_EMAILS: "owner@example.com",
  KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
});

const app = createApp(loadConfig(env(tmp("t.sqlite"))));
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
async function call(cookie: string, p: string, method = "GET", body?: unknown) {
  const r = await fetch(base + p, { method, headers: { ...(cookie ? { cookie } : {}), ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, json: parsed, text };
}

const seller = await signUp("seller@example.com");
const other = await signUp("other@example.com");
const sellerId = store.userByEmail("seller@example.com")!.id;

const co = randomUUID();
const D1 = randomUUID();
summit.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
summit.data.opportunities.push({ id: D1, name: "Northwind workshop", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
const dc = store.dealCases.ensure(sellerId, { workspace: "summit", opportunity_id: D1, company_id: co, title: "Northwind workshop" })!.row;
const bc = seeded();
store.dealCases.save(dc.id, bc, "user");

let meetingId = "";
let boardId = "";

test("Start meeting as a workshop: the type is stored and the slot defaults to 75 minutes", async () => {
  const made = await call(seller, `/api/deal-cases/summit/${D1}/live`, "POST", { mode: "real", meeting_type: "workshop" });
  assert.equal(made.status, 201);
  assert.equal(made.json.meeting.type, "workshop");
  assert.equal(made.json.meeting.slot_min, 75);
  meetingId = made.json.meeting.id;
  boardId = made.json.meeting.board_id;
  const explicit = await call(seller, `/api/live/${meetingId}/pulse`, "POST", { slot_min: 60 });
  assert.equal(explicit.json.meeting.slot_min, 60, "the seller can still change it");
  await call(seller, `/api/live/${meetingId}/pulse`, "POST", { slot_min: 75 });
});

test("the Present window shows one phase of the projected case and no seller data", async () => {
  const r = await call(seller, `/api/live/${meetingId}/present`);
  assert.equal(r.status, 200);
  assert.equal(r.json.view.sections.length, 1, "only the current phase");
  assert.equal(r.json.view.phase.id, "objective", "the clock has just started");
  assert.equal(r.json.view.sections[0].groups[0].items[0].text, "Grow revenue by 9%");
  assert.ok(!r.text.includes("LEAK_"), "no marker from any private field");
  assert.ok(!/speaker|quote|score|tackle|people/i.test(Object.keys(r.json.view).join()), "no private key at the top");
});

test("only the signed-in owner reaches the window, the panel and the controls", async () => {
  for (const p of [`/api/live/${meetingId}/present`, `/api/live/${meetingId}/present/panel`]) {
    assert.equal((await call(other, p)).status, 404, p);
    assert.equal((await call("", p)).status, 401, p);
  }
  assert.equal((await call(other, `/api/live/${meetingId}/present/controls`, "POST", { blank: true })).status, 404);
  assert.equal((await call(other, `/api/live/${meetingId}/present/snapshot`, "POST", {})).status, 404);
  assert.equal((await call("", `/api/live/${meetingId}/present/events`)).status, 401);
  const page = await fetch(`${base}/case/summit/${D1}/present?m=${meetingId}`);
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes("/present.js"), "the page is a shell; its data needs the signed-in API");
});

test("the seller's panel lists every item, hide takes one off the window, and the window never carries the hidden text", async () => {
  const panel = await call(seller, `/api/live/${meetingId}/present/panel`);
  assert.equal(panel.status, 200);
  assert.ok(panel.json.items.length >= 8);
  assert.ok(!panel.text.includes("LEAK_"), "even the seller's panel lists only showable items");
  const obj = panel.json.items.find((i: any) => i.text === "Grow revenue by 9%");
  const hid = await call(seller, `/api/live/${meetingId}/present/controls`, "POST", { hide: obj.id });
  assert.equal(hid.status, 200);
  assert.equal(hid.json.items.find((i: any) => i.id === obj.id).hidden, true);
  const win = await call(seller, `/api/live/${meetingId}/present`);
  assert.ok(!win.text.includes("Grow revenue"));
  await call(seller, `/api/live/${meetingId}/present/controls`, "POST", { show: obj.id });
  assert.ok((await call(seller, `/api/live/${meetingId}/present`)).text.includes("Grow revenue"));
});

test("phase, pause and blank through the route", async () => {
  const c = (body: unknown) => call(seller, `/api/live/${meetingId}/present/controls`, "POST", body);
  await c({ phase: "plan" });
  assert.equal((await call(seller, `/api/live/${meetingId}/present`)).json.view.phase.id, "plan");
  await c({ paused: true });
  await c({ phase: "value" });
  const frozen = (await call(seller, `/api/live/${meetingId}/present`)).json.view;
  assert.equal(frozen.paused, true);
  assert.equal(frozen.phase.id, "plan", "a paused screen stays where it was");
  await c({ blank: true });
  const blank = (await call(seller, `/api/live/${meetingId}/present`)).json.view;
  assert.equal(blank.blank, true);
  assert.equal(blank.sections.length, 0);
  assert.ok(!JSON.stringify(blank).includes("Workshop"));
  await c({ blank: false });
  await c({ paused: false });
  await c({ phase: "clock" });
  assert.equal((await call(seller, `/api/live/${meetingId}/present`)).json.view.paused, false);
});

test("the stream pushes the new view to the seller's own window the moment a control changes", async () => {
  const ctl = new AbortController();
  const res = await fetch(`${base}/api/live/${meetingId}/present/events`, { headers: { cookie: seller }, signal: ctl.signal });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let seen = "";
  const until = async (re: RegExp) => {
    const stop = Date.now() + 4000;
    while (!re.test(seen) && Date.now() < stop) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += dec.decode(value);
    }
    return re.test(seen);
  };
  assert.ok(await until(/event: present/), "an opening view");
  await call(seller, `/api/live/${meetingId}/present/controls`, "POST", { blank: true });
  assert.ok(await until(/"blank":true/), "the blank view arrives without a reload");
  await call(seller, `/api/live/${meetingId}/present/controls`, "POST", { blank: false });
  ctl.abort();
});

test("a share-link client on the same board never receives a Present event, and the board share does not serve the case", async () => {
  const link = await call(seller, `/api/boards/${boardId}/shares`, "POST", { mode: "live" });
  assert.equal(link.status, 201);
  const ctl = new AbortController();
  const res = await fetch(`${base}/api/share/${link.json.token}/events`, { signal: ctl.signal });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  await reader.read();
  await call(seller, `/api/live/${meetingId}/present/controls`, "POST", { phase: "value" });
  const race = await Promise.race([reader.read().then(({ value }) => dec.decode(value || new Uint8Array())), new Promise<string>((r) => setTimeout(() => r(""), 400))]);
  assert.ok(!race.includes("event: present"));
  ctl.abort();
  await call(seller, `/api/live/${meetingId}/present/controls`, "POST", { phase: "clock" });
});

// ---------- the snapshot ----------

let snap: any;

test("a snapshot is the projected case, every phase, no feedback route, and no seller data", async () => {
  const hidden = bc.mission_critical_priorities[1].id;
  await call(seller, `/api/live/${meetingId}/present/controls`, "POST", { hide: hidden });
  const made = await call(seller, `/api/live/${meetingId}/present/snapshot`, "POST", {});
  assert.equal(made.status, 201);
  snap = made.json;
  assert.match(snap.path, /^\/w\//);
  const days = (Date.parse(snap.expires_at) - Date.now()) / 86400000;
  assert.ok(days > 13.9 && days <= 14, `expires in 14 days, got ${days}`);
  const pub = await call("", `/api/case-share/${snap.token}`);
  assert.equal(pub.status, 200, "no sign-in needed");
  assert.equal(pub.json.mode, "snapshot");
  assert.deepEqual(pub.json.sections.map((s: any) => s.id), ["objective", "priorities", "challenges", "value", "plan"]);
  const text = JSON.stringify(pub.json);
  assert.ok(!text.includes("LEAK_"), "no seller data");
  assert.ok(!text.includes("Customer onboarding"), "a hidden item stays hidden in the snapshot");
  assert.ok(text.includes("ERP migration"));
  assert.ok(!allText(pub.json).includes("speaker"));
  // No feedback buttons: the public page has none, and the old feedback route refuses this token.
  assert.equal((await call("", `/api/share/${snap.token}/feedback`, "POST", { item_id: "x", verdict: "yes" })).status, 404);
  assert.equal((await call("", `/api/share/${snap.token}`)).status, 404, "the board share route does not serve a case snapshot");
  const html = await (await fetch(`${base}${snap.path}`)).text();
  assert.ok(!/data-yes|data-no|feedback/i.test(html));
  const js = await (await fetch(`${base}/present.js`)).text();
  const view = await (await fetch(`${base}/present-view.js`)).text();
  assert.ok(!/feedback|<button|data-yes/i.test(js + view), "the Present page has no buttons or feedback calls");
});

test("a snapshot link is listed on no board share list, and another seller cannot revoke it", async () => {
  const bundle = await call(seller, `/api/boards/${boardId}`);
  assert.ok(!JSON.stringify(bundle.json).includes(snap.id), "a case snapshot is not a board share");
  assert.equal((await call(other, `/api/shares/${snap.id}/revoke`, "POST", {})).status, 404);
  assert.equal((await call("", `/api/case-share/${snap.token}`)).status, 200);
});

test("an expired snapshot is closed", async () => {
  const made = (await call(seller, `/api/live/${meetingId}/present/snapshot`, "POST", {})).json;
  assert.equal((await call("", `/api/case-share/${made.token}`)).status, 200);
  store.database.prepare("UPDATE share_links SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), made.id);
  const gone = await call("", `/api/case-share/${made.token}`);
  assert.equal(gone.status, 404);
  assert.equal(gone.json.error, "This link is closed");
});

test("revoking closes the snapshot link at once", async () => {
  const made = (await call(seller, `/api/live/${meetingId}/present/snapshot`, "POST", {})).json;
  assert.equal((await call("", `/api/case-share/${made.token}`)).status, 200);
  assert.equal((await call(seller, `/api/shares/${made.id}/revoke`, "POST", {})).status, 200);
  assert.equal((await call("", `/api/case-share/${made.token}`)).status, 404);
});

test("a stored snapshot is checked again on the way out: a tampered row is closed", async () => {
  const made = (await call(seller, `/api/live/${meetingId}/present/snapshot`, "POST", {})).json;
  const row = store.database.prepare("SELECT snapshot_json FROM share_links WHERE id = ?").get(made.id) as { snapshot_json: string };
  const bad = JSON.parse(row.snapshot_json);
  bad.sections[0].groups[0].items[0].text = "Our VisionMatch score is 3";
  store.database.prepare("UPDATE share_links SET snapshot_json = ? WHERE id = ?").run(JSON.stringify(bad), made.id);
  assert.equal((await call("", `/api/case-share/${made.token}`)).status, 404);
});

test("an unknown or malformed token is closed, and a practice meeting is never shared", async () => {
  assert.equal((await call("", `/api/case-share/nope`)).status, 404);
  assert.equal((await call("", `/api/case-share/${"a".repeat(40)}`)).status, 404);
  const sim = store.live.create({ owner_id: sellerId, workspace: "summit", opportunity_id: D1, deal_case_id: dc.id, mode: "sim", board_id: boardId, meeting_type: "workshop", slot_min: 75 });
  assert.equal((await call(seller, `/api/live/${sim.id}/present/snapshot`, "POST", {})).status, 409);
});

test("nothing to share yet is refused rather than shared empty", async () => {
  const D2 = randomUUID();
  summit.data.opportunities.push({ id: D2, name: "Empty", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
  const made = await call(seller, `/api/deal-cases/summit/${D2}/live`, "POST", { mode: "real", meeting_type: "workshop" });
  assert.equal(made.status, 201);
  assert.equal((await call(seller, `/api/live/${made.json.meeting.id}/present/snapshot`, "POST", {})).status, 409);
});

test("the panel lists open snapshots after a reload, each can be revoked, and expired or revoked ones are gone", async () => {
  const a = (await call(seller, `/api/live/${meetingId}/present/snapshot`, "POST", {})).json;
  const b = (await call(seller, `/api/live/${meetingId}/present/snapshot`, "POST", {})).json;
  const listed = (await call(seller, `/api/live/${meetingId}/present/panel`)).json.snapshots;
  for (const x of [a, b]) {
    const hit = listed.find((s: any) => s.id === x.id);
    assert.ok(hit, "listed");
    assert.equal(hit.path, x.path);
    assert.equal(hit.expires_at, x.expires_at);
  }
  assert.equal((await call(seller, `/api/shares/${a.id}/revoke`, "POST", {})).status, 200);
  store.database.prepare("UPDATE share_links SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), b.id);
  const after = (await call(seller, `/api/live/${meetingId}/present/panel`)).json.snapshots;
  assert.ok(!after.some((s: any) => s.id === a.id || s.id === b.id));
  assert.equal((await call(other, `/api/live/${meetingId}/present/panel`)).status, 404);
});

test("the panel reports a pending phase while paused", async () => {
  const c = (body: unknown) => call(seller, `/api/live/${meetingId}/present/controls`, "POST", body);
  await c({ phase: "objective" });
  await c({ paused: true });
  const out = await c({ phase: "plan" });
  assert.equal(out.json.paused_on, "objective");
  assert.equal(out.json.phase_pending, "plan");
  await c({ paused: false });
  await c({ phase: "clock" });
});

// ---------- branding: the workspace of the deal picks the look ----------

const HARBOR_DEAL = randomUUID();
harbor.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
harbor.data.opportunities.push({ id: HARBOR_DEAL, name: "Northwind harbor workshop", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
const harborCase = store.dealCases.ensure(sellerId, { workspace: "harbor", opportunity_id: HARBOR_DEAL, company_id: co, title: "Northwind harbor workshop" })!.row;
store.dealCases.save(harborCase.id, seeded(), "user");

test("the Present window and the snapshot carry the brand of the deal's workspace, and a request cannot change it", async () => {
  const g = await call(seller, `/api/live/${meetingId}/present`);
  assert.equal(g.json.view.brand, "summit");
  const made = await call(seller, `/api/deal-cases/harbor/${HARBOR_DEAL}/live`, "POST", { mode: "real", meeting_type: "workshop" });
  assert.equal(made.status, 201);
  const aId = made.json.meeting.id;
  assert.equal((await call(seller, `/api/live/${aId}/present`)).json.view.brand, "harbor");
  // A client cannot pick the brand: a query, a header and a body field are all ignored.
  const forged = await fetch(`${base}/api/live/${aId}/present?brand=summit`, { headers: { cookie: seller, "x-brand": "summit" } });
  assert.equal((await forged.json()).view.brand, "harbor");
  const ctl = await call(seller, `/api/live/${aId}/present/controls`, "POST", { brand: "summit", blank: true });
  assert.equal(ctl.status, 200);
  const blank = (await call(seller, `/api/live/${aId}/present`)).json.view;
  assert.equal(blank.blank, true);
  assert.equal(blank.brand, "harbor", "a blank screen keeps the brand");
  await call(seller, `/api/live/${aId}/present/controls`, "POST", { blank: false, phase: "objective", paused: true });
  assert.equal((await call(seller, `/api/live/${aId}/present`)).json.view.brand, "harbor", "a paused screen keeps the brand");
  await call(seller, `/api/live/${aId}/present/controls`, "POST", { paused: false });
  const snapA = (await call(seller, `/api/live/${aId}/present/snapshot?brand=summit`, "POST", { brand: "summit" })).json;
  const pubA = await call("", `/api/case-share/${snapA.token}?brand=summit`);
  assert.equal(pubA.json.brand, "harbor");
  const snapG = (await call(seller, `/api/live/${meetingId}/present/snapshot`, "POST", {})).json;
  assert.equal((await call("", `/api/case-share/${snapG.token}`)).json.brand, "summit");
});

test("a snapshot keeps the brand it was made with; one from before brands existed reads as neutral", async () => {
  const snapG = (await call(seller, `/api/live/${meetingId}/present/snapshot`, "POST", {})).json;
  store.database.prepare("UPDATE live_meetings SET workspace = 'harbor' WHERE id = ?").run(meetingId);
  assert.equal((await call("", `/api/case-share/${snapG.token}`)).json.brand, "summit", "stored at creation");
  store.database.prepare("UPDATE live_meetings SET workspace = 'summit' WHERE id = ?").run(meetingId);
  const row = store.database.prepare("SELECT snapshot_json FROM share_links WHERE id = ?").get(snapG.id) as { snapshot_json: string };
  assert.equal(JSON.parse(row.snapshot_json).brand, "summit", "the stored snapshot holds it");
  const old = JSON.parse(row.snapshot_json);
  delete old.brand;
  store.database.prepare("UPDATE share_links SET snapshot_json = ? WHERE id = ?").run(JSON.stringify(old), snapG.id);
  assert.equal((await call("", `/api/case-share/${snapG.token}`)).json.brand, "neutral");
  old.brand = "evil\"><script>";
  store.database.prepare("UPDATE share_links SET snapshot_json = ? WHERE id = ?").run(JSON.stringify(old), snapG.id);
  assert.equal((await call("", `/api/case-share/${snapG.token}`)).json.brand, "neutral", "an unknown brand never reaches the page");
});

test("the board's client page is branded only when the board is linked to a deal workspace", async () => {
  const link = await call(seller, `/api/boards/${boardId}/shares`, "POST", { mode: "live" });
  assert.equal((await call("", `/api/share/${link.json.token}`)).json.brand, "summit");
  store.database.prepare("UPDATE boards SET crm_workspace = NULL WHERE id = ?").run(boardId);
  const plain = (await call("", `/api/share/${link.json.token}`)).json;
  assert.equal(plain.brand, undefined, "an unlinked board keeps today's look");
  store.database.prepare("UPDATE boards SET crm_workspace = 'summit' WHERE id = ?").run(boardId);
});
