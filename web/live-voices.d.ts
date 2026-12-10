export type VoiceEntry = { spk: string; label: string; name: string; side: string; side_set: boolean };
export type LiveLineEntry = { id: string; side: "seller" | "client"; speaker: string; spk?: string; text: string; voice?: { spk: string; side: "seller" | "client"; guess: boolean } };
export function voiceLabel(spk: string): string;
export function liveLine(segment: { id: string; channel?: string; speaker?: string; text: string }, voices?: { spk: string; side: string }[]): LiveLineEntry;
export function withVoice(line: LiveLineEntry, voices?: { spk: string; side: string; name?: string; label?: string; side_set?: boolean }[]): LiveLineEntry;
export function whoHtml(line: LiveLineEntry): string;
export function voiceFormHtml(spk: string, voices?: VoiceEntry[]): string;
export function wireVoices(opts: { log: HTMLElement; voices: () => VoiceEntry[]; post: (body: unknown) => Promise<VoiceEntry[]>; changed: (voices: VoiceEntry[]) => void; fail: (e: unknown) => void }): void;
