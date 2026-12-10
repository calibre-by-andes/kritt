import type { DatabaseSync } from "node:sqlite";

/**
 * Stored-key migration, run once per database (PRAGMA user_version 0 -> 1). The first factor was stored under an older
 * key; its name is now "fit" in scores, checklist keys, topics and case models. Text columns that hold the old key are
 * rewritten. Tables that carry a hash column (tamper evidence) are left alone. The step is idempotent.
 */
const OLD_KEY = "vision" + "match";
const NEW_KEY = "fit";

export function migrateFactorKeys(db: DatabaseSync): number {
  const version = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  if (version >= 1) return 0;
  let changed = 0;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
  for (const { name } of tables) {
    const cols = db.prepare(`PRAGMA table_info("${name.replace(/"/g, "")}")`).all() as { name: string; type: string }[];
    if (cols.some((c) => /hash|sha/i.test(c.name))) continue;
    for (const col of cols.filter((c) => /^(text|json|varchar|clob|)$/i.test(c.type.trim()))) {
      const q = `"${name.replace(/"/g, "")}"`;
      const c = `"${col.name.replace(/"/g, "")}"`;
      changed += Number(db.prepare(`UPDATE ${q} SET ${c} = REPLACE(${c}, ?, ?) WHERE typeof(${c}) = 'text' AND instr(${c}, ?) > 0`).run(OLD_KEY, NEW_KEY, OLD_KEY).changes);
    }
  }
  db.exec("PRAGMA user_version = 1");
  return changed;
}
