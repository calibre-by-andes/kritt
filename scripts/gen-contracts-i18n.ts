/** Writes web/i18n-contracts.js (the words of the Contracts block). Run: npm run i18n:contracts. A test fails when the committed file differs. */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildContractsWords } from "../src/i18n-contracts.ts";

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "i18n-contracts.js"), buildContractsWords());
  console.log("Wrote web/i18n-contracts.js");
}
