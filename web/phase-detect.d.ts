import type { PhaseFamily } from "./phase-templates.js";
export const WINDOW: number;
export function detectPhase(turns?: { side?: string; text?: string }[], size?: number): { family: PhaseFamily | null; score: number; questions: number };
