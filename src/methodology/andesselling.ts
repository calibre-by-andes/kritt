/**
 * The default method pack: AndesSelling. After a short opening (the goal, the problems), a conversation is checked on four factors,
 * each with three questions: Fit (their picture of the fix and how we match it), Value, Power and Plan. Each factor is scored 0 to 3
 * by the rule next to it.
 *
 * The structure lives here. The wording of every title, check and opener, in every supported language, lives in src/i18n-station.ts,
 * in the order of the topics below (three checks per topic), so a translation fix does not touch this file. The questions are below.
 * fi, pl and ar read the English questions until a native speaker writes them.
 */
import { LANG_CODES } from "../i18n.ts";
import { STATION, type StationStrings } from "../i18n-station.ts";
import type { Intent } from "./intents.ts";
import type { ItemLabel, Localized, MethodPack } from "./types.ts";

const station = (pick: (s: StationStrings) => string): Localized => Object.fromEntries(LANG_CODES.map((l) => [l, pick(STATION[l])])) as Localized;
const QUESTION_LANGS = ["en","nb","sv","da","de","fr","es","it","pt","nl"] as const;
const ask = (en: string, rest: string): Localized => ({ en, ...Object.fromEntries(rest.split("|").map((q, i) => [QUESTION_LANGS[i + 1], q])) }) as Localized;

const MENTIONED: ItemLabel[] = ["MENTIONED", "CONFIRMED", "EVIDENCED", "CO_OWNED"];
const CONFIRMED: ItemLabel[] = ["CONFIRMED", "EVIDENCED", "CO_OWNED"];

type Row = { id: string; q: Localized; intents: Intent[]; evidence: ItemLabel[]; hint: string };
const SHAPE: { id: string; checks: Row[] }[] = [
  {
    id: "objective",
    checks: [
      { id: "goal", q: ask("What do you want to achieve?", "Hva vil dere oppnå?|Vad vill ni uppnå?|Hvad vil I opnå?|Was möchten Sie erreichen?|Qu'aimeriez-vous atteindre ?|¿Qué quieren lograr?|Cosa volete ottenere?|O que vocês querem alcançar?|Wat willen jullie bereiken?"), intents: ["situation"], evidence: MENTIONED, hint: "any goal the client names, even in one sentence" },
      { id: "timing", q: ask("When does it have to be done, and what sets that date?", "Når må det være klart, og hva setter datoen?|När måste det vara klart, och vad sätter datumet?|Hvornår skal det være klart, og hvad fastsætter datoen?|Bis wann muss es fertig sein, und was setzt diesen Termin?|Pour quand cela doit-il être fait, et qu'est-ce qui fixe cette date ?|¿Para cuándo tiene que estar hecho, y qué fija esa fecha?|Entro quando deve essere fatto, e cosa fissa quella data?|Para quando tem de estar pronto, e o que define essa data?|Wanneer moet het klaar zijn, en wat bepaalt die datum?"), intents: ["situation"], evidence: CONFIRMED, hint: "any date or deadline for the goal, and what sets it" },
      { id: "issue", q: ask("What is getting in the way today?", "Hva står i veien i dag?|Vad står i vägen i dag?|Hvad står i vejen i dag?|Was steht Ihnen heute im Weg?|Qu'est-ce qui vous freine aujourd'hui ?|¿Qué se interpone hoy?|Cosa vi ostacola oggi?|O que está atrapalhando hoje?|Wat zit jullie vandaag in de weg?"), intents: ["problem"], evidence: MENTIONED, hint: "what goes wrong with today's way of working" },
    ],
  },
  {
    id: "problems",
    checks: [
      { id: "cause", q: ask("What is going wrong, and why?", "Hva går galt, og hvorfor?|Vad går fel, och varför?|Hvad går galt, og hvorfor?|Was läuft schief, und warum?|Qu'est-ce qui ne va pas, et pourquoi ?|¿Qué está fallando, y por qué?|Cosa non funziona, e perché?|O que está falhando, e por quê?|Wat gaat er mis, en waarom?"), intents: ["problem"], evidence: CONFIRMED, hint: "the cause of the problem, in the client's words" },
      { id: "impact", q: ask("Who or what does it hurt?", "Hvem eller hva rammer det?|Vem eller vad drabbar det?|Hvem eller hvad rammer det?|Wen oder was trifft es?|Qui ou quoi cela touche-t-il ?|¿A quién o a qué afecta?|Chi o cosa ne risente?|Quem ou o que isso afeta?|Wie of wat raakt het?"), intents: ["impact"], evidence: MENTIONED, hint: "who or what is hurt, or what it costs" },
      { id: "tried", q: ask("What have you already tried?", "Hva har dere allerede prøvd?|Vad har ni redan provat?|Hvad har I allerede prøvet?|Was haben Sie schon versucht?|Qu'avez-vous déjà essayé ?|¿Qué han intentado ya?|Cosa avete già provato?|O que vocês já tentaram?|Wat hebben jullie al geprobeerd?"), intents: ["problem"], evidence: MENTIONED, hint: "how they do it today or what they already tried" },
    ],
  },
  {
    id: "fit",
    checks: [
      { id: "fix_view", q: ask("What would a good answer have to do for you?", "Hva måtte et godt svar klare for dere?|Vad måste ett bra svar klara för er?|Hvad skulle et godt svar kunne for jer?|Was müsste eine gute Antwort für Sie leisten?|Que devrait faire une bonne réponse pour vous ?|¿Qué tendría que hacer una buena respuesta para ustedes?|Cosa dovrebbe fare una buona risposta per voi?|O que uma boa resposta precisaria fazer por vocês?|Wat zou een goed antwoord voor jullie moeten doen?"), intents: ["solution_fit"], evidence: MENTIONED, hint: "what a fix must do, or what the wanted future looks like, in the client's words" },
      { id: "match", q: ask("Does what we offer cover that, and where does it fall short?", "Dekker det vi tilbyr dette, og hvor kommer det til kort?|Täcker det vi erbjuder detta, och var räcker det inte till?|Dækker det, vi tilbyder, dette, og hvor kommer det til kort?|Deckt unser Angebot das ab, und wo reicht es nicht?|Notre offre couvre-t-elle cela, et où s'arrête-t-elle ?|¿Lo que ofrecemos cubre eso, y dónde se queda corto?|Ciò che offriamo copre questo, e dove non basta?|O que oferecemos cobre isso, e onde fica aquém?|Dekt ons aanbod dat, en waar schiet het tekort?"), intents: ["solution_fit"], evidence: CONFIRMED, hint: "something we offer was set against that need and the client accepts it: says yes, repeats it back, or moves on as if it holds" },
      { id: "why_us", q: ask("What would make you choose us over the alternatives?", "Hva ville fått dere til å velge oss framfor alternativene?|Vad skulle få er att välja oss framför alternativen?|Hvad ville få jer til at vælge os frem for alternativerne?|Was würde Sie dazu bringen, sich für uns zu entscheiden?|Qu'est-ce qui vous ferait nous choisir plutôt que les alternatives ?|¿Qué les haría elegirnos frente a las alternativas?|Cosa vi farebbe scegliere noi rispetto alle alternative?|O que levaria vocês a nos escolher em vez das alternativas?|Waarom zouden jullie voor ons kiezen en niet voor de alternatieven?"), intents: ["differentiation"], evidence: MENTIONED, hint: "the seller names what is different from today's tool or the alternatives and the client does not reject it" },
    ],
  },
  {
    id: "value",
    checks: [
      { id: "metric", q: ask("Which number would show the change?", "Hvilket tall ville vist endringen?|Vilket tal skulle visa förändringen?|Hvilket tal ville vise ændringen?|Welche Zahl würde die Veränderung zeigen?|Quel chiffre montrerait le changement ?|¿Qué cifra mostraría el cambio?|Quale numero mostrerebbe il cambiamento?|Que número mostraria a mudança?|Welk getal zou de verandering laten zien?"), intents: ["impact"], evidence: CONFIRMED, hint: "any number for the goal or the loss" },
      { id: "cost_of_waiting", q: ask("What does waiting cost you?", "Hva koster det dere å vente?|Vad kostar det er att vänta?|Hvad koster det jer at vente?|Was kostet Sie das Abwarten?|Que vous coûte l'attente ?|¿Cuánto les cuesta esperar?|Quanto vi costa aspettare?|Quanto custa a vocês esperar?|Wat kost wachten jullie?"), intents: ["impact"], evidence: MENTIONED, hint: "what happens or is lost if nothing changes" },
      { id: "personal", q: ask("What would this change for you personally?", "Hva ville dette endret for deg personlig?|Vad skulle det här ändra för dig personligen?|Hvad ville det her ændre for dig personligt?|Was würde das für Sie persönlich ändern?|Qu'est-ce que cela changerait pour vous personnellement ?|¿Qué cambiaría esto para ti personalmente?|Cosa cambierebbe questo per te personalmente?|O que isso mudaria para você pessoalmente?|Wat zou dit voor jou persoonlijk veranderen?"), intents: ["champion"], evidence: MENTIONED, hint: "what this means for a named person" },
    ],
  },
  {
    id: "power",
    checks: [
      { id: "decider", q: ask("Who signs off, and who holds the budget?", "Hvem godkjenner, og hvem har budsjettet?|Vem godkänner, och vem har budgeten?|Hvem godkender, og hvem har budgettet?|Wer gibt frei, und wer hält das Budget?|Qui valide, et qui détient le budget ?|¿Quién aprueba, y quién controla el presupuesto?|Chi approva, e chi controlla il budget?|Quem aprova, e quem controla o orçamento?|Wie keurt goed, en wie beheert het budget?"), intents: ["decision_power"], evidence: CONFIRMED, hint: "who decides or holds the budget, by name or role" },
      { id: "others", q: ask("Who else has a say, or could stop it?", "Hvem andre har noe å si, eller kan stoppe det?|Vem mer har något att säga, eller kan stoppa det?|Hvem andre har indflydelse, eller kan stoppe det?|Wer redet sonst noch mit oder könnte es stoppen?|Qui d'autre a son mot à dire, ou pourrait l'arrêter ?|¿Quién más opina, o podría pararlo?|Chi altro ha voce in capitolo, o potrebbe fermarlo?|Quem mais opina, ou poderia barrar?|Wie praat er nog mee, of zou het kunnen stoppen?"), intents: ["decision_power","champion"], evidence: MENTIONED, hint: "anyone else named with a role in the decision, or able to stop it" },
      { id: "process", q: ask("How do you normally buy something like this?", "Hvordan kjøper dere vanligvis noe slikt?|Hur köper ni vanligtvis något sådant här?|Hvordan køber I normalt noget som dette?|Wie kaufen Sie normalerweise so etwas ein?|Comment achetez-vous d'habitude ce genre de chose ?|¿Cómo suelen comprar algo así?|Come acquistate di solito qualcosa di simile?|Como vocês costumam comprar algo assim?|Hoe kopen jullie normaal zoiets in?"), intents: ["decision_process"], evidence: MENTIONED, hint: "how they buy: steps, criteria, who signs" },
    ],
  },
  {
    id: "plan",
    checks: [
      { id: "next_step", q: ask("What is the next step, who owns it, and by when?", "Hva er neste steg, hvem eier det, og innen når?|Vad är nästa steg, vem äger det, och senast när?|Hvad er næste skridt, hvem ejer det, og senest hvornår?|Was ist der nächste Schritt, wer ist zuständig, und bis wann?|Quelle est la prochaine étape, qui en est responsable, et pour quand ?|¿Cuál es el siguiente paso, quién lo lleva y para cuándo?|Qual è il prossimo passo, chi ne è responsabile, ed entro quando?|Qual é o próximo passo, quem é o responsável, e até quando?|Wat is de volgende stap, wie is de eigenaar, en voor wanneer?"), intents: ["plan"], evidence: CONFIRMED, hint: "a next step with an owner and a date" },
      { id: "timeline", q: ask("What is the path from here to a decision?", "Hva er veien herfra til en beslutning?|Vad är vägen härifrån till ett beslut?|Hvad er vejen herfra til en beslutning?|Wie sieht der Weg von hier bis zur Entscheidung aus?|Quel est le chemin d'ici à la décision ?|¿Cuál es el camino desde aquí hasta una decisión?|Qual è il percorso da qui a una decisione?|Qual é o caminho daqui até uma decisão?|Wat is de weg van hier naar een besluit?"), intents: ["plan","decision_process"], evidence: MENTIONED, hint: "the path and the dates to a decision" },
      { id: "concerns", q: ask("What doubts do you have, and have we answered them?", "Hvilken tvil sitter dere med, og har vi svart på den?|Vilka tvivel har ni, och har vi besvarat dem?|Hvilken tvivl har I, og har vi besvaret den?|Welche Bedenken haben Sie, und haben wir sie ausgeräumt?|Quels doutes avez-vous, et y avons-nous répondu ?|¿Qué dudas tienen, y las hemos resuelto?|Quali dubbi avete, e vi abbiamo risposto?|Que dúvidas vocês têm, e nós as respondemos?|Welke twijfels hebben jullie, en hebben we die beantwoord?"), intents: ["risk"], evidence: MENTIONED, hint: "a doubt the client raised, and whether it was answered" },
    ],
  },
];

export const ANDESSELLING: MethodPack = {
  schema: 2,
  id: "andesselling",
  name: "AndesSelling",
  version: "1.0.0",
  summary: "Goal and problems first, then four scored factors: Fit, Value, Power and Plan, three questions each.",
  owner: "Andes",
  licence: "Apache-2.0",
  intents: "intents@1",
  languages: ["nb", "sv", "da", "de", "fr", "es", "it", "pt", "nl"],
  topics: SHAPE.map((t, ti) => ({
    id: t.id,
    title: station((s) => s.topics[ti]),
    opener: station((s) => s.openers[ti]),
    checks: t.checks.map((c, ci) => ({ id: c.id, label: station((s) => s.checks[ti * 3 + ci]), question: c.q, intents: c.intents, evidence: c.evidence, hint: c.hint })),
  })),
  // Ties go to the factor that is hardest to repair first: Power, then Plan, then Value, then Fit.
  factors: [
    { key: "fit", label: { en: "Fit", nb: "Passform", sv: "Passform", da: "Pasform", de: "Passung", fr: "Adéquation", es: "Encaje", it: "Adeguatezza", pt: "Adequação", nl: "Aansluiting" }, topic: "fit", tieRank: 4, scoring: { rule: "count", n: 2 } },
    { key: "value", label: { en: "Value", nb: "Verdi", sv: "Värde", da: "Værdi", de: "Wert", fr: "Valeur", es: "Valor", it: "Valore", pt: "Valor", nl: "Waarde" }, topic: "value", tieRank: 3, scoring: { rule: "count", n: 2 } },
    { key: "power", label: { en: "Power", nb: "Makt", sv: "Makt", da: "Magt", de: "Entscheidung", fr: "Pouvoir", es: "Poder", it: "Potere", pt: "Poder", nl: "Macht" }, topic: "power", tieRank: 1, scoring: { rule: "weighted", weights: { decider: 2, others: 1, process: 1 }, thresholds: [1, 2, 3] } },
    { key: "plan", label: { en: "Plan", nb: "Plan", sv: "Plan", da: "Plan", de: "Plan", fr: "Plan", es: "Plan", it: "Piano", pt: "Plano", nl: "Plan" }, topic: "plan", tieRank: 2, scoring: { rule: "count", n: 2 } },
  ],
  stages: [
    {
      id: "qualified",
      label: { en: "Qualified buyer", nb: "Kvalifisert kjøper", sv: "Kvalificerad köpare", da: "Kvalificeret køber", de: "Qualifizierter Käufer", fr: "Acheteur qualifié", es: "Comprador cualificado", it: "Acquirente qualificato", pt: "Comprador qualificado", nl: "Gekwalificeerde koper" },
      requires: ["objective.goal", "problems.impact", "power.decider"],
    },
    {
      id: "proposal",
      label: { en: "Ready to propose", nb: "Klar til å foreslå", sv: "Redo att föreslå", da: "Klar til at foreslå", de: "Bereit für ein Angebot", fr: "Prêt à proposer", es: "Listo para proponer", it: "Pronto a proporre", pt: "Pronto para propor", nl: "Klaar om voor te stellen" },
      requires: ["fit.match", "value.metric", "plan.next_step"],
    },
  ],
  say_next: ["power.decider","plan.next_step","problems.impact","value.metric","fit.match","power.process","fit.why_us","value.cost_of_waiting","objective.goal","problems.cause","plan.concerns","objective.timing","fit.fix_view","value.personal","power.others","plan.timeline","objective.issue","problems.tried"],
};
