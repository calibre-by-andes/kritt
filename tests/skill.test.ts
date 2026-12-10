// Kritt serves its own bot guide. The version is a short hash of docs/bot-skill.md, the same in the header, the ETag and GET /api/me.
// The guide must mention every route a bot is told to use for the directory service, lane proposals, the shelf and the skill itself.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isBotWriteRoute } from "../src/lane-guard.ts";
import { SHELF_BOT_ROUTES } from "../src/shelf-routes.ts";
import { setup } from "./bot-fixture.ts";

const t = await setup();
const { call } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const A = await t.makeBot(owner, "Skill bot");
const doc = readFileSync(new URL("../docs/bot-skill.md", import.meta.url), "utf8");
const version = createHash("sha256").update(doc).digest("hex").slice(0, 12);

test("GET /api/skill: markdown, version header, ETag, 304 and json", async () => {
  for (const who of [A.token, owner]) {
    const r = await fetch(`${t.base}/api/skill`, { headers: who.startsWith("kritt_session=") ? { cookie: who } : { authorization: `Bearer ${who}` } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") || "", /text\/markdown/);
    assert.equal(r.headers.get("x-kritt-skill-version"), version);
    assert.equal(r.headers.get("etag"), `"${version}"`);
    assert.equal(await r.text(), doc);
  }
  const again = await fetch(`${t.base}/api/skill`, { headers: { authorization: `Bearer ${A.token}`, "if-none-match": `"${version}"` } });
  assert.equal(again.status, 304);
  const j = await call(A.token, "/api/skill?format=json");
  assert.deepEqual([j.json.version, j.json.markdown === doc, typeof j.json.updated_at], [version, true, "string"]);
  assert.equal((await call("", "/api/skill")).status, 401);
});

test("GET /api/me carries the same version and the prompt line", async () => {
  const me = (await call(A.token, "/api/me")).json;
  assert.deepEqual(me.skill, { version, url: "/api/skill" });
  assert.ok(me.prompt.includes(`Kritt skill version ${version}. If yours differs, fetch /api/skill and replace your copy before acting.`));
  assert.equal((await call(owner, "/api/me")).json.skill.version, version);
});

test("docs/bot-skill.md mentions the directory service, lane proposal, shelf and skill routes", () => {
  const routes = ["/api/service/bots", "/api/lane/proposals", "/api/floor/proposals", "/api/skill", "/api/crm/harbor/deals/<dealId>/workstreams", "/api/crm/harbor/deals/<dealId>/history", ...SHELF_BOT_ROUTES];
  for (const r of routes) assert.ok(doc.includes(r), `docs/bot-skill.md does not mention ${r}`);
  assert.ok(isBotWriteRoute("POST", "/api/shelf") && isBotWriteRoute("PATCH", "/api/shelf/abc"), "bots may write the shelf");
  assert.ok(!isBotWriteRoute("POST", "/api/shelf/abc/standard"), "bots cannot curate");
  assert.match(doc, /## Stay current/);
  assert.match(doc, /## Shelf/);
  assert.match(doc, /## Daily update/);
  assert.match(doc, /workstream_history/);
  assert.match(doc, /read-only for a bot/);
});
