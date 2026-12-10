/**
 * "Choose your character": who the seller is meeting, picked from the people we know about. The cast is the union of the board's client-side
 * attendees, the named client voices of this meeting's transcript, the deal's business case people and the Twenty people at the deal's company,
 * merged by a loose name key ("Matias" the voice is "Mattias Karimi" the case person). The pick is kept on the meeting row; the brief follows it.
 * The wall: every read uses the meeting row's workspace and the same Twenty and space rules as the brief. Nothing is looked up on the web.
 * Text is never logged.
 */
import type { PersonRow, TwentyClient, Workspace } from "./crm-twenty.ts";
import type { Attendee } from "./case-notes-store.ts";
import type { LiveRow } from "./live-store.ts";
import { transcriptLines } from "./meeting-findings.ts";
import { normalise } from "./person-resolver.ts";
import { readableCompany, readablePeople } from "./space-company.ts";
import { HttpError, type Store, type User } from "./store.ts";

/** Speaker labels that name no one: the same rule as the live screen. */
export const GENERIC_VOICE = /^(client|buyer|other|unknown|spk\d*|speaker\d*)(-\d+)?$/i;
export const CAST_MAX = 24;
export const PICK_MAX = 3;

/** A name made comparable: no accents or case, and doubled letters collapsed, so "Mattias" and "Matias" are one word. */
export const looseKey = (name: string): string =>
  normalise(String(name ?? "")).split(" ").filter(Boolean).map((t) => t.replace(/(.)\1+/g, "$1")).join(" ");

/**
 * The item whose name is the same person as `name`: an equal loose key first, else, for a first name alone, the one item whose first name it is.
 * Two candidates with that first name mean no match (we never guess between people).
 */
export function findLoose<T>(name: string, items: T[], nameOf: (t: T) => string): T | null {
  const n = normalise(String(name ?? ""));
  const k = looseKey(name);
  if (!k) return null;
  // The exact spelling first ("Ane Hansen" is Ane, not Anne), then the loose key, then a first name that only one item has.
  const exact = items.find((t) => normalise(nameOf(t)) === n) ?? items.find((t) => looseKey(nameOf(t)) === k);
  if (exact) return exact;
  if (k.includes(" ")) return null;
  const hits = items.filter((t) => looseKey(nameOf(t)).split(" ")[0] === k);
  return hits.length === 1 ? hits[0] : null;
}

export type Counterpart = { ref: string; name: string };
export type CastSource = "attendee" | "voice" | "case" | "twenty";
export type Candidate = { ref: string; name: string; role: string; org: string; initials: string; sources: CastSource[]; talk: number; picked: boolean };
export type CastView = { owner: boolean; max: number; ended: boolean; cast: Candidate[]; suggest: { voice: string; ref: string; name: string }[] };
/** What the cast is made from: read once per request. */
export type Gathered = { twenty: PersonRow[]; attendees: Attendee[]; voices: Map<string, number>; casePeople: { name: string; title: string }[]; company: string };

type Cand = Candidate & { att: Attendee | null; tw: PersonRow | null; keys: Set<string>; norms: Set<string>; refs: Set<string>; voiceNames: string[]; caseTitle: string; caseOnly: boolean };
const initials = (name: string) => {
  const t = name.trim().split(/\s+/).filter(Boolean);
  return ((t[0]?.[0] ?? "") + (t.length > 1 ? t[t.length - 1][0] : "")).toUpperCase() || "?";
};
const REF_RANK: Record<CastSource, number> = { twenty: 0, attendee: 1, case: 2, voice: 3 };

/** The cast, merged and ordered: picked (in pick order), then those talking, then case people, then the rest. Internal fields stay on the rows. */
export function buildCast(g: Gathered, picks: Counterpart[]): Cand[] {
  const all: Cand[] = [];
  // Two entries that both carry a Twenty id are two CRM contacts, even with one name: they never merge.
  const ok = (c: Cand, tw: PersonRow | null) => !(tw && c.tw && c.tw.id !== tw.id);
  const add = (src: CastSource, ref: string, name: string, role: string, org: string, talk: number, tw: PersonRow | null, att: Attendee | null) => {
    const k = looseKey(name);
    const nn = normalise(name);
    let hit: Cand | null = all.find((c) => c.norms.has(nn) && ok(c, tw)) ?? all.find((c) => c.keys.has(k) && ok(c, tw)) ?? null;
    if (!hit && !k.includes(" ")) {
      // A first name alone, once every full name is in: it joins the one entry with that first name. Two of them ("Erling Berg", "Erling Haaland") and it stays its own tile.
      const c = all.filter((x) => ok(x, tw) && [...x.keys].some((y) => y.split(" ")[0] === k));
      hit = c.length === 1 ? c[0] : null;
    }
    if (!hit) {
      hit = { ref, name, role, org, initials: initials(name), sources: [], talk: 0, picked: false, att: null, tw: null, keys: new Set(), norms: new Set(), refs: new Set(), voiceNames: [], caseTitle: "", caseOnly: false };
      all.push(hit);
    }
    hit.keys.add(k);
    hit.norms.add(nn);
    hit.refs.add(ref);
    if (!hit.sources.includes(src)) hit.sources.push(src);
    hit.talk += talk;
    if (!hit.role) hit.role = role;
    if (!hit.org) hit.org = org;
    if (src === "case" && !hit.caseTitle) hit.caseTitle = role;
    if (tw) hit.tw = tw;
    if (att) hit.att = att;
    if (src === "voice") hit.voiceNames.push(name);
  };
  // Two passes: every full name first, then the first-name-only entries (invite, voice) against the complete set.
  type In = [CastSource, string, string, string, string, number, PersonRow | null, Attendee | null];
  const items: In[] = [
    ...g.twenty.map((p): In => ["twenty", p.id, p.name, p.jobTitle ?? "", g.company, 0, p, null]),
    ...g.attendees.filter((x) => x.side !== "us").map((a): In => ["attendee", `attendee:${a.id}`, a.name, a.role, a.org, 0, null, a]),
    ...g.casePeople.map((p): In => ["case", `case:${normalise(p.name)}`, p.name, p.title, "", 0, null, null]),
    ...[...g.voices].map(([name, n]): In => ["voice", `voice:${normalise(name)}`, name, "", "", n, null, null]),
  ].filter((i) => looseKey(i[2]) && !(i[0] === "voice" && GENERIC_VOICE.test(i[2].trim())));
  for (const pass of [true, false]) for (const i of items) if (looseKey(i[2]).includes(" ") === pass) add(...i);
  for (const c of all) {
    // The ref to show: the Twenty id when matched, else the attendee, case, or voice one.
    const best = [...c.refs].sort((a, b) => REF_RANK[refKind(a)] - REF_RANK[refKind(b)])[0];
    c.ref = best;
    // A Twenty match names the tile; the brief reads that name too.
    if (c.tw) c.name = c.tw.name;
    c.initials = initials(c.name);
    c.sources.sort((a, b) => REF_RANK[a] - REF_RANK[b]);
    c.caseOnly = c.sources.includes("case");
  }
  const idx = (c: Cand) => pickIndex(c, picks);
  for (const c of all) c.picked = idx(c) >= 0;
  return all
    .map((c, i) => ({ c, i }))
    .sort((a, b) => {
      const pa = idx(a.c), pb = idx(b.c);
      if (a.c.picked !== b.c.picked) return a.c.picked ? -1 : 1;
      if (a.c.picked) return pa - pb;
      if ((a.c.talk > 0) !== (b.c.talk > 0)) return a.c.talk > 0 ? -1 : 1;
      if (a.c.talk !== b.c.talk) return b.c.talk - a.c.talk;
      if (a.c.caseOnly !== b.c.caseOnly) return a.c.caseOnly ? -1 : 1;
      return a.i - b.i;
    })
    .map((x) => x.c)
    .slice(0, CAST_MAX);
}
/** Where a candidate sits in the pick list: by ref, else by the loose key of the stored name. -1 when not picked. */
export const pickIndex = (c: { refs: Set<string>; keys: Set<string> }, picks: Counterpart[]) => picks.findIndex((p) => c.refs.has(p.ref) || c.keys.has(looseKey(p.name)));
const refKind = (ref: string): CastSource => (ref.startsWith("attendee:") ? "attendee" : ref.startsWith("case:") ? "case" : ref.startsWith("voice:") ? "voice" : "twenty");

const view = (c: Cand): Candidate => ({ ref: c.ref, name: c.name, role: c.role, org: c.org, initials: c.initials, sources: c.sources, talk: c.talk, picked: c.picked });

type Need = (userId: string, ws: unknown) => { client: TwentyClient; ws: Workspace };

export function createCast(store: Store, need: Need) {
  /** Everything the cast is made from, for this reader and this meeting. A Twenty hiccup or a missing transcript only means fewer people. */
  async function gather(me: User, row: LiveRow, client: TwentyClient): Promise<Gathered> {
    const dc = store.dealCases.forOwner(me.id, row.deal_case_id);
    let twenty: PersonRow[] = [];
    let company = "";
    try {
      if (dc.company_id) {
        twenty = readablePeople(await client.listPeople(dc.company_id), await readableCompany(store, client, me.id, row.workspace, dc.company_id));
        company = (await client.getCompany(dc.company_id)).name;
      }
    } catch {
      /* fewer people */
    }
    const voices = new Map<string, number>();
    try {
      for (const l of transcriptLines(store, me.id, row.board_id)) if (l.side === "client" && l.name?.trim() && !GENERIC_VOICE.test(l.name.trim())) voices.set(l.name.trim(), (voices.get(l.name.trim()) ?? 0) + 1);
    } catch {
      /* no transcript yet */
    }
    const raw = ((store.dealCases.latest(dc.id)?.json as { people?: { name?: unknown; title?: unknown }[] } | undefined)?.people ?? []);
    const casePeople = raw.filter((p) => typeof p.name === "string" && p.name).map((p) => ({ name: String(p.name), title: typeof p.title === "string" ? p.title : "" }));
    return { twenty, attendees: store.caseNotes.forBoard(row.board_id), voices, casePeople, company };
  }

  /** The cast as the screen reads it, from data already gathered. */
  function render(me: User, row: LiveRow, g: Gathered): CastView {
    const cast = buildCast(g, store.live.counterparts(row.id));
    const suggest: CastView["suggest"] = [];
    for (const c of cast) if (!c.picked && c.talk > 0 && suggest.length < PICK_MAX) suggest.push({ voice: c.voiceNames[0] ?? c.name, ref: c.ref, name: c.name });
    return { owner: me.id === row.owner_id, max: PICK_MAX, ended: row.status === "ended", cast: cast.map(view), suggest };
  }
  async function castView(me: User, row: LiveRow): Promise<CastView> {
    const { client } = need(me.id, row.workspace);
    return render(me, row, await gather(me, row, client));
  }

  /** The owner's pick, kept on the meeting (also once it has ended: the record keeps who it was with). Nothing is built here: the brief's key changes, and its next read builds. */
  async function setCounterparts(me: User, row: LiveRow, refs: unknown): Promise<CastView> {
    if (me.id !== row.owner_id) throw new HttpError(403, "Only the owner of the meeting chooses who it is with.");
    if (!Array.isArray(refs) || refs.some((r) => typeof r !== "string")) throw new HttpError(400, "refs is a list of up to 3 references.");
    const want = [...new Set(refs as string[])];
    if (want.length > PICK_MAX) throw new HttpError(400, `Choose at most ${PICK_MAX} people.`);
    const { client } = need(me.id, row.workspace);
    const g = await gather(me, row, client);
    const cast = buildCast(g, []);
    const picks: Counterpart[] = [];
    for (const r of want) {
      const c = cast.find((x) => x.ref === r);
      if (!c) throw new HttpError(400, "That person is not in the cast of this meeting.");
      picks.push({ ref: c.ref, name: c.name });
    }
    store.live.setCounterparts(row.id, picks);
    return render(me, row, g);
  }

  return { gather, castView, setCounterparts };
}
export type MeetingCast = ReturnType<typeof createCast>;
