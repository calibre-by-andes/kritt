// Transcript intake: parsers for each export format, speaker mapping, the create-new company and deal path against the Twenty stub,
// the duplicate warning, and the guards (sign-in, workspace wall, size, no transcript text in the audit or logs).
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { INTAKE_MAX_CHARS, parseIntake, textHash, toSegments } from "../src/intake.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { buildZip } from "../src/zip.ts";
import { startStub } from "./twenty-stub.ts";

const json = { "content-type": "application/json" };
const tmp = (name: string) => path.join(mkdtempSync(path.join(tmpdir(), "kritt-intake-")), name);
const harbor = await startStub("harbor-key", "harbor");
const summit = await startStub("summit-key", "summit");
const logged: string[] = [];
const realLog = console.log;
console.log = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
const app = createApp(loadConfig({
  ...process.env, KRITT_DB: tmp("i.sqlite"), KRITT_SEED_DEMO: "0", KRITT_FORCE_MOCK: "1", KRITT_PASSWORD_LOGIN: "1", KRITT_REGISTRATION: "open", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "",
  KRITT_TWENTY_MAX_PER_MIN: "100000", KRITT_TWENTY_URL_HARBOR: harbor.url, KRITT_TWENTY_KEY_HARBOR: harbor.key, KRITT_TWENTY_URL_SUMMIT: summit.url, KRITT_TWENTY_KEY_SUMMIT: summit.key,
}));
const base = `http://127.0.0.1:${await app.listen(0)}`;
test.after(async () => { console.log = realLog; await app.close(); await harbor.close(); await summit.close(); });

async function signUp(email: string) {
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: "Sam Seller", password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, p: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
  const raw = body instanceof Uint8Array;
  const r = await fetch(base + p, { method, headers: { cookie, ...(body && !raw ? json : {}), ...headers }, body: body ? (raw ? (body as unknown as BodyInit) : JSON.stringify(body)) : undefined });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}
async function waitFor(cookie: string, jobId: string) {
  for (let i = 0; i < 100; i++) {
    const j = (await call(cookie, `/api/intake/jobs/${jobId}`)).json;
    if (j.status !== "running") return j;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the intake job did not finish");
}

const seller = await signUp("intake-seller@example.com");

const TEAMS_LIKE = `[00:00:03] Sam Seller: Thanks for making time. What is the goal for this year?
[00:00:09] Anna Berg: We need to cut the closing time.
[00:00:20] Anna Berg: And I own the budget, around one million kroner.
[00:00:31] Sam Seller: What happens if nothing changes?`;

test("parsers: bracketed timestamps with names, and plain Name: lines", () => {
  const p = parseIntake(TEAMS_LIKE);
  assert.equal(p.format, "labelled");
  assert.deepEqual(p.speakers.map((s) => [s.label, s.lines]), [["Sam Seller", 2], ["Anna Berg", 1]], "a speaker twice in a row is one line");
  assert.equal(p.lines[0].start_ms, 3000);
  assert.equal(p.lines.length, 3);
  assert.equal(p.has_speakers, true);
  assert.ok(p.duration_ms! > 31000);
  const plain = parseIntake("Sam: Hello there.\nAnna: Hi.\nSam: Let us start.");
  assert.deepEqual(plain.speakers.map((s) => s.label), ["Sam", "Anna"]);
  assert.equal(plain.lines[0].start_ms, null);
  const zoom = parseIntake("00:01:02 Anna Berg: We use three systems.\n00:01:10 Sam Seller: Which ones?");
  assert.equal(zoom.lines[0].start_ms, 62000);
  assert.deepEqual(zoom.speakers.map((s) => s.label), ["Anna Berg", "Sam Seller"]);
  const fireflies = parseIntake("Anna Berg (00:00:05): We are growing.\nSam Seller (00:00:12): Tell me more.");
  assert.equal(fireflies.lines[1].start_ms, 12000);
});

test("parsers: Otter and Teams style headings with the words on the next lines", () => {
  const otter = parseIntake("Anna Berg  0:03\nWe want a single agreement.\nIt is too slow today.\n\nSam Seller  0:21\nWhat does slow cost you?\n\nAnna Berg  0:40\nAbout two weeks a quarter.");
  assert.equal(otter.format, "headed");
  assert.deepEqual(otter.speakers.map((s) => [s.label, s.lines]), [["Anna Berg", 2], ["Sam Seller", 1]]);
  assert.equal(otter.lines[0].text, "We want a single agreement. It is too slow today.");
  assert.equal(otter.lines[1].start_ms, 21000);
  const teams = parseIntake("0:00:03 Anna Berg\nHello and welcome.\n0:00:09 Sam Seller\nThanks.");
  assert.equal(teams.format, "headed");
  assert.deepEqual(teams.speakers.map((s) => s.label), ["Anna Berg", "Sam Seller"]);
  const bracket = parseIntake("[00:00:03] Anna Berg\nHello.\n[00:00:09] Sam Seller\nHi.");
  assert.equal(bracket.format, "headed");
});

test("parsers: WebVTT with voice tags and Name: prefixes, and SRT cues", () => {
  const vtt = parseIntake(`WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\n<v Anna Berg>We need <b>fewer</b> handoffs.</v>\n\n2\n00:00:05.500 --> 00:00:08.000\nSam Seller: How many today?\n\nNOTE a comment\n\n00:01:00.000 --> 00:01:03.000\nStill talking.`);
  assert.equal(vtt.format, "vtt");
  assert.deepEqual(vtt.lines.map((l) => [l.speaker, l.start_ms]), [["Anna Berg", 1000], ["Sam Seller", 5500], [null, 60000]]);
  assert.equal(vtt.lines[0].text, "We need fewer handoffs.");
  const srt = parseIntake("1\n00:00:01,000 --> 00:00:03,000\nAnna Berg: Hello.\n\n2\n00:00:04,000 --> 00:00:06,000\nSam Seller: Hi, thanks.\n");
  assert.equal(srt.format, "srt");
  assert.deepEqual(srt.speakers.map((s) => s.label), ["Anna Berg", "Sam Seller"]);
  assert.equal(srt.lines[1].start_ms, 4000);
});

test("parsers: plain text without speakers is fine, and long paragraphs are split", () => {
  const p = parseIntake("We spoke about the budget.\n\nThey will decide in March.");
  assert.equal(p.has_speakers, false);
  assert.deepEqual(p.lines.map((l) => l.speaker), [null, null]);
  const long = parseIntake(`${"This is a sentence about the plan. ".repeat(60)}`);
  assert.ok(long.lines.length >= 3 && long.lines.every((l) => l.text.length <= 700));
  assert.equal(parseIntake("Note: this is not a person\nSummary: nor this").has_speakers, false, "common headings are not speakers");
  assert.equal(textHash("Hello,   WORLD [00:01:02]"), textHash("hello world"), "case, spacing and timestamps do not change the fingerprint");
});

test("speaker mapping: seller lines become seller, client lines keep the chosen name, loose lines go to the first client voice", () => {
  const p = parseIntake(`A loose line before any label.\n${TEAMS_LIKE}`);
  const segs = toSegments(p, { "Sam Seller": { role: "seller" }, "Anna Berg": { role: "client", name: "Anna B." } });
  assert.deepEqual([...new Set(segs.map((s) => s.speaker))], ["client-1", "seller", "Anna B."]);
  assert.equal(segs.filter((s) => s.speaker === "seller").length, 2);
  const unnamed = toSegments(parseIntake(TEAMS_LIKE), { "Sam Seller": { role: "seller" }, "Anna Berg": { role: "client" } });
  assert.ok(unnamed.some((s) => s.speaker === "Anna Berg"));
});


test("parse endpoint: text, a .docx, the size cap, and other file types", async () => {
  const ok = await call(seller, "/api/intake/parse", "POST", { text: TEAMS_LIKE });
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.json.format, ok.json.has_speakers, ok.json.speakers.length], ["labelled", true, 2]);
  assert.ok(!("text" in ok.json), "the text is not echoed for pasted input");
  const xml = `<w:document><w:body><w:p><w:r><w:t>Anna Berg: We need less friction.</w:t></w:r></w:p><w:p><w:r><w:t>Sam Seller: Say more.</w:t></w:r></w:p></w:body></w:document>`;
  const docx = buildZip([{ name: "[Content_Types].xml", data: Buffer.from("<x/>") }, { name: "word/document.xml", data: Buffer.from(xml) }]);
  const d = await call(seller, "/api/intake/parse", "POST", new Uint8Array(docx), { "x-filename": "call.docx", "content-type": "application/octet-stream" });
  assert.equal(d.status, 200);
  assert.deepEqual(d.json.speakers.map((s: any) => s.label), ["Anna Berg", "Sam Seller"]);
  assert.match(d.json.text, /less friction/);
  assert.equal((await call(seller, "/api/intake/parse", "POST", new Uint8Array([1, 2, 3]), { "x-filename": "x.pdf", "content-type": "application/octet-stream" })).status, 415);
  assert.equal((await call(seller, "/api/intake/parse", "POST", { text: "x".repeat(INTAKE_MAX_CHARS + 1) })).status, 413);
  assert.equal((await call(seller, "/api/intake/parse", "POST", { text: "   " })).status, 400);
});

test("create: a new company and a new deal in the chosen workspace, a real board with transcript, notes, coverage and link", async () => {
  summit.reset(); harbor.reset();
  const out = await call(seller, "/api/intake/boards", "POST", {
    workspace: "summit", text: TEAMS_LIKE, meeting_at: "2026-10-20T09:30:00.000Z", title: "Kickoff call", language: "en",
    company: { name: "Fjord Volt AS", domain: "fjordvolt.no" },
    deal: { name: "Fjord Volt renewal", stage: "MEETING", amount: "250000", currency: "usd", close_date: "2027-03-31" },
    speakers: { "Sam Seller": { role: "seller" }, "Anna Berg": { role: "client", name: "Anna Berg", title: "CFO" } },
  });
  assert.equal(out.status, 202, JSON.stringify(out.json));
  assert.equal(out.json.deal.created, true);
  const job = await waitFor(seller, out.json.job_id);
  assert.equal(job.status, "done", job.error);
  assert.ok(summit.data.companies.some((c) => c.name === "Fjord Volt AS"), "the company was created in Summit");
  const opp = summit.data.opportunities.find((o) => o.name === "Fjord Volt renewal")!;
  assert.deepEqual([opp.stage, opp.amount.currencyCode, opp.amount.amountMicros, opp.closeDate], ["MEETING", "USD", 250_000_000_000, "2027-03-31"]);
  assert.equal(harbor.calls.length, 0, "the Harbor workspace was never touched");
  assert.ok(summit.calls.every((c) => c.auth === "Bearer summit-key"));
  const board = (await call(seller, `/api/boards/${job.board_id}`)).json;
  assert.equal(board.board.opportunity_name, "Kickoff call");
  assert.deepEqual([board.board.crm_workspace, board.board.crm_opportunity_id], ["summit", opp.id]);
  assert.equal(board.segments.length, 3);
  assert.equal(board.segments[0].speaker, "seller");
  assert.equal(board.segments[1].speaker, "Anna Berg");
  assert.equal(board.sessions[0].consent_checkbox, true);
  assert.equal(board.sessions[0].started_at, "2026-10-20T09:30:00.000Z");
  assert.ok(board.items.length > 0, "the extraction ran and made notes");
  const station = (await call(seller, `/api/boards/${job.board_id}/station`)).json;
  assert.ok(station.passes > 0, "the station passes ran");
  const me = (await call(seller, "/api/auth/me")).json.user.id as string;
  const seg = app.store.bundle(me, job.board_id);
  assert.match(seg.segments[0].text, /goal for this year/);
  // the send dialog starts filled in from the speakers step
  const draft = (await call(seller, `/api/boards/${job.board_id}/crm/draft`)).json;
  assert.deepEqual(draft.speakers.map((s: any) => [s.speaker, s.name, s.role]), [["Anna Berg", "Anna Berg", "CFO"]]);
  // the audit holds ids only, and nothing logged carries the transcript
  const audit = JSON.stringify(app.store.crmAuditFor(job.board_id));
  assert.ok(!/closing time|goal for this year|one million/.test(audit));
  assert.ok(!logged.some((l) => /closing time|goal for this year|one million/.test(l)), "transcript text is never logged");
  // an existing company's people are offered for matching
  const company = summit.data.companies.find((c) => c.name === "Fjord Volt AS")!;
  summit.data.people.push({ id: randomUUID(), name: { firstName: "Anna", lastName: "Berg" }, jobTitle: "CFO", emails: { primaryEmail: "" }, companyId: company.id });
  const people = await call(seller, `/api/crm/summit/companies/${company.id}/people`);
  assert.deepEqual(people.json.people.map((p: any) => [p.name, p.job_title]), [["Anna Berg", "CFO"]]);
  // second use of the same company name reuses it instead of making a twin
  const again = await call(seller, "/api/intake/boards", "POST", { workspace: "summit", text: "We talked about timing.", company: { name: "fjord kraft as" }, deal: { name: "Second deal" } });
  assert.equal(again.status, 202);
  await waitFor(seller, again.json.job_id);
  assert.equal(summit.data.companies.filter((c) => /fjord kraft/i.test(c.name)).length, 1);
});

test("duplicate: the same text on the same deal warns before a second board, and goes through when forced", async () => {
  const company = summit.data.companies.find((c) => c.name === "Fjord Volt AS")!;
  const opp = summit.data.opportunities.find((o) => o.name === "Fjord Volt renewal")!;
  const body = { workspace: "summit", text: TEAMS_LIKE.toUpperCase(), company: { id: company.id }, deal: { id: opp.id }, speakers: { "SAM SELLER": { role: "seller" }, "ANNA BERG": { role: "client" } } };
  const dup = await call(seller, "/api/intake/boards", "POST", body);
  assert.equal(dup.status, 409);
  assert.ok(dup.json.duplicate.board_id);
  assert.match(dup.json.error, /already on that deal/);
  const before = app.store.listBoards((await call(seller, "/api/auth/me")).json.user.id).length;
  const forced = await call(seller, "/api/intake/boards", "POST", { ...body, force: true });
  assert.equal(forced.status, 202);
  assert.equal((await waitFor(seller, forced.json.job_id)).status, "done");
  assert.equal(app.store.listBoards((await call(seller, "/api/auth/me")).json.user.id).length, before + 1);
  // different text on the same deal is not a duplicate
  const other = await call(seller, "/api/intake/boards", "POST", { ...body, text: "A different meeting about pricing.", speakers: {} });
  assert.equal(other.status, 202);
  await waitFor(seller, other.json.job_id);
});

test("guards: sign-in, workspace wall, deal and company must match, roles, size", async () => {
  assert.equal((await fetch(`${base}/api/intake/boards`, { method: "POST", headers: json, body: JSON.stringify({ workspace: "summit", text: "x" }) })).status, 401);
  assert.equal((await fetch(`${base}/api/intake/parse`, { method: "POST", headers: json, body: JSON.stringify({ text: "x" }) })).status, 401);
  assert.equal((await fetch(`${base}/api/intake/jobs/anything`)).status, 401);
  assert.equal((await fetch(`${base}/intake`)).status, 200, "the page is a static shell");
  const gCompany = summit.data.companies.find((c) => c.name === "Fjord Volt AS")!;
  summit.reset(); harbor.reset();
  // a Summit company id in an OIDC request is looked up in Harbor only, and is not found there
  const wall = await call(seller, "/api/intake/boards", "POST", { workspace: "harbor", text: "Hello there.", company: { id: gCompany.id }, deal: { name: "Nope" } });
  assert.ok([404, 502].includes(wall.status));
  assert.equal(summit.calls.length, 0, "the Summit workspace was not read for an OIDC request");
  assert.ok(harbor.calls.every((c) => c.auth === "Bearer harbor-key"));
  assert.equal(harbor.data.opportunities.length, 0, "nothing was created");
  const other = summit.data.opportunities.find((o) => o.name === "Second deal")!;
  const mismatch = await call(seller, "/api/intake/boards", "POST", { workspace: "summit", text: "Hello there.", company: { name: "Brand New Co" }, deal: { id: other.id } });
  assert.equal(mismatch.status, 400, "a deal from another company is refused");
  assert.equal((await call(seller, "/api/intake/boards", "POST", { workspace: "summit", text: TEAMS_LIKE, company: { id: gCompany.id }, deal: { name: "Roles" }, speakers: { "Sam Seller": { role: "client" }, "Anna Berg": { role: "client" } } })).status, 400, "someone must be marked as you");
  assert.equal((await call(seller, "/api/intake/boards", "POST", { workspace: "summit", text: "x".repeat(INTAKE_MAX_CHARS + 1), company: { id: gCompany.id }, deal: { name: "Big" } })).status, 413);
  assert.equal((await call(seller, "/api/intake/boards", "POST", { workspace: "summit", text: "", company: { id: gCompany.id }, deal: { name: "Empty" } })).status, 400);
  assert.equal((await call(seller, "/api/intake/boards", "POST", { workspace: "summit", text: "Hi.", company: { id: gCompany.id }, deal: { name: "Bad stage", stage: "meeting" } })).status, 400);
  assert.equal((await call(seller, "/api/intake/boards", "POST", { workspace: "summit", text: "Hi.", company: { id: gCompany.id }, deal: { name: "Bad amount", amount: "12" } })).status, 400, "an amount needs a currency");
  assert.equal((await call(seller, "/api/intake/boards", "POST", { workspace: "nowhere", text: "Hi." })).status, 400);
  // another seller cannot read this seller's job
  const out = await call(seller, "/api/intake/boards", "POST", { workspace: "summit", text: "One more line.", company: { id: gCompany.id }, deal: { name: "Job owner check" } });
  const intruder = await signUp("intruder@example.com");
  assert.equal((await call(intruder, `/api/intake/jobs/${out.json.job_id}`)).status, 404);
  await waitFor(seller, out.json.job_id);
});
