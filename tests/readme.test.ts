import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { UNDO_DAYS } from "../src/changes.ts";

test("Why Kritt lists the six product claims in order and explains the limits of external connectors", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const choice = readme.split(/^## /m).find((section) => section.startsWith("Why Kritt"));
  assert.ok(choice, "Explain what a team can use without Claude Enterprise");
  assert.deepEqual(choice.split(/\r?\n/).filter(line => line.startsWith("- ")), [
    "- **A harness, not a list of skills.** Skills are pre-built prompts you trigger one at a time. Kritt keeps state, runs on a schedule and enforces limits, so agents can work on their own.",
    "- **Knows what you sell.** Your sell profile and offerings ground every suggestion and every agent action.",
    "- **Live meeting coach.** It suggests the next best thing to say during the call, based on the deal's business case.",
    "- **Proactive agents.** Weekly mandates and rotas let agents prospect and follow up on their own, within a scope you set.",
    "- **Governed writes.** A person approves every agent write, or can undo it. Spend caps switch an agent off.",
    "- **Open and portable.** Open source and self-hostable. Works with any CRM (Twenty today; Salesforce in beta, read-only) and with any agent. No Claude Enterprise needed.",
  ]);
  assert.match(choice, /MCP.*REST API/);
  assert.match(choice, /schedule.*rota/i);
  assert.match(choice, /Ask Kritt and the live coach/);
  assert.match(choice, /get_crm_update.*connector/i);
  assert.match(choice, /deal fields.*undo/i);
  assert.ok(choice.includes(`${UNDO_DAYS} days`));
  assert.match(choice, /Kritt is not affiliated with Salesforce\./);
});
