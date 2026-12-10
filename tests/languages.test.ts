// Languages (docs/LANGUAGES-SPEC.md): locales, consent matcher, station and notes strings, RTL, board languages, Auto detection.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../src/store.ts";
import { loadConfig } from "../src/config.ts";
import { CONSENT_QUESTION, factorCheck, isConsentQuestion, isConsentUtterance, projectClient, suggestFromGaps } from "../src/domain.ts";
import { CONSENT } from "../src/i18n-consent.ts";
import { AUTO_CANDIDATES, LANGUAGES, LANG_CODES, boardLangs, displayLang, writeIn, type Lang } from "../src/i18n.ts";
import { detectLanguage } from "../src/langdetect.ts";
import { createPrepPlanner, mockPlan } from "../src/prep.ts";
import { createApp, PRIVACY_VERSION } from "../src/server.ts";
import { emptyStation, stationView } from "../src/station.ts";
import { AzureLive, azureLocales, phrasesToLines, type AzureSdk } from "../src/stt-azure.ts";
import { extractionUser } from "../src/prompts.ts";
import type { Item } from "../src/types.ts";
import { buildClient, buildSeller } from "../scripts/gen-web-i18n.ts";

const app = createApp(
  loadConfig({
    ...process.env,
    KRITT_DB: path.join(mkdtempSync(path.join(tmpdir(), "kritt-lang-")), "kritt.sqlite"),
    KRITT_SEED_DEMO: "0",
    KRITT_FORCE_MOCK: "1",
    KRITT_PASSWORD_LOGIN: "1",
    KRITT_REGISTRATION: "open",
    ANTHROPIC_API_KEY: "",
    ELEVENLABS_API_KEY: "",
  }),
);
const port = await app.listen(0);
const base = `http://127.0.0.1:${port}`;
test.after(() => app.close());

async function signUp(email: string) {
  const json = { "content-type": "application/json" };
  // The form refuses a configured owner address; an owner in a test is made through the store.
  if (/owner/i.test(email) && !app.store.userByEmail(email)) app.store.createUser(email, email, "long-password");
  await fetch(`${base}/api/auth/register`, { method: "POST", headers: json, body: JSON.stringify({ email, name: email, password: "long-password" }) });
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: "long-password" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  await fetch(`${base}/api/me/consent`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ accept: true, version: PRIVACY_VERSION }) });
  return cookie;
}
async function call(cookie: string, pathname: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(base + pathname, {
    method,
    headers: { cookie, ...(body && typeof body !== "string" ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

const item = (field: Item["field"], text: string): Item =>
  ({ id: `i-${field}`, board_id: "b", field, text, label: "CONFIRMED", status: "active", shared: true, share_quotes: false, quote_ids: [] }) as unknown as Item;

test("locale mapping: every language has an Azure locale, English follows the configured one", () => {
  const expected: Record<Lang, string> = { en: "en-GB", nb: "nb-NO", sv: "sv-SE", da: "da-DK", fi: "fi-FI", de: "de-DE", fr: "fr-FR", es: "es-ES", it: "it-IT", pt: "pt-PT", nl: "nl-NL", pl: "pl-PL", ar: "ar-AE" };
  for (const code of LANG_CODES) assert.deepEqual(azureLocales(code, "en-GB"), [expected[code]], code);
  assert.deepEqual(azureLocales("nn", "en-US"), ["nb-NO"]);
  assert.equal(LANGUAGES.pt.eleven, "por");
  assert.equal(LANGUAGES.nb.scribe, "nb"); // Scribe keeps the two-letter form it had before
});

test("locale mapping: a second language, the old mixed value, and Auto's candidate set", () => {
  assert.deepEqual(azureLocales("de", "en-US", "fr"), ["de-DE", "fr-FR"]);
  assert.deepEqual(azureLocales("ar", "en-US", "en"), ["ar-AE", "en-US"]);
  assert.deepEqual(azureLocales("mixed", "en-US"), ["nb-NO", "en-US"]);
  const auto = azureLocales("auto", "en-US");
  assert.deepEqual(auto, ["en-US", "nb-NO", "sv-SE", "da-DK", "de-DE", "fr-FR", "es-ES", "ar-AE"]);
  assert.ok(auto.length <= 10, "continuous language identification takes up to 10 candidates");
  assert.deepEqual(boardLangs("de", "de"), { main: "de", second: null });
});

test("consent matcher: yes, no and a repeated question in de, fr, es and ar", () => {
  const client = { speaker: "client-1", seq: 1 };
  const yes: Record<string, string[]> = {
    de: ["Ja, gerne.", "Ja, das ist in Ordnung.", "Kein Problem."],
    fr: ["Oui, bien sûr.", "D'accord.", "Pas de problème."],
    es: ["Sí, claro.", "Vale, de acuerdo.", "No hay problema."],
    ar: ["نعم", "أيوه تمام", "موافق", "لا مشكلة"],
  };
  const no: Record<string, string[]> = {
    de: ["Nein, lieber nicht.", "Das ist nicht in Ordnung."],
    fr: ["Non, plutôt pas.", "Je ne préfère pas."],
    es: ["No, mejor no.", "Prefiero que no."],
    ar: ["لا، لا أوافق", "مش موافق", "ما أبغى"],
  };
  // The client giving the permission in their own words (not the seller's question read back).
  const repeat: Record<string, string> = {
    de: "In Ordnung, wenn Sie das Gespräch mitschreiben.",
    fr: "D'accord, vous pouvez noter la conversation.",
    es: "Puede anotar la conversación.",
    ar: "يمكنك أن تدوّن المحادثة",
  };
  for (const lang of ["de", "fr", "es", "ar"]) {
    for (const t of yes[lang]) assert.equal(isConsentUtterance(t, null, client), true, `${lang}: ${t}`);
    for (const t of no[lang]) assert.equal(isConsentUtterance(t, null, client), false, `${lang}: ${t}`);
    // A repeat of the question counts later in the call too, and a seller line never counts.
    assert.equal(isConsentUtterance(repeat[lang], null, { speaker: "client-1", seq: 30 }), true, `${lang} repeat`);
    assert.equal(isConsentUtterance(yes[lang][0], null, { speaker: "seller", seq: 1 }), false);
    assert.equal(isConsentUtterance(yes[lang][0], null, { speaker: "client-1", seq: 30 }), false);
  }
  assert.equal(CONSENT_QUESTION.ar, "هل يناسبكم أن أدوّن المحادثة كتابةً؟");
});

test("consent matcher: the other languages answer in their own words", () => {
  const client = { speaker: "client-1", seq: 1 };
  for (const t of ["Ja, det er okej.", "Ja, det er i orden.", "Kyllä, sopii.", "Sì, va bene.", "Sim, claro.", "Ja, prima.", "Tak, oczywiście."]) {
    assert.equal(isConsentUtterance(t, null, client), true, t);
  }
  for (const t of ["Nej, hellre inte.", "Ei, mieluummin ei.", "No, preferirei di no.", "Não, obrigado.", "Nee, liever niet.", "Nie, wolałbym nie."]) {
    assert.equal(isConsentUtterance(t, null, client), false, t);
  }
});

test("station view: titles, checks and openers follow the language, Arabic is right to left", () => {
  const de = stationView(emptyStation("b", "de"));
  assert.equal(de.language, "de");
  assert.equal(de.rtl, false);
  assert.equal(de.topics[0].title, "Ziel und Anliegen");
  assert.equal(de.topics[0].checks[0].label, "Das Ergebnis, das sie wollen");
  assert.equal(de.topics[0].questions[0], "Was möchten Sie erreichen, und bis wann?");
  const ar = stationView(emptyStation("b", "ar"));
  assert.equal(ar.language, "ar");
  assert.equal(ar.rtl, true);
  assert.equal(ar.topics[0].title, "الهدف والتحدي");
  // Unknown values read as Norwegian, as before.
  assert.equal(stationView(emptyStation("b", "mixed")).topics[0].title, "Mål og utfordring");
});

test("notes and client headings follow the language; the client view stays free of seller-only fields", () => {
  const fr = factorCheck([item("objective", "Réduire les délais")], "fr");
  assert.equal(fr.visionmatch.lines[0].check, "Un objectif est énoncé");
  assert.equal(fr.suggestion, "Qui doit être d'accord avant que vous puissiez avancer ?");
  const questions = suggestFromGaps([], "ar", false, "2026-11-15T00:00:00Z", "b", (p) => `${p}1`);
  assert.equal(questions[0].text, "ما الذي تريدون تحقيقه، وبحلول متى؟");
  const { view, blocked } = projectClient({
    title: "Alias", language: "ar", items: [item("objective", "هدفنا"), item("differentiation", "internal")], segments: [], seq: 1, mode: "live", paused: false,
  });
  assert.equal(view.sections[0].heading, "هدفكم");
  assert.equal(view.sections.length, 1);
  assert.equal(blocked.length, 1);
  const text = JSON.stringify(view);
  assert.ok(!text.includes("internal"));
});

test("time, decision and cost words are read in every language", () => {
  const steps = factorCheck([item("plan", "Wir treffen uns am Freitag."), item("power", "Der Geschäftsführer entscheidet."), item("business_value", "Das kostet 50 Euro pro Monat.")], "de");
  assert.equal(steps.plan.lines[1].met, true);
  assert.equal(steps.power.lines[1].met, true);
  assert.equal(steps.value.lines[1].met, true);
  const ar = factorCheck([item("plan", "نلتقي يوم الخميس")], "ar");
  assert.equal(ar.plan.lines[1].met, true);
});

test("prep: the language instruction names the language, Arabic adds the written form, and prompts allow mixed lines", async () => {
  assert.match(writeIn("ar"), /Write in Arabic\. Modern Standard Arabic; keep company and product names as spoken\./);
  assert.match(writeIn("de", null, true), /Lines may be in several languages; write everything in German\./);
  assert.match(extractionUser({ language: "de", offerNotes: "", items: [], window: [], fresh: [] }), /write everything in German/);
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    sent.push(String(init?.body));
    const plan = mockPlan("ar", "x");
    const rows = (by: Record<string, string[]>) => Object.entries(by).map(([topic, items]) => ({ topic, items }));
    return Response.json({ content: [{ type: "tool_use", name: "prep_plan", input: { intro: plan.intro, sequence: plan.sequence, points: rows(plan.points), questions: rows(plan.questions) } }] });
  }) as typeof fetch;
  try {
    await createPrepPlanner(loadConfig({ ANTHROPIC_API_KEY: "k", KRITT_FORCE_MOCK: "" }))({ language: "ar", text: "مرحبا" });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.match(sent[0], /Write in Arabic\. Modern Standard Arabic/);
  const plan = mockPlan("de", "# Dachdecker\nText");
  assert.match(plan.intro[0], /Dachdecker/);
  assert.match(plan.points.objective[0], /Ziel und Anliegen/);
});

test("boards: unknown language is a 400, languages and a second language are stored, Auto is the default", async () => {
  const owner = await signUp("lang-board@example.com");
  assert.equal((await call(owner, "/api/boards", "POST", { opportunity_name: "Bad", language: "xx" })).status, 400);
  assert.equal((await call(owner, "/api/boards", "POST", { opportunity_name: "Bad2", language: "de", language2: "xx" })).status, 400);
  const made = (await call(owner, "/api/boards", "POST", { opportunity_name: "Dachs", language: "de", language2: "en" })).json;
  assert.equal(made.language, "de");
  assert.equal(made.language2, "en");
  const auto = (await call(owner, "/api/boards", "POST", { opportunity_name: "Default" })).json;
  assert.equal(auto.language, "auto");
  assert.equal(auto.detected_language, null);
  assert.equal((await call(owner, `/api/boards/${made.id}`, "PATCH", { language: "zz" })).status, 400);
  const patched = (await call(owner, `/api/boards/${made.id}`, "PATCH", { language: "ar", language2: null })).json;
  assert.equal(patched.board.language, "ar");
  assert.equal(patched.board.language2, null);
  const other = await signUp("lang-other@example.com");
  assert.equal((await call(other, `/api/boards/${made.id}`, "PATCH", { language: "fr" })).status, 404);
  // The station follows the board language at once.
  const station = (await call(owner, `/api/boards/${made.id}/station`)).json;
  assert.equal(station.language, "ar");
  assert.equal(station.rtl, true);
});

test("Auto: a prep document sets the display language, and later lines never flip it", async () => {
  const owner = await signUp("lang-prep@example.com");
  const board = (await call(owner, "/api/boards", "POST", { opportunity_name: "Prep auto" })).json;
  const text = "Vorbereitung: Wir treffen den Geschäftsführer der Firma und wollen mit ihm über die Ziele und die Kosten sprechen. Das ist nicht einfach, aber wir haben eine gute Idee für das Treffen.";
  const up = await call(owner, `/api/boards/${board.id}/prep`, "POST", text, { "content-type": "text/plain; charset=utf-8" });
  assert.equal(up.status, 200);
  assert.equal(up.json.view.language, "de");
  assert.equal(up.json.view.topics[0].title, "Ziel und Anliegen");
  const after = (await call(owner, `/api/boards/${board.id}`)).json;
  assert.equal(after.board.language, "auto");
  assert.equal(after.board.detected_language, "de");
  // A later line in another language keeps its own lang but does not change the display language.
  const session = (await call(owner, `/api/boards/${board.id}/sessions`, "POST", { kind: "upload" })).json;
  await call(owner, `/api/sessions/${session.id}/consent`, "POST", { checkbox: true });
  const lines = [{ speaker: "client-1", text: "I would like to double the bookings before May.", lang: "en", start_ms: 0, end_ms: 3000, channel: "mixed", stt_confidence: 0.9 }];
  const posted = await call(owner, `/api/sessions/${session.id}/segments`, "POST", { segments: lines });
  assert.equal(posted.json.segments[0].lang, "en");
  assert.equal((await call(owner, `/api/boards/${board.id}`)).json.board.detected_language, "de");
  assert.equal((await call(owner, `/api/boards/${board.id}/station`)).json.language, "de");
});

test("Auto: the first confident line sets the display language; a mixed nb, en and de transcript keeps each line's lang", async () => {
  const owner = await signUp("lang-live@example.com");
  const board = (await call(owner, "/api/boards", "POST", { opportunity_name: "Mixed call" })).json;
  const session = (await call(owner, `/api/boards/${board.id}/sessions`, "POST", { kind: "upload" })).json;
  await call(owner, `/api/sessions/${session.id}/consent`, "POST", { checkbox: true });
  const line = (text: string, lang: string, i: number, conf = 0.9) => ({ speaker: "client-1", text, lang, start_ms: i * 4000, end_ms: i * 4000 + 3000, channel: "mixed", stt_confidence: conf });
  // A short or unsure first line does not decide.
  await call(owner, `/api/sessions/${session.id}/segments`, "POST", { segments: [line("Ja", "sv", 0), line("Vi vil gjerne doble bookingene våre", "nb", 1, 0.4)] });
  assert.equal((await call(owner, `/api/boards/${board.id}`)).json.board.detected_language, null);
  const posted = await call(owner, `/api/sessions/${session.id}/segments`, "POST", {
    segments: [line("Vi vil gjerne doble bookingene før mai.", "nb", 2), line("But the budget is a problem for us this year.", "en", 3), line("Und wir brauchen eine Lösung bis Freitag.", "de", 4)],
  });
  assert.deepEqual(posted.json.segments.map((s: { lang: string }) => s.lang), ["nb", "en", "de"]);
  const bundle = (await call(owner, `/api/boards/${board.id}`)).json;
  assert.equal(bundle.board.detected_language, "nb");
  assert.deepEqual(bundle.segments.map((s: { lang: string }) => s.lang), ["sv", "nb", "nb", "en", "de"]);
  // Notes, questions and station labels are written in the display language whatever each line was spoken in.
  assert.equal(displayLang(bundle.board), "nb");
  assert.equal(bundle.factors.visionmatch.lines[0].check, "Et mål er sagt");
  assert.equal((await call(owner, `/api/boards/${board.id}/station`)).json.topics[0].title, "Mål og utfordring");
  // The seller can override at any time; Auto again starts detection over.
  const forced = (await call(owner, `/api/boards/${board.id}`, "PATCH", { language: "de" })).json;
  assert.equal(displayLang(forced.board), "de");
  assert.equal(forced.factors.visionmatch.lines[0].check, "Ein Ziel ist genannt");
  const again = (await call(owner, `/api/boards/${board.id}`, "PATCH", { language: "auto" })).json;
  assert.equal(again.board.detected_language, null);
});

test("language detection: prep documents in the supported languages", () => {
  const samples: Record<string, string> = {
    en: "We would like to double the number of bookings before May, and the budget is the main problem for us this year.",
    nb: "Vi vil gjerne doble antall bookinger før mai, og budsjettet er det største problemet for oss i år.",
    sv: "Vi vill gärna fördubbla antalet bokningar före maj, och budgeten är det största problemet för oss i år.",
    da: "Vi vil gerne fordoble antallet af bookinger før maj, og budgettet er det største problem for os i år.",
    de: "Wir möchten die Anzahl der Buchungen vor Mai verdoppeln, und das Budget ist das größte Problem für uns in diesem Jahr.",
    fr: "Nous voulons doubler le nombre de réservations avant mai, et le budget est le plus grand problème pour nous cette année.",
    es: "Queremos duplicar el número de reservas antes de mayo, y el presupuesto es el mayor problema para nosotros este año.",
    ar: "نريد أن نضاعف عدد الحجوزات قبل شهر مايو، والميزانية هي أكبر مشكلة لدينا هذا العام.",
  };
  for (const [lang, text] of Object.entries(samples)) assert.equal(detectLanguage(text)?.lang, lang, lang);
  assert.equal(detectLanguage("ok"), null);
  assert.ok(AUTO_CANDIDATES.every((l) => detectLanguage(samples[l], AUTO_CANDIDATES)?.lang === l));
});

/** A stand-in Speech SDK that records the speech config route and the language identification mode. */
function fakeAutoSdk() {
  const seen = { via: "", url: "", mode: -1, languages: [] as string[], engine: "" };
  const cfg = () => ({ setProperty: () => {}, set speechRecognitionLanguage(_v: string) {}, outputFormat: 0 });
  const makeEngine = (kind: string) => () => {
    seen.engine = kind;
    return { startTranscribingAsync: (ok: () => void) => ok(), startContinuousRecognitionAsync: (ok: () => void) => ok(), stopTranscribingAsync: (ok: () => void) => ok(), stopContinuousRecognitionAsync: (ok: () => void) => ok(), close: () => {} };
  };
  const sdk = {
    SpeechConfig: {
      fromSubscription: () => ((seen.via = "subscription"), cfg()),
      fromEndpoint: (url: URL) => ((seen.via = "endpoint"), (seen.url = String(url)), cfg()),
    },
    OutputFormat: { Detailed: 1 },
    PropertyId: { Speech_SegmentationSilenceTimeoutMs: "silence" },
    LanguageIdMode: { AtStart: 0, Continuous: 1 },
    AudioInputStream: { createPushStream: () => ({ write: () => {}, close: () => {} }) },
    AudioStreamFormat: { getWaveFormatPCM: () => ({}) },
    AudioConfig: { fromStreamInput: () => ({}) },
    AutoDetectSourceLanguageConfig: {
      fromLanguages: (languages: string[]) => {
        seen.languages = languages;
        return { set mode(v: number) { seen.mode = v; } };
      },
    },
    ConversationTranscriber: Object.assign(function () { return makeEngine("transcriber")(); }, { FromConfig: makeEngine("transcriber-auto") }),
    SpeechRecognizer: Object.assign(function () { return makeEngine("recognizer")(); }, { FromConfig: makeEngine("recognizer-auto") }),
    PhraseListGrammar: { fromRecognizer: () => ({ addPhrase: () => {} }) },
    ResultReason: { RecognizedSpeech: 3 },
    CancellationReason: { Error: 1 },
  };
  return { sdk: sdk as unknown as AzureSdk, seen };
}

test("live Azure: Auto and two-language boards use continuous identification on the v2 endpoint, one language does not", () => {
  const config = loadConfig({ KRITT_STT_PROVIDER: "azure", AZURE_SPEECH_KEY: "k", AZURE_SPEECH_REGION: "swedencentral", KRITT_FORCE_MOCK: "" });
  const open = (language: string, language2?: string | null) => {
    const fake = fakeAutoSdk();
    const live = new AzureLive({ config, language, language2, channel: "mic", onPartial: () => {}, onSegment: () => {}, onError: () => {} }, fake.sdk);
    live.close();
    return fake.seen;
  };
  const auto = open("auto");
  assert.equal(auto.via, "endpoint");
  assert.equal(auto.url, "wss://swedencentral.stt.speech.microsoft.com/speech/universal/v2");
  assert.equal(auto.mode, 1);
  assert.deepEqual(auto.languages, ["en-US", "nb-NO", "sv-SE", "da-DK", "de-DE", "fr-FR", "es-ES", "ar-AE"]);
  // A fixed pair is not Auto: at-start identification on the v1 endpoint, as before.
  const two = open("de", "fr");
  assert.equal(two.via, "subscription");
  assert.equal(two.mode, -1);
  assert.deepEqual(two.languages, ["de-DE", "fr-FR"]);
  // Legacy "mixed" (Norwegian plus English) keeps the earlier behaviour exactly.
  const mixed = open("mixed");
  assert.equal(mixed.via, "subscription");
  assert.equal(mixed.mode, -1);
  assert.deepEqual(mixed.languages, ["nb-NO", "en-US"]);
  const one = open("es");
  assert.equal(one.via, "subscription");
  assert.equal(one.mode, -1);
});

test("whole-file Azure: each phrase keeps its own locale as its line language", () => {
  const lines = phrasesToLines(
    [
      { speaker: 1, offsetMilliseconds: 0, durationMilliseconds: 1000, text: "Hei, takk for sist.", locale: "nb-NO", confidence: 0.9 },
      { speaker: 1, offsetMilliseconds: 1200, durationMilliseconds: 800, text: "And here is the budget.", locale: "en-US", confidence: 0.9 },
      { speaker: 1, offsetMilliseconds: 2200, durationMilliseconds: 800, text: "Und die Lösung.", locale: "de-DE", confidence: 0.9 },
    ],
    "auto",
  );
  assert.deepEqual(lines.map((l) => l.lang), ["nb", "en", "de"]);
});

test("web string files are generated from src and in sync", () => {
  const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
  const lf = (file: string) => readFileSync(path.join(web, file), "utf8").split("\r\n").join("\n");
  assert.equal(lf("i18n.js"), buildSeller(), "run npm run i18n");
  assert.equal(lf("i18n-client.js"), buildClient(), "run npm run i18n");
  // The client file carries labels for the share page only.
  const client = buildClient();
  assert.ok(!/consent|station|prep|seller/i.test(client.replace(/Generated by[^\n]*/, "")));
});

const asClient = (text: string, language?: string, language2?: string | null, seq = 1) =>
  isConsentUtterance(text, null, { speaker: "client-1", seq, language, language2 });

test("consent: the seller's own question never counts, in any language, with or without the question mark", () => {
  for (const lang of LANG_CODES) {
    const q = CONSENT_QUESTION[lang];
    assert.equal(asClient(q), false, `${lang}: ${q}`);
    assert.equal(asClient(q.replace(/[?؟]/g, "").trim()), false, `${lang} without mark`);
    assert.equal(asClient(q, lang), false, `${lang} on a ${lang} board`);
    assert.equal(isConsentQuestion(q), true);
    // A transcribed read-back with the last word dropped is still the question.
    assert.equal(asClient(q.replace(/[?؟]/g, "").split(/\s+/).slice(0, -1).join(" ")), false, `${lang} cut short`);
  }
  assert.equal(asClient("¿Está bien que lo anote? "), false);
  assert.equal(asClient("¿Vale si lo anoto"), false);
  assert.equal(asClient("Ja, det er greit. Er det greit at jeg skriver ned samtalen?"), false);
  assert.equal(asClient("Ok، يمكنك ذلك؟"), false);
  // The client's own yes in the question's words still counts.
  assert.equal(asClient("Ja, det er greit at samtalen skrives ned."), true);
  assert.equal(asClient("Greit at du skriver ned samtalen."), true);
  assert.equal(isConsentQuestion("Ja"), false);
});

test("consent: Arabic negation, with and without a one-letter prefix", () => {
  for (const t of ["غير موافق على أن تدوّن المحادثة", "لم أوافق على التدوين", "ألا تدون المحادثة", "كلا", "ولا أريد ذلك", "وما أبغى", "فلا أوافق", "بلا تسجيل", "موافق، لكن لا", "لست موافقا", "لن أوافق"]) {
    assert.equal(asClient(t), false, t);
    assert.equal(asClient(t, "ar"), false, `${t} on ar`);
  }
  for (const t of ["نعم", "موافق", "أيوه تمام", "لا مشكلة", "طبعا، تفضل"]) assert.equal(asClient(t, "ar"), true, t);
});

test("consent: a yes word from another language is not a yes on a fixed board", () => {
  // Polish "tak", Spanish "sí", German "ja" on a Norwegian board: not Norwegian, not English.
  assert.equal(asClient("Tak.", "nb"), false);
  assert.equal(asClient("Sí.", "nb"), false);
  assert.equal(asClient("Sim, claro.", "de"), false);
  assert.equal(asClient("Ja.", "es"), false);
  // Its own language and English do count.
  assert.equal(asClient("Ja, det er greit.", "nb"), true);
  assert.equal(asClient("Yes, that's fine.", "nb"), true);
  assert.equal(asClient("Sí, claro.", "es"), true);
  assert.equal(asClient("Okay.", "ar"), true);
  // A second language adds its words; legacy "mixed" is Norwegian plus English.
  assert.equal(asClient("Ja, gerne.", "en", "de"), true);
  assert.equal(asClient("Ja, gerne.", "en"), false);
  assert.equal(asClient("Ja.", "mixed"), true);
  assert.equal(asClient("Oui.", "mixed"), false);
});

test("consent: on Auto a yes word counts only as the whole answer", () => {
  for (const t of ["Si es posible, prefiero a mano", "Ja bym wolał ręcznie", "Tak, jeg vil hellere skrive selv", "Pois…", "Pois...", "Bueno, mejor no", "Si lo prefieres mejor", "Ja men jag vill helst vara ifred", "Sí pero solo si usted lo prefiere"]) {
    assert.equal(asClient(t), false, t);
  }
  for (const t of ["Ja.", "Sí, claro.", "Ja, gerne.", "Oui, bien sûr.", "Sim, claro.", "Tak, oczywiście.", "Vale, de acuerdo.", "Yes, that's fine.", "Ja gerne"]) {
    assert.equal(asClient(t), true, t);
  }
  // Still only early in the call.
  assert.equal(asClient("Ja.", undefined, null, 30), false);
});

test("consent: negations in every language end the yes", () => {
  const no = [
    "Oké, maar geen opname", "Ja, niet opnemen", "Ok, men ingen opptak", "Ja, men ikke opptaket", "Okej, men ingen inspelning", "Okej, inte inspelningen", "Ok, men ikke optagelsen",
    "Okay, I'd rather you didn't", "Yes, but I won't agree to a recording", "Okay, I can't allow that", "Sure, never record me", "Yes, I'd prefer not", "Okay, I'd rather not", "Fine, didn't think so",
    "Ja, aber keine Aufnahme", "Ja, aber kein Mitschnitt", "Oui, mais pas d'enregistrement", "Oui, jamais enregistrer", "Sí, pero nunca grabar", "Sì, ma non registrare", "Sim, mas não gravar", "Sim, nunca gravar",
    "Tak, ale nie nagrywać", "Joo, mutta ei nauhoitusta", "Okei, en kuitenkaan halua", "Okei, ei nauhoitusta",
  ];
  for (const t of no) assert.equal(asClient(t), false, t);
  assert.equal(asClient("Oké, maar geen opname", "nl"), false);
  assert.equal(asClient("Ok, men ingen opptak", "nb"), false);
  assert.equal(asClient("Okay, I'd rather you didn't", "en"), false);
  // "No problem" style phrases are still a yes.
  for (const t of ["Geen probleem.", "Ingen problem.", "Pas de problème.", "Kein Problem.", "Ei haittaa.", "No hay problema."]) assert.equal(asClient(t), true, t);
});

test("consent wording: every language says the seller will type, not write by hand", () => {
  const hand = /hånd|\bhand\b|à la main|von Hand|a mano|à mão|met de hand|ręcznie|käsin|بيد|by hand/i;
  for (const lang of LANG_CODES) assert.ok(!hand.test(CONSENT[lang].notes), lang);
  assert.match(CONSENT.en.notes, /I will type instead/);
});

test("Auto: a line without a lang never sets the detected language; a reported lang does", async () => {
  const owner = await signUp("lang-raw@example.com");
  const board = (await call(owner, "/api/boards", "POST", { opportunity_name: "Raw lang" })).json;
  const session = (await call(owner, `/api/boards/${board.id}/sessions`, "POST", { kind: "upload" })).json;
  await call(owner, `/api/sessions/${session.id}/consent`, "POST", { checkbox: true });
  const line = (text: string, lang: string | undefined, i: number) => ({ speaker: "client-1", text, ...(lang ? { lang } : {}), start_ms: i * 4000, end_ms: i * 4000 + 3000, channel: "mixed", stt_confidence: 0.9 });
  const first = await call(owner, `/api/sessions/${session.id}/segments`, "POST", { segments: [line("We want to double the bookings before May.", undefined, 0)] });
  assert.equal(first.json.segments[0].lang, "en", "the fallback fills the line");
  assert.equal((await call(owner, `/api/boards/${board.id}`)).json.board.detected_language, null, "but is never a detection");
  await call(owner, `/api/sessions/${session.id}/segments`, "POST", { segments: [line("Wir wollen die Buchungen vor Mai verdoppeln.", "de", 1)] });
  assert.equal((await call(owner, `/api/boards/${board.id}`)).json.board.detected_language, "de");
});

test("Auto: the seller can set the display language and detection stays on", async () => {
  const owner = await signUp("lang-override@example.com");
  const board = (await call(owner, "/api/boards", "POST", { opportunity_name: "Override" })).json;
  const set = await call(owner, `/api/boards/${board.id}`, "PATCH", { detected_language: "fr" });
  assert.equal(set.status, 200);
  assert.equal(set.json.board.language, "auto");
  assert.equal(set.json.board.detected_language, "fr");
  assert.equal(set.json.factors.visionmatch.lines[0].check, "Un objectif est énoncé");
  const again = await call(owner, `/api/boards/${board.id}`, "PATCH", { detected_language: "es" });
  assert.equal(again.json.board.detected_language, "es");
  assert.equal(again.json.board.language, "auto");
  assert.equal((await call(owner, `/api/boards/${board.id}`, "PATCH", { detected_language: "xx" })).status, 400);
  assert.equal((await call(owner, `/api/boards/${board.id}`, "PATCH", { detected_language: "mixed" })).status, 400);
  const fixed = (await call(owner, "/api/boards", "POST", { opportunity_name: "Fixed", language: "de" })).json;
  assert.equal((await call(owner, `/api/boards/${fixed.id}`, "PATCH", { detected_language: "fr" })).status, 400);
});

test("migration: boards stored as auto before the language columns become mixed; new Auto boards stay auto", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "kritt-mig-")), "old.sqlite");
  const first = openStore(file, "DELETE");
  const user = first.createUser("old@example.com", "Old", "long-password");
  first.createBoard(user.id, { opportunity_name: "Old fixed", language: "nb" });
  const raw = new DatabaseSync(file);
  raw.exec("ALTER TABLE boards DROP COLUMN language2");
  raw.exec("ALTER TABLE boards DROP COLUMN detected_language");
  raw.exec("INSERT INTO boards (id, owner_id, opportunity_name, language, offer_notes, anxiety_enabled, sharing_paused, created_at, updated_at) SELECT 'brd_old', owner_id, 'Old auto', 'auto', '', 0, 0, created_at, updated_at FROM boards LIMIT 1");
  raw.close();
  const store = openStore(file, "DELETE");
  const boards = store.listBoards(user.id);
  assert.equal(boards.find((b) => b.id === "brd_old")?.language, "mixed");
  assert.equal(boards.find((b) => b.opportunity_name === "Old fixed")?.language, "nb");
  const fresh = store.createBoard(user.id, { opportunity_name: "New auto" });
  assert.equal(fresh.language, "auto");
  // Opening it again leaves both alone.
  const again = openStore(file, "DELETE").listBoards(user.id);
  assert.equal(again.find((b) => b.id === "brd_old")?.language, "mixed");
  assert.equal(again.find((b) => b.id === fresh.id)?.language, "auto");
});

test("live Azure: Auto without a region uses at-start identification with the first four candidates on the configured endpoint", () => {
  const config = loadConfig({ KRITT_STT_PROVIDER: "azure", AZURE_SPEECH_KEY: "k", AZURE_SPEECH_REGION: "", AZURE_SPEECH_ENDPOINT: "https://example.cognitiveservices.azure.com/", KRITT_FORCE_MOCK: "" });
  const fake = fakeAutoSdk();
  const live = new AzureLive({ config, language: "auto", channel: "mic", onPartial: () => {}, onSegment: () => {}, onError: () => {} }, fake.sdk);
  live.close();
  assert.equal(fake.seen.via, "endpoint");
  assert.match(String(fake.seen.url), /example\.cognitiveservices/);
  assert.equal(fake.seen.mode, -1);
  assert.deepEqual(fake.seen.languages, ["en-US", "nb-NO", "sv-SE", "da-DK"]);
});

test("web: fill() interpolates the covered counter, in Latin and Arabic; the board page marks board-language text", async () => {
  const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
  const mod = await import(pathToFileURL(path.join(web, "i18n.js")).href);
  assert.equal(mod.fill(mod.STR_RAW.en.covered, { n: 2, m: 5 }), "2 of 5 covered");
  assert.equal(mod.fill(mod.STR_RAW.ar.covered, { n: 2, m: 5 }), "تمت تغطية 2 من 5");
  assert.equal(mod.fill("{x} stays", {}), "{x} stays");
  const app = readFileSync(path.join(web, "app.js"), "utf8");
  // The page chrome stays left to right; transcript lines carry their own lang with dir auto.
  assert.doesNotMatch(app, /const cdir = `lang=/);
  assert.ok(app.includes('lang="${esc(segment.lang || content)}" dir="auto"'));
  assert.match(app, /dir="auto"/);
  assert.ok(!existsSync(path.join(web, "styles.css")), "the old stylesheet is gone");
});
