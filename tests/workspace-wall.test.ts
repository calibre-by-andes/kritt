// The wall between the harbor and summit workspaces, part 1: events, lookup and cautions, through /mcp with real bot tokens.
// Three bots of one owner: A is locked to summit, B to harbor, C to both. A second owner has one summit bot.
// Tests named "wall n/8" are the eight core checks: four surfaces (events, lookup, pages, reconciliation) in two directions.
// The pages and reconciliation checks are in workspace-wall-surfaces.test.ts. Synthetic data only.
import assert from "node:assert/strict";
import test from "node:test";
import { SHARED, TYPED, world } from "./wall-fixture.ts";

const w = await world();
const { t, store, A, B, C, O, ids, out, log, lookup, tool, written, eventsIn, text, without, G, AN, ownerId, otherId } = w;
test.after(() => t.close());
const rows = (ws: string) => eventsIn(ws);
/** The response without the name the bot typed itself: the lookup echoes the query, and that is not a leak. */
const noEcho = (r: { text: string; data: Record<string, any> | null }, query: string) => text(r).split(query).join("");
const SHARED_SRC = "https://example.com/shared-step/1";

test("wall 1/8 events, summit bot: logs on a summit deal; an harbor deal, an harbor workspace and an harbor prep case are refused and nothing is written", async () => {
  const mine = rows("summit").filter((e) => e.actor.bot_id === A.id);
  assert.ok(mine.length >= 4, "A logged its steps in summit");
  assert.ok(mine.every((e) => e.workspace === "summit" && e.summary.startsWith("GSUM")));
  const before = written();
  const tries = [
    { deal: ids.AD, ws: "harbor" },
    { deal: ids.AD },
    { case: ids.prepA },
    { case: ids.prepA, ws: "harbor" },
  ];
  for (const on of tries) {
    const r = await log(A.token, on, "email", w.ev("g-zebra", 90, [], "zebra must not land"));
    assert.equal(r.isError, true, `A must be refused: ${JSON.stringify(on)} ${r.text}`);
  }
  assert.match((await log(A.token, { deal: ids.AD, ws: "harbor" }, "email", w.ev("g-zebra", 91, [], "zebra no"))).text, /not bound to the harbor workspace/);
  assert.match((await log(A.token, { case: ids.prepA }, "email", w.ev("g-zebra", 92, [], "zebra no"))).text, /outside the workspaces/);
  assert.equal(written(), before, "a refused write leaves case_events, bot_activity, change_log and derived_pages as they were");
});

test("wall 2/8 events, harbor bot: logs on an harbor deal; a summit deal, a summit workspace and a summit prep case are refused and nothing is written", async () => {
  const mine = rows("harbor").filter((e) => e.actor.bot_id === B.id);
  assert.ok(mine.length >= 4, "B logged its steps in harbor");
  assert.ok(mine.every((e) => e.workspace === "harbor" && e.summary.startsWith("ASUM")));
  const before = written();
  const tries = [
    { deal: ids.GD, ws: "summit" },
    { deal: ids.GD },
    { case: ids.prepG },
    { case: ids.prepG, ws: "summit" },
  ];
  for (const on of tries) {
    const r = await log(B.token, on, "email", w.ev("a-walrus", 90, [], "walrus must not land"));
    assert.equal(r.isError, true, `B must be refused: ${JSON.stringify(on)} ${r.text}`);
  }
  assert.match((await log(B.token, { deal: ids.GD, ws: "summit" }, "email", w.ev("a-walrus", 91, [], "walrus no"))).text, /not bound to the summit workspace/);
  assert.match((await log(B.token, { case: ids.prepG }, "email", w.ev("a-walrus", 92, [], "walrus no"))).text, /outside the workspaces/);
  assert.equal(written(), before);
});

test("events: the same source and kind logged in both workspaces by C are two events; a replay returns the event of its own workspace", async () => {
  const ev = (summary: string) => ({ people: [], summary, source: SHARED_SRC });
  const g = await log(C.token, { deal: ids.SD, ws: "summit" }, "email", ev("GSUM shared step"));
  const a = await log(C.token, { deal: ids.SD, ws: "harbor" }, "email", ev("ASUM shared step"));
  assert.deepEqual([g.isError, a.isError, g.data!.event.duplicate, a.data!.event.duplicate], [false, false, false, false]);
  assert.notEqual(g.data!.event.event_id, a.data!.event.event_id);
  assert.notEqual(g.data!.event.key, a.data!.event.key, "the idempotency key carries the workspace: same deal id, same source, same kind");
  assert.deepEqual([g.data!.event.workspace, a.data!.event.workspace], ["summit", "harbor"]);
  const held = store.prepare("SELECT workspace FROM case_events WHERE source = ? ORDER BY workspace").all(SHARED_SRC) as { workspace: string }[];
  assert.deepEqual(held.map((r) => r.workspace), ["harbor", "summit"]);
  const before = written();
  const g2 = await log(C.token, { deal: ids.SD, ws: "summit" }, "email", ev("GSUM shared step, replayed"));
  const a2 = await log(C.token, { deal: ids.SD, ws: "harbor" }, "email", ev("ASUM shared step, replayed"));
  assert.deepEqual([g2.data!.event.event_id, g2.data!.event.duplicate, g2.data!.event.summary], [g.data!.event.event_id, true, "GSUM shared step"]);
  assert.deepEqual([a2.data!.event.event_id, a2.data!.event.duplicate, a2.data!.event.summary], [a.data!.event.event_id, true, "ASUM shared step"]);
  assert.equal(written(), before, "a replay writes nothing in either workspace");
});

test("retraction and caution supersede cannot reach across: C naming an event of the other workspace is refused and nothing is written", async () => {
  const before = written();
  const retract = (ws: string, deal: string, target: string, n: number) => log(C.token, { deal, ws }, "retraction", { summary: "Logged by mistake", source: `https://example.com/retract/${n}`, supersedes: target });
  const toHarbor = await retract("harbor", ids.AD, out.g1.event_id, 1);
  const toSummit = await retract("summit", ids.GD, out.a1.event_id, 2);
  assert.equal(toHarbor.isError, true, toHarbor.text);
  assert.equal(toSummit.isError, true, toSummit.text);
  assert.match(toHarbor.text, /names no event in this workspace/);
  assert.match(toSummit.text, /names no event in this workspace/);
  const renew = (ws: string, deal: string, target: string, n: number) => log(C.token, { deal, ws }, "caution", { summary: "Renewed", source: `https://example.com/renew/${n}`, expires_at: "2026-12-30", caution_owner: "Test Lead", supersedes: target });
  assert.match((await renew("harbor", ids.AD, out.g3.event_id, 1)).text, /names no caution in this workspace/);
  assert.match((await renew("summit", ids.GD, out.a3.event_id, 2)).text, /names no caution in this workspace/);
  assert.equal(written(), before);
  // Inside its own workspace the same retraction works, and it withdraws nothing in the other one.
  const wrong = (await log(B.token, { deal: ids.AD }, "email", { people: [], summary: "ASUM walrus wrong step", source: "https://example.com/a-walrus/wrong" })).data!.event;
  const own = await retract("harbor", ids.AD, wrong.event_id, 3);
  assert.equal(own.isError, false, own.text);
  assert.equal(rows("harbor").filter((e) => e.supersedes === wrong.event_id).length, 1);
  assert.equal(rows("summit").filter((e) => e.kind === "retraction").length, 0, "nothing was retracted in summit");
  assert.ok(rows("summit").some((e) => e.event_id === out.g4.event_id), "the summit typed step is untouched");
});

test("wall 3/8 lookup, summit bot: sees summit people only; the harbor-only person is none and no harbor string is in the response; naming harbor is 403", async () => {
  const mine = await lookup(A.token, G.who);
  assert.equal(mine.isError, false, mine.text);
  assert.deepEqual([mine.data!.status, mine.data!.workspace, mine.data!.candidates[0].twenty_id], ["match", "summit", ids.gOnly]);
  assert.match(mine.data!.candidates[0].last_contact.summary, /^GSUM/);
  for (const format of ["json", "page"]) {
    const none = await lookup(A.token, AN.who, { format });
    assert.equal(none.isError, false, none.text);
    assert.equal(none.data!.status, "none");
    assert.deepEqual(none.data!.candidates, []);
    without("A's lookup of the harbor-only person", noEcho(none, AN.who), [...AN.marks, ids.AD, ids.aOnly, ids.prepA, "Harbor"]);
  }
  const named = await lookup(A.token, AN.who, { workspace: "harbor" });
  assert.equal(named.isError, true);
  assert.match(named.text, /not bound to the harbor workspace/);
  without("the refusal", noEcho(named, AN.who), AN.marks);
});

test("wall 4/8 lookup, harbor bot: sees harbor people only; the summit-only person is none and no summit string is in the response; naming summit is 403", async () => {
  const mine = await lookup(B.token, AN.who);
  assert.equal(mine.isError, false, mine.text);
  assert.deepEqual([mine.data!.status, mine.data!.workspace, mine.data!.candidates[0].twenty_id], ["match", "harbor", ids.aOnly]);
  assert.match(mine.data!.candidates[0].last_contact.summary, /^ASUM/);
  for (const format of ["json", "page"]) {
    const none = await lookup(B.token, G.who, { format });
    assert.equal(none.isError, false, none.text);
    assert.equal(none.data!.status, "none");
    assert.deepEqual(none.data!.candidates, []);
    without("B's lookup of the summit-only person", noEcho(none, G.who), [...G.marks, ids.GD, ids.gOnly, ids.prepG, "Summit"]);
  }
  const named = await lookup(B.token, G.who, { workspace: "summit" });
  assert.equal(named.isError, true);
  assert.match(named.text, /not bound to the summit workspace/);
  without("the refusal", noEcho(named, G.who), G.marks);
});

test("lookup: C must name the workspace, and each named lookup returns only that workspace's data", async () => {
  const bare = await lookup(C.token, G.who);
  assert.equal(bare.isError, true);
  assert.match(bare.text, /more than one workspace/);
  const g = await lookup(C.token, G.who, { workspace: "summit" });
  const a = await lookup(C.token, AN.who, { workspace: "harbor" });
  assert.deepEqual([g.data!.status, g.data!.workspace, a.data!.status, a.data!.workspace], ["match", "summit", "match", "harbor"]);
  without("C in summit", text(g), [...AN.marks, ids.AD]);
  without("C in harbor", text(a), [...G.marks, ids.GD]);
  // Asking each workspace for the other's person finds nobody.
  const crossG = await lookup(C.token, AN.who, { workspace: "summit" });
  const crossA = await lookup(C.token, G.who, { workspace: "harbor" });
  assert.deepEqual([crossG.data!.status, crossA.data!.status], ["none", "none"]);
  without("C in summit for the harbor person", noEcho(crossG, AN.who), AN.marks);
  without("C in harbor for the summit person", noEcho(crossA, G.who), G.marks);
});

test("lookup: a person with the same name in both workspaces (different Twenty ids) is two people, each with only its own id, events and cautions", async () => {
  const g = await lookup(w.A.token, SHARED);
  const a = await lookup(w.B.token, SHARED);
  assert.deepEqual([g.data!.status, a.data!.status], ["match", "match"]);
  const [gh, ah] = [g.data!.candidates[0], a.data!.candidates[0]];
  assert.deepEqual([gh.twenty_id, ah.twenty_id], [ids.gShared, ids.aShared]);
  assert.notEqual(gh.twenty_id, ah.twenty_id);
  assert.deepEqual(gh.recent.map((e: any) => e.event_id), [out.g2.event_id]);
  assert.deepEqual(ah.recent.map((e: any) => e.event_id), [out.a2.event_id]);
  assert.deepEqual(gh.open_cautions.map((c: any) => c.event_id), [out.g3.event_id], "the summit caution is on the summit person");
  assert.deepEqual(ah.open_cautions, [], "the summit caution never shows on the harbor person of the same name");
  assert.deepEqual([gh.deals.map((d: any) => d.deal_id), ah.deals.map((d: any) => d.deal_id)], [[ids.GD], [ids.AD]]);
  without("the summit SHARED lookup", text(g), [...AN.marks, ids.aShared, ids.AD]);
  without("the harbor SHARED lookup", text(a), [...G.marks, ids.gShared, ids.GD, "commercial hold"]);
  // The same holds when the same name has no Twenty id in either workspace: it is one typed person per workspace.
  const tg = (await lookup(w.A.token, TYPED)).data!.candidates[0];
  const ta = (await lookup(w.B.token, TYPED)).data!.candidates[0];
  assert.deepEqual([tg.twenty_id, ta.twenty_id], [null, null]);
  assert.deepEqual([tg.recent.map((e: any) => e.event_id), ta.recent.map((e: any) => e.event_id)], [[out.g4.event_id], [out.a4.event_id]]);
});

test("cautions: one set on a summit deal never shows on an harbor lookup, and the reverse", async () => {
  const hold = "zebra commercial hold";
  const ember = "walrus ember hold";
  const gA = JSON.stringify((await lookup(A.token, SHARED)).data);
  const aB = JSON.stringify((await lookup(B.token, SHARED)).data);
  assert.ok(gA.includes(hold) && !aB.includes(hold));
  const aOnly = JSON.stringify((await lookup(B.token, AN.who)).data);
  assert.ok(aOnly.includes(ember), "the harbor caution shows on its own person");
  assert.ok(!JSON.stringify((await lookup(A.token, SHARED)).data).includes(ember));
  const viaC = JSON.stringify((await lookup(C.token, SHARED, { workspace: "harbor" })).data);
  assert.ok(!viaC.includes(hold), "even a bot that sees both workspaces gets each caution only in its own");
  const page = await tool(B.token, "case_page", { deal_id: ids.AD });
  assert.deepEqual(page.data!.open_cautions.map((c: any) => c.event_id), [out.a3.event_id]);
});

test("a second owner with a summit bot sees none of the first owner's events, cautions, lookups or pages in the same workspace", async () => {
  // Twenty is one CRM per workspace, so the Twenty people are the same for both owners. What Kritt holds is not.
  const kritt = ["GSUM", "g-zebra", "Test Lead", "commercial hold"];
  const seen = [await lookup(O.token, G.who), await lookup(O.token, SHARED), await lookup(O.token, G.who, { format: "page" })];
  for (const r of seen) {
    assert.equal(r.isError, false, r.text);
    without("the other owner's lookup", text(r), kritt);
    for (const c of r.data!.candidates) assert.deepEqual([c.last_contact, c.recent, c.open_cautions, c.cases, c.retracted], [null, [], [], [], 0]);
  }
  const typed = await lookup(O.token, TYPED);
  assert.equal(typed.data!.status, "none", "a person only the first owner's events name does not exist for the other owner");
  const page = await tool(O.token, "case_page", { deal_id: ids.GD });
  assert.equal(page.isError, false, page.text);
  assert.deepEqual([page.data!.events, page.data!.open_cautions], [[], []]);
  without("the other owner's case page", text(page), kritt);
  assert.equal((await tool(O.token, "case_page", { case_id: ids.prepG })).isError, true, "a prep case of the first owner is not theirs");
  // Their own step in the same workspace and on the same deal stays theirs.
  const mine = await log(O.token, { deal: ids.GD, ws: "summit" }, "email", { people: [], summary: "OSUM other owner step", source: "https://example.com/o-moss/1" });
  assert.equal(mine.isError, false, mine.text);
  without("the first owner's case page", text(await tool(A.token, "case_page", { deal_id: ids.GD })), ["OSUM", "o-moss"]);
  assert.ok(text(await tool(O.token, "case_page", { deal_id: ids.GD })).includes("OSUM"));
  assert.deepEqual([eventsIn("summit", otherId).length, eventsIn("harbor", otherId).length], [1, 0]);
  assert.ok(eventsIn("summit", ownerId).every((e) => !e.summary.startsWith("OSUM")));
});
