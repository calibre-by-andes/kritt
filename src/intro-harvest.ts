/**
 * Introduction harvest. In the first minutes of a meeting people say who they are: their role, what they own, what they care
 * about most, when they need it and whether they sponsor it. This reads those lines (no model call), keeps the speaker's own
 * words as the quote, and
 *  - puts each person into the live business case as "confirmed in their words" (in memory, like every live overlay change),
 *  - hands the coach a list so it never asks for something the person has just said (src/meeting-memory.ts, asksHarvested).
 * Only client lines count. Only the first INTRO_WINDOW lines of the transcript count: that is the introductions phase.
 * Text is never logged.
 */
import { finalize, normQuote, type BusinessCase, type Person, type Role } from "./business-case-model.ts";
import { nid } from "./ids.ts";
import type { Overlay } from "./live-overlay.ts";

export const HARVEST_KINDS = ["role", "mandate", "priority", "timing", "sponsor"] as const;
export type HarvestKind = (typeof HARVEST_KINDS)[number];
export type Harvested = { speaker: string; kind: HarvestKind; value: string; quote: string };
export type HarvestLine = { side: string; speaker: string; text: string };

export const INTRO_WINDOW = 16;
export const KIND_WORD: Record<HarvestKind, string> = { role: "Role", mandate: "Mandate", priority: "Priority", timing: "Timing", sponsor: "Sponsor" };

const GENERIC = /^(client|buyer|other|unknown|you|spk\d*|speaker\d*)(-\d+)?$/i;
const NAME = String.raw`[A-ZÆØÅÄÖÜ][\p{L}'’-]+`;
const SELF_NAME = new RegExp(String.raw`\b(?:[Mm]y name is|[Ii]'?m called|[Tt]his is|[Jj]eg heter|[Ii] am|[Ii]'m) (${NAME}(?: ${NAME})?)`, "u");
const TITLE = String.raw`(?:head|vp|vice president|director|chief|manager|lead|senior|group|cto|cio|cfo|coo|ceo|cpo|ciso|architect|owner|controller|leder|sjef|direktør)`;
const ROLE = [
  new RegExp(String.raw`\b(?:i am|i'm|i serve as|i work as|my role is|my title is|jeg er) (?:the |our |a |an |en |ny )?((?:${TITLE})\b[^.;!?,]{0,60})`, "i"),
  new RegExp(String.raw`\b(i (?:lead|head|run|manage|oversee) [^.;!?,]{3,60})`, "i"),
  new RegExp(String.raw`\b(jeg leder [^.;!?,]{3,60})`, "i"),
];
const MANDATE = /\b(?:my mandate is|my remit is|i(?:'m| am) responsible for|i(?:'m| am) accountable for|i own|my team (?:is responsible for|owns|runs|looks after)|jeg er ansvarlig for|jeg har ansvar for)\s+([^.;!?]{3,90})/i;
const PRIORITY = /\b(?:my (?:top |main |first )?priority(?: is| this year is)?|our (?:top |main |first )?priority(?: is| this year is)?|this year we(?:'re| are) focused on|we(?:'re| are) focused on|the focus (?:this year )?is|what matters most (?:to me |for us )?is|v[åa]r (?:viktigste )?prioritet er)\s*:?\s*([^.;!?]{3,100})/i;
const WHEN = String.raw`(?:by|before|until|in|within|no later than)\s+(?:the )?(?:end of (?:the )?)?(?:q[1-4]|january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|autumn|fall|winter|next (?:week|month|quarter|year)|(?:the )?(?:year|quarter|month|week)|20\d\d|\d+ (?:weeks?|months?))`;
const TIMING = new RegExp(String.raw`(?:\b(?:we|i) (?:need|have|want|must|plan)(?: to)? [^.;!?]{0,50}|\b(?:decision|go-live|launch|deadline|budget|deploy\w*|roll-?out)\b[^.;!?]{0,40}|\b(?:vi må|vi skal) [^.;!?]{0,40})(${WHEN})`, "i");
const SPONSOR = /\b(?:i(?:'m| am) the (?:executive |business )?sponsor|i sponsor|i(?:'m| am) sponsoring|i own the budget|i hold the budget|i(?:'m| am) the budget (?:owner|holder)|i(?:'ll| will) sign (?:it )?off|i sign off|i(?:'m| am) the decision.?maker|i make the (?:final )?decision|jeg er sponsor|jeg eier budsjettet)\b/i;

const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length >= 6);
const tidy = (v: string) => v.replace(/\s+/g, " ").replace(/[\s,;:]+$/, "").trim().slice(0, 120);

/** Who is speaking: the speaker label when it is a name, otherwise a name the person gave in their own line, otherwise "Client". */
function speakerName(line: HarvestLine, given: Map<string, string>): string {
  const label = String(line.speaker || "").trim();
  if (label && !GENERIC.test(label)) return label.slice(0, 80);
  const self = SELF_NAME.exec(line.text)?.[1];
  if (self && !/^(the|our|a|an|here|just|not)$/i.test(self)) given.set(label.toLowerCase() || "client", self);
  return given.get(label.toLowerCase() || "client") ?? "Client";
}

/** The introductions harvest of a transcript: at most one item per speaker and kind, quotes word for word from the line. */
export function harvestIntros(lines: HarvestLine[], opts: { window?: number } = {}): Harvested[] {
  const window = Math.max(1, opts.window ?? INTRO_WINDOW);
  const out: Harvested[] = [];
  const have = new Set<string>();
  const given = new Map<string, string>();
  lines.slice(0, window).forEach((line) => {
    if (line.side !== "client" || !line.text) return;
    const speaker = speakerName(line, given);
    for (const sentence of sentences(String(line.text))) {
      const found: [HarvestKind, string][] = [];
      const role = ROLE.map((re) => re.exec(sentence)?.[1]).find(Boolean);
      if (role) found.push(["role", tidy(role)]);
      const mandate = MANDATE.exec(sentence)?.[1];
      if (mandate) found.push(["mandate", tidy(mandate)]);
      const priority = PRIORITY.exec(sentence)?.[1];
      if (priority) found.push(["priority", tidy(priority)]);
      const timing = TIMING.exec(sentence)?.[1];
      if (timing) found.push(["timing", tidy(timing)]);
      if (SPONSOR.test(sentence)) found.push(["sponsor", "Sponsor or budget owner"]);
      for (const [kind, value] of found) {
        const key = `${speaker.toLowerCase()}|${kind}`;
        if (have.has(key) || !value) continue;
        have.add(key);
        out.push({ speaker, kind, value, quote: sentence.slice(0, 280) });
      }
    }
  });
  return out;
}

/** The coach's view of the harvest: what each person already said, to be used and not asked again. */
export function harvestContext(items: Harvested[]): string {
  if (!items.length) return "";
  const by = new Map<string, Harvested[]>();
  for (const h of items) by.set(h.speaker, [...(by.get(h.speaker) ?? []), h]);
  const lines = [...by.entries()].map(([who, list]) => `${who}: ${list.map((h) => `${KIND_WORD[h.kind].toLowerCase()} = ${h.value}`).join("; ")}`);
  return `CONFIRMED IN THEIR WORDS in the introductions (use it, never ask for it again):\n${lines.join("\n")}`;
}

/** A person's own cares_about line from what they said. */
const caresOf = (list: Harvested[]) => list.filter((h) => h.kind !== "role" && h.kind !== "sponsor").map((h) => `${KIND_WORD[h.kind]}: ${h.value}`).join("; ").slice(0, 300);

/**
 * The overlay with the harvest folded in: each speaker becomes (or updates) a person in the case, confirmed by their own quote.
 * Returns a new overlay; nothing is saved. An item with no board id or date is never added.
 */
export function withHarvest(o: Overlay, items: Harvested[], boardId: string, date: string): Overlay & { harvest: Harvested[] } {
  if (!items.length) return { ...o, harvest: [] };
  const bc = structuredClone(o.case) as BusinessCase;
  const marks = { ...o.marks };
  const by = new Map<string, Harvested[]>();
  for (const h of items) by.set(h.speaker, [...(by.get(h.speaker) ?? []), h]);
  for (const [name, list] of by) {
    const role = list.find((h) => h.kind === "role");
    const title = role?.value ?? "";
    const sources = list.map((h) => ({ meeting_board_id: boardId, quote: h.quote, date, label: `Said in the introductions (${KIND_WORD[h.kind].toLowerCase()})`, speaker: { name, title } }));
    const roles: Role[] = list.some((h) => h.kind === "sponsor") ? ["sponsor"] : [];
    const existing = bc.people.find((p) => normQuote(p.name) === normQuote(name));
    if (existing) {
      const wasConfirmed = existing.status === "confirmed";
      existing.title ||= title;
      existing.cares_about ||= caresOf(list);
      for (const r of roles) if (!existing.roles.includes(r)) existing.roles.push(r);
      existing.sources.push(...sources.filter((s) => !existing.sources.some((x) => x.quote === s.quote)));
      existing.status = "confirmed";
      existing.last_confirmed_at = date;
      if (!wasConfirmed) marks[existing.id] = "confirmed";
    } else if (name !== "Client") {
      const p: Person = { id: nid("per"), status: "confirmed", sources, last_confirmed_at: date, name, title, roles, cares_about: caresOf(list), layers: [] };
      bc.people.push(p);
      marks[p.id] = "confirmed";
    }
  }
  return { ...o, case: finalize(bc), marks, harvest: items };
}
