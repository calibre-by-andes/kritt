/**
 * Who plays the prospect in a simulated meeting. The deal's prep case is the source when it has a case model with people in it.
 * Without one, a model is derived from the saved business case of the same deal: its people and what they said or are thought to want.
 * The derived model is kept on a hidden prep case that belongs to no deal, so it never feeds the business case or the prep list.
 * Only this deal's own material is read: the deal case and the prep cases on the same workspace and deal.
 */
import { normalizeModel, POWERS, type CaseModel, type Power } from "./case-model.ts";
import { allItems, emptyBusinessCase, textOf, type BusinessCase } from "./business-case-model.ts";
import type { DealCaseRow } from "./deal-cases-store.ts";
import type { Store } from "./store.ts";

/** Title prefix of the hidden prep case. The prep list leaves such cases out. */
export const DERIVED_PREFIX = "Practice persona · ";
export const isDerivedCase = (c: { title: string; opportunity_id: string | null }) => !c.opportunity_id && c.title.startsWith(DERIVED_PREFIX);

export type PersonaSource = { source: "prep" | "business_case"; case_id: string | null; title: string; model: CaseModel };
export type PersonaPick = { ok: true; value: PersonaSource } | { ok: false; missing: string };

export const MISSING = "Nothing to play yet: this deal has no prep case with stakeholders, and no person is named in its business case or in Twenty. Add a prep dossier.";
export type Named = { name: string; title: string };

const WORD = String.raw`[A-ZÆØÅÄÖÜ][\p{L}'’.-]+`;
/** People the business case names without listing them: "Ask Petter Hereng (CIO)" in open items, and speakers on any item's sources. */
export function namedInCase(bc: BusinessCase): Named[] {
  const out = new Map<string, Named>();
  const add = (name: string, title = "") => {
    const key = name.trim().toLowerCase();
    if (key.length > 3 && !out.has(key)) out.set(key, { name: name.trim(), title: title.trim() });
  };
  const ask = new RegExp(String.raw`Ask (${WORD}(?: ${WORD})+)(?: \(([^)]*)\))?`, "gu");
  for (const t of bc.tackle_next) for (const m of t.text.matchAll(ask)) add(m[1], m[2] ?? "");
  for (const { item } of allItems(bc)) {
    for (const src of item.sources) if (src.speaker?.name) add(src.speaker.name, src.speaker.title);
    if (item.contradiction?.speaker?.name) add(item.contradiction.speaker.name, item.contradiction.speaker.title);
  }
  return [...out.values()];
}
const lines = (...vs: (string | undefined | false)[]) => vs.filter((v): v is string => Boolean(v));
const known = (b: { status: string }) => b.status === "confirmed" || b.status === "hypothesis" || b.status === "contradicted";

/** A case model from a business case: the people, plus what the case holds about the programme, as facts the persona may use. */
export function modelFromBusinessCase(bc: BusinessCase, title: string, extra: Named[] = []): CaseModel {
  const ob = bc.corporate_objective;
  const priorities = bc.mission_critical_priorities.filter(known).map((m) => m.name);
  const challenges = bc.rows.map((r) => r.challenge).filter(known).map((c) => c.text).slice(0, 4);
  const metrics = bc.rows.flatMap((r) => r.value.metrics).filter(known).map((m) => `${m.name}${m.baseline || m.target ? `: ${m.baseline || "?"} to ${m.target || "?"}` : ""}`).slice(0, 4);
  const blockers = bc.power.blockers.filter(known).map((b) => b.text);
  const listed = bc.people.map((p) => ({ name: p.name, title: p.title, roles: p.roles as string[], cares_about: p.cares_about }));
  const have = new Set(listed.map((p) => p.name.toLowerCase()));
  const more = [...namedInCase(bc), ...extra].filter((n) => !have.has(n.name.toLowerCase()) && have.add(n.name.toLowerCase())).map((n) => ({ name: n.name, title: n.title, roles: [] as string[], cares_about: "" }));
  const people = [...listed, ...more].slice(0, 8).map((p, i) => {
    const powers = p.roles.map((r) => r.replace(" ", "_")).filter((r): r is Power => (POWERS as readonly string[]).includes(r));
    const personal = bc.rows.flatMap((r) => r.value.personal_value).filter((v) => known(v) && v.person.toLowerCase() === p.name.toLowerCase()).map((v) => v.value);
    return {
      id: `s${i + 1}`,
      name: p.name,
      role: p.title,
      powers: powers.length ? powers : ["influencer"],
      cares_about: p.cares_about ? [p.cares_about] : [],
      value_personal: personal,
      value_business: metrics,
      objections: powers.includes("blocker") ? blockers : [],
      vp: { business_issue: ob.status !== "unknown" ? ob.text : "", problems: challenges, value: "", power: "", plan: "" },
    };
  });
  const hypotheses = [
    ...(ob.status === "hypothesis" ? [ob.text] : []),
    ...bc.mission_critical_priorities.filter((m) => m.status === "hypothesis").map((m) => m.name),
    ...bc.rows.flatMap((r) => [r.challenge, r.initiative]).filter((x) => x.status === "hypothesis").map((x) => textOf(x)),
  ].slice(0, 8);
  return normalizeModel(
    {
      summary: lines(title, ob.status !== "unknown" && `Corporate objective: ${ob.text}`, priorities.length > 0 && `Mission-critical priorities: ${priorities.join("; ")}`).join(". "),
      goal: "Find out what the client really needs, who decides, and what the next step is.",
      stakeholders: people,
      their_attendees: people.map((p) => ({ name: p.name, role: p.role })),
      verify_flags: hypotheses.map((text) => ({ text, conflict: "Our hypothesis, not yet confirmed by the client." })),
    },
    { trust: true },
  );
}

/** The prep case to play from: one on this deal that has a model with people, preferring one with a script, then the newest. */
export function pickPersonaSource(store: Store, userId: string, dc: DealCaseRow, hasScript: (caseId: string) => boolean, extra: Named[] = []): PersonaPick {
  const own = store.cases
    .list(userId, { workspace: dc.workspace, opportunity_id: dc.opportunity_id })
    .filter((c) => !isDerivedCase(c))
    .flatMap((c) => {
      const row = store.cases.model(c.id);
      const model = row ? normalizeModel(row.model, { trust: true }) : null;
      return model && model.stakeholders.length ? [{ c, model }] : [];
    });
  const best = own.find((x) => hasScript(x.c.id)) ?? own[0];
  if (best) return { ok: true, value: { source: "prep", case_id: best.c.id, title: best.c.title, model: best.model } };
  const row = store.dealCases.latest(dc.id);
  const bc = row ? (row.json as BusinessCase) : null;
  const model = modelFromBusinessCase(bc ?? emptyBusinessCase(), dc.title, extra);
  if (!model.stakeholders.length) return { ok: false, missing: MISSING };
  return { ok: true, value: { source: "business_case", case_id: null, title: dc.title, model } };
}

/** Keeps the derived model on its hidden prep case, writing a new version only when it changed. Returns that case id. */
export function ensureDerivedCase(store: Store, userId: string, dc: DealCaseRow, model: CaseModel): string {
  const title = `${DERIVED_PREFIX}${dc.title} · ${dc.opportunity_id.slice(0, 8)}`.slice(0, 200);
  const found = store.cases.list(userId, { workspace: dc.workspace }).find((c) => isDerivedCase(c) && c.title === title);
  const c = found ?? store.cases.create(userId, { workspace: dc.workspace, company_id: dc.company_id, opportunity_id: null, title, company_name: "", language: "auto" });
  const latest = store.cases.model(c.id);
  if (!latest || JSON.stringify(latest.model) !== JSON.stringify(model)) store.cases.saveModel(c.id, model, "live");
  return c.id;
}
