/* eslint-disable @typescript-eslint/no-explicit-any */
export function hueOf(name: string): number;
export function tileHtml(c: any, w: Record<string, string>, canEdit: boolean): string;
export function castHtml(d: any, w: Record<string, string>): string;
export const CAST_POLL_MS: number;
export const CAST_SETTLE_MS: number;
export function castSig(d: any): string;
export function mountCast(o: { box: HTMLElement; api: (path: string, opts?: any) => Promise<any>; id: string; words: () => Record<string, string>; changed?: () => unknown }): Promise<void>;
