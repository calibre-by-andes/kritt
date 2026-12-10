import "./legacy-seats.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { applyPatch, assertClientSafe, factorCheck, projectClient, quoteIsVerbatim, suggestFromGaps } from "../src/domain.ts";
import { loadFixture } from "../src/fixtures.ts";
import { mockExtract } from "../src/mock-extract.ts";
import type { Item, ModelOp, Segment } from "../src/types.ts";

function seg(id: string, text: string, start = 0): Segment {
  return {
    id,
    session_id: "ses",
    seq: start + 1,
    speaker: "client-1",
    channel: "mic",
    start_ms: start,
    end_ms: start + 1000,
    text,
    lang: "nb",
    stt_confidence: 0.9,
  };
}

let n = 0;
const newId = (prefix: string) => `${prefix}_${++n}`;

function run(items: Item[], segments: Segment[], ops: Array<ModelOp | { op: "owner_edit"; item_id: string; text: string } | { op: "owner_add"; field: string; text: string; label?: string }>, actor: "model" | "owner" | "owner_accept" = "model") {
  return applyPatch({
    boardId: "brd",
    items,
    segments,
    actor,
    ops,
    now: "2026-11-14T08:00:00.000Z",
    nextSeq: 1,
    anxietyEnabled: false,
    newId,
  });
}

test("a quote must be verbatim in the named segment", () => {
  const segments = [seg("s1", "Vi vil ha tretti prosent mer omsetning i desember.")];
  assert.equal(quoteIsVerbatim("tretti prosent mer", segments[0].text), true);
  const bad = run([], segments, [
    {
      op: "add_item",
      field: "objective",
      text: "They want growth",
      label: "MENTIONED",
      quote: "they want thirty percent more sales",
      quote_ids: ["s1"],
    },
  ]);
  assert.equal(bad.items.length, 0);
  assert.equal(bad.rejected[0]?.error, "quote is not in the transcript");

  const missing = run([], segments, [
    {
      op: "add_item",
      field: "objective",
      text: "Vi vil ha tretti prosent mer omsetning i desember.",
      label: "MENTIONED",
      quote: "tretti prosent mer",
      quote_ids: ["s-nope"],
    },
  ]);
  assert.match(missing.rejected[0]?.error ?? "", /unknown quote id/);

  const good = run([], segments, [
    {
      op: "add_item",
      field: "objective",
      text: "Vi vil ha tretti prosent mer omsetning i desember.",
      label: "MENTIONED",
      quote: "tretti prosent mer omsetning",
      quote_ids: ["s1"],
    },
  ]);
  assert.equal(good.rejected.length, 0);
  assert.equal(good.items[0]?.field, "objective");
  assert.equal(good.items[0]?.quote_ids[0], "s1");
});

test("the model cannot file a guess, and the seller can", () => {
  const segments = [seg("s1", "Vi vil ha mer omsetning.")];
  const model = run([], segments, [
    { op: "add_item", field: "objective", text: "a guess", label: "GUESS", quote: "mer omsetning", quote_ids: ["s1"] },
  ]);
  assert.equal(model.items.length, 0);
  assert.match(model.rejected[0]?.error ?? "", /GUESS/);

  const owner = run([], segments, [{ op: "owner_add", field: "objective", text: "Prep: they may want December growth", label: "GUESS" }], "owner");
  assert.equal(owner.items[0]?.label, "GUESS");
  assert.equal(owner.items[0]?.locked_by_owner, true);
  assert.equal(owner.items[0]?.quote_ids.length, 0);
});

test("a seller edit locks the item and the model can only propose", () => {
  const segments = [seg("s1", "Vi vil ha tretti prosent mer omsetning i desember enn i fjor.")];
  const created = run([], segments, [
    {
      op: "add_item",
      field: "objective",
      text: "Vi vil ha tretti prosent mer omsetning i desember enn i fjor.",
      label: "MENTIONED",
      quote: "tretti prosent mer omsetning",
      quote_ids: ["s1"],
    },
  ]);
  const edited = run(created.items, segments, [{ op: "owner_edit", item_id: created.items[0].id, text: "Tretti prosent mer i desember, slik selgeren hørte det." }], "owner");
  assert.equal(edited.items[0]?.locked_by_owner, true);
  assert.equal(edited.items[0]?.previous_text?.includes("tretti prosent"), true);

  const attack = run(
    edited.items,
    segments,
    [
      {
        op: "update_item",
        item_id: edited.items[0].id,
        text: "De vil ha femti prosent mer, ifølge modellen.",
        quote: "tretti prosent mer omsetning",
        quote_ids: ["s1"],
        reason: "model rewrite",
      },
    ],
  );
  assert.equal(attack.items[0]?.text, edited.items[0]?.text);
  assert.equal(attack.proposals.length, 1);
  assert.equal(attack.proposals[0]?.status, "pending");

  const accepted = run(attack.items, segments, [attack.proposals[0].op], "owner_accept");
  assert.match(accepted.items[0]?.text ?? "", /femti prosent/);
  assert.equal(accepted.items[0]?.locked_by_owner, true);
});

test("confirmed wording that does not change the meaning is kept", () => {
  const segments = [seg("s1", "Ja, det stemmer. Vi vil ha tretti prosent mer omsetning.")];
  const created = run([], segments, [
    {
      op: "add_item",
      field: "objective",
      text: "Vi vil ha tretti prosent mer omsetning.",
      label: "CONFIRMED",
      quote: "Ja, det stemmer",
      quote_ids: ["s1"],
    },
  ]);
  assert.equal(created.items[0]?.label, "CONFIRMED");
  const again = run(created.items, segments, [
    {
      op: "update_item",
      item_id: created.items[0].id,
      text: "Vi vil ha tretti prosent mer omsetning.",
      quote: "tretti prosent mer omsetning",
      quote_ids: ["s1"],
    },
  ]);
  assert.equal(again.events.filter((event) => event.op === "update").length, 0);
});

test("client projection drops scores, notes, method terms and unshared items", () => {
  const segments = [seg("s1", "Vi vil ha tretti prosent mer omsetning i desember.")];
  const base = {
    board_id: "brd",
    client_text: null,
    confidence: 0.8,
    stakeholder_id: null,
    attrs: {},
    status: "active" as const,
    locked_by_owner: false,
    share_quotes: false,
    previous_text: null,
    created_at: "t",
    updated_at: "t",
  };
  const items: Item[] = [
    { ...base, id: "a", field: "objective", text: "Vi vil ha tretti prosent mer omsetning i desember.", label: "CONFIRMED", quote_ids: ["s1"], shared: true },
    { ...base, id: "b", field: "internal_notes", text: "Virker stresset", label: "GUESS", quote_ids: [], shared: true, confidence: 1 },
    { ...base, id: "c", field: "differentiation", text: "Eget navn", label: "MENTIONED", quote_ids: ["s1"], shared: true },
    { ...base, id: "d", field: "personal_value", text: "Jeg jobber kveldene.", label: "MENTIONED", quote_ids: ["s1"], shared: false },
    { ...base, id: "e", field: "problems", text: "Their VisionMatch is already qualified.", label: "MENTIONED", quote_ids: ["s1"], shared: true },
    { ...base, id: "f", field: "power", text: "Jeg bestemmer innkjøp under femti tusen.", label: "MENTIONED", quote_ids: ["s1"], shared: false },
    { ...base, id: "g", field: "visionmatch", text: "Butikken står klar på deres eget navn.", label: "CONFIRMED", quote_ids: ["s1"], shared: true },
    { ...base, id: "h", field: "objections", text: "Jeg er usikker på om vi rekker det før jul.", label: "MENTIONED", quote_ids: ["s1"], shared: true },
  ];
  const { view, blocked } = projectClient({
    title: "Atelier Nord",
    language: "nb",
    items,
    segments,
    seq: 4,
    mode: "live",
    paused: false,
  });
  assertClientSafe(view);
  const blob = JSON.stringify(view);
  assert.equal(blob.includes("VisionMatch"), false);
  assert.equal(blob.includes("score"), false);
  assert.equal(blob.includes("Virker stresset"), false);
  assert.equal(blob.includes("kveldene"), false);
  assert.equal(blob.includes("Eget navn"), false);
  assert.match(blob, /Ditt mål/);
  assert.match(blob, /tretti prosent/);
  assert.equal(blob.includes("visionmatch"), false);
  assert.equal(blob.includes("objections"), false);
  assert.equal(view.sections[0]?.key, "goal");
  assert.equal(blocked.some((entry) => entry.item_id === "b"), true);
  assert.equal(blocked.some((entry) => entry.item_id === "e"), true);
  assert.equal(view.sections.some((section) => section.key === "power"), false);
  assert.equal(view.sections.some((section) => section.key === "help"), true);
  assert.equal(view.sections.some((section) => section.key === "open_questions"), true);
  assert.match(blob, /eget navn/);
  assert.match(blob, /Åpne spørsmål/);
});

test("a shared personal line can be shown, and a paused view stays frozen", () => {
  const segments = [seg("s1", "Jeg jobber kveldene i stedet for å være hjemme med ungene.")];
  const item: Item = {
    id: "p",
    board_id: "brd",
    field: "personal_value",
    text: "Jeg jobber kveldene i stedet for å være hjemme med ungene.",
    client_text: null,
    label: "MENTIONED",
    confidence: 0.6,
    quote_ids: ["s1"],
    stakeholder_id: null,
    attrs: {},
    status: "active",
    locked_by_owner: false,
    shared: true,
    share_quotes: true,
    previous_text: null,
    created_at: "t",
    updated_at: "t",
  };
  const { view } = projectClient({ title: "Atelier", language: "nb", items: [item], segments, seq: 2, mode: "live", paused: false });
  assert.equal(view.sections[0]?.heading, "Hva det betyr for deg");
  assert.equal(view.sections[0]?.items[0]?.words?.[0]?.includes("kveldene"), true);
  const frozen = view;
  const later = projectClient({
    title: "Atelier",
    language: "nb",
    items: [{ ...item, text: "Hemmelig oppdatering med Power og VisionMatch" }],
    segments,
    seq: 9,
    mode: "live",
    paused: true,
    frozen,
  });
  assert.equal(JSON.stringify(later.view).includes("Hemmelig"), false);
  assert.equal(later.view.paused, true);
  assert.equal(later.view.sections[0]?.items[0]?.text.includes("kveldene"), true);
});

test("the weakest factor is named and a zero means not qualified", () => {
  const empty = factorCheck([], "nb", "t");
  assert.equal(empty.qualified, false);
  assert.equal(empty.weakest, "power");
  assert.equal(empty.visionmatch.score_vault, 0);

  const items: Item[] = [
    item("objective", "Vi vil ha tretti prosent mer omsetning.", "CONFIRMED"),
    item("business_issue", "I dag finner ikke kundene butikken.", "CONFIRMED"),
    item("fix_view", "En god løsning må vise varene på mobil.", "MENTIONED"),
    item("business_value", "Det koster oss førti tusen kroner.", "MENTIONED"),
    item("power", "Jeg bestemmer innkjøp under femti tusen.", "MENTIONED"),
    item("next_advance", "Jeg kan sende tallene på fredag.", "CO_OWNED"),
  ];
  const scored = factorCheck(items, "nb", "t");
  assert.equal(scored.visionmatch.score_vault > 0, true);
  assert.equal(scored.power.score_vault > 0, true);
  assert.equal(scored.plan.score_vault > 0, true);
  assert.ok(scored.suggestion.length > 10);
});

test("gap questions stay between one and three and skip anxiety unless asked", () => {
  const quiet = suggestFromGaps([], "nb", false, "t", "brd", newId);
  assert.ok(quiet.length >= 1 && quiet.length <= 3);
  assert.equal(quiet.some((question) => question.type === "ANXIETY"), false);
  const loud = suggestFromGaps(
    [item("problems", "Roten er mappen.", "CONFIRMED"), item("objective", "Tretti prosent mer.", "CONFIRMED")],
    "nb",
    true,
    "t",
    "brd",
    newId,
  );
  assert.equal(loud.some((question) => question.type === "ANXIETY"), true);
});

test("the Norwegian role-play fills the board with verbatim quotes", () => {
  const fixture = loadFixture("atelier");
  const segments = fixture.lines.map((line, index) => seg(`s${index}`, line.text, line.start_ms));
  segments.forEach((segment, index) => {
    segment.speaker = fixture.lines[index].speaker;
    segment.end_ms = fixture.lines[index].end_ms;
  });
  const ops = mockExtract(segments);
  const result = run([], segments, ops);
  assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
  const fields = new Set(result.items.filter((item) => item.status === "active").map((item) => item.field));
  const wanted = ["objective", "business_issue", "problems", "fix_view", "business_value", "personal_value", "power", "plan", "next_advance", "objections", "visionmatch"] as const;
  for (const field of wanted) {
    assert.equal(fields.has(field), true, `missing ${field}; have ${[...fields].join(",")}`);
  }
  const objective = result.items.find((item) => item.field === "objective");
  assert.equal(objective?.label, "CONFIRMED");
  for (const item of result.items) {
    if (!item.quote_ids.length) continue;
    const quoted = segments.find((segment) => segment.id === item.quote_ids[0]);
    assert.equal(quoted?.text.includes(item.text.replace(/…$/, "")) || quoted?.text === item.text || quoteIsVerbatim(item.text, quoted?.text ?? ""), true);
  }
  const vision = result.items.find((item) => item.field === "visionmatch");
  assert.equal(vision?.label, "CONFIRMED");
});

test("the English role-play is extracted too", () => {
  const fixture = loadFixture("studio");
  const segments = fixture.lines.map((line, index) => {
    const segment = seg(`e${index}`, line.text, line.start_ms);
    segment.speaker = line.speaker;
    segment.lang = "en";
    segment.end_ms = line.end_ms;
    return segment;
  });
  const result = run([], segments, mockExtract(segments));
  assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
  const fields = new Set(result.items.map((item) => item.field));
  assert.equal(fields.has("objective"), true);
  assert.equal(fields.has("objections"), true);
  assert.equal(result.items.find((item) => item.field === "objective")?.label, "CONFIRMED");
});

function item(field: Item["field"], text: string, label: Item["label"]): Item {
  return {
    id: newId("it"),
    board_id: "brd",
    field,
    text,
    client_text: null,
    label,
    confidence: 0.8,
    quote_ids: [],
    stakeholder_id: null,
    attrs: {},
    status: "active",
    locked_by_owner: false,
    shared: false,
    share_quotes: false,
    previous_text: null,
    created_at: "t",
    updated_at: "t",
  };
}
