/**
 * Which method packs Kritt knows, and which one is the server default.
 *   built in            "andesselling" (the default) and "three-questions" (a small example).
 *   KRITT_METHODOLOGY_FILE  one pack file of your own. It is added to the list and becomes the server default.
 *   KRITT_METHODOLOGY       the id of a pack in the list, to be the server default.
 *   KRITT_PACKS_DIR         a folder of pack files (*.json). Every one is checked at start-up and added to the list.
 * Kritt ships no pack for a licensed method. If you hold a licence for one, write it as a file of your own and keep it out of the repository.
 * A workspace picks its default pack, and a deal can override it (src/method-store.ts).
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ANDESSELLING } from "./andesselling.ts";
import type { MethodPack, PackWarning } from "./types.ts";
import { validatePack } from "./validate.ts";

export const DEFAULT_METHODOLOGY_ID = ANDESSELLING.id;
const SHIPPED_DIR = fileURLToPath(new URL("../../config/methodologies/", import.meta.url));
/** The packs that ship in config/methodologies. The test in tests/method-packs.test.ts keeps licensed method names out of them. */
export const SHIPPED_FILES = ["three-questions.json"];
export const builtInIds = (): string[] => [ANDESSELLING.id, "three-questions"];

/** Reads and checks a pack file. */
export function loadPackFile(file: string, read: (f: string) => string = (f) => readFileSync(f, "utf8")): { pack: MethodPack; warnings: PackWarning[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(read(file));
  } catch (error) {
    throw new Error(`Method pack file ${file} cannot be read as JSON: ${error instanceof Error ? error.message : "unknown error"}`);
  }
  return validatePack(parsed);
}
export const loadMethodologyFile = (file: string, read?: (f: string) => string): MethodPack => loadPackFile(file, read).pack;

export type PackEntry = { pack: MethodPack; warnings: PackWarning[]; source: "built_in" | "shipped" | "file" | "dir" };
export type PackRegistry = { list(): PackEntry[]; get(id: string): MethodPack | undefined; serverDefault: MethodPack };

export function createPackRegistry(env: NodeJS.ProcessEnv = process.env): PackRegistry {
  const entries = new Map<string, PackEntry>();
  const add = (entry: PackEntry) => {
    if (entries.has(entry.pack.id)) throw new Error(`Two method packs use the id "${entry.pack.id}" (${entry.source}).`);
    entries.set(entry.pack.id, entry);
  };
  add({ pack: ANDESSELLING, warnings: validatePack(JSON.parse(JSON.stringify(ANDESSELLING))).warnings, source: "built_in" });
  for (const f of SHIPPED_FILES) add({ ...loadPackFile(path.join(SHIPPED_DIR, f)), source: "shipped" });
  const dir = (env.KRITT_PACKS_DIR || "").trim();
  if (dir) for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) add({ ...loadPackFile(path.join(dir, f)), source: "dir" });
  const file = (env.KRITT_METHODOLOGY_FILE || "").trim();
  let fromFile: MethodPack | null = null;
  if (file) {
    const loaded = loadPackFile(file);
    fromFile = loaded.pack;
    if (!entries.has(loaded.pack.id)) add({ ...loaded, source: "file" });
  }
  const wanted = (env.KRITT_METHODOLOGY || "").trim();
  const serverDefault = fromFile ?? (wanted ? entries.get(wanted)?.pack : ANDESSELLING);
  if (!serverDefault) throw new Error(`Unknown method pack "${wanted}". Known: ${[...entries.keys()].join(", ")}. Or set KRITT_METHODOLOGY_FILE.`);
  return { list: () => [...entries.values()], get: (id) => entries.get(id)?.pack, serverDefault };
}

/** The pack the environment asks for as the server default. Throws a plain Error naming the problem, so a bad file stops the server at start-up. */
export const resolveMethodology = (env: NodeJS.ProcessEnv = process.env): MethodPack => createPackRegistry(env).serverDefault;

let active: MethodPack | null = null;
/** The server default, resolved from the environment on first use and then fixed for the life of the process. */
export const activeMethodology = (): MethodPack => (active ??= resolveMethodology());
