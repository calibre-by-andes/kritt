/* eslint-disable @typescript-eslint/no-explicit-any */
export const FILTERS: string[];
export function safeHref(href: unknown): string;
export function filterEntries(entries: any[] | null | undefined, filter: string): any[];
export function entryText(e: Record<string, any>, w: Record<string, any>): string;
export function entryHtml(e: Record<string, any>, w: Record<string, any>): string;
export function filtersHtml(entries: any[], filter: string, w: Record<string, any>): string;
export function historyHtml(d: Record<string, any> | null | undefined, w: Record<string, any>, filter?: string): string;
