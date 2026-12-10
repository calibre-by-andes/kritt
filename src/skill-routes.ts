// GET /api/skill: the bot guide as markdown, for any signed-in user or bot token. Version in X-Kritt-Skill-Version and the ETag.
// ?format=json returns {version, updated_at, markdown}. A matching If-None-Match gets a 304.
import type http from "node:http";
import type { Skill } from "./skill.ts";
import type { User } from "./store.ts";

type Fn = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: Record<string, string>, user: User | null) => Promise<void>;

export function createSkillRoutes(deps: { skill: Skill }) {
  const { skill } = deps;
  const etag = `"${skill.version}"`;

  function mount(h: {
    on: (method: string, pattern: string, fn: Fn) => void;
    requireUser: (user: User | null) => User;
    send: (res: http.ServerResponse, status: number, body: unknown) => void;
  }) {
    h.on("GET", "/api/skill", async (req, res, url, _p, user) => {
      h.requireUser(user);
      res.setHeader("x-kritt-skill-version", skill.version);
      res.setHeader("etag", etag);
      res.setHeader("cache-control", "private, no-cache");
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304);
        res.end();
        return;
      }
      if (url.searchParams.get("format") === "json") {
        h.send(res, 200, { version: skill.version, updated_at: skill.updated_at, markdown: skill.markdown });
        return;
      }
      res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
      res.end(skill.markdown);
    });
  }

  return { mount };
}
