// Languages of a guided demo. The recorder feeds text, not audio, so the language of every line comes from the
// script and meta.json here and never from a speech service.
import { LANG_CODES, LANGUAGES, isLang, type Lang } from "../src/i18n.ts";
import { detectLanguage } from "../src/langdetect.ts";

export type DemoLangs = {
  /** The board's language setting: a language code, or "auto". */
  board: string;
  /** Languages that appear in the call, the main one first. */
  candidates: Lang[];
};

const NAMES: Record<string, Lang> = {
  norwegian: "nb", bokmal: "nb", bokmål: "nb", english: "en", arabic: "ar", german: "de", swedish: "sv", danish: "da", finnish: "fi",
  french: "fr", spanish: "es", italian: "it", portuguese: "pt", dutch: "nl", polish: "pl",
};

/** Language codes and names found in free text such as "ar+en (Gulf Arabic-English code-switching)". First seen first. */
export function langsIn(text: string): Lang[] {
  const out: Lang[] = [];
  const add = (l: Lang) => out.includes(l) || out.push(l);
  for (const m of text.toLowerCase().matchAll(/[a-zæøåéü]+/g)) {
    const w = m[0];
    if (isLang(w) && w.length === 2) add(w);
    else if (NAMES[w]) add(NAMES[w]);
  }
  return out;
}

/**
 * Board language and call languages. `meta.board` decides the board ("Auto" or a code, else the script header).
 * meta.lang is free text. A fixed board has exactly one language. An Auto board uses every language meta.lang names.
 */
export function demoLangs(meta: { board?: unknown; lang?: unknown }, scriptLang: string): DemoLangs {
  const raw = String(meta.board ?? scriptLang ?? "auto").trim().toLowerCase();
  const board = isLang(raw) ? raw : "auto";
  if (board !== "auto") return { board, candidates: [board as Lang] };
  const named = langsIn(String(meta.lang ?? ""));
  const fromScript = isLang(scriptLang) ? [scriptLang as Lang] : [];
  const candidates = named.length ? named : fromScript.length ? fromScript : (["en"] as Lang[]);
  return { board: "auto", candidates };
}

/** Words in Arabic script and words in Latin script. Numbers on their own count for neither. */
export function scriptWords(text: string): { ar: number; latin: number } {
  let ar = 0;
  let latin = 0;
  for (const w of text.split(/[\s,.;:!?()"«»،؛؟]+/)) {
    if (!w) continue;
    if (/\p{Script=Arabic}/u.test(w)) ar++;
    else if (/\p{Script=Latin}/u.test(w)) latin++;
  }
  return { ar, latin };
}

/** Arabic words as a share of all words that carry a script. */
export const arabicShare = (text: string) => {
  const { ar, latin } = scriptWords(text);
  return ar + latin ? ar / (ar + latin) : 0;
};

/**
 * The language of one piece of text. One candidate: that one. With Arabic in play, a text whose words are mostly
 * Arabic is ar (English product terms inside it do not change that), and a text that is mostly Latin is the other
 * language. Otherwise the offline detector, and a text too short to call keeps the language of the one before it.
 */
export function lineLang(text: string, candidates: readonly Lang[], previous: Lang | null): Lang {
  if (candidates.length === 1) return candidates[0];
  const others = candidates.filter((l) => l !== "ar");
  if (candidates.includes("ar")) {
    const { ar, latin } = scriptWords(text);
    if (ar + latin === 0) return previous ?? "ar";
    if (arabicShare(text) >= 0.5) return "ar";
    return others.length === 1 ? others[0] : detectLanguage(text, others)?.lang ?? previous ?? others[0] ?? "ar";
  }
  return detectLanguage(text, candidates)?.lang ?? previous ?? candidates[0];
}

export type Part = { line: number; speaker: string; text: string; lang: Lang; start_ms: number; end_ms: number; stt_confidence: number };

/**
 * One segment per script line, except where a line changes language at a sentence boundary: then one segment per
 * run of same-language sentences, with the line's time shared by characters. Like a speech service that cuts on a switch.
 */
export function splitLines(
  lines: { speaker: string; text: string; start_ms: number; end_ms: number; stt_confidence: number }[],
  candidates: readonly Lang[],
): Part[] {
  const out: Part[] = [];
  let previous: Lang | null = null;
  lines.forEach((l, line) => {
    const sentences = l.text.split(/(?<=[.!?؟])\s+/).filter((x) => x.trim());
    const tagged = sentences.map((text) => ({ text, lang: (previous = lineLang(text, candidates, previous)) }));
    const runs: { text: string; lang: Lang }[] = [];
    for (const t of tagged) {
      const lastRun = runs[runs.length - 1];
      if (lastRun && lastRun.lang === t.lang) lastRun.text += ` ${t.text}`;
      else runs.push({ ...t });
    }
    const whole = lineLang(l.text, candidates, null);
    const parts = runs.length > 1 ? runs : [{ text: l.text, lang: runs.length === 1 ? runs[0].lang : whole }];
    const total = parts.reduce((n, r) => n + r.text.length, 0) || 1;
    let at = l.start_ms;
    let used = 0;
    parts.forEach((r, i) => {
      used += r.text.length;
      const end = i === parts.length - 1 ? l.end_ms : Math.round(l.start_ms + ((l.end_ms - l.start_ms) * used) / total);
      out.push({ line, speaker: l.speaker, text: r.text, lang: r.lang, start_ms: at, end_ms: Math.max(end, at), stt_confidence: l.stt_confidence });
      at = end;
    });
    previous = parts[parts.length - 1].lang;
  });
  return out;
}

/** English and native name of a language, for labels. */
export const langNames = (lang: Lang) => ({ english: LANGUAGES[lang].english, native: LANGUAGES[lang].native });

export const ALL_LANGS = LANG_CODES;
