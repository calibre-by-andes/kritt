// The bot skill: docs/bot-skill.md is the single source. Kritt serves it at GET /api/skill, and GET /api/me tells a bot which version is current.
// The version is the first 12 hex characters of the sha256 of the file, computed once at boot, so a changed file means a new version after a restart.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Skill = { version: string; markdown: string; updated_at: string };

export const SKILL_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "docs", "bot-skill.md");

export function loadSkill(file = SKILL_FILE, bootedAt = new Date()): Skill {
  try {
    const markdown = readFileSync(file, "utf8");
    return { version: createHash("sha256").update(markdown).digest("hex").slice(0, 12), markdown, updated_at: statSync(file).mtime.toISOString() };
  } catch {
    // A server without the guide still runs. The version says so, and a bot reads it as "nothing to compare".
    console.error("kritt: docs/bot-skill.md could not be read; GET /api/skill will say it is missing.");
    return { version: "missing", markdown: "# Kritt bot skill\n\nThe guide is not installed on this server.\n", updated_at: bootedAt.toISOString() };
  }
}

/** The line a bot reads in its prompt block. */
export const skillPromptLine = (version: string) => `Kritt skill version ${version}. If yours differs, fetch /api/skill and replace your copy before acting.`;
