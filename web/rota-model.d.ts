export const STATE_LABEL: Record<string, string>;
export const WEEKDAYS: string[];
export function cellText(c: { done: number; planned: number }): string;
export function marks(c: { completed: { observed: number; reported: number; unverified: number } }): { kind: string; label: string; n: number }[];
export const RESULT_ROWS: string[][];
export const REPORTED_ROWS: string[][];
export function linkLabel(l: { kind: string; id: string }, names?: Map<string, string>): string;
export function dayLabel(iso: string): string;
export function addDaysIso(iso: string, n: number): string;
