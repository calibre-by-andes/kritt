// What the listener proposes after a meeting: only what a client line says word for word, only changes to open work that differ from what it holds,
// real days only, no duplicates, at most eight. The model is a stand-in. Synthetic data only.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { callCost } from "../src/ask.ts";
import { loadConfig } from "../src/config.ts";
import type { Line } from "../src/meeting-findings.ts";
import type { PrepAi } from "../src/prep-ai.ts";
import { openStore } from "../src/store.ts";
import { createLlmWorkModels, grounds, LISTEN_LINES, MAX_PROPOSALS, normalizeWorkProposals, proposeWorkstreams } from "../src/workstream-listener.ts";
import type { Workstream } from "../src/workstream-model.ts";

const L = (n: number, side: Line["side"], text: string): Line => ({ n, side, name: "", title: "", text });
const lines = [
  L(1, "seller", "Would you host the peer event in January?"),
  L(2, "client", "Yes, we will host the peer event on 13 January, Maria will own it on our side."),
  L(3, "client", "Send me the draft agenda by Friday please."),
];
const W = (id: string, title: string, o: Partial<Workstream> = {}): Workstream => ({ id, workspace: "harbor", space_id: null, opportunity_id: "d", kind: "event", title, owner_us: "", owner_them: "", status: "proposed", next_step: "", due: null, proof_ref: "", created_by: "u", created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", ...o });
const open = [W("w_peer", "Peer group"), W("w_kick", "Kickoff", { status: "agreed", owner_them: "Ola Test" })];
const N = (o: Record<string, unknown>) => ({ action: "new", line: 2, quote: "we will host the peer event on 13 January", title: "Supplier day", ...o });

test("a proposal needs a client line and a word-for-word quote from it; a seller line, a made-up quote and no quote are dropped", () => {
  const out = normalizeWorkProposals({ proposals: [N({}), N({ title: "Seller idea", line: 1, quote: "Would you host the peer event in January?" }), N({ title: "Invented", quote: "we never said this at all" }), N({ title: "Quoteless", quote: "" })] }, lines, open);
  assert.deepEqual(out.map((p) => p.fields.title), ["Supplier day"]);
  assert.equal(out[0].quote, "we will host the peer event on 13 January");
  assert.equal(out[0].fields.status, "proposed", "a new one the model gave no status starts proposed");
  // A quote that is on another client line is found there, whatever line number the model cited.
  assert.equal(normalizeWorkProposals({ proposals: [N({ line: 3 })] }, lines, open).length, 1);
  assert.deepEqual(normalizeWorkProposals({ proposals: "nonsense" }, lines, open), []);
  assert.deepEqual(normalizeWorkProposals(null, lines, open), []);
});

test("a change names an open workstream and must differ from what it holds; a closed or unknown one, an unchanged field and a title edit are dropped", () => {
  const upd = (o: Record<string, unknown>) => ({ action: "update", line: 2, quote: "we will host the peer event on 13 January", ...o });
  const out = normalizeWorkProposals({ proposals: [upd({ workstream_id: "w_peer", status: "agreed", owner_them: "Maria Test", due: "2027-01-13" }), upd({ workstream_id: "w_kick", status: "agreed" }), upd({ workstream_id: "w_kick", owner_them: "Ola Test", status: "agreed" }), upd({ workstream_id: "w_none", status: "agreed" }), upd({ workstream_id: "w_peer", title: "Renamed" })] }, lines, open);
  assert.deepEqual(out.map((p) => [p.workstream_id, p.fields]), [["w_peer", { status: "agreed", owner_them: "Maria Test", due: "2027-01-13" }]], "w_kick already holds those values and a title is never edited by the listener");
  const closed = [W("w_done", "Old", { status: "done" })];
  assert.deepEqual(normalizeWorkProposals({ proposals: [upd({ workstream_id: "w_done", status: "agreed" })] }, lines, closed), [], "a done workstream is not reopened by a listener");
});

test("a new one the account already has open is not proposed again; a date must be real; an unknown kind or status is dropped; duplicates collapse; at most eight", () => {
  assert.deepEqual(normalizeWorkProposals({ proposals: [N({ title: "peer group" })] }, lines, open), [], "same title, open");
  const odd = normalizeWorkProposals({ proposals: [N({ due: "2027-02-30", kind: "party", status: "maybe" })] }, lines, open)[0];
  assert.deepEqual(odd.fields, { title: "Supplier day", status: "proposed" }, "bad day, kind and status are removed, not repaired");
  assert.equal(normalizeWorkProposals({ proposals: [N({ due: "2027-01-13" })] }, lines, open)[0].fields.due, "2027-01-13");
  assert.equal(normalizeWorkProposals({ proposals: [N({}), N({ title: "SUPPLIER day" })] }, lines, open).length, 1);
  const many = Array.from({ length: 20 }, (_, i) => N({ title: `Idea ${i}` }));
  assert.equal(normalizeWorkProposals({ proposals: many }, lines, open).length, MAX_PROPOSALS);
});

const config = loadConfig({ ...process.env, KRITT_DB: ":memory:", KRITT_FORCE_MOCK: "1", ANTHROPIC_API_KEY: "" });
const ai = (store: ReturnType<typeof openStore>, client: unknown, mode = "ok") => ({ store, config, spend: () => ({ mode, message: "spent" }), meter: (_u: string, _w: string, _r: string, _m: string, tier: "haiku" | "sonnet", usage: any) => callCost(tier, usage), client: client as never }) as PrepAi;

test("the production model is one Haiku call that sees the open workstreams, the date and the numbered lines; a spent budget makes none", async () => {
  const store = openStore(":memory:");
  const seen: any[] = [];
  const client = { async create(body: Record<string, unknown>) { seen.push(body); return { content: [{ type: "tool_use", id: "t", name: "workstreams", input: { proposals: [] } }], usage: { input_tokens: 10, output_tokens: 5 } }; } };
  const m = createLlmWorkModels(ai(store, client), { userId: "u", ws: "harbor" });
  assert.deepEqual(await m.read({ lines, open: [{ id: "w_peer", title: "Peer group", kind: "peer_group", status: "proposed", due: null, owner_us: "", owner_them: "" }], today: "2026-12-02" }), { proposals: [] });
  assert.equal(seen.length, 1);
  const msg = JSON.stringify(seen[0].messages);
  assert.match(msg, /<today>2026-12-02<\/today>/);
  assert.match(msg, /\[w_peer\] Peer group/);
  assert.match(msg, /\[2\] CLIENT: Yes, we will host/);
  assert.match(JSON.stringify(seen[0].system), /Only CLIENT lines/);
  await assert.rejects(createLlmWorkModels(ai(store, client, "refused"), { userId: "u", ws: "harbor" }).read({ lines, open: [], today: "2026-12-02" }));
  assert.equal(seen.length, 1, "no call past the cap");
});

test("proposeWorkstreams stores what the model proposes, a replay stores nothing, a failing model stores nothing and never throws", async () => {
  const store = openStore(":memory:");
  const owner = store.createUser("owner@example.com", "Owner", "long-password");
  store.spaces.isPlatformOwner = (id) => id === owner.id;
  const DEAL = "11111111-1111-4111-8111-111111111111";
  const dc = store.dealCases.ensure(owner.id, { workspace: "harbor", opportunity_id: DEAL, company_id: null, title: "Fjord Test" })!.row;
  const board = store.createBoard(owner.id, { opportunity_name: "Fjord meeting" });
  store.setCrmLink(board.id, { workspace: "harbor", company_id: null, opportunity_id: DEAL });
  const session = store.createSession(owner.id, board.id, "video");
  store.setConsent(owner.id, session.id, { checkbox: true });
  store.addSegments(owner.id, session.id, [{ speaker: "seller", start_ms: 0, end_ms: 2000, text: "Would you host the peer event?", channel: "mic" }, { speaker: "Maria Test", start_ms: 3000, end_ms: 6000, text: "Yes, we will host the peer event on 13 January.", channel: "tab" }]);
  const said = "we will host the peer event on 13 January";
  let fail = false;
  const models = () => ({ async read() { if (fail) throw new Error("down"); return { proposals: [{ action: "new", line: 2, quote: said, title: "Supplier day", status: "agreed", due: "2027-01-13" }] }; } });
  const deps = { ai: ai(store, null), models };
  assert.equal(await proposeWorkstreams(deps, owner.id, dc, board.id, "lv_1", "2026-12-02"), 1);
  const [p] = store.workstreams.pending(owner.id, "harbor", DEAL);
  assert.deepEqual([p.proposed_by, p.meeting_id, p.quote, (p.payload as any).title], ["listener", "lv_1", said, "Supplier day"]);
  assert.equal(store.workstreams.list(owner.id, "harbor", DEAL).length, 0, "proposed only");
  assert.equal(await proposeWorkstreams(deps, owner.id, dc, board.id, "lv_1", "2026-12-02"), 0, "a replay of the same meeting");
  fail = true;
  assert.equal(await proposeWorkstreams(deps, owner.id, dc, board.id, "lv_2", "2026-12-02"), 0, "a model that fails");
  fail = false;
  assert.equal(await proposeWorkstreams({ ai: ai(store, null) }, owner.id, dc, board.id, "lv_3"), 0, "no model and no key: nothing");
  assert.equal(store.workstreams.pending(owner.id, "harbor", DEAL).length, 1);
});

// ---------- review fixes ----------

test("only the client's own line or a note typed in the meeting grounds a proposal; a line of unknown side does not, and a meeting with only such lines asks no model", async () => {
  const said = "we will host the supplier day in Bergen";
  const unknown = [L(1, "unknown", `Yes, ${said}.`)];
  assert.deepEqual(normalizeWorkProposals({ proposals: [N({ line: 1, quote: said })] }, unknown, open), []);
  assert.equal(grounds(unknown[0]), false);
  const note: Line = { ...L(2, "unknown", `Maria said ${said}.`), note: { id: "n1", author: "Anna Test", at: "2026-12-01T00:00:00Z" } };
  assert.equal(grounds(note), true);
  assert.equal(normalizeWorkProposals({ proposals: [N({ line: 2, quote: said })] }, [note], open).length, 1, "a typed note counts");
  assert.equal(normalizeWorkProposals({ proposals: [N({ line: 2, quote: said })] }, [...unknown, note], open)[0].quote, said);
  // A quote that is only on an unknown line is not found by the fallback search either.
  assert.deepEqual(normalizeWorkProposals({ proposals: [N({ line: 2, quote: said })] }, [unknown[0], L(2, "seller", "x")], open), []);
  // Through the whole path: only unknown-side lines, so the model is never asked.
  const store = openStore(":memory:");
  const owner = store.createUser("owner@example.com", "Owner", "long-password");
  store.spaces.isPlatformOwner = (id) => id === owner.id;
  const DEAL = "22222222-2222-4222-8222-222222222222";
  const dc = store.dealCases.ensure(owner.id, { workspace: "harbor", opportunity_id: DEAL, company_id: null, title: "Fjord Test" })!.row;
  const board = store.createBoard(owner.id, { opportunity_name: "One voice" });
  store.setCrmLink(board.id, { workspace: "harbor", company_id: null, opportunity_id: DEAL });
  const session = store.createSession(owner.id, board.id, "video");
  store.setConsent(owner.id, session.id, { checkbox: true });
  store.addSegments(owner.id, session.id, [{ speaker: "spk_a", start_ms: 0, end_ms: 2000, text: `Yes, ${said}.`, channel: "mic" }]);
  let asked = 0;
  assert.equal(await proposeWorkstreams({ ai: ai(store, null), models: () => ({ async read() { asked++; return { proposals: [] }; } }) }, owner.id, dc, board.id, "lv_u"), 0);
  assert.equal(asked, 0, "nothing on the page says who spoke, so nothing is read");
});

test("the listener reads the last 240 lines of a long meeting, each clipped, and cites only lines it was shown", async () => {
  const store = openStore(":memory:");
  const long = Array.from({ length: LISTEN_LINES + 60 }, (_, i) => L(i + 1, i % 2 ? "client" : "seller", `Line ${i + 1} ${"x".repeat(900)}`));
  const seen: string[] = [];
  const client = { async create(body: Record<string, unknown>) { seen.push(JSON.stringify(body.messages)); return { content: [{ type: "tool_use", id: "t", name: "workstreams", input: { proposals: [] } }], usage: { input_tokens: 1, output_tokens: 1 } }; } };
  await createLlmWorkModels(ai(store, client), { userId: "u", ws: "harbor" }).read({ lines: long, open: [], today: "2026-12-02" });
  const shown = (seen[0].match(/\[\d+\] (CLIENT|SELLER)/g) ?? []).length;
  assert.equal(shown, LISTEN_LINES, "at most 240 lines");
  assert.match(seen[0], new RegExp(`\[${long.length}\] `), "the newest line is shown");
  assert.doesNotMatch(seen[0], /\[1\] SELLER/, "the oldest are not");
  assert.doesNotMatch(seen[0], /x{401}/, "each line is clipped to 400 characters");
  assert.equal(LISTEN_LINES % 60, 0, "a whole multiple of the goal check's 60 lines");
});
