/* eslint-disable @typescript-eslint/no-explicit-any */
export const MARK_WORD: Record<string, string>;
export function esc(v: unknown): string;
export function caseTreeHtml(bc: any, marks?: Record<string, string>, titles?: Record<string, string>): string;
export function tackleHtml(tackle?: { text: string; question: string }[]): string;
export function sayHtml(s: any, o?: { busy?: boolean; note?: string; sendable?: boolean; locked?: boolean; phase?: string }): string;
export function segmentHtml(script: any, index: number): string;
export function lineHtml(t: { side: string; speaker: string; text: string }): string;
export function gapHtml(g: { id: string; reason: string }, text: string): string;
export function transcriptHtml(lines: { id?: string; side: string; speaker: string; text: string }[], gaps?: { id: string; reason: string; start_ms: number; end_ms: number; before_id: string | null }[], gapText?: (g: any) => string): string;
export function summaryHtml(sum: any, words?: Record<string, string>): string;
export function goalResultHtml(goal: { text: string; result: string; line: string; by?: string } | null | undefined, words?: Record<string, string>): string;
export function harvestHtml(items?: { speaker: string; kind: string; value: string; quote: string }[]): string;
export function pulseControlsHtml(o: { type: string; slot: number; goal?: string | null; locked?: boolean; goalLabel?: string }): string;
