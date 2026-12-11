// Outbound HTTP helpers for the Salesforce connector: a short timeout, no redirects, bounded bodies, and faults that carry a code and never a body.
export type Fetch = typeof fetch;

export class Fault extends Error {
  constructor(public readonly code: string, public readonly status: number = 502) {
    super(code);
    this.name = "SalesforceFault";
  }
}

export async function request(fetcher: Fetch, url: URL, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(7000) });
  } catch {
    throw new Fault("upstream_unavailable");
  }
}

export async function readJson(r: Response, max = 256 * 1024): Promise<unknown> {
  if (!r.body) throw new Fault("upstream_invalid");
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const x = await reader.read();
      if (x.done) break;
      size += x.value.length;
      if (size > max) throw new Error("too large");
      chunks.push(x.value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
  } catch {
    void reader.cancel().catch(() => {});
    throw new Fault("upstream_invalid");
  }
}

export const discard = (r: Response) => {
  void r.body?.cancel().catch(() => {});
};
