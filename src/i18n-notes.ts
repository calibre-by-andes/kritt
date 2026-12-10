import type { Lang } from "./i18n.ts";

/**
 * Board-content strings: factor lines, suggested questions, client headings, mock prep plan and the word lists the
 * factor check reads (time, decision, money). ar, pl and fi need a native-speaker pass before they are relied on.
 */
export type Notes = {
  f_goal: string; f_gap: string; f_fix: string; f_result: string; f_figure: string; f_person: string; f_decider: string; f_step: string; f_owner: string;
  w_visionmatch: string; w_value: string; w_power: string; w_plan: string;
  q_objective: string; q_confirm: string; q_issue: string; q_cost: string; q_step: string; q_worry: string;
  /** Client headings in FIELD_META order: objective, business_issue, problems, fix_view, visionmatch, business_value, personal_value, power, plan, objections, next_advance. */
  headings: string[];
  m_intro1: string; m_intro2: string; m_point1: string; m_point2: string; m_question: string;
};

/** Regex fragments (case-insensitive, Unicode edges). time: a day or a point in time. decide: who decides. money: a cost word. */
export type Words = { time: string[]; decide: string[]; money: string[] };

export const NOTES: Record<Lang, Notes> = {
  en: {
    f_goal: "A goal is stated", f_gap: "A gap or a cause is stated", f_fix: "They have said what a fix must do, or how we match it",
    f_result: "A result they care about is stated", f_figure: "A figure, a time, or the cost of leaving it", f_person: "A person with a role is named",
    f_decider: "Someone who can decide is identified", f_step: "A next step is stated", f_owner: "It has an owner and a time",
    w_visionmatch: "What must a fix do for that goal to be possible?", w_value: "What does it cost to leave this as it is?",
    w_power: "Who has to agree before you can move ahead?", w_plan: "What is the next step, who takes it, and when?",
    q_objective: "What do you want to have achieved, and by when?", q_confirm: "So what I hear is: \"{quote}\". Did I get that right?",
    q_issue: "What makes this hard with the way you work today?", q_cost: "What does it cost you when this happens?",
    q_step: "What is a next step you can take, and when?", q_worry: "What worries you most if this stays as it is?",
    headings: ["Your goal", "What makes it hard today", "What gets in the way", "What a good solution needs to do", "How we would help", "What it is worth", "What it means for you", "Who is involved", "Next steps and timeline", "Open questions", "Our next step together"],
    m_intro1: "What would make this meeting worth your time, given {first}?", m_intro2: "What has changed since we last spoke?",
    m_point1: "Tie \"{topic}\" to {first}", m_point2: "Ask for a concrete figure or date", m_question: "Can you tell me more about that?",
  },
  nb: {
    f_goal: "Et mål er sagt", f_gap: "Et gap eller en årsak er sagt", f_fix: "De har sagt hva en løsning må gjøre, eller hvordan vi treffer det",
    f_result: "Et resultat de bryr seg om er sagt", f_figure: "Et tall, et tidspunkt, eller prisen på å la det ligge", f_person: "En person med en rolle er nevnt",
    f_decider: "Noen som kan bestemme er identifisert", f_step: "Et neste steg er sagt", f_owner: "Det har en eier og et tidspunkt",
    w_visionmatch: "Hva må en løsning klare for at målet skal være mulig?", w_value: "Hva koster det å la dette være som det er?",
    w_power: "Hvem må være enig før dere kan gå videre?", w_plan: "Hva er det neste steget, hvem tar det, og når?",
    q_objective: "Hva vil dere ha oppnådd, og innen når?", q_confirm: "Så det jeg hører er: «{quote}». Stemmer det?",
    q_issue: "Hva er det som gjør dette vanskelig med måten dere jobber på i dag?", q_cost: "Hva koster det dere når dette skjer?",
    q_step: "Hva er et neste steg dere kan ta, og når?", q_worry: "Hva bekymrer deg mest hvis dere lar dette ligge?",
    headings: ["Ditt mål", "Det som gjør det vanskelig i dag", "Det som står i veien", "Det en god løsning må gjøre", "Slik vi kan hjelpe", "Hva det er verdt", "Hva det betyr for deg", "Hvem som er med", "Neste steg og tidslinje", "Åpne spørsmål", "Vårt neste steg sammen"],
    m_intro1: "Hva ville gjort dette møtet verdt tiden deres, med tanke på {first}?", m_intro2: "Hva har endret seg siden sist vi snakket?",
    m_point1: "Knytt «{topic}» til {first}", m_point2: "Be om et konkret tall eller en dato", m_question: "Kan du fortelle mer om det?",
  },
  sv: {
    f_goal: "Ett mål är nämnt", f_gap: "Ett gap eller en orsak är nämnd", f_fix: "De har sagt vad en lösning måste klara, eller hur vi möter det",
    f_result: "Ett resultat de bryr sig om är nämnt", f_figure: "En siffra, en tidpunkt eller kostnaden för att låta det vara", f_person: "En person med en roll är nämnd",
    f_decider: "Någon som kan bestämma är identifierad", f_step: "Ett nästa steg är nämnt", f_owner: "Det har en ägare och en tidpunkt",
    w_visionmatch: "Vad måste en lösning klara för att målet ska vara möjligt?", w_value: "Vad kostar det att låta det vara som det är?",
    w_power: "Vilka måste vara överens innan ni kan gå vidare?", w_plan: "Vad är nästa steg, vem tar det och när?",
    q_objective: "Vad vill ni ha uppnått, och till när?", q_confirm: "Så det jag hör är: \"{quote}\". Stämmer det?",
    q_issue: "Vad gör det svårt med sättet ni arbetar på i dag?", q_cost: "Vad kostar det er när det här händer?",
    q_step: "Vad är ett nästa steg ni kan ta, och när?", q_worry: "Vad oroar dig mest om ni låter det här vara?",
    headings: ["Ditt mål", "Det som gör det svårt i dag", "Det som står i vägen", "Vad en bra lösning behöver göra", "Så kan vi hjälpa till", "Vad det är värt", "Vad det betyder för dig", "Vilka som är med", "Nästa steg och tidslinje", "Öppna frågor", "Vårt nästa steg tillsammans"],
    m_intro1: "Vad skulle göra det här mötet värt er tid, med tanke på {first}?", m_intro2: "Vad har förändrats sedan sist vi pratade?",
    m_point1: "Knyt \"{topic}\" till {first}", m_point2: "Be om en konkret siffra eller ett datum", m_question: "Kan du berätta mer om det?",
  },
  da: {
    f_goal: "Et mål er nævnt", f_gap: "Et gap eller en årsag er nævnt", f_fix: "De har sagt, hvad en løsning skal kunne, eller hvordan vi rammer det",
    f_result: "Et resultat, de går op i, er nævnt", f_figure: "Et tal, et tidspunkt eller prisen for at lade det ligge", f_person: "En person med en rolle er nævnt",
    f_decider: "En, der kan bestemme, er identificeret", f_step: "Et næste skridt er nævnt", f_owner: "Det har en ejer og et tidspunkt",
    w_visionmatch: "Hvad skal en løsning kunne, for at målet bliver muligt?", w_value: "Hvad koster det at lade det være, som det er?",
    w_power: "Hvem skal være enige, før I kan komme videre?", w_plan: "Hvad er det næste skridt, hvem tager det, og hvornår?",
    q_objective: "Hvad vil I gerne have opnået, og inden hvornår?", q_confirm: "Så det, jeg hører, er: \"{quote}\". Passer det?",
    q_issue: "Hvad gør det svært med den måde, I arbejder på i dag?", q_cost: "Hvad koster det jer, når det sker?",
    q_step: "Hvad er et næste skridt, I kan tage, og hvornår?", q_worry: "Hvad bekymrer dig mest, hvis I lader det ligge?",
    headings: ["Dit mål", "Det, der gør det svært i dag", "Det, der står i vejen", "Hvad en god løsning skal kunne", "Sådan kan vi hjælpe", "Hvad det er værd", "Hvad det betyder for dig", "Hvem der er med", "Næste skridt og tidslinje", "Åbne spørgsmål", "Vores næste skridt sammen"],
    m_intro1: "Hvad ville gøre dette møde værd at bruge tid på, set i lyset af {first}?", m_intro2: "Hvad har ændret sig, siden vi sidst talte sammen?",
    m_point1: "Knyt \"{topic}\" til {first}", m_point2: "Bed om et konkret tal eller en dato", m_question: "Kan du fortælle mere om det?",
  },
  // accepted as is by the owner, 2026-11-15
  fi: {
    f_goal: "Tavoite on mainittu", f_gap: "Ero nykytilaan tai syy on mainittu", f_fix: "He ovat kertoneet, mitä ratkaisun pitää tehdä tai miten vastaamme siihen",
    f_result: "Heille tärkeä tulos on mainittu", f_figure: "Luku, ajankohta tai asian jättämisen hinta on mainittu", f_person: "Henkilö rooleineen on mainittu",
    f_decider: "Päättäjä on tunnistettu", f_step: "Seuraava askel on mainittu", f_owner: "Sillä on vastuuhenkilö ja aikataulu",
    w_visionmatch: "Mitä ratkaisun pitää osata, jotta tavoite on mahdollinen?", w_value: "Mitä maksaa, jos asiat jäävät ennalleen?",
    w_power: "Keiden pitää olla samaa mieltä, ennen kuin voitte edetä?", w_plan: "Mikä on seuraava askel, kuka sen ottaa ja milloin?",
    q_objective: "Mitä haluatte saavuttaa, ja mihin mennessä?", q_confirm: "Kuulin siis näin: \"{quote}\". Pitääkö se paikkansa?",
    q_issue: "Mikä tekee tästä vaikeaa nykyisellä tavallanne työskennellä?", q_cost: "Mitä tämä maksaa teille, kun niin käy?",
    q_step: "Mikä on seuraava askel, jonka voitte ottaa, ja milloin?", q_worry: "Mikä huolettaa sinua eniten, jos asia jää ennalleen?",
    headings: ["Tavoitteesi", "Mikä tekee asiasta vaikeaa tänään", "Mikä on tiellä", "Mitä hyvän ratkaisun pitää tehdä", "Näin voimme auttaa", "Mitä se on arvoinen", "Mitä se merkitsee sinulle", "Ketkä ovat mukana", "Seuraavat askeleet ja aikataulu", "Avoimet kysymykset", "Yhteinen seuraava askeleemme"],
    m_intro1: "Mikä tekisi tästä tapaamisesta aikanne arvoisen, kun ottaa huomioon {first}?", m_intro2: "Mikä on muuttunut sen jälkeen, kun viimeksi puhuimme?",
    m_point1: "Yhdistä \"{topic}\" kohtaan {first}", m_point2: "Pyydä konkreettista lukua tai päivämäärää", m_question: "Voitko kertoa siitä lisää?",
  },
  de: {
    f_goal: "Ein Ziel ist genannt", f_gap: "Eine Lücke oder eine Ursache ist genannt", f_fix: "Es ist gesagt, was eine Lösung leisten muss oder wie wir das treffen",
    f_result: "Ein Ergebnis, das ihnen wichtig ist, ist genannt", f_figure: "Eine Zahl, ein Zeitpunkt oder die Kosten des Nichtstuns sind genannt", f_person: "Eine Person mit Rolle ist genannt",
    f_decider: "Wer entscheiden kann, ist identifiziert", f_step: "Ein nächster Schritt ist genannt", f_owner: "Er hat einen Verantwortlichen und einen Termin",
    w_visionmatch: "Was muss eine Lösung leisten, damit das Ziel erreichbar ist?", w_value: "Was kostet es, alles so zu lassen, wie es ist?",
    w_power: "Wer muss zustimmen, bevor Sie weitermachen können?", w_plan: "Was ist der nächste Schritt, wer übernimmt ihn, und bis wann?",
    q_objective: "Was möchten Sie erreichen, und bis wann?", q_confirm: "Ich höre also: „{quote}“. Habe ich das richtig verstanden?",
    q_issue: "Was macht es bei Ihrer heutigen Arbeitsweise schwierig?", q_cost: "Was kostet es Sie, wenn das passiert?",
    q_step: "Welchen nächsten Schritt können Sie gehen, und wann?", q_worry: "Was beunruhigt Sie am meisten, wenn alles so bleibt?",
    headings: ["Ihr Ziel", "Was es heute schwierig macht", "Was im Weg steht", "Was eine gute Lösung leisten muss", "So könnten wir helfen", "Was es wert ist", "Was es für Sie bedeutet", "Wer beteiligt ist", "Nächste Schritte und Zeitplan", "Offene Fragen", "Unser nächster gemeinsamer Schritt"],
    m_intro1: "Was würde dieses Gespräch für Sie lohnend machen, mit Blick auf {first}?", m_intro2: "Was hat sich seit unserem letzten Gespräch geändert?",
    m_point1: "„{topic}“ mit {first} verbinden", m_point2: "Nach einer konkreten Zahl oder einem Datum fragen", m_question: "Können Sie mir mehr dazu sagen?",
  },
  fr: {
    f_goal: "Un objectif est énoncé", f_gap: "Un écart ou une cause est énoncé", f_fix: "Ils ont dit ce qu'une solution doit faire, ou comment nous y répondons",
    f_result: "Un résultat qui leur importe est énoncé", f_figure: "Un chiffre, une échéance ou le coût de l'inaction est énoncé", f_person: "Une personne avec son rôle est nommée",
    f_decider: "Un décideur est identifié", f_step: "Une prochaine étape est énoncée", f_owner: "Elle a un responsable et une date",
    w_visionmatch: "Que doit permettre une solution pour que l'objectif soit atteignable ?", w_value: "Que coûte le fait de laisser les choses en l'état ?",
    w_power: "Qui doit être d'accord avant que vous puissiez avancer ?", w_plan: "Quelle est la prochaine étape, qui la prend en charge, et pour quand ?",
    q_objective: "Que voulez-vous avoir atteint, et pour quand ?", q_confirm: "Si je comprends bien : « {quote} ». C'est bien cela ?",
    q_issue: "Qu'est-ce qui rend les choses difficiles dans votre façon de travailler aujourd'hui ?", q_cost: "Que vous coûte-t-il quand cela arrive ?",
    q_step: "Quelle prochaine étape pouvez-vous franchir, et quand ?", q_worry: "Qu'est-ce qui vous inquiète le plus si rien ne change ?",
    headings: ["Votre objectif", "Ce qui rend les choses difficiles aujourd'hui", "Ce qui fait obstacle", "Ce qu'une bonne solution doit faire", "Comment nous pourrions vous aider", "Ce que cela vaut", "Ce que cela signifie pour vous", "Qui est impliqué", "Prochaines étapes et calendrier", "Questions ouvertes", "Notre prochaine étape ensemble"],
    m_intro1: "Qu'est-ce qui rendrait cette réunion utile pour vous, compte tenu de {first} ?", m_intro2: "Qu'est-ce qui a changé depuis notre dernier échange ?",
    m_point1: "Relier « {topic} » à {first}", m_point2: "Demander un chiffre ou une date précise", m_question: "Pouvez-vous m'en dire plus ?",
  },
  es: {
    f_goal: "Se ha dicho un objetivo", f_gap: "Se ha dicho una brecha o una causa", f_fix: "Han dicho qué debe hacer una solución, o cómo encajamos con ello",
    f_result: "Se ha dicho un resultado que les importa", f_figure: "Se ha dicho una cifra, un plazo o el coste de dejarlo como está", f_person: "Se ha nombrado a una persona con su rol",
    f_decider: "Se ha identificado quién puede decidir", f_step: "Se ha dicho un próximo paso", f_owner: "Tiene un responsable y una fecha",
    w_visionmatch: "¿Qué debe lograr una solución para que el objetivo sea posible?", w_value: "¿Cuánto cuesta dejar esto como está?",
    w_power: "¿Quién tiene que estar de acuerdo antes de poder avanzar?", w_plan: "¿Cuál es el próximo paso, quién lo da y para cuándo?",
    q_objective: "¿Qué quieren haber logrado, y para cuándo?", q_confirm: "Entonces lo que entiendo es: «{quote}». ¿Es correcto?",
    q_issue: "¿Qué hace difícil esto con la forma en que trabajan hoy?", q_cost: "¿Qué les cuesta cuando ocurre esto?",
    q_step: "¿Cuál es un próximo paso que puedan dar, y cuándo?", q_worry: "¿Qué es lo que más les preocupa si esto se queda como está?",
    headings: ["Su objetivo", "Lo que lo hace difícil hoy", "Lo que se interpone", "Lo que debe lograr una buena solución", "Cómo podríamos ayudar", "Lo que vale", "Lo que significa para usted", "Quién participa", "Próximos pasos y calendario", "Preguntas abiertas", "Nuestro próximo paso juntos"],
    m_intro1: "¿Qué haría que esta reunión valiera su tiempo, teniendo en cuenta {first}?", m_intro2: "¿Qué ha cambiado desde la última vez que hablamos?",
    m_point1: "Vincular «{topic}» con {first}", m_point2: "Pedir una cifra o una fecha concreta", m_question: "¿Puede contarme más sobre eso?",
  },
  it: {
    f_goal: "È stato indicato un obiettivo", f_gap: "È stato indicato un divario o una causa", f_fix: "Hanno detto cosa deve fare una soluzione, o come rispondiamo",
    f_result: "È stato indicato un risultato che sta loro a cuore", f_figure: "È stato indicato un numero, una data o il costo di lasciare le cose come stanno", f_person: "È stata nominata una persona con il suo ruolo",
    f_decider: "È stato individuato chi può decidere", f_step: "È stato indicato un prossimo passo", f_owner: "Ha un responsabile e una data",
    w_visionmatch: "Cosa deve fare una soluzione perché l'obiettivo sia possibile?", w_value: "Quanto costa lasciare le cose come stanno?",
    w_power: "Chi deve essere d'accordo prima di poter andare avanti?", w_plan: "Qual è il prossimo passo, chi lo fa e entro quando?",
    q_objective: "Cosa volete aver raggiunto, e entro quando?", q_confirm: "Quindi quello che sento è: «{quote}». È corretto?",
    q_issue: "Cosa rende difficile tutto questo con il vostro modo di lavorare oggi?", q_cost: "Quanto vi costa quando succede?",
    q_step: "Qual è un prossimo passo che potete fare, e quando?", q_worry: "Cosa vi preoccupa di più se le cose restano come sono?",
    headings: ["Il vostro obiettivo", "Cosa rende difficile la situazione oggi", "Cosa si frappone", "Cosa deve fare una buona soluzione", "Come potremmo aiutare", "Quanto vale", "Cosa significa per voi", "Chi è coinvolto", "Prossimi passi e tempi", "Domande aperte", "Il nostro prossimo passo insieme"],
    m_intro1: "Cosa renderebbe questo incontro utile per voi, considerando {first}?", m_intro2: "Cosa è cambiato dall'ultima volta che ci siamo sentiti?",
    m_point1: "Collegare «{topic}» a {first}", m_point2: "Chiedere un numero o una data concreti", m_question: "Può dirmi di più su questo?",
  },
  pt: {
    f_goal: "Foi indicado um objetivo", f_gap: "Foi indicada uma lacuna ou uma causa", f_fix: "Disseram o que uma solução tem de fazer, ou como lhe respondemos",
    f_result: "Foi indicado um resultado que lhes importa", f_figure: "Foi indicado um número, um prazo ou o custo de deixar tudo como está", f_person: "Foi nomeada uma pessoa com a sua função",
    f_decider: "Foi identificado quem pode decidir", f_step: "Foi indicado um próximo passo", f_owner: "Tem um responsável e uma data",
    w_visionmatch: "O que tem de conseguir uma solução para o objetivo ser possível?", w_value: "Quanto custa deixar isto como está?",
    w_power: "Quem tem de concordar antes de poderem avançar?", w_plan: "Qual é o próximo passo, quem o dá e para quando?",
    q_objective: "O que querem ter alcançado, e até quando?", q_confirm: "Então o que ouço é: «{quote}». É isso?",
    q_issue: "O que torna isto difícil na vossa forma de trabalhar hoje?", q_cost: "Quanto vos custa quando isto acontece?",
    q_step: "Qual é um próximo passo que possam dar, e quando?", q_worry: "O que vos preocupa mais se isto ficar como está?",
    headings: ["O seu objetivo", "O que torna isto difícil hoje", "O que está no caminho", "O que uma boa solução tem de fazer", "Como podemos ajudar", "Quanto vale", "O que significa para si", "Quem está envolvido", "Próximos passos e calendário", "Perguntas em aberto", "O nosso próximo passo juntos"],
    m_intro1: "O que tornaria esta reunião um bom uso do vosso tempo, tendo em conta {first}?", m_intro2: "O que mudou desde a última vez que falámos?",
    m_point1: "Ligar «{topic}» a {first}", m_point2: "Pedir um número ou uma data concretos", m_question: "Pode dizer-me mais sobre isso?",
  },
  nl: {
    f_goal: "Er is een doel genoemd", f_gap: "Er is een kloof of oorzaak genoemd", f_fix: "Ze hebben gezegd wat een oplossing moet kunnen, of hoe wij daarbij aansluiten",
    f_result: "Er is een resultaat genoemd waar ze om geven", f_figure: "Er is een getal, een tijdstip of de prijs van niets doen genoemd", f_person: "Er is een persoon met een rol genoemd",
    f_decider: "Wie kan beslissen is bekend", f_step: "Er is een volgende stap genoemd", f_owner: "Er is een eigenaar en een tijdstip",
    w_visionmatch: "Wat moet een oplossing kunnen om het doel haalbaar te maken?", w_value: "Wat kost het om dit te laten zoals het is?",
    w_power: "Wie moet het eens zijn voordat u verder kunt?", w_plan: "Wat is de volgende stap, wie zet die, en wanneer?",
    q_objective: "Wat wilt u bereikt hebben, en voor wanneer?", q_confirm: "Dus wat ik hoor is: \"{quote}\". Klopt dat?",
    q_issue: "Wat maakt dit lastig in de manier waarop u nu werkt?", q_cost: "Wat kost het u als dit gebeurt?",
    q_step: "Wat is een volgende stap die u kunt zetten, en wanneer?", q_worry: "Waar maakt u zich de meeste zorgen over als dit blijft zoals het is?",
    headings: ["Uw doel", "Wat het vandaag lastig maakt", "Wat in de weg staat", "Wat een goede oplossing moet kunnen", "Zo kunnen wij helpen", "Wat het waard is", "Wat het voor u betekent", "Wie erbij betrokken zijn", "Volgende stappen en planning", "Openstaande vragen", "Onze volgende stap samen"],
    m_intro1: "Wat zou dit gesprek de moeite waard maken voor u, gezien {first}?", m_intro2: "Wat is er veranderd sinds we elkaar voor het laatst spraken?",
    m_point1: "\"{topic}\" koppelen aan {first}", m_point2: "Vraag om een concreet getal of een datum", m_question: "Kunt u daar meer over vertellen?",
  },
  // accepted as is by the owner, 2026-11-15
  pl: {
    f_goal: "Padł cel", f_gap: "Padła luka lub przyczyna", f_fix: "Powiedzieli, co rozwiązanie musi zapewnić, lub jak możemy to spełnić",
    f_result: "Padł rezultat, na którym im zależy", f_figure: "Padła liczba, termin lub koszt pozostawienia sprawy bez zmian", f_person: "Wskazano osobę wraz z rolą",
    f_decider: "Wiadomo, kto może zdecydować", f_step: "Padł następny krok", f_owner: "Ma właściciela i termin",
    w_visionmatch: "Co musi zapewnić rozwiązanie, żeby cel był osiągalny?", w_value: "Ile kosztuje zostawienie tego tak, jak jest?",
    w_power: "Kto musi się zgodzić, zanim pójdą Państwo dalej?", w_plan: "Jaki jest następny krok, kto go wykona i do kiedy?",
    q_objective: "Co chcą Państwo osiągnąć i do kiedy?", q_confirm: "Rozumiem więc tak: „{quote}”. Czy dobrze to rozumiem?",
    q_issue: "Co utrudnia to przy obecnym sposobie pracy?", q_cost: "Ile Państwa to kosztuje, kiedy tak się dzieje?",
    q_step: "Jaki następny krok mogą Państwo zrobić i kiedy?", q_worry: "Co martwi Państwa najbardziej, jeśli wszystko zostanie bez zmian?",
    headings: ["Państwa cel", "Co utrudnia sprawę dziś", "Co stoi na przeszkodzie", "Co musi zapewnić dobre rozwiązanie", "Jak możemy pomóc", "Ile to jest warte", "Co to oznacza dla Państwa", "Kto jest zaangażowany", "Kolejne kroki i harmonogram", "Otwarte pytania", "Nasz wspólny następny krok"],
    m_intro1: "Co sprawiłoby, że to spotkanie warto było poświęcić czas, biorąc pod uwagę {first}?", m_intro2: "Co zmieniło się od naszej ostatniej rozmowy?",
    m_point1: "Powiązać „{topic}” z {first}", m_point2: "Poprosić o konkretną liczbę lub datę", m_question: "Czy może Pan/Pani powiedzieć o tym więcej?",
  },
  // accepted as is by the owner, 2026-11-15
  ar: {
    f_goal: "تم ذكر هدف", f_gap: "تم ذكر فجوة أو سبب", f_fix: "ذكروا ما يجب أن يحققه الحل، أو كيف نلبّي ذلك",
    f_result: "تم ذكر نتيجة تهمّهم", f_figure: "تم ذكر رقم أو موعد أو كلفة ترك الأمر على حاله", f_person: "تم ذكر شخص مع دوره",
    f_decider: "تم تحديد من يملك القرار", f_step: "تم ذكر خطوة تالية", f_owner: "لها مسؤول وموعد",
    w_visionmatch: "ماذا يجب أن يحقق الحل حتى يصبح الهدف ممكنًا؟", w_value: "كم تكلّف إبقاء الأمور على ما هي عليه؟",
    w_power: "من يجب أن يوافق قبل أن تتمكنوا من المضيّ قدمًا؟", w_plan: "ما الخطوة التالية، ومن سيتولاها، ومتى؟",
    q_objective: "ما الذي تريدون تحقيقه، وبحلول متى؟", q_confirm: "إذن ما أسمعه هو: «{quote}». هل فهمت ذلك بشكل صحيح؟",
    q_issue: "ما الذي يجعل الأمر صعبًا في طريقة عملكم الحالية؟", q_cost: "كم يكلّفكم ذلك عندما يحدث؟",
    q_step: "ما الخطوة التالية التي يمكنكم اتخاذها، ومتى؟", q_worry: "ما الذي يقلقكم أكثر إذا بقي الوضع على ما هو عليه؟",
    headings: ["هدفكم", "ما الذي يجعل الأمر صعبًا اليوم", "ما الذي يقف في الطريق", "ما يجب أن يحققه الحل الجيد", "كيف يمكننا المساعدة", "ما قيمة ذلك", "ماذا يعني ذلك لكم", "من هم المعنيون", "الخطوات التالية والجدول الزمني", "أسئلة مفتوحة", "خطوتنا التالية معًا"],
    m_intro1: "ما الذي يجعل هذا الاجتماع يستحق وقتكم، في ضوء {first}؟", m_intro2: "ما الذي تغيّر منذ آخر مرة تحدثنا فيها؟",
    m_point1: "ربط «{topic}» بـ {first}", m_point2: "طلب رقم أو تاريخ محدد", m_question: "هل يمكنكم أن تخبروني بالمزيد عن ذلك؟",
  },
};

/** Day names, "tomorrow", "next week", "by <word>", decision verbs and cost words, per language. Matching reads the union of all. */
export const WORDS: Record<Lang, Words> = {
  en: {
    time: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "next week", "tomorrow", "by \\p{L}+"],
    decide: ["i decide", "i sign", "the one who decides", "decides", "signs off"],
    money: ["worth", "cost", "costs", "budget", "price"],
  },
  nb: {
    time: ["mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag", "søndag", "neste uke", "i morgen", "den \\d"],
    decide: ["bestemmer", "avgjør", "signerer"],
    money: ["tusen", "prosent", "kroner", "nok", "kr", "koster", "mister"],
  },
  sv: {
    time: ["måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag", "söndag", "nästa vecka", "i morgon", "imorgon"],
    decide: ["bestämmer", "avgör", "skriver under"],
    money: ["tusen", "procent", "kronor", "sek", "kostar", "förlorar"],
  },
  da: {
    time: ["mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag", "søndag", "næste uge", "i morgen"],
    decide: ["bestemmer", "afgør", "skriver under"],
    money: ["tusind", "procent", "kroner", "dkk", "koster", "mister"],
  },
  fi: {
    time: ["maanantai\\p{L}*", "tiistai\\p{L}*", "keskiviikko\\p{L}*", "torstai\\p{L}*", "perjantai\\p{L}*", "lauantai\\p{L}*", "sunnuntai\\p{L}*", "ensi viikolla", "ensi viikko", "huomenna"],
    decide: ["päättää", "päättäjä", "allekirjoittaa", "hyväksyy"],
    money: ["tuhatta", "prosenttia", "prosentti", "euroa", "maksaa", "kustannus\\p{L}*"],
  },
  de: {
    time: ["montag", "dienstag", "mittwoch", "donnerstag", "freitag", "samstag", "sonntag", "nächste woche", "morgen"],
    decide: ["entscheide", "entscheidet", "unterschreibe", "unterschreibt", "genehmigt"],
    money: ["tausend", "prozent", "euro", "kostet", "kosten", "budget", "wert"],
  },
  fr: {
    time: ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche", "la semaine prochaine", "demain"],
    decide: ["je décide", "décide", "décideur", "je signe", "signe", "valide"],
    money: ["mille", "pour cent", "pourcent", "euros?", "coûte", "coût", "budget", "vaut"],
  },
  es: {
    time: ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo", "la próxima semana", "la semana que viene", "mañana"],
    decide: ["decido", "decide", "firmo", "firma", "aprueba"],
    money: ["mil", "por ciento", "euros?", "cuesta", "coste", "costo", "presupuesto", "vale"],
  },
  it: {
    time: ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica", "settimana prossima", "la prossima settimana", "domani"],
    decide: ["decido", "decide", "firmo", "firma", "approva"],
    money: ["mille", "per cento", "euro", "costa", "costo", "budget", "vale"],
  },
  pt: {
    time: ["segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado", "domingo", "próxima semana", "semana que vem", "amanhã"],
    decide: ["decido", "decide", "assino", "assina", "aprova"],
    money: ["mil", "por cento", "euros?", "custa", "custo", "orçamento", "vale"],
  },
  nl: {
    time: ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag", "volgende week", "morgen"],
    decide: ["beslis", "beslist", "tekent", "tekenen", "keurt goed"],
    money: ["duizend", "procent", "euro", "kost", "kosten", "budget", "waard"],
  },
  pl: {
    time: ["poniedziałek", "wtorek", "środa", "środę", "czwartek", "piątek", "sobota", "sobotę", "niedziela", "niedzielę", "w przyszłym tygodniu", "jutro"],
    decide: ["decyduję", "decyduje", "podpisuję", "podpisuje", "zatwierdza"],
    money: ["tysięcy", "tysiące", "procent", "złotych", "pln", "kosztuje", "koszt", "budżet", "warte"],
  },
  ar: {
    time: ["الاثنين", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت", "الأحد", "الأسبوع القادم", "الأسبوع المقبل", "غدا", "غدًا", "بكرة"],
    decide: ["أقرر", "يقرر", "يقرّر", "صاحب القرار", "أوقع", "يوقع", "يوافق"],
    money: ["ألف", "الف", "بالمئة", "في المئة", "درهم", "ريال", "دولار", "يكلف", "تكلفة", "ميزانية", "تساوي"],
  },
};
