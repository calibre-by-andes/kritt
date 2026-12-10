import type { Lang } from "./i18n.ts";

/**
 * Conversation station strings. topics: 6 titles; checks: 18 labels, 3 per topic; openers: 6 questions.
 * All in the order of TOPICS in station.ts: objective, problems, visionmatch, value, power, plan.
 * ar, pl and fi need a native-speaker pass before they are relied on.
 */
export type StationStrings = { topics: string[]; checks: string[]; openers: string[] };

export const STATION: Record<Lang, StationStrings> = {
  en: {
    topics: ["Goal and issue", "Problems", "Their picture of the fix", "Value", "Power", "Plan"],
    checks: [
      "The result they want", "By when, and why now", "The gap with today's way",
      "The cause, in their words", "What it costs or leads to", "What they do or tried today",
      "What a fix must do", "Our capability tied to the need, confirmed", "Why us over the alternatives",
      "A figure: measure, baseline, target", "Cost of leaving it", "What it means for the person",
      "Who decides and holds budget", "Who influences, uses or could stop it", "How they buy",
      "Next step with owner and date", "Timeline to decision and value", "Concerns heard and handled",
    ],
    openers: [
      "What do you want to have achieved, and by when?", "What makes this hard today?", "If this were solved, what would it look like?",
      "What is it worth to you to get this solved?", "Who else needs to be part of a decision like this?", "What is a natural next step, and when?",
    ],
  },
  nb: {
    topics: ["Mål og utfordring", "Problemer", "Løsningsbilde", "Verdi", "Makt", "Plan"],
    checks: [
      "Målet de vil nå", "Når, og hvorfor nå", "Gapet med dagens måte",
      "Årsaken, med deres ord", "Hva det koster eller fører til", "Hva de gjør eller har prøvd i dag",
      "Hva en løsning må gjøre", "Vår evne koblet til behovet, bekreftet", "Hvorfor oss fremfor alternativer",
      "Et tall: måling, nivå i dag, mål", "Prisen for å la det ligge", "Hva det betyr for personen",
      "Hvem som bestemmer og har budsjett", "Hvem påvirker, bruker eller kan stoppe", "Hvordan de kjøper",
      "Neste steg med eier og dato", "Tidslinje til beslutning og verdi", "Innvendinger hørt og håndtert",
    ],
    openers: [
      "Hva vil dere ha oppnådd, og innen når?", "Hva er det som gjør det vanskelig i dag?", "Hvis dette var løst, hvordan ville det sett ut?",
      "Hva er det verdt for dere å få dette løst?", "Hvem andre må være med på en slik beslutning?", "Hva er et naturlig neste steg, og når?",
    ],
  },
  sv: {
    topics: ["Mål och utmaning", "Problem", "Deras bild av lösningen", "Värde", "Beslutsmakt", "Plan"],
    checks: [
      "Resultatet de vill nå", "Till när, och varför nu", "Gapet mot dagens sätt",
      "Orsaken, med deras ord", "Vad det kostar eller leder till", "Vad de gör eller har provat i dag",
      "Vad en lösning måste göra", "Vår förmåga kopplad till behovet, bekräftad", "Varför vi framför alternativen",
      "En siffra: mått, nivå i dag, mål", "Kostnaden för att låta det vara", "Vad det betyder för personen",
      "Vem som bestämmer och har budget", "Vem som påverkar, använder eller kan stoppa", "Hur de köper",
      "Nästa steg med ägare och datum", "Tidslinje till beslut och värde", "Invändningar hörda och hanterade",
    ],
    openers: [
      "Vad vill ni ha uppnått, och till när?", "Vad är det som gör det svårt i dag?", "Om det här var löst, hur skulle det se ut?",
      "Vad är det värt för er att få det här löst?", "Vilka andra måste vara med i ett sådant beslut?", "Vad är ett naturligt nästa steg, och när?",
    ],
  },
  da: {
    topics: ["Mål og udfordring", "Problemer", "Deres billede af løsningen", "Værdi", "Beslutningsmagt", "Plan"],
    checks: [
      "Det resultat, de vil nå", "Inden hvornår, og hvorfor nu", "Gabet til dagens måde",
      "Årsagen, med deres ord", "Hvad det koster eller fører til", "Hvad de gør eller har prøvet i dag",
      "Hvad en løsning skal kunne", "Vores evne koblet til behovet, bekræftet", "Hvorfor os frem for alternativerne",
      "Et tal: måling, niveau i dag, mål", "Prisen for at lade det ligge", "Hvad det betyder for personen",
      "Hvem der bestemmer og har budget", "Hvem der påvirker, bruger eller kan stoppe det", "Hvordan de køber",
      "Næste skridt med ejer og dato", "Tidslinje til beslutning og værdi", "Indvendinger hørt og håndteret",
    ],
    openers: [
      "Hvad vil I gerne have opnået, og inden hvornår?", "Hvad er det, der gør det svært i dag?", "Hvis det her var løst, hvordan ville det se ud?",
      "Hvad er det værd for jer at få det her løst?", "Hvem andre skal være med til sådan en beslutning?", "Hvad er et naturligt næste skridt, og hvornår?",
    ],
  },
  // accepted as is by the owner, 2026-11-15
  fi: {
    topics: ["Tavoite ja haaste", "Ongelmat", "Heidän kuvansa ratkaisusta", "Arvo", "Päätösvalta", "Suunnitelma"],
    checks: [
      "Tulos, jonka he haluavat", "Mihin mennessä ja miksi nyt", "Ero nykyiseen tapaan",
      "Syy heidän sanoillaan", "Mitä se maksaa tai mihin se johtaa", "Mitä he tekevät tai ovat kokeilleet tänään",
      "Mitä ratkaisun pitää tehdä", "Kykymme yhdistettynä tarpeeseen, vahvistettu", "Miksi me vaihtoehtojen sijaan",
      "Luku: mittari, nykytaso, tavoite", "Asian jättämisen hinta", "Mitä se merkitsee henkilölle",
      "Kuka päättää ja hallitsee budjettia", "Kuka vaikuttaa, käyttää tai voi pysäyttää", "Miten he ostavat",
      "Seuraava askel, vastuuhenkilö ja päivämäärä", "Aikajana päätökseen ja arvoon", "Vastaväitteet kuultu ja käsitelty",
    ],
    openers: [
      "Mitä haluatte saavuttaa, ja mihin mennessä?", "Mikä tekee tästä vaikeaa tänään?", "Jos tämä olisi ratkaistu, miltä se näyttäisi?",
      "Paljonko teille on arvoinen se, että tämä ratkeaa?", "Keiden muiden pitää olla mukana tällaisessa päätöksessä?", "Mikä olisi luonteva seuraava askel, ja milloin?",
    ],
  },
  de: {
    topics: ["Ziel und Anliegen", "Probleme", "Lösungsbild des Kunden", "Wert", "Entscheidungsmacht", "Plan"],
    checks: [
      "Das Ergebnis, das sie wollen", "Bis wann, und warum jetzt", "Die Lücke zur heutigen Arbeitsweise",
      "Die Ursache, in ihren Worten", "Was es kostet oder bewirkt", "Was sie heute tun oder versucht haben",
      "Was eine Lösung leisten muss", "Unsere Fähigkeit mit dem Bedarf verknüpft, bestätigt", "Warum wir statt der Alternativen",
      "Eine Zahl: Messgröße, Ausgangswert, Ziel", "Kosten des Nichtstuns", "Was es für die Person bedeutet",
      "Wer entscheidet und das Budget hält", "Wer beeinflusst, nutzt oder stoppen könnte", "Wie sie kaufen",
      "Nächster Schritt mit Verantwortlichem und Datum", "Zeitplan bis Entscheidung und Nutzen", "Einwände gehört und behandelt",
    ],
    openers: [
      "Was möchten Sie erreichen, und bis wann?", "Was macht es heute schwierig?", "Wenn das gelöst wäre, wie würde es aussehen?",
      "Was ist es Ihnen wert, das gelöst zu bekommen?", "Wer muss bei einer solchen Entscheidung noch mit am Tisch sitzen?", "Was wäre ein naheliegender nächster Schritt, und wann?",
    ],
  },
  fr: {
    topics: ["Objectif et enjeu", "Problèmes", "Leur vision de la solution", "Valeur", "Pouvoir de décision", "Plan"],
    checks: [
      "Le résultat qu'ils veulent", "Pour quand, et pourquoi maintenant", "L'écart avec la façon de faire actuelle",
      "La cause, dans leurs mots", "Ce que cela coûte ou entraîne", "Ce qu'ils font ou ont essayé aujourd'hui",
      "Ce qu'une solution doit faire", "Notre capacité reliée au besoin, confirmée", "Pourquoi nous plutôt que les alternatives",
      "Un chiffre : mesure, niveau actuel, cible", "Le coût de l'inaction", "Ce que cela signifie pour la personne",
      "Qui décide et détient le budget", "Qui influence, utilise ou pourrait bloquer", "Comment ils achètent",
      "Prochaine étape avec responsable et date", "Calendrier jusqu'à la décision et à la valeur", "Objections entendues et traitées",
    ],
    openers: [
      "Que voulez-vous avoir atteint, et pour quand ?", "Qu'est-ce qui rend cela difficile aujourd'hui ?", "Si cela était résolu, à quoi cela ressemblerait-il ?",
      "Que vaut pour vous le fait de résoudre cela ?", "Qui d'autre doit participer à une décision comme celle-ci ?", "Quelle serait une prochaine étape naturelle, et quand ?",
    ],
  },
  es: {
    topics: ["Objetivo y reto", "Problemas", "Su idea de la solución", "Valor", "Poder de decisión", "Plan"],
    checks: [
      "El resultado que quieren", "Para cuándo, y por qué ahora", "La brecha con la forma actual de trabajar",
      "La causa, con sus palabras", "Lo que cuesta o lo que provoca", "Lo que hacen o han probado hoy",
      "Lo que debe hacer una solución", "Nuestra capacidad ligada a la necesidad, confirmada", "Por qué nosotros y no las alternativas",
      "Una cifra: medida, nivel actual, objetivo", "El coste de dejarlo como está", "Lo que significa para la persona",
      "Quién decide y tiene el presupuesto", "Quién influye, usa o podría frenarlo", "Cómo compran",
      "Próximo paso con responsable y fecha", "Calendario hasta la decisión y el valor", "Objeciones escuchadas y tratadas",
    ],
    openers: [
      "¿Qué quieren haber logrado, y para cuándo?", "¿Qué es lo que lo hace difícil hoy?", "Si esto estuviera resuelto, ¿cómo se vería?",
      "¿Cuánto vale para ustedes resolver esto?", "¿Quién más tiene que participar en una decisión como esta?", "¿Cuál sería un próximo paso natural, y cuándo?",
    ],
  },
  it: {
    topics: ["Obiettivo e sfida", "Problemi", "La loro idea della soluzione", "Valore", "Potere decisionale", "Piano"],
    checks: [
      "Il risultato che vogliono", "Entro quando, e perché adesso", "Il divario rispetto al modo di oggi",
      "La causa, con le loro parole", "Quanto costa o cosa comporta", "Cosa fanno o hanno provato oggi",
      "Cosa deve fare una soluzione", "La nostra capacità collegata al bisogno, confermata", "Perché noi e non le alternative",
      "Un numero: misura, livello attuale, obiettivo", "Il costo di lasciare le cose come stanno", "Cosa significa per la persona",
      "Chi decide e ha il budget", "Chi influenza, usa o potrebbe fermare", "Come acquistano",
      "Prossimo passo con responsabile e data", "Tempi fino alla decisione e al valore", "Obiezioni ascoltate e gestite",
    ],
    openers: [
      "Cosa volete aver raggiunto, e entro quando?", "Cosa rende tutto questo difficile oggi?", "Se questo fosse risolto, che aspetto avrebbe?",
      "Quanto vale per voi risolvere questo problema?", "Chi altro deve partecipare a una decisione come questa?", "Quale sarebbe un prossimo passo naturale, e quando?",
    ],
  },
  pt: {
    topics: ["Objetivo e desafio", "Problemas", "A visão deles da solução", "Valor", "Poder de decisão", "Plano"],
    checks: [
      "O resultado que querem", "Até quando, e porquê agora", "A lacuna face à forma atual de trabalhar",
      "A causa, nas palavras deles", "O que custa ou o que provoca", "O que fazem ou já tentaram hoje",
      "O que uma solução tem de fazer", "A nossa capacidade ligada à necessidade, confirmada", "Porquê nós e não as alternativas",
      "Um número: medida, nível atual, meta", "O custo de deixar tudo como está", "O que significa para a pessoa",
      "Quem decide e tem o orçamento", "Quem influencia, usa ou poderia travar", "Como compram",
      "Próximo passo com responsável e data", "Calendário até à decisão e ao valor", "Objeções ouvidas e tratadas",
    ],
    openers: [
      "O que querem ter alcançado, e até quando?", "O que torna isto difícil hoje?", "Se isto estivesse resolvido, como seria?",
      "Quanto vale para vós resolver isto?", "Quem mais tem de participar numa decisão como esta?", "Qual seria um próximo passo natural, e quando?",
    ],
  },
  nl: {
    topics: ["Doel en uitdaging", "Problemen", "Hun beeld van de oplossing", "Waarde", "Beslissingsmacht", "Plan"],
    checks: [
      "Het resultaat dat ze willen", "Tegen wanneer, en waarom nu", "De kloof met de huidige werkwijze",
      "De oorzaak, in hun woorden", "Wat het kost of waartoe het leidt", "Wat ze nu doen of geprobeerd hebben",
      "Wat een oplossing moet kunnen", "Ons vermogen gekoppeld aan de behoefte, bevestigd", "Waarom wij en niet de alternatieven",
      "Een getal: meting, huidig niveau, doel", "De prijs van niets doen", "Wat het voor de persoon betekent",
      "Wie beslist en het budget heeft", "Wie beïnvloedt, gebruikt of kan stoppen", "Hoe ze kopen",
      "Volgende stap met eigenaar en datum", "Tijdlijn naar besluit en waarde", "Bezwaren gehoord en behandeld",
    ],
    openers: [
      "Wat wilt u bereikt hebben, en tegen wanneer?", "Wat maakt dit vandaag lastig?", "Als dit opgelost was, hoe zou dat eruitzien?",
      "Wat is het u waard om dit opgelost te krijgen?", "Wie moet er nog meer meebeslissen over zoiets?", "Wat is een logische volgende stap, en wanneer?",
    ],
  },
  // accepted as is by the owner, 2026-11-15
  pl: {
    topics: ["Cel i wyzwanie", "Problemy", "Ich wizja rozwiązania", "Wartość", "Władza decyzyjna", "Plan"],
    checks: [
      "Rezultat, którego chcą", "Do kiedy i dlaczego teraz", "Luka względem dzisiejszego sposobu pracy",
      "Przyczyna, ich słowami", "Ile to kosztuje lub do czego prowadzi", "Co robią lub próbowali dziś",
      "Co rozwiązanie musi zapewnić", "Nasze możliwości powiązane z potrzebą, potwierdzone", "Dlaczego my, a nie alternatywy",
      "Liczba: miara, poziom dziś, cel", "Koszt pozostawienia sprawy bez zmian", "Co to oznacza dla osoby",
      "Kto decyduje i ma budżet", "Kto wpływa, używa lub może zatrzymać", "Jak kupują",
      "Następny krok z właścicielem i datą", "Harmonogram do decyzji i wartości", "Obiekcje wysłuchane i omówione",
    ],
    openers: [
      "Co chcą Państwo osiągnąć i do kiedy?", "Co utrudnia to dzisiaj?", "Gdyby to było rozwiązane, jak by to wyglądało?",
      "Ile jest dla Państwa warte rozwiązanie tego?", "Kto jeszcze musi uczestniczyć w takiej decyzji?", "Jaki byłby naturalny następny krok i kiedy?",
    ],
  },
  // accepted as is by the owner, 2026-11-15
  ar: {
    topics: ["الهدف والتحدي", "المشكلات", "تصوّرهم للحل", "القيمة", "صلاحية القرار", "الخطة"],
    checks: [
      "النتيجة التي يريدونها", "بحلول متى، ولماذا الآن", "الفجوة مع الطريقة الحالية",
      "السبب، بكلماتهم", "ما تكلّفه أو ما تؤدي إليه", "ما يفعلونه أو جرّبوه حتى اليوم",
      "ما يجب أن يحققه الحل", "قدرتنا مرتبطة بالحاجة، ومؤكَّدة", "لماذا نحن دون البدائل",
      "رقم: المقياس والمستوى الحالي والهدف", "كلفة ترك الأمر على حاله", "ماذا يعني ذلك للشخص",
      "من يقرر ويملك الميزانية", "من يؤثر أو يستخدم أو قد يوقف", "كيف يشترون",
      "الخطوة التالية مع المسؤول والتاريخ", "الجدول الزمني حتى القرار والقيمة", "الاعتراضات المسموعة والمعالجة",
    ],
    openers: [
      "ما الذي تريدون تحقيقه، وبحلول متى؟", "ما الذي يجعل الأمر صعبًا اليوم؟", "لو كان هذا محلولًا، كيف سيبدو؟",
      "كم يساوي لكم حلّ هذا الأمر؟", "من يجب أن يشارك أيضًا في قرار كهذا؟", "ما الخطوة التالية الطبيعية، ومتى؟",
    ],
  },
};
