import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type FixtureLine = {
  start_ms: number;
  end_ms: number;
  speaker: string;
  text: string;
  stt_confidence: number;
};

export type Fixture = {
  id: string;
  lang: string;
  title: string;
  lines: FixtureLine[];
};

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

export function fixtureDir(): string {
  return DIR;
}

export function listFixtures(): Fixture[] {
  return readdirSync(DIR)
    .filter((name) => name.endsWith(".txt"))
    .sort()
    .map((name) => parseFixture(readFileSync(path.join(DIR, name), "utf8")));
}

export function loadFixture(id: string): Fixture {
  const found = listFixtures().find((fixture) => fixture.id === id);
  if (!found) throw new Error(`unknown fixture ${id}`);
  return found;
}

export function fixtureIdForFilename(filename: string): string {
  const name = filename.toLowerCase();
  if (name.includes("verksted")) return "verksted";
  if (name.includes("studio") || name.includes("english")) return "studio";
  return "atelier";
}

export function parseFixture(source: string): Fixture {
  let id = "fixture";
  let lang = "nb";
  let title = "Role-play";
  const lines: FixtureLine[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) {
      const idMatch = line.match(/^#\s*id:\s*(.+)$/i);
      const langMatch = line.match(/^#\s*lang:\s*(.+)$/i);
      const titleMatch = line.match(/^#\s*title:\s*(.+)$/i);
      if (idMatch) id = idMatch[1].trim();
      if (langMatch) lang = langMatch[1].trim();
      if (titleMatch) title = titleMatch[1].trim();
      continue;
    }
    const match = line.match(/^\[(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)(?:\s+c=(\d+(?:\.\d+)?))?\]\s+([^:]+):\s*(.+)$/);
    if (!match) continue;
    lines.push({
      start_ms: Math.round(Number(match[1]) * 1000),
      end_ms: Math.round(Number(match[2]) * 1000),
      stt_confidence: match[3] ? Number(match[3]) : 0.92,
      speaker: match[4].trim(),
      text: match[5].trim(),
    });
  }
  return { id, lang, title, lines };
}
