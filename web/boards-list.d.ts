export type SummaryRow = {
  id: string; alias: string; language: string; language2: string | null; detected_language: string | null;
  link: { workspace: string; kind: string } | null; company: string | null; deal: string | null; names: "ok" | "unavailable" | null;
  last_meeting: string | null; length_min: number | null; held: boolean; state: "live" | "draft" | "sent" | "not_sent"; sent: boolean;
  coverage: { topics: { id: string; title: string; state: string }[]; covered: number; total: number; gaps: boolean };
  next_step: { text: string | null; date: string | null } | null; last_activity: string;
};
export const WS_NAME: Record<string, string>;
export function linkText(row: SummaryRow, crm: boolean): string;
export function dayLabel(iso: string | null): string;
export function meetingText(row: SummaryRow): string;
export function statusChip(row: SummaryRow, crm: boolean): { cls: string; text: string } | null;
export function rowHtml(row: SummaryRow, ctx: { crm: boolean; lang?: string }): string;
export function filterRows(rows: SummaryRow[], filters: { ws?: string; q?: string; notSent?: boolean; gaps?: boolean }): SummaryRow[];
