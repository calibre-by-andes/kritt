import { sentences, speakerSide } from "./domain.ts";
import type { Field, ModelOp, Segment } from "./types.ts";

const CONSENT = /skrives ned|write (this|the conversation) down|notatbrett|i agree to the notes|fine for you to write this down/i;

type Special = "confirm_main" | "confirm_vision" | "retract_problem";

export function mockExtract(segments: Segment[]): ModelOp[] {
  const ops: ModelOp[] = [];
  const ordered = [...segments].sort((a, b) => a.start_ms - b.start_ms || a.seq - b.seq);
  for (const segment of ordered) {
    const side = speakerSide(segment.speaker);
    for (const sentence of sentences(segment.text)) {
      if (CONSENT.test(sentence)) continue;
      const special = specialKind(sentence, side);
      if (special === "confirm_main") {
        ops.push({
          op: "raise_matching",
          fields: ["objective", "business_issue"],
          to: "CONFIRMED",
          quote: sentence,
          quote_ids: [segment.id],
          reason: "They agreed, in their words",
        });
        continue;
      }
      if (special === "confirm_vision") {
        ops.push({
          op: "raise_matching",
          fields: ["visionmatch"],
          to: "CONFIRMED",
          quote: sentence,
          quote_ids: [segment.id],
          reason: "They confirmed the match",
        });
        const extra = fieldsFor(sentence, "client").filter((field) => field !== "visionmatch");
        for (const field of extra) ops.push(add(field, sentence, segment));
        continue;
      }
      if (special === "retract_problem") {
        ops.push({
          op: "retract_matching",
          fields: ["problems"],
          quote: sentence,
          quote_ids: [segment.id],
          reason: "They said this is not a problem",
        });
        continue;
      }
      for (const field of fieldsFor(sentence, side)) ops.push(add(field, sentence, segment));
    }
  }
  return ops;
}

function add(field: Field, sentence: string, segment: Segment): ModelOp {
  return {
    op: "add_item",
    field,
    text: sentence,
    label: labelFor(field, sentence),
    confidence: 0.78,
    quote: sentence,
    quote_ids: [segment.id],
    speaker: segment.speaker,
  };
}

function specialKind(sentence: string, side: "seller" | "client"): Special | null {
  if (side !== "client") return null;
  const text = sentence.toLocaleLowerCase("nb");
  if (/ikke et problem|not a problem|glem det/.test(text)) return "retract_problem";
  if (/(det er det jeg vil ha|that'?s what i want)/.test(text)) return "confirm_vision";
  if (/^(ja[, ]+)?(det stemmer|det er riktig|that'?s right|that is right|yes, that'?s right)\b/.test(text) && text.length < 64) {
    return "confirm_main";
  }
  return null;
}

function fieldsFor(sentence: string, side: "seller" | "client"): Field[] {
  const text = sentence.toLocaleLowerCase("nb");
  if (side === "seller") {
    if (sentence.includes("?")) return [];
    if (/annerledes|differently|det vi gjør|what we do differently|own name|eget navn|kundelisten|customer list/.test(text)) {
      return ["differentiation", "visionmatch"];
    }
    return [];
  }
  if (/usikker|for dyrt|rekker det|not sure|too expensive|too long|before january|før jul hvis/.test(text)) {
    return ["objections"];
  }
  const fields: Field[] = [];
  if (/god løsning|må vise|must be able|has to let|need it to|a good solution|ikke enda en portal|not another portal|på mobil/.test(text)) {
    fields.push("fix_view");
  }
  if (/jeg kan sende|jeg sender|i'?ll send|i will send/.test(text)) fields.push("next_advance");
  if (/vi kan møtes|we can meet|på fredag|on friday|tirsdag|tuesday|neste uke|next week|ett møte|one meeting/.test(text)) {
    fields.push("plan");
  }
  if (/jeg bestemmer|i decide|i sign|eier lokalet|blander seg|my partner owns|doesn't get involved|does not get involved/.test(text)) {
    fields.push("power");
  }
  if (/kveldene|ungene|evenings|the kids|peace of mind|instead of being home|hjemme med/.test(text)) {
    fields.push("personal_value");
  }
  const decisionLimit = /bestemmer|i decide|i sign/.test(text);
  if (!decisionLimit && (/koster|verdt|worth|cost us|miss out|mister/.test(text) || /\btusen\b|kroner|\bpounds\b/.test(text))) {
    fields.push("business_value");
  }
  if ((/vil ha|we want|our goal|målet|the goal/.test(text)) && (/prosent|omsetning|more |mer |revenue|sales|bookings/.test(text))) {
    fields.push("objective");
  }
  if (/i dag|today|finner ikke|can't find|cannot find|don't find|do not find|hard because|står i gata/.test(text)) {
    fields.push("business_issue");
  }
  if (/roten|the root|taper|we lose|ligger i|the real issue|in a folder|en mappe/.test(text)) fields.push("problems");
  return unique(fields).slice(0, 3);
}

function labelFor(field: Field, sentence: string): "MENTIONED" | "CO_OWNED" {
  if ((field === "next_advance" || field === "plan") && /(jeg kan sende|jeg sender|vi kan møtes|i'?ll send|i will send|we can meet)/i.test(sentence)) {
    return "CO_OWNED";
  }
  return "MENTIONED";
}

function unique(fields: Field[]): Field[] {
  return [...new Set(fields)];
}
