// Moved pages redirect, so old links keep working: /cases, /deals/triage, the old deal page, and prep, script and rehearse pages of a
// prep case that belongs to a deal (they open the Prep tab of that deal's Case). Prep cases with no deal keep their own pages.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { legacyRedirect, type StationTarget } from "../src/legacy-routes.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { startStub } from "./twenty-stub.ts";

const q = (s = "") => new URLSearchParams(s);
const linked = (id: string) => (id === "case1" ? { ws: "summit", deal: "deal-9" } : null);

test("legacyRedirect: /cases goes to /deals and keeps the workspace", () => {
  assert.equal(legacyRedirect("/cases", q()), "/deals");
  assert.equal(legacyRedirect("/cases/", q("ws=summit")), "/deals?ws=summit");
});

test("legacyRedirect: /intake opens the Add a meeting dialog over the Deals board, and keeps the workspace and the deal", () => {
  assert.equal(legacyRedirect("/intake", q()), "/deals?add=1");
  assert.equal(legacyRedirect("/intake/", q("ws=summit")), "/deals?add=1&ws=summit");
  assert.equal(legacyRedirect("/intake", q("ws=summit&deal=d-1&company=c-1")), "/deals?add=1&ws=summit&deal=d-1");
  assert.equal(legacyRedirect("/intake", q("deal=%0d%0aSet-Cookie:x")), "/deals?add=1", "a deal that is not a plain id never reaches the redirect");
  assert.equal(legacyRedirect("/intake", q("ws=%0d%0aSet-Cookie:x")), "/deals?add=1");
});

test("legacyRedirect: triage becomes a view of /deals", () => {
  assert.equal(legacyRedirect("/deals/triage", q()), "/deals?view=triage");
  assert.equal(legacyRedirect("/deals/triage", q("ws=harbor")), "/deals?view=triage&ws=harbor");
});

test("legacyRedirect: the old deal page always goes to its Case, classic or not", () => {
  assert.equal(legacyRedirect("/deals/summit/abc-123", q()), "/case/summit/abc-123");
  assert.equal(legacyRedirect("/deals/summit/abc-123/", q("ws=summit")), "/case/summit/abc-123");
  assert.equal(legacyRedirect("/deals/summit/abc-123", q("classic=1")), "/case/summit/abc-123");
});

test("legacyRedirect: prep, script and rehearse pages of a deal's prep case open the Prep tab", () => {
  assert.equal(legacyRedirect("/prep/case1", q(), linked), "/case/summit/deal-9#prep");
  assert.equal(legacyRedirect("/prep/case1/", q("ws=harbor"), linked), "/case/summit/deal-9#prep");
  assert.equal(legacyRedirect("/prep/case1/script", q(), linked), "/case/summit/deal-9#prep");
  assert.equal(legacyRedirect("/rehearse/case1", q(), linked), "/case/summit/deal-9#prep");
});

test("legacyRedirect: a rehearsal link keeps its run, so the replay opens", () => {
  assert.equal(legacyRedirect("/rehearse/case1", q("r=run-7"), linked), "/case/summit/deal-9?r=run-7#prep");
  assert.equal(legacyRedirect("/rehearse/case1", q("r=%0d%0aSet-Cookie:x"), linked), "/case/summit/deal-9#prep");
  assert.equal(legacyRedirect("/prep/case1", q("r=run-7"), linked), "/case/summit/deal-9#prep", "only rehearse pages carry a run");
});

test("legacyRedirect: prep cases with no deal, new cases and the list stay where they are", () => {
  assert.equal(legacyRedirect("/prep/loose", q(), linked), null);
  assert.equal(legacyRedirect("/prep/loose/script", q(), linked), null);
  assert.equal(legacyRedirect("/rehearse/loose", q(), linked), null);
  assert.equal(legacyRedirect("/prep", q(), linked), null);
  assert.equal(legacyRedirect("/prep/new", q("ws=summit&deal=d"), linked), null);
  assert.equal(legacyRedirect("/prep/case1", q()), null, "nobody signed in: nothing to resolve, the page loads and sends them to sign in");
  assert.equal(legacyRedirect("/prep/case1/other", q(), linked), null);
  assert.equal(legacyRedirect("/rehearse/case1/extra", q(), linked), null);
});

test("legacyRedirect: everything else stays where it is, and odd input never redirects", () => {
  for (const p of ["/deals", "/case/summit/abc", "/intake/x", "/prep", "/sell", "/privacy"]) assert.equal(legacyRedirect(p, q(), linked), null, p);
  assert.equal(legacyRedirect("/deals/summit/a b", q()), null);
  assert.equal(legacyRedirect("/deals/summit/..", q()), null);
  assert.equal(legacyRedirect("/prep/a b", q(), () => ({ ws: "summit", deal: "d" })), null);
  assert.equal(legacyRedirect("/prep/x", q(), () => ({ ws: "ga/rtner", deal: "d" })), null, "a stored value that is not a plain id is never put in a redirect");
  assert.equal(legacyRedirect("/cases", q("ws=%0d%0aSet-Cookie:x")), "/deals");
});

const stationTo = (id: string): StationTarget => (id === "b-deal" ? { ws: "summit", deal: "deal-9" } : id === "b-loose" ? "board" : null);

test("legacyRedirect: the station opens the live screen of the board's deal, or the board when it has no deal", () => {
  assert.equal(legacyRedirect("/station", q("board=b-deal"), undefined, stationTo), "/case/summit/deal-9/live");
  assert.equal(legacyRedirect("/station/", q("board=b-deal&x=1"), undefined, stationTo), "/case/summit/deal-9/live");
  assert.equal(legacyRedirect("/station", q("board=b-loose"), undefined, stationTo), "/#/b/b-loose");
});

test("legacyRedirect: a station link nobody can resolve goes to the Deals board, and odd input never reaches a redirect", () => {
  assert.equal(legacyRedirect("/station", q("board=b-other"), undefined, stationTo), "/deals", "not the caller's board");
  assert.equal(legacyRedirect("/station", q(), undefined, stationTo), "/deals", "no board named");
  assert.equal(legacyRedirect("/station", q("board=b-deal")), "/deals", "signed out: nothing to resolve");
  assert.equal(legacyRedirect("/station", q("board=a%20b"), undefined, stationTo), "/deals");
  assert.equal(legacyRedirect("/station", q("board=%0d%0aSet-Cookie:x"), undefined, stationTo), "/deals");
  assert.equal(legacyRedirect("/station", q("board=x"), undefined, () => ({ ws: "ga/rtner", deal: "d" })), "/deals", "a stored value that is not a plain id is never put in a redirect");
  assert.equal(legacyRedirect("/station/x", q("board=b-deal"), undefined, stationTo), null, "only the station page itself moved");
});

const json = { "content-type": "application/json" };
const summit = await startStub("summit-key", "summit");
const db = path.join(mkdtempSync(path.join(tmpdir(), "kritt-legacy-")), "l.sqlite");
const app = createApp(loadConfig({
  ...process.env, KRITT_DB: db, KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
}));
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { await app.close(); await summit.close(); });
const get = (p: string, cookie = "") => fetch(base + p, { redirect: "manual", headers: cookie ? { cookie } : {} });

async function signUp(email: string) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
const makeCase = async (cookie: string, body: Record<string, unknown>) => {
  const r = await fetch(`${base}/api/cases`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify(body) });
  return ((await r.json()) as { case: { id: string } }).case.id;
};

test("server: moved pages answer a redirect with no caching", async () => {
  for (const [from, to] of [
    ["/cases", "/deals"],
    ["/cases?ws=summit", "/deals?ws=summit"],
    ["/deals/triage?ws=harbor", "/deals?view=triage&ws=harbor"],
    ["/intake?ws=summit&deal=opp1", "/deals?add=1&ws=summit&deal=opp1"],
    ["/intake", "/deals?add=1"],
    ["/deals/summit/opp1", "/case/summit/opp1"],
    ["/deals/summit/opp1?classic=1", "/case/summit/opp1"],
  ]) {
    const r = await get(from);
    assert.equal(r.status, 302, from);
    assert.equal(r.headers.get("location"), to, from);
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
});

test("server: a deal's prep case redirects its owner to the Prep tab; a stranger, a signed-out visitor and a case with no deal get the page", async () => {
  const co = randomUUID();
  const deal = randomUUID();
  summit.data.companies.push({ id: co, name: "Northwind", domainName: { primaryLinkUrl: "northwind.example" } });
  summit.data.opportunities.push({ id: deal, name: "Northwind Pitch", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
  const seller = await signUp("seller@example.com");
  const stranger = await signUp("stranger@example.com");
  const withDeal = await makeCase(seller, { workspace: "summit", opportunity_id: deal });
  const loose = await makeCase(seller, { company_name: "No deal AS" });
  const to = `/case/summit/${deal}`;
  for (const [from, want] of [
    [`/prep/${withDeal}`, `${to}#prep`],
    [`/prep/${withDeal}/script`, `${to}#prep`],
    [`/rehearse/${withDeal}`, `${to}#prep`],
    [`/rehearse/${withDeal}?r=run1`, `${to}?r=run1#prep`],
  ]) {
    const r = await get(from, seller);
    assert.equal(r.status, 302, from);
    assert.equal(r.headers.get("location"), want, from);
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
  for (const [from, cookie] of [[`/prep/${withDeal}`, stranger], [`/prep/${withDeal}`, ""], [`/prep/${loose}`, seller], [`/prep/${loose}/script`, seller], [`/rehearse/${loose}`, seller], ["/prep/new?ws=summit&deal=x", seller]] as const) {
    const r = await get(from, cookie);
    assert.equal(r.status, 200, from);
    assert.match(r.headers.get("content-type") || "", /text\/html/, from);
  }
});

test("server: pages that did not move still load", async () => {
  for (const p of ["/deals", "/deals?view=triage", "/deals?add=1", "/case/summit/opp1", "/prep", "/sell", "/privacy"]) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get("content-type") || "", /text\/html/, p);
  }
});

test("server: /station sends the owner to the live screen of the board's deal, a deal-less board to itself, anyone else to the Deals board", async () => {
  const co = randomUUID();
  const deal = randomUUID();
  summit.data.companies.push({ id: co, name: "Norsk Northwind", domainName: { primaryLinkUrl: "northwind.no" } });
  summit.data.opportunities.push({ id: deal, name: "Northwind Live", stage: "MEETING", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: co, pointOfContactId: null, ownerId: null });
  const seller = await signUp("station-owner@example.com");
  const stranger = await signUp("station-stranger@example.com");
  const mk = async (name: string) => ((await (await fetch(`${base}/api/boards`, { method: "POST", headers: { ...json, cookie: seller }, body: JSON.stringify({ opportunity_name: name, language: "en" }) })).json()) as { id: string }).id;
  const linked = await mk("Linked board");
  const loose = await mk("Loose board");
  const l = await fetch(`${base}/api/boards/${linked}/crm/link`, { method: "POST", headers: { ...json, cookie: seller }, body: JSON.stringify({ workspace: "summit", company_id: co, opportunity_id: deal }) });
  assert.equal(l.status, 200);
  const r1 = await get(`/station?board=${linked}`, seller);
  assert.equal(r1.status, 302);
  assert.equal(r1.headers.get("location"), `/case/summit/${deal}/live`);
  assert.equal(r1.headers.get("cache-control"), "no-store");
  assert.equal((await get(`/station?board=${loose}`, seller)).headers.get("location"), `/#/b/${loose}`);
  assert.equal((await get(`/station?board=${linked}`, stranger)).headers.get("location"), "/deals");
  assert.equal((await get(`/station?board=${linked}`)).headers.get("location"), "/deals");
  assert.equal((await get("/station", seller)).headers.get("location"), "/deals");
});

test("web: the station page and its scripts are gone, and nothing in the app still links to them", () => {
  const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
  for (const f of ["station.html", "station.js", "coach-live.js", "karaoke.js"]) assert.ok(!existsSync(path.join(web, f)), `${f} is gone`);
  const app = readFileSync(path.join(web, "app.js"), "utf8");
  assert.ok(!/\/station\?board/.test(app) && !/id="live"/.test(app), "the board has no Live button and no map link to the station");
});

test("web: the standalone prep pages run only when asked, and the Case mounts them", () => {
  const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
  for (const [html, js] of [["prep-studio.html", "prep-studio.js"], ["script.html", "script.js"], ["rehearse.html", "rehearse.js"]]) {
    assert.match(readFileSync(path.join(web, html), "utf8"), /id="app" data-standalone/, html);
    assert.match(readFileSync(path.join(web, js), "utf8"), /if \(document\.querySelector\("#app\[data-standalone\]"\)\) main\(/, js);
  }
  const prep = readFileSync(path.join(web, "case-prep.js"), "utf8");
  for (const fn of ["mountPrepStudio", "mountScript", "mountRehearse"]) assert.match(prep, new RegExp(fn));
});
