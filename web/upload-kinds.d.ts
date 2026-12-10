export const UPLOAD_MAX_MB: number;
export const UPLOAD_MAX_BYTES: number;
export const SUPPORTED_MESSAGE: string;
export function classifyFile(file: { name?: string; type?: string }): "audio" | "transcript" | "other";
export function sizeText(bytes: number): string;
export function fileProblem(file: { name?: string; type?: string; size: number }): string;
