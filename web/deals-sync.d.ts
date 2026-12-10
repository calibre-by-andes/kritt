export type MeetingCounts = { total: number; kritt: number; notes: number; held: number; sent: number; unsent: number; unheld: number };
export function syncText(counts: MeetingCounts | null | undefined): string;
