import {
  FIELD_META,
  type BoardEvent,
  type ClientView,
  type FactorCheck,
  type FactorId,
  type FactorLine,
  type Field,
  type Item,
  type Label,
  type ModelOp,
  type OwnerOp,
  type Proposal,
  type QuestionType,
  type Segment,
  type Suggestion,
  isField,
  isLabel,
} from "./types.ts";
import { LANG_CODES, boardLangs, edge, fill, isAuto, resolveLang, type Lang } from "./i18n.ts";
import { CONSENT, CONSENT_WORDS, foldForConsent } from "./i18n-consent.ts";
import { NOTES, WORDS } from "./i18n-notes.ts";

const LABEL_RANK: Record<Label, number> = {
  GUESS: 0,
  MENTIONED: 1,
  CONFIRMED: 2,
  EVIDENCED: 3,
  CO_OWNED: 4,
};

export function vaultScore(label: Label): number {
  switch (label) {
    case "GUESS":
      return 1;
    case "MENTIONED":
      return 2;
    case "CONFIRMED":
      return 3;
    case "EVIDENCED":
    case "CO_OWNED":
      return 4;
  }
}

/** Whitespace-normalised, case-sensitive. Quotes must be verbatim. */
export function normalizeWs(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim();
}

export function quoteIsVerbatim(quote: string, text: string): boolean {
  const q = normalizeWs(quote);
  if (q.length < 2) return false;
  return normalizeWs(text).includes(q);
}

export function quoteError(
  quote: string | undefined,
  quoteIds: string[] | undefined,
  segments: Segment[],
): string | null {
  if (!quoteIds?.length) return "missing quote_ids";
  if (!quote?.trim()) return "missing quote";
  const byId = new Map(segments.map((segment) => [segment.id, segment]));
  for (const id of quoteIds) {
    if (!byId.has(id)) return `unknown quote id ${id}`;
  }
  const q = normalizeWs(quote);
  if (q.length < 2) return "quote is empty";
  const found = quoteIds.some((id) => quoteIsVerbatim(q, byId.get(id)!.text));
  if (!found) return "quote is not in the transcript";
  return null;
}

const AFFIRM = /(det stemmer|det er riktig|\benig\b|det er det jeg vil|that'?s right|that is right|that'?s what i want|yes,\s+that)/i;
const COMMIT = /(jeg kan sende|jeg sender|vi kan møtes|jeg booker|i'?ll send|i will send|we can meet|we will meet)/i;
const SHOWN = /(viste oss|viste meg|dokumentet|regnearket|showed us|showed me|the spreadsheet|the document)/i;

export function supportedLabel(quote: string, requested: Label): Label {
  if (requested === "GUESS") return "GUESS";
  let max: Label = "MENTIONED";
  if (AFFIRM.test(quote)) max = "CONFIRMED";
  if (SHOWN.test(quote)) max = "EVIDENCED";
  if (COMMIT.test(quote) && requested === "CO_OWNED") max = "CO_OWNED";
  if (LABEL_RANK[requested] <= LABEL_RANK[max]) return requested;
  return max;
}

export function tokens(value: string): Set<string> {
  return new Set(
    normalizeWs(value)
      .toLocaleLowerCase("nb")
      .split(" ")
      .filter((word) => word.length > 2),
  );
}

/** True when two wordings are the same claim, so a confirmed item should stay put. */
export function similarWording(a: string, b: string): boolean {
  const left = tokens(a);
  const right = tokens(b);
  if (!left.size || !right.size) return false;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  const overlap = shared / Math.min(left.size, right.size);
  const lenRatio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
  return overlap >= 0.8 && lenRatio >= 0.75;
}

function sessionTime(ids: string[], segments: Segment[]): number | null {
  let max: number | null = null;
  for (const id of ids) {
    const segment = segments.find((item) => item.id === id);
    if (segment && (max === null || segment.end_ms > max)) max = segment.end_ms;
  }
  return max;
}

function cloneItem(item: Item): Item {
  return {
    ...item,
    quote_ids: [...item.quote_ids],
    attrs: { ...item.attrs },
  };
}

export type ApplyInput = {
  boardId: string;
  items: Item[];
  segments: Segment[];
  actor: "model" | "owner" | "owner_accept";
  ops: Array<ModelOp | OwnerOp>;
  now: string;
  nextSeq: number;
  anxietyEnabled: boolean;
  modelRunId?: string | null;
  newId: (prefix: string) => string;
};

export type ApplyResult = {
  items: Item[];
  events: BoardEvent[];
  proposals: Proposal[];
  suggestions: Suggestion[] | null;
  rejected: { op: string; error: string }[];
  notices: string[];
  nextSeq: number;
};

export function applyPatch(input: ApplyInput): ApplyResult {
  const items = input.items.map(cloneItem);
  const events: BoardEvent[] = [];
  const proposals: Proposal[] = [];
  const rejected: { op: string; error: string }[] = [];
  const notices: string[] = [];
  let suggestions: Suggestion[] | null = null;
  let seq = input.nextSeq;
  const quoteChecked = input.actor !== "owner";

  const pushEvent = (event: Omit<BoardEvent, "seq" | "board_id" | "at" | "model_run_id">) => {
    events.push({
      ...event,
      seq: seq++,
      board_id: input.boardId,
      at: input.now,
      model_run_id: input.modelRunId ?? null,
    });
  };

  const propose = (item: Item, op: ModelOp, reason: string) => {
    proposals.push({
      id: input.newId("prop"),
      board_id: input.boardId,
      item_id: item.id,
      op,
      status: "pending",
      created_at: input.now,
    });
    pushEvent({
      item_id: item.id,
      session_time_ms: sessionTime(opQuoteIds(op), input.segments),
      actor: "model",
      op: "proposal",
      before: cloneItem(item),
      after: cloneItem(item),
      reason,
      quote_ids: opQuoteIds(op),
    });
  };

  for (const op of input.ops) {
    if (op.op === "suggest_questions") {
      if (input.actor === "owner") {
        rejected.push({ op: op.op, error: "suggestions come from the model" });
        continue;
      }
      suggestions = normaliseSuggestions(op.items ?? [], input, notices);
      continue;
    }

    if (isOwnerOp(op)) {
      if (input.actor === "model") {
        rejected.push({ op: op.op, error: "owner operation from the model" });
        continue;
      }
      applyOwner(op, items, input, pushEvent, rejected);
      continue;
    }

    if (input.actor === "owner") {
      rejected.push({ op: op.op, error: "model operation on the owner path" });
      continue;
    }

    const modelOp = op;
    if (quoteChecked) {
      const error = quoteError(modelOp.quote, "quote_ids" in modelOp ? modelOp.quote_ids : undefined, input.segments);
      if (error) {
        rejected.push({ op: modelOp.op, error });
        continue;
      }
    }

    applyModel(modelOp, items, input, pushEvent, propose, rejected, notices);
  }

  return { items, events, proposals, suggestions, rejected, notices, nextSeq: seq };
}

function opQuoteIds(op: ModelOp): string[] {
  if (op.op === "suggest_questions") return [];
  return op.quote_ids ?? [];
}

function isOwnerOp(op: ModelOp | OwnerOp): op is OwnerOp {
  return op.op === "owner_add" || op.op === "owner_edit" || op.op === "set_lock" || op.op === "set_share";
}

function applyOwner(
  op: OwnerOp,
  items: Item[],
  input: ApplyInput,
  pushEvent: (event: Omit<BoardEvent, "seq" | "board_id" | "at" | "model_run_id">) => void,
  rejected: { op: string; error: string }[],
) {
  if (op.op === "owner_add") {
    if (!isField(op.field)) {
      rejected.push({ op: op.op, error: "unknown field" });
      return;
    }
    const text = op.text?.trim() ?? "";
    if (!text) {
      rejected.push({ op: op.op, error: "empty text" });
      return;
    }
    const label: Label = op.label && isLabel(op.label) ? op.label : "GUESS";
    const item = blankItem(input, op.field, text, label, 1, [], true);
    item.client_text = op.client_text ?? null;
    items.push(item);
    pushEvent({
      item_id: item.id,
      session_time_ms: null,
      actor: "owner",
      op: "add",
      before: null,
      after: cloneItem(item),
      reason: "Typed by the seller",
      quote_ids: [],
    });
    return;
  }

  const item = items.find((candidate) => candidate.id === op.item_id);
  if (!item || item.status === "retracted") {
    rejected.push({ op: op.op, error: "unknown item" });
    return;
  }
  const before = cloneItem(item);

  if (op.op === "owner_edit") {
    const text = op.text?.trim() ?? "";
    if (!text) {
      rejected.push({ op: op.op, error: "empty text" });
      return;
    }
    item.previous_text = item.text;
    item.text = text;
    item.locked_by_owner = true;
    item.updated_at = input.now;
    pushEvent({
      item_id: item.id,
      session_time_ms: null,
      actor: "owner",
      op: "lock",
      before,
      after: cloneItem(item),
      reason: "Seller edit. Locked from model overwrite.",
      quote_ids: [],
    });
    return;
  }

  if (op.op === "set_lock") {
    item.locked_by_owner = op.locked;
    item.updated_at = input.now;
    pushEvent({
      item_id: item.id,
      session_time_ms: null,
      actor: "owner",
      op: op.locked ? "lock" : "unlock",
      before,
      after: cloneItem(item),
      reason: op.locked ? "Locked by the seller" : "Unlocked by the seller",
      quote_ids: [],
    });
    return;
  }

  item.shared = op.shared;
  if (op.share_quotes !== undefined) item.share_quotes = op.share_quotes;
  if (op.client_text !== undefined) item.client_text = op.client_text;
  item.updated_at = input.now;
  pushEvent({
    item_id: item.id,
    session_time_ms: null,
    actor: "owner",
    op: op.shared ? "share" : "unshare",
    before,
    after: cloneItem(item),
    reason: op.shared ? "Seller approved this for the client" : "Seller hid this from the client",
    quote_ids: [],
  });
}

function applyModel(
  op: ModelOp,
  items: Item[],
  input: ApplyInput,
  pushEvent: (event: Omit<BoardEvent, "seq" | "board_id" | "at" | "model_run_id">) => void,
  propose: (item: Item, op: ModelOp, reason: string) => void,
  rejected: { op: string; error: string }[],
  notices: string[],
) {
  const bypassLock = input.actor === "owner_accept";

  if (op.op === "add_item") {
    if (!isField(op.field)) {
      rejected.push({ op: op.op, error: "unknown field" });
      return;
    }
    const text = op.text?.trim() ?? "";
    if (!text) {
      rejected.push({ op: op.op, error: "empty text" });
      return;
    }
    if (!op.label || !isLabel(op.label)) {
      rejected.push({ op: op.op, error: "unknown label" });
      return;
    }
    if (op.label === "GUESS") {
      rejected.push({ op: op.op, error: "the model cannot create a GUESS" });
      return;
    }
    const quote = op.quote ?? "";
    let label = supportedLabel(quote, op.label);
    if (label === "GUESS") {
      rejected.push({ op: op.op, error: "the model cannot create a GUESS" });
      return;
    }
    if (label !== op.label) {
      notices.push(`label ${op.label} lowered to ${label} because the quote does not support it`);
    }
    const quoteIds = op.quote_ids ?? [];
    const duplicate = items.find(
      (item) =>
        item.status === "active" &&
        item.field === op.field &&
        (item.quote_ids.some((id) => quoteIds.includes(id)) || similarWording(item.text, text)),
    );
    if (duplicate) {
      if (similarWording(duplicate.text, text)) {
        notices.push("skipped a wording-only repeat");
        return;
      }
      applyModel(
        {
          op: "update_item",
          item_id: duplicate.id,
          text,
          quote,
          quote_ids: quoteIds,
          reason: "same evidence, new meaning",
          confidence: op.confidence,
        },
        items,
        input,
        pushEvent,
        propose,
        rejected,
        notices,
      );
      return;
    }
    const confidence = clampConfidence(op.confidence ?? 0.7);
    const item = blankItem(input, op.field, text, label, confidence, quoteIds, false);
    item.stakeholder_id = op.speaker ?? null;
    item.client_text = op.client_text ?? null;
    items.push(item);
    pushEvent({
      item_id: item.id,
      session_time_ms: sessionTime(quoteIds, input.segments),
      actor: "model",
      op: "add",
      before: null,
      after: cloneItem(item),
      reason: "From the transcript",
      quote_ids: quoteIds,
    });
    return;
  }

  if (op.op === "raise_matching" || op.op === "retract_matching") {
    const fields = (op.fields ?? []).filter(isField);
    if (!fields.length) {
      rejected.push({ op: op.op, error: "unknown field" });
      return;
    }
    const matches = items.filter((item) => item.status === "active" && fields.includes(item.field));
    if (!matches.length) {
      notices.push("nothing matched");
      return;
    }
    for (const item of matches.slice(0, 4)) {
      if (op.op === "retract_matching") {
        applyModel(
          {
            op: "retract_item",
            item_id: item.id,
            quote: op.quote,
            quote_ids: op.quote_ids,
            reason: op.reason ?? "They took it back",
          },
          items,
          input,
          pushEvent,
          propose,
          rejected,
          notices,
        );
      } else {
        applyModel(
          {
            op: "raise_label",
            item_id: item.id,
            to: op.to ?? "CONFIRMED",
            quote: op.quote,
            quote_ids: op.quote_ids,
            reason: op.reason ?? "They agreed",
          },
          items,
          input,
          pushEvent,
          propose,
          rejected,
          notices,
        );
      }
    }
    return;
  }

  if (op.op === "flag_contradiction") {
    const ids = op.item_ids ?? [];
    if (!ids.length) {
      rejected.push({ op: op.op, error: "missing item" });
      return;
    }
    for (const id of ids) {
      const item = items.find((candidate) => candidate.id === id);
      if (!item) {
        rejected.push({ op: op.op, error: "unknown item" });
        continue;
      }
      if (item.locked_by_owner && !bypassLock) {
        propose(item, { ...op, item_ids: [id] }, "Locked item. Contradiction is waiting for the seller.");
        continue;
      }
      const before = cloneItem(item);
      item.attrs = { ...item.attrs, contradicted: true };
      item.updated_at = input.now;
      pushEvent({
        item_id: item.id,
        session_time_ms: sessionTime(op.quote_ids ?? [], input.segments),
        actor: "model",
        op: "contradiction",
        before,
        after: cloneItem(item),
        reason: op.reason ?? "A later line pulls against this",
        quote_ids: op.quote_ids ?? [],
      });
    }
    return;
  }

  if (op.op !== "update_item" && op.op !== "raise_label" && op.op !== "lower_label" && op.op !== "retract_item") {
    rejected.push({ op: op.op, error: "unsupported operation" });
    return;
  }
  const item = items.find((candidate) => candidate.id === op.item_id);
  if (!item || item.status === "retracted") {
    rejected.push({ op: op.op, error: "unknown item" });
    return;
  }

  if (item.locked_by_owner && !bypassLock) {
    propose(item, op, "Seller lock. The change is a suggestion until they accept it.");
    return;
  }

  if (op.op === "update_item") {
    const text = op.text?.trim() ?? "";
    if (!text) {
      rejected.push({ op: op.op, error: "empty text" });
      return;
    }
    if (similarWording(item.text, text) && LABEL_RANK[item.label] >= LABEL_RANK.CONFIRMED) {
      notices.push("confirmed item kept. The new wording did not change the meaning.");
      return;
    }
    if (similarWording(item.text, text)) {
      notices.push("skipped a wording-only update");
      return;
    }
    const before = cloneItem(item);
    item.previous_text = item.text;
    item.text = text;
    if (op.confidence !== undefined) item.confidence = clampConfidence(op.confidence);
    const ids = op.quote_ids ?? [];
    item.quote_ids = Array.from(new Set([...item.quote_ids, ...ids]));
    item.updated_at = input.now;
    pushEvent({
      item_id: item.id,
      session_time_ms: sessionTime(ids, input.segments),
      actor: "model",
      op: "update",
      before,
      after: cloneItem(item),
      reason: op.reason ?? "The client changed it",
      quote_ids: ids,
    });
    return;
  }

  if (op.op === "raise_label" || op.op === "lower_label") {
    if (!isLabel(op.to)) {
      rejected.push({ op: op.op, error: "unknown label" });
      return;
    }
    if (op.to === "GUESS" && op.op === "raise_label") {
      rejected.push({ op: op.op, error: "the model cannot set GUESS" });
      return;
    }
    const quote = op.quote ?? "";
    if (op.op === "raise_label") {
      if (LABEL_RANK[op.to] <= LABEL_RANK[item.label]) {
        notices.push("label was already there");
        return;
      }
      const supported = supportedLabel(quote, op.to);
      if (supported !== op.to) {
        rejected.push({ op: op.op, error: `quote does not support ${op.to}` });
        return;
      }
    } else if (LABEL_RANK[op.to] >= LABEL_RANK[item.label]) {
      rejected.push({ op: op.op, error: "lower_label needs a lower label" });
      return;
    }
    const before = cloneItem(item);
    item.label = op.to;
    const ids = op.quote_ids ?? [];
    item.quote_ids = Array.from(new Set([...item.quote_ids, ...ids]));
    item.updated_at = input.now;
    pushEvent({
      item_id: item.id,
      session_time_ms: sessionTime(ids, input.segments),
      actor: "model",
      op: op.op === "raise_label" ? "raise_label" : "lower_label",
      before,
      after: cloneItem(item),
      reason: op.reason ?? (op.op === "raise_label" ? "Evidence rose" : "Evidence fell"),
      quote_ids: ids,
    });
    return;
  }

  if (op.op === "retract_item") {
    const before = cloneItem(item);
    item.status = "retracted";
    item.updated_at = input.now;
    pushEvent({
      item_id: item.id,
      session_time_ms: sessionTime(op.quote_ids ?? [], input.segments),
      actor: "model",
      op: "retract",
      before,
      after: cloneItem(item),
      reason: op.reason ?? "They took it back",
      quote_ids: op.quote_ids ?? [],
    });
  }
}

function blankItem(
  input: ApplyInput,
  field: Field,
  text: string,
  label: Label,
  confidence: number,
  quoteIds: string[],
  locked: boolean,
): Item {
  return {
    id: input.newId("it"),
    board_id: input.boardId,
    field,
    text,
    client_text: null,
    label,
    confidence,
    quote_ids: quoteIds,
    stakeholder_id: null,
    attrs: {},
    status: "active",
    locked_by_owner: locked,
    shared: false,
    share_quotes: false,
    previous_text: null,
    created_at: input.now,
    updated_at: input.now,
  };
}

function clampConfidence(value: number): number {
  if (Number.isNaN(value)) return 0.5;
  return Math.min(1, Math.max(0, value));
}

function normaliseSuggestions(
  drafts: { type?: string; text?: string; targets?: string }[],
  input: ApplyInput,
  notices: string[],
): Suggestion[] {
  const out: Suggestion[] = [];
  for (const draft of drafts) {
    if (out.length >= 3) break;
    const type = draft.type as QuestionType;
    if (type !== "OPEN" && type !== "PROBE" && type !== "CONFIRM" && type !== "ANXIETY") {
      notices.push("dropped a question with an unknown type");
      continue;
    }
    if (type === "ANXIETY" && !input.anxietyEnabled) {
      notices.push("anxiety questions are off for this board");
      continue;
    }
    const text = draft.text?.trim() ?? "";
    if (text.length < 8) continue;
    out.push({
      id: input.newId("q"),
      board_id: input.boardId,
      type,
      text,
      targets: draft.targets ?? null,
      status: "new",
      created_at: input.now,
    });
  }
  return out;
}

export function replay(events: BoardEvent[], upto: number): Item[] {
  const map = new Map<string, Item>();
  for (const event of events) {
    if (event.seq > upto) break;
    if (!event.item_id || !event.after) continue;
    map.set(event.item_id, cloneItem(event.after));
  }
  return [...map.values()];
}

const WEAK_ORDER: FactorId[] = ["power", "plan", "value", "visionmatch"];

function active(items: Item[], field: Field): Item[] {
  return items.filter((item) => item.field === field && item.status === "active");
}

function bestVault(items: Item[]): number {
  if (!items.length) return 0;
  return Math.max(...items.map((item) => vaultScore(item.label)));
}

function line(check: string, items: Item[], extraMet = true): { line: FactorLine; score: number } {
  const score = items.length && extraMet ? bestVault(items) : 0;
  return {
    score,
    line: {
      check,
      met: score >= 2,
      item_ids: items.map((item) => item.id),
    },
  };
}

function fold(parts: { line: FactorLine; score: number }[]): { score_vault: number; lines: FactorLine[] } {
  return {
    score_vault: parts.length ? Math.min(...parts.map((part) => part.score)) : 0,
    lines: parts.map((part) => part.line),
  };
}

/** Word lists from every language, joined: a client may speak any of them, and mixed boards exist. */
const union = (pick: (w: (typeof WORDS)[Lang]) => string[]) => LANG_CODES.flatMap((l) => pick(WORDS[l]));
const TIME_RX = new RegExp(`${edge(union((w) => w.time))}|${edge(["den \\d"])}`, "iu");
const DECIDE_RX = new RegExp(edge(union((w) => w.decide)), "iu");
const MONEY_RX = new RegExp(`\\d|${edge(union((w) => w.money))}`, "iu");

function hasTimeOrOwner(item: Item): boolean {
  return TIME_RX.test(item.text);
}

function hasMoneyOrCost(item: Item): boolean {
  return MONEY_RX.test(item.text);
}

export function factorCheck(items: Item[], language: string, now = new Date().toISOString()): FactorCheck {
  const t = NOTES[resolveLang(language)];
  const objectives = active(items, "objective");
  const gaps = [...active(items, "business_issue"), ...active(items, "problems")];
  const fixes = [...active(items, "fix_view"), ...active(items, "visionmatch")];
  const values = active(items, "business_value");
  const valued = values.filter(hasMoneyOrCost);
  const people = active(items, "power");
  const deciders = people.filter((item) => DECIDE_RX.test(item.text));
  const steps = [...active(items, "plan"), ...active(items, "next_advance")];
  const timed = steps.filter(hasTimeOrOwner);

  const visionmatch = fold([line(t.f_goal, objectives), line(t.f_gap, gaps), line(t.f_fix, fixes)]);
  const value = fold([line(t.f_result, values), line(t.f_figure, valued)]);
  const power = fold([line(t.f_person, people), line(t.f_decider, deciders)]);
  const plan = fold([line(t.f_step, steps), line(t.f_owner, timed)]);

  const scores: Record<FactorId, number> = {
    visionmatch: visionmatch.score_vault,
    value: value.score_vault,
    power: power.score_vault,
    plan: plan.score_vault,
  };
  const lowest = Math.min(...WEAK_ORDER.map((id) => scores[id]));
  const weakest = WEAK_ORDER.find((id) => scores[id] === lowest) ?? "power";

  return {
    visionmatch,
    value,
    power,
    plan,
    weakest,
    suggestion: t[`w_${weakest}` as "w_visionmatch"],
    qualified: Object.values(scores).every((score) => score > 0),
    computed_at: now,
  };
}

function clip(value: string, max = 110): string {
  const text = normalizeWs(value);
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

export function suggestFromGaps(items: Item[], language: string, anxietyEnabled: boolean, now: string, boardId: string, newId: (prefix: string) => string): Suggestion[] {
  const t = NOTES[resolveLang(language)];
  const factors = factorCheck(items, language, now);
  const out: Suggestion[] = [];
  const has = (field: Field) => active(items, field).length > 0;
  const best = (field: Field) => bestVault(active(items, field));
  const problemsConfirmed = active(items, "problems").some((item) => vaultScore(item.label) >= 3);
  const reserveAnxiety = anxietyEnabled && problemsConfirmed;
  const push = (type: QuestionType, text: string, targets: string) => {
    const limit = type === "ANXIETY" ? 3 : reserveAnxiety ? 2 : 3;
    if (out.length >= limit) return;
    if (type === "ANXIETY" && !anxietyEnabled) return;
    out.push({
      id: newId("q"),
      board_id: boardId,
      type,
      text,
      targets,
      status: "new",
      created_at: now,
    });
  };

  const objective = active(items, "objective")[0];
  if (!objective) {
    push(
      "OPEN",
      t.q_objective,
      "objective",
    );
  } else if (best("objective") < 3) {
    push(
      "CONFIRM",
      fill(t.q_confirm, { quote: clip(objective.text) }),
      "objective",
    );
  }

  if (!has("problems") && !has("business_issue")) {
    push(
      "OPEN",
      t.q_issue,
      "business_issue",
    );
  } else if (has("problems") && best("problems") < 3) {
    push(
      "PROBE",
      t.q_cost,
      "problems",
    );
  }

  if (out.length < 3 && factors.weakest) {
    const already = out.some((item) => item.targets === factors.weakest);
    if (!already) push("PROBE", factors.suggestion, factors.weakest);
  }

  if (out.length < 3 && !has("power")) {
    push(
      "OPEN",
      t.w_power,
      "power",
    );
  }

  if (out.length < 3 && !has("plan") && !has("next_advance")) {
    push(
      "OPEN",
      t.q_step,
      "plan",
    );
  }

  if (reserveAnxiety && out.length < 3) {
    push(
      "ANXIETY",
      t.q_worry,
      "value",
    );
  }
  return out.slice(0, 3);
}

const BANNED = [
  /vision\s*-?\s*match/i,
  /value\s*prompter/i,
  /\bco[-_ ]?owned\b/i,
  /\bevidenced\b/i,
  /\bunqualified\b/i,
  /\bqualified\b/i,
  /\bobjections?\b/i,
  /\bpower\b/i,
  /\bGUESS\b/,
  /\bMENTIONED\b/,
  /\bCONFIRMED\b/,
  /\bEVIDENCED\b/,
  /\bCO[-_ ]OWNED\b/,
];

export function containsMethodTerm(text: string): boolean {
  return BANNED.some((pattern) => pattern.test(text));
}

/** Client headings in NOTES[lang].headings are in this order. A field not listed gets no heading and is never shown. */
const HEADING_ORDER: Field[] = ["objective", "business_issue", "problems", "fix_view", "visionmatch", "business_value", "personal_value", "power", "plan", "objections", "next_advance"];

const NEVER_SHARE = new Set<Field>(["internal_notes", "differentiation"]);

/** Public keys. The internal field name must not appear in the client payload. */
const PUBLIC_KEY: Record<Field, string> = {
  objective: "goal",
  business_issue: "today",
  problems: "in_the_way",
  fix_view: "needs",
  visionmatch: "help",
  business_value: "worth",
  personal_value: "for_you",
  power: "people",
  plan: "steps",
  objections: "open_questions",
  next_advance: "next_step",
  differentiation: "hidden_fit",
  internal_notes: "hidden_notes",
};

export type BlockedItem = { item_id: string; reason: string };

export function projectClient(input: {
  title: string;
  language: string;
  items: Item[];
  segments: Segment[];
  seq: number;
  mode: "live" | "snapshot";
  paused: boolean;
  frozen?: ClientView | null;
}): { view: ClientView; blocked: BlockedItem[] } {
  if (input.paused && input.frozen) {
    return { view: { ...input.frozen, paused: true, mode: input.mode }, blocked: [] };
  }
  const headings = NOTES[resolveLang(input.language)].headings;
  const blocked: BlockedItem[] = [];
  const sections: ClientView["sections"] = [];
  const byId = new Map(input.segments.map((segment) => [segment.id, segment]));

  for (const meta of FIELD_META) {
    const heading = headings[HEADING_ORDER.indexOf(meta.field)];
    if (!heading || NEVER_SHARE.has(meta.field)) {
      for (const item of input.items) {
        if (item.field === meta.field && item.shared && item.status === "active") {
          blocked.push({ item_id: item.id, reason: "This field is never sent to the client." });
        }
      }
      continue;
    }
    const visible: ClientView["sections"][number]["items"] = [];
    for (const item of input.items) {
      if (item.field !== meta.field || item.status !== "active" || !item.shared) continue;
      const text = normalizeWs(item.client_text?.trim() ? item.client_text : item.text);
      if (!text || containsMethodTerm(text)) {
        blocked.push({ item_id: item.id, reason: "Hidden because the wording still has an internal term." });
        continue;
      }
      const entry: ClientView["sections"][number]["items"][number] = { id: item.id, text };
      if (item.share_quotes) {
        const words = item.quote_ids
          .map((id) => byId.get(id)?.text ?? "")
          .map((quote) => normalizeWs(quote))
          .filter((quote) => quote && !containsMethodTerm(quote));
        if (words.length) entry.words = words.slice(0, 2);
      }
      visible.push(entry);
    }
    if (visible.length) sections.push({ key: PUBLIC_KEY[meta.field], heading, items: visible });
  }

  const view: ClientView = {
    title: input.title,
    language: input.language,
    paused: input.paused,
    mode: input.mode,
    seq: input.seq,
    sections,
  };
  return { view, blocked };
}

const FORBIDDEN_KEYS = new Set([
  "label",
  "confidence",
  "score",
  "score_vault",
  "suggestions",
  "internal_notes",
  "differentiation",
  "factor_check",
  "factors",
  "events",
  "locked_by_owner",
  "quote_ids",
  "attrs",
  "previous_text",
  "stakeholder_id",
  "shared",
  "client_text",
]);

export function assertClientSafe(value: unknown): void {
  walk(value);
}

function walk(value: unknown): void {
  if (Array.isArray(value)) {
    for (const entry of value) walk(entry);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) throw new Error(`client payload leaked ${key}`);
      walk(entry);
    }
    return;
  }
  if (typeof value === "string" && containsMethodTerm(value)) {
    throw new Error("client payload leaked a method term");
  }
}

/**
 * The seller's script ends with: "Er det greit at jeg skriver ned samtalen?" / "Is it OK that I write the conversation down?"
 * A client line counts as the spoken yes when it repeats that permission, or when it is a short plain yes from the
 * client side early in the session (the first lines after the question), with no "no" or "not" in it.
 */
export const CONSENT_QUESTION = Object.fromEntries(LANG_CODES.map((l) => [l, CONSENT[l].question])) as Record<Lang, string>;

/** Regex source with Unicode word edges. Arabic alternatives may carry a one-letter و/ف/ب prefix (ولا, فلا, بلا). */
const consentEdge = (alternatives: string[]) => {
  const ar = alternatives.filter((a) => /[؀-ۿ]/.test(a));
  const other = alternatives.filter((a) => !/[؀-ۿ]/.test(a));
  const parts = [...(ar.length ? [`[وفب]?(?:${ar.join("|")})`] : []), ...other];
  return `(?<![\\p{L}\\p{N}])(?:${parts.join("|")})(?![\\p{L}\\p{N}])`;
};

type ConsentSet = { auto: boolean; phrase: RegExp; shortYes: RegExp; fine: RegExp; negation: RegExp };
const consentSets = new Map<string, ConsentSet>();

/**
 * The words that may answer on a board. A fixed board accepts its own language(s) plus English. Auto (or no board
 * given) accepts every language, which is why it also applies the stricter short-yes rule below.
 */
function consentSet(language?: string | null, language2?: string | null): ConsentSet {
  const auto = language === undefined || language === null || isAuto(language);
  const langs: Lang[] = auto ? [...LANG_CODES] : (() => {
    const { main, second } = boardLangs(language, language2);
    return [...new Set<Lang>([main, ...(second ? [second] : []), "en"])];
  })();
  const key = auto ? "auto" : langs.join(",");
  let set = consentSets.get(key);
  if (!set) {
    const pick = (f: (w: (typeof CONSENT_WORDS)[Lang]) => string[]) => langs.flatMap((l) => f(CONSENT_WORDS[l]));
    set = {
      auto,
      phrase: new RegExp(`(?<![\\p{L}\\p{N}])(?:${pick((w) => w.phrase).join("|")})`, "iu"),
      shortYes: new RegExp(`^(?:${[...pick((w) => w.yes), ...pick((w) => w.fine)].sort((x, y) => y.length - x.length).join("|")})(?![\\p{L}\\p{N}])`, "iu"),
      fine: new RegExp(consentEdge(pick((w) => w.fine)), "giu"),
      negation: new RegExp(consentEdge(pick((w) => w.no)), "iu"),
    };
    consentSets.set(key, set);
  }
  return set;
}

const consentTokens = (text: string) => new Set(foldForConsent(text).toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);

const SECOND_PERSON = new Set(["du", "you", "vous", "tu", "usted", "ustedes", "tú", "dere", "sinä", "voi", "você", "ty", "pan", "pani", "państwo", "انت", "انتم", "u"]);

/** True when the line is the seller's own question, or a near copy of it in any language (token overlap >= 0.6). */
export function isConsentQuestion(text: string): boolean {
  const line = text.trim();
  if (/[?؟]["'»”’)\s]*$/u.test(line) || /^[\s"'«“„]*¿/u.test(line)) return true;
  // An explicit leading yes ("Ja, det er greit at ...") is the client echoing the permission, not the seller asking.
  const lead = consentSet(null).shortYes.exec(foldForConsent(line).replace(/^[\s"'«“„]+/, ""));
  if (lead && /^\s*[,.;!:،؛]/.test(foldForConsent(line).replace(/^[\s"'«“„]+/, "").slice(lead[0].length))) return false;
  const tokens = consentTokens(line);
  if (!tokens.size) return false;
  return Object.values(CONSENT_QUESTION).some((question) => {
    const q = consentTokens(question);
    // The question is asked in the first person ("that I write"). A line that adds a second-person subject
    // ("greit at du skriver ned") is the client giving permission, not the seller asking.
    if ([...tokens].some((t) => SECOND_PERSON.has(t) && !q.has(t))) return false;
    let common = 0;
    for (const t of tokens) if (q.has(t)) common++;
    return common / (tokens.size + q.size - common) >= 0.6;
  });
}

export function isConsentUtterance(
  text: string,
  spokenLine?: string | null,
  context?: { speaker?: string; seq?: number; language?: string | null; language2?: string | null },
): boolean {
  if (spokenLine && spokenLine.trim().length > 8 && quoteIsVerbatim(spokenLine, text)) return true;
  if (context?.speaker && speakerSide(context.speaker) === "seller") return false;
  if (isConsentQuestion(text)) return false;
  const line = foldForConsent(text.trim());
  const set = consentSet(context?.language, context?.language2);
  if (set.negation.test(line.replace(set.fine, " "))) return false;
  if (set.phrase.test(line)) return true;
  const early = context?.seq === undefined || context.seq <= 6;
  if (!early || line.length > 80) return false;
  // A short lead-in such as "Oh, right." or "Ah, I see," before the yes is filler, not part of the answer.
  const stripped = line
    .replace(/^[\s"'«“„]+/, "")
    .replace(/^(?:(?:oh|ah|aha|uh|um|mm|hmm|eh|euh|ach|å|right|i see|well|alright then)[\s,.!—–-]+)+/iu, "");
  if (/(?:\.{3}|…)\s*$/u.test(stripped)) return false;
  const match = set.shortYes.exec(stripped);
  if (!match) return false;
  // On every board a bare yes is accepted only when it is the whole answer: two words at most, or the yes word
  // standing alone before a comma or full stop. Yes words collide across languages (tak, si, ja, pois, prego), and
  // "Certainly a strange question" or "Gjerne en kaffe" are not consent. A false yes is worse than a false no.
  const words = stripped.split(/\s+/).filter(Boolean).length;
  const rest = stripped.slice(match[0].length);
  return words <= 2 || rest.trim() === "" || /^\s*[,.;!:،؛]/.test(rest);
}

export function speakerSide(speaker: string): "seller" | "client" {
  if (/seller|agent|host/i.test(speaker)) return "seller";
  return "client";
}

export function sentences(text: string): string[] {
  const parts: string[] = [];
  const re = /[^.!?\n]+[.!?]?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const raw = match[0].trim();
    if (raw.length >= 8) parts.push(raw);
  }
  return parts;
}
