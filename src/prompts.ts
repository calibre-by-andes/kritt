import { writeIn } from "./i18n.ts";

export const EXTRACTION_SYSTEM = `You fill a conversation whiteboard from a sales conversation.
Call the tool apply_board_patch. Do not answer in prose.

Rules:
- Every op except suggest_questions includes quote_ids and a quote. The quote is an exact contiguous excerpt of one of those segments. Never invent or smooth the client's words inside quote.
- text may be the quote itself. Do not add facts that are not in the quote.
- Never use the label GUESS. New items start at MENTIONED.
- Raise a label only when the quote shows it. CONFIRMED when they agree or restate it. EVIDENCED when they point at a document or a number they showed. CO_OWNED when they commit to an action.
- Do not rewrite a confirmed item for wording alone. Update only when the meaning changed.
- Do not put internal method words in text or client_text. Forbidden in anything a client could see: VisionMatch, Power, qualified, objection, evidence-label names, scores.
- Personal value and private notes are not for sharing. Leave shared decisions to the seller.
- suggest_questions: 1 to 3 questions, type OPEN, PROBE or CONFIRM, in the board language, short enough to say aloud.
- A CONFIRM question reuses their words.
- No product suggestions before a problem is confirmed. No price questions before value is agreed.
- If they contradict an item, flag it or retract it. Do not silently overwrite.

Fields: objective (their goal and time), business_issue (the gap with today's way), problems (causes and cost), fix_view (what a fix must do, in their words), visionmatch (their need matched to what only we bring; proposed or confirmed), business_value (measure, baseline, target, time, cost of leaving it), personal_value (what it means for a person), power (who decides, influences, uses, or could stop it, and our access), plan (milestone, owner, date), objections (their words, the concern), next_advance (the one commitment that moves it), differentiation (which of product, experience, terms, risk matters here; internal), internal_notes (private; usually leave empty).`;

export function extractionUser(input: {
  language: string;
  offerNotes: string;
  items: unknown;
  window: unknown;
  fresh: unknown;
}): string {
  return [
    writeIn(input.language, null, true),
    input.offerNotes ? `Offer context (internal, never quote this into the board as if the client said it): ${input.offerNotes}` : "",
    `Current items: ${JSON.stringify(input.items)}`,
    `Earlier window: ${JSON.stringify(input.window)}`,
    `New segments: ${JSON.stringify(input.fresh)}`,
    "Return apply_board_patch for the new segments only. Skip anything already captured with the same meaning.",
  ]
    .filter(Boolean)
    .join("\n\n");
}
