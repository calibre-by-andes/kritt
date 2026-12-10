/* eslint-disable @typescript-eslint/no-explicit-any */
export function nextMeeting(d: any, crm: any): { kind: "open" | "step"; url: string; goal: string; text: string; date: string } | null;
export function nextDueOf(work: any): any;
export function toplineHtml(o: { next: ReturnType<typeof nextMeeting>; due: any }, w: Record<string, any>, today?: string): string;
