/**
 * Which methodology Kritt runs. It is chosen once, at start-up, and a restart changes it:
 *   KRITT_METHODOLOGY_FILE  path to a methodology JSON file (see config/methodologies/three-questions.example.json), or
 *   KRITT_METHODOLOGY       the id of a built-in: "andesselling" (the default) or "three-questions" (a small example).
 * Kritt ships no licensed methodology. If you hold a licence for one, write it as a file of your own and keep it out of the repository.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FOUR_FACTOR } from "./andesselling.ts";
import type { Methodology } from "./types.ts";
import { validateMethodology } from "./validate.ts";

export const DEFAULT_METHODOLOGY_ID = FOUR_FACTOR.id;
const EXAMPLE_FILE = fileURLToPath(new URL("../../config/methodologies/three-questions.example.json", import.meta.url));
export const builtInIds = (): string[] => [FOUR_FACTOR.id, "three-questions"];

/** Reads and checks a methodology file. */
export function loadMethodologyFile(file: string, read: (f: string) => string = (f) => readFileSync(f, "utf8")): Methodology {
  let parsed: unknown;
  try {
    parsed = JSON.parse(read(file));
  } catch (error) {
    throw new Error(`Methodology file ${file} cannot be read as JSON: ${error instanceof Error ? error.message : "unknown error"}`);
  }
  return validateMethodology(parsed);
}

/** The methodology the environment asks for. Throws a plain Error naming the problem, so a bad file stops the server at start-up. */
export function resolveMethodology(env: NodeJS.ProcessEnv = process.env): Methodology {
  const file = (env.KRITT_METHODOLOGY_FILE || "").trim();
  if (file) return loadMethodologyFile(file);
  const id = (env.KRITT_METHODOLOGY || "").trim() || DEFAULT_METHODOLOGY_ID;
  if (id === FOUR_FACTOR.id) return FOUR_FACTOR;
  if (id === "three-questions") return loadMethodologyFile(EXAMPLE_FILE);
  throw new Error(`Unknown methodology "${id}". Built in: ${builtInIds().join(", ")}. Or set KRITT_METHODOLOGY_FILE.`);
}

let active: Methodology | null = null;
/** The running methodology, resolved from the environment on first use and then fixed for the life of the process. */
export const activeMethodology = (): Methodology => (active ??= resolveMethodology());
