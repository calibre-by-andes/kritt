import "./legacy-seats.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { CONSENT_QUESTION, isConsentUtterance } from "../src/domain.ts";

test("spoken-yes matcher fits the script question", () => {
  assert.match(CONSENT_QUESTION.nb, /Er det greit at jeg skriver ned samtalen\?/);
  assert.match(CONSENT_QUESTION.en, /Is it OK that I write the conversation down\?/);
  for (const yes of ["Ja, det er greit.", "Ja", "Greit at du skriver ned samtalen.", "Ja, det er greit at samtalen skrives ned.", "Yes, that's fine.", "Sure, go ahead.", "OK if you write it down.", "Yes, it is fine for you to write this down.", "No problem."]) {
    assert.equal(isConsentUtterance(yes, null, { speaker: "client-1", seq: 1 }), true, yes);
  }
  for (const no of ["Nei, helst ikke.", "No, please don't.", "Ikke greit for meg.", "I'd rather not.", "Yes, but not the recording."]) {
    assert.equal(isConsentUtterance(no, null, { speaker: "client-1", seq: 1 }), false, no);
  }
  // A seller line is never the client's yes; a late short "yes" mid-conversation is not consent.
  assert.equal(isConsentUtterance("Ja, det er greit.", null, { speaker: "seller", seq: 1 }), false);
  assert.equal(isConsentUtterance("Yes.", null, { speaker: "client-1", seq: 30 }), false);
  // An explicit permission still counts later on.
  assert.equal(isConsentUtterance("Det er greit at du skriver ned samtalen.", null, { speaker: "client-1", seq: 30 }), true);
});

const asClientOn = (text: string, language?: string | null, language2?: string | null, seq = 4) =>
  isConsentUtterance(text, null, { speaker: "client-1", seq, language, language2 });

test("consent: the flagship's real consent turn (Gulf Arabic yes with English no problem) counts on every board that can hear it", () => {
  const turn = "أكيد، no problem. تفضل.";
  for (const [language, language2] of [["auto", null], [undefined, undefined], ["ar", "en"], ["en", "ar"], ["ar", null], ["ar", "nb"]] as const) {
    assert.equal(asClientOn(turn, language, language2), true, `${language}/${language2}`);
  }
  // Arabic comma and full stop, with and without the English tail.
  for (const t of ["أكيد، no problem", "أكيد، تفضل", "أكيد.", "أكيد أكيد", "طبعاً", "طبعا، تفضل", "ما في مشكلة", "لا مشكلة", "عادي", "اوكي", "اوكي، no worries"]) {
    assert.equal(asClientOn(t, "auto"), true, `auto: ${t}`);
    assert.equal(asClientOn(t, "ar", "en"), true, `ar+en: ${t}`);
  }
});

test("consent: plain English, Norwegian and German yeses", () => {
  for (const t of ["No problem", "Sure", "Of course", "Go ahead", "Fine by me", "That's fine", "Sounds good", "No worries, go ahead"]) {
    assert.equal(asClientOn(t, "en"), true, `en: ${t}`);
    assert.equal(asClientOn(t, "auto"), true, `auto: ${t}`);
    assert.equal(asClientOn(t, "ar", "en"), true, `ar+en: ${t}`);
  }
  for (const t of ["Klart", "Gjerne", "Ikke noe problem", "Det er helt i orden"]) assert.equal(asClientOn(t, "nb"), true, `nb: ${t}`);
  for (const t of ["Klar", "Gerne", "Kein Problem", "Natürlich", "Von mir aus"]) assert.equal(asClientOn(t, "de"), true, `de: ${t}`);
});

test("consent: mixed-language yes words and every language's negations on a two-language or Auto board", () => {
  // A Norwegian yes inside an Arabic-English board is not a candidate language of that board, but Auto hears it.
  assert.equal(asClientOn("Klart, no problem", "auto"), true);
  assert.equal(asClientOn("Ja, أكيد", "auto"), true);
  assert.equal(asClientOn("Sure، تفضل", "ar", "en"), true);
  // Negations from both languages still win.
  for (const t of ["لا", "لا، no", "no", "No.", "not okay", "Not OK with me", "لا أوافق", "مش موافق", "أكيد لا", "Sure, but no recording", "أكيد، but not the recording", "لا، no problem for the notes but not the audio", "No, I'd rather not"]) {
    assert.equal(asClientOn(t, "auto"), false, `auto: ${t}`);
    assert.equal(asClientOn(t, "ar", "en"), false, `ar+en: ${t}`);
  }
});

test("consent: the new yes words keep the old guards (seller side, late lines, the question)", () => {
  assert.equal(isConsentUtterance("أكيد، no problem", null, { speaker: "seller", seq: 4, language: "auto" }), false);
  assert.equal(asClientOn("أكيد، no problem", "auto", null, 30), false);
  assert.equal(asClientOn("Of course, sure.", "en", null, 30), false);
  assert.equal(asClientOn("تسمحين لي أستخدم note-taking assistant يسجل ملاحظات المكالمة؟", "auto"), false);
});

test("consent: a short lead-in before the yes still counts, a lead-in before a no does not", () => {
  const ctx = { speaker: "client-1", seq: 3, language: "en" };
  assert.equal(isConsentUtterance("Oh, right. Yes, that's fine, go ahead.", null, ctx), true);
  assert.equal(isConsentUtterance("Oh, right. No.", null, ctx), false);
  assert.equal(isConsentUtterance("Well, no, not today.", null, ctx), false);
});

test("false yeses: restriction words, lookalike yes words and long answers are not consent on any board", () => {
  const no = (text: string, language: string) => assert.equal(isConsentUtterance(text, null, { speaker: "client-1", seq: 3, language }), false, `${language}: ${text}`);
  no("Proszę powtórzyć", "pl");
  no("Prego, mi dica", "it");
  no("ايه ده", "ar");
  for (const text of [
    "Don't mind the noise here",
    "Please do tell me more first",
    "Certainly a strange question",
    "That works for the notes but skip the recording",
    "No objection to notes, but I object to recording",
    "I see, fine, without the recording though",
    "Fine, as long as nothing is recorded",
    "Yes, without audio",
  ]) no(text, "en");
  no("Gjerne en kaffe", "nb");
  no("Ja, uten opptak", "nb");
  no("Graag wat meer uitleg eerst", "nl");
});

test("restriction words reject a yes in every language", () => {
  const cases: [string, string][] = [
    ["Ja, ohne Aufnahme", "de"], ["Ja, außer die Aufnahme", "de"], ["Ja, nur wenn nichts gespeichert wird", "de"], ["Ja, solange nichts gespeichert wird", "de"],
    ["Oui, sans enregistrement", "fr"], ["Oui, sauf l'enregistrement", "fr"], ["Oui, seulement si rien n'est gardé", "fr"], ["Oui, tant que rien n'est gardé", "fr"],
    ["Sí, sin grabación", "es"], ["Sí, excepto la grabación", "es"], ["Sí, salvo la grabación", "es"], ["Sí, solo si no se guarda", "es"], ["Sí, siempre que no se guarde", "es"],
    ["Sì, senza registrazione", "it"], ["Sì, tranne la registrazione", "it"], ["Sì, solo se non si salva", "it"], ["Sì, purché non si salvi", "it"],
    ["Sim, sem gravação", "pt"], ["Sim, exceto a gravação", "pt"], ["Sim, só se não gravar", "pt"], ["Sim, desde que não grave", "pt"],
    ["Ja, zonder opname", "nl"], ["Ja, behalve de opname", "nl"], ["Ja, alleen als niets bewaard wordt", "nl"], ["Ja, zolang niets bewaard wordt", "nl"],
    ["Ja, utan inspelning", "sv"], ["Ja, förutom inspelningen", "sv"], ["Ja, bara om inget sparas", "sv"],
    ["Ja, uden optagelse", "da"], ["Ja, undtagen optagelsen", "da"], ["Ja, kun hvis intet gemmes", "da"],
    ["Kyllä, ilman nauhoitusta", "fi"], ["Kyllä, paitsi nauhoitus", "fi"], ["Kyllä, vain jos mitään ei tallenneta", "fi"],
    ["Tak, bez nagrania", "pl"], ["Tak, oprócz nagrania", "pl"], ["Tak, tylko jeśli nic nie zapisujesz", "pl"],
    ["نعم، بدون تسجيل", "ar"], ["نعم، إلا التسجيل", "ar"], ["نعم، بس لو ما تسجل", "ar"], ["نعم، بشرط ما تسجل", "ar"],
    ["Ja, uten opptak", "nb"], ["Ja, bortsett fra opptaket", "nb"], ["Ja, med mindre det blir lagret", "nb"], ["Ja, så lenge ingenting lagres", "nb"],
    ["Yes, unless it is saved", "en"], ["Yes, only if nothing is kept", "en"], ["Yes, except the audio", "en"],
  ];
  for (const [text, language] of cases) assert.equal(isConsentUtterance(text, null, { speaker: "client-1", seq: 3, language }), false, `${language}: ${text}`);
});

test("the flagship mixed-language yes and the filler lead-in stay true", () => {
  for (const language of ["auto", "ar"]) assert.equal(isConsentUtterance("أكيد، no problem. تفضل.", null, { speaker: "client-1", seq: 3, language }), true, language);
  assert.equal(isConsentUtterance("Oh, right. Yes, that's fine, go ahead.", null, { speaker: "client-1", seq: 3, language: "en" }), true);
});
