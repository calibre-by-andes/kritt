// Every name a web script calls or reads must be defined, imported or a browser global. A function removed while a template still calls it
// (speechWhere, in the first-login consent screen) only fails when that screen opens, so this checks all of web/*.js with the TypeScript
// checker and keeps only "cannot find name" errors. Imports of other pages' scripts are not resolved here and are not judged.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");

/** Names the checker cannot see but the pages provide. Keep empty unless a page really sets a global. */
const PAGE_GLOBALS: string[] = [];

export function undefinedNames(files: string[]): string[] {
  const program = ts.createProgram(files, { allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: [] });
  const out: string[] = [];
  for (const sf of program.getSourceFiles()) {
    if (!files.includes(sf.fileName.replace(/\\/g, "/")) && !files.includes(sf.fileName)) continue;
    for (const d of program.getSemanticDiagnostics(sf)) {
      if (d.code !== 2304 && d.code !== 2552) continue;
      const msg = ts.flattenDiagnosticMessageText(d.messageText, " ");
      const name = /Cannot find name '([^']+)'/.exec(msg)?.[1] ?? "";
      if (PAGE_GLOBALS.includes(name)) continue;
      const { line } = sf.getLineAndCharacterOfPosition(d.start ?? 0);
      out.push(`${path.basename(sf.fileName)}:${line + 1} ${msg}`);
    }
  }
  return out;
}

test("no script in web/ calls or reads a name that is defined nowhere (the consent screen's speechWhere broke this way)", () => {
  const files = readdirSync(web).filter((f) => f.endsWith(".js")).map((f) => path.join(web, f).replace(/\\/g, "/"));
  assert.deepEqual(undefinedNames(files), []);
});
