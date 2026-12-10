export function startState(opts: { sim: { ready: boolean; missing?: string; needs_dossier?: boolean; max_panel?: number } } | null, mode: string, picked: number, max?: number): { message: string; canStart: boolean; dossier: boolean };
export function openedText(iso: string, nowMs?: number): { text: string; stale: boolean };
export function openChoice(running: { created_at: string; mode: string } | null, nowMs?: number): { text: string; resume: string; fresh: string; stale: boolean } | null;
export function meetingStatus(live: { status: string; started_at: string } | null, nowMs?: number): { label: string; open: boolean; stale: boolean; action: string } | null;
