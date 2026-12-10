// A person page as Markdown, derived from one lookup: role, organisation, last contact with its source, recent steps, the deals and cases
// they are on, open cautions, and links. The page is a view of the same data lookup_person returns, so it can never say more than the lookup
// does; the nightly builder stores exactly this text. A case page is the same idea for one deal or prep case: its timeline, cautions and people.
// Text from events is one-line and reference-only, and is escaped here before it is shown. A retracted step appears only as a count.
import { openCautions, retractedIds, type CaseEvent } from "./case-events-store.ts";
import type { CautionLine, ContactLine, LookupResult, PersonHit } from "./person-lookup.ts";

/** Free text from a bot, safe inside a Markdown line: no markup, no links, no line breaks. */
const md = (v: string) => v.replace(/\s+/g, " ").replace(/([\\`*_{}\[\]<>#|])/g, "\\$1").trim();
const code = (v: string) => `\`${v.replace(/`/g, "'").replace(/\s+/g, " ").trim()}\``;
const day = (iso: string) => iso.slice(0, 10);

function on(ws: string, deal_id: string | null, case_id: string | null, names: Map<string, string | null>): string {
  if (deal_id) return ` on deal [${md(names.get(deal_id) ?? deal_id)}](/case/${ws}/${deal_id})`;
  if (case_id) return ` on case [${md(names.get(case_id) ?? case_id)}](/prep/${case_id})`;
  return "";
}

function step(ws: string, e: ContactLine, names: Map<string, string | null>): string {
  const how = e.provenance === "backfill" ? " (recovered from older material)" : "";
  return `${day(e.ts)} ${e.kind}${on(ws, e.deal_id, e.case_id, names)}: ${md(e.summary)} (source ${code(e.source)})${how}`;
}

function caution(c: CautionLine, ws: string, names: Map<string, string | null>, scoped = true): string {
  const scope = scoped && c.applies_to === "deal_or_case" ? `, set on the ${c.deal_id ? "deal" : "case"}${on(ws, c.deal_id, c.case_id, names)}` : "";
  return `**Until ${day(c.expires_at)}** (owner ${md(c.caution_owner)}${scope}): ${md(c.summary)} (source ${code(c.source)})`;
}

/** One person's page. `workspace` builds the links to their deals and cases. */
export function renderPersonPage(p: PersonHit, workspace: string): string {
  const names = new Map<string, string | null>([...p.deals.map((d) => [d.deal_id, d.name] as const), ...p.cases.map((c) => [c.case_id, c.title] as const)]);
  const out: string[] = [`# ${md(p.name)}`, ""];
  out.push([p.role && md(p.role), p.org && md(p.org)].filter(Boolean).join(", ") || "Role and organisation not recorded.");
  out.push("", `Workspace ${workspace}. Match ${p.confidence.toFixed(2)} from ${p.sources.join(", ")}.${p.twenty_id ? ` Twenty id ${code(p.twenty_id)}.` : " Not matched to a Twenty person yet."}`);
  if (p.retracted > 0) out.push("", `retracted: ${p.retracted} (logged in error and withdrawn; left out below)`);
  out.push("", "## Last contact", "", p.last_contact ? `- ${step(workspace, p.last_contact, names)}` : "- None recorded.");
  out.push("", "## Cautions", "", ...(p.open_cautions.length ? p.open_cautions.map((c) => `- ${caution(c, workspace, names)}`) : ["- None open."]));
  out.push("", "## Recent steps", "", ...(p.recent.length ? p.recent.map((e) => `- ${step(workspace, e, names)}`) : ["- None recorded."]));
  out.push("", "## Open threads", "");
  const threads = [...p.deals.map((d) => `- Deal [${md(d.name ?? d.deal_id)}](/case/${workspace}/${d.deal_id})`), ...p.cases.map((c) => `- Prep case [${md(c.title ?? c.case_id)}](/prep/${c.case_id})`)];
  out.push(...(threads.length ? threads : ["- None."]));
  out.push("", "_Derived from Twenty, case stakeholders and the case event log. Rebuilt every night._");
  return out.join("\n");
}

/** What to show for a lookup: the page for one clear match, the list to choose from when it is ambiguous, or a plain no. */
export function renderLookup(r: LookupResult): string {
  if (r.status === "none") return `No match for "${md(r.query)}" in the ${r.workspace} workspace. ${r.note}`;
  if (r.status === "match") return renderPersonPage(r.candidates[0], r.workspace);
  const rows = r.candidates.map((c, i) => `${i + 1}. **${md(c.name)}**${c.org ? `, ${md(c.org)}` : ""}${c.role ? ` (${md(c.role)})` : ""}: match ${c.confidence.toFixed(2)}${c.last_contact ? `, last contact ${day(c.last_contact.ts)}` : ", no contact recorded"}${c.twenty_id ? `, id ${code(c.twenty_id.slice(0, 8))}` : ""}`);
  return [`Several people could be meant by "${md(r.query)}" in the ${r.workspace} workspace. Ask which one:`, "", ...rows].join("\n");
}

// ---- the case page ----

export const CASE_TIMELINE_MAX = 50;
const PEOPLE_SHOWN_MAX = 30;
export type CaseLine = ContactLine & { people: string[] };
export type CaseRef = { deal_id?: string | null; case_id?: string | null };
export type CaseView = { deal_id: string | null; case_id: string | null; events: CaseLine[]; steps: number; retracted: number; open_cautions: CautionLine[]; people: string[] };

/** The data of one case page, from the workspace's whole event log. Pure: no reads, so it can be tested without I/O. */
export function caseTimeline(events: CaseEvent[], ref: CaseRef, nowMs: number): CaseView {
  const deal_id = ref.deal_id ?? null;
  const case_id = ref.case_id ?? null;
  const here = events.filter((e) => (deal_id ? e.deal_id === deal_id : case_id !== null && e.case_id === case_id));
  const gone = retractedIds(here);
  const seen = here.filter((e) => e.kind !== "retraction" && !gone.has(e.event_id)).map((e, i) => ({ e, i })).sort((a, b) => (a.e.ts < b.e.ts ? 1 : a.e.ts > b.e.ts ? -1 : a.i - b.i)).map((x) => x.e);
  const lines: CaseLine[] = seen.slice(0, CASE_TIMELINE_MAX).map((e) => ({ event_id: e.event_id, ts: e.ts, kind: e.kind, summary: e.summary, source: e.source, provenance: e.provenance, deal_id: e.deal_id, case_id: e.case_id, people: e.people.map((p) => p.name_as_typed) }));
  const open: CautionLine[] = openCautions(here, nowMs).map((e) => ({ event_id: e.event_id, ts: e.ts, summary: e.summary, source: e.source, expires_at: e.expires_at!, caution_owner: e.caution_owner!, deal_id: e.deal_id, case_id: e.case_id, applies_to: "deal_or_case" as const }));
  const people = [...new Set(seen.flatMap((e) => e.people.map((p) => p.name_as_typed)))].slice(0, PEOPLE_SHOWN_MAX);
  return { deal_id, case_id, events: lines, steps: seen.length, retracted: here.filter((e) => gone.has(e.event_id)).length, open_cautions: open, people };
}

/** One case page. `title` is the deal or case name when the directory or case list has it. */
export function renderCasePage(v: CaseView, workspace: string, title: string | null): string {
  const id = (v.deal_id ?? v.case_id)!;
  const names = new Map<string, string | null>([[id, title]]);
  const link = on(workspace, v.deal_id, v.case_id, names).replace(/^ on /, "");
  const out: string[] = [`# ${md(title ?? id)}`, "", `${link[0].toUpperCase()}${link.slice(1)} in the ${workspace} workspace. ${v.steps} step${v.steps === 1 ? "" : "s"} recorded.`];
  if (v.retracted > 0) out.push("", `retracted: ${v.retracted} (logged in error and withdrawn; left out below)`);
  out.push("", "## Open cautions", "", ...(v.open_cautions.length ? v.open_cautions.map((c) => `- ${caution(c, workspace, names, false)}`) : ["- None open."]));
  const row = (e: CaseLine) => `${day(e.ts)} ${e.kind}: ${md(e.summary)} (source ${code(e.source)})${e.people.length ? ` with ${e.people.map(md).join(", ")}` : ""}${e.provenance === "backfill" ? " (recovered from older material)" : ""}`;
  out.push("", "## Timeline", "", ...(v.events.length ? v.events.map((e) => `- ${row(e)}`) : ["- No steps are recorded for this yet."]));
  if (v.steps > v.events.length) out.push(`- ${v.steps - v.events.length} older steps are not shown.`);
  out.push("", "## People involved", "", ...(v.people.length ? v.people.map((n) => `- ${md(n)}`) : ["- None named."]));
  out.push("", "_Derived from the case event log and the Twenty directory. Rebuilt every night._");
  return out.join("\n");
}
