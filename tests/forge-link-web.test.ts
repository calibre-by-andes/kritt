// K2 and K3 on the page: the owner-only space select and the Steps list. Pure strings, no browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sourceHtml, stepsHtml } from "../web/case-steps-model.js";
import { spaceChoices, spaceSelectHtml } from "../web/space-control-model.js";

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const read = (name: string) => readFileSync(path.join(web, name), "utf8");
const spaces = [
  { id: "s1", workspace: "harbor", name: "Neutral brand space", archived: false },
  { id: "s2", workspace: "harbor", name: "Old space", archived: true },
  { id: "s3", workspace: "summit", name: "Other workspace", archived: false },
];

test("only the platform owner is offered spaces, and only the deal's workspace, not archived", () => {
  assert.deepEqual(spaceChoices({ owner: true, spaces }, "harbor"), [{ id: "s1", name: "Neutral brand space" }]);
  assert.deepEqual(spaceChoices({ owner: false, spaces }, "harbor"), [], "a partner or a member");
  assert.deepEqual(spaceChoices(null, "harbor"), []);
  assert.equal(spaceSelectHtml([], "s1", { id: "x", label: "Space" }), "", "no choices, no control");
});

test("the select marks the current space and escapes names", () => {
  const html = spaceSelectHtml([{ id: "s1", name: 'A "B" <i>' }, { id: "s2", name: "C" }], "s2", { id: "deal-space", label: "Space" });
  assert.match(html, /<option value="s2" selected>C<\/option>/);
  assert.ok(!html.includes("<i>"));
  assert.match(spaceSelectHtml([{ id: "s1", name: "A" }], "", { id: "f", label: "Space", none: "Default" }), /<option value="" selected>Default<\/option>/);
});

test("the pages wire the control for the owner only, and the form sends space_id only when one is chosen", () => {
  assert.match(read("case.js"), /crm\.space_id !== undefined/, "the deal read carries space_id for the owner only");
  assert.match(read("case-space.js"), /deals\/\$\{encodeURIComponent\(id\)\}\/space/);
  const form = read("board-form.js");
  assert.match(form, /\.\.\.\(f\.space \? \{ space_id: f\.space \} : \{\}\)/);
  assert.match(form, /spaces = \[\]/, "no spaces passed: no select");
  assert.match(read("deals.js"), /spaceChoices\(st\.spaceData, st\.ws\)/);
});

test("a step source is a link only when it starts with https://", () => {
  assert.match(sourceHtml("https://forge.example.test/a?b=1&c=2"), /<a href="https:\/\/forge\.example\.test\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">/);
  for (const bad of ["receipt:forge-c-s-kit-1-1", "http://insecure.test/x", "javascript:alert(1)", "HTTPS://upper.test", "/forge/c/s"]) assert.ok(!sourceHtml(bad).includes("<a "), bad);
  assert.equal(sourceHtml(""), "");
  assert.ok(!stepsHtml([{ ts: "2026-12-01T08:00:00.000Z", summary: "<b>x</b>", source: "receipt:<img>", kind: "decision" }]).includes("<img"));
});

test("the steps list shows the date and the summary, and nothing when there are no steps", () => {
  const html = stepsHtml([{ ts: "2026-12-01T08:00:00.000Z", kind: "decision", summary: "Forge: intake submitted for the sprint.", source: "https://forge.example.test/x" }]);
  assert.match(html, /2026/);
  assert.match(html, /Forge: intake submitted for the sprint\./);
  assert.equal(stepsHtml([]), "");
  assert.equal(stepsHtml(undefined), "");
});

test("the owner's select shows a prompt when the deal's space is not among the choices, and a prompt pick moves nothing", () => {
  const choices = [{ id: "s1", name: "Neutral brand space" }];
  const html = spaceSelectHtml(choices, "", { id: "deal-space", label: "Space", none: "Choose a space" });
  assert.match(html, /<option value="" selected>Choose a space<\/option>/);
  const src = read("case-space.js");
  assert.match(src, /choices\.some\(\(c\) => c\.id === current\)/);
  assert.match(src, /if \(!sel\.value\) return;/);
});

test("the steps list holds decision events only and names the bot that wrote each line", () => {
  const html = stepsHtml([
    { ts: "2026-12-01T08:00:00.000Z", kind: "call", by: "Agent", summary: "Step 6 of 7: Kit handed over. Confirmed by owner.", source: "receipt:kp-0123abcd" },
    { ts: "2026-12-01T09:00:00.000Z", kind: "decision", by: "Forge <b>", summary: "Neutral step 6 of 7: Kit handed over.", source: "receipt:kp-0123abcd" },
  ]);
  assert.equal((html.match(/<li /g) ?? []).length, 1, "the call note is not a step");
  assert.ok(!html.includes("Confirmed by owner"));
  assert.match(html, /Forge &lt;b&gt;/);
  assert.equal(stepsHtml([{ ts: "2026-12-01T08:00:00.000Z", kind: "call", summary: "x", source: "" }]), "", "no decision, no section");
});

test("a failed move resets the select to the current space only when it is an option, else to the prompt", () => {
  assert.match(read("case-space.js"), /sel\.value = known \? current : ""/);
});
