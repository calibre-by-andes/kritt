// Our own email domains are per workspace: KRITT_OWN_DOMAINS_HARBOR and KRITT_OWN_DOMAINS_SUMMIT, each falling back to KRITT_OWN_DOMAINS.
import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { setup } from "./bot-fixture.ts";

test("config reads the per-workspace lists and the shared one", () => {
  const c = loadConfig({ KRITT_OWN_DOMAINS: "shared.example", KRITT_OWN_DOMAINS_SUMMIT: "@G.example, bad" });
  assert.deepEqual([c.ownDomains, c.ownDomainsByWorkspace.summit, c.ownDomainsByWorkspace.harbor], [["shared.example"], ["g.example"], []]);
});

test("side by domain uses the case's workspace list, falling back to the shared list", async () => {
  const t = await setup({ env: { KRITT_OWN_DOMAINS: "shared.example", KRITT_OWN_DOMAINS_SUMMIT: "g.example" } });
  try {
    const owner = await t.signUp("owner@example.com");
    const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", ...["g", "shared"].map((d) => `ATTENDEE;CN=${d} person:mailto:${d}@${d}.example`), "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    const side = (r: any, n: string) => r.json.attendees.find((p: any) => p.name === n).side;
    const G = t.addDeal("summit", "G deal");
    const g = await t.call(owner, `/api/deal-cases/summit/${G}/notes`, "POST", { text: ics, filename: "a.ics" });
    assert.equal(side(g, "g person"), "us", "the summit list");
    assert.notEqual(side(g, "shared person"), "us", "not the shared list: the workspace has its own");
    const A = t.addDeal("harbor", "A deal");
    const a = await t.call(owner, `/api/deal-cases/harbor/${A}/notes`, "POST", { text: ics, filename: "a.ics" });
    assert.equal(side(a, "shared person"), "us", "harbor has none of its own: the shared list");
    assert.notEqual(side(a, "g person"), "us");
  } finally {
    await t.close();
  }
});
