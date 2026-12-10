// The case tree on screen, pure parts: nesting, the bucket, stakeholders, valid parents, which branches open, plain words.
import assert from "node:assert/strict";
import test from "node:test";
import { ancestorIds, buildTree, canParent, evidenceRows, linksOf, openIds, parentsForKind, rerunText, timeText, validParents, visibleNodes, KIND_KEY, MARK_KEY, STATE_KEY } from "../web/case-tree-model.js";
import { TREE_UI } from "../src/i18n-ui.ts";
import { LANG_CODES } from "../src/i18n.ts";

const n = (id: string, kind: string, parent: string | null, text: string, extra: Record<string, unknown> = {}) => ({ id, kind, parent_id: parent, text, state: "heard", evidence: [], owner: "", placed_by: "listener", ...extra });
const fixture = () => ({
  model_version: 2,
  nodes: [
    n("o", "objective", null, "Grow revenue by nine percent", { state: "confirmed" }),
    n("p1", "priority", "o", "ERP migration"),
    n("p2", "priority", "o", "Cut cost"),
    n("i1", "initiative", "p1", "Move to S/4", { owner: "Maria" }),
    n("c1", "challenge", "i1", "Programme behind schedule", { evidence: [{ meeting_board_id: "b1", quote: "It is behind", date: "2026-10-01", label: "Kickoff", speaker: { name: "Jon Lie", title: "IT" }, time_ms: 83_000 }] }),
    n("w1", "stakeholder", "c1", "", { person_id: "pe1" }),
    n("v1", "value", "c1", "Six weeks saved", { slot: "metric" }),
    n("u1", "fit", "unplaced", "A loose offer", { slot: "our_match" }),
    n("u2", "challenge", "unplaced", "Vendor lock-in"),
  ],
  links: [{ id: "l1", from: "c1", to: "p2", type: "same_root_cause", placed_by: "seller" }],
  people: [{ id: "pe1", name: "Anna Berg" }],
});

test("nesting: roots, children by parent, the bucket apart, depths set", () => {
  const m = buildTree(fixture());
  assert.deepEqual(m.roots.map((r: any) => r.id), ["o"]);
  assert.deepEqual(m.byId.get("o")!.children.map((c: any) => c.id), ["p1", "p2"]);
  assert.equal(m.byId.get("c1")!.depth, 3);
  assert.deepEqual(m.bucket.map((b: any) => b.id), ["u1", "u2"]);
  assert.equal(m.byId.get("u1")!.depth, 0);
});

test("a stakeholder shows the person's name from the one record", () => {
  const m = buildTree(fixture());
  assert.equal(m.byId.get("w1")!.label, "Anna Berg");
  const doc = fixture();
  doc.nodes.push(n("w2", "stakeholder", "i1", "", { person_id: "pe1" }));
  assert.equal(buildTree(doc).byId.get("w2")!.label, "Anna Berg");
});

test("valid parents follow the kind rules, leave out the node and what is under it, and always offer the bucket", () => {
  const m = buildTree(fixture());
  assert.equal(canParent("objective", "priority"), true);
  assert.equal(canParent("priority", "priority"), false);
  assert.equal(canParent("value", "fit"), false);
  assert.equal(canParent(null, "fit"), false);
  const ids = (id: string) => validParents(m, id).map((p) => p.id);
  assert.ok(ids("p1").includes(null) && ids("p1").includes("o") && ids("p1").includes("unplaced"));
  assert.ok(!ids("p1").includes("p2"), "a priority cannot sit under another priority");
  assert.ok(!ids("p1").includes("i1"), "nothing under itself");
  assert.deepEqual(ids("v1").filter((x) => x && x !== "unplaced").sort(), ["c1", "i1", "o", "p1", "p2"].sort());
  assert.ok(!ids("u1").includes(null), "a leaf has no top");
  assert.ok(parentsForKind(m, "fit").every((p) => p.id !== "w1" && p.id !== "u2"), "no leaf and nothing from the bucket");
});

test("case page opens the top two levels; live opens the path to the branch in discussion", () => {
  const m = buildTree(fixture());
  const page = openIds(m, { depth: 2 });
  assert.ok(page.has("o") && page.has("p1") && !page.has("i1"));
  const live = openIds(m, { focus: "c1" });
  assert.deepEqual([...live].sort(), ["c1", "i1", "o", "p1"]);
  assert.deepEqual(ancestorIds(m, "w1"), ["w1", "c1", "i1", "p1", "o"]);
  assert.ok(!openIds(m, { focus: "nope" }).has("c1"), "an unknown focus falls back to the default");
});

test("visible nodes follow the open branches, then the bucket", () => {
  const m = buildTree(fixture());
  assert.deepEqual(visibleNodes(m, new Set(["o"])).map((v: any) => v.id), ["o", "p1", "p2", "u1", "u2"]);
  assert.deepEqual(visibleNodes(m, new Set(["o", "p1", "i1"])).map((v: any) => v.id), ["o", "p1", "i1", "c1", "p2", "u1", "u2"]);
});

test("links are seen from either end; evidence rows carry speaker, time and meeting", () => {
  const m = buildTree(fixture());
  assert.deepEqual(linksOf(m, "c1").map((l: any) => [l.outgoing, l.other_label]), [[true, "Cut cost"]]);
  assert.deepEqual(linksOf(m, "p2").map((l: any) => [l.outgoing, l.other_label]), [[false, "Programme behind schedule"]]);
  const [e] = evidenceRows(m.byId.get("c1")!);
  assert.equal(e.speaker, "Jon Lie");
  assert.equal(e.time, "1:23");
  assert.equal(e.is_meeting, true);
  assert.equal(timeText(3_725_000), "1:02:05");
  assert.equal(timeText(undefined), "");
});

test("state marks and re-run text are in plain words", () => {
  const t = TREE_UI.en;
  assert.deepEqual(["confirmed", "heard", "contradicted"].map((s) => t[STATE_KEY[s] as keyof typeof t]), ["Confirmed", "Heard", "Changed"]);
  assert.ok(Object.values(MARK_KEY).every((k) => (t as Record<string, string>)[k]));
  assert.ok(Object.values(KIND_KEY).every((k) => (t as Record<string, string>)[k]));
  assert.equal(rerunText(t, { unchanged: true, version: 2 }), "Nothing changed");
  assert.equal(rerunText(t, { unchanged: false, report: { added: 3, moved: 1, unplaced: 2, removed: 0 } }), "3 added, 1 moved, 2 not placed");
  // Nothing could be read and no version exists: say why, in plain words.
  assert.equal(rerunText(t, { unchanged: true, version: 0, reason: "no_client_lines" }), "Nothing could be read from this meeting: it has no client lines.");
  assert.equal(rerunText(t, { unchanged: true, version: 0, reason: "no_transcript" }), "Nothing could be read from this meeting: it has no transcript.");
  assert.match(rerunText(t, { unchanged: true, version: 0, reason: "nothing_heard" }), /said nothing the case can use/);
  assert.match(rerunText(t, { unchanged: true, version: 0 }), /Nothing could be read/, "an unknown reason still says it");
});

test("no internal jargon in any visible word, and every language has every word", () => {
  const banned = /\b(mcp|hypothes\w*|listener|ingest(ion)?s?\b(?!\w)|business case|score|confidence|bucket|node)\b/i;
  for (const [lang, words] of Object.entries(TREE_UI)) {
    assert.deepEqual(Object.keys(words).sort(), Object.keys(TREE_UI.en).sort(), `${lang} has the same words`);
    for (const [key, text] of Object.entries(words)) {
      if (key === "rerun" || key === "rerunNote") continue; // the owner's own name for the button
      assert.ok(!banned.test(text), `${lang}.${key} reads as jargon: ${text}`);
    }
  }
  assert.equal(Object.keys(TREE_UI).length, LANG_CODES.length);
});

test("the detail panel names a kind in the singular, and the stylesheet indents each level and draws a connector", async () => {
  const { readFileSync } = await import("node:fs");
  assert.equal(TREE_UI.en[KIND_KEY.challenge as "challenge"], "Challenge");
  assert.equal(TREE_UI.en[KIND_KEY.priority as "priority"], "Priority");
  assert.equal(TREE_UI.en[KIND_KEY.initiative as "initiative"], "Initiative");
  const css = readFileSync(new URL("../web/case.css", import.meta.url), "utf8");
  // `.ct ul` resets margins with higher specificity than `.ct-group`: the indent rule must beat it.
  assert.match(css, /\.ct \.ct-group \{[^}]*margin: 2px 0 0 10px; padding: 0 0 0 10px; border-left: 1px solid/);
  assert.match(css, /\.ct \.ct-group > \.ct-item::before/);
  const js = readFileSync(new URL("../web/case-tree.js", import.meta.url), "utf8");
  assert.match(js, /ct-lv/, "the top two levels carry a level word");
  assert.doesNotMatch(readFileSync(new URL("../web/case.js", import.meta.url), "utf8"), /ph-sub[^\n]*spends model budget/, "the budget warning is off the header");
});
