import { LANG_CODES, type Lang } from "./i18n.ts";

/**
 * Small offline language detector for prep documents and for Scribe lines that carry no language.
 * It counts common function words per language (and Arabic script) and answers only when one language clearly wins.
 * The text is never logged or sent anywhere.
 */
const WORDS: Record<Exclude<Lang, "ar">, string> = {
  en: "the and of to is are that for with we you this have on it in be not what will our they can from was were your",
  nb: "og det er ikke jeg vi som på av med til har hva også eller fra kan skal hvis en et for om å du dere de var være vil må gjerne antall hvordan hvem noe mye bare nå trenger møtet kunne skulle ville sammen",
  da: "og det er ikke jeg vi som på af med til har hvad også eller fra kan skal hvis en et for om at du jer mig være vil må gerne antal hvordan hvem noget meget bare nu brug mødet kunne skulle ville sammen os",
  sv: "och det är inte jag vi som på av med till har vad också eller från kan ska om en ett för att du ni mig vara vill måste gärna antal hur vem något mycket bara nu behöver mötet kunna skulle tillsammans oss",
  fi: "ja on ei että se me te minä mutta tai kun jos olla ovat tämä mitä kuin niin myös voi meidän teidän sitä oli ovat haluamme",
  de: "und der die das ist nicht ich wir sie mit für auf ein eine zu von den dem auch oder wie was haben wird sind wir uns",
  fr: "et le la les est pas je nous vous de des du un une pour que qui dans sur avec ce ça mais ou au en sont être",
  es: "el la los las es no yo nosotros usted de del un una para que en con por pero como lo se qué más muy están",
  it: "il la le lo è non io noi voi di del un una per che in con ma come si gli cosa sono anche più molto",
  pt: "os as é não eu nós você de do da um uma para que em com por mas ou como se está são também mais muito",
  nl: "en de het een is niet ik wij we u je van voor op met dat die te maar of hoe wat zijn ook meer heel",
  pl: "nie to jest się na do że jak co ale czy dla po jestem jesteśmy można który tak od oraz są był bardzo",
};
const SETS = Object.fromEntries(Object.entries(WORDS).map(([k, v]) => [k, new Set(v.split(" "))])) as Record<Exclude<Lang, "ar">, Set<string>>;

export type Detection = { lang: Lang; confidence: number };

/** The language of a text, or null when it is too short or too close to call. confidence is 0..1. */
export function detectLanguage(text: string, candidates: readonly Lang[] = LANG_CODES): Detection | null {
  const sample = text.slice(0, 6000);
  const letters = sample.match(/\p{L}/gu) ?? [];
  if (letters.length < 12) return null;
  const arabic = (sample.match(/[؀-ۿ]/g) ?? []).length;
  if (candidates.includes("ar") && arabic / letters.length > 0.4) return { lang: "ar", confidence: Math.min(0.99, arabic / letters.length) };
  const tokens = sample.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  if (tokens.length < 4) return null;
  const scores: [Lang, number][] = [];
  for (const lang of candidates) {
    if (lang === "ar") continue;
    const set = SETS[lang];
    let hits = 0;
    for (const token of tokens) if (set.has(token)) hits++;
    scores.push([lang, hits]);
  }
  scores.sort((a, b) => b[1] - a[1]);
  const [best, second] = [scores[0], scores[1] ?? ["en", 0]];
  if (!best || best[1] < 3) return null;
  if (best[1] < second[1] + 2 && best[1] < second[1] * 1.3) return null;
  const confidence = Math.min(0.99, (best[1] / tokens.length) * 2.5) * (best[1] > second[1] ? 1 : 0.5);
  return { lang: best[0], confidence };
}
