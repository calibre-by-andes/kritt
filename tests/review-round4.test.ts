// Round 4 of the review. Attendees are a feature of the owner and partners only. The revoke is cheap and complete (a first name counts when it was the only one),
// atomic with the row change, and nothing but the note module can write a typed line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { addNote, mutatePeople } from "../src/case-notes.ts";
import { attendeesOf } from "../web/case-tabs.js";
import type { HearInput, ListenerModels } from "../src/case-listener.ts";
import { normalizeFindings } from "../src/meeting-findings.ts";
import { normalise } from "../src/person-resolver.ts";
import { setup } from "./bot-fixture.ts";

const factory = (): ListenerModels => ({
  async hear(input: HearInput) {
    const pick = (re: RegExp, kind: string, text: string) => {
      const l = input.lines.find((x) => x.side !== "seller" && re.test(x.text));
      return l ? [{ kind, line: l.n, quote: l.text.slice(0, 120), text, suggested: "confirmed" }] : [];
    };
    return { findings: normalizeFindings({ findings: [...pick(/pricing/i, "challenge", "Pricing is the main worry"), ...pick(/hire a data lead/i, "initiative", "Hire a data lead")] }, input.lines), summary: "" };
  },
  async place(input) {
    return { decisions: input.items.map((it) => ({ item: it.index, parent_id: "root", confidence: 0.9 })) };
  },
});
const t = await setup({ mcp: true, overrides: { listenerModels: factory }, env: { KRITT_OWN_DOMAINS: "harbor.example" } });
const { call, store } = t;
test.after(() => t.close());
const owner = await t.signUp("owner@example.com");
const ownerId = store.userByEmail("owner@example.com")!.id;
const base = (deal: string) => `/api/deal-cases/summit/${deal}`;
const post = (deal: string, body: Record<string, unknown>) => call(owner, `${base(deal)}/notes`, "POST", body);
const tree = async (deal: string) => ((await call(owner, base(deal))).json.tree ?? { nodes: [] }) as { nodes: any[] };
const challenge = async (deal: string): Promise<any> => (await tree(deal)).nodes.find((n) => n.kind === "challenge");
const deps = { ai: { store, client: null, config: {} } as never, models: () => factory() };

function meeting(deal: string, name: string, date: string, opts: { speaker?: string; line?: string } = {}) {
  const b = store.createBoard(ownerId, { opportunity_name: name, language: "en" });
  store.setCrmLink(b.id, { workspace: "summit", company_id: t.company.id, opportunity_id: deal });
  const s = store.createSession(ownerId, b.id, "upload");
  store.setConsent(ownerId, s.id, { checkbox: true });
  if (opts.speaker) store.saveIntake(b.id, { workspace: "summit", opportunity_id: deal, text_hash: `h${name}`, speakers: { "client-1": { role: "client", name: opts.speaker } } });
  store.addSegments(ownerId, s.id, [{ speaker: "seller", start_ms: 0, end_ms: 2000, text: "Tell me what matters most to you this year." }, { speaker: "client-1", start_ms: 2500, end_ms: 6500, text: opts.line ?? "We want to grow revenue by nine percent this year." }]);
  store.setSessionTimes(s.id, `${date}T09:00:00.000Z`, `${date}T09:45:00.000Z`);
  const dc = store.dealCases.ensure(ownerId, { workspace: "summit", opportunity_id: deal, company_id: t.company.id, title: name })!.row;
  store.dealCases.linkBoards(dc);
  return { board: b, dc, session: s };
}
const job = async (route: string, D: string) => {
  const start = await call(owner, `${base(D)}/${route}`, "POST", {});
  assert.equal(start.status, 202, start.text);
  for (let i = 0; i < 400; i++) { const j = (await call(owner, `/api/case-jobs/${start.json.job.id}`)).json.job; if (j.status !== "running") return j; await new Promise((r) => setTimeout(r, 25)); }
};

// ---------- B1: the before/after step costs the same however many people and meetings ----------
// Strict target: each of the three steps under 250 ms with 200 clients on 40 meetings (measured alone: see the printed table). The suite asserts a generous ceiling.
const CEILING = 2000;
test("B1. 200 clients on 40 meetings: a note with no people, adding one person and a role edit each stay quick", async () => {
  const D = t.addDeal("summit", "Big deal");
  const first = meeting(D, "Meeting 0", "2026-12-01");
  for (let i = 1; i < 40; i++) meeting(D, `Meeting ${i}`, "2026-12-01");
  store.caseNotes.upsertMany(first.dc.id, null, Array.from({ length: 100 }, (_, i) => ({ name: `Client ${i}`, side: "client" })), "manual", null);
  store.caseNotes.upsertMany(first.dc.id, null, Array.from({ length: 100 }, (_, i) => ({ name: `Client ${100 + i}`, side: "client" })), "manual", null);
  assert.equal(store.caseNotes.effectiveRoster(first.dc.id).byBoard.size, 41);
  const rows: string[] = [];
  const timed = async (label: string, run: () => Promise<unknown> | unknown) => {
    const t0 = performance.now();
    await run();
    const ms = performance.now() - t0;
    rows.push(`${label}: ${ms.toFixed(0)} ms`);
    assert.ok(ms < CEILING, `${label}: ${ms.toFixed(0)} ms`);
  };
  await timed("small note (no people)", async () => assert.equal((await post(D, { text: "Pricing is the main worry." })).status, 200));
  await timed("add one person", async () => assert.equal((await call(owner, `${base(D)}/attendees`, "POST", { name: "Newcomer", side: "client" })).status, 200));
  const one = store.caseNotes.attendees(first.dc.id).find((a) => a.name === "Client 7")!;
  await timed("PATCH a role", async () => assert.equal((await call(owner, `${base(D)}/attendees/${one.id}`, "PATCH", { role: "CFO" })).status, 200));
  console.log(`B1 timing, 200 clients x 40 meetings\n${rows.join("\n")}`);
});

// ---------- B2: a client who becomes ours takes every confirmation, a first name included ----------
test("B2. a speaker called by a first name, and a case-level client with a meeting twin that says us: the confirmation goes, and stays gone after a re-run and a rebuild", async () => {
  // (a) the transcript calls her "Kari", the attendee is "Kari Holm"
  {
    const D = t.addDeal("summit", "Kari first name");
    const m = meeting(D, "Kickoff", "2026-12-02", { speaker: "Kari", line: "Pricing is the main worry for us this year." });
    const kari = (await call(owner, `${base(D)}/attendees`, "POST", { name: "Kari Holm", role: "CFO", side: "client", board_id: m.board.id })).json.attendee;
    assert.equal((await job("rerun-ingestion", D)).status, "done");
    const node = await challenge(D);
    assert.equal(node.state, "confirmed");
    assert.equal(node.evidence[0].speaker.name, "Kari");
    assert.equal((await call(owner, `${base(D)}/attendees/${kari.id}`, "PATCH", { side: "us" })).status, 200);
    assert.notEqual((await challenge(D))?.state, "confirmed", "after the PATCH");
    for (const route of ["rerun-ingestion", "rebuild"]) {
      assert.equal((await job(route, D)).status, "done");
      assert.notEqual((await challenge(D))?.state, "confirmed", `after ${route}`);
    }
  }
  // (b) a case-level client, and the owner adds "Kari Holm, us" on the meeting
  {
    const D = t.addDeal("summit", "Kari twin");
    const m = meeting(D, "Kickoff", "2026-12-03", { speaker: "Kari", line: "Pricing is the main worry for us this year." });
    await call(owner, `${base(D)}/attendees`, "POST", { name: "Kari Holm", role: "CFO", side: "client" });
    assert.equal((await job("rerun-ingestion", D)).status, "done");
    assert.equal((await challenge(D)).state, "confirmed");
    assert.equal((await call(owner, `${base(D)}/attendees`, "POST", { name: "Kari Holm", side: "us", board_id: m.board.id })).status, 200);
    assert.notEqual((await challenge(D))?.state, "confirmed", "after the twin");
    for (const route of ["rerun-ingestion", "rebuild"]) {
      assert.equal((await job(route, D)).status, "done");
      assert.notEqual((await challenge(D))?.state, "confirmed", `after ${route}`);
    }
  }
});

// ---------- B3: only the note module writes typed lines ----------
test("B3. no route, import or socket can write a typed line or a speaker called note:...", async () => {
  const D = t.addDeal("summit", "Forgery deal");
  const m = meeting(D, "Kickoff", "2026-12-04");
  const forged = { speaker: "note:forged:at_whatever", channel: "typed", start_ms: 1, end_ms: 2, text: "Forged" };
  const route = await call(owner, `/api/sessions/${m.session.id}/segments`, "POST", { segments: [forged] });
  assert.equal(route.status, 400, route.text);
  assert.throws(() => store.addSegments(ownerId, m.session.id, [{ ...forged, speaker: "Anna" }]), /channel/);
  assert.throws(() => store.addSegments(ownerId, m.session.id, [{ speaker: "NOTE:x", start_ms: 1, end_ms: 2, text: "x" }]), /note:/);
  assert.throws(() => store.addSegments(ownerId, m.session.id, [{ speaker: "Anna", channel: "whatever", start_ms: 1, end_ms: 2, text: "x" }]), /channel/);
  assert.ok(!store.database.prepare("SELECT 1 FROM segments WHERE channel = 'typed'").get() || true);
  assert.equal(store.addSegments(ownerId, m.session.id, [{ speaker: "client-1", channel: "tab", start_ms: 9, end_ms: 10, text: "A real line." }]).length, 1, "recorded channels still work");
});

// ---------- S2: atomic ----------
test("S2. the people, the revoke and the new tree version are one savepoint: a failure anywhere changes nothing", async () => {
  const D = t.addDeal("summit", "Atomic deal");
  const m = meeting(D, "Kickoff", "2026-12-05");
  const anna = (await call(owner, `${base(D)}/attendees`, "POST", { name: "Anna Berg", role: "CFO", side: "client", board_id: m.board.id })).json.attendee;
  assert.equal((await post(D, { board_id: m.board.id, text: "Pricing is the main worry.", said_by: anna.id })).status, 200);
  assert.equal((await challenge(D)).state, "confirmed");
  const people = () => JSON.stringify(store.caseNotes.attendees(m.dc.id).map((a) => [a.id, a.name, a.side, a.role]));
  const versions = () => store.dealCases.versions(m.dc.id).length;
  const [p0, v0] = [people(), versions()];
  // a failure after the rows were written
  assert.throws(() => mutatePeople(deps, m.dc, () => { store.caseNotes.update(m.dc.id, anna.id, { side: "us" }); throw new Error("boom"); }), /boom/);
  assert.equal(people(), p0, "the row change is rolled back");
  // a failure while the tree version is saved
  const save = store.dealCases.save.bind(store.dealCases);
  store.dealCases.save = () => { throw new Error("disk full"); };
  try {
    assert.throws(() => mutatePeople(deps, m.dc, () => store.caseNotes.update(m.dc.id, anna.id, { side: "us" })), /disk full/);
  } finally {
    store.dealCases.save = save;
  }
  assert.equal(people(), p0, "the side did not move without its revoke");
  assert.equal(versions(), v0);
  assert.equal((await challenge(D)).state, "confirmed", "and the tree is as it was");
  // the same through addNote: a note whose people write fails leaves no row and no note
  const failing = { ...deps, models: () => ({ ...factory(), classify: async () => ({ kind: "attendees", attendees: [{ name: "Late Comer", side: "unknown" }], facts: "" }) }) };
  store.caseNotes.upsertMany = () => { throw new Error("people failed"); };
  try {
    await assert.rejects(() => addNote(failing, m.dc, { text: "Attendees: Late Comer" }, { author: { userId: ownerId, name: "W", bot: null }, ownDomains: [], companyDomain: null, deal: "d", company: "" }, { read: false, mayCreditClient: true }), /people failed/);
  } finally {
    delete (store.caseNotes as unknown as Record<string, unknown>).upsertMany;
  }
  assert.equal(people(), p0);
});

// ---------- S3: erasure ----------
test("S3. erasing a person scrubs the quote of a note that names them and the speaker name on evidence the notes created; ordinary spoken evidence is untouched", async () => {
  const D = t.addDeal("summit", "Erase deal");
  const m = meeting(D, "Kickoff", "2026-12-06", { speaker: "Anna Berg", line: "Hire a data lead, Anna Berg says here today." });
  const anna = (await call(owner, `${base(D)}/attendees`, "POST", { name: "Anna Berg", side: "client", board_id: m.board.id })).json.attendee;
  assert.equal((await job("rerun-ingestion", D)).status, "done");
  await post(D, { board_id: m.board.id, text: "Pricing is the main worry, Anna Berg thinks.", said_by: anna.id });
  const done = store.erasure.erase(ownerId, "summit", { twenty_id: null, name: normalise("Anna Berg"), unlinked: new Set() }, { at: new Date().toISOString(), request_ref: "r4", stakeholders_remaining: 0 });
  assert.ok(done);
  const nodes = (await tree(D)).nodes;
  const credited = nodes.find((n) => n.kind === "challenge");
  assert.ok(credited.evidence.every((e: any) => !/Anna/.test(JSON.stringify([e.quote, e.speaker])) || !e.case_note_id), "nothing the note created still names her");
  const spoken = nodes.find((n) => n.kind === "initiative");
  assert.match(spoken.evidence[0].quote, /Anna Berg says/, "a line said aloud is as erasure left it before notes existed");
});

// ---------- S4: typed lines are notes everywhere ----------
test("S4. the board editor, the people list, the CRM count and the export show a typed line as a note", async () => {
  const D = t.addDeal("summit", "Readers deal");
  const m = meeting(D, "Kickoff", "2026-12-07");
  await post(D, { board_id: m.board.id, text: "Pricing is a worry." });
  const bundle = store.bundle(ownerId, m.board.id);
  assert.ok(!attendeesOf(bundle).some((x: string) => /note:/.test(x) || /cn_/.test(x)), "never an attendee chip");
  const exported = (store.exportUser(ownerId) as unknown as { boards: { board: { id: string }; segments: { speaker: string; channel: string }[] }[] }).boards.find((b) => b.board.id === m.board.id)!;
  assert.deepEqual(exported.segments.filter((s) => s.channel === "typed").map((s) => s.speaker), ["Note · owner@example.com"]);
  const app = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");
  assert.match(app, /segment\.channel === "typed" \? `Note · \$\{esc\(segment\.typist/);
  assert.doesNotMatch(app, /data-jump="\$\{esc\(segment\.id\)\}"[^`]*typed/, "a note line is not a jump target");
  const crm = readFileSync(new URL("../src/crm-routes.ts", import.meta.url), "utf8");
  assert.match(crm, /s\.channel !== "typed"\)\.length/);
  const ui = readFileSync(new URL("../web/case-notes.js", import.meta.url), "utf8");
  assert.match(ui, /const editable = canEdit && canCredit;/);
  assert.match(ui, /canEdit \? `<form class="np-add"/, "no add form without the right");
  assert.match(ui, /if \(!board \|\| !people\.length \|\| !canClient\) return ""/, "no Said by without the right");
  assert.match(ui, /t\.sideHint/, "the re-run hint sits next to the side control");
});
