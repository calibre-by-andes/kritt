import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { migrateFactorKeys } from "../src/migrate-keys.ts";

const OLD = "vision" + "match";

test("the stored first-factor key is rewritten once, in text columns, and hashed tables are left alone", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE cases (id TEXT, model_json TEXT, n INTEGER); CREATE TABLE signed (id TEXT, body TEXT, content_hash TEXT)");
  db.prepare("INSERT INTO cases VALUES ('a', ?, 1)").run(JSON.stringify({ scores: { [OLD]: 2 }, checklist: [{ key: `${OLD}.fix_view` }] }));
  db.prepare("INSERT INTO signed VALUES ('s', ?, 'h')").run(OLD);
  assert.equal(migrateFactorKeys(db), 1);
  const row = db.prepare("SELECT model_json FROM cases").get() as { model_json: string };
  assert.deepEqual(JSON.parse(row.model_json), { scores: { fit: 2 }, checklist: [{ key: "fit.fix_view" }] });
  assert.equal((db.prepare("SELECT body FROM signed").get() as { body: string }).body, OLD);
  assert.equal(migrateFactorKeys(db), 0, "second run does nothing");
});
