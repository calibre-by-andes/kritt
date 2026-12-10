/* eslint-disable @typescript-eslint/no-explicit-any */
export function personHtml(p: any, w: Record<string, string>): string;
export function briefHtml(b: any, w: Record<string, string>): string;
export function mountBrief(o: { details: HTMLElement; box: HTMLElement; api: (path: string, opts?: any) => Promise<any>; id: string; words: () => Record<string, string> }): { reload: () => Promise<void> };
