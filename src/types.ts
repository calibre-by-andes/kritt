import type { Intent } from "./methodology/intents.ts";
export const FIELDS = [
  "objective",
  "business_issue",
  "problems",
  "fix_view",
  "fit",
  "business_value",
  "personal_value",
  "power",
  "plan",
  "objections",
  "next_advance",
  "differentiation",
  "internal_notes",
] as const;

export type Field = (typeof FIELDS)[number];

export const LABELS = ["GUESS", "MENTIONED", "CONFIRMED", "EVIDENCED", "CO_OWNED"] as const;
export type Label = (typeof LABELS)[number];

export const QUESTION_TYPES = ["OPEN", "PROBE", "CONFIRM", "ANXIETY"] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export type FactorId = "fit" | "value" | "power" | "plan";

export type FieldMeta = {
  field: Field;
  title: string;
  empty: string;
};

export const FIELD_META: FieldMeta[] = [
  {
    field: "objective",
    title: "Objective",
    empty: "No goal yet. Ask what they want, and by when.",
  },
  {
    field: "business_issue",
    title: "Business issue",
    empty: "The gap with today's way of working is still open.",
  },
  {
    field: "problems",
    title: "Problems",
    empty: "No cause yet, and no cost attached to it.",
  },
  {
    field: "fix_view",
    title: "Their view of the fix",
    empty: "We have not heard what a fix must do.",
  },
  {
    field: "fit",
    title: "Differentiated Fit",
    empty: "Nothing yet that matches their need to what only we bring.",
  },
  {
    field: "business_value",
    title: "Business value",
    empty: "No figure, baseline, or cost of leaving it.",
  },
  {
    field: "personal_value",
    title: "Personal value",
    empty: "Nothing on what this means for a person. Hidden from the client unless you share one item.",
  },
  {
    field: "power",
    title: "Power",
    empty: "We do not know who decides, who influences, or whether we can reach them.",
  },
  {
    field: "plan",
    title: "Mutual plan",
    empty: "No milestone with an owner and a date.",
  },
  {
    field: "objections",
    title: "Objections and blockers",
    empty: "No open concern in their words.",
  },
  {
    field: "next_advance",
    title: "Next advance",
    empty: "No single commitment that moves this forward.",
  },
  {
    field: "differentiation",
    title: "Differentiation angles",
    empty: "Not shown to the client. What about us matters to this buyer.",
  },
  {
    field: "internal_notes",
    title: "Internal notes",
    empty: "Private. Never sent to the client view.",
  },
];

export function isField(value: string): value is Field {
  return (FIELDS as readonly string[]).includes(value);
}

export function isLabel(value: string): value is Label {
  return (LABELS as readonly string[]).includes(value);
}

export type Item = {
  id: string;
  board_id: string;
  field: Field;
  text: string;
  client_text: string | null;
  label: Label;
  confidence: number;
  quote_ids: string[];
  stakeholder_id: string | null;
  attrs: Record<string, string | number | boolean | null>;
  /** What the item is evidence of (src/methodology/intents.ts). Written with the item; an item without it reads as its card default. */
  intents?: Intent[];
  status: "active" | "retracted" | "superseded";
  locked_by_owner: boolean;
  shared: boolean;
  share_quotes: boolean;
  previous_text: string | null;
  created_at: string;
  updated_at: string;
};

export type Segment = {
  id: string;
  session_id: string;
  seq: number;
  speaker: string;
  channel: string;
  start_ms: number;
  end_ms: number;
  text: string;
  lang: string;
  stt_confidence: number;
  /** A line a person typed into the meeting (channel "typed"): who typed it. Readers show it as "Note · <typist>", never as something a participant said. */
  typist?: string;
};

export type BoardEvent = {
  seq: number;
  board_id: string;
  item_id: string | null;
  at: string;
  session_time_ms: number | null;
  actor: "model" | "owner" | "client_view";
  op: string;
  before: Item | null;
  after: Item | null;
  reason: string | null;
  quote_ids: string[];
  model_run_id: string | null;
};

export type Suggestion = {
  id: string;
  board_id: string;
  type: QuestionType;
  text: string;
  targets: string | null;
  status: "new" | "asked" | "dismissed";
  created_at: string;
};

export type Proposal = {
  id: string;
  board_id: string;
  item_id: string | null;
  op: ModelOp;
  status: "pending" | "accepted" | "rejected";
  created_at: string;
};

export type QuestionDraft = {
  type: QuestionType;
  text: string;
  targets?: string;
};

export type ModelOp =
  | {
      op: "add_item";
      field: string;
      text: string;
      label?: string;
      confidence?: number;
      quote_ids?: string[];
      quote?: string;
      speaker?: string;
      client_text?: string | null;
    }
  | {
      op: "update_item";
      item_id: string;
      text: string;
      reason?: string;
      quote_ids?: string[];
      quote?: string;
      confidence?: number;
    }
  | {
      op: "raise_label" | "lower_label";
      item_id: string;
      to: string;
      quote_ids?: string[];
      quote?: string;
      reason?: string;
    }
  | {
      op: "retract_item";
      item_id: string;
      reason?: string;
      quote_ids?: string[];
      quote?: string;
    }
  | {
      op: "flag_contradiction";
      item_ids?: string[];
      quote_ids?: string[];
      quote?: string;
      reason?: string;
    }
  | {
      op: "raise_matching" | "retract_matching";
      fields?: string[];
      to?: string;
      quote_ids?: string[];
      quote?: string;
      reason?: string;
    }
  | {
      op: "suggest_questions";
      items?: QuestionDraft[];
    };

export type OwnerOp =
  | { op: "owner_add"; field: string; text: string; label?: string; client_text?: string | null }
  | { op: "owner_edit"; item_id: string; text: string }
  | { op: "set_lock"; item_id: string; locked: boolean }
  | {
      op: "set_share";
      item_id: string;
      shared: boolean;
      share_quotes?: boolean;
      client_text?: string | null;
    };

export type ClientItem = {
  id: string;
  text: string;
  words?: string[];
};

export type ClientSection = {
  key: string;
  heading: string;
  items: ClientItem[];
};

export type ClientView = {
  title: string;
  language: string;
  paused: boolean;
  mode: "live" | "snapshot";
  seq: number;
  sections: ClientSection[];
  /** Branding of the workspace the board's deal belongs to. Set on the server from the board's CRM link; absent on an unlinked board. */
  brand?: string;
};

export type FactorLine = {
  check: string;
  met: boolean;
  item_ids: string[];
};

export type FactorScore = {
  score_vault: number;
  lines: FactorLine[];
};

export type FactorCheck = {
  fit: FactorScore;
  value: FactorScore;
  power: FactorScore;
  plan: FactorScore;
  weakest: FactorId;
  suggestion: string;
  qualified: boolean;
  computed_at: string;
};
