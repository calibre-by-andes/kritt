export type CaptureStatus = { kind: "recording" | "reconnecting" | "paused" | "stopped"; seconds: number | null };
export function statusOf(f: { running: boolean; linkDown: boolean; retryAtMs: number | null; nowMs: number; micPaused: boolean }): CaptureStatus;
export function statusText(s: CaptureStatus, w: Record<string, string>, fill: (tpl: string, vars: Record<string, unknown>) => string): string;
export function gapReasonKey(reason: string): string;
