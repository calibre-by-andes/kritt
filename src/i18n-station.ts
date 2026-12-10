import type { Lang } from "./i18n.ts";

/**
 * Conversation station strings. topics: 6 titles; checks: 18 labels, 3 per topic; openers: 6 questions.
 * All in the order of TOPICS in station.ts: objective, problems, fit, value, power, plan.
 * Written for Kritt in plain words. fi, pl and ar use the English text until a native speaker writes them.
 */
export type StationStrings = { topics: string[]; checks: string[]; openers: string[] };

export const STATION: Record<Lang, StationStrings> = {
  en: {
    topics: ["Goal", "Problems", "Fit", "Value", "Power", "Plan"],
    checks: [
      "What they want to achieve", "The date it matters by, and what sets it", "What is stopping it today",
      "What is going wrong, in their own words", "Who or what it hurts", "What they have already tried",
      "What a good answer must do for them", "How our offer meets that, and they agree", "Why they would pick us",
      "A number that shows the change", "What waiting costs them", "What is in it for the person we speak to",
      "Who signs off and holds the budget", "Who else has a say or a veto", "The steps they follow to buy",
      "The next step: who, and by when", "The path from here to a decision", "Doubts they raised and how we answered",
    ],
    openers: [
      "What outcome are you after, and by when?", "What is getting in the way right now?", "What would a good answer look like for you?",
      "What would getting this done be worth?", "Who else would have a say in a decision like this?", "What would be a sensible next step, and when?",
    ],
  },
  nb: {
    topics: ["Mål", "Problemer", "Passform", "Verdi", "Makt", "Plan"],
    checks: [
      "Hva de vil oppnå", "Datoen det haster mot, og hva som setter den", "Hva som står i veien i dag",
      "Hva som går galt, med deres egne ord", "Hvem eller hva det rammer", "Hva de allerede har forsøkt",
      "Hva et godt svar må gjøre for dem", "Hvordan tilbudet vårt møter det, og de er enige", "Hvorfor de ville velge oss",
      "Et tall som viser endringen", "Hva det koster dem å vente", "Hva personen vi snakker med får ut av det",
      "Hvem som godkjenner og har budsjettet", "Hvem andre som har noe å si eller kan nedlegge veto", "Stegene de følger når de kjøper",
      "Neste steg: hvem, og innen når", "Veien herfra til en beslutning", "Tvil de tok opp, og hvordan vi svarte",
    ],
    openers: [
      "Hvilket utfall er dere ute etter, og innen når?", "Hva står i veien akkurat nå?", "Hvordan ville et godt svar sett ut for dere?",
      "Hva ville det vært verdt å få dette gjort?", "Hvem andre har noe å si i en beslutning som denne?", "Hva ville vært et fornuftig neste steg, og når?",
    ],
  },
  sv: {
    topics: ["Mål", "Problem", "Passform", "Värde", "Makt", "Plan"],
    checks: [
      "Vad de vill uppnå", "Datumet det gäller till, och vad som sätter det", "Vad som står i vägen i dag",
      "Vad som går fel, med deras egna ord", "Vem eller vad det drabbar", "Vad de redan har provat",
      "Vad ett bra svar måste göra för dem", "Hur vårt erbjudande möter det, och de håller med", "Varför de skulle välja oss",
      "Ett tal som visar förändringen", "Vad det kostar dem att vänta", "Vad personen vi pratar med får ut av det",
      "Vem som godkänner och har budgeten", "Vem mer som har något att säga eller kan lägga in veto", "Stegen de följer när de köper",
      "Nästa steg: vem, och senast när", "Vägen härifrån till ett beslut", "Tvivel de tog upp, och hur vi svarade",
    ],
    openers: [
      "Vilket resultat är ni ute efter, och till när?", "Vad står i vägen just nu?", "Hur skulle ett bra svar se ut för er?",
      "Vad skulle det vara värt att få detta gjort?", "Vem mer har något att säga om ett beslut som detta?", "Vad vore ett rimligt nästa steg, och när?",
    ],
  },
  da: {
    topics: ["Mål", "Problemer", "Pasform", "Værdi", "Magt", "Plan"],
    checks: [
      "Hvad de vil opnå", "Datoen det skal være klart til, og hvad der fastsætter den", "Hvad der står i vejen i dag",
      "Hvad der går galt, med deres egne ord", "Hvem eller hvad det rammer", "Hvad de allerede har prøvet",
      "Hvad et godt svar skal kunne for dem", "Hvordan vores tilbud møder det, og de er enige", "Hvorfor de ville vælge os",
      "Et tal der viser ændringen", "Hvad det koster dem at vente", "Hvad personen vi taler med får ud af det",
      "Hvem der godkender og har budgettet", "Hvem andre der har indflydelse eller kan nedlægge veto", "Trinnene de følger, når de køber",
      "Næste skridt: hvem, og senest hvornår", "Vejen herfra til en beslutning", "Tvivl de rejste, og hvordan vi svarede",
    ],
    openers: [
      "Hvilket resultat er I ude efter, og til hvornår?", "Hvad står i vejen lige nu?", "Hvordan ville et godt svar se ud for jer?",
      "Hvad ville det være værd at få det gjort?", "Hvem andre har indflydelse på en beslutning som denne?", "Hvad ville være et fornuftigt næste skridt, og hvornår?",
    ],
  },
  fi: {
    topics: ["Goal", "Problems", "Fit", "Value", "Power", "Plan"],
    checks: [
      "What they want to achieve", "The date it matters by, and what sets it", "What is stopping it today",
      "What is going wrong, in their own words", "Who or what it hurts", "What they have already tried",
      "What a good answer must do for them", "How our offer meets that, and they agree", "Why they would pick us",
      "A number that shows the change", "What waiting costs them", "What is in it for the person we speak to",
      "Who signs off and holds the budget", "Who else has a say or a veto", "The steps they follow to buy",
      "The next step: who, and by when", "The path from here to a decision", "Doubts they raised and how we answered",
    ],
    openers: [
      "What outcome are you after, and by when?", "What is getting in the way right now?", "What would a good answer look like for you?",
      "What would getting this done be worth?", "Who else would have a say in a decision like this?", "What would be a sensible next step, and when?",
    ],
  },
  de: {
    topics: ["Ziel", "Probleme", "Passung", "Wert", "Entscheidung", "Plan"],
    checks: [
      "Was sie erreichen wollen", "Bis wann es gelten muss, und was den Termin setzt", "Was heute im Weg steht",
      "Was schiefläuft, in ihren eigenen Worten", "Wen oder was es trifft", "Was sie schon versucht haben",
      "Was eine gute Antwort für sie leisten muss", "Wie unser Angebot das erfüllt, und sie stimmen zu", "Warum sie sich für uns entscheiden würden",
      "Eine Zahl, die die Veränderung zeigt", "Was Abwarten sie kostet", "Was die Person, mit der wir sprechen, davon hat",
      "Wer freigibt und das Budget hält", "Wer sonst mitredet oder ein Veto einlegen kann", "Die Schritte, die sie beim Kauf gehen",
      "Nächster Schritt: wer, und bis wann", "Der Weg von hier bis zur Entscheidung", "Bedenken, die sie äußerten, und unsere Antwort",
    ],
    openers: [
      "Welches Ergebnis wollen Sie erreichen, und bis wann?", "Was steht Ihnen gerade im Weg?", "Wie sähe eine gute Antwort für Sie aus?",
      "Was wäre es Ihnen wert, das zu erledigen?", "Wer redet bei so einer Entscheidung noch mit?", "Was wäre ein sinnvoller nächster Schritt, und wann?",
    ],
  },
  fr: {
    topics: ["Objectif", "Problèmes", "Adéquation", "Valeur", "Pouvoir", "Plan"],
    checks: [
      "Ce qu'ils veulent atteindre", "La date visée, et ce qui la fixe", "Ce qui bloque aujourd'hui",
      "Ce qui ne va pas, dans leurs propres mots", "Qui ou quoi cela touche", "Ce qu'ils ont déjà essayé",
      "Ce qu'une bonne réponse doit faire pour eux", "Comment notre offre y répond, avec leur accord", "Pourquoi ils nous choisiraient",
      "Un chiffre qui montre le changement", "Ce que leur coûte l'attente", "Ce que la personne en face y gagne",
      "Qui valide et détient le budget", "Qui d'autre a son mot à dire ou un droit de veto", "Les étapes qu'ils suivent pour acheter",
      "Prochaine étape : qui, et pour quand", "Le chemin d'ici à la décision", "Les doutes exprimés et notre réponse",
    ],
    openers: [
      "Quel résultat visez-vous, et pour quand ?", "Qu'est-ce qui vous freine en ce moment ?", "À quoi ressemblerait une bonne réponse pour vous ?",
      "Que vaudrait le fait d'y arriver ?", "Qui d'autre participe à une décision comme celle-ci ?", "Quelle serait une prochaine étape raisonnable, et quand ?",
    ],
  },
  es: {
    topics: ["Objetivo", "Problemas", "Encaje", "Valor", "Poder", "Plan"],
    checks: [
      "Lo que quieren lograr", "La fecha límite y qué la fija", "Lo que lo frena hoy",
      "Lo que falla, con sus propias palabras", "A quién o qué afecta", "Lo que ya han intentado",
      "Lo que una buena respuesta debe hacer por ellos", "Cómo nuestra oferta lo cubre, con su acuerdo", "Por qué nos elegirían",
      "Una cifra que muestre el cambio", "Lo que les cuesta esperar", "Lo que gana la persona con quien hablamos",
      "Quién aprueba y controla el presupuesto", "Quién más opina o puede vetar", "Los pasos que siguen para comprar",
      "Siguiente paso: quién y para cuándo", "El camino desde aquí hasta la decisión", "Dudas planteadas y cómo respondimos",
    ],
    openers: [
      "¿Qué resultado buscan y para cuándo?", "¿Qué se interpone ahora mismo?", "¿Cómo sería una buena respuesta para ustedes?",
      "¿Cuánto valdría lograrlo?", "¿Quién más opina en una decisión como esta?", "¿Cuál sería un siguiente paso razonable y cuándo?",
    ],
  },
  it: {
    topics: ["Obiettivo", "Problemi", "Adeguatezza", "Valore", "Potere", "Piano"],
    checks: [
      "Ciò che vogliono ottenere", "La data entro cui serve, e cosa la decide", "Cosa lo ostacola oggi",
      "Cosa non funziona, con le loro parole", "Chi o cosa ne risente", "Cosa hanno già provato",
      "Cosa deve fare per loro una buona risposta", "Come la nostra offerta lo soddisfa, con il loro accordo", "Perché sceglierebbero noi",
      "Un numero che mostri il cambiamento", "Quanto costa loro aspettare", "Cosa ne ricava la persona con cui parliamo",
      "Chi approva e controlla il budget", "Chi altro ha voce in capitolo o può porre il veto", "I passaggi che seguono per acquistare",
      "Prossimo passo: chi, ed entro quando", "Il percorso da qui alla decisione", "Dubbi espressi e come abbiamo risposto",
    ],
    openers: [
      "Quale risultato volete ottenere, ed entro quando?", "Cosa vi ostacola in questo momento?", "Che aspetto avrebbe una buona risposta per voi?",
      "Quanto varrebbe riuscirci?", "Chi altro ha voce in una decisione come questa?", "Quale sarebbe un prossimo passo sensato, e quando?",
    ],
  },
  pt: {
    topics: ["Objetivo", "Problemas", "Adequação", "Valor", "Poder", "Plano"],
    checks: [
      "O que querem alcançar", "A data limite e o que a define", "O que impede hoje",
      "O que está falhando, nas palavras deles", "Quem ou o que é afetado", "O que já tentaram",
      "O que uma boa resposta precisa fazer por eles", "Como a nossa oferta atende a isso, com a concordância deles", "Por que nos escolheriam",
      "Um número que mostre a mudança", "O que esperar lhes custa", "O que a pessoa com quem falamos ganha",
      "Quem aprova e controla o orçamento", "Quem mais opina ou pode vetar", "Os passos que seguem para comprar",
      "Próximo passo: quem e até quando", "O caminho daqui até a decisão", "Dúvidas levantadas e como respondemos",
    ],
    openers: [
      "Que resultado vocês buscam, e até quando?", "O que está atrapalhando agora?", "Como seria uma boa resposta para vocês?",
      "Quanto valeria concluir isso?", "Quem mais opina numa decisão como esta?", "Qual seria um próximo passo sensato, e quando?",
    ],
  },
  nl: {
    topics: ["Doel", "Problemen", "Aansluiting", "Waarde", "Macht", "Plan"],
    checks: [
      "Wat ze willen bereiken", "De datum waarvoor het moet, en wat die bepaalt", "Wat het vandaag in de weg staat",
      "Wat misgaat, in hun eigen woorden", "Wie of wat het raakt", "Wat ze al hebben geprobeerd",
      "Wat een goed antwoord voor hen moet doen", "Hoe ons aanbod dat dekt, met hun instemming", "Waarom ze voor ons zouden kiezen",
      "Een getal dat de verandering laat zien", "Wat wachten hen kost", "Wat de persoon met wie we praten ervan krijgt",
      "Wie goedkeurt en het budget beheert", "Wie er nog meebeslist of een veto kan uitspreken", "De stappen die ze volgen bij aankoop",
      "Volgende stap: wie, en tegen wanneer", "De weg van hier naar een besluit", "Twijfels die ze noemden en ons antwoord",
    ],
    openers: [
      "Welk resultaat willen jullie bereiken, en tegen wanneer?", "Wat zit jullie nu in de weg?", "Hoe zou een goed antwoord er voor jullie uitzien?",
      "Wat zou het waard zijn om dit af te ronden?", "Wie praat er nog mee bij zo'n besluit?", "Wat zou een verstandige volgende stap zijn, en wanneer?",
    ],
  },
  pl: {
    topics: ["Goal", "Problems", "Fit", "Value", "Power", "Plan"],
    checks: [
      "What they want to achieve", "The date it matters by, and what sets it", "What is stopping it today",
      "What is going wrong, in their own words", "Who or what it hurts", "What they have already tried",
      "What a good answer must do for them", "How our offer meets that, and they agree", "Why they would pick us",
      "A number that shows the change", "What waiting costs them", "What is in it for the person we speak to",
      "Who signs off and holds the budget", "Who else has a say or a veto", "The steps they follow to buy",
      "The next step: who, and by when", "The path from here to a decision", "Doubts they raised and how we answered",
    ],
    openers: [
      "What outcome are you after, and by when?", "What is getting in the way right now?", "What would a good answer look like for you?",
      "What would getting this done be worth?", "Who else would have a say in a decision like this?", "What would be a sensible next step, and when?",
    ],
  },
  ar: {
    topics: ["Goal", "Problems", "Fit", "Value", "Power", "Plan"],
    checks: [
      "What they want to achieve", "The date it matters by, and what sets it", "What is stopping it today",
      "What is going wrong, in their own words", "Who or what it hurts", "What they have already tried",
      "What a good answer must do for them", "How our offer meets that, and they agree", "Why they would pick us",
      "A number that shows the change", "What waiting costs them", "What is in it for the person we speak to",
      "Who signs off and holds the budget", "Who else has a say or a veto", "The steps they follow to buy",
      "The next step: who, and by when", "The path from here to a decision", "Doubts they raised and how we answered",
    ],
    openers: [
      "What outcome are you after, and by when?", "What is getting in the way right now?", "What would a good answer look like for you?",
      "What would getting this done be worth?", "Who else would have a say in a decision like this?", "What would be a sensible next step, and when?",
    ],
  },
};
