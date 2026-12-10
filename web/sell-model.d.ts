/* eslint-disable @typescript-eslint/no-explicit-any */
export const LIMITS: { offerings: number; alternatives: number; objections: number };
export const OFFERING_LISTS: [string, string][];
export function blankOffering(): any;
export function blankAlternative(): any;
export function blankObjection(): any;
export function linesOf(text: unknown): string[];
export function textOf(list: unknown): string;
export function move<T>(list: T[], i: number, d: number): T[];
export function freshId(list: { id: string }[], name: string, prefix?: string): string;
export function toPayload(state: any): any;
