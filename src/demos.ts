// Guided demos: the public, read-only side. A demo is a folder under demos/ that holds audio.mp3 and a recorded
// timeline.json (see scripts/record-demo.ts). This module never touches the database, user data or any AI or speech service.
// Ids come from a folder scan at start, so a request can only name a folder that was found then. Request text is never
// joined into a path: files are looked up by exact id and a fixed file name.
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import type http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream";

export type DemoEntry = {
  id: string;
  dir: string;
  title: string;
  industry: string;
  lang: string;
  duration_s: number;
  captions: boolean;
  /** False when audio.mp3 is not in the folder yet. The screen still replays from the timeline. */
  audio: boolean;
};

/** The only files a demo serves. meta.json, scripts, prep notes and QA files stay private. */
export const DEMO_FILES: Record<string, string> = {
  "audio.mp3": "audio/mpeg",
  "timeline.json": "application/json; charset=utf-8",
  "captions.json": "application/json; charset=utf-8",
};

const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Folders with a readable timeline.json. audio.mp3 is optional: without it the demo is listed and the screen still replays. Built once at start. */
export function scanDemos(root: string): Map<string, DemoEntry> {
  const out = new Map<string, DemoEntry>();
  if (!existsSync(root)) return out;
  for (const name of readdirSync(root).sort()) {
    if (!ID.test(name)) continue;
    const dir = path.join(root, name);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const timeline = readJson(path.join(dir, "timeline.json"));
    if (!timeline || !Array.isArray(timeline.events)) continue;
    let audio = false;
    try {
      audio = statSync(path.join(dir, "audio.mp3")).isFile();
    } catch {
      audio = false;
    }
    out.set(name, {
      id: name,
      dir,
      title: String(timeline.title ?? name),
      industry: String(timeline.industry ?? ""),
      lang: String(timeline.lang_label ?? timeline.lang ?? ""),
      duration_s: Math.round(Number(timeline.duration_ms ?? 0) / 1000),
      captions: existsSync(path.join(dir, "captions.json")),
      audio,
    });
  }
  return out;
}

/** What the list page may show. No paths. */
export function demoIndex(demos: Map<string, DemoEntry>) {
  return { demos: [...demos.values()].map(({ id, title, industry, lang, duration_s, audio }) => ({ id, title, industry, lang, duration_s, audio })) };
}

const BASE_HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

function json(res: http.ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(status, { ...BASE_HEADERS, "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(data), "cache-control": "no-store" });
  res.end(data);
}

/**
 * Serve one allowed file of one allowed demo, with Range support so the audio can seek.
 * `entry` comes from the scan; `file` must be a key of DEMO_FILES.
 */
export function serveDemoFile(req: http.IncomingMessage, res: http.ServerResponse, entry: DemoEntry, file: string) {
  const type = DEMO_FILES[file];
  const full = path.join(entry.dir, file);
  if (!type || !existsSync(full)) return json(res, 404, { error: "Not found" });
  const size = statSync(full).size;
  const headers: Record<string, string | number> = {
    ...BASE_HEADERS,
    "content-type": type,
    "cache-control": "public, max-age=3600",
    "accept-ranges": "bytes",
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? "").trim());
  let start = 0;
  let end = size - 1;
  let status = 200;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else {
      start = Math.max(0, size - Number(range[2]));
    }
    if (!(start <= end) || start >= size) {
      res.writeHead(416, { ...headers, "content-range": `bytes */${size}` });
      res.end();
      return;
    }
    status = 206;
    headers["content-range"] = `bytes ${start}-${end}/${size}`;
  }
  headers["content-length"] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === "HEAD") return void res.end();
  // pipeline destroys the file stream when the client goes away and swallows the stream errors.
  pipeline(createReadStream(full, { start, end }), res, () => {});
}

/**
 * Route a request under /demo or /api/demo. Returns true when it answered. GET and HEAD only.
 * `page` is the path of the player page. Nothing here reads a cookie, a session or the database.
 */
export function handleDemo(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, demos: Map<string, DemoEntry>, page: string, stream: (res: http.ServerResponse, file: string) => void): boolean {
  const isApi = pathname === "/api/demo";
  if (!isApi && pathname !== "/demo" && !pathname.startsWith("/demo/")) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    json(res, 405, { error: "Read-only" });
    return true;
  }
  if (isApi) {
    json(res, 200, demoIndex(demos));
    return true;
  }
  const parts = pathname.split("/").filter((p) => p !== "").slice(1); // after "demo"; a trailing slash is fine
  if (parts.length === 0) {
    stream(res, page);
    return true;
  }
  const entry = demos.get(parts[0]);
  if (!entry || parts.length > 2) {
    json(res, 404, { error: "Not found" });
    return true;
  }
  if (parts.length === 1) {
    stream(res, page);
    return true;
  }
  if (!Object.hasOwn(DEMO_FILES, parts[1])) {
    json(res, 404, { error: "Not found" });
    return true;
  }
  serveDemoFile(req, res, entry, parts[1]);
  return true;
}
