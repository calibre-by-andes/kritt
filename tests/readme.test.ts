import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { UNDO_DAYS } from "../src/changes.ts";

test("README distinguishes built-in CRM access from an agent's external connector", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const choice = readme.split(/^## /m).find((section) => /Claude Enterprise/.test(section));
  assert.ok(choice, "Explain what a team can use without Claude Enterprise");
  assert.match(choice, /self-host.*open.source/i);
  assert.match(choice, /MCP.*REST API/);
  assert.match(choice, /Twenty/);
  assert.match(choice, /Salesforce.*read-only/i);
  assert.match(choice, /get_crm_update.*connector/i);
  assert.match(choice, /approve.*undo/i);
  assert.ok(choice.includes(`${UNDO_DAYS} days`));
  assert.match(choice, /Kritt is not affiliated with Salesforce\./);
});
