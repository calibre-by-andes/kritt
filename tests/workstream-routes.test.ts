// Account workstreams over HTTP and MCP: who may read and write (the owner, a partner, a held associate in and outside the space, a viewer, another
// workspace, a bot with and without the lane action), the proposals a meeting makes after it ends, and the one-click confirm. Synthetic data only.
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./bot-fixture.ts";

type Json = Record<string, any>;
let proposeCalls = 0;
// The model that reads a finished meeting, stood in: it proposes what the transcript says, citing the client's own line.
const workModels = () => ({
  async read(input: { lines: { n: number; side: string; text: string }[]; open: { id: string; title: string }[] }) {
    proposeCalls++;
    const said = input.lines.find((l) => l.side !== "seller" && /host/i.test(l.text));
    if (!said) return { proposals: [] };
    const target = input.open.find((w) => /Peer group/i.test(w.title));
    return {
      proposals: [
        { action: "new", line: said.n, quote: said.text.slice(0, 40), title: "Supplier day, Bergen", kind: "event", status: "agreed", owner_them: "Maria Test", due: "2027-01-13" },
        ...(target ? [{ action: "update", workstream_id: target.id, line: said.n, quote: said.text.slice(0, 40), status: "agreed" }] : []),
        { action: "new", line: said.n, quote: "words nobody said at all", title: "Invented work" },
      ],
    };
  },
});
const t = await setup({ legacy: false, mcp: true, overrides: { workModels } });
const { call, store } = t;
test.after(() => t.close());

const owner = await t.signUp("owner@example.com");
const a1 = await t.signUp("assoc-one@example.com"); //  harbor, space A, associate
const vw = await t.signUp("viewer@example.com"); //    harbor, space A, viewer
const a2 = await t.signUp("assoc-two@example.com"); // harbor, space B, associate
const gx = await t.signUp("summit-assoc@example.com"); // summit, space G
const pa = await t.signUp("partner@example.com"); //   partner of harbor
const id = (email: string) => store.userByEmail(email)!.id;
const ownerId = id("owner@example.com");
for (const e of ["assoc-one@example.com", "viewer@example.com", "assoc-two@example.com", "summit-assoc@example.com", "partner@example.com"]) store.database.prepare("UPDATE users SET oidc_sub = ? WHERE email = ?").run(`sub-${e}`, e);

const mk = async (cookie: string, path: string, body: Json) => {
  const r = await call(cookie, path, "POST", body);
  assert.ok(r.status === 200 || r.status === 201, `${path}: ${r.status} ${r.text}`);
  return r.json as Json;
};
const spaceA = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Sales A", brand: "harbor" });
const spaceB = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Intern B", brand: "neutral" });
const spaceG = await mk(owner, "/api/spaces", { workspace: "summit", name: "Summit G" });
for (const [space, email, role] of [[spaceA, "assoc-one@example.com", "associate"], [spaceA, "viewer@example.com", "viewer"], [spaceB, "assoc-two@example.com", "associate"], [spaceG, "summit-assoc@example.com", "associate"]] as const) await mk(owner, `/api/spaces/${space.id}/members`, { email, role });
await mk(owner, "/api/workspaces/harbor/partners", { email: "partner@example.com" });

const DEAL = { A: t.addDeal("harbor", "Alpha Test deal"), B: t.addDeal("harbor", "Bravo Test deal"), G: t.addDeal("summit", "Gamma Test deal") };
store.spaces.placeDeal("harbor", DEAL.A, spaceA.id, ownerId);
store.spaces.placeDeal("harbor", DEAL.B, spaceB.id, ownerId);
store.spaces.placeDeal("summit", DEAL.G, spaceG.id, ownerId);
const url = (ws: string, deal: string, tail = "workstreams") => `/api/crm/${ws}/deals/${deal}/${tail}`;
const body = (o: Json = {}) => ({ title: "Intro to the CFO", kind: "introduction", status: "agreed", due: "2026-12-20", ...o });

test("the owner adds, lists and changes workstreams; bad input is a 400; a deal id of the other workspace is a 404; no space id is ever shown", async () => {
  const made = await call(owner, url("harbor", DEAL.A), "POST", body());
  assert.equal(made.status, 201, made.text);
  const w = made.json.workstream;
  assert.deepEqual([w.title, w.status, w.open, w.due], ["Intro to the CFO", "agreed", true, "2026-12-20"]);
  const list = await call(owner, url("harbor", DEAL.A));
  assert.equal(list.status, 200);
  assert.deepEqual([list.json.open_count, list.json.can_write, list.json.next_due.id, list.json.workstreams.length, list.json.proposals.length], [1, true, w.id, 1, 0]);
  const patched = await call(owner, url("harbor", DEAL.A, `workstreams/${w.id}`), "PATCH", { status: "scheduled", owner_us: "Anna Test" });
  assert.deepEqual([patched.status, patched.json.workstream.status, patched.json.workstream.owner_us], [200, "scheduled", "Anna Test"]);
  assert.equal((await call(owner, url("harbor", DEAL.A), "POST", { title: "" })).status, 400);
  assert.equal((await call(owner, url("harbor", DEAL.A), "POST", body({ kind: "party" }))).status, 400);
  assert.equal((await call(owner, url("harbor", DEAL.A, `workstreams/${w.id}`), "PATCH", {})).status, 400);
  assert.equal((await call(owner, url("harbor", DEAL.A, "workstreams/wk_missing"), "PATCH", { status: "done" })).status, 404);
  assert.equal((await call(owner, url("summit", DEAL.A), "POST", body())).status, 404, "the harbor deal id read through summit is in no summit CRM");
  assert.equal((await call(owner, url("summit", DEAL.A))).json.workstreams.length, 0, "and holds no rows");
  assert.equal((await call(owner, url("nowhere", DEAL.A))).status, 400);
  assert.equal((await call(owner, url("harbor", "not-an-id"))).status, 400);
  assert.doesNotMatch(list.text + made.text + patched.text, /space_id|spc-|created_by|owner_id/, "no space or owner id in any answer");
  assert.equal((await call("", url("harbor", DEAL.A))).status, 401);
});

test("a held associate works in their own space only; another space, another workspace and a viewer's write are all 404", async () => {
  assert.equal((await call(a1, url("harbor", DEAL.A), "POST", body({ title: "Associate work" }))).status, 201);
  assert.equal((await call(a1, url("harbor", DEAL.A))).json.can_write, true);
  assert.equal((await call(a1, url("harbor", DEAL.B))).status, 404, "a deal of another space");
  assert.equal((await call(a1, url("harbor", DEAL.B), "POST", body())).status, 404);
  assert.equal((await call(a1, url("summit", DEAL.G))).status, 404, "another workspace");
  assert.equal((await call(a2, url("harbor", DEAL.A))).status, 404);
  assert.equal((await call(gx, url("harbor", DEAL.A))).status, 404);
  const view = await call(vw, url("harbor", DEAL.A));
  assert.equal(view.status, 200, "a viewer reads");
  assert.equal(view.json.can_write, false);
  assert.equal((await call(vw, url("harbor", DEAL.A), "POST", body())).status, 404, "and never writes");
  const w = view.json.workstreams[0];
  assert.equal((await call(vw, url("harbor", DEAL.A, `workstreams/${w.id}`), "PATCH", { status: "done" })).status, 404);
  assert.equal((await call(gx, url("summit", DEAL.G), "POST", body({ title: "Summit work" }))).status, 201);
  assert.equal((await call(gx, url("summit", DEAL.G))).json.workstreams.length, 1);
  assert.equal((await call(owner, url("summit", DEAL.G))).json.workstreams.length, 1, "the owner sees the space's rows");
});

test("a partner works across the workspace, and only in it", async () => {
  assert.equal((await call(pa, url("harbor", DEAL.B), "POST", body({ title: "Partner work" }))).status, 201);
  assert.equal((await call(pa, url("harbor", DEAL.A))).status, 200);
  assert.equal((await call(pa, url("summit", DEAL.G))).status, 404);
  assert.equal((await call(pa, url("summit", DEAL.G), "POST", body())).status, 404);
});

test("the Twenty deal must exist in the workspace for a write; a made-up id writes nothing", async () => {
  const before = Number((store.prepare("SELECT COUNT(*) AS n FROM workstreams").get() as { n: number }).n);
  assert.equal((await call(owner, url("harbor", "99999999-9999-4999-8999-999999999999"), "POST", body())).status, 404);
  assert.equal(Number((store.prepare("SELECT COUNT(*) AS n FROM workstreams").get() as { n: number }).n), before);
});

// ---------- the bot ----------

type Tool = { refused: boolean; text: string; data: Json | null };
let rpcId = 1;
async function tool(token: string, name: string, args: Json = {}): Promise<Tool> {
  const res = await fetch(`${t.base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }) });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Json) : {};
  const result = json.result ?? {};
  let data: Json | null = null;
  try { data = result.content?.[1]?.text ? JSON.parse(result.content[1].text) : null; } catch { /* not json */ }
  return { refused: res.status >= 400 || Boolean(json.error) || Boolean(result.isError), text: String(result.content?.[0]?.text ?? JSON.stringify(json)), data };
}
const lane = (bot: { id: string }, workspaces: string[], actions: string[], space?: string) => call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { purpose: "Proposes work", why: "Finds work in calls", allowed_actions: actions, workspaces, ...(space ? { space_id: space } : {}) } });

test("propose_workstream: a locked lane that binds the workspace and lists the action; it only proposes; a person confirms; a bot never decides", async () => {
  const unlocked = await t.makeBot(owner, "Unlocked");
  const noAct = await t.makeBot(owner, "No action");
  const wrongWs = await t.makeBot(owner, "Wrong workspace");
  const ok = await t.makeBot(owner, "Scribe");
  assert.equal((await lane(noAct, ["harbor"], ["report_activity"])).status, 200);
  assert.equal((await lane(wrongWs, ["summit"], ["propose_workstream"])).status, 200);
  assert.equal((await lane(ok, ["harbor"], ["propose_workstream"])).status, 200);
  const args = { deal_id: DEAL.A, workspace: "harbor", title: "Founders dinner in Oslo", kind: "event", status: "idea", note: "Raised in the call of 2026-12-01" };
  assert.equal((await tool(unlocked.token, "propose_workstream", args)).refused, true, "an unlocked lane");
  assert.equal((await tool(noAct.token, "propose_workstream", args)).refused, true, "a lane without the action (off by default)");
  assert.equal((await tool(wrongWs.token, "propose_workstream", args)).refused, true, "a workspace the lane does not bind");
  assert.equal(Number((store.prepare("SELECT COUNT(*) AS n FROM workstream_proposals").get() as { n: number }).n), 0, "every refusal touched nothing");
  const made = await tool(ok.token, "propose_workstream", args);
  assert.equal(made.refused, false, made.text);
  assert.deepEqual([made.data!.status, made.data!.kind, made.data!.created], ["pending", "new", true]);
  assert.doesNotMatch(JSON.stringify(made.data), /space_id|spc-/, "a bot never sees a space id");
  assert.equal((await call(owner, url("harbor", DEAL.A))).json.workstreams.some((w: Json) => w.title === "Founders dinner in Oslo"), false, "nothing is written until a person confirms");
  const replay = await tool(ok.token, "propose_workstream", args);
  assert.deepEqual([replay.data!.proposal_id, replay.data!.created], [made.data!.proposal_id, false]);
  // What the person sees, and decides.
  const seen = (await call(owner, url("harbor", DEAL.A))).json.proposals.find((p: Json) => p.id === made.data!.proposal_id);
  assert.deepEqual([seen.kind, seen.proposed_by, seen.bot, seen.quote, seen.payload.title], ["new", "bot", "Scribe", "Raised in the call of 2026-12-01", "Founders dinner in Oslo"]);
  const botDecide = await call(ok.token, url("harbor", DEAL.A, `workstream-proposals/${made.data!.proposal_id}/confirm`), "POST", {});
  assert.equal(botDecide.status, 403, "a bot cannot confirm");
  assert.equal((await call(ok.token, url("harbor", DEAL.A), "POST", body())).status, 403, "a bot writes no workstream over REST either");
  assert.equal((await call(a2, url("harbor", DEAL.A, `workstream-proposals/${made.data!.proposal_id}/confirm`), "POST", {})).status, 404, "a person outside the space cannot decide");
  assert.equal((await call(vw, url("harbor", DEAL.A, `workstream-proposals/${made.data!.proposal_id}/confirm`), "POST", {})).status, 404, "a viewer cannot decide");
  const confirmed = await call(a1, url("harbor", DEAL.A, `workstream-proposals/${made.data!.proposal_id}/confirm`), "POST", {});
  assert.equal(confirmed.status, 200, confirmed.text);
  assert.deepEqual([confirmed.json.workstream.title, confirmed.json.workstream.status, confirmed.json.proposal.status], ["Founders dinner in Oslo", "idea", "confirmed"]);
  assert.equal((await call(a1, url("harbor", DEAL.A, `workstream-proposals/${made.data!.proposal_id}/confirm`), "POST", {})).status, 409, "decided once");
  // A bot reads what its lane reaches, and sees no proposals.
  const read = await call(ok.token, url("harbor", DEAL.A));
  assert.equal(read.status, 200);
  assert.deepEqual([read.json.can_write, read.json.proposals.length], [false, 0]);
  assert.equal((await call(ok.token, url("summit", DEAL.G))).status, 403, "a workspace outside its lane");
  assert.equal((await tool(ok.token, "propose_workstream", { deal_id: DEAL.G, workspace: "summit", title: "x" })).refused, true);
  assert.equal((await tool(ok.token, "propose_workstream", { deal_id: "99999999-9999-4999-8999-999999999999", workspace: "harbor", title: "Ghost deal" })).refused, true, "a deal that is not in this workspace's CRM");
});

test("a bot bound to a space proposes only in that space", async () => {
  const bound = await t.makeBot(owner, "Bound scribe");
  assert.equal((await lane(bound, ["harbor"], ["propose_workstream"], spaceA.id)).status, 200);
  assert.equal((await tool(bound.token, "propose_workstream", { deal_id: DEAL.A, workspace: "harbor", title: "In its space" })).refused, false);
  assert.equal((await tool(bound.token, "propose_workstream", { deal_id: DEAL.B, workspace: "harbor", title: "Outside its space" })).refused, true);
  assert.equal((await call(bound.token, url("harbor", DEAL.B))).status, 404, "it reads nothing outside its space either");
  assert.equal(store.workstreams.pending(ownerId, "harbor", DEAL.B).some((p) => (p.payload as Json).title === "Outside its space"), false);
});

// ---------- after a real meeting ----------

const D = t.addDeal("harbor", "Fjord delivery");
store.spaces.placeDeal("harbor", D, spaceA.id, ownerId);
const company = { id: null as string | null };
store.dealCases.ensure(ownerId, { workspace: "harbor", opportunity_id: D, company_id: company.id, title: "Fjord delivery" });
function say(boardId: string, lines: { speaker: string; text: string }[]) {
  const session = store.createSession(ownerId, boardId, "video");
  store.setConsent(ownerId, session.id, { checkbox: true });
  let at = 0;
  store.addSegments(ownerId, session.id, lines.map((l) => ({ speaker: l.speaker, start_ms: (at += 3000), end_ms: at + 2500, text: l.text, channel: l.speaker === "seller" ? "mic" : "tab" })));
}
const waitFor = async (check: () => boolean | Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await check()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

test("after a real meeting ends, what the client agreed becomes pending proposals with their quote; the owner confirms each with one click; and ending it again adds none", async () => {
  const peer = await call(owner, url("harbor", D), "POST", body({ title: "Peer group", kind: "peer_group", status: "proposed" }));
  assert.equal(peer.status, 201);
  const made = (await call(owner, `/api/deal-cases/harbor/${D}/live`, "POST", { mode: "real", meeting_type: "delivery", goal: "Written yes to host" })).json;
  assert.equal(made.meeting.type, "delivery");
  say(made.meeting.board_id, [
    { speaker: "seller", text: "Would you host the peer event at your offices in Bergen in January?" },
    { speaker: "Maria Test", text: "Yes, we will host the peer event on 13 January." },
  ]);
  const before = proposeCalls;
  const ended = await call(owner, `/api/live/${made.meeting.id}/end`, "POST", {});
  assert.equal(ended.status, 200, ended.text);
  assert.equal(await waitFor(() => proposeCalls > before), true, "the listener read the meeting");
  const seen = await waitFor(async () => (await call(owner, url("harbor", D))).json.proposals.length >= 2);
  assert.equal(seen, true);
  const view = (await call(owner, url("harbor", D))).json;
  const kinds = view.proposals.map((p: Json) => [p.kind, p.payload.title ?? p.workstream_title, p.proposed_by, p.meeting_id === made.meeting.id]);
  assert.deepEqual(kinds, [["new", "Supplier day, Bergen", "listener", true], ["update", "Peer group", "listener", true]], "the invented one was dropped: its quote is not in the transcript");
  assert.match(view.proposals[0].quote, /^Yes, we will host/);
  assert.equal(view.workstreams.length, 1, "nothing was confirmed yet");
  assert.equal(view.workstreams[0].status, "proposed");
  // A held associate of the space may confirm; one click each.
  const first = await call(a1, url("harbor", D, `workstream-proposals/${view.proposals[0].id}/confirm`), "POST", {});
  assert.equal(first.status, 200, first.text);
  assert.deepEqual([first.json.workstream.title, first.json.workstream.status, first.json.workstream.owner_them, first.json.workstream.due], ["Supplier day, Bergen", "agreed", "Maria Test", "2027-01-13"]);
  const second = await call(owner, url("harbor", D, `workstream-proposals/${view.proposals[1].id}/confirm`), "POST", {});
  assert.equal(second.json.workstream.status, "agreed");
  const after = (await call(owner, url("harbor", D))).json;
  assert.deepEqual([after.proposals.length, after.open_count], [0, 2]);
  // The log says where each change came from.
  const log = store.workstreams.changes(ownerId, "harbor", D).filter((c) => c.source === "proposal");
  assert.equal(log.length, 2);
  assert.ok(log.every((c) => c.meeting_id === made.meeting.id));
  // Ending the same meeting again proposes nothing more; a dismissed proposal stays dismissed.
  await call(owner, `/api/live/${made.meeting.id}/end`, "POST", {});
  assert.equal((await call(owner, url("harbor", D))).json.proposals.length, 0);
});

test("a meeting with nothing said proposes nothing, and the model is not even asked", async () => {
  const D2 = t.addDeal("harbor", "Quiet deal");
  store.dealCases.ensure(ownerId, { workspace: "harbor", opportunity_id: D2, company_id: null, title: "Quiet deal" });
  const made = (await call(owner, `/api/deal-cases/harbor/${D2}/live`, "POST", { mode: "real" })).json;
  const before = proposeCalls;
  await call(owner, `/api/live/${made.meeting.id}/end`, "POST", {});
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(proposeCalls, before);
  assert.equal(store.workstreams.pending(ownerId, "harbor", D2).length, 0);
  // Practice is never read: simulating needs the model, which this server does not have, so it cannot even start.
  assert.equal((await call(owner, `/api/deal-cases/harbor/${D2}/live`, "POST", { mode: "sim" })).status, 503);
});

test("a bot is told the real status of its proposal: a replay of a pending one says pending, and after a person dismisses it the same proposal is a new pending one", async () => {
  const bot = await t.makeBot(owner, "Status scribe");
  assert.equal((await lane(bot, ["harbor"], ["propose_workstream"])).status, 200);
  const args = { deal_id: DEAL.A, workspace: "harbor", title: "Supplier day, Bergen", kind: "event" };
  const one = await tool(bot.token, "propose_workstream", args);
  assert.deepEqual([one.data!.created, one.data!.status], [true, "pending"]);
  const replay = await tool(bot.token, "propose_workstream", args);
  assert.deepEqual([replay.data!.created, replay.data!.status, replay.data!.proposal_id], [false, "pending", one.data!.proposal_id]);
  assert.match(replay.text, /still waits/);
  assert.equal((await call(owner, url("harbor", DEAL.A, `workstream-proposals/${one.data!.proposal_id}/dismiss`), "POST", {})).status, 200);
  const again = await tool(bot.token, "propose_workstream", args);
  assert.deepEqual([again.data!.created, again.data!.status], [true, "pending"], "dismissed: a new proposal, not the old row");
  assert.notEqual(again.data!.proposal_id, one.data!.proposal_id);
  assert.match(again.text, /^Proposed\./);
});

test("a person who cannot open the owner's meeting sees a pending proposal without its quote; the owner and a member of the space see it", async () => {
  store.database.prepare("UPDATE users SET seat = 'legacy' WHERE email = 'viewer@example.com'").run();
  const bot = await t.makeBot(owner, "Quote scribe");
  assert.equal((await lane(bot, ["harbor"], ["propose_workstream"])).status, 200);
  const made = await tool(bot.token, "propose_workstream", { deal_id: DEAL.A, workspace: "harbor", title: "Quote check", note: "Maria said so in the call" });
  assert.equal(made.refused, false, made.text);
  const quoteSeenBy = async (cookie: string) => ((await call(cookie, url("harbor", DEAL.A))).json.proposals as Json[]).find((p) => p.id === made.data!.proposal_id)?.quote;
  assert.equal(await quoteSeenBy(owner), "Maria said so in the call");
  assert.equal(await quoteSeenBy(a1), "Maria said so in the call");
  assert.equal(await quoteSeenBy(pa), "Maria said so in the call");
  assert.equal(await quoteSeenBy(vw), "", "a legacy person who cannot open the meeting gets the proposal without the quote");
  assert.equal(((await call(vw, url("harbor", DEAL.A))).json.proposals as Json[]).some((p) => p.id === made.data!.proposal_id), true, "but still sees the proposal");
  store.database.prepare("UPDATE users SET seat = NULL WHERE email = 'viewer@example.com'").run();
});

test("confirming a change over HTTP is a 409 once the workstream was edited after the proposal", async () => {
  const made = await call(owner, url("harbor", DEAL.B), "POST", body({ title: "Edited under the proposal", status: "proposed" }));
  const w = made.json.workstream;
  const bot = await t.makeBot(owner, "Change scribe");
  assert.equal((await lane(bot, ["harbor"], ["propose_workstream"])).status, 200);
  const p = await tool(bot.token, "propose_workstream", { deal_id: DEAL.B, workspace: "harbor", workstream_id: w.id, status: "agreed" });
  assert.equal(p.refused, false, p.text);
  store.database.prepare("UPDATE workstreams SET next_step = 'edited', updated_at = '2999-01-01T00:00:00.000Z' WHERE id = ?").run(w.id);
  const out = await call(owner, url("harbor", DEAL.B, `workstream-proposals/${p.data!.proposal_id}/confirm`), "POST", {});
  assert.equal(out.status, 409, out.text);
  assert.equal((await call(owner, url("harbor", DEAL.B))).json.workstreams.find((x: Json) => x.id === w.id).status, "proposed");
  assert.equal((await call(owner, url("harbor", DEAL.B, `workstream-proposals/${p.data!.proposal_id}/dismiss`), "POST", {})).status, 200);
});
