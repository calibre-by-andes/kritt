/**
 * The one place that would copy a deal's space to Twenty, so the CRM can filter deals by space.
 *
 * It does nothing unless KRITT_SPACE_TWENTY_SYNC=1, and even then it only calls a writer the server hands it. The server does not hand
 * one yet: no Twenty call exists for this. Until a custom field is created in each Twenty workspace and a writer is wired, the function
 * reports what it would write and writes nothing.
 *
 * What it would write: one custom text field on the opportunity, `krittSpace`, holding the space NAME (a person filters by it in
 * Twenty; the stable id stays in Kritt). The field has to exist in the Twenty workspace first (a platform job). Nothing here reads Twenty.
 */
export const TWENTY_SPACE_FIELD = "krittSpace";

export type SpaceSyncInput = { workspace: string; opportunityId: string; spaceId: string; spaceName: string };
export type SpaceSyncWriter = (workspace: string, opportunityId: string, fields: Record<string, string>) => Promise<void>;
export type SpaceSyncResult = { wrote: boolean; would_write: { workspace: string; opportunity_id: string; field: string; value: string }; reason: "flag_off" | "no_writer" | "written" };

export async function syncDealSpaceToTwenty(opts: { enabled: boolean; writer?: SpaceSyncWriter | null }, input: SpaceSyncInput): Promise<SpaceSyncResult> {
  const would_write = { workspace: input.workspace, opportunity_id: input.opportunityId, field: TWENTY_SPACE_FIELD, value: input.spaceName };
  if (!opts.enabled) return { wrote: false, would_write, reason: "flag_off" };
  if (!opts.writer) return { wrote: false, would_write, reason: "no_writer" };
  await opts.writer(input.workspace, input.opportunityId, { [TWENTY_SPACE_FIELD]: input.spaceName });
  return { wrote: true, would_write, reason: "written" };
}
