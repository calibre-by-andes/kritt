// The Workstreams tab, the goal words and the tab wiring, as strings (no browser): who sees which controls, that text is escaped, that a reader sees no
// button that writes, and that the words come from the generated i18n file in English and Norwegian. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ACCOUNT_UI } from "../src/i18n-account-work.ts";
import { ACCOUNT_RAW } from "../web/i18n.js";
import { TABS } from "../web/case-tabs.js";
import { formHtml, isOpen, openCountText, proposalHtml, rowHtml, workstreamsHtml } from "../web/case-workstreams-model.js";

const w = ACCOUNT_UI.en;
const TODAY = "2026-12-02";
const row = (o: Record<string, unknown> = {}) => ({ id: "wk_1", deal_id: "d", kind: "event", title: "Supplier day, Bergen", owner_us: "Anna Test", owner_them: "", status: "agreed", open: true, next_step: "Send the invite", due: "2026-12-20", proof_ref: "", created_at: "", updated_at: "", ...o });
const data = (o: Record<string, unknown> = {}) => ({ workspace: "harbor", deal_id: "d", open_count: 1, can_write: true, next_due: null, workstreams: [row()], proposals: [], ...o });

test("the words are generated for English and Norwegian, with the same keys, and every other language falls back to English", () => {
  const keys = (o: Record<string, unknown>) => Object.keys(o).sort();
  assert.deepEqual(keys(ACCOUNT_RAW.nb), keys(ACCOUNT_RAW.en));
  assert.deepEqual(keys(ACCOUNT_RAW.nb.kinds), keys(ACCOUNT_RAW.en.kinds));
  assert.deepEqual(keys(ACCOUNT_RAW.nb.statuses), keys(ACCOUNT_RAW.en.statuses));
  assert.equal(ACCOUNT_RAW.en.goalLabel, "What we must leave with");
  assert.equal(ACCOUNT_RAW.nb.tabWorkstreams, "Arbeidsstrømmer");
  assert.deepEqual(ACCOUNT_RAW.de, ACCOUNT_RAW.en);
  const wordsPresent = (v: unknown): boolean => typeof v === "string" ? v.length > 0 :
    !!v && typeof v === "object" && Object.values(v).every(wordsPresent);
  for (const [lang, ui] of Object.entries(ACCOUNT_UI)) for (const [k, v] of Object.entries(ui)) assert.ok(wordsPresent(v), `${lang}.${k}`);
});

test("the open count reads in words; nothing for none", () => {
  assert.equal(openCountText(0, w), "");
  assert.equal(openCountText(1, w), "1 open");
  assert.equal(openCountText(4, w), "4 open");
  assert.equal(openCountText(4, ACCOUNT_UI.nb), "4 åpne");
  assert.deepEqual(["idea", "proposed", "agreed", "scheduled"].map(isOpen), [true, true, true, true]);
  assert.deepEqual(["done", "dropped"].map(isOpen), [false, false]);
});

test("a row shows the due day, the owners and the next step; a day already past is marked; a writer gets a status select and Edit, a reader a chip only", () => {
  const writer = rowHtml(row(), w, true, TODAY);
  assert.match(writer, /Supplier day, Bergen/);
  assert.match(writer, /2026-12-20/);
  assert.match(writer, /Owner \(ours\): Anna Test/);
  assert.match(writer, /Owner \(theirs\): <span class="hint">no owner<\/span>/);
  assert.match(writer, /Send the invite/);
  assert.match(writer, /<select data-ws-status data-id="wk_1"/);
  assert.match(writer, /<option value="agreed" selected>Agreed<\/option>/);
  assert.match(writer, /data-ws-edit="wk_1"/);
  assert.doesNotMatch(writer, /overdue/);
  const reader = rowHtml(row(), w, false, TODAY);
  assert.doesNotMatch(reader, /data-ws-status|data-ws-edit|<select/);
  assert.match(reader, /<span class="chip[^"]*">Agreed<\/span>/);
  assert.match(rowHtml(row({ due: "2026-11-20" }), w, true, TODAY), /\(overdue\)/);
  assert.doesNotMatch(rowHtml(row({ due: "2026-11-20", status: "done" }), w, true, TODAY), /overdue/, "done work is never overdue");
  assert.match(rowHtml(row({ due: null }), w, true, TODAY), /no date/);
  assert.match(rowHtml(row({ title: "<img src=x onerror=alert(1)>" }), w, true, TODAY), /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(rowHtml(row({ proof_ref: "Value: 12% faster onboarding" }), w, false, TODAY), /Proof for the case: Value: 12% faster/);
});

const prop = (o: Record<string, unknown> = {}) => ({ id: "wp_1", kind: "new", workstream_id: null, workstream_title: null, payload: { title: "Symposium in March", status: "agreed", owner_them: "Maria Test", due: "2027-03-10" }, quote: "We will host it on 10 March.", meeting_id: "lv_1", proposed_by: "listener", status: "pending", bot: "", created_at: "", ...o });

test("a proposal shows what it would do and the words that grounded it; one click confirms or dismisses; a reader sees no button; a bot is named", () => {
  const html = proposalHtml(prop(), w, true);
  assert.match(html, /<span class="chip ">New<\/span> <b>Symposium in March<\/b> <span class="hint">from a meeting<\/span>/);
  assert.match(html, /Agreed · Owner \(theirs\): Maria Test · 2027-03-10/);
  assert.match(html, /Said in the meeting:<\/span> We will host it on 10 March\./);
  assert.match(html, /data-prop-confirm="wp_1"[^>]*>Confirm<\/button>/);
  assert.match(html, /data-prop-dismiss="wp_1"[^>]*>Dismiss<\/button>/);
  assert.doesNotMatch(proposalHtml(prop(), w, false), /data-prop-/);
  const change = proposalHtml(prop({ kind: "update", workstream_id: "wk_1", workstream_title: "Peer group", payload: { status: "agreed" } }), w, true);
  assert.match(change, /Change<\/span> <b>Peer group<\/b>/);
  assert.match(proposalHtml(prop({ proposed_by: "bot", bot: "Scribe" }), w, true), /from Scribe/);
  assert.match(proposalHtml(prop({ quote: "<b>x</b>" }), w, true), /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(proposalHtml(prop(), ACCOUNT_UI.nb, true), /Bekreft/);
});

test("the tab: proposals first, then open work, then done and dropped folded away; an empty account says what to add; a reader is told they cannot change it", () => {
  const html = workstreamsHtml(data({ proposals: [prop()], workstreams: [row(), row({ id: "wk_2", title: "Old workshop", status: "done", open: false })] }), w, TODAY);
  assert.ok(html.indexOf("Proposed from your meetings") < html.indexOf("Supplier day, Bergen"), "proposals above the list");
  assert.match(html, /Workstreams <span class="hint num">1 open<\/span>/);
  assert.match(html, /data-ws-add>Add a workstream/);
  assert.match(html, /<details class="ws-closed"><summary>Done and dropped <span class="hint num">1<\/span>/);
  assert.match(html, /Old workshop/);
  const empty = workstreamsHtml(data({ workstreams: [], open_count: 0 }), w, TODAY);
  assert.match(empty, /No workstreams on this account yet/);
  assert.doesNotMatch(empty, /ws-closed|ws-list/);
  const reader = workstreamsHtml(data({ can_write: false, proposals: [prop()] }), w, TODAY);
  assert.match(reader, /You can read the workstreams of this account/);
  assert.doesNotMatch(reader, /data-ws-add|data-prop-|data-ws-edit|data-ws-status/);
  assert.match(workstreamsHtml(data(), ACCOUNT_UI.nb, TODAY), /Legg til en arbeidsstrøm/);
});

test("the form carries every field of the table, keeps what is typed escaped, and is the same for add and edit", () => {
  const html = formHtml(w, { title: 'A "quoted" <title>', kind: "kickoff", status: "scheduled", owner_us: "Anna Test", owner_them: "Ola Test", next_step: "Book room", due: "2027-01-13", proof_ref: "Plan line 3" }, "wk_9");
  for (const name of ["title", "kind", "status", "owner_us", "owner_them", "next_step", "due", "proof_ref"]) assert.match(html, new RegExp(`name="${name}"`), name);
  assert.match(html, /value="A &quot;quoted&quot; &lt;title&gt;"/);
  assert.match(html, /<option value="kickoff" selected>Kickoff<\/option>/);
  assert.match(html, /<option value="scheduled" selected>Scheduled<\/option>/);
  assert.match(html, /data-id="wk_9"/);
  assert.match(html, /type="date" value="2027-01-13"/);
  assert.doesNotMatch(formHtml(w), /data-id=/);
});

test("the Case page lists the Workstreams tab, loads it from the deal's route and shows the open count in the header and on the tab", () => {
  assert.deepEqual(TABS.map(([k]) => k), ["business", "meetings", "people", "prep", "workstreams", "history", "signals"]);
  const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
  const page = readFileSync(path.join(web, "case.js"), "utf8");
  assert.match(page, /id="ws-chip"/);
  assert.match(page, /data-ws-count/);
  assert.match(page, /loadWorkstreams/);
  const loader = readFileSync(path.join(web, "case-workstreams.js"), "utf8");
  assert.match(loader, /\/deals\/\$\{encodeURIComponent\(id\)\}/);
  assert.match(loader, /workstream-proposals/);
});

test("a bot's proposal shows its words as the bot's reason, never as something said in the meeting; a meeting proposal still does", () => {
  const bot = proposalHtml(prop({ proposed_by: "bot", bot: "Scribe", quote: "Raised in the call of 2026-12-01" }), w, true);
  assert.match(bot, /Reason given by the bot:<\/span> Raised in the call/);
  assert.doesNotMatch(bot, /Said in the meeting/);
  assert.match(proposalHtml(prop(), w, true), /Said in the meeting:/);
  assert.doesNotMatch(proposalHtml(prop(), w, true), /Reason given by the bot/);
  assert.match(proposalHtml(prop({ proposed_by: "bot", bot: "Scribe" }), ACCOUNT_UI.nb, true), /Begrunnelse fra boten/);
  assert.doesNotMatch(proposalHtml(prop({ proposed_by: "bot", bot: "Scribe", quote: "" }), w, true), /Reason given|Said in/, "no words, no label");
});
