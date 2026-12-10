// K3 in legacy mode: no space rows, so a seat reads only the steps its own bots wrote, on any workspace. Synthetic data only.
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./bot-fixture.ts";

type Json = Record<string, any>;
const t = await setup({ mcp: true });
const { call, store } = t;
test.after(() => t.close());

const owner = await t.signUp("owner@example.com");
const second = await t.signUp("second@example.com");
const idOf = (email: string) => store.userByEmail(email)!.id;
const DEAL = t.addDeal("harbor", "Legacy deal");
let n = 0;
const step = (deal: string, summary: string, owner_id: string) =>
  store.caseEvents.add({ bot_id: "bot-legacy", owner_id }, "harbor", { deal_id: deal, case_id: null }, { kind: "decision", people: [], summary, source: `https://example.test/x?n=${n}`, provenance: "live", expires_at: null, caution_owner: null, supersedes: null }, new Date(Date.UTC(2026, 11, 1, 8, n++)).toISOString()).event;

test("K3 legacy: a seat never reads another seat's steps on a deal", async () => {
  const mine = step(DEAL, "OWNER-STEP", idOf("owner@example.com"));
  const theirs = step(DEAL, "SECOND-STEP", idOf("second@example.com"));
  const o = await call(owner, `/api/crm/harbor/deals/${DEAL}`);
  const s = await call(second, `/api/crm/harbor/deals/${DEAL}`);
  const oi = ((o.json as Json).events as Json[]).map((e) => e.event_id);
  const si = ((s.json as Json).events as Json[]).map((e) => e.event_id);
  assert.deepEqual(oi, [mine.event_id]);
  assert.deepEqual(si, [theirs.event_id]);
});
