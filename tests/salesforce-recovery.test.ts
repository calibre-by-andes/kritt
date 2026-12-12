import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createSalesforceProposals } from "../src/salesforce-proposals.ts";

test("restart fails interrupted Salesforce decisions without replaying them or changing other proposals", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "sf-recovery-"));
  const file = path.join(dir, "proposals.sqlite");
  const key = randomBytes(32);
  const link = { userId: "seller", orgId: "org", sfUserId: "remote", instanceOrigin: "https://example.invalid", linkedAt: "2026-01-01" };
  const account = "001000000000001";
  let db = new DatabaseSync(file);
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec("CREATE TABLE salesforce_links(user_id TEXT PRIMARY KEY); INSERT INTO salesforce_links VALUES ('seller')");
  let calls = 0;
  const start = () => createSalesforceProposals({
    db, key, now: Date.now, usable: () => link,
    session: async (_, work) => {
      calls++;
      return work(link, async method => {
        assert.equal(method, "GET");
        return Response.json({ Id: account, Name: "Example" });
      });
    },
    journal: () => assert.fail("recovery must not journal a successful write"),
  });
  const original = start();
  const ids = new Map<string, string>();
  for (const status of ["applying", "undoing", "pending", "approved", "undone", "rejected", "failed"]) {
    const row = await original.propose(link.userId, { op: "task", input: { target_id: account, subject: status } });
    ids.set(status, row.id);
    db.prepare("UPDATE salesforce_proposals SET status=? WHERE id=?").run(status, row.id);
  }
  const rows = () => db.prepare("SELECT * FROM salesforce_proposals ORDER BY id").all();
  const expected = rows();
  for (const r of expected) if (r.status === "applying" || r.status === "undoing") r.status = "failed";
  calls = 0;
  for (let restart = 0; restart < 2; restart++) {
    db.close();
    db = new DatabaseSync(file);
    const recovered = start();
    assert.deepEqual(rows(), expected);
    for (const id of [ids.get("applying")!, ids.get("undoing")!]) {
      const item = recovered.list(link.userId).find(r => r.id === id)!;
      assert.equal(item.status, "failed");
      assert.equal(item.can_undo, false);
      await assert.rejects(recovered.approve(link.userId, id), { code: "proposal_decided" });
      await assert.rejects(recovered.undo(link.userId, id), { code: "proposal_decided" });
    }
    assert.equal(calls, 0);
  }
});
