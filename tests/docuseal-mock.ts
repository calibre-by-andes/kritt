// A stand-in DocuSeal server built from the shapes in DocuSeal's documentation (POST /submissions, GET /submissions/{id}, DELETE /submissions/{id}, the
// file URLs in documents[] and audit_log_url). File links name the mock's own origin (a test can replace them with behaviour.link). The API is served under /api.
import { createHash, createHmac } from "node:crypto";
import http from "node:http";
import type net from "node:net";

export const MOCK_KEY = "mock-api-key-0123456789";
export const MOCK_SECRET = "whsec_mocksecret0123456789";
export const SIGNED_PDF = Buffer.from("%PDF-1.4\n% signed copy of the contract\n%%EOF\n");
export const AUDIT_PDF = Buffer.from("%PDF-1.4\n% audit log of the contract\n%%EOF\n");

type Submitter = { external_id?: string; id: number; email: string; name: string; role: string; status: string; completed_at: string | null; values?: Record<string, string> };
export type MockSubmission = { raw?: string; id: number; template_id: number; status: "pending" | "completed" | "declined" | "expired"; archived: boolean; submitters: Submitter[]; body: Record<string, any> };

export async function startDocusealMock() {
  const subs = new Map<number, MockSubmission>();
  const log: { method: string; path: string; token: string | undefined }[] = [];
  let next = 100;
  let nextSubmitter = 500;
  const counts = { created: 0, downloads: 0, deletes: 0 };
  const files: { path: string; token: string | undefined }[] = [];
  const behaviour = { failLookup: false, loseNext: false, failNext500: false, completeOnDelete: false, emptyDoc: false, delay: 0, notPdf: false, docs: 1, combined: false, link: null as string | null };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => setTimeout(() => {
      const url = new URL(req.url || "/", "http://x");
      const self = `http://${req.headers.host}`;
      const isApi = url.pathname.startsWith("/api/");
      if (isApi) url.pathname = url.pathname.slice(4);
      const token = req.headers["x-auth-token"] as string | undefined;
      log.push({ method: req.method || "", path: url.pathname, token });
      const json = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
      if (isApi && token !== MOCK_KEY) return json(401, { error: "Not authenticated" });
      if (!isApi && !url.pathname.startsWith("/file/")) return json(404, { error: "Not found" });
      if (isApi && /^\/templates\/\d+$/.test(url.pathname)) return json(200, { id: Number(url.pathname.slice(11)), name: "Template", updated_at: "2026-11-20T10:00:00Z" });
      if (req.method === "POST" && url.pathname === "/submissions") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const id = next++;
        const submitters: Submitter[] = (body.submitters as any[]).map((s) => ({ id: nextSubmitter++, email: s.email, name: s.name, role: s.role, status: "sent", completed_at: null, values: s.values, external_id: s.external_id }));
        subs.set(id, { id, template_id: body.template_id, status: "pending", archived: false, submitters, body });
        counts.created++;
        if (behaviour.loseNext) { behaviour.loseNext = false; req.socket.destroy(); return; }
        if (behaviour.failNext500) { behaviour.failNext500 = false; return json(500, { error: "boom" }); }
        return json(201, submitters.map((s) => ({ id: s.id, submission_id: id, slug: `slug${s.id}`, embed_src: `https://docuseal.example.invalid/s/slug${s.id}`, status: "sent", name: s.name, email: s.email, role: s.role })));
      }
      if (req.method === "GET" && url.pathname === "/submitters") {
        if (behaviour.failLookup) return json(500, { error: "boom" });
        const ext = url.searchParams.get("external_id");
        const data = [...subs.values()].flatMap((x) => x.submitters.filter((y) => ext && y.external_id === ext).map((y) => ({ id: y.id, submission_id: x.id, external_id: y.external_id, email: y.email, role: y.role })));
        return json(200, { data, pagination: { count: data.length } });
      }
      const m = /^\/submissions\/(\d+)$/.exec(url.pathname);
      if (m && req.method === "GET") {
        const s = subs.get(Number(m[1]));
        if (!s || (s.archived && s.status !== "completed")) return json(404, { error: "Not found" });
        if (Number(m[1]) === 777) { res.writeHead(302, { location: "https://elsewhere.example.invalid/x" }); return res.end(); }
        const done = s.status === "completed";
        return json(200, {
          id: s.id, status: s.raw ?? s.status, archived_at: s.archived ? "2026-11-26T10:00:00Z" : null,
          audit_log_url: done ? (behaviour.link ?? `${self}/file/aaa${s.id}/audit.pdf`) : null,
          combined_document_url: done && behaviour.combined ? `${self}/file/ccc${s.id}/signed.pdf` : null,
          submitters: s.submitters.map((x) => ({ id: x.id, status: x.status, completed_at: x.completed_at, email: x.email, role: x.role })),
          documents: done ? Array.from({ length: behaviour.docs }, (_x, i) => ({ name: `contract-${i + 1}`, url: behaviour.emptyDoc && i === 1 ? "" : i === 0 && behaviour.link ? behaviour.link : `${self}/file/b${i}b${s.id}/signed.pdf` })) : [],
        });
      }
      if (m && req.method === "DELETE") {
        const s = subs.get(Number(m[1]));
        if (!s) return json(404, { error: "Not found" });
        s.archived = true;
        counts.deletes++;
        if (behaviour.completeOnDelete) { behaviour.completeOnDelete = false; s.status = "completed"; for (const x of s.submitters) { x.status = "completed"; x.completed_at = "2026-11-26T12:00:00.000Z"; } }
        return json(200, { id: s.id, archived_at: "2026-11-26T10:00:00Z" });
      }
      const f = /^\/file\/[a-z0-9]+\/(signed|audit)\.pdf$/.exec(url.pathname);
      if (f) files.push({ path: url.pathname, token });
      if (f && req.method === "GET") {
        counts.downloads++;
        res.writeHead(200, { "content-type": "application/pdf" });
        return res.end(behaviour.notPdf ? Buffer.from("<html>not a pdf</html>") : f[1] === "signed" ? (/\/b[1-9]b/.test(url.pathname) ? Buffer.from(`%PDF-1.4\n% second document ${url.pathname}\n%%EOF\n`) : SIGNED_PDF) : AUDIT_PDF);
      }
      json(404, { error: "Not found" });
    }, req.method === "POST" && behaviour.delay ? behaviour.delay : 0));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    subs, log, counts, behaviour, files,
    latest: () => [...subs.values()].at(-1)!,
    open: (id: number) => { for (const s of subs.get(id)!.submitters) s.status = "opened"; },
    complete: (id: number) => { const s = subs.get(id)!; s.status = "completed"; for (const x of s.submitters) { x.status = "completed"; x.completed_at = "2026-11-26T12:00:00.000Z"; } },
    decline: (id: number) => { const s = subs.get(id)!; s.status = "declined"; s.submitters[0].status = "declined"; },
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

/** The headers DocuSeal sends: the HMAC scheme ("[timestamp].[signature]" over "[timestamp].[raw body]") or the secret key-value header. */
export function signedHeaders(raw: string, opts: { secret?: string; ts?: number; mode?: "hmac" | "header" | "none"; header?: string } = {}): Record<string, string> {
  const mode = opts.mode ?? "hmac";
  const secret = opts.secret ?? MOCK_SECRET;
  if (mode === "none") return {};
  if (mode === "header") return { [opts.header ?? "X-Docuseal-Secret"]: secret };
  const ts = opts.ts ?? Math.floor(Date.now() / 1000);
  return { "X-Docuseal-Signature": `${ts}.${createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex")}` };
}
export const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
