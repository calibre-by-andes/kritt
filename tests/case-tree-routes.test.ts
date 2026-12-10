// The case tree over the real server: re-run ingestion (owner only, a NEW version, idempotent, one at a time), the seller's own edits and
// what survives a re-run, the live tree, and the rerun_ingestion bot tool behind the same lane and wall as the other bot tools.
// Twenty is a stub; both listener steps are scripted, so nothing here calls a model.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { HearInput, ListenerModels } from "../src/case-listener.ts";
import { normalizeFindings } from "../src/meeting-findings.ts";
import { setup } from "./bot-fixture.ts";

const CEO = "We must grow revenue by nine percent this year and hold the profit margin at six percent";
const ERP = "The ERP migration programme is our top priority this year";
const LATE = "The migration is behind schedule and it costs far more than we planned";

/** What the scripted listener does, switchable per test. */
const script = { hears: 0, places: 0, gate: null as Promise<void> | null };
const factory = (): ListenerModels => ({
  async hear(input: HearInput) {
    script.hears++;
    if (script.gate) await script.gate;
    const pick = (re: RegExp, kind: string, text: string, extra: Record<string, unknown> = {}) => {
      const l = input.lines.find((x) => x.side !== "seller" && re.test(x.text));
      return l ? [{ kind, line: l.n, quote: l.text.slice(0, 120), text, suggested: "confirmed", ...extra }] : [];
    };
    const findings = normalizeFindings({ findings: [...pick(/revenue/, "objective", "Grow revenue by nine percent"), ...pick(/ERP/, "mcp", "ERP Migration", { name: "ERP Migration" }), ...pick(/behind schedule/, "challenge", "The migration is behind schedule"), ...pick(/data platform/, "challenge", "There is no data platform")] }, input.lines);
    return { findings, summary: `heard ${findings.length}` };
  },
  async place(input, doc) {
    script.places++;
    return { decisions: input.items.map((it) => ({ item: it.index, parent_id: it.kind === "challenge" ? doc.nodes.find((n) => n.kind === "priority")?.id : undefined, parent_item: it.kind === "challenge" && !doc.nodes.some((n) => n.kind === "priority") ? input.items.find((x) => x.kind === "priority")?.index : undefined, confidence: 0.9 })) };
  },
});

const t = await setup({ mcp: true, overrides: { listenerModels: factory } });
const { call, store, summit } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const seller = await t.signUp("seller@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;
const sellerId = store.userByEmail("seller@example.com")!.id;
void summit;

const D1 = t.addDeal("summit", "Northwind AI Strategy");

function heldBoard(userId: string, deal: string, name: string, date: string) {
  const b = store.createBoard(userId, { opportunity_name: name, language: "en" });
  store.setCrmLink(b.id, { workspace: "summit", company_id: t.company.id, opportunity_id: deal });
  const s = store.createSession(userId, b.id, "upload");
  store.setConsent(userId, s.id, { checkbox: true });
  store.saveIntake(b.id, { workspace: "summit", opportunity_id: deal, text_hash: randomUUID(), speakers: { "client-1": { role: "client", name: "Anna Berg", title: "CEO" } } });
  store.addSegments(userId, s.id, [
    { speaker: "seller", start_ms: 0, end_ms: 2000, text: "Tell me what matters most to you this year." },
    { speaker: "client-1", start_ms: 2500, end_ms: 6500, text: CEO },
    { speaker: "client-1", start_ms: 7000, end_ms: 9000, text: ERP },
    { speaker: "client-1", start_ms: 9500, end_ms: 12000, text: LATE },
  ]);
  store.setSessionTimes(s.id, `${date}T09:00:00.000Z`, `${date}T09:45:00.000Z`);
  return b;
}
const board = heldBoard(ownerId, D1, "Northwind kickoff", "2026-11-01");

const rerun = async (cookie: string, body: Record<string, unknown> = {}, deal = D1) => {
  const started = await call(cookie, `/api/deal-cases/summit/${deal}/rerun-ingestion`, "POST", body);
  if (started.status !== 202) return { status: started.status, json: started.json, job: null as any };
  let job = started.json.job;
  for (let i = 0; i < 300 && job.status === "running"; i++) {
    await new Promise((r) => setTimeout(r, 20));
    job = (await call(cookie, `/api/case-jobs/${job.id}`)).json.job;
  }
  return { status: 202, json: started.json, job };
};
const view = async (cookie = owner, deal = D1) => (await call(cookie, `/api/deal-cases/summit/${deal}`)).json;
const treeOf = (v: any) => v.tree as { nodes: any[]; links: any[] };
const rawVersions = () => store.prepare("SELECT version, json, created_by FROM business_case ORDER BY version").all() as { version: number; json: string; created_by: string }[];

test("re-run ingestion is owner only; it reads the stored transcript with the two-step listener and saves the first version as a tree", async () => {
  assert.equal((await call(seller, `/api/deal-cases/summit/${D1}/rerun-ingestion`, "POST", {})).status, 403, "the same permission as Rebuild");
  assert.equal((await call("", `/api/deal-cases/summit/${D1}/rerun-ingestion`, "POST", {})).status, 401);
  assert.equal((await call(owner, `/api/deal-cases/summit/not-an-id/rerun-ingestion`, "POST", {})).status, 400);
  assert.equal((await call(owner, `/api/deal-cases/summit/${D1}/rerun-ingestion`, "POST", { board_id: 7 })).status, 400);
  const before = await view();
  assert.equal(before.can_rerun, true);
  assert.equal(before.tree, null, "no version yet");
  const out = await rerun(owner);
  assert.equal(out.job.status, "done", JSON.stringify(out.job));
  assert.equal(out.job.kind, "ingest");
  assert.equal(out.job.result.unchanged, false);
  assert.equal(out.job.result.version, 1);
  assert.deepEqual(out.job.result.report, { added: 3, moved: 0, unplaced: 0, removed: 0 });
  const v = await view();
  const nodes = treeOf(v).nodes;
  assert.deepEqual(nodes.map((n) => n.kind).sort(), ["challenge", "objective", "priority"]);
  const ch = nodes.find((n) => n.kind === "challenge");
  assert.equal(ch.parent_id, nodes.find((n) => n.kind === "priority").id, "the challenge hangs under the priority");
  assert.equal(ch.state, "confirmed");
  assert.equal(ch.evidence[0].meeting_board_id, board.id);
  assert.equal(ch.evidence[0].speaker.name, "Anna Berg");
  assert.equal(ch.evidence[0].time_ms, 9500, "the time into the meeting is kept");
  // Readers of the old shape still work: the case view carries the compatibility view with the same ids.
  assert.equal(v.business_case.case.corporate_objective.status, "confirmed");
  assert.equal(v.business_case.case.rows[0].challenge.id, ch.id);
  assert.equal(v.business_case.created_by, "user");
  assert.equal(v.can_rebuild, true);
});

test("re-run is idempotent: the same transcript again saves nothing and says nothing changed", async () => {
  const before = rawVersions();
  const out = await rerun(owner);
  assert.equal(out.job.status, "done");
  assert.equal(out.job.result.unchanged, true);
  assert.equal(out.job.result.version, 1);
  assert.deepEqual(out.job.result.report, { added: 0, moved: 0, unplaced: 0, removed: 0 });
  assert.deepEqual(rawVersions(), before, "no new version, and the stored one is untouched");
});

test("the seller's edits fold into one version of their own; a later re-run adds a NEW version, never deletes the old, and keeps what the seller placed", async () => {
  const v1 = rawVersions()[0].json;
  const nodes = treeOf(await view()).nodes;
  const ch = nodes.find((n) => n.kind === "challenge");
  const ob = nodes.find((n) => n.kind === "objective");
  const post = (body: Record<string, unknown>, cookie = owner) => call(cookie, `/api/deal-cases/summit/${D1}/tree`, "POST", body);
  // Validation and ownership.
  assert.equal((await post({ op: "dance" })).status, 400);
  assert.equal((await post({ op: "move", id: ch.id, parent_id: "nope" })).status, 404);
  assert.equal((await post({ op: "move", id: nodes.find((n) => n.kind === "priority").id, parent_id: ch.id })).status, 400, "a priority cannot hang under a challenge");
  assert.equal((await post({ op: "move", id: ch.id, parent_id: ch.id })).status, 400);
  assert.equal((await post({ op: "move", id: ch.id, parent_id: UNPLACED })).status, 200);
  assert.equal((await post({ op: "move", id: ch.id, parent_id: ob.id }, seller)).status, 404, "another seller sees no such case");
  // Move the challenge to the objective directly, link, edit, add.
  assert.equal((await post({ op: "place", id: ch.id, parent_id: ob.id })).status, 200);
  const edit = await post({ op: "edit", id: ch.id, text: "Seller's words", owner: "Maria" });
  assert.equal(edit.status, 200);
  const added = await post({ op: "add", kind: "challenge", parent_id: ob.id, text: "A thing we noticed ourselves" });
  const mine = added.json.tree.nodes.find((n: any) => n.text === "A thing we noticed ourselves");
  assert.equal(mine.state, "heard");
  assert.equal(mine.placed_by, "seller");
  assert.equal((await post({ op: "link", from: ch.id, to: mine.id, type: "same_root_cause" })).json.tree.links.length, 1);
  assert.equal((await post({ op: "link", from: ch.id, to: mine.id, type: "nonsense" })).status, 400);
  const versions = rawVersions();
  assert.equal(versions.length, 2, "all of those edits are one version, after the build's");
  assert.equal(versions[1].created_by, "user");
  assert.equal(versions[0].json, v1, "the first version is exactly as it was");
  // The meeting gained a line since (an edited transcript), so the listener has something new to hear.
  store.addSegments(ownerId, store.bundle(ownerId, board.id).sessions[0].id, [{ speaker: "client-1", start_ms: 13000, end_ms: 15000, text: "We also have no data platform to run it on at all" }]);
  const out = await rerun(owner);
  assert.equal(out.job.status, "done", JSON.stringify(out.job));
  assert.equal(out.job.result.version, 3, "a NEW version");
  assert.deepEqual(out.job.result.report, { added: 1, moved: 0, unplaced: 0, removed: 0 });
  assert.equal(rawVersions().length, 3);
  assert.equal(rawVersions()[0].json, v1, "the old versions stay");
  const now = treeOf(await view()).nodes;
  const kept = now.find((n) => n.id === ch.id);
  assert.equal(kept.text, "Seller's words", "the seller's words stay");
  assert.equal(kept.parent_id, ob.id, "and so does their placement: under the objective, not the priority the listener would pick");
  assert.equal(kept.owner, "Maria");
  assert.ok(now.some((n) => n.id === mine.id), "the seller's own item stays");
  assert.equal(treeOf(await view()).links.length, 1);
  assert.ok(now.some((n) => n.text === "There is no data platform"), "and the new line is heard");
  assert.equal(now.filter((n) => n.kind === "challenge" && n.text.includes("behind schedule")).length, 0, "no second copy of the item the seller took over");
  // The version list names each one.
  assert.deepEqual((await view()).versions.map((x: any) => x.version), [3, 2, 1]);
});
const UNPLACED = "unplaced";

test("only one run at a time: a second re-run, a build and a seller's edit are refused while it reads", async () => {
  let release!: () => void;
  script.gate = new Promise<void>((r) => (release = r));
  const started = await call(owner, `/api/deal-cases/summit/${D1}/rerun-ingestion`, "POST", {});
  assert.equal(started.status, 202);
  for (let i = 0; i < 100 && !script.hears; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal((await call(owner, `/api/deal-cases/summit/${D1}/rerun-ingestion`, "POST", {})).status, 409);
  assert.equal((await call(owner, `/api/deal-cases/summit/${D1}/rebuild`, "POST", {})).status, 409);
  const ch = treeOf(await view()).nodes[0];
  assert.equal((await call(owner, `/api/deal-cases/summit/${D1}/tree`, "POST", { op: "edit", id: ch.id, text: "x" })).status, 409);
  assert.ok((await view()).building, "the page says it is busy");
  script.gate = null;
  release();
  let job = started.json.job;
  for (let i = 0; i < 300 && job.status === "running"; i++) {
    await new Promise((r) => setTimeout(r, 20));
    job = (await call(owner, `/api/case-jobs/${job.id}`)).json.job;
  }
  assert.equal(job.status, "done");
  assert.equal(job.result.unchanged, true);
});

test("a re-run of one meeting names it; a meeting that is not on the case is refused", async () => {
  const other = heldBoard(sellerId, D1, "Seller's board", "2026-11-02");
  const bad = await rerun(owner, { board_id: other.id });
  assert.equal(bad.job.status, "error");
  assert.match(bad.job.error, /not on this case/);
  const ok = await rerun(owner, { board_id: board.id });
  assert.equal(ok.job.status, "done");
  assert.equal(ok.job.result.meetings, 1);
});

// ---------- the live tree ----------

test("live: the saved tree with the meeting listened into it; only new lines are read; ending a real meeting runs the whole-meeting pass", async () => {
  const D2 = t.addDeal("summit", "Live deal");
  const live0 = heldBoard(ownerId, D2, "Live board", "2026-11-03");
  const dc = (await call(owner, `/api/deal-cases/summit/${D2}`)).json;
  assert.equal(dc.deal_case, null);
  // A case exists once the deal is opened for a meeting.
  const made = store.dealCases.ensure(ownerId, { workspace: "summit", opportunity_id: D2, company_id: t.company.id, title: "Live deal" })!.row;
  store.dealCases.linkBoards(made);
  const lv = store.live.create({ owner_id: ownerId, workspace: "summit", opportunity_id: D2, deal_case_id: made.id, mode: "real", board_id: live0.id });
  script.hears = 0;
  const first = await call(owner, `/api/live/${lv.id}/case`, "POST", {});
  assert.equal(first.status, 200, JSON.stringify(first.json));
  const tree = first.json.tree;
  assert.deepEqual(tree.nodes.map((n: any) => n.kind).sort(), ["challenge", "objective", "priority"]);
  const ch = tree.nodes.find((n: any) => n.kind === "challenge");
  assert.equal(first.json.tree_marks[ch.id], "confirmed");
  assert.equal(first.json.tree_focus, ch.id, "the live view opens the branch being discussed");
  assert.equal(script.hears, 1);
  // Nothing saved to the case yet.
  assert.equal(store.dealCases.latest(made.id), null);
  const again = await call(owner, `/api/live/${lv.id}/case`, "POST", {});
  assert.equal(script.hears, 1, "no new lines: nothing is read again");
  assert.equal(again.json.tree.nodes.length, 3);
  // The meeting ends: the whole-meeting pass saves the tree as a version of the case, in the background.
  const ended = await call(owner, `/api/live/${lv.id}/end`, "POST", {});
  assert.equal(ended.status, 200);
  for (let i = 0; i < 200 && !store.dealCases.latest(made.id); i++) await new Promise((r) => setTimeout(r, 25));
  const saved = store.dealCases.latest(made.id);
  assert.ok(saved, "the pass saved a version");
  assert.equal(saved!.created_by, "meeting");
  assert.equal(saved!.tree.nodes.length, 3);
});

// ---------- the bot tool ----------

type Json = Record<string, any>;
let rpc = 1;
async function tool(token: string, name: string, args: Json = {}) {
  const res = await fetch(`${t.base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name, arguments: args } }) });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Json) : {};
  const result = json.result ?? {};
  const refused = res.status >= 400 || Boolean(json.error) || Boolean(result.isError);
  let data: Json | null = null;
  try { data = result.content?.[1]?.text ? JSON.parse(result.content[1].text) : null; } catch { /* not json */ }
  return { refused, text: String(result.content?.[0]?.text ?? JSON.stringify(json)), data };
}
const lock = async (cookie: string, bot: { id: string }, workspaces: string[]) => assert.equal((await call(cookie, `/api/bots/${bot.id}/lane`, "PUT", { lane: { purpose: "Case reading", allowed_actions: ["report_activity"], workspaces } })).status, 200);

test("rerun_ingestion: a locked lane that binds the workspace, the owner's permission, the same wall as the other bot tools", async () => {
  const D3 = t.addDeal("summit", "Bot deal");
  heldBoard(ownerId, D3, "Bot board", "2026-11-04");
  const harborDeal = t.addDeal("harbor", "Harbor deal");
  const unlocked = await t.makeBot(owner, "Unlocked");
  const gBot = await t.makeBot(owner, "Summit bot");
  const aBot = await t.makeBot(owner, "Harbor bot");
  const sBot = await t.makeBot(seller, "Seller's bot");
  await lock(owner, gBot, ["summit"]);
  await lock(owner, aBot, ["harbor"]);
  await lock(seller, sBot, ["summit"]);
  assert.equal((await tool(unlocked.token, "rerun_ingestion", { deal_id: D3, workspace: "summit" })).refused, true, "an unlocked lane is refused");
  assert.equal((await tool(aBot.token, "rerun_ingestion", { deal_id: D3, workspace: "summit" })).refused, true, "a workspace the lane does not bind is refused");
  assert.equal((await tool(aBot.token, "rerun_ingestion", { deal_id: D3 })).refused, true, "a deal of another workspace is not found through this lane's workspace");
  assert.equal((await tool(sBot.token, "rerun_ingestion", { deal_id: D3, workspace: "summit" })).refused, true, "only the owner's bots: the same permission as Rebuild");
  assert.equal((await tool(owner.replace("kritt_session=", ""), "rerun_ingestion", { deal_id: D3 })).refused, true, "not a token");
  assert.equal(store.dealCases.byDeal("summit", D3), null, "every refusal above touched nothing");
  const ok = await tool(gBot.token, "rerun_ingestion", { deal_id: D3, workspace: "summit" });
  assert.equal(ok.refused, false, ok.text);
  assert.equal(ok.data!.status, "done");
  assert.equal(ok.data!.result.report.added, 3);
  const dc = store.dealCases.byDeal("summit", D3)!;
  assert.equal(store.dealCases.latest(dc.id)!.version, 1);
  const again = await tool(gBot.token, "rerun_ingestion", { deal_id: D3, workspace: "summit" });
  assert.equal(again.data!.result.unchanged, true, "calling again changes nothing");
  void harborDeal;
  // A bot reaches the case only through its tool: the HTTP routes refuse its token.
  assert.equal((await call(gBot.token, `/api/deal-cases/summit/${D3}/rerun-ingestion`, "POST", {})).status, 403);
  assert.equal((await call(gBot.token, `/api/deal-cases/summit/${D3}/tree`, "POST", { op: "add", kind: "challenge", text: "x" })).status, 403);
});

// ---------- the store ----------

test("store: an old document reads as itself and as a tree, a tree document reads as its old-shape view, an export carries both, edits fold only into edits", async () => {
  const { emptyBusinessCase } = await import("../src/business-case-model.ts");
  const { fromLegacy, toLegacy } = await import("../src/case-tree.ts");
  const dc = store.dealCases.ensure(ownerId, { workspace: "summit", opportunity_id: randomUUID(), company_id: null, title: "Store deal" })!.row;
  const old = emptyBusinessCase();
  const v1 = store.dealCases.save(dc.id, old, "migration");
  assert.deepEqual(v1.json, old, "an old document is returned as stored");
  assert.equal(v1.tree.model_version, 2);
  const tree = fromLegacy(old);
  const v2 = store.dealCases.save(dc.id, tree, "user");
  assert.deepEqual(v2.json, toLegacy(tree));
  assert.equal((store.dealCases.latest(dc.id)!.tree as { manual?: boolean }).manual, undefined);
  const exported = store.dealCases.exportFor(ownerId).find((c) => c.deal_case.id === dc.id)!.business_case as { legacy?: unknown }[];
  assert.equal(exported[0].legacy, undefined);
  assert.ok(exported[1].legacy, "a tree version also exports its old-shape view");
  // The first edit after a build is a new version; later edits fold into it; a build in between ends the run.
  const e1 = store.dealCases.saveEdit(dc.id, v2.tree);
  const e2 = store.dealCases.saveEdit(dc.id, e1.tree);
  assert.equal(e1.version, 3);
  assert.equal(e2.version, 3);
  const b = store.dealCases.save(dc.id, e2.tree, "meeting");
  assert.equal(store.dealCases.saveEdit(dc.id, b.tree).version, b.version + 1, "an edit never overwrites a version built by a build or a re-run");
});

// ---------- nothing to read ----------

test("re-run where nothing could be read and no version exists says why (no meeting, no transcript, nothing usable), and saves nothing", async () => {
  const none = t.addDeal("summit", "No meetings yet");
  const a = await rerun(owner, {}, none);
  assert.equal(a.job.status, "done", JSON.stringify(a.job));
  assert.deepEqual([a.job.result.version, a.job.result.unchanged, a.job.result.reason], [0, true, "no_meeting"]);
  const onlySeller = t.addDeal("summit", "Seller talked alone");
  const b = store.createBoard(ownerId, { opportunity_name: "Seller only", language: "en" });
  store.setCrmLink(b.id, { workspace: "summit", company_id: t.company.id, opportunity_id: onlySeller });
  const s = store.createSession(ownerId, b.id, "upload");
  store.setConsent(ownerId, s.id, { checkbox: true });
  store.addSegments(ownerId, s.id, [{ speaker: "seller", start_ms: 0, end_ms: 1000, text: "Hello, thanks for your time today." }]);
  const c = await rerun(owner, {}, onlySeller);
  assert.equal(c.job.result.reason, "nothing_heard", "one speaker and no split: the line is read, and nothing in it is usable");
  const noText = t.addDeal("summit", "Empty transcript");
  const e = store.createBoard(ownerId, { opportunity_name: "Empty", language: "en" });
  store.setCrmLink(e.id, { workspace: "summit", company_id: t.company.id, opportunity_id: noText });
  const d = await rerun(owner, {}, noText);
  assert.equal(d.job.result.reason, "no_transcript");
  for (const deal of [none, onlySeller, noText]) assert.equal(store.dealCases.latest(store.dealCases.byDeal("summit", deal)!.id), null, "no empty version is saved");
});

test("live cost: a refresh with no new client lines makes no model call; a new line costs one hear and at most one place", async () => {
  const D = t.addDeal("summit", "Cost deal");
  const lb = heldBoard(ownerId, D, "Cost board", "2026-11-06");
  const made = store.dealCases.ensure(ownerId, { workspace: "summit", opportunity_id: D, company_id: t.company.id, title: "Cost deal" })!.row;
  store.dealCases.linkBoards(made);
  const lv = store.live.create({ owner_id: ownerId, workspace: "summit", opportunity_id: D, deal_case_id: made.id, mode: "real", board_id: lb.id });
  script.hears = 0;
  script.places = 0;
  await call(owner, `/api/live/${lv.id}/case`, "POST", {});
  assert.deepEqual([script.hears, script.places], [1, 1]);
  await call(owner, `/api/live/${lv.id}/case`, "POST", {});
  assert.deepEqual([script.hears, script.places], [1, 1], "nothing new: nothing called");
  store.addSegments(ownerId, store.bundle(ownerId, lb.id).sessions[0].id, [{ speaker: "client-1", start_ms: 20000, end_ms: 22000, text: "We also have no data platform to run it on at all" }]);
  // The page refreshes at most every 15 s; force past the cache by asking at the end.
  store.live.finish(lv.id, {});
  await call(owner, `/api/live/${lv.id}/case`, "POST", {}).catch(() => null);
  assert.ok(script.hears - 1 <= 1 && script.places - 1 <= 1, `at most one hear and one place for the new line (hears ${script.hears}, places ${script.places})`);
});
