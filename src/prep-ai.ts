/**
 * Shared plumbing for Prep Studio's model calls (karaoke script, rehearsal): the same client, spend gate and spend log as Ask Kritt.
 * Nothing here logs prompt or transcript text.
 */
import { randomUUID } from "node:crypto";
import type { AskClient, AskResponse, AskUsage, SpendKind, SpendMode } from "./ask.ts";
import type { AppConfig } from "./config.ts";
import { isAuto, isLang, LANGUAGES } from "./i18n.ts";
import { HttpError, type Store } from "./store.ts";

export type PrepAi = {
  store: Store;
  config: AppConfig;
  spend: () => { mode: SpendMode; message: string; [k: string]: unknown };
  meter: (userId: string, ws: string, requestId: string, model: string, tier: "haiku" | "sonnet", u: AskUsage, kind?: SpendKind) => number;
  client: AskClient | null;
};

/** Sonnet while the budget is fine, Haiku once the cap is reached, no call past 110%. Same ladder as Ask Kritt. */
export function pickModel(ai: PrepAi): { model: string; tier: "haiku" | "sonnet"; spend: ReturnType<PrepAi["spend"]> } {
  if (!ai.client) throw new HttpError(503, "This needs the model, and this server has no Anthropic key.");
  const spend = ai.spend();
  if (spend.mode === "refused") throw new HttpError(429, spend.message);
  return spend.mode === "haiku_only" ? { model: ai.config.modelFast, tier: "haiku", spend } : { model: ai.config.modelStrong, tier: "sonnet", spend };
}

/** One model call with output effort set. Some models reject output_config: retry once without it. Metered under `kind`. */
export async function callMetered(ai: PrepAi, o: { userId: string; ws: string; kind: SpendKind; requestId?: string; model: string; tier: "haiku" | "sonnet"; effort: "low" | "medium"; body: Record<string, unknown> }): Promise<{ res: AskResponse; cost: number }> {
  const requestId = o.requestId ?? randomUUID();
  let res: AskResponse;
  try {
    res = await ai.client!.create({ ...o.body, model: o.model, output_config: { effort: o.effort }, tool_choice: { type: "auto" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (!/^Claude 400/.test(message) || !/output_config|effort/i.test(message)) throw new HttpError(502, "The model did not answer. Try again in a moment.");
    try {
      res = await ai.client!.create({ ...o.body, model: o.model, tool_choice: { type: "auto" } });
    } catch {
      throw new HttpError(502, "The model did not answer. Try again in a moment.");
    }
  }
  const cost = ai.meter(o.userId, o.ws, requestId, o.model, o.tier, res.usage ?? {}, o.kind);
  return { res, cost };
}

/** The tool call input by name, or null. */
export function toolInput(res: AskResponse, name: string): Record<string, unknown> | null {
  const use = res.content.find((b) => b.type === "tool_use" && b.name === name);
  return use && use.type === "tool_use" ? use.input : null;
}

export const textOf = (res: AskResponse) => res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();

/** The language rule for a prompt: the chosen language, or the language of the material when Auto. */
export function languageRule(language: string, what = "Write"): string {
  if (isAuto(language) || !isLang(language)) return `${what} in the language the case material mostly uses (English if unclear).`;
  const info = LANGUAGES[language];
  return `${what} in ${info.english}.${info.note ? ` ${info.note}` : ""}`;
}

export const clip = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, n) : "");
/** Speakable lines carry no dashes: an em or en dash, or a spaced hyphen, becomes a comma. */
export const speakable = (v: unknown, n: number) => clip(v, n).replace(/\s*[–—]\s*/g, ", ").replace(/\s-\s/g, ", ");
