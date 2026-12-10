// Service token rotation: during a rotation the previous credential (KRITT_SERVICE_TOKEN_PREV) is accepted next to the
// current one, so the directory dash and Kritt can be switched one after the other with no outage. Anything else stays 401.
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./bot-fixture.ts";
import { serviceTokenMatches } from "../src/service-routes.ts";
import { loadConfig } from "../src/config.ts";

const CUR = "cur-" + "a".repeat(40);
const PREV = "prev-" + "b".repeat(40);
process.env.KRITT_SERVICE_TOKEN = CUR;
process.env.KRITT_SERVICE_TOKEN_PREV = PREV;
process.env.KRITT_SERVICE_OWNER = "owner@example.com";
const t = await setup();
delete process.env.KRITT_SERVICE_TOKEN_PREV;
const single = await setup();
test.after(async () => { delete process.env.KRITT_SERVICE_TOKEN; delete process.env.KRITT_SERVICE_TOKEN_PREV; delete process.env.KRITT_SERVICE_OWNER; await t.close(); await single.close(); });
await t.signUp("owner@example.com");
await single.signUp("owner@example.com");

test("serviceTokenMatches: current or previous, nothing else", () => {
  assert.equal(serviceTokenMatches(CUR, CUR, PREV), true);
  assert.equal(serviceTokenMatches(PREV, CUR, PREV), true);
  assert.equal(serviceTokenMatches("other-" + "c".repeat(40), CUR, PREV), false);
  assert.equal(serviceTokenMatches("", CUR, PREV), false);
  assert.equal(serviceTokenMatches(PREV, CUR, ""), false, "no previous configured: the old value is dead");
  assert.equal(serviceTokenMatches(CUR, "", PREV), false, "no current: off");
});

test("during the overlap both the current and the previous token list bots; a wrong one is 401", async () => {
  assert.equal((await t.call(CUR, "/api/service/bots")).status, 200);
  assert.equal((await t.call(PREV, "/api/service/bots")).status, 200);
  assert.equal((await t.call("wrong-" + "x".repeat(40), "/api/service/bots")).status, 401);
  assert.equal((await t.call("", "/api/service/bots")).status, 401);
});

test("without KRITT_SERVICE_TOKEN_PREV only the current token works", async () => {
  assert.equal((await single.call(CUR, "/api/service/bots")).status, 200);
  assert.equal((await single.call(PREV, "/api/service/bots")).status, 401);
});

test("config: the previous token needs 32+ chars and a valid current token, and is trimmed", () => {
  const base = { KRITT_SERVICE_TOKEN: CUR } as Record<string, string>;
  assert.equal(loadConfig({ ...base, KRITT_SERVICE_TOKEN_PREV: "  " + PREV + "\n" } as any).serviceTokenPrev, PREV);
  assert.equal(loadConfig({ ...base, KRITT_SERVICE_TOKEN_PREV: "short" } as any).serviceTokenPrev, "");
  assert.equal(loadConfig({ KRITT_SERVICE_TOKEN: "short", KRITT_SERVICE_TOKEN_PREV: PREV } as any).serviceTokenPrev, "");
});