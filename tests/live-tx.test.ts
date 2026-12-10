// The live screen's transcript tab: the choice is remembered per person in this browser, storage that fails never breaks the page,
// and the tab is a real button with aria-expanded that folds the panel on a phone.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readTxOpen, txKey, writeTxOpen } from "../web/live-tx-model.js";

const store = (init: Record<string, string> = {}) => ({ data: { ...init } as Record<string, string>, getItem(k: string) { return this.data[k] ?? null; }, setItem(k: string, v: string) { this.data[k] = v; } });

test("the transcript starts open on a wide screen and closed on a phone until the person chooses", () => {
  assert.equal(readTxOpen(store(), "u1", true), true);
  assert.equal(readTxOpen(store(), "u1", false), false);
  const s = store();
  writeTxOpen(s, "u1", false);
  assert.equal(readTxOpen(s, "u1", true), false, "their choice beats the screen");
  writeTxOpen(s, "u1", true);
  assert.equal(readTxOpen(s, "u1", false), true);
  assert.equal(readTxOpen(s, "u2", false), false, "another person on the same browser has their own");
  assert.notEqual(txKey("u1"), txKey("u2"));
});

test("a storage that is missing, blocked or full never throws", () => {
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); } };
  assert.equal(readTxOpen(broken, "u1", true), true);
  assert.doesNotThrow(() => writeTxOpen(broken, "u1", false));
  assert.equal(readTxOpen(null, "u1", false), false);
  assert.equal(readTxOpen(store({ [txKey("u1")]: "garbage" }), "u1", true), true);
});

test("the tab is a keyboard-reachable button with aria-expanded; the note box sits outside the panel; the panel folds vertically at 375 px", () => {
  const js = readFileSync(new URL("../web/live.js", import.meta.url), "utf8");
  assert.match(js, /<button type="button" class="tx-tab" id="txtab" aria-controls="txbody" aria-expanded=/);
  assert.match(js, /setAttribute\("aria-expanded"/);
  assert.ok(js.indexOf('id="lvnote"') < js.indexOf('id="txpane"'), "the note box is not inside the transcript panel, so hiding the panel never hides it");
  const css = readFileSync(new URL("../web/live.css", import.meta.url), "utf8");
  assert.match(css, /\.lv-grid\.tx-off \{ grid-template-columns: minmax\(260px, 1fr\) minmax\(320px, 2\.4fr\) 44px; \}/, "the freed width goes to the case area");
  assert.match(css, /@media \(max-width: 899px\)[\s\S]*\.pane\.tx \{ flex-direction: column;/);
  assert.match(css, /\.tx-tab:focus-visible/);
});
