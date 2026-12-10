// CRM fields for get_crm_update and get_meeting_summary, read from a board's notes by one fast-model call.
// Works in any language: the model reads the notes and returns each field with a verbatim quote, and a field whose quote
// is not found in the notes is dropped. With no model (mock mode) or on any failure the fields are empty, never guessed.
// The result is cached per board until a note changes.
import { createHash } from "node:crypto";
import type { AppConfig } from "./config.ts";
import type { Field } from "./types.ts";

export type Owner = "seller" | "client" | "both";
export type Influence = "decider" | "blocker" | "user" | "influencer" | "unknown";

export type CrmFields = {
  next_step: { owner_role: Owner | null; due_date: string | null; due_text: string | null };
  amount_mentioned: { amount: string; quote: string; label: string | null } | null;
  close_date_mentioned: { date: string | null; text: string; quote: string } | null;
  contacts: { role: string; influence: Influence; quote: string }[];
};

export const EMPTY_FIELDS: CrmFields = { next_step: { owner_role: null, due_date: null, due_text: null }, amount_mentioned: null, close_date_mentioned: null, contacts: [] };
export const emptyFields = (): CrmFields => structuredClone(EMPTY_FIELDS);

/** A note as the extractor sees it. */
export type NoteInput = { id: string; field: Field; text: string; label: string; created_at: string; status: string };

export interface CrmFieldsSource {
  name: "mock" | "claude";
  /** available is false when the fields are empty because no model ran or the call failed. */
  get(boardId: string, notes: NoteInput[], nextStepItemId: string | null, today?: string): Promise<{ fields: CrmFields; available: boolean }>;
}

/** The day of the latest meeting (YYYY-MM-DD), for resolving "next Monday" in its notes. Undefined when no session has a start time. */
export function meetingDay(sessions: { started_at: string | null }[]): string | undefined {
  const day = sessions.map((s) => s.started_at?.slice(0, 10) ?? "").filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1);
  return day || undefined;
}

const FIELDS_READ: Field[] = ["business_value", "problems", "objective", "business_issue", "objections", "plan", "next_advance", "power"];
const MAX_NOTES = 60;
const CACHE_BOARDS = 300;
const INFLUENCE = ["decider", "blocker", "user", "influencer", "unknown"] as const;

const SYSTEM = `You read a salesperson's notes from a customer meeting and report CRM fields. The notes may be in any language; read them in that language.
Report a field only when the notes state it. Never infer, estimate or convert. For every field give "quote": an exact, contiguous copy of the words from one note that support it, in the note's own language. If you cannot quote it, leave the field out.
- next_step: for the note marked NEXT STEP, who must act (seller = our side, client = their side, both, or unknown), the due date as YYYY-MM-DD only when the notes give a day you can resolve with today's date, and due_text, the date words as written.
- amount_mentioned: a deal value, budget or price someone said, as written (keep currency and unit).
- close_date_mentioned: a decision, signing or go-live date someone said (date as YYYY-MM-DD when resolvable; text as written).
- contacts: people involved, by role or title only, never by name, with their influence: decider, blocker, user, influencer or unknown.
Always call report_crm_fields.`;

const TOOL = {
  name: "report_crm_fields",
  description: "Report the CRM fields stated in the notes, each with a verbatim quote.",
  input_schema: {
    type: "object",
    properties: {
      next_step: {
        type: "object",
        properties: {
          owner_role: { type: "string", enum: ["seller", "client", "both", "unknown"] },
          due_date: { type: "string", description: "YYYY-MM-DD or empty" },
          due_text: { type: "string" },
          quote: { type: "string" },
        },
      },
      amount_mentioned: { type: "object", properties: { amount: { type: "string" }, quote: { type: "string" } }, required: ["amount", "quote"] },
      close_date_mentioned: { type: "object", properties: { date: { type: "string" }, text: { type: "string" }, quote: { type: "string" } }, required: ["text", "quote"] },
      contacts: {
        type: "array",
        items: { type: "object", properties: { role: { type: "string" }, influence: { type: "string", enum: [...INFLUENCE] }, quote: { type: "string" } }, required: ["role", "influence", "quote"] },
      },
    },
  },
} as const;

type Raw = {
  next_step?: { owner_role?: string; due_date?: string; due_text?: string; quote?: string };
  amount_mentioned?: { amount?: string; quote?: string };
  close_date_mentioned?: { date?: string; text?: string; quote?: string };
  contacts?: { role?: string; influence?: string; quote?: string }[];
};

const squash = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
const text = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const isoDay = (value: unknown): string | null => {
  const day = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day) ? day : null;
};

/** Keep only what the notes support: every kept field's quote must appear verbatim in a note. */
export function verifyFields(raw: Raw, notes: NoteInput[]): CrmFields {
  const haystack = notes.map((n) => squash(n.text));
  const quoted = (quote: unknown) => {
    const q = squash(text(quote, 400));
    return q.length >= 3 && haystack.some((h) => h.includes(q)) ? text(quote, 240) : null;
  };
  const out = emptyFields();
  const next = raw.next_step;
  if (next && quoted(next.quote)) {
    out.next_step.owner_role = next.owner_role === "seller" || next.owner_role === "client" || next.owner_role === "both" ? next.owner_role : null;
    out.next_step.due_date = isoDay(next.due_date);
    out.next_step.due_text = text(next.due_text, 60) || null;
  }
  const amount = raw.amount_mentioned;
  const amountQuote = amount && quoted(amount.quote);
  if (amount && amountQuote && text(amount.amount, 60)) {
    const q = squash(amountQuote);
    out.amount_mentioned = { amount: text(amount.amount, 60), quote: amountQuote, label: notes.find((n) => squash(n.text).includes(q))?.label ?? null };
  }
  const close = raw.close_date_mentioned;
  const closeQuote = close && quoted(close.quote);
  if (close && closeQuote && text(close.text, 60)) out.close_date_mentioned = { date: isoDay(close.date), text: text(close.text, 60), quote: closeQuote };
  const seen = new Set<string>();
  for (const c of Array.isArray(raw.contacts) ? raw.contacts.slice(0, 12) : []) {
    const role = text(c?.role, 80);
    const quote = quoted(c?.quote);
    const influence = (INFLUENCE as readonly string[]).includes(String(c?.influence)) ? (c!.influence as Influence) : "unknown";
    if (!role || !quote || seen.has(`${role.toLowerCase()}|${influence}`)) continue;
    seen.add(`${role.toLowerCase()}|${influence}`);
    out.contacts.push({ role, influence, quote });
  }
  return out;
}

/** Notes the model reads: active items from the cards that carry deal facts, newest first, capped. */
export function notesForFields(items: { id: string; field: Field; text: string; label: string; created_at: string; status: string }[]): NoteInput[] {
  return items
    .filter((item) => item.status === "active" && FIELDS_READ.includes(item.field))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
    .slice(0, MAX_NOTES);
}

export function createCrmFields(config: AppConfig, fetchImpl: typeof fetch = (...args) => fetch(...args)): CrmFieldsSource {
  if (!config.anthropicKey) return { name: "mock", get: async () => ({ fields: emptyFields(), available: false }) };
  const cache = new Map<string, { key: string; fields: CrmFields }>();
  const inflight = new Map<string, Promise<{ fields: CrmFields; available: boolean }>>();

  async function ask(notes: NoteInput[], nextStepItemId: string | null, today: string): Promise<CrmFields> {
    const lines = notes.map((n) => `[${n.id}] (${n.field})${n.id === nextStepItemId ? " NEXT STEP" : ""}: ${text(n.text, 400)}`);
    const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: AbortSignal.timeout(config.extractTimeoutMs),
      headers: { "content-type": "application/json", "x-api-key": config.anthropicKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: config.modelFast,
        max_tokens: 1200,
        system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
        tools: [TOOL],
        tool_choice: { type: "tool", name: TOOL.name },
        messages: [{ role: "user", content: `Today is ${today}.\n\nNotes:\n${lines.join("\n")}` }],
      }),
    });
    if (!response.ok) throw new Error(`Claude ${response.status}`);
    const payload = (await response.json()) as { content?: { type: string; name?: string; input?: Raw }[] };
    const tool = (payload.content ?? []).find((block) => block.type === "tool_use" && block.name === TOOL.name);
    if (!tool?.input) throw new Error("Claude did not call report_crm_fields");
    return verifyFields(tool.input, notes);
  }

  return {
    name: "claude",
    async get(boardId, notes, nextStepItemId, todayOverride) {
      const today = todayOverride ?? new Date().toISOString().slice(0, 10);
      if (!notes.length) return { fields: emptyFields(), available: true };
      const key = createHash("sha256").update(JSON.stringify([nextStepItemId, todayOverride ?? null, notes.map((n) => [n.id, n.field, n.text])])).digest("hex");
      const hit = cache.get(boardId);
      if (hit?.key === key) return { fields: structuredClone(hit.fields), available: true };
      const flightKey = `${boardId}|${key}`;
      let flight = inflight.get(flightKey);
      if (!flight) {
        flight = ask(notes, nextStepItemId, today)
          .then((fields) => {
            if (cache.size >= CACHE_BOARDS && !cache.has(boardId)) cache.delete(cache.keys().next().value as string);
            cache.set(boardId, { key, fields });
            return { fields, available: true };
          })
          .catch((error) => {
            console.error("crm fields failed:", error instanceof Error ? error.name : "error");
            return { fields: emptyFields(), available: false }; // a failure is not cached: the next call tries again
          })
          .finally(() => inflight.delete(flightKey));
        inflight.set(flightKey, flight);
      }
      const done = await flight;
      return { fields: structuredClone(done.fields), available: done.available };
    },
  };
}
