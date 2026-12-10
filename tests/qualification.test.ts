// One qualification component, one "next" list and one Add a meeting dialog: the pure parts, and the wiring that keeps them single.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CHECK_STATUS, coverageState, nextList, nextListHtml, scoreStrip, statusChip, STATUS_WORD } from "../web/case-view.js";
import { dealSpec } from "../web/deal-picker-model.js";
import { scorecard } from "../web/scorecard.js";
import { tackleHtml } from "../web/live-view.js";

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const read = (f: string) => readFileSync(path.join(web, f), "utf8");

test("statusChip: one vocabulary, confirmed, hypothesis, unknown, in the s3 chip", () => {
  assert.deepEqual(Object.values(STATUS_WORD), ["Confirmed", "Hypothesis", "Unknown", "Contradicted"]);
  assert.equal(statusChip("hypothesis"), '<span class="chip hypothesis">Hypothesis</span>');
  assert.match(statusChip("<x>"), /&lt;x&gt;/, "unknown words are escaped");
  assert.deepEqual(CHECK_STATUS, { have: "confirmed", ask: "hypothesis", missing: "unknown" });
});

test("scoreStrip: fit, value, power, plan from 0 to 4, the weakest marked, and a calm line when there is no case", () => {
  const html = scoreStrip({ fit: 3, value: 2, power: 0, plan: 4, weakest: "power" });
  for (const name of ["Fit", "Value", "Power", "Plan"]) assert.ok(html.includes(`>${name}<`), name);
  assert.equal((html.match(/class="qs weak"/g) || []).length, 1, "one weakest");
  assert.match(html, /class="qs weak" title="Power 0 of 4, weakest"/);
  assert.equal((html.match(/<u class="on">/g) || []).length, 3 + 2 + 0 + 4, "pips follow the scores");
  assert.match(html, /aria-label="Qualification, 0 to 4: Fit 3, Value 2, Power 0, Plan 4\. Weakest: Power"/);
  assert.match(scoreStrip(null), /No business case yet/);
  assert.match(scoreStrip({ fit: 9, value: -2, power: 1.4, plan: null, weakest: "" }), /title="Fit 4 of 4"[\s\S]*title="Value 0 of 4"[\s\S]*title="Power 1 of 4"[\s\S]*title="Plan not scored"/, "values are clamped");
  assert.match(scoreStrip({ fit: 1, value: 1, power: 1, plan: 1, weakest: "plan" }, { compact: true }), /qstrip compact/);
});

test("coverageState: a count of what is known reads in the same vocabulary", () => {
  assert.deepEqual(coverageState(0, 3), { status: "unknown", value: 0 });
  assert.deepEqual(coverageState(1, 3), { status: "hypothesis", value: 1 });
  assert.deepEqual(coverageState(3, 3), { status: "confirmed", value: 4 });
  assert.deepEqual(coverageState(0, 0), { status: "unknown", value: 0 });
});

test("nextList: Tackle next meeting is the one list, and live, practice and prep read it through the same function", () => {
  const bc = { tackle_next: [1, 2, 3, 4, 5, 6].map((n) => ({ level: "power", text: `Gap ${n}`, question: `Q${n}?`, item_id: n === 1 ? "i1" : undefined })) };
  assert.equal(nextList(bc).length, 5, "five at most");
  assert.deepEqual(nextList(bc, 2), [{ level: "power", text: "Gap 1", question: "Q1?", item_id: "i1" }, { level: "power", text: "Gap 2", question: "Q2?", item_id: "" }]);
  assert.deepEqual(nextList(null), []);
  assert.deepEqual(nextList(bc.tackle_next, 1).map((t) => t.text), ["Gap 1"], "a bare list works too, as the live screen holds it");
  assert.equal(tackleHtml(bc.tackle_next), nextListHtml(nextList(bc.tackle_next, 5)), "the live screen's Still to ask is that list");
  assert.match(nextListHtml([]), /Nothing open/);
  assert.match(nextListHtml([{ text: "<b>", question: "?" }]), /&lt;b&gt;/);
});

test("scorecard: topics read as a status chip and a 0 to 4 strip, with no meter bars", () => {
  const card = { autoplay_only: false, summary: "", checks_filled: 1, checks_total: 4, checks_missed: 3, questions: { asked: 0, covered: [], recommended: 0, missed: [] }, talk: { seller_pct: null }, objections_handled: 0, objections_raised: 0, hard_line_slips: [], objections: [], topics: [{ id: "a", title: "Problems", have: 2, total: 2 }, { id: "b", title: "Plan", have: 0, total: 3 }], do_differently: [] };
  const html = scorecard(card);
  assert.match(html, /Qualification by topic/);
  assert.match(html, /chip confirmed/);
  assert.match(html, /chip unknown/);
  assert.ok(!html.includes('class="meter"'), "the old meter is gone");
});

test("dealSpec: the picker's choice as the request the transcript import takes", () => {
  const st = { ws: "summit", company: { id: "c1", name: "Northwind" } };
  assert.deepEqual(dealSpec(st, { deal: "d1" }), { workspace: "summit", company: { id: "c1" }, deal: { id: "d1" } });
  assert.deepEqual(dealSpec(st, { deal: "__new", name: "Renewal", stage: "MEETING" }), { workspace: "summit", company: { id: "c1" }, deal: { name: "Renewal", stage: "MEETING", amount: undefined, currency: undefined, close_date: undefined } });
  assert.deepEqual(dealSpec({ ws: "harbor", company: { name: "New AS", domain: "new.no", isNew: true } }, { name: "First deal" }).company, { name: "New AS", domain: "new.no" });
  assert.throws(() => dealSpec({ ws: "harbor", company: null }, {}), /Pick a company/);
  assert.throws(() => dealSpec(st, { deal: "", name: "x" }), /Pick a deal/);
});

test("web: one Add a meeting dialog, opened from the top bar, the Case menu and /deals?add=1; the intake page, New board form and board Upload are gone", () => {
  for (const f of ["intake.html", "intake.js", "styles.css"]) assert.ok(!existsSync(path.join(web, f)), `${f} is gone`);
  const nav = read("nav.js");
  assert.match(nav, /data-add-meeting/);
  assert.match(nav, /import\("\/add-meeting\.js"\)/);
  assert.match(read("case.js"), /data-add-meeting/);
  assert.match(read("deals.js"), /params\.get\("add"\) === "1"/);
  const dialog = read("add-meeting.js");
  for (const [needle, what] of [["mountDealPicker", "reuses the deal picker"], ["/api/intake/boards", "paste and upload a transcript"], ["audio_retention", "transcribes a recording after consent"], ["/live`", "starts live on the Case live screen"], ["Upload a file", "upload"], ["Paste a transcript", "paste"]] as const) assert.ok(dialog.includes(needle), what);
  assert.match(read("add-meeting-text.js"), /\/api\/intake\/parse/, "files are read through the same parser");
  assert.match(read("add-meeting-text.js"), /am-lang/, "the language choice stays");
  const app = read("app.js");
  assert.ok(!/newtoggle|id="upload"|openFlow|uploadBytes|startMic|streamLines|crmPickerHTML\(\)/.test(app), "no New board form, Upload button or board Live code");
  assert.ok(!/class="rail"|Four factors|Ask next|renderFactors/.test(app), "no factor rail and no Ask next on the board");
  for (const f of ["app.js", "app-account.js", "app-crm.js", "app-core.js", "add-meeting.js", "add-meeting-text.js", "case-view.js"]) assert.ok(read(f).split("\n").length < 500, `${f} stays under 500 lines`);
});

test("web: the coverage bar and boxes, the duplicate lists and the old business-case links are gone", () => {
  assert.ok(!/coverageHtml|covbox|grid6/.test(read("case-deal.js") + read("case-business.js") + read("case.css") + read("deals.css")), "no coverage boxes");
  assert.ok(!/bar6|class="seg /.test(read("deals.js") + read("deals.css")), "the deal card has no coverage bar");
  assert.match(read("deals.js"), /scoreStrip/, "the deal card shows the qualification strip");
  assert.ok(!/open_questions/.test(read("case-deal.js")), "no second list of open questions on the Case");
  assert.ok(!/class="qs"/.test(read("station-view.js")), "no per-topic question list in the checklist");
  const routes = readFileSync(path.join(web, "..", "src", "case-routes.ts"), "utf8");
  assert.match(routes, /url: `\/case\/\$\{ws\}\/\$\{dealId\}#prep`/, "prep sources open the Prep tab");
  assert.ok(!/url: `\/prep\//.test(routes));
  assert.match(read("case-prep.js"), /nextList/, "prep and practice read the one list");
});

test("web: the Prep tab mounts studio, script and practice with no id used twice", () => {
  const ids = (f: string) => new Set([...read(f).matchAll(/\bid="([A-Za-z][\w-]*)"/g)].map((m) => m[1]));
  const studio = new Set([...ids("prep-studio.js"), ...ids("prep-studio-sections.js")]);
  for (const f of ["script.js", "rehearse.js", "prep-dossier.js"]) for (const id of ids(f)) assert.ok(!studio.has(id), `${f} reuses #${id} from the studio`);
  const script = ids("script.js");
  for (const id of ids("rehearse.js")) assert.ok(!script.has(id), `rehearse.js reuses #${id} from the script`);
});
