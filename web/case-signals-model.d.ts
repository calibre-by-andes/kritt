import type { AccountUi } from "../src/i18n-account-work.ts";
export const keys: string[];
export function model(data: unknown, filter?: string): {feed:string;rows:unknown[];demo:boolean;feeds:{key:string;count:number;state:string}[]};
export function signalsHtml(data: unknown, words:AccountUi["signals"], filter?:string, name?:string):string;
export function refreshFeedback(w:Record<string,unknown>,code?:string):string;
