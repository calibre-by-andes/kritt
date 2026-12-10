// The deal share rules, pure: no database, no clock, no request. Kritt is the source of truth for who originated a deal and how a sale is shared.
//
// Three kinds of order line (the numbers are set deal by deal; these are only the starting values):
//   listing   A co-built marketplace offer. Revenue is shared, weighted to the originator. originator_pct + other_pct = 100. Default 60 / 40.
//   systems   Platform and software. Revenue is the company's; the originator earns a share of first-year revenue. other_pct is the company's
//             part, always 100 - originator_pct. Default 20.
//   services  The partner's own work under the company name. Revenue is the partner's, who pays the company a franchise fee (fee_pct). Default 10.
// Every kind carries a tail: how many months the share runs after the sale. Default 24. A deal that mixes kinds has one line for each.
//
// An amount, when given, is kept in minor units (cents) with a currency, so a split adds up to the amount exactly.
import { HttpError } from "./store.ts";

export const SHARE_KINDS = ["listing", "systems", "services"] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];
export const isShareKind = (v: unknown): v is ShareKind => typeof v === "string" && (SHARE_KINDS as readonly string[]).includes(v);

export const LABEL_MAX = 120;
export const NOTE_MAX = 1000;
export const REASON_MIN = 3;
export const REASON_MAX = 500;
export const TAIL_MAX = 120;
/** One line of money is bounded so the arithmetic stays exact in a JavaScript number. */
export const AMOUNT_MAX_MINOR = 1e13;

export type LineFields = {
  kind: ShareKind;
  label: string;
  amount_minor: number | null;
  currency: string | null;
  /** listing and systems: the originator's part, 0 to 100. Null for services. */
  originator_pct: number | null;
  /** services: the franchise fee the partner pays the company, 0 to 100. Null for the other kinds. */
  fee_pct: number | null;
  /** listing and systems: the other side's part, 0 to 100. Null for services. */
  other_pct: number | null;
  tail_months: number;
  note: string;
};

/** The representative defaults the owner agreed. A new line starts here and is then set deal by deal. */
export const DEFAULTS: Record<ShareKind, { originator_pct: number | null; fee_pct: number | null; other_pct: number | null; tail_months: number }> = {
  listing: { originator_pct: 60, fee_pct: null, other_pct: 40, tail_months: 24 },
  systems: { originator_pct: 20, fee_pct: null, other_pct: 80, tail_months: 24 },
  services: { originator_pct: null, fee_pct: 10, other_pct: null, tail_months: 24 },
};

const bad = (message: string): never => {
  throw new HttpError(400, message);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const present = (o: Record<string, unknown>, k: string) => o[k] !== undefined && o[k] !== null && o[k] !== "";
const cents = (n: number) => Math.round(n * 100);

/** A percentage from 0 to 100 with at most two decimals. Strings of digits are accepted (a form sends them). */
export function pct(v: unknown, name: string): number {
  const n = typeof v === "string" ? (/^\d{1,3}(\.\d{1,2})?$/.test(v.trim()) ? Number(v) : NaN) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 100) return bad(`${name} is a number from 0 to 100.`);
  if (cents(n) / 100 !== n) return bad(`${name} has at most two decimals.`);
  return n;
}

/** Control characters, bidi marks and zero-width characters never reach a label or a note; line breaks and tabs become one space. */
const STRIP = new RegExp("[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u200b-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2060-\\u206f\\ufeff]", "g");
export const cleanText = (v: string): string => v.replace(/[\r\n\t]+/g, " ").replace(STRIP, "").replace(/ {2,}/g, " ").trim();

function text(v: unknown, name: string, max: number, required: boolean): string {
  if (v === undefined || v === null) return required ? bad(`${name} is required.`) : "";
  if (typeof v !== "string") return bad(`${name} is text.`);
  const clean = cleanText(v);
  if (required && !clean) return bad(`${name} is required.`);
  if (clean.length > max) return bad(`${name} is at most ${max} characters.`);
  return clean;
}

/** The reason for an action that must leave a trace: a void, or a change of originator. */
export function reasonText(v: unknown): string {
  const r = text(v, "reason", REASON_MAX, true);
  if (r.length < REASON_MIN) return bad(`Give a reason of at least ${REASON_MIN} characters.`);
  return r;
}

/**
 * How many decimals a currency has, from ISO 4217: the zero-decimal list (a whole unit is the smallest), the three-decimal list, and two for everything else.
 * An amount is kept in the currency's own minor units, so a split is always in whole minor units of that currency.
 */
const ZERO_DECIMAL = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE_DECIMAL = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);
export const decimalsOf = (currency: string): 0 | 2 | 3 => (ZERO_DECIMAL.has(currency) ? 0 : THREE_DECIMAL.has(currency) ? 3 : 2);
export const unitsOf = (minor: number, currency: string): number => minor / 10 ** decimalsOf(currency);

/**
 * An amount as a plain decimal (digits, optional point and decimals up to what the currency has; no sign, hex, exponent, spaces or blank) in the currency's minor
 * units. Null when none was given (absent or null). A currency is required with it. The result never exceeds AMOUNT_MAX_MINOR.
 */
function money(amount: unknown, currency: unknown): { amount_minor: number | null; currency: string | null } {
  const noAmount = amount === undefined || amount === null;
  const noCurrency = currency === undefined || currency === null;
  if (noAmount && noCurrency) return { amount_minor: null, currency: null };
  if (noAmount) return bad("A currency needs an amount. Give both or neither.");
  if (noCurrency) return bad("An amount needs a currency, for example NOK.");
  const cur = typeof currency === "string" ? currency.trim().toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(cur)) return bad("currency is a three-letter code, for example NOK.");
  const d = decimalsOf(cur);
  const str = typeof amount === "number" && Number.isFinite(amount) ? String(amount) : typeof amount === "string" ? amount.trim() : "";
  const re = new RegExp("^\\d{1,14}" + (d ? "(\\.\\d{1," + d + "})?" : "") + "$");
  if (!re.test(str)) return bad(d ? `amount is a plain decimal with at most ${d} decimals for ${cur}, for example 1250.${"5".repeat(d)}.` : `amount is a whole number for ${cur}, which has no decimals.`);
  const [whole, frac = ""] = str.split(".");
  const minor = Number(whole + frac.padEnd(d, "0"));
  if (!Number.isSafeInteger(minor) || minor > AMOUNT_MAX_MINOR) return bad("That amount is too large.");
  return { amount_minor: minor, currency: cur };
}

function tail(v: unknown, fallback: number): number {
  if (v === undefined || v === null || v === "") return fallback;
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > TAIL_MAX) return bad(`tail_months is a whole number from 0 to ${TAIL_MAX}.`);
  return n;
}

/**
 * The split a kind allows, from what was given. For listing, one side given sets the other; both given must add to 100. For systems the other side is
 * the company's and always follows. For services only fee_pct applies. Anything that does not fit the kind is refused, not ignored.
 */
function percents(kind: ShareKind, given: { originator_pct?: unknown; other_pct?: unknown; fee_pct?: unknown }, base: Pick<LineFields, "originator_pct" | "other_pct" | "fee_pct">): Pick<LineFields, "originator_pct" | "other_pct" | "fee_pct"> {
  const o = (k: keyof typeof given) => given[k] !== undefined && given[k] !== null && given[k] !== "";
  if (kind === "services") {
    if (o("originator_pct") || o("other_pct")) return bad("A services line has a franchise fee (fee_pct) and no originator or other share.");
    return { originator_pct: null, other_pct: null, fee_pct: o("fee_pct") ? pct(given.fee_pct, "fee_pct") : (base.fee_pct ?? DEFAULTS.services.fee_pct) };
  }
  if (o("fee_pct")) return bad(`A ${kind} line has no franchise fee. Use originator_pct${kind === "listing" ? " and other_pct" : ""}.`);
  const og = o("originator_pct") ? pct(given.originator_pct, "originator_pct") : null;
  const ot = o("other_pct") ? pct(given.other_pct, "other_pct") : null;
  if (kind === "listing") {
    if (og !== null && ot !== null) {
      if (cents(og) + cents(ot) !== 10000) return bad("For a listing, originator_pct and other_pct must add up to 100.");
      return { originator_pct: og, other_pct: ot, fee_pct: null };
    }
    if (og !== null) return { originator_pct: og, other_pct: (10000 - cents(og)) / 100, fee_pct: null };
    if (ot !== null) return { originator_pct: (10000 - cents(ot)) / 100, other_pct: ot, fee_pct: null };
    return { originator_pct: base.originator_pct ?? DEFAULTS.listing.originator_pct, other_pct: base.other_pct ?? DEFAULTS.listing.other_pct, fee_pct: null };
  }
  // systems: the company's part is whatever the originator does not take.
  const originator = og ?? (ot !== null ? (10000 - cents(ot)) / 100 : (base.originator_pct ?? DEFAULTS.systems.originator_pct!));
  if (ot !== null && cents(originator) + cents(ot) !== 10000) return bad("For a systems line, other_pct is the company's part: originator_pct and other_pct must add up to 100.");
  return { originator_pct: originator, other_pct: (10000 - cents(originator)) / 100, fee_pct: null };
}

/** A new line from a request body: defaults fill what is missing, the rest is checked. Throws a 400 with a plain sentence. */
export function normalizeNew(input: unknown): LineFields {
  if (!isObj(input)) return bad("Send the line as a JSON object.");
  if (!isShareKind(input.kind)) return bad("kind is listing, systems or services.");
  const kind = input.kind;
  const base = DEFAULTS[kind];
  return {
    kind,
    label: text(input.label, "label", LABEL_MAX, true),
    ...money(input.amount, input.currency),
    ...percents(kind, input, base),
    tail_months: tail(input.tail_months, base.tail_months),
    note: text(input.note, "note", NOTE_MAX, false),
  };
}

/**
 * An edit: only the fields sent change. The kind never changes (void the line and add a new one). Sending amount and currency as null removes the amount.
 * The result is checked as a whole, so a listing cannot end up not adding to 100.
 */
export function normalizePatch(current: LineFields, input: unknown): LineFields {
  if (!isObj(input)) return bad("Send the changes as a JSON object.");
  if (present(input, "kind") && input.kind !== current.kind) return bad("A line's kind cannot change. Void it and add a new line.");
  const has = (k: string) => input[k] !== undefined;
  const clearsAmount = has("amount") && input.amount === null && (!has("currency") || input.currency === null);
  const m = clearsAmount ? { amount_minor: null, currency: null } : has("amount") || has("currency") ? money(has("amount") ? input.amount : current.amount_minor === null ? null : (current.amount_minor / 10 ** decimalsOf(current.currency ?? "NOK")).toFixed(decimalsOf(current.currency ?? "NOK")), has("currency") ? input.currency : current.currency) : { amount_minor: current.amount_minor, currency: current.currency };
  // A listing patch that names one side recomputes the other from it: pass only what the person sent.
  const given = { originator_pct: input.originator_pct, other_pct: input.other_pct, fee_pct: input.fee_pct };
  return {
    kind: current.kind,
    label: has("label") ? text(input.label, "label", LABEL_MAX, true) : current.label,
    ...m,
    ...percents(current.kind, given, current),
    tail_months: has("tail_months") ? tail(input.tail_months, current.tail_months) : current.tail_months,
    note: has("note") ? text(input.note, "note", NOTE_MAX, false) : current.note,
  };
}

/** Whether two sets of fields are the same, so an edit that changes nothing writes nothing. */
export const sameFields = (a: LineFields, b: LineFields): boolean => (Object.keys(a) as (keyof LineFields)[]).every((k) => a[k] === b[k]);

export type Split = { /** The originator's amount; for services, the partner's (what they keep). */ originator: number; /** The other side's amount; for services, the company's franchise fee. */ other: number; currency: string };

/**
 * What each side gets when the line has an amount, in minor units, with one rule: the originator's side is rounded half up and the other side is the
 * remainder, so the two always add up to the amount exactly. For services the originator's side is the partner, who keeps the revenue after the fee,
 * and the other side is the company's fee. BigInt keeps the arithmetic exact for any amount a line allows. Null when there is no amount.
 */
export function splitOf(line: Pick<LineFields, "kind" | "amount_minor" | "currency" | "originator_pct" | "fee_pct">): Split | null {
  if (line.amount_minor === null || line.currency === null) return null;
  const total = BigInt(line.amount_minor);
  const hundredths = line.kind === "services" ? 10000 - cents(line.fee_pct ?? 0) : cents(line.originator_pct ?? 0);
  const originator = (total * BigInt(hundredths) + 5000n) / 10000n;
  return { originator: Number(originator), other: Number(total - originator), currency: line.currency };
}

/** The calendar date in Europe/Oslo (YYYY-MM-DD) of an instant: the day the people who use this see. */
export const osloDate = (d: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/**
 * A real calendar date (YYYY-MM-DD) from the year 2000 on, as an ISO time at midnight UTC. Null when none was given. Dates are compared as Oslo calendar days:
 * today in Oslo is allowed at any hour, a later day is not, and with `notBefore` (when the deal case was created) an earlier day is not either.
 */
export function recordedDate(v: unknown, now: Date, notBefore?: string | null): string | null {
  if (v === undefined || v === null || v === "") return null;
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  const t = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
  const d = new Date(t);
  if (!m || !Number.isFinite(t) || d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3]) || Number(m[1]) < 2000) return bad("recorded_at is a real date, for example 2026-11-26.");
  if ((v as string) > osloDate(now)) return bad("recorded_at cannot be in the future.");
  if (notBefore) {
    const floor = osloDate(new Date(notBefore));
    if ((v as string) < floor) return bad(`recorded_at cannot be before the case was created (${floor}).`);
  }
  return d.toISOString();
}

export type OriginStatus = "claimed" | "confirmed" | "rejected";
export type OriginView = { originator_label: string; recorded_at: string; status: OriginStatus; claimed_by_label: string | null; claimed_at: string | null } | null;
export type LineView = LineFields & { id: string; created_at: string; updated_at: string; voided_at: string | null; void_reason: string | null };

const money2 = (minor: number, currency: string) => `${unitsOf(minor, currency).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: decimalsOf(currency) })} ${currency}`;

/** One line in a sentence: "Listing, Pilot offer: originator 60% and other side 40%, tail 24 months. 600 NOK to the originator, 400 NOK to the other side." */
export function describeLine(l: LineView): string {
  const name = { listing: "Listing", systems: "Systems", services: "Services" }[l.kind];
  const how = l.kind === "listing" ? `originator ${l.originator_pct}% and other side ${l.other_pct}%` : l.kind === "systems" ? `originator ${l.originator_pct}% of first-year revenue, company ${l.other_pct}%` : `partner keeps the revenue and pays the company a ${l.fee_pct}% franchise fee`;
  const s = splitOf(l);
  const amounts = s ? (l.kind === "services" ? ` ${money2(s.originator, s.currency)} to the partner, ${money2(s.other, s.currency)} fee to the company.` : ` ${money2(s.originator, s.currency)} to the originator, ${money2(s.other, s.currency)} to the ${l.kind === "systems" ? "company" : "other side"}.`) : "";
  return `${name}, ${l.label}: ${how}, tail ${l.tail_months} months.${amounts}`;
}

/**
 * A read-only summary of a deal's share for a bot tool to call later: the originator (a name and a date, no ids), the active lines, how many were voided.
 * Nothing in it can change anything.
 */
export function summarize(origin: OriginView, lines: LineView[]): { originator: { label: string; recorded_at: string; status: OriginStatus } | null; lines: { id: string; kind: ShareKind; label: string; summary: string }[]; voided: number; settled: boolean; text: string } {
  const active = lines.filter((l) => !l.voided_at);
  const shown = origin && origin.status !== "rejected" ? origin : null;
  const o = shown ? { label: shown.originator_label, recorded_at: shown.recorded_at, status: shown.status } : null;
  const head = !shown
    ? "No originator recorded. The split cannot be settled until one is recorded."
    : shown.status === "claimed"
      ? `Originator claimed by ${shown.claimed_by_label ?? "a partner"} on ${(shown.claimed_at ?? shown.recorded_at).slice(0, 10)}: ${shown.originator_label}, waiting for the owner. The split cannot be settled until the owner confirms.`
      : `Originated by ${shown.originator_label}, recorded ${shown.recorded_at.slice(0, 10)}. Confirmed.`;
  const body = active.length ? active.map(describeLine).join("\n") : "No share lines yet.";
  return { originator: o, lines: active.map((l) => ({ id: l.id, kind: l.kind, label: l.label, summary: describeLine(l) })), voided: lines.length - active.length, settled: Boolean(shown && shown.status === "confirmed"), text: `${head}\n${body}` };
}
