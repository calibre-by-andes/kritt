// Pure helpers for the Case page: which tab a URL hash opens, the meeting records and the one merged people list. No DOM, no imports,
// so tests import it in Node.
export const TABS = [["business", "Business case"], ["meetings", "Meetings"], ["people", "People"], ["prep", "Prep"], ["workstreams", "Workstreams"], ["history", "History"],["signals","Signals"]];
export const researchNeedsAttention = (run, seenRunId = "") => run?.state === "awaiting_approval" || (run?.state === "done" && run.id !== seenRunId);
const TAB_KEYS = TABS.map(([k]) => k);
/** The tabs in the order of the work on an account: prepare the meeting, meet, deliver what was agreed, close the case. Every tab sits in one group. */
export const TAB_GROUPS = [["prepare", "Prepare", ["prep", "people","signals"]], ["meet", "Meet", ["meetings"]], ["deliver", "Deliver", ["workstreams", "history"]], ["close", "Close", ["business"]]];
export const groupOf = (tab) => (TAB_GROUPS.find(([, , tabs]) => tabs.includes(tab)) || TAB_GROUPS.find(([g]) => g === "close"))[0];

/** The tab a hash opens. Level anchors (#lv-power) and anything unknown sit in the Business case tab. */
export function tabFromHash(hash) {
  const h = String(hash || "").replace(/^#/, "");
  return TAB_KEYS.includes(h) ? h : "business";
}
export const hashFor = (tab) => `#${TAB_KEYS.includes(tab) ? tab : "business"}`;

/** Lower case, accents and punctuation removed, so "Anna  Berg" and "anna berg" match. */
export const nameKey = (n) => String(n || "").normalize("NFD").replace(/\p{M}+/gu, "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const human = (v) => String(v || "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const uniq = (list) => [...new Set(list.filter(Boolean))];

/**
 * One list of people from three places. Each entry names where it was seen (Business case, Prep, Twenty), so the reader can judge it.
 * bcPeople: business case people. prepPeople: prep case stakeholders. crmPeople: people at the company in Twenty.
 */
export function mergePeople({ bcPeople = [], prepPeople = [], crmPeople = [], attendees = [] } = {}) {
  const out = new Map();
  const slot = (name) => {
    const key = nameKey(name);
    if (!key) return null;
    if (!out.has(key)) out.set(key, { key, name: String(name).trim(), title: "", roles: [], cares: [], objections: [], status: null, layers: [], sources: [], url: "", point_of_contact: false, meetings: 0, notes: [], side: "" });
    return out.get(key);
  };
  for (const p of bcPeople) {
    const e = slot(p.name);
    if (!e) continue;
    e.title = e.title || p.title || "";
    e.roles = uniq([...e.roles, ...(p.roles || [])]);
    e.cares = uniq([...e.cares, p.cares_about]);
    e.status = p.status || e.status;
    e.layers = uniq([...e.layers, ...(p.layers || [])]);
    e.sources = uniq([...e.sources, "Business case"]);
  }
  for (const p of prepPeople) {
    const e = slot(p.name);
    if (!e) continue;
    e.title = e.title || p.role || "";
    e.roles = uniq([...e.roles, ...(p.powers || []).map(human)]);
    e.cares = uniq([...e.cares, ...(p.cares_about || [])]);
    e.objections = uniq([...e.objections, ...(p.objections || [])]);
    e.sources = uniq([...e.sources, "Prep"]);
  }
  // The people listed on a meeting (an invite, a note or by hand): their role is what the seller set, their side is who they are for.
  for (const p of attendees) {
    const e = slot(p.name);
    if (!e) continue;
    e.title = e.title || p.role || "";
    e.side = e.side || (p.side === "unknown" ? "" : p.side);
    e.sources = uniq([...e.sources, "Meeting"]);
  }
  for (const p of crmPeople) {
    const e = slot(p.name);
    if (!e) continue;
    e.title = e.title || p.job_title || "";
    e.url = p.url || e.url;
    e.point_of_contact = e.point_of_contact || Boolean(p.point_of_contact);
    e.meetings = Math.max(e.meetings, p.meetings || 0);
    e.notes = [...e.notes, ...(p.notes || [])];
    e.sources = uniq([...e.sources, "Twenty"]);
  }
  return [...out.values()];
}

/**
 * The meeting records of a deal: every Kritt board linked to it (oldest first, numbered), with what Twenty's timeline knows about it
 * (length, topics covered). Twenty notes stay a separate list. crm may be null when Twenty did not answer.
 */
export function meetingRecords(meetings = [], crm = null) {
  const timeline = crm?.timeline || [];
  const byBoard = new Map(timeline.filter((e) => e.kind === "kritt").map((e) => [e.board_id, e]));
  return meetings.map((m, i) => {
    const t = byBoard.get(m.board_id);
    return { ...m, no: i + 1, length_min: t?.length_min || 0, planned_min: t?.planned_min || 0, topics: (t?.topics_covered || []).map((x) => x.title) };
  });
}
export const crmNotes = (crm) => (crm?.timeline || []).filter((e) => e.kind !== "kritt");

/** Who spoke on a board: the speaker labels the seller set, with their side; else the distinct speaker ids in the transcript. */
export function attendeesOf(bundle) {
  const labelled = (bundle?.sessions || []).flatMap((s) => s.speakers || []).filter((s) => s.label);
  if (labelled.length) return uniq(labelled.map((s) => (s.side ? `${s.label} (${s.side})` : s.label)));
  // A line a person typed is a note, not somebody who spoke.
  return uniq((bundle?.segments || []).filter((g) => g.channel !== "typed").map((g) => g.speaker));
}

/** Share links still in force, as full URLs. Revoked and expired ones are left out. */
export function liveShares(shares = [], origin = "", nowMs = Date.now()) {
  return shares.filter((s) => !s.revoked && !(s.expires_at && Date.parse(s.expires_at) <= nowMs)).map((s) => ({ id: s.id, mode: s.mode, url: `${origin}${s.path}` }));
}

/** The notes of a board, grouped by field title. Internal notes first. Only active items. */
export function notesOf(bundle) {
  const titles = new Map((bundle?.field_meta || []).map((f) => [f.field, f.title]));
  const groups = new Map();
  for (const it of bundle?.items || []) {
    if (it.status !== "active" || !it.text) continue;
    if (!groups.has(it.field)) groups.set(it.field, []);
    groups.get(it.field).push(it.text);
  }
  const keys = [...groups.keys()].sort((a, b) => (a === "internal_notes" ? -1 : b === "internal_notes" ? 1 : 0));
  return keys.map((k) => ({ field: k, title: titles.get(k) || human(k), items: groups.get(k) }));
}
