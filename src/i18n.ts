/**
 * Conversation languages (docs/LANGUAGES-SPEC.md). One list of codes, and helpers every content string set uses.
 * String tables live beside this file (i18n-notes, i18n-station, i18n-consent, i18n-ui), each keyed by language code.
 * Every lookup falls back to English.
 */

export const LANG_CODES = ["en", "nb", "sv", "da", "fi", "de", "fr", "es", "it", "pt", "nl", "pl", "ar"] as const;
export type Lang = (typeof LANG_CODES)[number];

export type LangInfo = {
  code: Lang;
  /** Name in its own language, for pickers. */
  native: string;
  /** English name, used in prompts. */
  english: string;
  /** Azure locale. English uses the configured locale (KRITT_AZURE_EN_LOCALE), so this is only the default. */
  azure: string;
  /** What Kritt sends to ElevenLabs Scribe as language_code: ISO 639-1, as it did before for en and nb. */
  scribe: string;
  /** ElevenLabs three-letter code, used to read Scribe's language_code answer. */
  eleven: string;
  rtl: boolean;
  /** Extra wording for the model about the written form. */
  note?: string;
};

export const LANGUAGES: Record<Lang, LangInfo> = {
  en: { code: "en", native: "English", english: "English", azure: "en-US", scribe: "en", eleven: "eng", rtl: false },
  nb: { code: "nb", native: "Norsk (bokmål)", english: "Norwegian (bokmål)", azure: "nb-NO", scribe: "nb", eleven: "nor", rtl: false },
  sv: { code: "sv", native: "Svenska", english: "Swedish", azure: "sv-SE", scribe: "sv", eleven: "swe", rtl: false },
  da: { code: "da", native: "Dansk", english: "Danish", azure: "da-DK", scribe: "da", eleven: "dan", rtl: false },
  fi: { code: "fi", native: "Suomi", english: "Finnish", azure: "fi-FI", scribe: "fi", eleven: "fin", rtl: false },
  de: { code: "de", native: "Deutsch", english: "German", azure: "de-DE", scribe: "de", eleven: "deu", rtl: false },
  fr: { code: "fr", native: "Français", english: "French", azure: "fr-FR", scribe: "fr", eleven: "fra", rtl: false },
  es: { code: "es", native: "Español", english: "Spanish", azure: "es-ES", scribe: "es", eleven: "spa", rtl: false },
  it: { code: "it", native: "Italiano", english: "Italian", azure: "it-IT", scribe: "it", eleven: "ita", rtl: false },
  pt: { code: "pt", native: "Português", english: "Portuguese", azure: "pt-PT", scribe: "pt", eleven: "por", rtl: false },
  nl: { code: "nl", native: "Nederlands", english: "Dutch", azure: "nl-NL", scribe: "nl", eleven: "nld", rtl: false },
  pl: { code: "pl", native: "Polski", english: "Polish", azure: "pl-PL", scribe: "pl", eleven: "pol", rtl: false },
  ar: {
    code: "ar",
    native: "العربية",
    english: "Arabic",
    azure: "ar-AE",
    scribe: "ar",
    eleven: "ara",
    rtl: true,
    note: "Modern Standard Arabic; keep company and product names as spoken.",
  },
};

export const isLang = (code: unknown): code is Lang => typeof code === "string" && (LANG_CODES as readonly string[]).includes(code);

/** Boards made before the picker stored "mixed". It keeps working and means Norwegian plus English. */
export const isLegacyMixed = (code: unknown) => code === "mixed";

/** Auto: Kritt detects the language. The board keeps the flag, and the detected language drives the content. */
export const AUTO = "auto";
export const isAuto = (code: unknown) => code === AUTO;

/**
 * Candidates for live and whole-file speech on an Auto board. Azure continuous language identification takes up to
 * 10 candidates (at-start: 4), so these 8 fit.
 */
export const AUTO_CANDIDATES: readonly Lang[] = ["en", "nb", "sv", "da", "de", "fr", "es", "ar"];

/** A board language as it may be stored: a language code, "auto", or the legacy "mixed". */
export function isValidBoardLanguage(code: unknown): boolean {
  return isLang(code) || isAuto(code) || isLegacyMixed(code);
}

/** The language a board's content is written in: the choice, or for Auto the detected one (English until then). */
export function displayLang(board: { language?: string | null; detected_language?: string | null }): Lang {
  if (isAuto(board.language)) return isLang(board.detected_language) ? board.detected_language : "en";
  return resolveLang(board.language);
}

/** The language content is written in. Unknown and legacy values read as Norwegian (bokmål), as before. */
export function resolveLang(code?: string | null): Lang {
  return isLang(code) ? code : "nb";
}

/** Main language plus the optional second one the board listens for. */
export function boardLangs(language?: string | null, language2?: string | null): { main: Lang; second: Lang | null } {
  if (isAuto(language)) return { main: "en", second: null };
  const main = resolveLang(language);
  if (isLang(language2) && language2 !== main) return { main, second: language2 };
  if (isLegacyMixed(language)) return { main, second: "en" };
  return { main, second: null };
}

/** Table lookup with the English fallback. */
export function pick<T>(table: Partial<Record<Lang, T>>, lang?: string | null): T {
  return (table[resolveLang(lang)] ?? table.en) as T;
}

/** Fill {name} placeholders. */
export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in vars ? String(vars[key]) : whole));
}

/**
 * "Write in <English name>" for a prompt. Arabic adds the written-form note. Pass the display language (see displayLang).
 * When lines may be spoken in several languages (a second language, or Auto), the model is told so and still writes in one.
 */
export function writeIn(language: string, language2?: string | null, auto = false): string {
  const { main, second } = boardLangs(language, language2);
  const info = LANGUAGES[main];
  const base = `Write in ${info.english}.${info.note ? ` ${info.note}` : ""}`;
  return second || auto ? `Lines may be in several languages; write everything in ${info.english}. ${base}` : base;
}

/** The same instruction shaped for "Write every note and question in ...". */
export function writeEveryIn(language: string, language2?: string | null, auto = false): string {
  const { main, second } = boardLangs(language, language2);
  const info = LANGUAGES[main];
  const base = `Write every note and question in ${info.english}.${info.note ? ` ${info.note}` : ""}`;
  return second || auto ? `Lines may be in several languages; write everything in ${info.english}. ${base}` : base;
}

/** Language code of an Azure locale such as "sv-SE", or null when Kritt has no such language. */
export function langFromLocale(locale?: string | null): Lang | null {
  const prefix = (locale || "").toLowerCase().split("-")[0];
  if (prefix === "no" || prefix === "nn") return "nb";
  return isLang(prefix) ? prefix : null;
}

/** Language code from ElevenLabs' answer, which is the three-letter form or a two-letter one. */
export function langFromEleven(code?: string | null): Lang | null {
  const c = (code || "").toLowerCase();
  if (isLang(c)) return c;
  if (c === "no" || c === "nn" || c === "nno") return "nb";
  return LANG_CODES.find((l) => LANGUAGES[l].eleven === c) ?? null;
}

export const dirOf = (code?: string | null): "rtl" | "ltr" => (LANGUAGES[resolveLang(code)].rtl ? "rtl" : "ltr");

/** Regex source with Unicode-aware word edges. Plain \b does not work next to Arabic letters. */
export const edge = (alternatives: string[]) => `(?<![\\p{L}\\p{N}])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}])`;
