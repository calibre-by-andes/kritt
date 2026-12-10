// The wall between the harbor and summit workspaces, part 2: stored pages and daily reconciliation in both directions, then the harbor
// happy path end to end (the same one phase 1 proved on summit). Same world as workspace-wall.test.ts: bots A (summit), B (harbor),
// C (both), one summit bot of a second owner. Tests named "wall n/8" are the core checks. Synthetic data only.
import assert from "node:assert/strict";
import test from "node:test";
import { SHARED, TYPED, world } from "./wall-fixture.ts";

const w = await world();
const { t, store, A, B, C, O, ids, out, log, lookup, casePage, svc, ownerId, text, without, G, AN } = w;
test.after(() => t.close());
// The deals the reconciliation reads are cached for a minute, so every deal it must see exists before its first read.
const HD = t.addDeal("harbor", "Happy path deal");
const HD_CONTROL = t.addDeal("harbor", "Control deal with no steps");
const noEcho = (r: { text: string; data: Record<string, any> | null }, ...echo: string[]) => echo.reduce((s, e) => s.split(e).join(""), text(r));
const rebuild = (ws: string) => svc("/api/service/pages/rebuild", "POST", { workspace: ws });
const pageRows = (ws: string) => store.prepare("SELECT workspace, kind, ref, markdown FROM derived_pages WHERE owner_id = ? AND workspace = ? ORDER BY kind, ref").all(ownerId, ws) as { workspace: string; kind: string; ref: string; markdown: string }[];
const recon = async (ws: string) => { const r = await svc(`/api/service/reconciliation?ws=${ws}`); assert.equal(r.status, 200, r.text); return r; };
const group = (r: any, botId: string | null) => r.json.groups.find((g: any) => (g.bot?.id ?? null) === botId);
const botIds = (r: any) => r.json.groups.flatMap((g: any) => (g.bot ? [g.bot.id] : [])).sort();
const recordIds = (r: any) => r.json.groups.flatMap((g: any) => g.gaps.map((x: any) => x.record.id));

for (const ws of ["summit", "harbor"]) {
  const r = await rebuild(ws);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.workspace, ws);
}

test("wall 5/8 pages, summit bot: person and case pages hold summit content only; the harbor person, deal, case and workspace give nothing", async () => {
  const mine = await lookup(A.token, w.G.who, { format: "page" });
  assert.deepEqual([mine.data!.status, mine.data!.page_source], ["match", "stored"]);
  assert.ok(mine.data!.page.includes("GSUM") && mine.data!.page.includes(G.who));
  without("A's person page", mine.data!.page, [...AN.marks, ids.AD, ids.aOnly]);
  const none = await lookup(A.token, AN.who, { format: "page" });
  assert.equal(none.data!.status, "none");
  without("A's page for the harbor-only person", noEcho(none, AN.who), [...AN.marks, ids.AD, ids.aOnly]);
  const own = await casePage(A.token, { deal_id: ids.GD });
  assert.equal(own.isError, false, own.text);
  assert.ok(own.data!.events.length >= 4 && own.data!.events.every((e: any) => e.summary.startsWith("GSUM")));
  without("A's case page", text(own), [...AN.marks, ids.AD]);
  // A deal id of the other workspace: an empty page or a refusal, never the other workspace's steps.
  const cross = await casePage(A.token, { deal_id: ids.AD });
  assert.ok(cross.isError || cross.data!.events.length === 0);
  without("A's case page for an harbor deal", noEcho(cross, ids.AD), [...AN.marks, ids.aOnly]);
  const viaWs = await casePage(A.token, { deal_id: ids.AD, workspace: "harbor" });
  assert.equal(viaWs.isError, true);
  assert.match(viaWs.text, /not bound to the harbor workspace/);
  const prep = await casePage(A.token, { case_id: ids.prepA });
  assert.equal(prep.isError, true);
  assert.match(prep.text, /outside the workspaces/);
});

test("wall 6/8 pages, harbor bot: person and case pages hold harbor content only; the summit person, deal, case and workspace give nothing", async () => {
  const mine = await lookup(B.token, AN.who, { format: "page" });
  assert.deepEqual([mine.data!.status, mine.data!.page_source], ["match", "stored"]);
  assert.ok(mine.data!.page.includes("ASUM") && mine.data!.page.includes(AN.who));
  without("B's person page", mine.data!.page, [...G.marks, ids.GD, ids.gOnly]);
  const none = await lookup(B.token, G.who, { format: "page" });
  assert.equal(none.data!.status, "none");
  without("B's page for the summit-only person", noEcho(none, G.who), [...G.marks, ids.GD, ids.gOnly]);
  const own = await casePage(B.token, { deal_id: ids.AD });
  assert.equal(own.isError, false, own.text);
  assert.ok(own.data!.events.length >= 4 && own.data!.events.every((e: any) => e.summary.startsWith("ASUM")));
  without("B's case page", text(own), [...G.marks, ids.GD]);
  const cross = await casePage(B.token, { deal_id: ids.GD });
  assert.ok(cross.isError || cross.data!.events.length === 0);
  without("B's case page for a summit deal", noEcho(cross, ids.GD), [...G.marks, ids.gOnly]);
  const viaWs = await casePage(B.token, { deal_id: ids.GD, workspace: "summit" });
  assert.equal(viaWs.isError, true);
  assert.match(viaWs.text, /not bound to the summit workspace/);
  const prep = await casePage(B.token, { case_id: ids.prepG });
  assert.equal(prep.isError, true);
  assert.match(prep.text, /outside the workspaces/);
});

test("pages: a same-named person has separate derived_pages rows per workspace, each served only to its own workspace", async () => {
  const g = pageRows("summit");
  const a = pageRows("harbor");
  const gRow = g.find((r) => r.kind === "person" && r.ref === ids.gShared)!;
  const aRow = a.find((r) => r.kind === "person" && r.ref === ids.aShared)!;
  assert.ok(gRow && aRow, "one stored page per workspace for the person who shares a name");
  assert.ok(!g.some((r) => r.ref === ids.aShared) && !a.some((r) => r.ref === ids.gShared), "no page of a Twenty id outside its workspace");
  // Without a Twenty id the page ref is the name, so the two refs are equal; the workspace in the key keeps the rows apart.
  const tg = g.find((r) => r.kind === "person" && r.ref.startsWith("name:"))!;
  const ta = a.find((r) => r.kind === "person" && r.ref.startsWith("name:"))!;
  assert.equal(tg.ref, ta.ref);
  assert.ok(tg.markdown.includes("GSUM zebra typed step") && !tg.markdown.includes("ASUM"));
  assert.ok(ta.markdown.includes("ASUM walrus typed step") && !ta.markdown.includes("GSUM"));
  assert.equal(store.prepare("SELECT COUNT(*) AS n FROM derived_pages WHERE kind = 'person' AND ref = ?").get(tg.ref)?.n, 2);
  // The one extra row is the empty page a bot's own probe left (it asked for the other workspace's deal id); it holds that id and nothing else.
  for (const r of g) without(`summit page ${r.kind} ${r.ref}`, r.ref === `deal:${ids.AD}` ? r.markdown.split(ids.AD).join("") : r.markdown, [...AN.marks, ids.AD]);
  for (const r of a) without(`harbor page ${r.kind} ${r.ref}`, r.ref === `deal:${ids.GD}` ? r.markdown.split(ids.GD).join("") : r.markdown, [...G.marks, ids.GD]);
  // What a bot is served is its own workspace's row, byte for byte.
  assert.equal((await lookup(A.token, SHARED, { format: "page" })).data!.page, gRow.markdown);
  assert.equal((await lookup(B.token, SHARED, { format: "page" })).data!.page, aRow.markdown);
  assert.equal((await lookup(A.token, TYPED, { format: "page" })).data!.page, tg.markdown);
  assert.equal((await lookup(B.token, TYPED, { format: "page" })).data!.page, ta.markdown);
  assert.equal((await lookup(C.token, TYPED, { format: "page", workspace: "harbor" })).data!.page, ta.markdown);
  assert.ok(g.some((r) => r.kind === "case" && r.ref === `deal:${ids.GD}`) && a.some((r) => r.kind === "case" && r.ref === `deal:${ids.AD}`));
  // The two probes of wall 5/8 and 6/8 left an empty page each, in the probing bot's own workspace only.
  assert.ok(g.find((r) => r.ref === `deal:${ids.AD}`)!.markdown.includes("No steps are recorded"), "an empty page, not the harbor steps");
  assert.ok(a.find((r) => r.ref === `deal:${ids.GD}`)!.markdown.includes("No steps are recorded"));
});

test("wall 7/8 reconciliation, summit: lists only summit records and only bots bound to summit (A and C, never B)", async () => {
  const r = await recon("summit");
  assert.equal(r.json.workspace, "summit");
  assert.deepEqual(botIds(r), [A.id, C.id].sort());
  assert.deepEqual(group(r, A.id).gaps.filter((x: any) => x.type === "stale").map((x: any) => x.record), [{ kind: "deal", id: ids.GD_STALE }]);
  assert.deepEqual(group(r, C.id).gaps.map((x: any) => x.record), [{ kind: "deal", id: ids.SD2 }]);
  assert.ok(group(r, A.id).gaps.some((x: any) => x.type === "unmatched_person" && x.event_id === out.g4.event_id), "the typed person nobody matched is a gap in the workspace that logged it");
  for (const id of [B.id, ids.AD, ids.AD_STALE, ids.prepA, out.a1.event_id, out.a2.event_id, out.a3.event_id, out.a4.event_id, HD, HD_CONTROL]) assert.ok(!r.text.includes(id), `summit must not hold ${id}`);
  for (const id of recordIds(r)) assert.ok([ids.GD_STALE, ids.SD2, ids.SD, ids.GD, ids.prepG].includes(id), `unexpected record ${id}`);
  without("the payload", r.text, [...AN.marks, ...G.marks, "Quellibrand"]);
});

test("wall 8/8 reconciliation, harbor: lists only harbor records and only bots bound to harbor (B and C, never A); a gap on a summit deal never appears", async () => {
  const r = await recon("harbor");
  assert.equal(r.json.workspace, "harbor");
  assert.deepEqual(botIds(r), [B.id, C.id].sort());
  assert.deepEqual(group(r, B.id).gaps.filter((x: any) => x.type === "stale").map((x: any) => x.record), [{ kind: "deal", id: ids.AD_STALE }]);
  assert.deepEqual(group(r, C.id).gaps.map((x: any) => x.record), [{ kind: "deal", id: ids.SD2 }]);
  assert.ok(group(r, B.id).gaps.some((x: any) => x.type === "unmatched_person" && x.event_id === out.a4.event_id));
  for (const id of [A.id, ids.GD, ids.GD_STALE, ids.prepG, out.g1.event_id, out.g2.event_id, out.g3.event_id, out.g4.event_id]) assert.ok(!r.text.includes(id), `harbor must not hold ${id}`);
  assert.ok(group(r, null).gaps.some((x: any) => x.record.id === HD_CONTROL && x.never), "a deal created after the first read of Twenty is in the list (the control for the happy path below)");
});

test("reconciliation: an ack in one workspace does not silence the same bot's group in the other (bot C)", async () => {
  const g = group(await recon("summit"), C.id);
  const a = group(await recon("harbor"), C.id);
  assert.equal(g.digest, a.digest, "the two groups are the same gap on the same deal id: only the workspace tells them apart");
  assert.deepEqual([g.post, a.post], [true, true]);
  assert.equal((await svc("/api/service/reconciliation/ack", "POST", { workspace: "summit", bot_key: C.id, digest: g.digest })).status, 200);
  assert.deepEqual([group(await recon("summit"), C.id).post, group(await recon("harbor"), C.id).post], [false, true]);
  assert.equal(group(await recon("harbor"), C.id).last_posted_at, null);
  assert.equal((await svc("/api/service/reconciliation/ack", "POST", { workspace: "harbor", bot_key: C.id, digest: a.digest })).status, 200);
  assert.deepEqual([group(await recon("summit"), C.id).post, group(await recon("harbor"), C.id).post], [false, false]);
  assert.deepEqual((store.reconcile.exportFor(ownerId) as any[]).map((x) => [x.workspace, x.bot_key]).sort(), [["harbor", C.id], ["summit", C.id]].sort());
});

test("reconciliation: a second owner's bot and events are not in the first owner's payload in the same workspace", async () => {
  const mine = await log(O.token, { deal: ids.GD_STALE, ws: "summit" }, "email", { people: [], summary: "OSUM other owner step", source: "https://example.com/o-moss/9" });
  assert.equal(mine.isError, false, mine.text);
  const r = await recon("summit");
  assert.ok(!r.text.includes(O.id) && !r.text.includes(mine.data!.event.event_id));
  assert.ok(group(r, A.id).gaps.some((x: any) => x.record.id === ids.GD_STALE && x.type === "stale" && x.never), "their step does not clear the first owner's stale gap");
});

test("harbor happy path: email, call, meeting, decision and caution with a backfill and a retraction; lookup, case page and reconciliation agree", async () => {
  const on = { deal: HD };
  const who = [{ twenty_id: ids.aHappy, name_as_typed: "Happy Harborperson" }];
  const step = (n: number, summary: string, extra: Record<string, unknown> = {}) => ({ people: who, summary: `ASUM happy ${summary}`, source: `https://example.com/a-walrus/h${n}`, ...extra });
  const backfill = await log(B.token, on, "email", step(1, "backfill email", { provenance: "backfill" }), "2026-11-19");
  assert.equal(backfill.data!.counted_as, "backfill", backfill.text);
  const call = (await log(B.token, on, "call", step(2, "live call"), "2026-11-10")).data!.event;
  await log(B.token, on, "email", step(3, "live email"), "2026-11-03");
  await log(B.token, on, "meeting", step(4, "live meeting"), "2026-11-08");
  await log(B.token, on, "decision", step(5, "decision to proceed"), "2026-11-12");
  const wrong = (await log(B.token, on, "email", step(6, "wrong step"), "2026-11-18")).data!.event;
  const caution = (await log(B.token, on, "caution", step(7, "hold on pricing", { expires_at: "2026-12-31", caution_owner: "Test Lead" }), "2026-11-15")).data!.event;
  const gone = await log(B.token, on, "retraction", { summary: "Logged on the wrong deal", source: "https://example.com/a-walrus/h8", supersedes: wrong.event_id });
  assert.equal(gone.data!.counted_as, "retraction", gone.text);

  const hit = (await lookup(B.token, "Happy Harborperson")).data!;
  assert.equal(hit.status, "match");
  const h = hit.candidates[0];
  assert.deepEqual([h.twenty_id, h.last_contact.event_id, h.last_contact.kind, h.last_contact.provenance], [ids.aHappy, call.event_id, "call", "live"], "the live call outranks the newer backfilled email");
  assert.deepEqual(h.open_cautions.map((c: any) => c.event_id), [caution.event_id]);
  assert.equal(h.retracted, 1);
  assert.ok(h.recent.length >= 4 && h.recent.every((e: any) => e.kind !== "caution"));
  without("the lookup", JSON.stringify(hit), ["wrong step"]);

  const cp = (await casePage(B.token, { deal_id: HD })).data!;
  const sums = cp.events.map((e: any) => e.summary);
  assert.ok(sums.some((s: string) => s.includes("live call")) && sums.some((s: string) => s.includes("backfill email")) && sums.some((s: string) => s.includes("decision to proceed")));
  assert.ok(!sums.some((s: string) => s.includes("wrong step")), "the retracted step is not in the timeline");
  assert.deepEqual(cp.events.map((e: any) => e.ts), [...cp.events.map((e: any) => e.ts)].sort().reverse(), "newest first");
  assert.deepEqual([cp.retracted, cp.open_cautions.map((c: any) => c.event_id)], [1, [caution.event_id]]);
  without("the case page", cp.page, ["wrong step"]);

  const summit = await lookup(A.token, "Happy Harborperson");
  assert.equal(summit.data!.status, "none");
  const r = await recon("harbor");
  assert.ok(!r.text.includes(HD), "no gap of any kind on the deal with a current log");
  assert.ok(r.text.includes(HD_CONTROL), "while the control deal with no steps is a gap");
});
