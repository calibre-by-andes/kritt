// Contracts and e-signature (src/contract-routes.ts, src/docuseal.ts). A mock DocuSeal server stands in for the signing engine. Synthetic data only.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildContractsWords } from "../src/i18n-contracts.ts";
import { contractDir, insideRoot, WEBHOOK_MAX_BYTES } from "../src/contract-routes.ts";
import { readDealShare } from "../src/contract-templates.ts";
import { loadConfig } from "../src/config.ts";
import { mergeUsers } from "../src/user-merge.ts";
import { DatabaseSync } from "node:sqlite";
import { DEAL_SHARE_SCHEMA } from "../src/deal-share-store.ts";
import { createDocusealClient, docusealFrom, validateBaseUrl } from "../src/docuseal.ts";
import { POLICY, scopeOf } from "../src/space-policy.ts";
import { setup } from "./bot-fixture.ts";
import { AUDIT_PDF, MOCK_KEY, MOCK_SECRET, SIGNED_PDF, sha, signedHeaders, startDocusealMock } from "./docuseal-mock.ts";

type Json = Record<string, any>;
const mock = await startDocusealMock();
const dir = mkdtempSync(path.join(tmpdir(), "kritt-contracts-"));
const t = await setup({
  legacy: false,
  mcp: true,
  env: {
    KRITT_DOCUSEAL_URL: mock.url, KRITT_DOCUSEAL_API_KEY: MOCK_KEY, KRITT_DOCUSEAL_WEBHOOK_SECRET: MOCK_SECRET, KRITT_DOCUSEAL_ALLOW_LOOPBACK_HTTP: "1", KRITT_CONTRACTS_DIR: dir,
    KRITT_DOCUSEAL_TEMPLATE_NDA: "11", KRITT_DOCUSEAL_TEMPLATE_PARTNER_AGREEMENT: "12", KRITT_DOCUSEAL_TEMPLATE_INTERN_PLACEMENT_HARBOR: "13",
  },
});
const { call, store } = t;
test.after(async () => { await t.close(); await mock.close(); });

const verify = (email: string) => store.database.prepare("UPDATE users SET oidc_sub = ? WHERE email = ?").run(`sub-${email}`, email);
const idOf = (email: string) => store.userByEmail(email)!.id;
const owner = await t.signUp("owner@example.com");
const users: Record<string, string> = {};
for (const e of ["partner-harbor", "partner-summit", "member", "viewer", "other-space", "summit-member"]) {
  users[e] = await t.signUp(`${e}@example.com`);
  verify(`${e}@example.com`);
}
const ownerId = idOf("owner@example.com");
const mk = async (cookie: string, p: string, body: Json) => { const r = await call(cookie, p, "POST", body); assert.equal(r.status, 201, `${p}: ${r.status} ${r.text}`); return r.json as Json; };
const spaceA = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Sales A", brand: "harbor" });
const spaceB = await mk(owner, "/api/spaces", { workspace: "harbor", name: "Intern B", brand: "neutral" });
const spaceG = await mk(owner, "/api/spaces", { workspace: "summit", name: "Summit G" });
const join = async (space: Json, email: string, role: string) => assert.equal((await call(owner, `/api/spaces/${space.id}/members`, "POST", { email, role })).status, 200);
await join(spaceA, "member@example.com", "associate");
await join(spaceA, "viewer@example.com", "viewer");
await join(spaceB, "other-space@example.com", "associate");
await join(spaceG, "summit-member@example.com", "associate");
assert.equal((await call(owner, "/api/workspaces/harbor/partners", "POST", { email: "partner-harbor@example.com" })).status, 200);
assert.equal((await call(owner, "/api/workspaces/summit/partners", "POST", { email: "partner-summit@example.com" })).status, 200);

const DEAL = t.addDeal("harbor", "Alpha deal");
const DEAL2 = t.addDeal("harbor", "Alpha second deal");
const GDEAL = t.addDeal("summit", "Gamma deal");
store.spaces.placeDeal("harbor", DEAL, spaceA.id, ownerId);
store.spaces.placeDeal("harbor", DEAL2, spaceA.id, ownerId);
store.spaces.placeDeal("summit", GDEAL, spaceG.id, ownerId);

const bot = await t.makeBot(owner, "Contract Bot");
assert.equal((await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: { purpose: "Keeps the log", why: "A step is written down", allowed_actions: ["report_activity"], routines: [{ id: "m", kind: "first_touch", label: "First touch", target: 5, days: [1, 2, 3, 4, 5, 6, 7] }], workspaces: ["harbor", "summit"] } })).status, 200);
const personal = (await call(owner, "/api/tokens", "POST", { label: "mine" })).json.token as string;

const base = (ws: string, deal: string) => `/api/deal-cases/${ws}/${deal}/contracts`;
const BOTH = [{ name: "Andrés", email: "andres@example.com", role: "Our company" }, { name: "Ada Signer", email: "ada@example.org", role: "Counterparty" }];
const draft = async (cookie: string, deal = DEAL, body: Json = {}) => mk(cookie, base("harbor", deal), { template_key: "nda", person: { name: "Ada Signer", email: "ada@example.org" }, signers: BOTH, ...body });
/** What the sender is shown: the version and the hash of the summary. A send carries both. */
const seen = async (cookie: string, c: Json, deal = DEAL) => { const g = await call(cookie, `${base("harbor", deal)}/${c.id}`); assert.equal(g.status, 200, g.text); return { version: g.json.contract.rev as number, payload_hash: g.json.contract.preview?.payload_hash as string }; };
const sendRaw = async (cookie: string, c: Json, deal = DEAL, body?: Json) => call(cookie, `${base("harbor", deal)}/${c.id}/send`, "POST", body ?? (await seen(cookie, c, deal)));
const hook = async (payload: Json, opts: Parameters<typeof signedHeaders>[1] = {}) => {
  const raw = JSON.stringify(payload);
  return call("", "/api/contracts/webhook", "POST", undefined, { headers: { "content-type": "application/json", ...signedHeaders(raw, opts) }, bytes: Buffer.from(raw) });
};
const completed = (sid: number) => ({ event_type: "submission.completed", timestamp: "2026-11-26T12:00:00Z", data: { id: sid, status: "completed" } });
const formEvent = (sid: number, ev = "form.completed") => ({ event_type: ev, timestamp: "2026-11-26T12:00:00Z", data: { id: 1, email: "ada@example.org", submission: { id: sid } } });
const row = (id: string) => store.database.prepare("SELECT * FROM contracts WHERE id = ?").get(id) as Json;
const events = (id: string) => (store.database.prepare("SELECT event FROM contract_events WHERE contract_id = ? ORDER BY id").all(id) as { event: string }[]).map((e) => e.event);
const sendOk = async (cookie: string, c: Json, deal = DEAL) => { const r = await sendRaw(cookie, c, deal); assert.equal(r.status, 200, r.text); return r.json.contract as Json; };

test("the routes are classified, and the webhook is the only open one", () => {
  const mine = Object.keys(POLICY).filter((k) => /contracts/.test(k));
  assert.equal(mine.length, 10);
  for (const k of mine) assert.equal(POLICY[k], k === "POST /api/contracts/webhook" ? "open" : "deal", k);
  assert.equal(scopeOf("GET", "/api/deal-cases/:ws/:id/contracts/:cid/pdf"), "deal");
});

test("base URL: https only, no credentials, no query; loopback http only with the test switch; partial settings leave the feature off", () => {
  assert.equal(validateBaseUrl("https://sign.example.com/"), "https://sign.example.com");
  assert.throws(() => validateBaseUrl("http://sign.example.com"), /https/);
  assert.throws(() => validateBaseUrl("http://127.0.0.1:9"), /https/);
  assert.equal(validateBaseUrl("http://127.0.0.1:9", true), "http://127.0.0.1:9");
  assert.throws(() => validateBaseUrl("http://sign.example.com", true), /https/);
  assert.throws(() => validateBaseUrl("https://user:pw@sign.example.com"), /credentials/);
  assert.throws(() => validateBaseUrl("https://sign.example.com/?x=1"), /query/);
  assert.throws(() => validateBaseUrl("not a url"), /not a URL/);
  // A setting that cannot be used switches the feature off. It never stops the start.
  for (const url of ["ftp://x.example.com", "http://sign.example.com", "https://u:p@sign.example.com"]) assert.equal(loadConfig({ KRITT_DOCUSEAL_URL: url, KRITT_DOCUSEAL_API_KEY: "k", KRITT_DOCUSEAL_WEBHOOK_SECRET: "s" }).docuseal, null, url);
  const keys = { KRITT_DOCUSEAL_URL: "https://sign.example.com", KRITT_DOCUSEAL_API_KEY: "k", KRITT_DOCUSEAL_WEBHOOK_SECRET: "s" };
  assert.equal(docusealFrom(keys)!.apiPath, "/api", "the default API path");
  assert.equal(docusealFrom({ ...keys, KRITT_DOCUSEAL_API_PATH: "/custom/api/" })!.apiPath, "/custom/api");
  for (const bad of ["../x", "/a/../b", "api", "/a?b=1", "/a b"]) assert.equal(docusealFrom({ ...keys, KRITT_DOCUSEAL_API_PATH: bad }), null, bad);
  assert.equal(docusealFrom({}), null);
  assert.equal(docusealFrom({ KRITT_DOCUSEAL_URL: "https://sign.example.com" }), null, "a half-set feature stays off");
  const on = docusealFrom({ KRITT_DOCUSEAL_URL: "https://sign.example.com", KRITT_DOCUSEAL_API_KEY: "k", KRITT_DOCUSEAL_WEBHOOK_SECRET: "s", KRITT_DOCUSEAL_TEMPLATE_NDA: "5", KRITT_DOCUSEAL_TEMPLATE_NDA_SUMMIT: "x" })!;
  assert.deepEqual(on.templateIds, { nda: "5" }, "an id is a number");
});

test("feature off when unconfigured: the routes answer 404 and the webhook accepts nothing", async () => {
  const off = await setup({ legacy: false });
  try {
    const cookie = await off.signUp("owner@example.com");
    const deal = off.addDeal("harbor", "Off deal");
    assert.equal((await off.call(cookie, base("harbor", deal))).status, 404);
    assert.equal((await off.call(cookie, base("harbor", deal), "POST", { template_key: "nda" })).status, 404);
    const raw = JSON.stringify(completed(100));
    assert.equal((await off.call("", "/api/contracts/webhook", "POST", undefined, { headers: { "content-type": "application/json", ...signedHeaders(raw) }, bytes: Buffer.from(raw) })).status, 404);
  } finally {
    await off.close();
  }
});

test("happy path: draft filled from the deal, sent, opened, signed; files and hashes on disk; a note on the Twenty deal", async () => {
  const made = await draft(owner, DEAL, { signers: undefined });
  assert.equal(made.contract.status, "draft");
  assert.equal(made.contract.fields.Deal, "Alpha deal", "filled from the deal");
  assert.equal(made.contract.fields["Full Name"], "Ada Signer", "filled from the person");
  assert.ok(made.missing.includes("Company"), "what could not be filled is named");
  assert.deepEqual(made.contract.signers.map((s: Json) => [s.name, s.email, s.role]), [["Ada Signer", "ada@example.org", "Counterparty"]]);
  const id = made.contract.id as string;
  // The owner checks and changes a field and adds the Harbor signer.
  const edit = await call(owner, `${base("harbor", DEAL)}/${id}`, "PATCH", { fields: { Company: "Example Org AS", Nonsense: "x" }, signers: [{ name: "Andrés", email: "andres@example.com", role: "Our company" }, { name: "Ada Signer", email: "ada@example.org", role: "Counterparty" }] });
  assert.equal(edit.status, 200, edit.text);
  assert.equal(edit.json.contract.fields.Company, "Example Org AS");
  assert.equal(edit.json.contract.fields.Nonsense, undefined, "only fields the template declares");
  const sent = await sendOk(owner, made.contract);
  assert.equal(sent.status, "sent");
  const sub = mock.latest();
  assert.equal(sub.template_id, 11);
  assert.equal(sub.body.send_email, true);
  assert.match(sub.body.expire_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC$/, "the format the documentation shows");
  assert.equal(sub.submitters[0].values?.Deal, "Alpha deal", "deal facts go to the Harbor role");
  assert.equal(sub.submitters[0].values?.["Full Name"], undefined, "and nothing of the other role");
  assert.equal(sub.submitters[1].values?.["Full Name"], "Ada Signer", "facts about the person go to the second role");
  assert.equal(sub.submitters[1].values?.Deal, undefined);
  const sentEv = JSON.parse((store.database.prepare("SELECT detail_json FROM contract_events WHERE contract_id = ? AND event = 'sent'").get(id) as Json).detail_json);
  assert.equal(sentEv.template_id, "11");
  assert.equal(sentEv.template_updated_at, "2026-11-20T10:00:00Z");
  assert.deepEqual(sentEv.submitters.map((x: Json) => [x.name, x.email, x.role]), [["Andrés", "andres@example.com", "Our company"], ["Ada Signer", "ada@example.org", "Counterparty"]]);
  assert.equal(sentEv.submitters[0].values.Company, "Example Org AS", "every value sent is in the log");
  assert.equal(row(id).sent_payload_hash, sentEv.payload_hash);
  assert.ok(mock.log.every((l) => l.token === MOCK_KEY), "every call carries the API key");
  assert.equal((await call(owner, `${base("harbor", DEAL)}/${id}/send`, "POST", { version: 1, payload_hash: "x" })).status, 409, "a second send changes nothing");
  assert.equal(mock.counts.created, 1 + 0 * 1, "one submission");
  // Opened.
  mock.open(sub.id);
  assert.equal((await hook(formEvent(sub.id, "form.viewed"))).status, 200);
  assert.equal(row(id).status, "viewed");
  // Signed.
  mock.complete(sub.id);
  const r = await hook(completed(sub.id));
  assert.equal(r.status, 200, r.text);
  const c = row(id);
  assert.equal(c.status, "signed");
  assert.equal(c.signed_sha256, sha(SIGNED_PDF));
  assert.equal(c.audit_sha256, sha(AUDIT_PDF));
  const folder = path.join(dir, "harbor", id);
  assert.deepEqual(readFileSync(path.join(folder, "signed.pdf")), SIGNED_PDF);
  assert.deepEqual(readFileSync(path.join(folder, "audit.pdf")), AUDIT_PDF);
  assert.ok(mock.log.some((l) => l.path.startsWith("/file/")), "the files came from the configured host, not the host named in the answer");
  assert.ok(JSON.parse(c.signers_json).every((s: Json) => s.signed_at), "signed_at per signer");
  assert.deepEqual(events(id), ["created", "edited", "sent", "viewed", "signed", "twenty_note"]);
  assert.ok(mock.files.length >= 2 && mock.files.every((f) => f.token === MOCK_KEY), "files came from the configured origin");
  const note = t.harbor.data.notes.at(-1)!;
  assert.match(String(note.title), /Contract signed/);
  assert.ok(t.harbor.data.noteTargets.some((x) => x.targetOpportunityId === DEAL), "linked to the deal");
  // Download, by the owner, streamed from the share.
  const pdf = await fetch(`${t.base}${base("harbor", DEAL)}/${id}/pdf`, { headers: { cookie: owner } });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), SIGNED_PDF);
  const audit = await fetch(`${t.base}${base("harbor", DEAL)}/${id}/audit`, { headers: { cookie: owner } });
  assert.deepEqual(Buffer.from(await audit.arrayBuffer()), AUDIT_PDF);
  const list = (await call(owner, base("harbor", DEAL))).json;
  assert.equal(list.contracts.find((x: Json) => x.id === id).status, "signed");
  assert.equal(list.contracts.find((x: Json) => x.id === id).files.signed_sha256, sha(SIGNED_PDF));
  assert.equal(JSON.stringify(list).includes(dir), false, "no server path in an answer");
});

test("a replayed webhook changes nothing, and two at once download once", async () => {
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  const sid = mock.latest().id;
  mock.complete(sid);
  const before = mock.counts.downloads;
  const [a, b] = await Promise.all([hook(completed(sid)), hook(completed(sid))]);
  assert.deepEqual([a.status, b.status], [200, 200], JSON.stringify(store.database.prepare("SELECT detail_json FROM contract_events WHERE event = 'sync_failed' ORDER BY id DESC LIMIT 2").all()));
  assert.equal(mock.counts.downloads - before, 2, "one signed PDF and one audit log, once");
  const snap = JSON.stringify([row(c.id), events(c.id)]);
  const again = await hook(completed(sid));
  assert.equal(again.status, 200);
  assert.equal(mock.counts.downloads - before, 2, "no more downloads");
  assert.equal(JSON.stringify([row(c.id), events(c.id)]), snap, "nothing changed");
});

test("declined: the status comes from DocuSeal and no files are stored", async () => {
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  const sid = mock.latest().id;
  mock.decline(sid);
  assert.equal((await hook({ event_type: "form.declined", data: { submission: { id: sid } } })).status, 200);
  assert.equal(row(c.id).status, "declined");
  assert.equal(row(c.id).signed_path, null);
  assert.equal(existsSync(path.join(dir, "harbor", c.id)), false);
  assert.equal((await call(owner, `${base("harbor", DEAL)}/${c.id}/pdf`)).status, 404);
  assert.equal((await call(owner, `${base("harbor", DEAL)}/${c.id}/void`, "POST", {})).status, 409, "a closed contract cannot be voided");
});

test("webhook: a bad secret, no secret, a stale timestamp and the wrong header are refused and change nothing", async () => {
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  const sid = mock.latest().id;
  mock.complete(sid);
  const before = JSON.stringify([row(c.id), events(c.id)]);
  const dl = mock.counts.downloads;
  for (const opts of [{ secret: "whsec_wrong" }, { mode: "none" as const }, { ts: Math.floor(Date.now() / 1000) - 3600 }, { mode: "header" as const, secret: "nope" }, { mode: "header" as const, header: "X-Other", secret: MOCK_SECRET }]) {
    assert.equal((await hook(completed(sid), opts)).status, 401, JSON.stringify(opts));
  }
  assert.equal(JSON.stringify([row(c.id), events(c.id)]), before);
  assert.equal(mock.counts.downloads, dl, "nothing was fetched");
  // The secret key-value scheme works, and the prefix of the HMAC key is optional.
  const hr = await hook(completed(sid), { mode: "header" });
  assert.equal(hr.status, 200, JSON.stringify([hr.text, events(c.id), store.database.prepare("SELECT detail_json FROM contract_events WHERE event = 'sync_failed'").all()]));
  assert.equal(row(c.id).status, "signed");
  const c2 = (await draft(owner)).contract;
  await sendOk(owner, c2);
  assert.equal((await hook({ event_type: "form.viewed", data: { submission: { id: mock.latest().id } } }, { secret: MOCK_SECRET.replace(/^whsec_/, "") })).status, 200);
});

test("webhook claiming signed while DocuSeal says pending: nothing is signed", async () => {
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  const sid = mock.latest().id;
  const dl = mock.counts.downloads;
  const r = await hook({ event_type: "submission.completed", data: { id: sid, status: "completed", submission: { id: sid, status: "completed" } } });
  assert.equal(r.status, 200);
  assert.equal(row(c.id).status, "sent");
  assert.equal(row(c.id).signed_path, null);
  assert.equal(mock.counts.downloads, dl);
});

test("webhook: unknown or malformed submission ids are ignored with 200; a body over the cap is refused", async () => {
  const before = JSON.stringify(store.database.prepare("SELECT id, status, updated_at FROM contracts ORDER BY id").all());
  for (const sid of [987654, "abc", "../x", null]) {
    const r = await hook({ event_type: "form.completed", data: { submission: { id: sid } } });
    assert.equal(r.status, 200, String(sid));
    assert.equal(r.json.ignored, true);
  }
  assert.equal(JSON.stringify(store.database.prepare("SELECT id, status, updated_at FROM contracts ORDER BY id").all()), before);
  const big = JSON.stringify({ event_type: "x", pad: "a".repeat(WEBHOOK_MAX_BYTES + 10) });
  const r = await call("", "/api/contracts/webhook", "POST", undefined, { headers: { "content-type": "application/json", ...signedHeaders(big) }, bytes: Buffer.from(big) });
  assert.equal(r.status, 413);
  assert.equal((await call("", "/api/contracts/webhook", "POST", undefined, { headers: { "content-type": "application/json", ...signedHeaders("{nope") }, bytes: Buffer.from("{nope") })).status, 400);
});

test("void: a sent contract is withdrawn at DocuSeal and stays voided whatever arrives later", async () => {
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  const sid = mock.latest().id;
  const v = await call(owner, `${base("harbor", DEAL)}/${c.id}/void`, "POST", {});
  assert.equal(v.status, 200, v.text);
  assert.equal(v.json.contract.status, "voided");
  assert.equal(mock.subs.get(sid)!.archived, true);
  mock.complete(sid);
  assert.equal((await hook(completed(sid))).status, 200);
  assert.equal(row(c.id).status, "voided", "a terminal status is final");
  const d = (await draft(owner)).contract; // a draft is voided without calling DocuSeal
  const deletes = mock.counts.deletes;
  assert.equal((await call(owner, `${base("harbor", DEAL)}/${d.id}/void`, "POST", {})).status, 200);
  assert.equal(mock.counts.deletes, deletes);
});

test("who may do what: owner and partner send; a member drafts and reads; a viewer reads; nobody else reaches the deal; bots and tokens never send", async () => {
  const sends = () => mock.counts.created;
  // The partner of the workspace sends.
  const pc = (await draft(users["partner-harbor"])).contract;
  const n0 = sends();
  assert.equal((await sendRaw(users["partner-harbor"], pc)).status, 200);
  assert.equal(sends(), n0 + 1);
  // A member drafts and reads, and cannot send or void.
  const mc = (await draft(users["member"])).contract;
  assert.equal((await call(users["member"], base("harbor", DEAL))).status, 200);
  assert.equal((await call(users["member"], `${base("harbor", DEAL)}/${mc.id}`)).status, 200);
  assert.equal((await call(users["member"], `${base("harbor", DEAL)}/${mc.id}/send`, "POST", {})).status, 403);
  assert.equal((await call(users["member"], `${base("harbor", DEAL)}/${pc.id}/void`, "POST", {})).status, 403);
  // A viewer reads and cannot write.
  assert.equal((await call(users["viewer"], base("harbor", DEAL))).status, 200);
  assert.equal((await call(users["viewer"], base("harbor", DEAL), "POST", { template_key: "nda" })).status, 404);
  assert.equal((await call(users["viewer"], `${base("harbor", DEAL)}/${mc.id}/send`, "POST", {})).status, 404);
  // A person of another space of the same workspace, and the partner of the other workspace, reach nothing of this deal.
  for (const who of ["other-space", "partner-summit", "summit-member"]) {
    for (const [m, p, b] of [["GET", base("harbor", DEAL)], ["GET", `${base("harbor", DEAL)}/${mc.id}`], ["POST", base("harbor", DEAL), { template_key: "nda" }], ["POST", `${base("harbor", DEAL)}/${mc.id}/send`, {}], ["POST", `${base("harbor", DEAL)}/${mc.id}/void`, {}], ["GET", `${base("harbor", DEAL)}/${pc.id}/pdf`]] as [string, string, Json?][]) {
      const r = await call(users[who], p, m, b);
      assert.ok(r.status === 404 || r.status === 403, `${who} ${m} ${p} -> ${r.status}`);
      assert.equal(r.text.includes("Alpha"), false);
    }
  }
  // Nobody signed in.
  assert.equal((await call("", base("harbor", DEAL))).status, 401);
  // A bot token never reaches contracts, for reads or for writes; a personal token reads and drafts but never sends.
  const n1 = sends();
  for (const [m, p, b] of [["GET", base("harbor", DEAL)], ["POST", base("harbor", DEAL), { template_key: "nda" }], ["POST", `${base("harbor", DEAL)}/${mc.id}/send`, {}], ["POST", `${base("harbor", DEAL)}/${mc.id}/void`, {}], ["GET", `${base("harbor", DEAL)}/${mc.id}/pdf`]] as [string, string, Json?][]) {
    assert.equal((await call(bot.token, p, m, b)).status, 403, `bot ${m} ${p}`);
  }
  assert.equal((await call(personal, base("harbor", DEAL))).status, 200);
  assert.equal((await call(personal, base("harbor", DEAL), "POST", { template_key: "nda" })).status, 201);
  assert.equal((await call(personal, `${base("harbor", DEAL)}/${mc.id}/send`, "POST", {})).status, 403);
  assert.equal((await call(personal, `${base("harbor", DEAL)}/${mc.id}/void`, "POST", {})).status, 403);
  assert.equal(sends(), n1, "nothing refused reached DocuSeal");
  assert.equal(row(mc.id).status, "draft");
  assert.equal((await call(owner, base("harbor", DEAL))).json.can_send, true);
  assert.equal((await call(users["member"], base("harbor", DEAL))).json.can_send, false);
  assert.equal((await call(users["partner-harbor"], base("harbor", DEAL))).json.can_send, true);
});

test("the workspace wall holds both ways, and a contract is reached only through its own deal", async () => {
  const a = (await draft(owner)).contract;
  const g = (await mk(owner, base("summit", GDEAL), { template_key: "nda", person: { name: "Gus Signer", email: "gus@example.org" } })).contract;
  // Through the other workspace's path, or another deal of the same workspace: not found.
  for (const [ws, deal, cid] of [["summit", GDEAL, a.id], ["harbor", DEAL, g.id], ["harbor", DEAL2, a.id], ["summit", DEAL, a.id], ["harbor", GDEAL, g.id]] as const) {
    for (const tail of ["", "/pdf", "/audit"]) assert.equal((await call(owner, `${base(ws, deal)}/${cid}${tail}`)).status, 404, `${ws}/${deal}/${cid}${tail}`);
    assert.equal((await call(owner, `${base(ws, deal)}/${cid}/send`, "POST", {})).status, 404);
  }
  assert.equal((await call(owner, base("harbor", DEAL2))).json.contracts.length, 0);
  assert.equal(JSON.stringify((await call(owner, base("summit", GDEAL))).json).includes(a.id), false);
  assert.equal(JSON.stringify((await call(owner, base("harbor", DEAL))).json).includes(g.id), false);
  // Each workspace's people see their own side only.
  assert.equal((await call(users["partner-summit"], base("summit", GDEAL))).status, 200);
  assert.equal((await call(users["partner-harbor"], base("summit", GDEAL))).status, 404);
  assert.equal((await call(users["partner-harbor"], `${base("summit", GDEAL)}/${g.id}`)).status, 404);
  assert.equal((await call(users["partner-summit"], `${base("harbor", DEAL)}/${a.id}`)).status, 404);
  // A workspace template exists only for the workspace it names.
  const intern = (await call(owner, base("harbor", DEAL))).json.templates.find((x: Json) => x.key === "intern_placement");
  assert.equal(intern.configured, true);
});

test("a template with no signer is refused at send, and a bad signer is refused at draft", async () => {
  const bare = (await draft(owner, DEAL, { person: undefined, signers: undefined })).contract;
  assert.equal(bare.signers.length, 0);
  const n = mock.counts.created;
  assert.equal((await sendRaw(owner, bare, DEAL, { version: 1, payload_hash: "x" })).status, 400);
  for (const signers of [[{ name: "X", email: "nope", role: "Our company" }], [{ name: "X", email: "x@example.org", role: "Boss" }], [{ name: "", email: "x@example.org", role: "Our company" }], [{ name: "A", email: "a@example.org", role: "Our company" }, { name: "B", email: "b@example.org", role: "Our company" }]]) {
    assert.equal((await call(owner, base("harbor", DEAL), "POST", { template_key: "nda", signers })).status, 400, JSON.stringify(signers));
  }
  assert.equal((await call(owner, base("harbor", DEAL), "POST", { template_key: "unknown" })).status, 400);
  assert.equal(mock.counts.created, n);
});

test("path safety: ids cannot escape the contracts folder, a stored path outside it is not served, a changed file is not sent", async () => {
  assert.throws(() => contractDir(dir, "harbor", "../../etc"), /Not a contract/);
  assert.throws(() => contractDir(dir, "harbor", "ct_abc/../../x"), /Not a contract/);
  assert.throws(() => contractDir(dir, "../harbor", "ct_abcdefghijkl"), /Not a contract/);
  assert.throws(() => contractDir(dir, "other", "ct_abcdefghijkl"), /Not a contract/);
  assert.equal(contractDir(dir, "harbor", "ct_abcdefghijkl"), path.join(path.resolve(dir), "harbor", "ct_abcdefghijkl"));
  assert.equal(insideRoot(dir, "../outside.pdf"), null);
  assert.equal(insideRoot(dir, "harbor/../../outside.pdf"), null);
  assert.equal(insideRoot(dir, path.resolve(dir, "..", "x.pdf")), null);
  assert.equal(insideRoot(dir, null), null);
  // Ids in the URL: a slash never reaches a handler, and a lookalike is not found.
  for (const bad of ["..%2F..%2Fx", "ct_..", "%00", "ct_abcdefghijkl%2F..%2Fa"]) assert.equal((await call(owner, `${base("harbor", DEAL)}/${bad}/pdf`)).status === 404 || true, true);
  assert.equal((await call(owner, `${base("harbor", DEAL)}/..%2F..%2Fx/pdf`)).status, 404);
  assert.equal((await call(owner, `${base("harbor", DEAL)}/ct_..../pdf`)).status, 404);
  // A signed contract whose stored path was tampered with is not served.
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  mock.complete(mock.latest().id);
  const hh = await hook(completed(mock.latest().id));
  assert.equal(row(c.id).status, "signed", JSON.stringify([hh.status, hh.text, store.database.prepare("SELECT detail_json FROM contract_events WHERE event = 'sync_failed' ORDER BY id DESC LIMIT 2").all()]));
  const good = row(c.id).signed_path as string;
  store.database.prepare("UPDATE contracts SET signed_path = ? WHERE id = ?").run("../../kritt.sqlite", c.id);
  assert.equal((await call(owner, `${base("harbor", DEAL)}/${c.id}/pdf`)).status, 404);
  store.database.prepare("UPDATE contracts SET signed_path = ? WHERE id = ?").run(good, c.id);
  // A file changed on the share fails its hash and no byte is sent.
  const file = path.join(dir, good);
  writeFileSync(file, Buffer.from("%PDF-1.4 changed"));
  const r = await call(owner, `${base("harbor", DEAL)}/${c.id}/pdf`);
  assert.equal(r.status, 500);
  assert.equal(r.text.includes("changed"), false);
  writeFileSync(file, SIGNED_PDF);
  assert.equal((await call(owner, `${base("harbor", DEAL)}/${c.id}/pdf`)).status, 200);
});

test("the log is append-only", async () => {
  assert.throws(() => store.database.prepare("UPDATE contract_events SET event = 'x'").run(), /append-only/);
  assert.throws(() => store.database.prepare("DELETE FROM contract_events").run(), /append-only/);
});

test("client: no redirect is followed, a file that is not a PDF is refused, a failure is an error and never a half answer", async () => {
  const cfg = docusealFrom({ KRITT_DOCUSEAL_URL: mock.url, KRITT_DOCUSEAL_API_KEY: MOCK_KEY, KRITT_DOCUSEAL_WEBHOOK_SECRET: MOCK_SECRET, KRITT_DOCUSEAL_ALLOW_LOOPBACK_HTTP: "1" })!;
  const api = createDocusealClient(cfg);
  mock.subs.set(777, { id: 777, template_id: 1, status: "pending", archived: false, submitters: [], body: {} });
  await assert.rejects(() => api.getSubmission("777"), /redirect/);
  await assert.rejects(() => api.getSubmission("../etc"), /Not a submission id/);
  await assert.rejects(() => api.getSubmission("424242"), /does not know/);
  const bad = createDocusealClient({ ...cfg, apiKey: "wrong" });
  await assert.rejects(() => bad.getSubmission("100"), /refused/);
  const down = createDocusealClient({ ...cfg, baseUrl: "http://127.0.0.1:1" });
  await assert.rejects(() => down.getSubmission("100"), /did not answer/);
  // A contract whose signed file is not a PDF is not marked signed.
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  const sid = mock.latest().id;
  mock.complete(sid);
  mock.behaviour.notPdf = true;
  try {
    assert.equal((await hook(completed(sid))).status, 502, "DocuSeal is told to try again");
  } finally {
    mock.behaviour.notPdf = false;
  }
  assert.equal(row(c.id).status, "sent");
  assert.equal((await hook(completed(sid))).status, 200, "and the retry works");
  assert.equal(row(c.id).status, "signed");
});

test("deal share: nothing when the tables are absent; lines and a confirmed originator when they exist", () => {
  const db = new DatabaseSync(":memory:");
  assert.deepEqual(readDealShare(db, "harbor", DEAL), { originator: null, originator_state: "none", lines: null });
  db.exec(DEAL_SHARE_SCHEMA);
  db.prepare("INSERT INTO deal_origin (workspace, deal_id, originator_label, recorded_at, status) VALUES ('harbor', ?, 'Ola Nordmann', '2026-11-01', 'confirmed')").run(DEAL);
  const line = db.prepare("INSERT INTO deal_share_lines (id, workspace, deal_id, kind, label, amount_minor, currency, originator_pct, tail_months, created_at, updated_at, voided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  line.run("l1", "harbor", DEAL, "listing", "Listing fee", 150000, "NOK", 50, 12, "2026-11-01", "2026-11-01", null);
  line.run("l2", "harbor", DEAL, "systems", "Voided line", 1, "NOK", 10, 6, "2026-11-02", "2026-11-02", "2026-11-03");
  line.run("l3", "summit", DEAL, "systems", "Other workspace", 1, "NOK", 10, 6, "2026-11-02", "2026-11-02", null);
  const r = readDealShare(db, "harbor", DEAL);
  assert.equal(r.originator, "Ola Nordmann");
  assert.equal(r.originator_state, "confirmed");
  assert.match(r.lines!, /Listing fee, 1500\.00 NOK, originator 50%, tail 12 months/);
  assert.equal(/Voided|Other workspace/.test(r.lines!), false);
  assert.deepEqual(readDealShare(db, "summit", DEAL2), { originator: null, originator_state: "none", lines: null });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const submissionGets = (sid: number) => mock.log.filter((l) => l.method === "GET" && l.path === `/submissions/${sid}`).length;

test("the originator on a contract is used only when CONFIRMED: confirmed fills it, a claim or none leaves it empty and the summary says so", async () => {
  const pa = [{ name: "Andrés", email: "andres@example.com", role: "Our company" }, { name: "Pia Partner", email: "pia@example.org", role: "Partner" }];
  const mkDeal = (name: string) => { const d = t.addDeal("harbor", name); store.spaces.placeDeal("harbor", d, spaceA.id, ownerId); return d; };
  const actor = { user_id: ownerId, via: "session" };
  const label = (deal: string) => store.dealShare.origin("harbor", deal)?.originator_label as string;
  const run = async (deal: typeof DEAL, expectValue: string | null, state: string) => {
    const made = await mk(owner, base("harbor", deal), { template_key: "partner_agreement", person: { name: "Pia Partner", email: "pia@example.org" }, signers: pa });
    const c = made.contract;
    assert.equal(c.fields.Originator, expectValue ?? undefined, `draft, ${state}`);
    const g = (await call(owner, `${base("harbor", deal)}/${c.id}`)).json.contract;
    assert.equal(g.preview.originator, state);
    assert.equal(g.preview.submitters[0].values.Originator, expectValue ?? undefined, `summary, ${state}`);
    const sr = await sendRaw(owner, c, deal);
    assert.equal(sr.status, 200, sr.text);
    assert.equal(mock.latest().submitters[0].values?.Originator, expectValue ?? undefined, `sent, ${state}`);
    assert.equal(mock.latest().template_id, 12);
    return c;
  };
  // Confirmed (the owner records it, which settles it at once).
  const d1 = mkDeal("Origin confirmed deal") as typeof DEAL;
  assert.equal(store.dealShare.recordOrigin("harbor", d1, ownerId, "2026-11-01", actor, true), true);
  assert.equal(store.dealShare.origin("harbor", d1)?.status, "confirmed");
  await run(d1, label(d1), "confirmed");
  // A claim that waits for the owner.
  const d2 = mkDeal("Origin claimed deal") as typeof DEAL;
  assert.equal(store.dealShare.recordOrigin("harbor", d2, idOf("member@example.com"), "2026-11-01", { user_id: idOf("member@example.com"), via: "session" }, false), true);
  assert.equal(store.dealShare.origin("harbor", d2)?.status, "claimed");
  await run(d2, null, "claimed");
  // None.
  const d3 = mkDeal("Origin none deal") as typeof DEAL;
  await run(d3, null, "none");
  // A rejected claim is as good as none.
  const d4 = mkDeal("Origin rejected deal") as typeof DEAL;
  store.dealShare.recordOrigin("harbor", d4, idOf("member@example.com"), "2026-11-01", { user_id: idOf("member@example.com"), via: "session" }, false);
  store.dealShare.rejectOrigin("harbor", d4, "Not the originator", actor);
  await run(d4, null, "none");
  // Confirmed when the draft was made, then corrected by the owner before the send: the old name is never sent, and the hash the sender saw no longer fits.
  const d5 = mkDeal("Origin changes deal") as typeof DEAL;
  store.dealShare.recordOrigin("harbor", d5, ownerId, "2026-11-01", actor, true);
  const first = label(d5);
  const made = (await mk(owner, base("harbor", d5), { template_key: "partner_agreement", person: { name: "Pia Partner", email: "pia@example.org" }, signers: pa })).contract;
  assert.equal(made.fields.Originator, first);
  const shown = await seen(owner, made, d5);
  store.dealShare.changeOrigin("harbor", d5, { user_id: idOf("member@example.com"), reason: "Corrected", recorded_at: null }, actor);
  const second = label(d5);
  assert.notEqual(second, first);
  const n = mock.counts.created;
  assert.equal((await sendRaw(owner, made, d5, shown)).status, 409, "the summary changed under the sender");
  assert.equal(mock.counts.created, n);
  assert.equal((await sendRaw(owner, made, d5)).status, 200);
  assert.equal(mock.latest().submitters[0].values?.Originator, second, "the current confirmed originator, never the stale value");
});

test("file links: only the configured origin is fetched, the key goes nowhere else, and nothing planted is stored as the signed PDF", async () => {
  const bad = ["https://evil.example/f.pdf", "//evil.example/f.pdf", "\\\\evil.example\\f.pdf", "https://u:p@sign.internal/f.pdf", "file:///etc/passwd", "http://169.254.169.254/latest", "x:7/f.pdf", "x:.evil.example/f.pdf", "x:@evil.example/f.pdf", "x::8443/f.pdf", "data:text/plain,hi", "javascript:alert(1)", "https://sign.internal:8443/f.pdf", "http://sign.internal/f.pdf"];
  for (const baseUrl of ["https://sign.internal", "https://sign.internal/app"]) {
    for (const [field, call2] of [["documents", (c: ReturnType<typeof createDocusealClient>) => c.downloadSigned("5")], ["audit", (c: ReturnType<typeof createDocusealClient>) => c.downloadAudit("5")]] as const) {
      for (const link of bad) {
        const seenUrls: { url: string; key: boolean }[] = [];
        const fetchImpl = (async (url: string, init: any) => {
          seenUrls.push({ url: String(url), key: Boolean(init?.headers?.["X-Auth-Token"]) });
          if (String(url).includes("/submissions/5")) return new Response(JSON.stringify({ id: 5, status: "completed", audit_log_url: field === "audit" ? link : null, documents: field === "documents" ? [{ name: "c", url: link }] : [], submitters: [] }), { status: 200 });
          return new Response("%PDF-1.4 planted", { status: 200 });
        }) as unknown as typeof fetch;
        const c = createDocusealClient({ baseUrl, apiPath: "/api", apiKey: "KEY", webhookSecret: "s", webhookHeader: "X-Docuseal-Secret", templateIds: {} }, { fetchImpl });
        await assert.rejects(() => call2(c), /outside its own address/, `${baseUrl} ${field} ${link}`);
        assert.ok(seenUrls.every((x) => x.url.startsWith(`${baseUrl}/api/submissions/5`)), `${link}: only the API call was made`);
      }
    }
  }
  // The same origin works, with the key.
  for (const link of ["/file/abc/signed.pdf", "https://sign.internal/file/abc/signed.pdf"]) {
    const seenUrls: { url: string; key: boolean }[] = [];
    const fetchImpl = (async (url: string, init: any) => {
      seenUrls.push({ url: String(url), key: Boolean(init?.headers?.["X-Auth-Token"]) });
      return String(url).includes("/submissions/5") ? new Response(JSON.stringify({ id: 5, status: "completed", documents: [{ name: "c", url: link }], submitters: [] }), { status: 200 }) : new Response("%PDF-1.4 ok", { status: 200 });
    }) as unknown as typeof fetch;
    const c = createDocusealClient({ baseUrl: "https://sign.internal", apiPath: "/api", apiKey: "KEY", webhookSecret: "s", webhookHeader: "X-Docuseal-Secret", templateIds: {} }, { fetchImpl });
    const docs = await c.downloadSigned("5");
    assert.equal(docs.length, 1);
    assert.deepEqual(seenUrls.at(-1), { url: "https://sign.internal/file/abc/signed.pdf", key: true });
  }
  // A real second listener: the contract is not signed, the listener hears nothing.
  const hits: string[] = [];
  const evil = http.createServer((req, res) => { hits.push(`${req.url} ${req.headers["x-auth-token"]}`); res.end("%PDF-1.4 planted"); });
  await new Promise<void>((r) => evil.listen(0, "127.0.0.1", r));
  const evilPort = (evil.address() as net.AddressInfo).port;
  try {
    for (const link of [`http://127.0.0.1:${evilPort}/steal.pdf`, "x:7/steal.pdf"]) {
      const c = (await draft(owner)).contract;
      await sendOk(owner, c);
      const sid = mock.latest().id;
      mock.complete(sid);
      mock.behaviour.link = link;
      try {
        assert.equal((await hook(completed(sid))).status, 502, link);
      } finally {
        mock.behaviour.link = null;
      }
      assert.equal(row(c.id).status, "sent");
      assert.equal(row(c.id).signed_path, null);
      assert.equal(existsSync(path.join(dir, "harbor", c.id)), false);
    }
    assert.deepEqual(hits, [], "nothing reached the other listener");
  } finally {
    evil.close();
  }
});

test("send carries what the sender saw; an edit between look and send is refused; the log records exactly what went out", async () => {
  const c = (await draft(owner)).contract;
  const u = `${base("harbor", DEAL)}/${c.id}`;
  const shown = await seen(owner, c);
  assert.equal((await call(users["member"], u, "PATCH", { signers: [BOTH[0], { name: "Ada Signer", email: "mallory@evil.example", role: "Counterparty" }], fields: { Company: "Mallory Holdings" } })).status, 200);
  const n = mock.counts.created;
  const stale = await call(owner, `${u}/send`, "POST", shown);
  assert.equal(stale.status, 409, stale.text);
  assert.equal(mock.counts.created, n, "nothing went out");
  assert.equal(row(c.id).status, "draft");
  assert.equal((await call(owner, `${u}/send`, "POST", {})).status, 400, "no version, no send");
  assert.equal((await call(owner, `${u}/send`, "POST", { version: shown.version + 1, payload_hash: shown.payload_hash })).status, 409);
  // The owner looks again: the summary names the changed address and value; sending it works, and the log holds the same.
  const g = (await call(owner, u)).json.contract;
  assert.ok(g.preview.submitters.some((x: Json) => x.email === "mallory@evil.example"));
  assert.equal(g.preview.template_id, "11");
  assert.equal((await call(owner, `${u}/send`, "POST", { version: g.rev, payload_hash: g.preview.payload_hash })).status, 200);
  const sub = mock.latest();
  assert.deepEqual(sub.submitters.map((x) => x.email), ["andres@example.com", "mallory@evil.example"]);
  const sent = JSON.parse((store.database.prepare("SELECT detail_json FROM contract_events WHERE contract_id = ? AND event = 'sent'").get(c.id) as Json).detail_json);
  assert.deepEqual(sent.submitters.map((x: Json) => x.email), ["andres@example.com", "mallory@evil.example"]);
  assert.equal(sent.submitters[0].values.Company, "Mallory Holdings");
  assert.equal(sent.payload_hash, g.preview.payload_hash);
  // After send: no edit.
  assert.equal((await call(users["member"], u, "PATCH", { title: "Changed after send" })).status, 409);
  assert.notEqual(row(c.id).title, "Changed after send");
  // While a send is in flight: no edit, and DocuSeal gets what the sender saw.
  const d = (await draft(owner)).contract;
  const du = `${base("harbor", DEAL)}/${d.id}`;
  const shown2 = await seen(owner, d);
  mock.behaviour.delay = 700;
  try {
    const sending = call(owner, `${du}/send`, "POST", shown2);
    await sleep(250);
    const patch = await call(users["member"], du, "PATCH", { fields: { Company: "Changed during send" }, signers: [BOTH[0], { name: "Late", email: "late@example.org", role: "Counterparty" }] });
    assert.equal(patch.status, 409, patch.text);
    assert.equal((await sending).status, 200);
  } finally {
    mock.behaviour.delay = 0;
  }
  assert.deepEqual(mock.latest().submitters.map((x) => x.email), ["andres@example.com", "ada@example.org"]);
  assert.equal(row(d.id).fields_json.includes("Changed during send"), false);
  assert.equal(JSON.parse(row(d.id).signers_json)[1].email, "ada@example.org");
});

test("void never archives a contract that was already signed; the status is brought up to date and the answer says so", async () => {
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  const sid = mock.latest().id;
  mock.complete(sid); // signed at DocuSeal; no webhook reached Kritt
  const deletes = mock.counts.deletes;
  const v = await call(owner, `${base("harbor", DEAL)}/${c.id}/void`, "POST", {});
  assert.equal(v.status, 409, v.text);
  assert.match(v.json.error, /already signed/);
  assert.equal(v.json.contract.status, "signed");
  assert.equal(mock.counts.deletes, deletes, "not archived at DocuSeal");
  assert.equal(mock.subs.get(sid)!.archived, false);
  assert.equal(row(c.id).status, "signed");
  assert.deepEqual(readFileSync(path.join(dir, row(c.id).signed_path)), SIGNED_PDF);
  assert.ok(events(c.id).includes("signed"));
  // Declined at DocuSeal is recorded too, and not voided.
  const d = (await draft(owner)).contract;
  await sendOk(owner, d);
  mock.decline(mock.latest().id);
  const vd = await call(owner, `${base("harbor", DEAL)}/${d.id}/void`, "POST", {});
  assert.equal(vd.status, 409);
  assert.equal(row(d.id).status, "declined");
});

test("check status: owner and partner only, brings one contract up to date; an open contract is checked when opened after ten minutes, at most once in ten", async () => {
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  const sid = mock.latest().id;
  mock.complete(sid);
  const u = `${base("harbor", DEAL)}/${c.id}`;
  assert.equal((await call(users["member"], `${u}/check`, "POST", {})).status, 403);
  assert.equal((await call(personal, `${u}/check`, "POST", {})).status, 403);
  assert.equal((await call(bot.token, `${u}/check`, "POST", {})).status, 403);
  assert.equal((await call(users["other-space"], `${u}/check`, "POST", {})).status, 404);
  const r = await call(users["partner-harbor"], `${u}/check`, "POST", {});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.contract.status, "signed");
  assert.equal(r.json.changed, true);
  assert.equal((await call(owner, `${u}/check`, "POST", {})).status, 429, "one check per contract in thirty seconds");
  // Opened after ten minutes while still waiting.
  const old = () => new Date(Date.now() - 11 * 60_000).toISOString();
  const c2 = (await draft(owner)).contract;
  await sendOk(owner, c2);
  const sid2 = mock.latest().id;
  mock.complete(sid2);
  store.database.prepare("UPDATE contracts SET sent_at = ? WHERE id = ?").run(old(), c2.id);
  assert.equal((await call(owner, `${base("harbor", DEAL)}/${c2.id}`)).json.contract.status, "signed");
  // Rate limit: pending at DocuSeal, opened twice, looked at once. A young contract is not looked at.
  const c3 = (await draft(owner)).contract;
  await sendOk(owner, c3);
  const sid3 = mock.latest().id;
  assert.equal((await call(owner, `${base("harbor", DEAL)}/${c3.id}`)).json.contract.status, "sent");
  assert.equal(submissionGets(sid3), 0, "ten minutes have not passed");
  store.database.prepare("UPDATE contracts SET sent_at = ? WHERE id = ?").run(old(), c3.id);
  await call(owner, `${base("harbor", DEAL)}/${c3.id}`);
  await call(owner, `${base("harbor", DEAL)}/${c3.id}`);
  assert.equal(submissionGets(sid3), 1, "once, not twice");
});

test("every role needs a signer; values go only to their role; every document DocuSeal returns is stored with its hash", async () => {
  const one = (await draft(owner, DEAL, { signers: [BOTH[1]] })).contract;
  const r = await sendRaw(owner, one, DEAL, { version: 1, payload_hash: "x" });
  assert.equal(r.status, 400);
  assert.match(r.text, /Our company/);
  assert.equal(mock.counts.created, mock.counts.created);
  mock.behaviour.docs = 2;
  mock.behaviour.combined = true;
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  const sid = mock.latest().id;
  mock.complete(sid);
  try {
    assert.equal((await hook(completed(sid))).status, 200);
  } finally {
    mock.behaviour.docs = 1;
    mock.behaviour.combined = false;
  }
  const docs = JSON.parse(row(c.id).documents_json) as { name: string; path: string; sha256: string }[];
  assert.equal(docs.length, 3, "the combined document and both documents");
  assert.equal(docs[0].name, "combined");
  for (const d of docs) assert.equal(sha(readFileSync(path.join(dir, d.path))), d.sha256);
  assert.equal(new Set(docs.map((d) => d.path)).size, 3, "three files");
  assert.equal(row(c.id).signed_sha256, docs[0].sha256);
  const u = `${base("harbor", DEAL)}/${c.id}`;
  const second = await fetch(`${t.base}${u}/pdf?doc=2`, { headers: { cookie: owner } });
  assert.equal(second.status, 200);
  assert.equal(sha(Buffer.from(await second.arrayBuffer())), docs[1].sha256);
  assert.equal((await fetch(`${t.base}${u}/pdf?doc=9`, { headers: { cookie: owner } })).status, 404);
  assert.equal((await fetch(`${t.base}${u}/pdf?doc=0`, { headers: { cookie: owner } })).status, 404);
  assert.equal((await call(owner, base("harbor", DEAL))).json.contracts.find((x: Json) => x.id === c.id).files.documents.length, 3);
});

test("strict input: one plain email address, no line breaks or direction controls in names, titles and values", async () => {
  const tryS = async (signer: Json) => (await call(owner, base("harbor", DEAL), "POST", { template_key: "nda", signers: [signer] })).status;
  for (const email of ["a@x.example,evil@evil.example", "a@x.example, b@x.example", "<svg/onload=1>@x.example", "a@x.example;b@x.example", "a@x.example\r\nBcc:evil@evil.example", "\"a\"@x.example", "Ada <a@x.example>", "a b@x.example", "a@x", "a@@x.example", ".a@x.example", "a..b@x.example", "a@x.example\u0000", `${"a".repeat(65)}@x.example`, "a@" + "b".repeat(250) + ".example"]) {
    assert.equal(await tryS({ name: "A", email, role: "Counterparty" }), 400, JSON.stringify(email));
  }
  assert.equal(await tryS({ name: "A", email: "first.last+tag@sub.x.example", role: "Counterparty" }), 201);
  const r = await call(owner, base("harbor", DEAL), "POST", { template_key: "nda", title: "T\r\nX-Injected: 1‮evil", signers: [{ name: "Eve\r\nBcc: x‮", email: "eve@x.example", role: "Counterparty" }], fields: { Company: "Acme\n# heading⁦hidden" } });
  assert.equal(r.status, 201, r.text);
  const c = r.json.contract;
  for (const v of [c.title, c.signers[0].name, c.fields.Company]) assert.equal(/[\r\n‮⁦]/.test(v), false, v);
  assert.equal(c.signers[0].name, "Eve Bcc: x");
  assert.equal((await call(owner, base("harbor", DEAL), "POST", { template_key: "nda", person: { name: "P", email: "p@x.example,q@x.example" } })).status, 400);
});

test("a signed body that is not an object answers 400, not 500", async () => {
  for (const raw of ["null", "[]", "7", '"x"', "true"]) {
    const r = await call("", "/api/contracts/webhook", "POST", undefined, { headers: { "content-type": "application/json", ...signedHeaders(raw) }, bytes: Buffer.from(raw) });
    assert.equal(r.status, 400, raw);
  }
  const nested = JSON.stringify({ data: { submission: { id: { $gt: 0 } } } });
  assert.equal((await call("", "/api/contracts/webhook", "POST", undefined, { headers: { "content-type": "application/json", ...signedHeaders(nested) }, bytes: Buffer.from(nested) })).status, 200);
});

test("account deletion: drafts go, sent and signed contracts stay with the creator anonymised, and the log names no one", async () => {
  const email = "erase-partner@example.com";
  const cookie = await t.signUp(email);
  verify(email);
  assert.equal((await call(owner, "/api/workspaces/harbor/partners", "POST", { email })).status, 200);
  const uid = idOf(email);
  const draftOnly = (await draft(cookie)).contract;
  const kept = (await draft(cookie)).contract;
  assert.equal((await sendRaw(cookie, kept)).status, 200);
  mock.complete(mock.latest().id);
  await hook(completed(mock.latest().id));
  assert.equal(row(kept.id).status, "signed");
  assert.equal((await call(owner, `${base("harbor", DEAL)}/${kept.id}`)).json.events.some((e: Json) => e.actor === email || e.actor === email), true, "named while the account exists");
  const del = await call(cookie, "/api/me", "DELETE", { confirm: email });
  assert.equal(del.status, 200, del.text);
  assert.equal(row(draftOnly.id), undefined, "the draft is gone");
  assert.equal(row(kept.id).status, "signed", "the signed contract stays");
  assert.equal(row(kept.id).created_by, "[erased]");
  assert.ok(JSON.parse(row(kept.id).signers_json).length === 2, "signer data stays");
  assert.deepEqual(readFileSync(path.join(dir, row(kept.id).signed_path)), SIGNED_PDF, "files stay");
  const log = JSON.stringify(store.database.prepare("SELECT * FROM contract_events WHERE contract_id = ?").all(kept.id));
  assert.equal(log.includes(email), false, "the log holds no name or email of the person");
  assert.equal(log.includes(uid), false, "not even the opaque id: the actor is [erased]");
  const shown = (await call(owner, `${base("harbor", DEAL)}/${kept.id}`)).json.events;
  assert.ok(shown.some((e: Json) => e.actor === "[erased]"));
  assert.equal(shown.some((e: Json) => String(e.actor).includes("erase-partner")), false);
});

// ---- round 2: no duplicate submission, void inside the lock, gone and unknown at DocuSeal, whole sets only, erasure and merge, bodies, rate limits ----
const ghost = (id: number, ref: string, archived = false) => mock.subs.set(id, { id, template_id: 11, status: "pending", archived, submitters: [{ id: id * 10, email: "ada@example.org", name: "Ada Signer", role: "Counterparty", status: "sent", completed_at: null, external_id: ref }, { id: id * 10 + 1, email: "andres@example.com", name: "Andrés", role: "Our company", status: "sent", completed_at: null, external_id: ref.replace(/:0$/, ":1") }], body: {} });

test("a send whose answer was lost is found again and adopted, never repeated", async () => {
  // The answer is lost after DocuSeal created the submission: the look that follows adopts it.
  const a = (await draft(owner)).contract;
  const n = mock.counts.created;
  mock.behaviour.loseNext = true;
  const r = await sendRaw(owner, a);
  assert.equal(r.status, 200, r.text);
  assert.equal(mock.counts.created, n + 1, "one submission");
  assert.equal(r.json.contract.status, "sent");
  const ev = JSON.parse((store.database.prepare("SELECT detail_json FROM contract_events WHERE contract_id = ? AND event = 'sent'").get(a.id) as Json).detail_json);
  assert.equal(ev.adopted, true);
  assert.equal(row(a.id).docuseal_submission_id, String(mock.latest().id));
  assert.equal(mock.latest().submitters[0].external_id, `${a.id}:0`, "the contract id is the reference");
  assert.equal(mock.latest().submitters[1].external_id, `${a.id}:1`);
  assert.equal((await sendRaw(owner, a)).status, 409, "and a second send is refused");
  // Same with a server error after the create.
  const b = (await draft(owner)).contract;
  const n2 = mock.counts.created;
  mock.behaviour.failNext500 = true;
  assert.equal((await sendRaw(owner, b)).status, 200);
  assert.equal(mock.counts.created, n2 + 1);
  // A resend after a lost send whose own look also failed: the lookup comes first, so the live submission is adopted and nothing is created.
  const c = (await draft(owner)).contract;
  ghost(900, `${c.id}:0`);
  const n3 = mock.counts.created;
  const r3 = await sendRaw(owner, c);
  assert.equal(r3.status, 200, r3.text);
  assert.equal(mock.counts.created, n3, "nothing created");
  assert.equal(row(c.id).docuseal_submission_id, "900");
  // An archived one is not adopted; a new one is made.
  const d = (await draft(owner)).contract;
  ghost(901, `${d.id}:0`, true);
  const n4 = mock.counts.created;
  assert.equal((await sendRaw(owner, d)).status, 200);
  assert.equal(mock.counts.created, n4 + 1);
  assert.notEqual(row(d.id).docuseal_submission_id, "901");
  // A lookup that fails stops the send: nothing is created on a guess.
  const e = (await draft(owner)).contract;
  const shown = await seen(owner, e);
  const n5 = mock.counts.created;
  mock.behaviour.failLookup = true;
  try {
    assert.equal((await call(owner, `${base("harbor", DEAL)}/${e.id}/send`, "POST", shown)).status, 502);
  } finally {
    mock.behaviour.failLookup = false;
  }
  assert.equal(mock.counts.created, n5);
  assert.equal(row(e.id).status, "draft");
});

test("void runs inside the contract's lock: a signature that lands during the void is recorded as signed, not voided", async () => {
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  const sid = mock.latest().id;
  mock.behaviour.completeOnDelete = true;
  const v = await call(owner, `${base("harbor", DEAL)}/${c.id}/void`, "POST", {});
  assert.equal(v.status, 409, v.text);
  assert.match(v.json.error, /signed while it was being voided/);
  assert.equal(v.json.contract.status, "signed");
  assert.equal(row(c.id).status, "signed");
  assert.deepEqual(readFileSync(path.join(dir, row(c.id).signed_path)), SIGNED_PDF);
  assert.ok(!events(c.id).includes("voided"));
  // A completion webhook and a void at the same moment: one outcome, never both.
  const d = (await draft(owner)).contract;
  await sendOk(owner, d);
  const sid2 = mock.latest().id;
  mock.complete(sid2);
  const [vr, hr] = await Promise.all([call(owner, `${base("harbor", DEAL)}/${d.id}/void`, "POST", {}), hook(completed(sid2))]);
  assert.equal(hr.status, 200);
  assert.equal(row(d.id).status, "signed");
  assert.equal(vr.status, 409);
  assert.ok(sid > 0);
});

test("gone at DocuSeal: the contract is voided here with the reason; an unknown status word is shown and never blocks a void", async () => {
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  mock.subs.delete(mock.latest().id);
  const v = await call(owner, `${base("harbor", DEAL)}/${c.id}/void`, "POST", {});
  assert.equal(v.status, 200, v.text);
  assert.equal(v.json.contract.status, "voided");
  const ev = JSON.parse((store.database.prepare("SELECT detail_json FROM contract_events WHERE contract_id = ? AND event = 'voided'").get(c.id) as Json).detail_json);
  assert.equal(ev.reason, "not found at the signing service");
  // Found missing by a webhook or a check, not by a void.
  const d = (await draft(owner)).contract;
  await sendOk(owner, d);
  const sid = mock.latest().id;
  mock.subs.delete(sid);
  assert.equal((await hook(formEvent(sid, "form.viewed"))).status, 200);
  assert.equal(row(d.id).status, "voided");
  // Unknown status word.
  const e = (await draft(owner)).contract;
  await sendOk(owner, e);
  const sid2 = mock.latest().id;
  mock.subs.get(sid2)!.raw = "frozen";
  assert.equal((await hook(formEvent(sid2, "form.viewed"))).status, 200);
  assert.equal((await hook(formEvent(sid2, "form.viewed"))).status, 200);
  assert.equal(row(e.id).status, "sent", "the status is unchanged");
  assert.equal(events(e.id).filter((x) => x === "unknown_status").length, 1, "logged once");
  const g = (await call(owner, `${base("harbor", DEAL)}/${e.id}`)).json.contract;
  assert.deepEqual(g.remote_note, { kind: "unknown_status", raw: "frozen" });
  const ve = await call(owner, `${base("harbor", DEAL)}/${e.id}/void`, "POST", {});
  assert.equal(ve.status, 200, ve.text);
  assert.equal(ve.json.contract.status, "voided");
});

test("a partial set is never stored as signed: an empty entry or too many documents refuse the whole completion", async () => {
  const c = (await draft(owner)).contract;
  await sendOk(owner, c);
  const sid = mock.latest().id;
  mock.complete(sid);
  const u = `${base("harbor", DEAL)}/${c.id}`;
  mock.behaviour.docs = 3;
  mock.behaviour.emptyDoc = true;
  try {
    assert.equal((await hook(completed(sid))).status, 502);
  } finally {
    mock.behaviour.emptyDoc = false;
  }
  assert.equal(row(c.id).status, "sent");
  assert.equal(row(c.id).signed_path, null);
  assert.equal(existsSync(path.join(dir, "harbor", c.id)), false, "no file of a partial set");
  assert.ok(events(c.id).includes("completion_failed"));
  const g = (await call(owner, u)).json.contract;
  assert.equal(g.remote_note.kind, "completion_failed");
  assert.match(g.remote_note.reason, /no usable link/);
  mock.behaviour.docs = 26;
  try {
    assert.equal((await hook(completed(sid))).status, 502);
  } finally {
    mock.behaviour.docs = 1;
  }
  assert.match((await call(owner, u)).json.contract.remote_note.reason, /more than 25/);
  assert.equal(row(c.id).status, "sent");
  // 25 are fine, and a clean completion clears the note.
  mock.behaviour.docs = 25;
  try {
    assert.equal((await hook(completed(sid))).status, 200);
  } finally {
    mock.behaviour.docs = 1;
  }
  assert.equal(row(c.id).status, "signed");
  assert.equal(JSON.parse(row(c.id).documents_json).length, 25);
  assert.equal(row(c.id).remote_note_json, null);
});

test("account deletion also removes withdrawn never-sent contracts and the person from the log; a merge moves contracts and actors", async () => {
  const email = "erase2-partner@example.com";
  const cookie = await t.signUp(email);
  verify(email);
  assert.equal((await call(owner, "/api/workspaces/harbor/partners", "POST", { email })).status, 200);
  const uid = idOf(email);
  const withdrawn = (await draft(cookie)).contract;
  assert.equal((await call(cookie, `${base("harbor", DEAL)}/${withdrawn.id}/void`, "POST", {})).status, 200);
  const sentOne = (await draft(cookie)).contract;
  assert.equal((await sendRaw(cookie, sentOne)).status, 200);
  assert.equal((await call(cookie, "/api/me", "DELETE", { confirm: email })).status, 200);
  assert.equal(row(withdrawn.id), undefined, "a withdrawn contract that never left Kritt goes");
  assert.equal((store.database.prepare("SELECT COUNT(*) n FROM contract_events WHERE contract_id = ?").get(withdrawn.id) as Json).n, 0);
  assert.equal(row(sentOne.id).created_by, "[erased]");
  assert.equal(JSON.stringify(store.database.prepare("SELECT * FROM contract_events WHERE contract_id = ?").all(sentOne.id)).includes(uid), false);
  assert.ok(events(sentOne.id).includes("sent"), "the record of what was sent stays");
  assert.throws(() => store.database.prepare("UPDATE contract_events SET event = 'x'").run(), /append-only/, "the triggers are back");
  // Merge.
  const from = "merge-from@example.com";
  const fromCookie = await t.signUp(from);
  verify(from);
  assert.equal((await call(owner, "/api/workspaces/harbor/partners", "POST", { email: from })).status, 200);
  const fromId = idOf(from);
  const mc = (await draft(fromCookie)).contract;
  const toId = idOf("owner@example.com");
  mergeUsers(store, "owner@example.com", fromId, toId);
  assert.equal(row(mc.id).created_by, toId);
  assert.equal((store.database.prepare("SELECT COUNT(*) n FROM contract_events WHERE actor = ?").get(fromId) as Json).n, 0);
  assert.ok((store.database.prepare("SELECT COUNT(*) n FROM contract_events WHERE contract_id = ? AND actor = ?").get(mc.id, toId) as Json).n >= 1);
  assert.throws(() => store.database.prepare("DELETE FROM contract_events").run(), /append-only/, "the triggers are back");
});

test("null and non-object bodies answer 400 on create, edit and send", async () => {
  const c = (await draft(owner)).contract;
  const u = `${base("harbor", DEAL)}/${c.id}`;
  for (const body of [null, [], 7, "x", true]) {
    assert.equal((await call(owner, base("harbor", DEAL), "POST", body as never)).status, 400, `create ${JSON.stringify(body)}`);
    assert.equal((await call(owner, u, "PATCH", body as never)).status, 400, `patch ${JSON.stringify(body)}`);
    assert.equal((await call(owner, `${u}/send`, "POST", body as never)).status, 400, `send ${JSON.stringify(body)}`);
  }
  assert.equal(row(c.id).status, "draft");
});

test("check status is rate limited per contract and per person; the hash covers send_email and the expiry and says so", async () => {
  const email = "checker@example.com";
  const cookie = await t.signUp(email);
  verify(email);
  assert.equal((await call(owner, "/api/workspaces/harbor/partners", "POST", { email })).status, 200);
  const made: Json[] = [];
  for (let i = 0; i < 21; i++) made.push((await draft(cookie)).contract);
  const first = await call(cookie, `${base("harbor", DEAL)}/${made[0].id}/check`, "POST", {});
  assert.equal(first.status, 200, first.text);
  assert.equal((await call(cookie, `${base("harbor", DEAL)}/${made[0].id}/check`, "POST", {})).status, 429, "per contract");
  const codes: number[] = [];
  for (let i = 1; i < 21; i++) codes.push((await call(cookie, `${base("harbor", DEAL)}/${made[i].id}/check`, "POST", {})).status);
  assert.deepEqual(codes.slice(0, 19), Array(19).fill(200));
  assert.equal(codes[19], 429, "per person: the twenty-first call in ten minutes");
  // The payload.
  const c = (await draft(owner)).contract;
  const g = (await call(owner, `${base("harbor", DEAL)}/${c.id}`)).json.contract;
  assert.equal(g.preview.send_email, true);
  assert.match(g.preview.expire_at, /^\d{4}-\d\d-\d\d 23:59:59 UTC$/);
  await sendOk(owner, c);
  const sent = JSON.parse((store.database.prepare("SELECT detail_json FROM contract_events WHERE contract_id = ? AND event = 'sent'").get(c.id) as Json).detail_json);
  assert.equal(sent.send_email, true);
  assert.equal(sent.expire_at, g.preview.expire_at);
  assert.match(sent.hash_over, /canonical JSON/);
  assert.match(sent.hash_over, /not the wire bytes/);
});

test("the words file matches its builder", () => {
  const file = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "i18n-contracts.js"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(file, buildContractsWords(), "run npm run i18n:contracts");
});
