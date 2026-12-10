// Deal facts belong to the first role (our company) and facts about the person to the second role (partner, counterparty, intern); a value goes only to its role.
// The four contract templates Kritt knows, in code. The wording lives in DocuSeal (built once in its screen, docs/contracts-docuseal.md); this file says
// which DocuSeal field each value fills and where the value comes from. Values are passed to DocuSeal as data, one string per field name. Nothing here
// builds document text, and nothing is ever put into HTML.
import type { DatabaseSync } from "node:sqlite";

export type FieldSource = "deal.company" | "deal.name" | "deal.originator" | "deal.share_lines" | "person.name" | "person.email" | "person.tier" | "person.title";
export type TemplateField = { /** The field name in the DocuSeal template. */ name: string; label: string; source: FieldSource; /** Index in `roles` of the signer whose field it is: its prefilled value goes only to that signer. */ role: 0 | 1 };
export type TemplateDef = { key: string; label: string; /** The role names the DocuSeal template uses, in signing order. */ roles: string[]; fields: TemplateField[] };

const DEAL_FIELDS: TemplateField[] = [
  { name: "Company", label: "Company", source: "deal.company", role: 0 },
  { name: "Deal", label: "Deal", source: "deal.name", role: 0 },
];
const PERSON_FIELDS: TemplateField[] = [
  { name: "Full Name", label: "Name", source: "person.name", role: 1 },
  { name: "Email", label: "Email", source: "person.email", role: 1 },
];

export const TEMPLATES: TemplateDef[] = [
  { key: "partner_agreement", label: "Partner agreement", roles: ["Our company", "Partner"], fields: [...DEAL_FIELDS, ...PERSON_FIELDS, { name: "Tier", label: "Tier", source: "person.tier", role: 1 }, { name: "Originator", label: "Originator", source: "deal.originator", role: 0 }] },
  { key: "offer_schedule", label: "Offer schedule", roles: ["Our company", "Partner"], fields: [...DEAL_FIELDS, ...PERSON_FIELDS, { name: "Originator", label: "Originator", source: "deal.originator", role: 0 }, { name: "Schedule", label: "Share lines", source: "deal.share_lines", role: 0 }] },
  { key: "nda", label: "NDA", roles: ["Our company", "Counterparty"], fields: [...DEAL_FIELDS, ...PERSON_FIELDS] },
  { key: "intern_placement", label: "Intern placement", roles: ["Our company", "Intern"], fields: [...PERSON_FIELDS, { name: "Title", label: "Title", source: "person.title", role: 1 }, { name: "Company", label: "Company", source: "deal.company", role: 0 }] },
];

export const templateByKey = (key: unknown): TemplateDef | null => (typeof key === "string" ? (TEMPLATES.find((t) => t.key === key) ?? null) : null);

/**
 * The DocuSeal template id for a template in a workspace, from the environment (KRITT_DOCUSEAL_TEMPLATE_<KEY> and KRITT_DOCUSEAL_TEMPLATE_<KEY>_<WORKSPACE>).
 * A workspace with its own template uses it; a workspace without one falls back to the plain template.
 */
export function templateId(ids: Record<string, string>, key: string, workspace: string): string | null {
  const specific = ids[`${key}_${workspace}`];
  if (specific) return specific;
  return ids[key] ?? null;
}

/** `originator` is set only for a CONFIRMED originator; a claim waiting for the owner, or none, leaves it null. */
export type OriginatorState = "confirmed" | "claimed" | "none";
export type DealFacts = { name: string; company: string; originator: string | null; shareLines: string | null };
export type PersonFacts = { name: string; email: string; tier: string; title: string };

/**
 * Plain text for one value: line breaks and tabs become a space; other control characters and the bidirectional controls (which can make text read in a
 * different order than it was written) are removed; the result is trimmed and clipped.
 */
export const clean = (v: unknown, max = 2000): string =>
  typeof v === "string" ? v.replace(/[\r\n\t\u2028\u2029]+/g, " ").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\u061c\ufeff]/g, "").trim().slice(0, max) : "";

/**
 * The deal-share lines of a deal as plain text, or null when that feature's tables do not exist (the other branch may not be merged yet) or hold nothing.
 * Read-only, by workspace and deal. Voided lines are left out.
 */
export function readDealShare(db: DatabaseSync, workspace: string, dealId: string): { originator: string | null; originator_state: OriginatorState; lines: string | null } {
  const has = (t: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t));
  let originator: string | null = null;
  let originator_state: OriginatorState = "none";
  let lines: string | null = null;
  try {
    if (has("deal_origin")) {
      // Only a confirmed originator is used. A claim waits for the owner; a rejected one is as good as none. An older table with no status column holds confirmed rows.
      const hasStatus = (db.prepare("PRAGMA table_info(deal_origin)").all() as { name: string }[]).some((c) => c.name === "status");
      const o = db.prepare(`SELECT originator_label, ${hasStatus ? "status" : "'confirmed' AS status"} FROM deal_origin WHERE workspace = ? AND deal_id = ?`).get(workspace, dealId) as { originator_label: string; status: string } | undefined;
      if (o?.status === "confirmed") { originator = o.originator_label; originator_state = "confirmed"; } else if (o?.status === "claimed") originator_state = "claimed";
    }
    if (has("deal_share_lines")) {
      const rows = db.prepare("SELECT kind, label, amount_minor, currency, originator_pct, fee_pct, other_pct, tail_months FROM deal_share_lines WHERE workspace = ? AND deal_id = ? AND voided_at IS NULL ORDER BY created_at, id").all(workspace, dealId) as { kind: string; label: string; amount_minor: number | null; currency: string | null; originator_pct: number | null; fee_pct: number | null; other_pct: number | null; tail_months: number }[];
      const text = rows.map((r) => {
        const parts = [`${r.kind}: ${r.label}`];
        if (r.amount_minor !== null) parts.push(`${(r.amount_minor / 100).toFixed(2)} ${r.currency ?? ""}`.trim());
        if (r.originator_pct !== null) parts.push(`originator ${r.originator_pct}%`);
        if (r.fee_pct !== null) parts.push(`fee ${r.fee_pct}%`);
        if (r.other_pct !== null) parts.push(`other ${r.other_pct}%`);
        parts.push(`tail ${r.tail_months} months`);
        return parts.join(", ");
      }).join("; ");
      lines = text || null;
    }
  } catch {
    return { originator, originator_state, lines: null };
  }
  return { originator, originator_state, lines };
}

const pick = (src: FieldSource, deal: DealFacts | null, person: PersonFacts | null): string | null => {
  switch (src) {
    case "deal.company": return deal?.company || null;
    case "deal.name": return deal?.name || null;
    case "deal.originator": return deal?.originator || null;
    case "deal.share_lines": return deal?.shareLines || null;
    case "person.name": return person?.name || null;
    case "person.email": return person?.email || null;
    case "person.tier": return person?.tier || null;
    case "person.title": return person?.title || null;
  }
};

/** The values a template fills from a deal and a person. A field with nothing to fill is left out and named in `missing`, for the page to show. */
export function fillFields(def: TemplateDef, deal: DealFacts | null, person: PersonFacts | null): { values: Record<string, string>; missing: string[] } {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const f of def.fields) {
    const v = pick(f.source, deal, person);
    if (v) values[f.name] = clean(v);
    else missing.push(f.name);
  }
  return { values, missing };
}

/** Only fields the template declares may be set by hand. */
export function applyOverrides(def: TemplateDef, base: Record<string, string>, overrides: unknown): Record<string, string> {
  const out = { ...base };
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) return out;
  const known = new Set(def.fields.map((f) => f.name));
  for (const [k, v] of Object.entries(overrides as Record<string, unknown>)) {
    if (!known.has(k)) continue;
    const c = clean(v);
    if (c) out[k] = c;
    else delete out[k];
  }
  return out;
}

/** The prefilled values of one role: only the fields that belong to it. */
export function valuesForRole(def: TemplateDef, fields: Record<string, string>, roleIndex: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of def.fields) if (f.role === roleIndex && fields[f.name]) out[f.name] = fields[f.name];
  return out;
}
