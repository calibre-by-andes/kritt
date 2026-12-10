// K1: an edited lane keeps its space binding. The Mandate page rebuilds a lane from its own state with lanePayload; if that drops
// space_id, saving or locking an edit silently unbinds a space-bound bot. Synthetic data only.
import assert from "node:assert/strict";
import test from "node:test";
import { lanePayload, laneState } from "../web/mandate-model.js";
import { emptyLane } from "../src/mandate.ts";
import { diffSections, laneSections } from "../src/proposal-model.ts";
import { setup } from "./bot-fixture.ts";

type Json = Record<string, any>;
const t = await setup({ legacy: false });
const { call, store } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const space = (await call(owner, "/api/spaces", "POST", { workspace: "harbor", name: "Neutral brand test", brand: "neutral" })).json as Json;
const LANE = { purpose: "Keeps the log", why: "Steps are written down", allowed_actions: ["report_activity"] };

test("the payload of an edited lane keeps space_id, and a lane with no space sends none", () => {
  const bound = laneState({ ...emptyLane(), ...LANE, workspaces: ["harbor"], space_id: space.id });
  assert.equal(lanePayload(bound).space_id, space.id);
  const plain = lanePayload(laneState({ ...emptyLane(), ...LANE, workspaces: ["harbor"] }));
  assert.ok(!("space_id" in plain), "no space_id key at all");
});

test("saving an edited space-bound lane keeps the binding", async () => {
  const bot = await t.makeBot(owner, "Bound Saver");
  const first = await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { ...LANE, space_id: space.id } });
  assert.equal(first.status, 200, first.text);
  const edited = laneState(first.json.lane);
  edited.purpose = "Keeps the log, edited";
  const second = await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: lanePayload(edited) });
  assert.equal(second.status, 200, second.text);
  assert.equal(store.mandate.lane(bot.id).value.space_id, space.id);
  assert.equal(store.mandate.lane(bot.id).value.purpose, "Keeps the log, edited");
});

test("locking an edited proposal keeps the binding, and the diff shows a space change", async () => {
  const bot = await t.makeBot(owner, "Bound Locker");
  const made = await call(bot.token, "/api/lane/proposals", "POST", { lane: { ...LANE, space_id: space.id } });
  assert.equal(made.status, 201, made.text);
  const view = await call(owner, `/api/lane-proposals/${made.json.id}`);
  const space_rows = view.json.diff.filter((d: Json) => d.section === "Space");
  assert.deepEqual(space_rows, [{ section: "Space", removed: [], added: ["Neutral brand test"] }], "name shown, not the id");
  const edited = laneState(view.json.proposed);
  edited.why = "Steps are written down, edited";
  const lock = await call(owner, `/api/lane-proposals/${made.json.id}/lock`, "POST", { base_version: view.json.current_version, lane: lanePayload(edited) });
  assert.equal(lock.status, 200, lock.text);
  assert.equal(store.mandate.lane(bot.id).value.space_id, space.id);
});

test("the diff falls back to the id when the name is unknown, and shows before and after", () => {
  const a = laneSections({ ...emptyLane(), space_id: "spc-1" });
  const b = laneSections({ ...emptyLane(), space_id: "spc-2" }, (id) => (id === "spc-2" ? "Two" : null));
  assert.deepEqual(diffSections(a, b).find((d) => d.section === "Space"), { section: "Space", removed: ["spc-1"], added: ["Two"] });
});
