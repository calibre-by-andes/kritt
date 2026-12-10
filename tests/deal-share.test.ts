// The deal share over the real server: who may read and write (owner, partner, space member, held account with no space, partner of the other workspace,
// bot token, personal token), the originator (first write wins, owner changes it with a reason, logged), void instead of delete, the workspace wall in both
// directions, and the read-only summary. Synthetic data only.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { DEAL_SHARE_SCHEMA, DealShareStore } from "../src/deal-share-store.ts";
import { osloDate } from "../src/deal-share-rules.ts";
import { setup } from "./bot-fixture.ts";

type Json = Record<string, any>;
const t = await setup({ legacy: false, mcp: true });
const { call, store } = t;
test.after(() => t.close());

const id = (email: string) => store.userByEmail(email)!.id;
const verify = (email: string) => store.database.prepare("UPDATE users SET oidc_sub = ? WHERE email = ?").run(`sub-${email}`, email);
const owner = await t.signUp("owner@example.com");
const ownerId = id("owner@example.com");
const partnerA = await t.signUp("partner-harbor@example.com"); // partner of harbor
const partnerG = await t.signUp("partner-summit@example.com"); // partner of summit
const member = await t.signUp("member-a@example.com"); //      associate in an harbor space
const held = await t.signUp("held-none@example.com"); //        held to the wall, in no space
const extra = await t.signUp("second-partner@example.com"); //  a second harbor partner, for the first-write test
for (const e of ["partner-harbor@example.com", "partner-summit@example.com", "member-a@example.com", "held-none@example.com", "second-partner@example.com"]) verify(e);
for (const [ws, email] of [["harbor", "partner-harbor@example.com"], ["summit", "partner-summit@example.com"], ["harbor", "second-partner@example.com"]] as const) assert.equal((await call(owner, `/api/workspaces/${ws}/partners`, "POST", { email })).status, 200);
const spaceA = (await call(owner, "/api/spaces", "POST", { workspace: "harbor", name: "Sales A", brand: "harbor" })).json;
assert.equal((await call(owner, `/api/spaces/${spaceA.id}/members`, "POST", { email: "member-a@example.com", role: "associate" })).status, 200);

const DA = t.addDeal("harbor", "Share Harbor Deal");
const DG = t.addDeal("summit", "Share Summit Deal");
store.spaces.placeDeal("harbor", DA, spaceA.id, ownerId);
const base = (ws: string, deal: string, tail = "") => `/api/deal-cases/${ws}/${deal}/share${tail}`;
const line = (over: Json = {}) => ({ kind: "listing", label: "Marketplace offer", ...over });
const rows = (table: string, where = "1=1", ...args: unknown[]) => Number((store.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...(args as never[])) as { n: number }).n);
const written = () => JSON.stringify([rows("deal_origin"), rows("deal_share_lines"), rows("deal_share_events")]);

// A bot of the owner, locked to harbor; and personal tokens (made without a bot) of the owner and of a partner.
const bot = await t.makeBot(owner, "Share Scribe");
const LANE = { purpose: "Keeps the case log", why: "Every step of a case is written down", allowed_actions: ["create_deal", "add_postit", "upload_prep", "report_activity"], routines: [{ id: "mail", kind: "first_touch", label: "First touch", target: 5, days: [1, 2, 3, 4, 5, 6, 7] }], workspaces: ["harbor", "summit"] };
assert.equal((await call(owner, `/api/bots/${bot.id}/lane`, "PUT", { lane: LANE })).status, 200);
const ownerToken = store.createToken(ownerId, "owner personal").token;
const partnerToken = store.createToken(id("partner-harbor@example.com"), "partner personal").token;

/** Today in Oslo: a record may not be dated before the day the case was made, nor after today. */
const DAY = osloDate(new Date());
const origin = (who: string, over: Json = {}) => ({ originator_email: who, recorded_at: DAY, ...over });

test("no originator is ever set as a side effect: a case made, rebuilt or touched by anyone leaves the deal with none, and lines can be drafted", async () => {
  const empty = await call(owner, base("harbor", DA));
  assert.equal(empty.status, 200, empty.text);
  assert.deepEqual([empty.json.origin, empty.json.lines, empty.json.settled], [null, [], false]);
  // Making the case, by the owner, by a held associate's rebuild, by a partner's first line: none of it names an originator.
  store.dealCases.ensure(ownerId, { workspace: "harbor", opportunity_id: DA, company_id: null, title: "Case" });
  assert.equal((await call(member, `/api/deal-cases/harbor/${DA}/rebuild`, "POST", {})).status, 202);
  assert.equal(store.dealShare.origin("harbor", DA), null, "an associate's rebuild is not an originator");
  const draft = await call(partnerA, base("harbor", DA, "/lines"), "POST", line());
  assert.equal(draft.status, 201, draft.text);
  assert.equal(draft.json.origin, null, "a first line without an originator leaves none");
  assert.equal(rows("deal_origin"), 0);
  const page = (await call(partnerA, base("harbor", DA))).json;
  assert.deepEqual([page.settled, page.can_record_origin], [false, true], "the page says the split cannot be settled and offers to record one");
  assert.equal((await call(member, base("harbor", DA))).json.can_record_origin, false);
  assert.match(store.dealShare.summary("harbor", DA).text, /No originator recorded\. The split cannot be settled until one is recorded\./);
  assert.equal((await call(owner, `/api/deal-cases/harbor/${DA}/notes`, "GET")).status, 200);
  assert.equal(rows("deal_origin"), 0);
});

test("Record originator: the owner's record is confirmed at once; a partner's is a claim; dates are Oslo days between the case and today; nobody else can", async () => {
  const body = origin("second-partner@example.com");
  const before = written();
  // Refused with nothing written: a space member, a held account, the other workspace's partner, a bot, tokens, nobody.
  for (const [who, cred, status] of [["member", member, 403], ["held", held, 404], ["partner of the other workspace", partnerG, 404], ["bot", bot.token, 403], ["owner personal token", ownerToken, 403], ["partner personal token", partnerToken, 403], ["signed out", "", 401]] as const) {
    const r = await call(cred, base("harbor", DA, "/origin/record"), "POST", body);
    assert.equal(r.status, status, `${who} -> ${r.status} ${r.text.slice(0, 80)}`);
  }
  assert.equal(written(), before);
  // The person and the date are checked. A date is a real calendar day, not in the future, not before the case was made; a person works in this workspace.
  const bad = async (over: Json, re: RegExp) => {
    const r = await call(partnerA, base("harbor", DA, "/origin/record"), "POST", { ...body, ...over });
    assert.equal(r.status, 400, `${JSON.stringify(over)} -> ${r.status} ${r.text.slice(0, 80)}`);
    assert.match(r.json.error, re);
  };
  await bad({ recorded_at: undefined }, /recorded_at is required/);
  await bad({ recorded_at: "2026-02-30" }, /real date/);
  await bad({ recorded_at: "2999-01-01" }, /future/);
  await bad({ recorded_at: "2000-01-02" }, /before the case was created/);
  await bad({ recorded_at: "2020-06-01" }, /before the case was created/);
  await bad({ originator_email: "held-none@example.com" }, /works in this workspace/);
  await bad({ originator_email: "partner-summit@example.com" }, /works in this workspace/);
  await bad({ originator_email: "nobody@example.com" }, /works in this workspace/);
  await bad({ originator_email: undefined, originator_user_id: "usr_nope" }, /works in this workspace/);
  assert.equal(written(), before, "a partner cannot back-date a claim to before the case");
  // A partner's record is a claim, even when it names the partner themself.
  const claim = await call(partnerA, base("harbor", DA, "/origin/record"), "POST", origin("partner-harbor@example.com"));
  assert.equal(claim.status, 201, claim.text);
  assert.equal(claim.json.claim, true);
  let o = store.dealShare.origin("harbor", DA)!;
  assert.deepEqual([o.status, o.originator_label, o.claimed_by, o.claimed_by_label, o.recorded_at.slice(0, 10)], ["claimed", "partner-harbor@example.com", id("partner-harbor@example.com"), "partner-harbor@example.com", DAY]);
  assert.ok(o.claimed_at);
  const pg = (await call(owner, base("harbor", DA))).json;
  assert.deepEqual([pg.settled, pg.origin.status, pg.can_confirm_origin, pg.can_record_origin], [false, "claimed", true, false], "a claim does not settle the split");
  assert.equal((await call(partnerA, base("harbor", DA))).json.can_confirm_origin, false, "a partner cannot confirm");
  assert.match(store.dealShare.summary("harbor", DA).text, /claimed by partner-harbor@example\.com on \d{4}-\d{2}-\d{2}.*waiting for the owner/);
  assert.equal(store.dealShare.events("harbor", DA).find((e) => e.event === "origin_claimed")!.actor_label, "partner-harbor@example.com");
  // A second claim while one is open is refused, by the same partner, another partner and the owner's record route.
  const kept = written();
  for (const cred of [partnerA, extra, owner]) assert.equal((await call(cred, base("harbor", DA, "/origin/record"), "POST", origin("second-partner@example.com"))).status, 409);
  assert.equal(written(), kept);
  // Confirming and rejecting are the owner's, in a browser session, and logged.
  for (const path of ["/origin/confirm", "/origin/reject"]) {
    for (const [cred, status] of [[partnerA, 403], [member, 403], [partnerG, 403], [held, 403], [ownerToken, 403], [bot.token, 403]] as const) {
      assert.equal((await call(cred, base("harbor", DA, path), "POST", { reason: "not yours to do" })).status, status, `${path} ${status}`);
    }
  }
  assert.equal(written(), kept);
  assert.equal((await call(owner, base("harbor", DA, "/origin/reject"), "POST", {})).status, 400, "a reason is required");
  const rej = await call(owner, base("harbor", DA, "/origin/reject"), "POST", { reason: "Not the person who found this customer" });
  assert.equal(rej.status, 200, rej.text);
  assert.equal(rej.json.origin, null, "a rejected claim is no originator");
  const rejected = (await call(partnerA, base("harbor", DA))).json;
  assert.deepEqual([rejected.settled, rejected.can_record_origin, rejected.rejected_claim.reason], [false, true, "Not the person who found this customer"]);
  assert.equal((await call(owner, base("harbor", DA, "/origin/confirm"), "POST", {})).status, 409, "nothing open to confirm");
  assert.equal(store.dealShare.events("harbor", DA)[0].event, "origin_rejected");
  // After a rejection a new claim can be made; the owner confirms it with one action.
  assert.equal((await call(extra, base("harbor", DA, "/origin/record"), "POST", origin("second-partner@example.com"))).status, 201);
  assert.equal(store.dealShare.origin("harbor", DA)!.status, "claimed");
  const ok = await call(owner, base("harbor", DA, "/origin/confirm"), "POST", {});
  assert.equal(ok.status, 200, ok.text);
  o = store.dealShare.origin("harbor", DA)!;
  assert.deepEqual([o.status, o.originator_label, o.confirmed_by], ["confirmed", "second-partner@example.com", ownerId]);
  assert.equal((await call(member, base("harbor", DA))).json.settled, true, "the split is settled once the owner confirms");
  assert.equal(store.dealShare.events("harbor", DA)[0].event, "origin_confirmed");
  // Confirmed: no claim and no record replaces it; only the owner's change, with a reason.
  for (const cred of [owner, partnerA, extra]) assert.equal((await call(cred, base("harbor", DA, "/origin/record"), "POST", origin("partner-harbor@example.com"))).status, 409);
  // The owner's own record is confirmed at once. The person may be a member of a space with a writing role, or the owner.
  const d = t.addDeal("harbor", "Owner records");
  const rec = await call(owner, base("harbor", d, "/origin/record"), "POST", origin("member-a@example.com"));
  assert.equal(rec.status, 201, rec.text);
  assert.deepEqual([rec.json.claim, rec.json.origin.status, (await call(owner, base("harbor", d))).json.settled], [false, "confirmed", true]);
  const d2 = t.addDeal("harbor", "Partner names the owner");
  assert.equal((await call(partnerA, base("harbor", d2, "/origin/record"), "POST", origin("owner@example.com"))).json.origin.status, "claimed", "naming the owner is still a claim when a partner makes it");
});

test("voiding a line does not remove the originator, and the page says so", async () => {
  const d = t.addDeal("harbor", "Void keeps origin");
  assert.equal((await call(owner, base("harbor", d, "/lines"), "POST", line({ label: "Only line", originator: origin("partner-harbor@example.com") }))).status, 201);
  const lid = store.dealShare.lines("harbor", d)[0].id;
  assert.equal((await call(owner, base("harbor", d, `/lines/${lid}/void`), "POST", { reason: "Not going ahead" })).status, 200);
  assert.equal(store.dealShare.origin("harbor", d)!.originator_label, "partner-harbor@example.com");
  assert.equal((await call(owner, base("harbor", d))).json.origin.status, "confirmed");
  const words = readFileSync(new URL("../src/i18n-deal-share.ts", import.meta.url), "utf8");
  assert.match(words, /Voiding a line does not remove the originator\./);
  assert.match(readFileSync(new URL("../web/case-share.js", import.meta.url), "utf8"), /t\.originKeeps/);
});

test("the first line may carry the originator explicitly; it is never defaulted to the caller, and a refusal leaves no line behind", async () => {
  const d = t.addDeal("harbor", "Line with originator");
  store.spaces.placeDeal("harbor", d, spaceA.id, ownerId);
  const before = written();
  for (const [tag, originator, re] of [["held account", origin("held-none@example.com"), /works in this workspace/], ["no date", { originator_email: "member-a@example.com" }, /recorded_at is required/], ["not a person", "me", /originator is the person/], ["bad date", origin("member-a@example.com", { recorded_at: "2026-02-30" }), /real date/]] as const) {
    const r = await call(partnerA, base("harbor", d, "/lines"), "POST", line({ originator }));
    assert.equal(r.status, 400, `${tag} -> ${r.status} ${r.text.slice(0, 80)}`);
    assert.match(r.json.error, re);
  }
  assert.equal(written(), before, "nothing was written");
  const ok = await call(partnerA, base("harbor", d, "/lines"), "POST", line({ originator: origin("member-a@example.com") }));
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.origin.label, "member-a@example.com");
  assert.equal(store.dealShare.origin("harbor", d)!.recorded_by, id("partner-harbor@example.com"));
  // Once one is recorded, a request that carries another is a conflict and adds no line.
  const lines = rows("deal_share_lines", "deal_id = ?", d);
  assert.equal((await call(owner, base("harbor", d, "/lines"), "POST", line({ originator: origin("owner@example.com") }))).status, 409);
  assert.equal(rows("deal_share_lines", "deal_id = ?", d), lines);
  assert.equal(store.dealShare.origin("harbor", d)!.originator_label, "member-a@example.com");
});

test("auth matrix on an harbor deal: who reads, who writes", async () => {
  // [who, read, write]. A write is refused with nothing written.
  const matrix: [string, string, number, number][] = [
    ["owner", owner, 200, 201],
    ["partner of harbor", partnerA, 200, 201],
    ["member of the space (associate)", member, 200, 403],
    ["held account with no space", held, 404, 404],
    ["partner of the other workspace", partnerG, 404, 404],
    ["bot token (locked lane naming harbor)", bot.token, 200, 403],
    ["personal token of the owner", ownerToken, 200, 403],
    ["personal token of a partner", partnerToken, 200, 403],
    ["nobody signed in", "", 401, 401],
  ];
  for (const [who, cred, read, write] of matrix) {
    const r = await call(cred, base("harbor", DA));
    assert.equal(r.status, read, `${who} reads -> ${r.status} ${r.text.slice(0, 80)}`);
    const before = written();
    const w = await call(cred, base("harbor", DA, "/lines"), "POST", line({ label: `matrix ${who}` }));
    assert.equal(w.status, write, `${who} writes -> ${w.status} ${w.text.slice(0, 80)}`);
    if (write >= 400) assert.equal(written(), before, `${who}: a refused write leaves nothing behind`);
    if (write >= 400) {
      const lid = store.dealShare.lines("harbor", DA)[0].id;
      for (const [method, path, body] of [["PATCH", base("harbor", DA, `/lines/${lid}`), { label: "changed" }], ["POST", base("harbor", DA, `/lines/${lid}/void`), { reason: "no reason" }], ["POST", base("harbor", DA, "/origin"), { originator_email: "owner@example.com", reason: "no reason" }]] as const) {
        const x = await call(cred, path, method, body);
        assert.ok(x.status >= 400 && x.status < 500, `${who} ${method} ${path} -> ${x.status}`);
      }
      assert.equal(written(), before, `${who}: no edit, void or origin change got through`);
      assert.equal(store.dealShare.line("harbor", DA, lid).label !== "changed", true);
    }
  }
  // What each reader is told they can do.
  const flags = async (cred: string) => { const j = (await call(cred, base("harbor", DA))).json; return [j.can_write, j.can_change_origin, j.history.length > 0]; };
  assert.deepEqual(await flags(owner), [true, true, true]);
  assert.deepEqual(await flags(partnerA), [true, false, true]);
  assert.deepEqual(await flags(member), [false, false, false], "a member reads the share, not its log");
  assert.deepEqual(await flags(bot.token), [false, false, false]);
  assert.deepEqual(await flags(ownerToken), [false, false, false]);
});

test("the bot write routes list does not contain the share routes, and a bot token is refused on every verb", async () => {
  const lid = store.dealShare.lines("harbor", DA)[0].id;
  const before = written();
  for (const [method, path, body] of [["POST", base("harbor", DA, "/lines"), line()], ["PATCH", base("harbor", DA, `/lines/${lid}`), { label: "x" }], ["POST", base("harbor", DA, `/lines/${lid}/void`), { reason: "bot try" }], ["POST", base("harbor", DA, "/origin"), { originator_email: "owner@example.com", reason: "bot try" }]] as const) {
    const r = await call(bot.token, path, method, body);
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.match(r.json.error, /not something a bot may do/);
  }
  assert.equal(written(), before);
});

test("a listing line: defaults, a computed amount per side, edits kept consistent, the log records each change", async () => {
  const d = t.addDeal("harbor", "Line deal");
  store.spaces.placeDeal("harbor", d, spaceA.id, ownerId);
  const made = await call(partnerA, base("harbor", d, "/lines"), "POST", line({ amount: 1000, currency: "nok", note: "Pilot with the grid operator" }));
  assert.equal(made.status, 201, made.text);
  const l = made.json.line;
  assert.deepEqual([l.kind, l.originator_pct, l.other_pct, l.tail_months, l.fee_pct], ["listing", 60, 40, 24, null]);
  assert.deepEqual([l.amount, l.currency, l.split], [1000, "NOK", { originator: 600, other: 400, currency: "NOK" }]);
  const lid = l.id as string;
  // One side changes, the other follows; an inconsistent pair is refused and changes nothing.
  const up = await call(partnerA, base("harbor", d, `/lines/${lid}`), "PATCH", { originator_pct: 75 });
  assert.equal(up.status, 200, up.text);
  assert.deepEqual([up.json.line.originator_pct, up.json.line.other_pct, up.json.line.split.originator], [75, 25, 750]);
  const clash = await call(partnerA, base("harbor", d, `/lines/${lid}`), "PATCH", { originator_pct: 75, other_pct: 30 });
  assert.equal(clash.status, 400);
  assert.match(clash.json.error, /add up to 100/);
  assert.equal(store.dealShare.line("harbor", d, lid).originator_pct, 75);
  assert.equal((await call(partnerA, base("harbor", d, `/lines/${lid}`), "PATCH", { kind: "systems" })).status, 400, "the kind does not change");
  assert.equal((await call(partnerA, base("harbor", d, "/lines"), "POST", line({ kind: "services", originator_pct: 10 }))).status, 400, "a services line has a fee, not an originator share");
  assert.equal((await call(partnerA, base("harbor", d, "/lines"), "POST", line({ kind: "bundle" }))).status, 400);
  assert.equal((await call(partnerA, base("harbor", d, "/lines"), "POST", line({ amount: 5 }))).status, 400, "an amount needs a currency");
  const none = await call(partnerA, base("harbor", d, `/lines/${lid}`), "PATCH", {});
  assert.equal(none.status, 200);
  const events = store.dealShare.events("harbor", d).map((e) => e.event).reverse();
  assert.deepEqual(events, ["line_added", "line_edited"], "an edit that changes nothing writes nothing");
  const edited = store.dealShare.events("harbor", d)[0];
  assert.equal(edited.actor_label, "partner-harbor@example.com");
  assert.equal((edited.before as Json).originator_pct, 60);
  assert.equal((edited.after as Json).originator_pct, 75);
  // Systems and services lines take their own defaults.
  const sys = (await call(owner, base("harbor", d, "/lines"), "POST", line({ kind: "systems", label: "Platform", amount: 500, currency: "NOK" }))).json.line;
  assert.deepEqual([sys.originator_pct, sys.other_pct, sys.split.originator, sys.split.other], [20, 80, 100, 400]);
  const svc = (await call(owner, base("harbor", d, "/lines"), "POST", line({ kind: "services", label: "Delivery", amount: 500, currency: "NOK" }))).json.line;
  assert.deepEqual([svc.fee_pct, svc.originator_pct, svc.split.originator, svc.split.other], [10, null, 450, 50]);
  // A deal that mixes kinds is split line by line.
  assert.deepEqual((await call(owner, base("harbor", d))).json.lines.map((x: Json) => x.kind), ["listing", "systems", "services"]);
});

test("a line is voided with a reason, never deleted; a voided line is closed and stays in the record", async () => {
  const d = t.addDeal("harbor", "Void deal");
  store.spaces.placeDeal("harbor", d, spaceA.id, ownerId);
  const a = (await call(partnerA, base("harbor", d, "/lines"), "POST", line({ label: "First" }))).json.line;
  const b = (await call(partnerA, base("harbor", d, "/lines"), "POST", line({ label: "Second" }))).json.line;
  assert.equal((await call(partnerA, base("harbor", d, `/lines/${a.id}/void`), "POST", {})).status, 400, "a reason is required");
  assert.equal((await call(partnerA, base("harbor", d, `/lines/${a.id}/void`), "POST", { reason: "ab" })).status, 400);
  assert.equal((await call(member, base("harbor", d, `/lines/${a.id}/void`), "POST", { reason: "member try" })).status, 403);
  const voided = await call(partnerA, base("harbor", d, `/lines/${a.id}/void`), "POST", { reason: "Customer dropped the offer" });
  assert.equal(voided.status, 200, voided.text);
  assert.equal(voided.json.line.void_reason, "Customer dropped the offer");
  assert.ok(voided.json.line.voided_at);
  assert.equal((await call(partnerA, base("harbor", d, `/lines/${a.id}/void`), "POST", { reason: "twice over" })).status, 409);
  assert.equal((await call(partnerA, base("harbor", d, `/lines/${a.id}`), "PATCH", { label: "Edit after void" })).status, 409);
  const got = (await call(member, base("harbor", d))).json;
  assert.deepEqual(got.lines.map((x: Json) => [x.label, Boolean(x.voided_at)]), [["Second", false], ["First", true]], "voided lines come last and are marked");
  assert.equal(got.lines[1].void_reason, "Customer dropped the offer");
  assert.equal(rows("deal_share_lines", "deal_id = ?", d), 2);
  // There is no way to delete: no route, and the database refuses it.
  assert.ok([404, 405].includes((await call(owner, base("harbor", d, `/lines/${b.id}`), "DELETE")).status));
  assert.throws(() => store.prepare("DELETE FROM deal_share_lines WHERE id = ?").run(b.id), /voided, never deleted/);
  assert.equal(rows("deal_share_lines", "deal_id = ?", d), 2);
  const ev = store.dealShare.events("harbor", d)[0];
  assert.deepEqual([ev.event, ev.reason, ev.actor_label], ["line_voided", "Customer dropped the offer", "partner-harbor@example.com"]);
});

test("the log is append-only: the database refuses to change or remove an event", () => {
  assert.ok(rows("deal_share_events") > 0);
  assert.throws(() => store.prepare("UPDATE deal_share_events SET reason = 'edited'").run(), /append-only/);
  assert.throws(() => store.prepare("DELETE FROM deal_share_events").run(), /append-only/);
});

test("the originator changes only by the owner of the platform, with a reason, and the earlier originator stays in the log", async () => {
  const d = t.addDeal("harbor", "Origin deal");
  store.spaces.placeDeal("harbor", d, spaceA.id, ownerId);
  assert.equal((await call(owner, base("harbor", d, "/origin"), "POST", { originator_email: "partner-harbor@example.com", reason: "No case yet" })).status, 404, "no case, nothing to change");
  assert.equal((await call(partnerA, base("harbor", d, "/lines"), "POST", line())).status, 201);
  assert.equal(store.dealShare.origin("harbor", d), null, "a line alone names nobody");
  assert.equal((await call(partnerA, base("harbor", d, "/origin/record"), "POST", origin("partner-harbor@example.com"))).status, 201);
  assert.equal(store.dealShare.origin("harbor", d)!.originator_label, "partner-harbor@example.com");
  const before = written();
  // Nobody but the owner's own session: partner, member, a personal token of the owner, and a bot are all refused.
  const body = { originator_email: "second-partner@example.com", reason: "Agreed with both partners" };
  for (const [who, cred, status] of [["partner", partnerA, 403], ["partner of harbor, second", extra, 403], ["member", member, 403], ["other workspace", partnerG, 403], ["held", held, 403], ["owner personal token", ownerToken, 403], ["bot", bot.token, 403]] as const) {
    const r = await call(cred, base("harbor", d, "/origin"), "POST", body);
    assert.equal(r.status, status, `${who} -> ${r.status} ${r.text.slice(0, 80)}`);
  }
  assert.equal(written(), before);
  assert.equal(store.dealShare.origin("harbor", d)!.originator_label, "partner-harbor@example.com");
  // A reason is required, and the person must exist.
  assert.equal((await call(owner, base("harbor", d, "/origin"), "POST", { originator_email: "second-partner@example.com" })).status, 400);
  assert.equal((await call(owner, base("harbor", d, "/origin"), "POST", { originator_email: "second-partner@example.com", reason: "no" })).status, 400);
  assert.equal((await call(owner, base("harbor", d, "/origin"), "POST", { reason: "Agreed with both partners" })).status, 400);
  assert.equal((await call(owner, base("harbor", d, "/origin"), "POST", { originator_email: "nobody@example.com", reason: "Agreed with both partners" })).status, 400);
  assert.equal((await call(owner, base("harbor", d, "/origin"), "POST", { ...body, recorded_at: "2999-01-01" })).status, 400);
  assert.equal(written(), before);
  const was = store.dealShare.origin("harbor", d)!;
  const done = await call(owner, base("harbor", d, "/origin"), "POST", { ...body, recorded_at: "2026-10-01" });
  assert.equal(done.status, 200, done.text);
  const now = store.dealShare.origin("harbor", d)!;
  assert.deepEqual([now.originator_user_id, now.originator_label, now.recorded_at.slice(0, 10), now.change_reason], [id("second-partner@example.com"), "second-partner@example.com", "2026-10-01", "Agreed with both partners"]);
  assert.equal(now.changed_by, ownerId);
  assert.equal(done.json.origin.label, "second-partner@example.com");
  const ev = store.dealShare.events("harbor", d)[0];
  assert.deepEqual([ev.event, ev.reason, ev.actor_label], ["origin_changed", "Agreed with both partners", "owner@example.com"]);
  assert.equal((ev.before as Json).originator_user_id, was.originator_user_id, "the earlier originator is in the log");
  assert.equal((ev.after as Json).originator_user_id, id("second-partner@example.com"));
  // The page tells everyone that it was changed, and why.
  const seen = (await call(member, base("harbor", d))).json.origin;
  assert.equal(seen.change_reason, "Agreed with both partners");
  // A case that was made before this feature, with no originator, can be set by the owner the same way.
  const old = t.addDeal("harbor", "Old case deal");
  store.dealCases.ensure(ownerId, { workspace: "harbor", opportunity_id: old, company_id: null, title: "Old" });
  assert.equal(store.dealShare.origin("harbor", old), null);
  assert.equal((await call(owner, base("harbor", old, "/origin"), "POST", { originator_email: "partner-harbor@example.com", reason: "Set from the old records" })).status, 200);
  assert.equal(store.dealShare.origin("harbor", old)!.originator_label, "partner-harbor@example.com");
});

test("the workspace wall holds in both directions: a person of one workspace never reads or writes another workspace's share", async () => {
  const GA = "Harbor-Wall-Line", GG = "Summit-Wall-Line";
  const la = (await call(partnerA, base("harbor", DA, "/lines"), "POST", line({ label: GA }))).json.line;
  const lg = (await call(partnerG, base("summit", DG, "/lines"), "POST", line({ label: GG }))).json.line;
  assert.ok(la && lg);
  const before = written();
  // The summit partner against harbor: every verb is a 404 and nothing of harbor comes back.
  for (const [method, path, body] of [["GET", base("harbor", DA), undefined], ["POST", base("harbor", DA, "/lines"), line({ label: "wall try" })], ["PATCH", base("harbor", DA, `/lines/${la.id}`), { label: "wall try" }], ["POST", base("harbor", DA, `/lines/${la.id}/void`), { reason: "wall try" }], ["POST", base("harbor", DA, "/origin"), { originator_email: "owner@example.com", reason: "wall try" }]] as const) {
    const r = await call(partnerG, path, method, body);
    assert.ok(r.status === 404 || r.status === 403, `summit partner ${method} harbor -> ${r.status}`);
    assert.ok(!r.text.includes(GA), `${method}: no harbor line text`);
  }
  // The harbor partner against summit, the same.
  for (const [method, path, body] of [["GET", base("summit", DG), undefined], ["POST", base("summit", DG, "/lines"), line({ label: "wall try" })], ["PATCH", base("summit", DG, `/lines/${lg.id}`), { label: "wall try" }], ["POST", base("summit", DG, `/lines/${lg.id}/void`), { reason: "wall try" }]] as const) {
    const r = await call(partnerA, path, method, body);
    assert.ok(r.status === 404 || r.status === 403, `harbor partner ${method} summit -> ${r.status}`);
    assert.ok(!r.text.includes(GG), `${method}: no summit line text`);
  }
  assert.equal((await call(member, base("summit", DG))).status, 404, "a member of an harbor space reads nothing of summit");
  assert.equal(written(), before, "nothing changed");
  // Records are keyed by workspace and deal: a deal id and a line id of another workspace find nothing, even for the owner who reaches both.
  const crossRead = await call(owner, base("harbor", DG));
  assert.deepEqual(crossRead.json.lines, [], "a summit deal id under the harbor path has no harbor lines");
  assert.equal(crossRead.json.origin, null);
  assert.equal((await call(owner, base("harbor", DA, `/lines/${lg.id}`), "PATCH", { label: "crossed" })).status, 404, "a summit line id under an harbor deal");
  assert.equal((await call(owner, base("summit", DG, `/lines/${la.id}`), "PATCH", { label: "crossed" })).status, 404, "an harbor line id under a summit deal");
  assert.equal((await call(owner, base("harbor", DG, `/lines/${lg.id}/void`), "POST", { reason: "crossed" })).status, 404);
  assert.equal(store.dealShare.line("summit", DG, lg.id).label, GG);
  assert.equal(store.dealShare.line("harbor", DA, la.id).label, GA);
  assert.deepEqual(store.dealShare.summary("harbor", DG).lines, [], "the summary is per workspace too");
  assert.doesNotMatch(JSON.stringify(store.dealShare.summary("harbor", DA)), new RegExp(GG));
  assert.doesNotMatch(JSON.stringify(store.dealShare.summary("summit", DG)), new RegExp(GA));
  // An unknown workspace is refused outright.
  assert.equal((await call(owner, "/api/deal-cases/nowhere/" + DA + "/share")).status, 400);
});

test("the summary for a bot tool is read-only and holds names and words, no ids of people", async () => {
  const d = t.addDeal("harbor", "Summary deal");
  store.spaces.placeDeal("harbor", d, spaceA.id, ownerId);
  assert.equal((await call(owner, base("harbor", d, "/origin/record"), "POST", origin("partner-harbor@example.com"))).status, 201);
  await call(partnerA, base("harbor", d, "/lines"), "POST", line({ label: "Offer", amount: 1000, currency: "NOK" }));
  const gone = (await call(partnerA, base("harbor", d, "/lines"), "POST", line({ kind: "services", label: "Dropped work" }))).json.line;
  await call(partnerA, base("harbor", d, `/lines/${gone.id}/void`), "POST", { reason: "Dropped by the customer" });
  const before = written();
  const s = store.dealShare.summary("harbor", d);
  assert.equal(written(), before, "reading it changes nothing");
  assert.equal(s.originator!.label, "partner-harbor@example.com");
  assert.deepEqual(s.lines.map((l) => l.label), ["Offer"]);
  assert.equal(s.voided, 1);
  assert.match(s.text, /Originated by partner-harbor@example\.com, recorded \d{4}-\d{2}-\d{2}\./);
  assert.match(s.text, /600 NOK to the originator, 400 NOK to the other side/);
  assert.doesNotMatch(JSON.stringify(s), new RegExp(id("partner-harbor@example.com")));
  assert.deepEqual(store.dealShare.summary("harbor", t.addDeal("harbor", "Nothing here")), { originator: null, lines: [], voided: 0, settled: false, text: "No originator recorded. The split cannot be settled until one is recorded.\nNo share lines yet." });
});

test("the originator follows an account merge, logged per moved deal with the merge as the reason; only the owner's browser session can merge", async () => {
  const from = await t.signUp("merge-from@example.com");
  await t.signUp("merge-to@example.com");
  for (const e of ["merge-from@example.com", "merge-to@example.com"]) verify(e);
  for (const e of ["merge-from@example.com", "merge-to@example.com"]) assert.equal((await call(owner, `/api/workspaces/harbor/partners`, "POST", { email: e })).status, 200);
  const d1 = t.addDeal("harbor", "Merge one");
  const d2 = t.addDeal("harbor", "Merge two");
  for (const d of [d1, d2]) assert.equal((await call(owner, base("harbor", d, "/origin/record"), "POST", origin("merge-from@example.com"))).status, 201);
  const fromId = id("merge-from@example.com");
  const toId = id("merge-to@example.com");
  const events = () => rows("deal_share_events", "event = 'origin_changed'");
  const before = events();
  // A token of the owner, and any other signed-in person, cannot merge; nothing moves.
  for (const cred of [ownerToken, from, partnerA, member]) {
    const r = await call(cred, "/api/admin/users/merge", "POST", { from_email: "merge-from@example.com", to_email: "merge-to@example.com", confirm: true });
    assert.ok(r.status === 403 || r.status === 404, `${r.status}`);
  }
  assert.equal(store.dealShare.origin("harbor", d1)!.originator_user_id, fromId);
  const dry = await call(owner, "/api/admin/users/merge", "POST", { from_email: "merge-from@example.com", to_email: "merge-to@example.com" });
  assert.equal(dry.status, 409);
  assert.equal(dry.json.moves.deal_origin, 2);
  assert.equal(events(), before, "a dry run logs nothing");
  const done = await call(owner, "/api/admin/users/merge", "POST", { from_email: "merge-from@example.com", to_email: "merge-to@example.com", confirm: true });
  assert.equal(done.status, 200, done.text);
  for (const d of [d1, d2]) {
    const o = store.dealShare.origin("harbor", d)!;
    assert.deepEqual([o.originator_user_id, o.originator_label, o.change_reason], [toId, "merge-to@example.com", "Accounts merged by the owner."]);
    const ev = store.dealShare.events("harbor", d)[0];
    assert.deepEqual([ev.event, ev.reason, ev.actor_label, ev.via], ["origin_changed", "Accounts merged by the owner.", "owner@example.com", "account merge"]);
    assert.equal((ev.before as Json).originator_label, "merge-from@example.com", "the earlier originator is in the log");
    assert.equal((await call(owner, base("harbor", d))).json.origin.label, "merge-to@example.com", "the page shows the refreshed label");
  }
  assert.equal(events(), before + 2, "one event per moved deal");
});

test("deleting an account keeps the record and drops the person: Former member and a stable short id, no user id, no email in the log, one event, the split intact", async () => {
  const email = "leaver@example.com";
  const cookie = await t.signUp(email);
  verify(email);
  assert.equal((await call(owner, `/api/workspaces/harbor/partners`, "POST", { email })).status, 200);
  const uid = id(email);
  const d = t.addDeal("harbor", "Leaver deal");
  const d2 = t.addDeal("harbor", "Leaver second deal");
  // The leaver records the originator (themselves, on one deal; a colleague on the other), adds a line, and is also the one who was replaced once.
  assert.equal((await call(cookie, base("harbor", d, "/origin/record"), "POST", origin(email))).status, 201);
  assert.equal((await call(cookie, base("harbor", d, "/lines"), "POST", line({ label: "Leaver line", amount: 1000, currency: "NOK" }))).status, 201);
  assert.equal((await call(cookie, base("harbor", d2, "/origin/record"), "POST", origin("owner@example.com"))).status, 201);
  assert.equal((await call(owner, base("harbor", d2, "/origin"), "POST", { originator_email: email, reason: "Handed over to the leaver" })).status, 200);
  assert.equal((await call(owner, base("harbor", d2, "/origin"), "POST", { originator_email: "partner-harbor@example.com", reason: "Handed on again" })).status, 200);
  const linesBefore = JSON.stringify((await call(owner, base("harbor", d))).json.lines.map((l: Json) => [l.kind, l.label, l.split]));
  const del = await call(cookie, "/api/me", "DELETE", { confirm: email });
  assert.equal(del.status, 200, del.text);
  assert.ok(!store.userByEmail(email));
  const anon = store.dealShare.formerMember(uid);
  const o = store.dealShare.origin("harbor", d)!;
  assert.deepEqual([o.originator_user_id, o.originator_label, o.recorded_by], [null, anon, null]);
  assert.match(anon, /^Former member [0-9a-f]{8}$/);
  assert.equal(JSON.stringify((await call(owner, base("harbor", d))).json.lines.map((l: Json) => [l.kind, l.label, l.split])), linesBefore, "the split history is intact");
  assert.equal((await call(owner, base("harbor", d))).json.origin.label, anon);
  // No trace of the email or the user id anywhere in the deal share tables.
  for (const table of ["deal_origin", "deal_share_lines", "deal_share_events"]) {
    const dump = JSON.stringify(store.prepare(`SELECT * FROM ${table}`).all());
    assert.ok(!dump.includes(email) && !dump.includes(uid), `${table} still names the account`);
  }
  assert.equal(rows("deal_share_events", "event = 'origin_anonymised' AND deal_id = ?", d), 1, "one event for the deal the leaver originated");
  const after = store.dealShare.events("harbor", d2).map((e) => e.event);
  assert.ok(after.includes("origin_changed"));
  assert.equal(JSON.stringify(store.dealShare.events("harbor", d2)).includes(email), false, "the earlier originator in a log payload is anonymised too");
  assert.ok(JSON.stringify(store.dealShare.events("harbor", d2)).includes(anon));
  // Deleting another account leaves this one's label alone and the anonymised label is stable for the same account.
  assert.equal(store.dealShare.formerMember(uid), anon, "the same account always gets the same label");
  assert.notEqual(store.dealShare.formerMember(id("owner@example.com")), anon);
});

test("the database refuses a forged log: INSERT OR REPLACE, UPDATE and DELETE on the log, the originator and the lines", () => {
  const first = store.prepare("SELECT id, event, actor_label FROM deal_share_events ORDER BY id LIMIT 1").get() as Json;
  const snapshot = () => JSON.stringify([store.prepare("SELECT * FROM deal_share_events ORDER BY id").all(), store.prepare("SELECT * FROM deal_origin ORDER BY workspace, deal_id").all(), store.prepare("SELECT * FROM deal_share_lines ORDER BY id").all()]);
  const before = snapshot();
  const refuse = (sql: string, re: RegExp, ...args: unknown[]) => assert.throws(() => store.prepare(sql).run(...(args as never[])), re, sql);
  refuse("INSERT OR REPLACE INTO deal_share_events (id, workspace, deal_id, event, actor_id, actor_label, via, at) VALUES (?, 'harbor', 'x', 'line_added', 'forged', 'Forged', 'v', '2026-01-01')", /append-only/, first.id);
  refuse("INSERT OR REPLACE INTO deal_share_events SELECT * FROM deal_share_events ORDER BY id LIMIT 1", /append-only/);
  refuse("UPDATE deal_share_events SET reason = 'edited'", /append-only/);
  refuse("DELETE FROM deal_share_events", /append-only/);
  refuse("INSERT OR REPLACE INTO deal_origin (workspace, deal_id, originator_user_id, originator_label, recorded_at, recorded_by) SELECT workspace, deal_id, 'forged', 'Forged', recorded_at, 'forged' FROM deal_origin LIMIT 1", /first originator wins/);
  refuse("INSERT INTO deal_origin SELECT * FROM deal_origin LIMIT 1", /first originator wins/);
  refuse("UPDATE deal_origin SET originator_label = 'Forged'", /changes only through/);
  refuse("DELETE FROM deal_origin", /never deleted/);
  refuse("INSERT OR REPLACE INTO deal_share_lines (id, workspace, deal_id, kind, label, tail_months, created_by, created_at, updated_at) SELECT id, workspace, deal_id, kind, 'Replaced', 0, 'forged', created_at, updated_at FROM deal_share_lines LIMIT 1", /never replaced/);
  refuse("DELETE FROM deal_share_lines", /never deleted/);
  const voided = store.prepare("SELECT id FROM deal_share_lines WHERE voided_at IS NOT NULL LIMIT 1").get() as Json;
  refuse("UPDATE deal_share_lines SET voided_at = NULL, void_reason = NULL WHERE id = ?", /closed/, voided.id);
  refuse("UPDATE deal_share_lines SET label = 'Reopened' WHERE id = ?", /closed/, voided.id);
  assert.equal(snapshot(), before, "nothing changed");
  assert.equal(JSON.stringify(store.prepare("SELECT origin_open, events_open, lines_open FROM deal_share_guard").all()), JSON.stringify([{ origin_open: 0, events_open: 0, lines_open: 0 }]), "the guard is closed");
});

test("input edges over the routes: strict amounts, real dates, clean text, and a person who works in the workspace", async () => {
  const d = t.addDeal("harbor", "Edge deal");
  store.spaces.placeDeal("harbor", d, spaceA.id, ownerId);
  const post = (over: Json) => call(partnerA, base("harbor", d, "/lines"), "POST", line(over));
  const before = written();
  for (const amount of ["", "0x10", "1e3", "1,5", "-1", "1.234", "123456789012", " 5 5 "]) assert.equal((await post({ amount, currency: "NOK" })).status, 400, `amount ${JSON.stringify(amount)}`);
  assert.equal((await post({ amount: "10.00", currency: "JPY" })).status, 400, "a whole-unit currency takes no fraction");
  assert.equal(written(), before);
  const ok = await post({ label: "Pilot‮ offer\nsecond line​", note: "a\r\nb⁦", amount: "1250.50", currency: "nok" });
  assert.equal(ok.status, 201, ok.text);
  assert.deepEqual([ok.json.line.label, ok.json.line.note, ok.json.line.amount, ok.json.line.currency], ["Pilot offer second line", "a b", 1250.5, "NOK"]);
  const voided = await call(partnerA, base("harbor", d, `/lines/${ok.json.line.id}/void`), "POST", { reason: "Dropped‮ by\nthe customer" });
  assert.equal(voided.json.line.void_reason, "Dropped by the customer");
  const origin2 = await call(owner, base("harbor", d, "/origin"), "POST", { originator_email: "held-none@example.com", reason: "Held account" });
  assert.equal(origin2.status, 400, "the owner cannot name a held account either");
  const cross = await call(owner, base("harbor", d, "/origin"), "POST", { originator_email: "partner-summit@example.com", reason: "Other workspace" });
  assert.equal(cross.status, 400);
  assert.equal((await call(owner, base("harbor", d, "/origin"), "POST", { originator_email: "partner-harbor@example.com", reason: "Bad date", recorded_at: "2026-02-30" })).status, 400);
});

test("a merge does not carry an originator across the wall: it moves only to a target who can work in the deal's workspace, otherwise it stays as a Former member and says so", async () => {
  await t.signUp("wall-from@example.com");
  await t.signUp("wall-to@example.com");
  for (const e of ["wall-from@example.com", "wall-to@example.com"]) verify(e);
  for (const [ws, email] of [["harbor", "wall-from@example.com"], ["summit", "wall-from@example.com"], ["summit", "wall-to@example.com"]] as const) assert.equal((await call(owner, `/api/workspaces/${ws}/partners`, "POST", { email })).status, 200);
  const da = t.addDeal("harbor", "Wall merge harbor");
  const dg = t.addDeal("summit", "Wall merge summit");
  assert.equal((await call(owner, base("harbor", da, "/origin/record"), "POST", origin("wall-from@example.com"))).status, 201);
  assert.equal((await call(owner, base("summit", dg, "/origin/record"), "POST", origin("wall-from@example.com"))).status, 201);
  const fromId = id("wall-from@example.com");
  const toId = id("wall-to@example.com");
  const done = await call(owner, "/api/admin/users/merge", "POST", { from_email: "wall-from@example.com", to_email: "wall-to@example.com", confirm: true });
  assert.equal(done.status, 200, done.text);
  // The summit deal moves to a summit person; the harbor deal does not move to a person who cannot work in harbor.
  const g = store.dealShare.origin("summit", dg)!;
  assert.deepEqual([g.originator_user_id, g.originator_label], [toId, "wall-to@example.com"]);
  const a = store.dealShare.origin("harbor", da)!;
  assert.equal(a.originator_user_id, null, "the harbor deal is not given to the target");
  assert.equal(a.originator_label, store.dealShare.formerMember(fromId));
  assert.match(a.originator_label, /^Former member [0-9a-f]{8}$/);
  assert.ok(!JSON.stringify(a).includes("wall-to@example.com"));
  const ev = store.dealShare.events("harbor", da)[0];
  assert.deepEqual([ev.event, ev.actor_label], ["origin_not_moved", "owner@example.com"]);
  assert.match(ev.reason!, /does not work in this workspace/);
  assert.equal(store.dealShare.events("summit", dg)[0].event, "origin_changed");
  assert.equal((await call(owner, base("harbor", da))).json.origin.label, a.originator_label);
  // The owner can still name someone who works in harbor, with a reason.
  assert.equal((await call(owner, base("harbor", da, "/origin"), "POST", { originator_email: "partner-harbor@example.com", reason: "Reassigned after the merge" })).status, 200);
});

test("the guard fails closed and cannot be tampered with: missing row, values, delete, replace; identity columns are fixed; UPDATE OR REPLACE cannot delete a voided line", () => {
  const refuse = (sql: string, re: RegExp, ...args: unknown[]) => assert.throws(() => store.prepare(sql).run(...(args as never[])), re, sql);
  // The guard row.
  refuse("UPDATE deal_share_guard SET origin_open = 2", /0 or 1|CHECK/);
  refuse("UPDATE deal_share_guard SET events_open = -1", /0 or 1|CHECK/);
  refuse("UPDATE deal_share_guard SET lines_open = NULL", /NOT NULL|0 or 1/);
  refuse("UPDATE deal_share_guard SET k = 2", /0 or 1|CHECK/);
  refuse("DELETE FROM deal_share_guard", /cannot be removed/);
  refuse("INSERT OR REPLACE INTO deal_share_guard (k, origin_open, events_open, lines_open) VALUES (1, 1, 1, 1)", /cannot be replaced/);
  assert.equal(JSON.stringify(store.prepare("SELECT origin_open, events_open, lines_open FROM deal_share_guard").all()), JSON.stringify([{ origin_open: 0, events_open: 0, lines_open: 0 }]));
  // A missing guard row is closed, not open: a scratch database with the same schema and the row removed by its administrator.
  const scratch = new DatabaseSync(":memory:");
  scratch.exec(DEAL_SHARE_SCHEMA);
  scratch.exec("INSERT INTO deal_origin (workspace, deal_id, originator_label, recorded_at) VALUES ('harbor', 'd1', 'A', '2026-01-01'); INSERT INTO deal_share_events (workspace, deal_id, event, actor_label, via, at) VALUES ('harbor', 'd1', 'line_added', 'A', 'v', '2026-01-01'); INSERT INTO deal_share_lines (id, workspace, deal_id, kind, label, tail_months, created_at, updated_at) VALUES ('l1', 'harbor', 'd1', 'listing', 'L', 24, '2026-01-01', '2026-01-01')");
  scratch.exec("DROP TRIGGER deal_share_guard_no_delete; DELETE FROM deal_share_guard");
  for (const sql of ["UPDATE deal_origin SET originator_label = 'X'", "UPDATE deal_share_events SET reason = 'X'", "UPDATE deal_share_lines SET label = 'X'"]) assert.throws(() => scratch.exec(sql), /append-only|changes only|logged/, `no guard row: ${sql}`);
  scratch.close();
  // Identity columns never change, so UPDATE OR REPLACE cannot overwrite (and so delete) another row.
  const lines = store.prepare("SELECT id, voided_at FROM deal_share_lines ORDER BY rowid").all() as Json[];
  const voided = lines.find((l) => l.voided_at)!;
  const other = lines.find((l) => !l.voided_at)!;
  const count = () => rows("deal_share_lines");
  const total = count();
  refuse("UPDATE OR REPLACE deal_share_lines SET id = ? WHERE id = ?", /identity|logged/, voided.id, other.id);
  refuse("UPDATE deal_share_lines SET workspace = 'summit' WHERE id = ?", /identity|logged/, other.id);
  refuse("UPDATE deal_share_lines SET deal_id = 'x' WHERE id = ?", /identity|logged/, other.id);
  refuse("UPDATE deal_share_lines SET kind = 'systems' WHERE id = ?", /identity|logged/, other.id);
  refuse("UPDATE deal_share_lines SET label = 'Raw edit' WHERE id = ?", /logged/, other.id);
  refuse("UPDATE deal_share_lines SET amount_minor = 1 WHERE id = ?", /logged/, other.id);
  refuse("UPDATE OR REPLACE deal_share_lines SET label = 'x' WHERE id = ?", /logged|closed/, voided.id);
  assert.equal(count(), total);
  assert.ok(store.prepare("SELECT 1 FROM deal_share_lines WHERE id = ? AND voided_at IS NOT NULL").get(voided.id), "the voided line is still there");
  const ev = store.prepare("SELECT id FROM deal_share_events ORDER BY id").all() as Json[];
  refuse("UPDATE OR REPLACE deal_share_events SET id = ? WHERE id = ?", /append-only/, ev[0].id, ev[1].id);
  refuse("UPDATE OR REPLACE deal_origin SET deal_id = 'x', workspace = 'x'", /stays on its deal|changes only/);
  assert.equal(rows("deal_share_events"), ev.length);
});

test("at startup an account that no longer exists is anonymised, in the origin and the log", async () => {
  const email = "orphan@example.com";
  const cookie = await t.signUp(email);
  verify(email);
  const uid = id(email);
  assert.equal((await call(owner, `/api/workspaces/harbor/partners`, "POST", { email })).status, 200);
  const d = t.addDeal("harbor", "Orphan deal");
  assert.equal((await call(cookie, base("harbor", d, "/origin/record"), "POST", origin(email))).status, 201);
  assert.equal((await call(owner, base("harbor", d, "/origin"), "POST", { originator_email: email, reason: "Confirmed as the originator" })).status, 200);
  // A deletion made by an earlier release: the user row is gone, the deal share was not told.
  for (const sql of ["DELETE FROM auth_sessions WHERE user_id = ?", "DELETE FROM workspace_partners WHERE user_id = ?", "DELETE FROM api_tokens WHERE user_id = ?", "DELETE FROM users WHERE id = ?"]) store.prepare(sql).run(uid);
  assert.equal(store.dealShare.origin("harbor", d)!.originator_user_id, uid);
  assert.ok(store.dealShare.anonymiseOrphans() >= 1);
  const o = store.dealShare.origin("harbor", d)!;
  assert.deepEqual([o.originator_user_id, o.originator_label, o.claimed_by, o.recorded_by], [null, store.dealShare.formerMember(uid), null, null]);
  for (const table of ["deal_origin", "deal_share_lines", "deal_share_events"]) {
    const dump = JSON.stringify(store.prepare(`SELECT * FROM ${table}`).all());
    assert.ok(!dump.includes(email) && !dump.includes(uid), `${table} still names the missing account`);
  }
  assert.equal(store.dealShare.anonymiseOrphans(), 0, "a second pass finds nothing");
  assert.match(readFileSync(new URL("../src/store.ts", import.meta.url), "utf8"), /store\.dealShare\.anonymiseOrphans\(\)/, "it runs when the store opens");
});

test("a Former member id comes from a key kept in the database, so it cannot be recomputed from an old user id", () => {
  const uid = "usr_example_old_id";
  const label = store.dealShare.formerMember(uid);
  assert.match(label, /^Former member [0-9a-f]{8}$/);
  assert.equal(store.dealShare.formerMember(uid), label, "stable for one account");
  assert.notEqual(store.dealShare.formerMember("usr_example_other"), label);
  const plain = createHash("sha256").update(`deal-share-anon:${uid}`).digest("hex").slice(0, 8);
  assert.ok(!label.endsWith(plain), "not the unkeyed hash of the id");
  const key = (store.prepare("SELECT value FROM space_meta WHERE key = 'deal_share_anon_key'").get() as Json).value as string;
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.ok(!label.includes(key));
  // A second database has its own key, so the same id gets a different label there.
  const other = new DatabaseSync(":memory:");
  other.exec("CREATE TABLE space_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  assert.notEqual(new DealShareStore(other).formerMember(uid), label);
  other.close();
});

test("money over the routes: whole units for yen, three decimals for dinars, one half-up rule, and the page shows true units", async () => {
  const d = t.addDeal("harbor", "Money deal");
  store.spaces.placeDeal("harbor", d, spaceA.id, ownerId);
  const post = (over: Json) => call(partnerA, base("harbor", d, "/lines"), "POST", line(over));
  const jpy = await post({ amount: "105", currency: "JPY", originator_pct: 10 });
  assert.equal(jpy.status, 201, jpy.text);
  assert.deepEqual([jpy.json.line.amount, jpy.json.line.split], [105, { originator: 11, other: 94, currency: "JPY" }]);
  assert.equal((await post({ amount: "105.5", currency: "JPY" })).status, 400);
  const kwd = await post({ amount: "1.005", currency: "KWD", originator_pct: 50 });
  assert.equal(kwd.status, 201, kwd.text);
  assert.deepEqual([kwd.json.line.amount, kwd.json.line.split.originator, kwd.json.line.split.other], [1.005, 0.503, 0.502]);
  assert.equal((await post({ amount: "1.0055", currency: "KWD" })).status, 400);
  const edit = await call(partnerA, base("harbor", d, `/lines/${kwd.json.line.id}`), "PATCH", { amount: "2.5" });
  assert.equal(edit.status, 200, edit.text);
  assert.equal(edit.json.line.amount, 2.5, "an edit keeps the currency and its decimals");
  assert.equal(store.dealShare.line("harbor", d, kwd.json.line.id).amount_minor, 2500);
  const nok = await post({ amount: "0.01", currency: "NOK", originator_pct: 50 });
  assert.deepEqual([nok.json.line.split.originator, nok.json.line.split.other], [0.01, 0], "half a cent rounds up on the originator, the rest is the other side");
});

test("the page script is wired in: the block loads from the share route and its words come from the i18n table", async () => {
  const { readFileSync } = await import("node:fs");
  const web = (f: string) => readFileSync(new URL(`../web/${f}`, import.meta.url), "utf8");
  assert.match(web("case.js"), /mountShare\(app\.querySelector\("#case-share"\)/);
  assert.match(web("case-share.js"), /SHARE_RAW/);
  assert.match(web("i18n.js"), /export const SHARE_RAW = \{/);
  // No visible English text is hard-coded in the block: every label is read from the table.
  const src = web("case-share.js").split(/\r?\n/).filter((l) => !l.trim().startsWith("//")).join(" ");
  for (const phrase of ["Deal share", "Add a line", "Originated by", "Void", "Franchise fee"]) assert.ok(!src.includes(phrase), `"${phrase}" belongs in src/i18n-deal-share.ts`);
});
