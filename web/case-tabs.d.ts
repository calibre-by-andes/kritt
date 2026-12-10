/* eslint-disable @typescript-eslint/no-explicit-any */
export const TABS: [string, string][];
export function researchNeedsAttention(run?:{id?:string;state?:string}|null,seenRunId?:string):boolean;
export const TAB_GROUPS: [string, string, string[]][];
export function groupOf(tab: string): string;
export function tabFromHash(hash: string): string;
export function hashFor(tab: string): string;
export function nameKey(name: unknown): string;
export function mergePeople(input?: { bcPeople?: any[]; prepPeople?: any[]; crmPeople?: any[]; attendees?: any[] }): {
  key: string; name: string; title: string; roles: string[]; cares: string[]; objections: string[]; status: string | null; layers: string[];
  sources: string[]; url: string; point_of_contact: boolean; meetings: number; notes: { topic: string; note: string }[]; side: string;
}[];
export function meetingRecords(meetings?: any[], crm?: any): any[];
export function crmNotes(crm: any): any[];
export function attendeesOf(bundle: any): string[];
export function liveShares(shares?: any[], origin?: string, nowMs?: number): { id: string; mode: string; url: string }[];
export function notesOf(bundle: any): { field: string; title: string; items: string[] }[];
