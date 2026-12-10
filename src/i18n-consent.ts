import type { Lang } from "./i18n.ts";

/**
 * The consent script the seller reads to the client, and the words the spoken-yes matcher listens for.
 * The script carries legal meaning: every language keeps the sentences, their order and their meaning.
 * ar, pl and fi need a native-speaker pass before they are relied on.
 *
 * Matcher fragments are regex sources, matched case-insensitively with Unicode word edges, on text where
 * typographic apostrophes are plain and Arabic diacritics and alef variants are folded (so write Arabic with plain alef).
 */
export type ConsentScript = {
  intro: string;
  /** Speech goes to Microsoft in Sweden, text to Anthropic. */
  azure: string;
  /** Appended to azure when ElevenLabs is the backup. Starts with a space. */
  backup: string;
  /** Speech goes to ElevenLabs, text to Anthropic. */
  eleven: string;
  keepYes: string;
  keepNo: string;
  notes: string;
  /** The question the matcher listens for. */
  question: string;
};

export type ConsentWords = {
  /** A plain yes, at the start of a short line. */
  yes: string[];
  /** "No problem" style phrases: a yes, and not a negation even if they contain a no-word. */
  fine: string[];
  /** A no or a refusal. */
  no: string[];
  /** The client repeating the permission. */
  phrase: string[];
};

export const CONSENT: Record<Lang, ConsentScript> = {
  en: {
    intro: "I use a note tool called Kritt that turns what we say into text and notes, so we can build the plan together.",
    azure: "The speech is sent to Microsoft in Sweden to turn it into text, and the text is sent to Anthropic in the US to draft notes.",
    backup: " If it fails, ElevenLabs in the US takes over.",
    eleven: "The speech is sent to ElevenLabs to turn it into text, and the text is sent to Anthropic to draft notes. Both are in the US.",
    keepYes: "Kritt keeps the recording for 7 days, then deletes it.",
    keepNo: "Kritt does not keep the recording itself.",
    notes: "The notes stay with me until I delete them, and I will delete them if you ask. You can say no, and I will type instead.",
    question: "Is it OK that I write the conversation down?",
  },
  nb: {
    intro: "Jeg bruker et notatverktøy, Kritt, som gjør det vi sier om til tekst og notater, så vi kan bygge planen sammen.",
    azure: "Talen sendes til Microsoft i Sverige for å bli tekst, og teksten sendes til Anthropic i USA for å lage notater.",
    backup: " Hvis den svikter, tar ElevenLabs i USA over.",
    eleven: "Talen sendes til ElevenLabs for å bli tekst, og teksten sendes til Anthropic for å lage notater. Begge er i USA.",
    keepYes: "Kritt lagrer lydopptaket i 7 dager og sletter det så.",
    keepNo: "Kritt lagrer ikke selve lydopptaket.",
    notes: "Notatene blir liggende hos meg til jeg sletter dem, og jeg sletter dem hvis du ber om det. Du kan si nei, da skriver jeg på tastaturet i stedet.",
    question: "Er det greit at jeg skriver ned samtalen?",
  },
  sv: {
    intro: "Jag använder ett anteckningsverktyg, Kritt, som gör om det vi säger till text och anteckningar, så att vi kan bygga planen tillsammans.",
    azure: "Talet skickas till Microsoft i Sverige för att bli text, och texten skickas till Anthropic i USA för att skriva anteckningar.",
    backup: " Om det misslyckas tar ElevenLabs i USA över.",
    eleven: "Talet skickas till ElevenLabs för att bli text, och texten skickas till Anthropic för att skriva anteckningar. Båda finns i USA.",
    keepYes: "Kritt sparar ljudinspelningen i 7 dagar och raderar den sedan.",
    keepNo: "Kritt sparar inte själva ljudinspelningen.",
    notes: "Anteckningarna ligger kvar hos mig tills jag raderar dem, och jag raderar dem om du ber om det. Du kan säga nej, då skriver jag på tangentbordet i stället.",
    question: "Är det okej att jag skriver ner samtalet?",
  },
  da: {
    intro: "Jeg bruger et notatværktøj, Kritt, som laver det, vi siger, om til tekst og noter, så vi kan bygge planen sammen.",
    azure: "Talen sendes til Microsoft i Sverige for at blive til tekst, og teksten sendes til Anthropic i USA for at lave noter.",
    backup: " Hvis det svigter, overtager ElevenLabs i USA.",
    eleven: "Talen sendes til ElevenLabs for at blive til tekst, og teksten sendes til Anthropic for at lave noter. Begge ligger i USA.",
    keepYes: "Kritt gemmer lydoptagelsen i 7 dage og sletter den derefter.",
    keepNo: "Kritt gemmer ikke selve lydoptagelsen.",
    notes: "Noterne bliver hos mig, indtil jeg sletter dem, og jeg sletter dem, hvis du beder om det. Du kan sige nej, så skriver jeg på tastaturet i stedet.",
    question: "Er det i orden, at jeg skriver samtalen ned?",
  },
  // accepted as is by the owner, 2026-11-15
  fi: {
    intro: "Käytän muistiinpanotyökalua nimeltä Kritt, joka muuttaa sanomamme tekstiksi ja muistiinpanoiksi, jotta voimme rakentaa suunnitelman yhdessä.",
    azure: "Puhe lähetetään Microsoftille Ruotsiin tekstiksi muutettavaksi, ja teksti lähetetään Anthropicille Yhdysvaltoihin muistiinpanojen laatimista varten.",
    backup: " Jos se ei toimi, ElevenLabs Yhdysvalloissa ottaa työn hoitaakseen.",
    eleven: "Puhe lähetetään ElevenLabsille tekstiksi muutettavaksi, ja teksti lähetetään Anthropicille muistiinpanojen laatimista varten. Molemmat ovat Yhdysvalloissa.",
    keepYes: "Kritt säilyttää äänitallenteen 7 päivää ja poistaa sen sitten.",
    keepNo: "Kritt ei säilytä itse äänitallennetta.",
    notes: "Muistiinpanot pysyvät minulla, kunnes poistan ne, ja poistan ne, jos pyydät. Voit kieltäytyä, jolloin kirjoitan sen sijaan koneella.",
    question: "Onko okei, että kirjoitan keskustelun muistiin?",
  },
  de: {
    intro: "Ich nutze ein Notizwerkzeug namens Kritt, das unser Gespräch in Text und Notizen umwandelt, damit wir den Plan gemeinsam erarbeiten können.",
    azure: "Die Sprache wird an Microsoft in Schweden gesendet, um in Text umgewandelt zu werden, und der Text wird an Anthropic in den USA gesendet, um Notizen zu erstellen.",
    backup: " Falls das ausfällt, übernimmt ElevenLabs in den USA.",
    eleven: "Die Sprache wird an ElevenLabs gesendet, um in Text umgewandelt zu werden, und der Text wird an Anthropic gesendet, um Notizen zu erstellen. Beide sitzen in den USA.",
    keepYes: "Kritt speichert die Aufnahme 7 Tage und löscht sie danach.",
    keepNo: "Kritt speichert die Aufnahme selbst nicht.",
    notes: "Die Notizen bleiben bei mir, bis ich sie lösche, und ich lösche sie, wenn Sie das möchten. Sie können Nein sagen, dann tippe ich stattdessen mit.",
    question: "Ist es in Ordnung, wenn ich das Gespräch mitschreibe?",
  },
  fr: {
    intro: "J'utilise un outil de prise de notes, Kritt, qui transforme ce que nous disons en texte et en notes, afin que nous construisions le plan ensemble.",
    azure: "La voix est envoyée à Microsoft en Suède pour être transformée en texte, et le texte est envoyé à Anthropic aux États-Unis pour rédiger des notes.",
    backup: " En cas de panne, ElevenLabs aux États-Unis prend le relais.",
    eleven: "La voix est envoyée à ElevenLabs pour être transformée en texte, et le texte est envoyé à Anthropic pour rédiger des notes. Les deux sont aux États-Unis.",
    keepYes: "Kritt conserve l'enregistrement pendant 7 jours, puis le supprime.",
    keepNo: "Kritt ne conserve pas l'enregistrement lui-même.",
    notes: "Les notes restent chez moi jusqu'à ce que je les supprime, et je les supprimerai si vous le demandez. Vous pouvez refuser, et je taperai alors les notes à la place.",
    question: "Êtes-vous d'accord pour que je note la conversation ?",
  },
  es: {
    intro: "Uso una herramienta de notas, Kritt, que convierte lo que decimos en texto y notas, para que podamos construir el plan juntos.",
    azure: "La voz se envía a Microsoft en Suecia para convertirla en texto, y el texto se envía a Anthropic en Estados Unidos para redactar notas.",
    backup: " Si falla, ElevenLabs en Estados Unidos toma el relevo.",
    eleven: "La voz se envía a ElevenLabs para convertirla en texto, y el texto se envía a Anthropic para redactar notas. Ambos están en Estados Unidos.",
    keepYes: "Kritt guarda la grabación durante 7 días y después la borra.",
    keepNo: "Kritt no guarda la grabación en sí.",
    notes: "Las notas se quedan conmigo hasta que las borre, y las borraré si usted me lo pide. Puede decir que no, y entonces escribiré en el teclado.",
    question: "¿Le parece bien que anote la conversación?",
  },
  it: {
    intro: "Uso uno strumento per gli appunti, Kritt, che trasforma ciò che diciamo in testo e note, così possiamo costruire il piano insieme.",
    azure: "La voce viene inviata a Microsoft in Svezia per essere trasformata in testo, e il testo viene inviato ad Anthropic negli Stati Uniti per redigere le note.",
    backup: " Se non funziona, subentra ElevenLabs negli Stati Uniti.",
    eleven: "La voce viene inviata a ElevenLabs per essere trasformata in testo, e il testo viene inviato ad Anthropic per redigere le note. Entrambi si trovano negli Stati Uniti.",
    keepYes: "Kritt conserva la registrazione per 7 giorni e poi la elimina.",
    keepNo: "Kritt non conserva la registrazione stessa.",
    notes: "Le note restano da me finché non le elimino, e le eliminerò se me lo chiede. Può dire di no, e in quel caso scriverò con la tastiera.",
    question: "Le va bene che io annoti la conversazione?",
  },
  pt: {
    intro: "Uso uma ferramenta de notas, o Kritt, que transforma o que dizemos em texto e notas, para construirmos o plano em conjunto.",
    azure: "A fala é enviada para a Microsoft, na Suécia, para ser convertida em texto, e o texto é enviado para a Anthropic, nos EUA, para redigir notas.",
    backup: " Se falhar, a ElevenLabs, nos EUA, assume.",
    eleven: "A fala é enviada para a ElevenLabs para ser convertida em texto, e o texto é enviado para a Anthropic para redigir notas. Ambas ficam nos EUA.",
    keepYes: "O Kritt guarda a gravação durante 7 dias e depois elimina-a.",
    keepNo: "O Kritt não guarda a gravação em si.",
    notes: "As notas ficam comigo até eu as eliminar, e elimino-as se o pedir. Pode dizer que não, e escreverei no teclado.",
    question: "Está de acordo que eu tome nota da conversa?",
  },
  nl: {
    intro: "Ik gebruik een notitietool, Kritt, die wat we zeggen omzet in tekst en notities, zodat we het plan samen kunnen opbouwen.",
    azure: "De spraak wordt naar Microsoft in Zweden gestuurd om er tekst van te maken, en de tekst gaat naar Anthropic in de VS om notities op te stellen.",
    backup: " Als dat uitvalt, neemt ElevenLabs in de VS het over.",
    eleven: "De spraak wordt naar ElevenLabs gestuurd om er tekst van te maken, en de tekst gaat naar Anthropic om notities op te stellen. Beide zitten in de VS.",
    keepYes: "Kritt bewaart de opname 7 dagen en verwijdert haar daarna.",
    keepNo: "Kritt bewaart de opname zelf niet.",
    notes: "De notities blijven bij mij tot ik ze verwijder, en ik verwijder ze als u dat vraagt. U kunt nee zeggen, dan typ ik in plaats daarvan.",
    question: "Vindt u het goed dat ik het gesprek opschrijf?",
  },
  // accepted as is by the owner, 2026-11-15
  pl: {
    intro: "Korzystam z narzędzia do notatek, Kritt, które zamienia to, co mówimy, na tekst i notatki, żebyśmy mogli wspólnie zbudować plan.",
    azure: "Mowa jest wysyłana do Microsoftu w Szwecji, aby zamienić ją na tekst, a tekst trafia do Anthropic w USA, aby przygotować notatki.",
    backup: " Jeśli to zawiedzie, przejmuje ElevenLabs w USA.",
    eleven: "Mowa jest wysyłana do ElevenLabs, aby zamienić ją na tekst, a tekst trafia do Anthropic, aby przygotować notatki. Obie firmy są w USA.",
    keepYes: "Kritt przechowuje nagranie przez 7 dni, a potem je usuwa.",
    keepNo: "Kritt nie przechowuje samego nagrania.",
    notes: "Notatki zostają u mnie, dopóki ich nie usunę, a usunę je na Państwa prośbę. Mogą Państwo odmówić, a wtedy będę pisać na klawiaturze.",
    question: "Czy mogę zapisywać tę rozmowę?",
  },
  // reviewed by a native speaker (owner), 2026-11-15
  ar: {
    intro: "أستخدم أداة لتدوين الملاحظات اسمها Kritt تحوّل ما نقوله إلى نص وملاحظات، حتى نبني الخطة معًا.",
    azure: "يُرسَل الكلام إلى Microsoft في السويد لتحويله إلى نص، ويُرسَل النص إلى Anthropic في الولايات المتحدة لصياغة الملاحظات.",
    backup: " وإذا تعطّل ذلك، تتولى ElevenLabs في الولايات المتحدة الأمر.",
    eleven: "يُرسَل الكلام إلى ElevenLabs لتحويله إلى نص، ويُرسَل النص إلى Anthropic لصياغة الملاحظات. وكلتاهما في الولايات المتحدة.",
    keepYes: "تحتفظ Kritt بالتسجيل الصوتي لمدة 7 أيام ثم تحذفه.",
    keepNo: "لا تحتفظ Kritt بالتسجيل الصوتي نفسه.",
    notes: "تبقى الملاحظات لديّ إلى أن أحذفها، وسأحذفها إذا طلبتم ذلك. يمكنكم أن تقولوا لا، وعندها سأكتب على لوحة المفاتيح بدلًا من ذلك.",
    question: "هل يناسبكم أن أدوّن المحادثة كتابةً؟",
  },
};

export const CONSENT_WORDS: Record<Lang, ConsentWords> = {
  en: {
    yes: ["yes", "yeah", "yep", "sure", "fine", "that's fine", "that is fine", "go ahead", "of course", "absolutely", "ok", "okay", "fine by me", "sounds good", "that works", "all good", "certainly", "by all means", "please do"],
    fine: ["no problem", "no worries", "not a problem", "no issue", "no objection", "i don't mind", "don't mind"],
    no: ["no", "not", "don't", "do not", "rather not", "prefer not", "never", "[\\p{L}]+n't", "cannot", "rather", "instead", "by hand", "without", "except", "unless", "only if", "as long as", "skip"],
    phrase: ["ok (?:that|if) you write (?:this|it|the conversation) down", "ok to write (?:this|it|the conversation) down", "fine for you to write (?:this|it) down", "you can write (?:this|it|the conversation) down", "i agree to the notes"],
  },
  nb: {
    yes: ["ja", "jo", "jepp", "javisst", "ja da", "greit", "det er greit", "det går fint", "fint", "ok", "okay", "helt greit", "absolutt", "selvfølgelig", "klart", "klart det", "gjerne", "det er helt i orden", "det er i orden", "i orden"],
    fine: ["ikke noe problem", "ingen problem", "ikke noe i veien", "ingen innvendinger"],
    no: ["nei", "ikke", "ikkje", "ingen", "inga", "inget", "helst ikke", "heller", "hellere", "selv", "uten", "bortsett", "med mindre", "så lenge"],
    phrase: ["(?:greit|ok|i orden|fint) at (?:du|jeg|vi) skriver ned(?: samtalen)?", "greit at samtalen skrives ned", "du kan skrive (?:det|dette|samtalen) ned"],
  },
  sv: {
    yes: ["ja", "jo", "japp", "visst", "absolut", "självklart", "okej", "ok", "det är okej", "det går bra", "gärna", "kör på", "helt okej", "klart", "javisst", "det är lugnt"],
    fine: ["inga problem", "inget problem", "ingen fara"],
    no: ["nej", "nä", "inte", "inga", "ingen", "inget", "helst inte", "hellre", "själv", "utan", "förutom", "bara om"],
    phrase: ["(?:okej|ok|lugnt|fint|bra) (?:att|om) (?:du|ni|jag|vi) (?:skriver|antecknar|dokumenterar) (?:ner|upp)(?: samtalet)?", "(?:du|ni) får (?:skriva|anteckna) (?:ner|upp) (?:det|samtalet)"],
  },
  da: {
    yes: ["ja", "jo", "jep", "selvfølgelig", "absolut", "okay", "ok", "det er i orden", "det er fint", "det går fint", "gerne", "fint"],
    fine: ["ikke noget problem", "ingen problemer", "ingen problem"],
    no: ["nej", "næ", "ikke", "ingen", "inga", "helst ikke", "hellere", "heller", "selv", "uden", "undtagen", "kun hvis"],
    phrase: ["(?:okay|ok|i orden|fint) at (?:du|i|jeg|vi) skriver (?:samtalen )?ned", "(?:du|i) må gerne skrive (?:det|samtalen) ned"],
  },
  fi: {
    yes: ["kyllä", "joo", "jep", "okei", "ok", "selvä", "totta kai", "ehdottomasti", "tietysti", "sopii", "se sopii", "ihan hyvä", "hyvä"],
    fine: ["ei haittaa", "ei se haittaa", "ei ongelmaa", "ei hätää"],
    no: ["ei", "en", "en halua", "en mielelläni", "ei kiitos", "mieluummin ei", "mieluummin", "kädellä", "ilman", "paitsi", "vain jos"],
    phrase: ["(?:okei|ok|sopii|selvä)[,]? (?:jos|että) (?:kirjoitat|kirjoitatte|kirjoitan|kirjoitamme) (?:keskustelun|sen|tämän) (?:muistiin|ylös)", "(?:saat|voit|voitte) kirjoittaa (?:sen|keskustelun) (?:muistiin|ylös)"],
  },
  de: {
    yes: ["ja", "jawohl", "jep", "klar", "natürlich", "selbstverständlich", "gern", "gerne", "okay", "ok", "in ordnung", "alles klar", "passt", "einverstanden", "das ist in ordnung", "das ist okay", "das passt", "gerne doch", "sicher", "sicher doch", "mach ruhig", "machen sie ruhig"],
    fine: ["kein problem", "kein thema", "von mir aus", "kein ding", "keine bedenken", "keine einwände", "nichts dagegen"],
    no: ["nein", "nee", "nicht", "kein", "keine", "keinen", "keiner", "lieber", "stattdessen", "von hand", "auf keinen fall", "ohne", "außer", "nur wenn", "solange"],
    phrase: ["(?:ok|okay|in ordnung|einverstanden)[,]? (?:wenn|dass) (?:ich|sie|du|wir)(?![\\p{L}]).{0,40}?(?:mitschreib|aufschreib|notier|schreib)\\p{L}*", "(?:sie|du) (?:dürfen|darfst|können|kannst) (?:das|es|das gespräch) (?:gerne )?(?:mitschreiben|aufschreiben|notieren)"],
  },
  fr: {
    yes: ["oui", "ouais", "bien sûr", "évidemment", "absolument", "d'accord", "ok", "okay", "ça marche", "ça me va", "volontiers", "tout à fait", "très bien", "c'est bon", "bien entendu", "carrément", "allez-y", "vas-y"],
    fine: ["pas de problème", "pas de souci", "aucun problème"],
    no: ["non", "pas", "jamais", "plutôt", "préfère", "surtout pas", "à la main", "sans", "sauf", "seulement si", "tant que"],
    phrase: ["(?:ok|okay|d'accord|bon|bien)\\s*(?:pour )?(?:que|si) (?:vous|tu|je|j'|on|nous).{0,40}?(?:note|écri|prenn|prend)\\p{L}*", "vous pouvez (?:noter|écrire|prendre des notes)"],
  },
  es: {
    yes: ["sí", "si", "claro", "por supuesto", "vale", "de acuerdo", "ok", "okay", "perfecto", "adelante", "está bien", "me parece bien", "desde luego", "claro que sí", "bueno", "por mí bien", "adelante por favor", "cómo no"],
    fine: ["sin problema", "no hay problema", "no pasa nada", "no me importa"],
    no: ["no", "non", "nunca", "jamás", "mejor no", "prefiero", "preferiría", "tampoco", "a mano", "sin", "excepto", "salvo", "solo si", "siempre que"],
    phrase: ["(?:está bien|le parece bien|te parece bien|me parece bien|vale|de acuerdo|ok|okay)\\s*(?:que|si)\\s+(?:usted |tú |yo |nosotros |ustedes )?(?:anote|apunte|escriba|escribas|escribamos|tome|tomes|tomemos)\\p{L}*", "(?:puede|puedes|pueden) (?:anotar|apuntar|escribir|tomar nota)"],
  },
  it: {
    yes: ["sì", "si", "certo", "certamente", "ovviamente", "va bene", "d'accordo", "ok", "okay", "perfetto", "volentieri", "assolutamente", "per me va bene", "ma certo", "sicuro", "figurati"],
    fine: ["nessun problema", "non c'è problema", "non ho problemi", "non fa niente"],
    no: ["no", "non", "mai", "preferirei", "preferisco", "meglio di no", "a mano", "senza", "tranne", "solo se", "purché"],
    phrase: ["(?:va bene|d'accordo|ok|okay|le va bene|ti va bene|mi va bene)\\s*(?:che|se)\\s+(?:io |lei |tu |noi )?(?:annot|scriv|prend|registr)\\p{L}*", "(?:può|puoi|potete) (?:annotare|scrivere|prendere appunti)"],
  },
  pt: {
    yes: ["sim", "claro", "com certeza", "pode ser", "ok", "okay", "está bem", "está bom", "tudo bem", "de acordo", "perfeito", "à vontade", "claro que sim", "concordo", "sem dúvida"],
    fine: ["sem problema", "não há problema", "não tem problema", "não faz mal"],
    no: ["não", "nao", "nunca", "prefiro", "melhor não", "nem", "à mão", "sem", "exceto", "só se", "desde que"],
    phrase: ["(?:de acordo|ok|okay|está bem|tudo bem|concordo)\\s*(?:que|se)?\\s*(?:eu |o senhor |a senhora |nós |você )?(?:tome|escreva|anote|registe|grave)\\p{L}*", "pode(?:m)? (?:tomar nota|escrever|anotar|registar)"],
  },
  nl: {
    yes: ["ja", "jawel", "jazeker", "zeker", "natuurlijk", "prima", "goed", "oké", "oke", "ok", "okay", "akkoord", "ga je gang", "ga uw gang", "dat is goed", "dat is prima", "dat mag", "doe maar", "gerust", "natuurlijk hoor", "graag"],
    fine: ["geen probleem", "geen bezwaar", "geen punt"],
    no: ["nee", "niet", "geen", "liever", "nooit", "met de hand", "handmatig", "zonder", "behalve", "alleen als", "zolang"],
    phrase: ["(?:prima|goed|oké|oke|ok|okay|akkoord)\\s*(?:dat|als)\\s+(?:ik|u|je|wij)\\s+.{0,30}?(?:opschrijf|opschrijven|noteer|noteren|opneem|vastleg)\\p{L}*", "u mag (?:het|dat|het gesprek) (?:opschrijven|noteren)"],
  },
  pl: {
    yes: ["tak", "jasne", "oczywiście", "pewnie", "dobrze", "w porządku", "ok", "okej", "zgoda", "zgadzam się", "proszę bardzo", "śmiało", "jak najbardziej", "może być", "oczywiście że tak"],
    fine: ["nie ma problemu", "bez problemu", "nie szkodzi", "nie mam nic przeciwko"],
    no: ["nie", "nigdy", "wolał\\p{L}*", "wolę", "raczej nie", "ręcznie", "bez", "oprócz", "tylko jeśli"],
    phrase: ["(?:w porządku|dobrze|ok|okej|zgoda)\\W+(?:że|żebym|jeśli)\\s.{0,40}?(?:zapisuj|zapisz|notuj|notowa)\\p{L}*", "(?:może|możecie|możesz|mogą|możemy) .{0,20}?(?:zapisywa|zapisać|notować)\\p{L}*"],
  },
  ar: {
    yes: ["نعم", "ايوه", "ايوا", "اجل", "تمام", "موافق", "موافقة", "طيب", "اوكي", "اوك", "اكيد", "بالتاكيد", "بكل تاكيد", "ماشي", "حاضر", "طبعا", "بالطبع", "عادي", "ولا يهمك", "تفضل", "زين", "يصير", "اوكيه", "اكيد اكيد", "طبعا طبعا", "اي نعم", "تمام التمام", "على راسي", "اوكي تمام"],
    fine: ["لا باس", "لا مشكلة", "لا مانع", "ما في مشكلة", "مافي مشكلة", "ما فيه مشكلة", "ما عندي مانع", "ما عندي مشكلة", "ما في اي مشكلة", "مافي اي مشكلة", "ما في مانع", "مافي مانع", "ما فيه مانع", "لا اشكال", "ما في اشكال", "مو مشكلة", "مش مشكلة"],
    no: ["لا", "مش", "ما", "مو", "ليس", "لست", "ابدا", "لن", "بلاش", "غير", "لم", "الا", "كلا", "بدلا", "افضل", "بيدي", "بدون", "بس لو", "بشرط"],
    phrase: ["(?:موافق|يناسبني|لا باس|لا مانع|يمكنك|تقدر|تستطيع|بامكانك|مسموح)\\s.{0,25}?(?:تدون|تكتب|تسجل|تدوين|كتابة|اكتب|ادون)\\p{L}*"],
  },
};

/** Fold text before matching: plain apostrophes, no Arabic diacritics or tatweel, one alef. */
export function foldForConsent(text: string): string {
  return text
    .replace(/[’‘`´]/g, "'")
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[آأإٱ]/g, "ا")
    .normalize("NFC");
}
