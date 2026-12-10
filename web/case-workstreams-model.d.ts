/* eslint-disable @typescript-eslint/no-explicit-any */
export const KINDS: string[];
export const STATUSES: string[];
export function isOpen(status: string): boolean;
export function openCountText(n: number, w: Record<string, any>): string;
export function formHtml(w: Record<string, any>, v?: Record<string, any>, id?: string): string;
export function rowHtml(r: Record<string, any>, w: Record<string, any>, canWrite: boolean, today: string): string;
export function proposalHtml(p: Record<string, any>, w: Record<string, any>, canWrite: boolean): string;
export function workstreamsHtml(d: Record<string, any> | null | undefined, w: Record<string, any>, today: string): string;
