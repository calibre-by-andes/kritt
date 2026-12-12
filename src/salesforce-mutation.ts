// The caller supplies a pinned, quota-checked Salesforce session. This module owns every
// destination and field. A proposal can never supply a REST path, raw patch or owner.
import { z } from "zod";
import { Fault, discard, readJson } from "./salesforce-net.ts";

const target = z.string().regex(/^(?:001|003)[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/);
const opportunity = z.string().regex(/^006[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/);
const task = z.string().regex(/^00T[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/);
// Check before trimming so a leading format control such as U+FEFF cannot disappear.
const line = z.string().regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u).trim().min(1).max(255);
const description = z.string().regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\p{Cs}]+$/u).trim().min(1).max(4000);
const common = { target_id: target, subject: line, description: description.optional() };
const kinds = { call: "Call", meeting: "Meeting", email: "Email" } as const;
export const activityInput = z.strictObject({ ...common, kind: z.enum(["call", "meeting", "email"]), date: z.iso.date().optional() });
export const taskInput = z.strictObject({ ...common, due_date: z.iso.date().optional() });
export const opportunityInput = z.strictObject({
  opportunity_id: opportunity, next_step: line.nullable().optional(), close_date: z.iso.date().optional(), stage: line.optional(),
}).refine((x) => x.next_step !== undefined || x.close_date !== undefined || x.stage !== undefined, "Choose at least one opportunity field.");

const mutationSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("activity"), input: activityInput }),
  z.strictObject({ op: z.literal("task"), input: taskInput }),
  z.strictObject({ op: z.literal("opportunity"), input: opportunityInput }),
]);
export type Mutation = z.infer<typeof mutationSchema>;
type Fields = Record<string, string | null>;
// Only Salesforce supplies these values. Keep both snapshots in the sealed record,
// separate from the set of fields an agent may propose.
const forecastFields = z.strictObject({
  Probability: z.number().min(0).max(100),
  ForecastCategoryName: z.string().min(1).max(255).regex(/^[^\p{Cf}]+$/u).nullable(),
});
type Forecast = z.infer<typeof forecastFields>;
export type Prepared = { op: Mutation["op"]; targetId: string; targetName: string; before: Fields; after: Fields; forecast?: Forecast };
export type Applied = { recordId: string; forecast?: Forecast };
export type SfRest = (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: Record<string, unknown>, headers?: Record<string, string>) => Promise<Response>;

const invalid = () => new Fault("invalid_input", 400);
const changed = () => new Fault("record_changed", 409);
const uncertain = () => new Fault("write_uncertain");
const sameId = (actual: unknown, wanted: string) => typeof actual === "string" && (actual === wanted ||
  ((actual.length === 15 || wanted.length === 15) && /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(actual) && actual.slice(0, 15) === wanted.slice(0, 15)));

async function send(rest: SfRest, ...args: Parameters<SfRest>): Promise<Response> {
  const write = args[0] !== "GET";
  let r: Response;
  try {
    r = await rest(...args);
  } catch (error) {
    // The network may have lost a successful reply. Never retry a write here.
    if (error instanceof Fault && error.status < 500) throw error;
    throw write ? uncertain() : new Fault("upstream_unavailable");
  }
  if (r.ok) return r;
  discard(r);
  switch (r.status) {
    case 400: case 422: throw new Fault("salesforce_rejected", 400);
    case 401: throw new Fault("reconnect_required", 409);
    case 403: throw new Fault("salesforce_denied", 403);
    case 404: throw new Fault("record_not_found", 404);
    case 409: case 412: throw changed();
    case 429: throw new Fault("salesforce_limit_low", 429);
    default: throw write ? uncertain() : new Fault("upstream_unavailable");
  }
}

type Row = Record<string, unknown>;
async function get(rest: SfRest, object: "Account" | "Contact" | "Opportunity" | "Task", id: string, fields: string[]): Promise<Row> {
  const r = await send(rest, "GET", "/sobjects/" + object + "/" + id + "?fields=Id," + fields.join(","));
  const row = await readJson(r) as Row;
  if (!row || !sameId(row.Id, id)) throw new Fault("upstream_invalid");
  return row;
}

function name(row: Row) {
  if (typeof row.Name !== "string" || !row.Name.trim() || row.Name.length > 255 || /\p{Cf}/u.test(row.Name)) throw new Fault("upstream_invalid");
  return row.Name;
}

function timestamp(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Fault("upstream_invalid");
  }
  return new Date(value);
}

const opportunityFields = z.strictObject({
  NextStep: z.string().max(255).regex(/^[^\p{Cf}]*$/u).nullable().optional(),
  CloseDate: z.iso.date().optional(),
  StageName: z.string().min(1).max(255).regex(/^[^\p{Cf}]+$/u).optional(),
});
async function opportunityRow(rest: SfRest, id: string, fields: string[]) {
  const stage = fields.includes("StageName");
  const row = await get(rest, "Opportunity", id, ["Name", "LastModifiedDate", ...fields,
    ...(stage ? ["Probability", "ForecastCategoryName"] : [])]);
  let forecast: Forecast | undefined;
  if (stage) {
    const result = forecastFields.safeParse({ Probability: row.Probability, ForecastCategoryName: row.ForecastCategoryName });
    if (!result.success) throw new Fault("upstream_invalid");
    forecast = result.data;
  }
  const values: Fields = {};
  for (const field of fields) {
    const value = row[field];
    if (value !== null && typeof value !== "string") throw new Fault("upstream_invalid");
    values[field] = value; // Preserve the exact preimage, including nulls, spaces and case.
  }
  if (!opportunityFields.safeParse(values).success) throw new Fault("upstream_invalid");
  return { name: name(row), modified: timestamp(row.LastModifiedDate), values, forecast };
}

const parentName = async (rest: SfRest, id: string) => name(await get(rest, id.startsWith("001") ? "Account" : "Contact", id, ["Name"]));

/** Read the proposed fields and any stage-dependent values needed to undo. */
export async function prepare(rest: SfRest, mutation: Mutation): Promise<Prepared> {
  const parsed = mutationSchema.safeParse(mutation);
  if (!parsed.success) throw invalid();
  const m = parsed.data;
  if (m.op === "opportunity") {
    const { opportunity_id: targetId, next_step, close_date, stage } = m.input;
    const after: Fields = {};
    if (next_step !== undefined) after.NextStep = next_step;
    if (close_date !== undefined) after.CloseDate = close_date;
    if (stage !== undefined) after.StageName = stage;
    const row = await opportunityRow(rest, targetId, Object.keys(after));
    if (Object.keys(after).every((k) => row.values[k] === after[k])) throw invalid();
    return { op: m.op, targetId, targetName: row.name, before: row.values, after, ...(row.forecast && { forecast: row.forecast }) };
  }
  const { target_id: targetId, subject, description } = m.input;
  // Activity history is a completed Task. There is no email delivery, calendar event or invitation.
  const after: Fields = { Subject: subject, Status: m.op === "activity" ? "Completed" : "Not Started" };
  after[targetId.startsWith("001") ? "WhatId" : "WhoId"] = targetId;
  if (m.op === "activity") after.Type = kinds[m.input.kind];
  const day = m.op === "activity" ? m.input.date : m.input.due_date;
  if (day) after.ActivityDate = day;
  if (description) after.Description = description;
  return { op: m.op, targetId, targetName: await parentName(rest, targetId), before: {}, after };
}

const taskFields = z.strictObject({
  Subject: line, Status: z.enum(["Completed", "Not Started"]), Type: z.enum(["Call", "Meeting", "Email"]).optional(),
  WhoId: target.optional(), WhatId: target.optional(), ActivityDate: z.iso.date().optional(), Description: description.optional(),
});

// Recheck the shape at the write boundary. Stored data cannot extend the field list.
function checkTask(p: Prepared) {
  const a = p.after;
  if (!target.safeParse(p.targetId).success || !taskFields.safeParse(a).success ||
      (p.targetId.startsWith("001") ? a.WhatId !== p.targetId || a.WhoId !== undefined : a.WhoId !== p.targetId || a.WhatId !== undefined) ||
      !(p.op === "task" && a.Status === "Not Started" && !a.Type || p.op === "activity" && a.Status === "Completed" && a.Type)) throw invalid();
}

function sameForecast(a: Forecast | undefined, b: Forecast | undefined) {
  return a?.Probability === b?.Probability && a?.ForecastCategoryName === b?.ForecastCategoryName;
}

async function patch(rest: SfRest, p: Prepared, undo?: Applied): Promise<Applied> {
  const expected = undo ? p.after : p.before;
  const values = undo ? p.before : p.after;
  const fields = Object.keys(expected);
  if (!opportunity.safeParse(p.targetId).success || !opportunityFields.safeParse(expected).success || !opportunityFields.safeParse(values).success ||
      !fields.length || fields.length !== Object.keys(values).length || fields.some((k) => values[k] === undefined)) throw invalid();
  const stage = fields.includes("StageName");
  if (stage && (!forecastFields.safeParse(p.forecast).success || (undo && !forecastFields.safeParse(undo.forecast).success))) throw invalid();
  const row = await opportunityRow(rest, p.targetId, fields);
  if (row.name !== p.targetName || fields.some((k) => row.values[k] !== expected[k]) ||
      !sameForecast(row.forecast, undo ? undo.forecast : p.forecast)) throw changed();
  const body = stage && undo ? { ...values, ...p.forecast } : values;
  const r = await send(rest, "PATCH", "/sobjects/Opportunity/" + p.targetId, body, { "If-Unmodified-Since": row.modified.toUTCString() });
  discard(r);
  if (r.status !== 204) throw uncertain();
  if (!stage) return { recordId: p.targetId };

  // Stage defaults vary by org. Read the actual postimage for drift checks on undo,
  // and verify that undo really restored any manual forecast overrides.
  const saved = await opportunityRow(rest, p.targetId, fields).catch(() => { throw uncertain(); });
  if (saved.name !== p.targetName || fields.some((k) => saved.values[k] !== values[k]) ||
      (undo && !sameForecast(saved.forecast, p.forecast))) throw uncertain();
  return { recordId: p.targetId, forecast: saved.forecast };
}

export async function apply(rest: SfRest, prepared: Prepared): Promise<Applied> {
  if (prepared.op === "opportunity") return patch(rest, prepared);
  checkTask(prepared);
  if (await parentName(rest, prepared.targetId) !== prepared.targetName) throw changed();
  const r = await send(rest, "POST", "/sobjects/Task", prepared.after);
  if (r.status !== 201) {
    discard(r);
    throw uncertain();
  }
  const result = z.object({ id: task, success: z.literal(true) }).safeParse(await readJson(r).catch(() => null));
  if (!result.success) throw uncertain();
  return { recordId: result.data.id };
}

export async function reverse(rest: SfRest, prepared: Prepared, result: Applied): Promise<void> {
  if (prepared.op === "opportunity") {
    if (result.recordId !== prepared.targetId) throw invalid();
    await patch(rest, prepared, result);
    return;
  }
  checkTask(prepared);
  if (!task.safeParse(result.recordId).success) throw invalid();
  // Salesforce conditional request headers do not support DELETE. Refuse even unrelated
  // edits and compare all approved fields immediately before deleting the created Task.
  const fields = Object.keys(prepared.after);
  const row = await get(rest, "Task", result.recordId, ["CreatedDate", "LastModifiedDate", ...fields]);
  if (timestamp(row.CreatedDate).getTime() !== timestamp(row.LastModifiedDate).getTime()) throw changed();
  for (const field of fields) {
    if (field === "WhoId" || field === "WhatId" ? !sameId(row[field], prepared.targetId) : row[field] !== prepared.after[field]) throw changed();
  }
  const r = await send(rest, "DELETE", "/sobjects/Task/" + result.recordId);
  discard(r);
  if (r.status !== 204) throw uncertain();
}
