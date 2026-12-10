// Shared world for the workspace wall tests: one owner with three bots (A summit only, B harbor only, C both), a second owner with one
// summit bot, two Twenty stubs for the deals, and a Twenty people stand-in. Every step is logged through the real /mcp surface with real
// bot tokens. Names, summaries and sources carry a marker per workspace (GSUM / g-zebra, ASUM / a-walrus) so a test can prove that
// none of one workspace's strings reaches a bot of the other. Synthetic data only.
import { randomUUID } from "node:crypto";
import { setup } from "./bot-fixture.ts";
import { person, spy } from "./pages-fixture.ts";

export type Json = Record<string, any>;
export const SERVICE = "svc-" + "w".repeat(40);
export const NOW = Date.parse("2026-11-21T10:00:00Z");
export const SHARED = "Test Person Shared";
export const TYPED = "Typed Samename Person";
export const G = { who: "Vexmarl Dunthorpe", org: "Gartco Test AS", deal: "Gartco renewal test", marks: ["GSUM", "g-zebra", "Vexmarl", "Gartco"] };
export const AN = { who: "Quellibrand Ostrovane", org: "Harborco Test AS", deal: "Harborco pilot test", marks: ["ASUM", "a-walrus", "Quellibrand", "Harborco"] };

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const LANE = { purpose: "Keeps the case log", why: "Every step of a case is written down", allowed_actions: ["create_deal", "add_postit", "upload_prep", "report_activity"], routines: [{ id: "mail", kind: "first_touch", label: "First-touch emails", target: 5, days: ALL_DAYS }] };
const TYPE: Record<string, string> = { email: "email_sent", call: "call" };
const day = (d: string) => `${d}T09:00:00.000Z`;

export async function world(extra: { clock?: () => number } = {}) {
  const clock = extra.clock ?? (() => NOW);
  const gOnly = person(G.who, "Head of operations");
  const gShared = person(SHARED, "Buyer");
  const aOnly = person(AN.who, "Founder");
  const aShared = person(SHARED, "Engineer");
  const aHappy = person("Happy Harborperson", "Adviser");
  const dir: Record<string, { deals: Record<string, { name: string; pointOfContactId: string | null }>; companies: Record<string, string> }> = { summit: { deals: {}, companies: {} }, harbor: { deals: {}, companies: {} } };
  const src = spy({ summit: [gOnly, gShared], harbor: [aOnly, aShared, aHappy] }, dir);
  const t = await setup({ mcp: true, now: clock, env: { KRITT_SERVICE_TOKEN: SERVICE, KRITT_SERVICE_OWNER: "owner@example.com" }, overrides: { personSources: src, reconcile: { sources: src, now: clock } } });
  const { call, store, base } = t;
  const owner = await t.signUp("owner@example.com");
  const other = await t.signUp("other@example.com");
  const ownerId = store.userByEmail("owner@example.com")!.id;
  const otherId = store.userByEmail("other@example.com")!.id;
  const A = await t.makeBot(owner, "Summit Scribe");
  const B = await t.makeBot(owner, "Harbor Scribe");
  const C = await t.makeBot(owner, "Both Scribe");
  const O = await t.makeBot(other, "Other Summit Scribe");
  for (const [cookie, bot, workspaces] of [[owner, A, ["summit"]], [owner, B, ["harbor"]], [owner, C, ["harbor", "summit"]], [other, O, ["summit"]]] as const) {
    const r = await call(cookie, `/api/bots/${bot.id}/lane`, "PUT", { lane: { ...LANE, workspaces } });
    if (r.status !== 200) throw new Error(`lane ${bot.name}: ${r.status}`);
  }

  let rpcId = 1;
  async function tool(token: string, name: string, args: Json = {}) {
    const send = () => fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }) });
    const res = await send().catch(() => send());
    const json = JSON.parse(await res.text()) as Json;
    const result = json.result ?? {};
    const body = result.content?.[1]?.text;
    return { status: res.status, isError: Boolean(result.isError) || Boolean(json.error), text: (result.content?.[0]?.text ?? json.error?.message ?? "") as string, data: body ? (JSON.parse(body) as Json) : null };
  }
  /** One step of a case through report_activity: a deal (or a prep case) and an event. */
  const log = (token: string, on: { deal?: string; case?: string; ws?: string }, kind: string, ev: Json, at?: string) =>
    tool(token, "report_activity", { type: TYPE[kind] ?? "other", ...(on.deal ? { deal_id: on.deal } : {}), ...(on.case ? { case_id: on.case } : {}), ...(on.ws ? { workspace: on.ws } : {}), ...(at ? { occurred_at: day(at) } : {}), event: { kind, ...ev } });
  const lookup = (token: string, query: string, args: Json = {}) => tool(token, "lookup_person", { query, ...args });
  const casePage = (token: string, args: Json) => tool(token, "case_page", args);

  const shared = (name: string) => {
    const id = randomUUID();
    for (const stub of [t.summit, t.harbor]) stub.data.opportunities.push({ id, name, stage: "NEW", amount: { amountMicros: null, currencyCode: null }, closeDate: null, companyId: null, pointOfContactId: null, ownerId: null });
    return id;
  };
  const GD = t.addDeal("summit", G.deal);
  const AD = t.addDeal("harbor", AN.deal);
  const GD_STALE = t.addDeal("summit", "Gartco stale deal");
  const AD_STALE = t.addDeal("harbor", "Harborco stale deal");
  const SD = shared("Shared test deal");
  const SD2 = shared("Shared stale deal");
  dir.summit.deals[GD] = { name: G.deal, pointOfContactId: gOnly.id };
  dir.harbor.deals[AD] = { name: AN.deal, pointOfContactId: aOnly.id };
  const prepG = store.cases.create(ownerId, { workspace: "summit", company_id: null, opportunity_id: null, title: "Gartco prep", company_name: G.org, language: "en" });
  const prepA = store.cases.create(ownerId, { workspace: "harbor", company_id: null, opportunity_id: null, title: "Harborco prep", company_name: AN.org, language: "en" });
  store.bots.setOwner("deal", `summit:${GD_STALE}`, A.id, ownerId);
  store.bots.setOwner("deal", `harbor:${AD_STALE}`, B.id, ownerId);
  store.bots.setOwner("deal", `summit:${SD2}`, C.id, ownerId);
  store.bots.setOwner("deal", `harbor:${SD2}`, C.id, ownerId);

  const ev = (mark: string, n: number, who: { twenty_id: string | null; name_as_typed: string }[], summary: string, extraEv: Json = {}) => ({ people: who, summary: `${mark.toUpperCase().startsWith("G") ? "GSUM" : "ASUM"} ${summary}`, source: `https://example.com/${mark}/${n}`, ...extraEv });
  const gp = (p: { id: string; name: string }) => ({ twenty_id: p.id, name_as_typed: p.name });
  const out: Record<string, Json> = {};
  const seed = async (key: string, token: string, on: Parameters<typeof log>[1], kind: string, e: Json, at?: string) => {
    const r = await log(token, on, kind, e, at);
    if (r.isError) throw new Error(`seed ${key}: ${r.text}`);
    out[key] = r.data!.event;
  };
  await seed("g1", A.token, { deal: GD }, "email", ev("g-zebra", 1, [gp(gOnly)], "zebra follow-up"), "2026-11-10");
  await seed("g2", A.token, { deal: GD }, "call", ev("g-zebra", 2, [gp(gShared)], "zebra shared call"), "2026-11-12");
  await seed("g3", A.token, { deal: GD }, "caution", ev("g-zebra", 3, [gp(gShared)], "zebra commercial hold", { expires_at: "2026-12-31", caution_owner: "Test Lead" }), "2026-11-13");
  await seed("g4", A.token, { deal: GD }, "meeting", ev("g-zebra", 4, [{ twenty_id: null, name_as_typed: TYPED }], "zebra typed step"), "2026-11-14");
  await seed("a1", B.token, { deal: AD }, "email", ev("a-walrus", 1, [gp(aOnly)], "walrus follow-up"), "2026-11-10");
  await seed("a2", B.token, { deal: AD }, "call", ev("a-walrus", 2, [gp(aShared)], "walrus shared call"), "2026-11-12");
  await seed("a3", B.token, { deal: AD }, "caution", ev("a-walrus", 3, [gp(aOnly)], "walrus ember hold", { expires_at: "2026-12-31", caution_owner: "Test Lead" }), "2026-11-13");
  await seed("a4", B.token, { deal: AD }, "meeting", ev("a-walrus", 4, [{ twenty_id: null, name_as_typed: TYPED }], "walrus typed step"), "2026-11-14");

  const count = (sql: string, ...a: unknown[]) => Number((store.prepare(sql).get(...(a as never[])) as { n: number }).n);
  /** The three tables a refused write must leave alone. */
  const written = () => JSON.stringify([count("SELECT COUNT(*) AS n FROM case_events"), count("SELECT COUNT(*) AS n FROM bot_activity"), count("SELECT COUNT(*) AS n FROM change_log"), count("SELECT COUNT(*) AS n FROM derived_pages")]);
  const eventsIn = (ws: string, who = ownerId) => store.caseEvents.forWorkspace(who, ws);
  const text = (r: { text: string; data: Json | null }) => `${r.text}\n${JSON.stringify(r.data)}`;
  /** Fails when any of the marks (or ids) shows in the text. */
  const without = (what: string, body: string, marks: string[]) => { for (const m of marks) if (body.includes(m)) throw new Error(`${what} must not contain "${m}"`); };
  const ids = { GD, AD, GD_STALE, AD_STALE, SD, SD2, prepG: prepG.id, prepA: prepA.id, gOnly: gOnly.id, gShared: gShared.id, aOnly: aOnly.id, aShared: aShared.id, aHappy: aHappy.id };
  const svc = (path: string, method = "GET", body?: unknown) => call(SERVICE, path, method, body);
  return { t, call, store, base, owner, other, ownerId, otherId, A, B, C, O, tool, log, lookup, casePage, ev, gp, out, ids, count, written, eventsIn, text, without, svc, dir, src, gOnly, gShared, aOnly, aShared, aHappy, G, AN };
}
