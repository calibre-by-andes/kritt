/**
 * The seller mandate. A workspace has one floor every bot inherits: what the owner wants (intent), what is out (no rules), what ends a
 * deal (walk away), what only the owner decides (needs the owner) and named stops (do not contact). Each bot has a lane on top: its
 * purpose, the actions it may take, its own yes and no rules, tender criteria, caps and routines. A lane can only narrow the floor.
 * This file is pure: validation at the boundary, the check that turns a proposed action into go, no go, prepare only or needs
 * the owner, the prompt block a bot reads at the start of a run, and the Oslo working-day calendar. No database, no clock of its own.
 */
import { HttpError } from "./store.ts";
import { WORKSPACES } from "./workspaces.ts";

export const NO_KINDS = ["country", "sector", "buyer_type", "organisation", "offering", "size_band"] as const;
export type NoKind = (typeof NO_KINDS)[number];
export const NEEDS_KINDS = ["price", "commitment", "lift_decline", "norway", "won_lost", "tender_submission","research_spend"] as const;
export type NeedsKind = (typeof NEEDS_KINDS)[number];
export const LANE_ACTIONS = ["create_deal", "add_postit", "upload_prep", "move_stage", "report_activity", "add_case_note", "propose_workstream","request_research"] as const;
export type LaneAction = (typeof LANE_ACTIONS)[number];
/** What a bot may ask to check: its lane actions, plus an outward message and a tender submission (never allowed to go). */
export type CheckAction = LaneAction | "contact" | "submit_tender";
export const CHECK_ACTIONS: readonly string[] = [...LANE_ACTIONS, "contact", "submit_tender"];
export const LANE_STAGES = ["NEW", "SCREENING", "MEETING", "PROPOSAL", "CUSTOMER"] as const;
/** Routines the bot does inside Kritt, which Kritt can count itself. */
export const OBSERVED_ROUTINES = ["deals_created", "stage_moves", "postits_added", "prep_uploaded"] as const;
/** Routines done elsewhere (mail, portals), which the bot reports with references. */
export const REPORTED_ROUTINES = ["first_touch", "follow_up", "tender_scan", "research", "other"] as const;
export const ROUTINE_KINDS: readonly string[] = [...OBSERVED_ROUTINES, ...REPORTED_ROUTINES];
export const OUTCOME_KINDS = ["reply", "meeting_booked"] as const;

export const NEEDS_LABEL: Record<NeedsKind, string> = {
  price: "A price or fee",
  commitment: "A commitment",
  lift_decline: "Lifting a decline",
  norway: "Norway",
  won_lost: "Won or lost",
  tender_submission: "Submitting a tender",
  research_spend:"Research spend",
};
export const LIMITS = { intent: 5, rules: 40, list: 20, short: 200, mid: 400, routines: 15, name: 120 } as const;

export type Rule = { text: string; reason: string };
export type NoRule = { kind: NoKind; value: string; reason: string };
export type YesRule = { kind: NoKind; values: string[] };
export type Stop = { name: string; until: string | null; reason: string };
export type Floor = { intent: { line: string; example: string }[]; no: NoRule[]; walk_away: Rule[]; needs_owner: NeedsKind[]; do_not_contact: Stop[];allow_research_spend?:boolean };
export type Routine = { id: string; kind: string; label: string; target: number; period: "day" | "week"; days: number[]; cap: number | null };
export type Lane = {
  /** The workspaces this bot works in. Empty means every workspace that is switched on. */
  workspaces: string[];
  /** Optional. A lane bound to a space reads and writes only inside it (and only in that space's workspace). Absent or null: bound to the workspaces only. */
  space_id?: string | null;
  purpose: string;
  why: string;
  allowed_actions: LaneAction[];
  max_stage: string | null;
  no: NoRule[];
  yes: YesRule[];
  walk_away: Rule[];
  needs_owner: NeedsKind[];
  tender: { criteria: string[]; max_value: number | null };
  caps: { deals_per_day: number | null };
  routines: Routine[];
};

export const emptyFloor = (): Floor => ({ intent: [], no: [], walk_away: [], needs_owner: [...NEEDS_KINDS], do_not_contact: [] });
/** Kinds no floor can drop: a bot never submits a tender, and closing a deal is always for the owner. */
export const FORCED_NEEDS: readonly NeedsKind[] = ["tender_submission", "won_lost"];
export const emptyLane = (): Lane => ({ workspaces: [], purpose: "", why: "", allowed_actions: [], max_stage: null, no: [], yes: [], walk_away: [], needs_owner: [], tender: { criteria: [], max_value: null }, caps: { deals_per_day: null }, routines: [] });

const bad = (msg: string): never => {
  throw new HttpError(400, msg);
};
const obj = (v: unknown, where: string): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(`${where} must be an object.`));
const arr = (v: unknown, where: string, max: number): unknown[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return bad(`${where} must be a list.`);
  if (v.length > max) return bad(`${where} holds at most ${max} entries.`);
  return v;
};
const str = (v: unknown, where: string, max: number): string => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") return bad(`${where} must be text.`);
  const t = v.replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
  return t.length > max ? bad(`${where} is longer than ${max} characters.`) : t;
};
const only = (o: Record<string, unknown>, allowed: string[], where: string) => {
  const extra = Object.keys(o).filter((k) => !allowed.includes(k));
  if (extra.length) bad(`${where} has no field ${extra[0]}. A lane can only narrow the floor, so there is nothing to override.`);
};
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const pick = <T extends string>(v: unknown, allowed: readonly T[], where: string): T => (typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : bad(`${where} must be one of: ${allowed.join(", ")}.`));
const picks = <T extends string>(v: unknown, allowed: readonly T[], where: string): T[] => [...new Set(arr(v, where, allowed.length).map((x) => pick(x, allowed, where)))];

const noRules = (v: unknown, where: string): NoRule[] =>
  arr(v, where, LIMITS.rules).map((x, i) => {
    const e = obj(x, `${where} ${i + 1}`);
    const value = str(e.value, `${where} ${i + 1} value`, LIMITS.short);
    if (!value) bad(`${where} ${i + 1} needs a value.`);
    return { kind: pick(e.kind, NO_KINDS, `${where} ${i + 1} kind`), value, reason: str(e.reason, `${where} ${i + 1} reason`, LIMITS.mid) };
  });
const rules = (v: unknown, where: string): Rule[] =>
  arr(v, where, LIMITS.rules)
    .map((x, i) => {
      const e = typeof x === "string" ? { text: x } : obj(x, `${where} ${i + 1}`);
      return { text: str(e.text, `${where} ${i + 1}`, LIMITS.mid), reason: str(e.reason, `${where} ${i + 1} reason`, LIMITS.mid) };
    })
    .filter((r) => r.text);

/** The floor a caller sent, checked and cleaned. Rejects with 400 on a wrong type or a limit; never silently cuts. Submitting a tender and closing a deal are always for the owner. */
export function validateFloor(raw: unknown): Floor {
  const o = obj(raw, "The mandate");
  only(o, ["intent", "no", "walk_away", "needs_owner", "do_not_contact","allow_research_spend"], "The mandate");
  if(o.allow_research_spend!==undefined && typeof o.allow_research_spend!=="boolean")bad("Research approval setting must be a boolean.");
  const intent = arr(o.intent, "intent", LIMITS.intent)
    .map((x, i) => {
      const e = typeof x === "string" ? { line: x } : obj(x, `Intent ${i + 1}`);
      return { line: str(e.line, `Intent ${i + 1}`, LIMITS.mid), example: str(e.example, `Intent ${i + 1} example`, LIMITS.mid) };
    })
    .filter((l) => l.line);
  const stops = arr(o.do_not_contact, "do_not_contact", LIMITS.rules)
    .map((x, i): Stop => {
      const e = obj(x, `Stop ${i + 1}`);
      const until = str(e.until, `Stop ${i + 1} until`, 10);
      if (until && !isDay(until)) bad(`Stop ${i + 1}: until must be a real day, YYYY-MM-DD, or empty for no end.`);
      return { name: str(e.name, `Stop ${i + 1} name`, LIMITS.name), until: until || null, reason: str(e.reason, `Stop ${i + 1} reason`, LIMITS.mid) };
    })
    .filter((s) => s.name);
  const needs = picks(o.needs_owner, NEEDS_KINDS, "needs_owner");
  for (const k of FORCED_NEEDS) if (!needs.includes(k)) needs.push(k);
  return { intent, no: noRules(o.no, "no"), walk_away: rules(o.walk_away, "walk_away"), needs_owner: needs, do_not_contact: stops,
    ...(o.allow_research_spend===true&&!needs.includes("research_spend")?{allow_research_spend:true}:{}) };
}

const same = (a: string, b: string) => norm(a) === norm(b);

/** The lane a caller sent, checked and cleaned, and refused when it would loosen a floor: a yes rule may not allow what a floor no rule forbids. */
export function validateLane(raw: unknown, floors: Floor[] = []): Lane {
  const o = obj(raw, "The lane");
  only(o, ["workspaces", "space_id", "purpose", "why", "allowed_actions", "max_stage", "no", "yes", "walk_away", "needs_owner", "tender", "caps", "routines"], "The lane");
  const yes = arr(o.yes, "yes", LIMITS.rules).map((x, i): YesRule => {
    const e = obj(x, `yes ${i + 1}`);
    const values = arr(e.values, `yes ${i + 1} values`, LIMITS.list).map((v) => str(v, `yes ${i + 1} value`, LIMITS.short)).filter(Boolean);
    if (!values.length) bad(`yes ${i + 1} needs at least one value.`);
    return { kind: pick(e.kind, NO_KINDS, `yes ${i + 1} kind`), values };
  });
  for (const rule of yes) for (const v of rule.values) for (const f of floors) for (const n of f.no) if (n.kind === rule.kind && valueMatches(n.kind, n.value, v)) bad(`The floor rules out ${n.kind} "${n.value}", so a lane cannot say yes to "${v}". A lane can only narrow the floor.`);
  const maxStage = str(o.max_stage, "max_stage", 20);
  if (maxStage && !(LANE_STAGES as readonly string[]).includes(maxStage)) bad(`max_stage must be one of: ${LANE_STAGES.join(", ")}. Won and lost always need the owner.`);
  const tender = o.tender === undefined ? {} : obj(o.tender, "tender");
  only(tender, ["criteria", "max_value"], "tender");
  const caps = o.caps === undefined ? {} : obj(o.caps, "caps");
  only(caps, ["deals_per_day"], "caps");
  const num = (v: unknown, where: string): number | null => (v === undefined || v === null || v === "" ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : bad(`${where} must be a number, zero or more.`));
  const used = new Set<string>();
  const routines = arr(o.routines, "routines", LIMITS.routines).map((x, i): Routine => {
    const e = obj(x, `Routine ${i + 1}`);
    const kind = pick(e.kind, ROUTINE_KINDS as readonly string[] as readonly string[], `Routine ${i + 1} kind`);
    const days = [...new Set(arr(e.days, `Routine ${i + 1} days`, 7).map((d) => Number(d)))].sort();
    if (!days.length || days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) bad(`Routine ${i + 1} days are numbers 1 to 7 (Monday is 1), at least one.`);
    const target = Number(e.target);
    if (!Number.isInteger(target) || target < 1 || target > 10_000) bad(`Routine ${i + 1} target is a whole number of at least 1.`);
    const cap = num(e.cap, `Routine ${i + 1} cap`);
    if (cap !== null && cap < target) bad(`Routine ${i + 1} cap cannot be lower than its target.`);
    let id = str(e.id, `Routine ${i + 1} id`, 40) || `${kind}-${i + 1}`;
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id) || used.has(id)) id = `${kind}-${i + 1}${used.has(id) ? `-${used.size}` : ""}`;
    used.add(id);
    return { id, kind, label: str(e.label, `Routine ${i + 1} label`, LIMITS.short), target, period: e.period === "week" ? "week" : "day", days: days as number[], cap };
  });
  return {
    workspaces: picks(o.workspaces, WORKSPACES as readonly string[], "workspaces"),
    ...(o.space_id === undefined || o.space_id === null || o.space_id === "" ? {} : { space_id: str(o.space_id, "space_id", 80) }),
    purpose: str(o.purpose, "purpose", LIMITS.short),
    why: str(o.why, "why", LIMITS.mid),
    allowed_actions: picks(o.allowed_actions, LANE_ACTIONS, "allowed_actions"),
    max_stage: maxStage || null,
    no: noRules(o.no, "no"),
    yes,
    walk_away: rules(o.walk_away, "walk_away"),
    needs_owner: picks(o.needs_owner, NEEDS_KINDS, "needs_owner"),
    tender: { criteria: arr(tender.criteria, "tender criteria", LIMITS.list).map((c) => str(c, "tender criterion", LIMITS.mid)).filter(Boolean), max_value: num(tender.max_value, "tender max_value") },
    caps: { deals_per_day: num(caps.deals_per_day, "deals_per_day") },
    routines,
  };
}

// ---- matching ----

export const norm = (s: unknown): string => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const NORWAY = new Set(["norway", "no", "nor", "norge", "noreg", "norwegian"]);
export const isNorway = (country: unknown): boolean => NORWAY.has(norm(country));

/** A fact matches a rule value when they are equal, or for names and sectors when the fact contains the value. Norway has its aliases. */
export function valueMatches(kind: NoKind, ruleValue: string, fact: unknown): boolean {
  const a = norm(ruleValue);
  const b = norm(fact);
  if (!a || !b) return false;
  if (kind === "country" && NORWAY.has(a) && NORWAY.has(b)) return true;
  return a === b || (kind !== "country" && kind !== "size_band" && a.length >= 4 && b.includes(a));
}

// ---- the check ----

export type Facts = Partial<Record<NoKind, string>> & { value?: number; stage_to?: string; contact_name?: string; price?: boolean; commitment?: boolean; lifts_decline?: boolean; is_tender?: boolean; walk_away?: string[] };
export type CheckInput = { action: CheckAction; facts: Facts };
export type Decision = "go" | "no_go" | "prepare_only" | "needs_owner" | "refused";
export type Reason = { source: "floor" | "lane"; rule: string; text: string; reason?: string };
export type CheckContext = { today: string; dealsToday?: number };
export type CheckResult = { decision: Decision; reasons: Reason[]; questions: string[]; needs: NeedsKind[]; may_prepare: boolean };

const FACT_KEYS = [...NO_KINDS, "contact_name"] as const;

/** Only known keys, short values, real types: what a check may carry and what is logged. Free text from a bot is not kept. */
export function cleanFacts(raw: unknown): Facts {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const f: Facts = {};
  for (const k of FACT_KEYS) if (typeof o[k] === "string" && o[k]) (f as Record<string, string>)[k] = (o[k] as string).replace(/\s+/g, " ").trim().slice(0, 80);
  if (typeof o.stage_to === "string") f.stage_to = o.stage_to.toUpperCase().slice(0, 20);
  if (typeof o.value === "number" && Number.isFinite(o.value) && o.value >= 0) f.value = o.value;
  for (const k of ["price", "commitment", "lifts_decline", "is_tender"] as const) if (o[k] === true) f[k] = true;
  if (Array.isArray(o.walk_away)) f.walk_away = o.walk_away.filter((x): x is string => typeof x === "string").slice(0, 10).map((x) => x.replace(/\s+/g, " ").trim().slice(0, 200));
  return f;
}

const stageRank = (s: string) => (LANE_STAGES as readonly string[]).indexOf(s);
/** With a highest stage set, an unknown, empty or missing target counts as beyond it. */
export const beyondMax = (lane: Lane, to: string | undefined): boolean => lane.max_stage !== null && (stageRank(to ?? "") < 0 || stageRank(to ?? "") > stageRank(lane.max_stage));

/** The workspaces a bot may work in: the ones its lane names that are switched on. A lane that names none is bound to none (fail closed). */
export const boundWorkspaces = (lane: Lane, enabled: string[]): string[] => lane.workspaces.filter((w) => enabled.includes(w));

/**
 * What a write made with a bot token is refused for, or null. This is the server-side lane: the action must be in the lane, the
 * workspace one the bot is bound to, a stage move within the highest stage and never to won or lost, a daily cap not used, and no deletes.
 */
export function laneRefusal(lane: Lane, bound: string[], ws: string | null, action: string, stageTo: string | undefined, dealsToday: number): Reason | null {
  const no = (rule: string, text: string): Reason => ({ source: "lane", rule, text });
  if (action.startsWith("delete")) return no("delete", "A bot may not delete anything. Ask the owner.");
  if (ws && ws !== "-" && !bound.includes(ws)) return no("workspace", `This bot is not bound to the ${ws} workspace.`);
  if (!(LANE_ACTIONS as readonly string[]).includes(action) || !lane.allowed_actions.includes(action as LaneAction)) return no("allowed_actions", `${action} is not in this bot's lane.`);
  if (action === "move_stage") {
    if (stageTo === "WON" || stageTo === "LOST") return no("won_lost", "Closing a deal as won or lost is for the owner to decide.");
    if (beyondMax(lane, stageTo)) return no("max_stage", `Moving to ${stageTo || "an unknown stage"} is beyond ${lane.max_stage}, the highest stage this lane may move a deal to.`);
  }
  if (action === "create_deal" && lane.caps.deals_per_day !== null && dealsToday >= lane.caps.deals_per_day) return no("cap", `Today's cap of ${lane.caps.deals_per_day} new deals is used.`);
  return null;
}

/**
 * Floor first, then the lane. No go beats everything. A tender submission, a price, a commitment, lifting a decline, Norway and won or lost
 * go to the owner. An action outside the lane that a bot may still prepare is prepare only. A tender submission is never go.
 */
export function evaluate(floor: Floor, lane: Lane, input: CheckInput, ctx: CheckContext): CheckResult {
  const { action, facts } = input;
  const no: Reason[] = [];
  const add = (source: Reason["source"], rule: string, text: string, reason?: string) => no.push({ source, rule, text, ...(reason ? { reason } : {}) });
  for (const [source, list] of [["floor", floor.no], ["lane", lane.no]] as const) {
    for (const r of list) {
      const fact = facts[r.kind];
      if (fact && valueMatches(r.kind, r.value, fact)) add(source, "no", `${r.kind} ${r.value} is ruled out`, r.reason);
    }
  }
  for (const s of floor.do_not_contact) {
    const hit = [facts.organisation, facts.contact_name].some((f) => f && valueMatches("organisation", s.name, f));
    if (hit && (!s.until || s.until >= ctx.today)) add("floor", "do_not_contact", `${s.name} is a named stop${s.until ? ` until ${s.until}` : ""}`, s.reason);
  }
  for (const [source, list] of [["floor", floor.walk_away], ["lane", lane.walk_away]] as const) {
    for (const r of list) if ((facts.walk_away ?? []).some((w) => same(w, r.text))) add(source, "walk_away", `walk-away line applies: ${r.text}`, r.reason);
  }
  const missing: string[] = [];
  const missingKinds: string[] = [];
  for (const y of lane.yes) {
    const fact = facts[y.kind];
    if (!fact) {
      missing.push(`Is the ${y.kind.replace("_", " ")} one of: ${y.values.join(", ")}?`);
      missingKinds.push(y.kind.replace("_", " "));
    }
    else if (!y.values.some((v) => valueMatches(y.kind, v, fact))) add("lane", "yes", `${y.kind} ${fact} is outside the lane (${y.values.join(", ")})`);
  }
  const closing = action === "move_stage" && (facts.stage_to === "WON" || facts.stage_to === "LOST");
  const laneAction = (LANE_ACTIONS as readonly string[]).includes(action);
  const allowed = !laneAction || lane.allowed_actions.includes(action as LaneAction);
  const canPrepare = lane.allowed_actions.includes("add_postit") || lane.allowed_actions.includes("upload_prep");
  let prepareOnly = false;
  if (!allowed) {
    if ((action === "create_deal" || action === "move_stage") && canPrepare) prepareOnly = true;
    else add("lane", "allowed_actions", `${action} is not in this lane`);
  }
  if (action === "move_stage" && !closing && allowed) {
    if (beyondMax(lane, facts.stage_to)) add("lane", "max_stage", `moving to ${facts.stage_to || "an unknown stage"} is beyond ${lane.max_stage}, the highest stage this lane may move a deal to`);
  }
  if (action === "create_deal" && lane.caps.deals_per_day !== null && (ctx.dealsToday ?? 0) >= lane.caps.deals_per_day) add("lane", "cap", `today's cap of ${lane.caps.deals_per_day} new deals is used`);
  if ((facts.is_tender || action === "submit_tender") && lane.tender.max_value !== null && facts.value !== undefined && facts.value > lane.tender.max_value) add("lane", "tender_value", `value ${facts.value} is above the lane limit ${lane.tender.max_value}`);

  const enabled = new Set<NeedsKind>([...floor.needs_owner, ...lane.needs_owner, "tender_submission"]);
  const wanted: NeedsKind[] = [];
  if (facts.price) wanted.push("price");
  if (facts.commitment) wanted.push("commitment");
  if (facts.lifts_decline) wanted.push("lift_decline");
  if (isNorway(facts.country)) wanted.push("norway");
  if (closing) wanted.push("won_lost");
  if (action === "submit_tender") wanted.push("tender_submission");
  if(action==="request_research"){
    wanted.push("research_spend");
    if(floor.allow_research_spend!==true)enabled.add("research_spend");
  }
  const needs = wanted.filter((k) => enabled.has(k));

  const questions = [
    ...missing,
    ...[...floor.walk_away, ...lane.walk_away].map((r) => `Does this cross a walk-away line: ${r.text}`),
    ...(facts.is_tender || action === "submit_tender" ? lane.tender.criteria.map((c) => `Does the tender meet: ${c}`) : []),
  ].slice(0, 12);

  let decision: Decision = "go";
  const reasons = [...no];
  if (no.length) decision = "no_go";
  else if (needs.length) {
    decision = "needs_owner";
    for (const k of needs) reasons.push({ source: floor.needs_owner.includes(k) || k==="research_spend"&&floor.allow_research_spend!==true ? "floor" : "lane",
      rule:"needs_owner",text:k==="research_spend"?"A person must approve research spend.":`${NEEDS_LABEL[k]} is for the owner to decide` });
  } else if (prepareOnly || missingKinds.length) {
    decision = "prepare_only";
    if (prepareOnly) reasons.push({ source: "lane", rule: "allowed_actions", text: `${action} is not in this lane; you may prepare it with a post-it or a prep file` });
    for (const k of missingKinds) reasons.push({ source: "lane", rule: "missing_fact", text: `The ${k} is not known, and this lane only says yes to some values. Prepare, and send the ${k} to check again.` });
  }
  // A tender submission is never go, whatever else the floor and lane say.
  if (action === "submit_tender" && decision === "go") decision = "needs_owner";
  return { decision, reasons, questions, needs, may_prepare: canPrepare };
}

// ---- the prompt block ----

const line = (label: string, v: string) => (v ? `${label}: ${v}` : "");
const list = (label: string, v: string[]) => (v.length ? `${label}:\n${v.map((x) => `- ${x}`).join("\n")}` : "");
const ruleLine = (r: NoRule) => `${r.kind.replace("_", " ")} ${r.value}${r.reason ? ` (${r.reason})` : ""}`;

/** What a bot reads at the start of every run: who it is, its lane, the floor, and the versions to cite in what it writes. */
export function mandateText(input: { bot: string; lane: Lane; laneVersion: number; floors: { workspace: string; version: number; floor: Floor }[]; extra?: string[] }): string {
  const { lane } = input;
  const parts = [
    `You are ${input.bot}. Lane version ${input.laneVersion}. Floor versions: ${input.floors.map((f) => `${f.workspace} v${f.version}`).join(", ") || "none"}. Cite these versions in what you write.`,
    line("Purpose", lane.purpose),
    line("Why", lane.why),
    lane.allowed_actions.length ? `You may: ${lane.allowed_actions.join(", ")}${lane.max_stage ? `; move deals up to ${lane.max_stage}` : ""}.` : "You have no allowed actions yet. Ask the owner before writing anything.",
    list("Lane no", lane.no.map(ruleLine)),
    list("Lane yes (only these)", lane.yes.map((y) => `${y.kind.replace("_", " ")}: ${y.values.join(", ")}`)),
    list("Lane walk away", lane.walk_away.map((r) => r.text)),
    list("Tender criteria", lane.tender.criteria),
    ...input.floors.flatMap((f) => [
      `FLOOR ${f.workspace} (applies to you; the lane only narrows it)`,
      list("The owner wants", f.floor.intent.map((i) => `${i.line}${i.example ? ` (for example: ${i.example})` : ""}`)),
      list("Out", f.floor.no.map(ruleLine)),
      list("Walk away", f.floor.walk_away.map((r) => `${r.text}${r.reason ? ` (${r.reason})` : ""}`)),
      list("Needs the owner", [...new Set([...f.floor.needs_owner, ...lane.needs_owner])].map((k) => NEEDS_LABEL[k])),
      list("Do not contact", f.floor.do_not_contact.map((s) => `${s.name}${s.until ? ` until ${s.until}` : ""}${s.reason ? ` (${s.reason})` : ""}`)),
    ]),
    ...(input.extra ?? []),
    "Before an action, call POST /api/mandate/check with the action and facts. Never submit a tender: it always goes to the owner.",
  ];
  return parts.filter(Boolean).join("\n");
}

// ---- the Oslo calendar ----

const OSLO = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit" });
/** The calendar day in Oslo for a moment, as YYYY-MM-DD. */
export const osloDay = (ms: number): string => OSLO.format(new Date(ms));
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** Day of week for a YYYY-MM-DD, Monday 1 to Sunday 7. */
export const weekday = (day: string): number => ((new Date(dayMs(day)).getUTCDay() + 6) % 7) + 1;
export const addDays = (day: string, n: number): string => toDay(dayMs(day) + n * 86_400_000);
/** Easter Sunday of a year (Gauss), as YYYY-MM-DD. */
function easter(year: number): string {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), dayOfMonth = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(dayOfMonth).padStart(2, "0")}`;
}
/** Norwegian public holidays of a year: the fixed days, and Maundy Thursday to Easter Monday, Ascension and Whit Monday. */
export function norwegianHolidays(year: number): Set<string> {
  const e = easter(year);
  return new Set([`${year}-01-01`, `${year}-05-01`, `${year}-05-17`, `${year}-12-25`, `${year}-12-26`, addDays(e, -3), addDays(e, -2), e, addDays(e, 1), addDays(e, 39), addDays(e, 49), addDays(e, 50)]);
}
const holidayCache = new Map<number, Set<string>>();
export const isHoliday = (day: string): boolean => {
  const y = Number(day.slice(0, 4));
  if (!holidayCache.has(y)) holidayCache.set(y, norwegianHolidays(y));
  return holidayCache.get(y)!.has(day);
};
/** `n` working days after a day: weekends and Norwegian public holidays do not count. Friday plus two is Tuesday. */
export function addWorkingDays(day: string, n: number): string {
  let d = day;
  for (let left = n; left > 0; ) {
    d = addDays(d, 1);
    if (weekday(d) <= 5 && !isHoliday(d)) left--;
  }
  return d;
}
