// Round 5 of the review: correctness fixes only. What a colleague said aloud never confirms, however the colleague got onto our side; an invite never turns a hand-set
// client; a failed people step leaves no facts behind; erasure reaches every place a note's words are kept.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { mutatePeople } from "../src/case-notes.ts";
import { claimCase } from "../src/case-listener.ts";
import { makeMatcher } from "../src/case-attendees.ts";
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
const addPerson = (deal: string, body: Record<string, unknown>) => call(owner, `${base(deal)}/attendees`, "POST", body);
const tree = async (deal: string) => ((await call(owner, base(deal))).json.tree ?? { nodes: [] }) as { nodes: any[] };
const node = async (deal: string, kind: string): Promise<any> => (await tree(deal)).nodes.find((n) => n.kind === kind);
const deps = { ai: { store, client: null, config: {} } as never, models: () => factory() };
const ics = (lines: string[]) => ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "DTSTART:20261201T090000Z", "SUMMARY:Kickoff", ...lines, "END:VEVENT", "END:VCALENDAR"].join("\r\n");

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
const PRICING = "Pricing is the main worry for us this year.";
const confirmed = async (D: string, label: string, expect: boolean) => assert.equal((await node(D, "challenge"))?.state === "confirmed", expect, label);
/** The state must hold through a re-run and a rebuild: the mark on the evidence is what they respect. */
const holds = async (D: string, label: string) => {
  for (const route of ["rerun-ingestion", "rebuild"]) {
    assert.notEqual((await job(route, D)).status, "failed");
    await confirmed(D, `${label}, after ${route}`, false);
  }
};
const attendee = (m: { dc: { id: string } }, name: string) => store.caseNotes.attendees(m.dc.id).find((a) => a.name === name)!;

// ---------- 1. A colleague's words never confirm, by any path to our side ----------
test("1a. a client set to Not set and then to our side", async () => {
  const D = t.addDeal("summit", "Path a");
  const m = meeting(D, "Kickoff", "2026-12-02", { speaker: "Kari", line: PRICING });
  const kari = (await addPerson(D, { name: "Kari Holm", side: "client", board_id: m.board.id })).json.attendee;
  assert.notEqual((await job("rerun-ingestion", D)).status, "failed");
  await confirmed(D, "listed as the client", true);
  assert.equal((await call(owner, `${base(D)}/attendees/${kari.id}`, "PATCH", { side: "unknown" })).status, 200);
  assert.equal((await call(owner, `${base(D)}/attendees/${kari.id}`, "PATCH", { side: "us" })).status, 200);
  await confirmed(D, "after Our side", false);
  await holds(D, "1a");
});
test("1b. a client deleted and added again as ours", async () => {
  const D = t.addDeal("summit", "Path b");
  const m = meeting(D, "Kickoff", "2026-12-03", { speaker: "Kari", line: PRICING });
  const kari = (await addPerson(D, { name: "Kari Holm", side: "client", board_id: m.board.id })).json.attendee;
  assert.notEqual((await job("rerun-ingestion", D)).status, "failed");
  await confirmed(D, "listed as the client", true);
  assert.equal((await call(owner, `${base(D)}/attendees/${kari.id}`, "DELETE")).status, 200);
  await confirmed(D, "deleted (nobody listed: she counts as the client again)", true);
  assert.equal((await addPerson(D, { name: "Kari Holm", side: "us", board_id: m.board.id })).status, 200);
  await confirmed(D, "added again as ours", false);
  await holds(D, "1b");
});
test("1c. a case-level client and a meeting twin added with the default side, then set to us", async () => {
  const D = t.addDeal("summit", "Path c");
  const m = meeting(D, "Kickoff", "2026-12-04", { speaker: "Kari", line: PRICING });
  await addPerson(D, { name: "Kari Holm", side: "client" });
  assert.notEqual((await job("rerun-ingestion", D)).status, "failed");
  await confirmed(D, "case-level client", true);
  const twin = (await addPerson(D, { name: "Kari Holm", board_id: m.board.id })).json.attendee;
  assert.equal(twin.side, "unknown");
  assert.equal((await call(owner, `${base(D)}/attendees/${twin.id}`, "PATCH", { side: "us" })).status, 200);
  await confirmed(D, "twin set to us", false);
  await holds(D, "1c");
});
test("1d. a speaker nobody had listed, then listed as ours", async () => {
  const D = t.addDeal("summit", "Path d");
  const m = meeting(D, "Kickoff", "2026-12-05", { speaker: "Kari", line: PRICING });
  assert.notEqual((await job("rerun-ingestion", D)).status, "failed");
  await confirmed(D, "nobody listed", true);
  assert.equal((await addPerson(D, { name: "Kari Holm", side: "us", board_id: m.board.id })).status, 200);
  await confirmed(D, "listed as ours", false);
  await holds(D, "1d");
});
test("1e. a bare 'Kari' on our side beside the client 'Kari Holm'", async () => {
  const D = t.addDeal("summit", "Path e");
  const m = meeting(D, "Kickoff", "2026-12-06", { speaker: "Kari", line: PRICING });
  await addPerson(D, { name: "Kari Holm", side: "client", board_id: m.board.id });
  assert.notEqual((await job("rerun-ingestion", D)).status, "failed");
  await confirmed(D, "Kari Holm is the client", true);
  assert.equal((await addPerson(D, { name: "Kari", side: "us", board_id: m.board.id })).status, 200);
  await confirmed(D, "a bare Kari on our side", false);
  await holds(D, "1e");
});

// ---------- 2. A first name two people share ----------
test("2. 'Per' is ours when one Per is ours, even after a client Per is added", async () => {
  const people = [{ name: "Per Olsen", role: "", org: "", side: "us" as const }, { name: "Per Hansen", role: "", org: "", side: "client" as const }];
  assert.equal(makeMatcher(people)("Per"), null, "by default a shared first name matches nobody");
  assert.equal(makeMatcher(people, { usWins: true })("Per")?.name, "Per Olsen");
  assert.equal(makeMatcher([people[1], { name: "Per Berg", role: "", org: "", side: "client" as const }], { usWins: true })("Per"), null, "no one of them is ours");
  const D = t.addDeal("summit", "Per deal");
  const m = meeting(D, "Kickoff", "2026-12-07", { speaker: "Per", line: PRICING });
  await addPerson(D, { name: "Per Olsen", side: "us", board_id: m.board.id });
  assert.notEqual((await job("rerun-ingestion", D)).status, "failed");
  await confirmed(D, "Per Olsen is ours", false);
  await addPerson(D, { name: "Per Hansen", side: "client", board_id: m.board.id });
  assert.notEqual((await job("rerun-ingestion", D)).status, "failed");
  await confirmed(D, "after a client Per is added", false);
});

// ---------- 3. A failed people step leaves no facts behind ----------
test("3. the people step fails (the cap) after the facts were saved: the version holds nothing of the note", async () => {
  const D = t.addDeal("summit", "Cap deal");
  const m = meeting(D, "Kickoff", "2026-12-08");
  const ok = await post(D, { text: "Pricing is the main worry." });
  assert.equal(ok.status, 200, ok.text);
  assert.ok(ok.json.version, "a plain note saves a version (the test is meaningful)");
  await call(owner, `/api/deal-cases/summit/${D}/notes/${ok.json.note.id}`, "DELETE");
  for (let i = 0; i < 3; i++) store.caseNotes.upsertMany(m.dc.id, null, Array.from({ length: 99 }, (_, j) => ({ name: `Filler ${i}-${j}` })), "manual", null);
  store.caseNotes.upsertMany(m.dc.id, null, [{ name: "Filler last" }, { name: "Filler last 2" }, { name: "Filler last 3" }], "manual", null);
  assert.equal(store.caseNotes.attendees(m.dc.id).length, 300);
  const before = store.dealCases.versions(m.dc.id).length;
  const bad = await post(D, { text: "Attendees: Over One, Over Two\nPricing is the main worry." });
  assert.equal(bad.status, 400, bad.text);
  assert.equal(store.caseNotes.notes(m.dc.id).length, 0, "no note");
  const latest = store.dealCases.latest(m.dc.id)?.tree;
  assert.ok(!JSON.stringify(latest ?? {}).includes("cn_"), "no evidence naming a note that is gone");
  assert.ok(store.dealCases.versions(m.dc.id).length >= before);
});

// ---------- 4. An invite does not turn a hand-set client ----------
test("4. a hand-set client is not given an address on our own domain: the address is left off and the person is told", async () => {
  const D = t.addDeal("summit", "Invite deal");
  const m = meeting(D, "Kickoff", "2026-12-09");
  const same = (await addPerson(D, { name: "Per Olsen", side: "client", board_id: m.board.id })).json.attendee;
  const r1 = await post(D, { board_id: m.board.id, filename: "a.ics", text: ics(["ATTENDEE;CN=Per Olsen:mailto:per@harbor.example"]) });
  assert.equal(r1.status, 200, r1.text);
  assert.deepEqual(r1.json.side_checks, ["Per Olsen is marked Client by hand but the invite shows an address on our own domain. Check their side."]);
  assert.match(r1.json.summary, /Check their side/);
  const row = store.caseNotes.attendee(m.dc.id, same.id)!;
  assert.equal(row.side, "client");
  assert.equal(row.email, "", "the address was not attached");
  // A case-level hand-set client, the invite on a meeting.
  const D2 = t.addDeal("summit", "Invite deal 2");
  const m2 = meeting(D2, "Kickoff", "2026-12-10");
  await addPerson(D2, { name: "Per Olsen", side: "client" });
  const r2 = await post(D2, { board_id: m2.board.id, filename: "a.ics", text: ics(["ATTENDEE;CN=Per Olsen:mailto:per@harbor.example"]) });
  assert.equal(r2.json.side_checks.length, 1);
  assert.deepEqual(store.caseNotes.attendees(m2.dc.id).map((a) => [a.name, a.side, a.email, a.board_id]), [["Per Olsen", "client", "", null]], "no twin that says us was created over the hand edit");
  const ui = readFileSync(new URL("../web/case-notes.js", import.meta.url), "utf8");
  assert.match(ui, /r\.side_checks/, "shown beside the box");
});

// ---------- 5. Two people with one name in one invite ----------
test("5. two people called the same, with two addresses, stay two rows", async () => {
  const D = t.addDeal("summit", "Twins deal");
  const m = meeting(D, "Kickoff", "2026-12-11");
  const r = await post(D, { board_id: m.board.id, filename: "a.ics", text: ics(["ATTENDEE;CN=Sam Lee:mailto:sam@northwind.example", "ATTENDEE;CN=Sam Lee:mailto:sam.lee@acme.example"]) });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(store.caseNotes.attendees(m.dc.id).map((a) => a.email).sort(), ["sam.lee@acme.example", "sam@northwind.example"]);
  // One without an address is still the one with it.
  const again = await post(D, { board_id: m.board.id, text: "Attendees: Sam Lee (CFO)" });
  assert.equal(again.status, 200);
  assert.equal(store.caseNotes.attendees(m.dc.id).length, 2);
});

// ---------- 6. Erasure reaches power, plan, people, and notes credited to the person ----------
test("6. erasing a person scrubs a note said by them, and the power, plan and people items it backs", async () => {
  const D = t.addDeal("summit", "Erase deal 5");
  const m = meeting(D, "Kickoff", "2026-12-12");
  const anna = (await addPerson(D, { name: "Anna Berg", side: "client", board_id: m.board.id })).json.attendee;
  const said = await post(D, { board_id: m.board.id, text: "Pricing is the main worry.", said_by: anna.id });
  assert.equal(said.status, 200, said.text);
  const latest = store.dealCases.latest(m.dc.id)!;
  const doc = structuredClone(latest.tree) as any;
  const src = { case_note_id: said.json.note.id, attendee_id: anna.id, meeting_board_id: m.board.id, quote: "Our budget is settled", date: "2026-12-12", speaker: { name: "Anna Berg", title: "" } };
  doc.power.decision_maker = { ...doc.power.decision_maker, status: "confirmed", text: "Anna decides", sources: [{ ...src }] };
  doc.plan.next_step = { ...doc.plan.next_step, status: "confirmed", text: "Anna sends the plan", sources: [{ ...src }] };
  doc.people = [...doc.people, { id: "pp_x", name: "Anna Berg", sources: [{ ...src }] }];
  store.dealCases.save(m.dc.id, doc, "user");
  const done = store.erasure.erase(ownerId, "summit", { twenty_id: null, name: normalise("Anna Berg"), unlinked: new Set() }, { at: new Date().toISOString(), request_ref: "r5", stakeholders_remaining: 0 });
  assert.ok(done);
  const after = store.dealCases.latest(m.dc.id)!.tree as any;
  const dump = JSON.stringify(after);
  assert.ok(!dump.includes("Anna"), "her name is nowhere in the tree");
  assert.ok(!dump.includes("budget is settled"), "nor what she said in power, plan or people");
  assert.ok(!dump.includes("Pricing is the main worry"), "nor the quote of the note credited to her");
  assert.equal(store.caseNotes.notes(m.dc.id)[0].text, "[erased on request]", "the note, though its words never named her");
  const typed = store.database.prepare("SELECT text FROM segments WHERE channel = 'typed'").all() as { text: string }[];
  assert.ok(typed.length > 0 && typed.every((r) => r.text === "[erased on request]"), "and its typed line");
});

// ---------- 7. Bot detection ----------
test("7. a bot with an empty name is still a bot", () => {
  const src = readFileSync(new URL("../src/case-routes.ts", import.meta.url), "utf8");
  assert.match(src, /currentActor\(\) \? currentActor\(\)!\.bot_name \|\| "Bot" : null/);
  assert.doesNotMatch(src, /currentActor\(\)\?\.bot_name \?\? null/);
});

// ---------- 8. The claim is always given back ----------
test("8. a savepoint that cannot be opened still releases the case", () => {
  const D = t.addDeal("summit", "Claim deal");
  const m = meeting(D, "Kickoff", "2026-12-13");
  const db = store.database as unknown as { exec: (sql: string) => void };
  const real = db.exec.bind(db);
  db.exec = (sql: string) => {
    if (sql === "SAVEPOINT people_change") throw new Error("cannot open");
    return real(sql);
  };
  try {
    assert.throws(() => mutatePeople(deps, m.dc, () => 1), /cannot open/);
  } finally {
    delete (db as unknown as Record<string, unknown>).exec;
  }
  assert.doesNotThrow(() => claimCase(m.dc.id)(), "the case is free");
});

// ---------- 9. Moving a case-level person revokes only where they left ----------
test("9. moving a case-level client onto one meeting keeps what she said there and revokes what she was credited on the other", async () => {
  const D = t.addDeal("summit", "Move deal");
  const a = meeting(D, "Meeting A", "2026-12-14");
  const b = meeting(D, "Meeting B", "2026-12-15");
  const anna = (await addPerson(D, { name: "Anna Berg", side: "client" })).json.attendee;
  assert.equal((await post(D, { board_id: a.board.id, text: "Pricing is the main worry.", said_by: anna.id })).status, 200);
  assert.equal((await post(D, { board_id: b.board.id, text: "We must hire a data lead.", said_by: anna.id })).status, 200);
  assert.equal((await node(D, "challenge")).state, "confirmed");
  assert.equal((await node(D, "initiative")).state, "confirmed");
  const r = await call(owner, `${base(D)}/attendees/move`, "POST", { ids: [anna.id], board_id: a.board.id });
  assert.equal(r.status, 200, r.text);
  assert.equal((await node(D, "challenge")).state, "confirmed", "she is still the client on A");
  assert.notEqual((await node(D, "initiative")).state, "confirmed", "she is not on B any more");
});

// ---------- 10. 200 clients x 40 meetings with accented names ----------
test("10. 200 clients on 40 meetings with accented names: a note, adding one person and a role edit stay quick", async () => {
  const D = t.addDeal("summit", "Accent deal");
  const first = meeting(D, "Meeting 0", "2026-12-16");
  for (let i = 1; i < 40; i++) meeting(D, `Meeting ${i}`, "2026-12-16");
  const names = (from: number) => Array.from({ length: 100 }, (_, i) => ({ name: `Åse Ørnæs-Müller ${from + i}`, side: "client" }));
  store.caseNotes.upsertMany(first.dc.id, null, names(0), "manual", null);
  store.caseNotes.upsertMany(first.dc.id, null, names(100), "manual", null);
  const rows: string[] = [];
  const timed = async (label: string, run: () => Promise<unknown>) => {
    const t0 = performance.now();
    await run();
    const ms = performance.now() - t0;
    rows.push(`${label}: ${ms.toFixed(0)} ms`);
    assert.ok(ms < 2000, `${label}: ${ms.toFixed(0)} ms`);
  };
  await timed("small note (no people)", async () => assert.equal((await post(D, { text: "Pricing is the main worry." })).status, 200));
  await timed("add one person", async () => assert.equal((await addPerson(D, { name: "Ægir Ólafsson", side: "client" })).status, 200));
  const one = attendee(first, "Åse Ørnæs-Müller 7");
  await timed("PATCH a role", async () => assert.equal((await call(owner, `${base(D)}/attendees/${one.id}`, "PATCH", { role: "CFO" })).status, 200));
  console.log(`Round 5 timing, 200 clients x 40 meetings, accented names\n${rows.join("\n")}`);
});

// ---------- 11. Dead code is gone ----------
test("11. what the scope cut left behind is removed", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.doesNotMatch(read("../src/case-attendees.ts"), /matchAttendee|isFreeMail/);
  assert.doesNotMatch(read("../src/case-notes-store.ts"), /^  find\(/m);
  assert.doesNotMatch(read("../src/case-notes.ts"), /const credit = |const guess = /);
  assert.doesNotMatch(read("../web/case-notes.js"), /disabled title=/);
});
