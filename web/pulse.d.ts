import type { PhaseFamily, PhaseTemplate } from "./phase-templates.js";
export const SIM_LINE_MS: number;
export function simulatedElapsedMs(lines: number): number;
export function pulseModel(phases: PhaseTemplate[], elapsedMs: number): { index: number; left_min: number; marker_pct: number; total_min: number; over: boolean };
export function pulseNote(phases: PhaseTemplate[], model: { index: number; left_min: number; over: boolean }, running: boolean): string;
export function pulseHtml(o: { phases: PhaseTemplate[]; elapsedMs: number; detected?: PhaseFamily | null; running?: boolean }): string;
