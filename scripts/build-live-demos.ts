// Write the four live-screen demos into demos/<id>/. No model calls and no speech calls.
//   npx tsx scripts/build-live-demos.ts
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildLiveDemos } from "./live-demo-scenes.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "demos");

for (const demo of buildLiveDemos()) {
  const dir = path.join(root, demo.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "meta.json"), JSON.stringify(demo.meta, null, 2) + "\n");
  writeFileSync(path.join(dir, "script.txt"), demo.script);
  writeFileSync(path.join(dir, "prep.md"), demo.prep);
  writeFileSync(path.join(dir, "timeline.json"), JSON.stringify(demo.timeline, null, 2) + "\n");
  writeFileSync(path.join(dir, "captions.json"), JSON.stringify(demo.captions, null, 2) + "\n");
  console.error(`wrote ${demo.id}: ${demo.timeline.events.length} events, ${Math.round(demo.timeline.duration_ms / 1000)}s`);
}
