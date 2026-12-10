import type { Lang } from "./i18n.ts";

/**
 * Strings the browser pages show in the board language: the station, the meeting map, the prep dialog and the
 * client share page. web/i18n.js and web/i18n-client.js are generated from these tables (npm run i18n).
 * Templates use {name} placeholders. ar, pl and fi need a native-speaker pass before they are relied on.
 */
export type Str = {
  covered: string; coveredLabel: string; map: string; points: string; prep: string; start: string; pause: string; resume: string;
  reset: string; resetTime: string; minutes: string; length: string; banner: string; reading: string; del: string; orText: string;
  file: string; make: string; current: string; none: string; close: string; opening: string; openingQs: string; sequence: string;
  showOpening: string; hide: string; checksOne: string; pickFirst: string; failed: string; confirmDel: string; cycle: string;
  prepHint: string; open: string; active: string; done: string;
};
export type StationUi = {
  tag: string; mic: string; tab: string; stop: string; reset: string; resetAsk: string; trs: string; replay: string; wait: string;
  you: string; them: string; idle: string; talked: string; plan: string;
};
export type ClientUi = { heard: string; paused: string; yes: string; no: string; none: string; footer: string; ask: string; closed: string };

const X = "(.pdf, .docx, .txt, .md)";

export const STR: Record<Lang, Str> = {
  en: {
    covered: "{n} of {m} covered", coveredLabel: "Covered", map: "Meeting map", points: "Points to make", prep: "Prep", start: "Start", pause: "Pause", resume: "Resume",
    reset: "Reset", resetTime: "Reset time", minutes: "min", length: "Meeting length", banner: "5 minutes left: agree the next step", reading: "Reading your prep…",
    del: "Delete", orText: "or paste text", file: `File ${X}`, make: "Make plan", current: "Current prep", none: "No prep yet.", close: "Close",
    opening: "Opening", openingQs: "Opening questions", sequence: "Order to follow", showOpening: "Show opening", hide: "Hide", checksOne: "{n} checks",
    pickFirst: "Pick a file or paste text first.", failed: "Could not read the prep", confirmDel: "Delete the prep?", cycle: "Tap to change status",
    prepHint: "The text is sent to the Anthropic API (US) to draft talking points.", open: "Open", active: "In progress", done: "Covered",
  },
  nb: {
    covered: "{n} av {m} dekket", coveredLabel: "Dekket", map: "Møtekart", points: "Poenger å ta opp", prep: "Forberedelse", start: "Start", pause: "Pause", resume: "Fortsett",
    reset: "Nullstill", resetTime: "Nullstill tid", minutes: "min", length: "Møtelengde", banner: "5 minutter igjen: avtal neste steg", reading: "Leser forberedelsen din…",
    del: "Slett", orText: "Eller lim inn tekst", file: `Fil ${X}`, make: "Lag plan", current: "Nåværende forberedelse", none: "Ingen forberedelse ennå.", close: "Lukk",
    opening: "Åpning", openingQs: "Åpningsspørsmål", sequence: "Rekkefølge", showOpening: "Vis åpning", hide: "Skjul", checksOne: "{n} punkter",
    pickFirst: "Velg en fil eller lim inn tekst først.", failed: "Kunne ikke lese forberedelsen", confirmDel: "Slette forberedelsen?", cycle: "Trykk for å bytte status",
    prepHint: "Teksten sendes til Anthropic API (USA) for å lage poenger.", open: "Åpen", active: "Pågår", done: "Dekket",
  },
  sv: {
    covered: "{n} av {m} täckta", coveredLabel: "Täckt", map: "Mötesöversikt", points: "Punkter att ta upp", prep: "Förberedelse", start: "Starta", pause: "Paus", resume: "Fortsätt",
    reset: "Nollställ", resetTime: "Nollställ tid", minutes: "min", length: "Mötets längd", banner: "5 minuter kvar: bestäm nästa steg", reading: "Läser din förberedelse…",
    del: "Ta bort", orText: "eller klistra in text", file: `Fil ${X}`, make: "Gör plan", current: "Nuvarande förberedelse", none: "Ingen förberedelse än.", close: "Stäng",
    opening: "Öppning", openingQs: "Öppningsfrågor", sequence: "Ordning att följa", showOpening: "Visa öppning", hide: "Dölj", checksOne: "{n} punkter",
    pickFirst: "Välj en fil eller klistra in text först.", failed: "Kunde inte läsa förberedelsen", confirmDel: "Ta bort förberedelsen?", cycle: "Tryck för att byta status",
    prepHint: "Texten skickas till Anthropic API (USA) för att ta fram samtalspunkter.", open: "Öppen", active: "Pågår", done: "Täckt",
  },
  da: {
    covered: "{n} af {m} dækket", coveredLabel: "Dækket", map: "Mødekort", points: "Punkter at tage op", prep: "Forberedelse", start: "Start", pause: "Pause", resume: "Fortsæt",
    reset: "Nulstil", resetTime: "Nulstil tid", minutes: "min", length: "Mødets længde", banner: "5 minutter tilbage: aftal næste skridt", reading: "Læser din forberedelse…",
    del: "Slet", orText: "eller indsæt tekst", file: `Fil ${X}`, make: "Lav plan", current: "Nuværende forberedelse", none: "Ingen forberedelse endnu.", close: "Luk",
    opening: "Åbning", openingQs: "Åbningsspørgsmål", sequence: "Rækkefølge", showOpening: "Vis åbning", hide: "Skjul", checksOne: "{n} punkter",
    pickFirst: "Vælg en fil eller indsæt tekst først.", failed: "Kunne ikke læse forberedelsen", confirmDel: "Slette forberedelsen?", cycle: "Tryk for at skifte status",
    prepHint: "Teksten sendes til Anthropic API (USA) for at lave samtalepunkter.", open: "Åben", active: "I gang", done: "Dækket",
  },
  // accepted as is by the owner, 2026-11-15
  fi: {
    covered: "{n}/{m} katettu", coveredLabel: "Katettu", map: "Tapaamiskartta", points: "Puheenaiheet", prep: "Valmistelu", start: "Aloita", pause: "Tauko", resume: "Jatka",
    reset: "Nollaa", resetTime: "Nollaa aika", minutes: "min", length: "Tapaamisen pituus", banner: "5 minuuttia jäljellä: sovi seuraava askel", reading: "Luetaan valmistelua…",
    del: "Poista", orText: "tai liitä teksti", file: `Tiedosto ${X}`, make: "Tee suunnitelma", current: "Nykyinen valmistelu", none: "Ei vielä valmistelua.", close: "Sulje",
    opening: "Aloitus", openingQs: "Aloituskysymykset", sequence: "Etenemisjärjestys", showOpening: "Näytä aloitus", hide: "Piilota", checksOne: "{n} kohtaa",
    pickFirst: "Valitse ensin tiedosto tai liitä teksti.", failed: "Valmistelua ei voitu lukea", confirmDel: "Poistetaanko valmistelu?", cycle: "Napauta vaihtaaksesi tilaa",
    prepHint: "Teksti lähetetään Anthropic API:lle (USA) puheenaiheiden laatimista varten.", open: "Avoin", active: "Käynnissä", done: "Katettu",
  },
  de: {
    covered: "{n} von {m} abgedeckt", coveredLabel: "Abgedeckt", map: "Gesprächskarte", points: "Punkte zum Ansprechen", prep: "Vorbereitung", start: "Start", pause: "Pause", resume: "Weiter",
    reset: "Zurücksetzen", resetTime: "Zeit zurücksetzen", minutes: "Min.", length: "Gesprächsdauer", banner: "Noch 5 Minuten: nächsten Schritt vereinbaren", reading: "Vorbereitung wird gelesen…",
    del: "Löschen", orText: "oder Text einfügen", file: `Datei ${X}`, make: "Plan erstellen", current: "Aktuelle Vorbereitung", none: "Noch keine Vorbereitung.", close: "Schließen",
    opening: "Einstieg", openingQs: "Einstiegsfragen", sequence: "Reihenfolge", showOpening: "Einstieg zeigen", hide: "Ausblenden", checksOne: "{n} Punkte",
    pickFirst: "Wählen Sie zuerst eine Datei oder fügen Sie Text ein.", failed: "Vorbereitung konnte nicht gelesen werden", confirmDel: "Vorbereitung löschen?", cycle: "Tippen, um den Status zu wechseln",
    prepHint: "Der Text wird an die Anthropic-API (USA) gesendet, um Gesprächspunkte zu erstellen.", open: "Offen", active: "Läuft", done: "Abgedeckt",
  },
  fr: {
    covered: "{n} sur {m} couverts", coveredLabel: "Couvert", map: "Plan de la réunion", points: "Points à aborder", prep: "Préparation", start: "Démarrer", pause: "Pause", resume: "Reprendre",
    reset: "Réinitialiser", resetTime: "Réinitialiser le temps", minutes: "min", length: "Durée de la réunion", banner: "Plus que 5 minutes : convenez de la suite", reading: "Lecture de votre préparation…",
    del: "Supprimer", orText: "ou collez du texte", file: `Fichier ${X}`, make: "Créer le plan", current: "Préparation actuelle", none: "Pas encore de préparation.", close: "Fermer",
    opening: "Ouverture", openingQs: "Questions d'ouverture", sequence: "Ordre à suivre", showOpening: "Afficher l'ouverture", hide: "Masquer", checksOne: "{n} points",
    pickFirst: "Choisissez d'abord un fichier ou collez du texte.", failed: "Impossible de lire la préparation", confirmDel: "Supprimer la préparation ?", cycle: "Touchez pour changer l'état",
    prepHint: "Le texte est envoyé à l'API Anthropic (États-Unis) pour rédiger des points de discussion.", open: "Ouvert", active: "En cours", done: "Couvert",
  },
  es: {
    covered: "{n} de {m} cubiertos", coveredLabel: "Cubierto", map: "Mapa de la reunión", points: "Puntos a tratar", prep: "Preparación", start: "Iniciar", pause: "Pausa", resume: "Reanudar",
    reset: "Reiniciar", resetTime: "Reiniciar tiempo", minutes: "min", length: "Duración de la reunión", banner: "Quedan 5 minutos: acuerden el próximo paso", reading: "Leyendo su preparación…",
    del: "Eliminar", orText: "o pegue texto", file: `Archivo ${X}`, make: "Crear plan", current: "Preparación actual", none: "Aún no hay preparación.", close: "Cerrar",
    opening: "Apertura", openingQs: "Preguntas de apertura", sequence: "Orden a seguir", showOpening: "Mostrar apertura", hide: "Ocultar", checksOne: "{n} puntos",
    pickFirst: "Elija primero un archivo o pegue texto.", failed: "No se pudo leer la preparación", confirmDel: "¿Eliminar la preparación?", cycle: "Toque para cambiar el estado",
    prepHint: "El texto se envía a la API de Anthropic (EE. UU.) para redactar los puntos a tratar.", open: "Abierto", active: "En curso", done: "Cubierto",
  },
  it: {
    covered: "{n} di {m} coperti", coveredLabel: "Coperto", map: "Mappa dell'incontro", points: "Punti da trattare", prep: "Preparazione", start: "Avvia", pause: "Pausa", resume: "Riprendi",
    reset: "Azzera", resetTime: "Azzera il tempo", minutes: "min", length: "Durata dell'incontro", banner: "Mancano 5 minuti: concordate il prossimo passo", reading: "Lettura della preparazione…",
    del: "Elimina", orText: "oppure incolla il testo", file: `File ${X}`, make: "Crea piano", current: "Preparazione attuale", none: "Nessuna preparazione per ora.", close: "Chiudi",
    opening: "Apertura", openingQs: "Domande di apertura", sequence: "Ordine da seguire", showOpening: "Mostra apertura", hide: "Nascondi", checksOne: "{n} punti",
    pickFirst: "Scegli prima un file o incolla del testo.", failed: "Impossibile leggere la preparazione", confirmDel: "Eliminare la preparazione?", cycle: "Tocca per cambiare stato",
    prepHint: "Il testo viene inviato all'API di Anthropic (USA) per redigere i punti di discussione.", open: "Aperto", active: "In corso", done: "Coperto",
  },
  pt: {
    covered: "{n} de {m} cobertos", coveredLabel: "Coberto", map: "Mapa da reunião", points: "Pontos a abordar", prep: "Preparação", start: "Iniciar", pause: "Pausa", resume: "Retomar",
    reset: "Repor", resetTime: "Repor tempo", minutes: "min", length: "Duração da reunião", banner: "Faltam 5 minutos: combinem o próximo passo", reading: "A ler a sua preparação…",
    del: "Eliminar", orText: "ou cole texto", file: `Ficheiro ${X}`, make: "Criar plano", current: "Preparação atual", none: "Ainda sem preparação.", close: "Fechar",
    opening: "Abertura", openingQs: "Perguntas de abertura", sequence: "Ordem a seguir", showOpening: "Mostrar abertura", hide: "Ocultar", checksOne: "{n} pontos",
    pickFirst: "Escolha primeiro um ficheiro ou cole texto.", failed: "Não foi possível ler a preparação", confirmDel: "Eliminar a preparação?", cycle: "Toque para mudar o estado",
    prepHint: "O texto é enviado para a API da Anthropic (EUA) para redigir os pontos de conversa.", open: "Aberto", active: "Em curso", done: "Coberto",
  },
  nl: {
    covered: "{n} van {m} behandeld", coveredLabel: "Behandeld", map: "Gesprekskaart", points: "Punten om aan te kaarten", prep: "Voorbereiding", start: "Start", pause: "Pauze", resume: "Hervat",
    reset: "Reset", resetTime: "Tijd resetten", minutes: "min", length: "Duur van het gesprek", banner: "Nog 5 minuten: spreek de volgende stap af", reading: "Je voorbereiding wordt gelezen…",
    del: "Verwijderen", orText: "of plak tekst", file: `Bestand ${X}`, make: "Plan maken", current: "Huidige voorbereiding", none: "Nog geen voorbereiding.", close: "Sluiten",
    opening: "Opening", openingQs: "Openingsvragen", sequence: "Volgorde", showOpening: "Opening tonen", hide: "Verbergen", checksOne: "{n} punten",
    pickFirst: "Kies eerst een bestand of plak tekst.", failed: "Voorbereiding kon niet worden gelezen", confirmDel: "Voorbereiding verwijderen?", cycle: "Tik om de status te wisselen",
    prepHint: "De tekst wordt naar de Anthropic API (VS) gestuurd om gesprekspunten op te stellen.", open: "Open", active: "Bezig", done: "Behandeld",
  },
  // accepted as is by the owner, 2026-11-15
  pl: {
    covered: "{n} z {m} omówionych", coveredLabel: "Omówione", map: "Mapa spotkania", points: "Punkty do poruszenia", prep: "Przygotowanie", start: "Start", pause: "Pauza", resume: "Wznów",
    reset: "Wyzeruj", resetTime: "Zeruj czas", minutes: "min", length: "Długość spotkania", banner: "Zostało 5 minut: ustalcie następny krok", reading: "Czytam przygotowanie…",
    del: "Usuń", orText: "lub wklej tekst", file: `Plik ${X}`, make: "Utwórz plan", current: "Obecne przygotowanie", none: "Brak przygotowania.", close: "Zamknij",
    opening: "Otwarcie", openingQs: "Pytania otwierające", sequence: "Kolejność", showOpening: "Pokaż otwarcie", hide: "Ukryj", checksOne: "{n} punktów",
    pickFirst: "Najpierw wybierz plik lub wklej tekst.", failed: "Nie udało się odczytać przygotowania", confirmDel: "Usunąć przygotowanie?", cycle: "Dotknij, aby zmienić status",
    prepHint: "Tekst jest wysyłany do API Anthropic (USA), aby przygotować punkty rozmowy.", open: "Otwarte", active: "W toku", done: "Omówione",
  },
  // accepted as is by the owner, 2026-11-15
  ar: {
    covered: "تمت تغطية {n} من {m}", coveredLabel: "تمت تغطيته", map: "خريطة الاجتماع", points: "نقاط للطرح", prep: "التحضير", start: "ابدأ", pause: "إيقاف مؤقت", resume: "متابعة",
    reset: "إعادة ضبط", resetTime: "إعادة ضبط الوقت", minutes: "د", length: "مدة الاجتماع", banner: "بقيت 5 دقائق: اتفقوا على الخطوة التالية", reading: "جارٍ قراءة تحضيرك…",
    del: "حذف", orText: "أو الصق نصًا", file: `ملف ${X}`, make: "إنشاء خطة", current: "التحضير الحالي", none: "لا يوجد تحضير بعد.", close: "إغلاق",
    opening: "الافتتاح", openingQs: "أسئلة الافتتاح", sequence: "الترتيب المقترح", showOpening: "إظهار الافتتاح", hide: "إخفاء", checksOne: "{n} نقاط",
    pickFirst: "اختر ملفًا أو الصق نصًا أولًا.", failed: "تعذّرت قراءة التحضير", confirmDel: "حذف التحضير؟", cycle: "اضغط لتغيير الحالة",
    prepHint: "يُرسَل النص إلى واجهة Anthropic (الولايات المتحدة) لصياغة نقاط الحديث.", open: "مفتوح", active: "جارٍ", done: "تمت تغطيته",
  },
};

export const STATION_UI: Record<Lang, StationUi> = {
  en: { tag: "Station · only you see this", mic: "Mic", tab: "Call tab", stop: "Stop", reset: "Clear checklist", resetAsk: "Clear the checklist for this board?", trs: "Reset timer", replay: "Replay a recording", wait: "waiting for speech", you: "you", them: "them", idle: "Not talked about yet", talked: "You {p}% here · {s} s talked", plan: "planned" },
  nb: { tag: "Stasjon · bare du ser dette", mic: "Mik", tab: "Anropsfane", stop: "Stopp", reset: "Nullstill sjekkliste", resetAsk: "Nullstille sjekklisten for dette brettet?", trs: "Nullstill tidtaker", replay: "Spill av opptak", wait: "venter på tale", you: "du", them: "dem", idle: "Ikke snakket om ennå", talked: "Du {p}% her · {s} s snakket", plan: "planlagt" },
  sv: { tag: "Station · bara du ser detta", mic: "Mikrofon", tab: "Samtalsflik", stop: "Stopp", reset: "Rensa checklista", resetAsk: "Rensa checklistan för den här tavlan?", trs: "Nollställ timer", replay: "Spela upp inspelning", wait: "väntar på tal", you: "du", them: "de", idle: "Inte avhandlat än", talked: "Du {p}% här · {s} s talat", plan: "planerat" },
  da: { tag: "Station · kun du ser dette", mic: "Mikrofon", tab: "Opkaldsfane", stop: "Stop", reset: "Ryd tjekliste", resetAsk: "Ryd tjeklisten for denne tavle?", trs: "Nulstil timer", replay: "Afspil optagelse", wait: "venter på tale", you: "dig", them: "dem", idle: "Ikke talt om endnu", talked: "Du {p}% her · {s} s talt", plan: "planlagt" },
  fi: { tag: "Asema · vain sinä näet tämän", mic: "Mikki", tab: "Puhelun välilehti", stop: "Pysäytä", reset: "Tyhjennä tarkistuslista", resetAsk: "Tyhjennetäänkö tämän taulun tarkistuslista?", trs: "Nollaa ajastin", replay: "Toista tallenne", wait: "odottaa puhetta", you: "sinä", them: "he", idle: "Ei vielä puhuttu", talked: "Sinä {p}% tässä · {s} s puhetta", plan: "suunniteltu" },
  de: { tag: "Station · nur Sie sehen das", mic: "Mikro", tab: "Anruf-Tab", stop: "Stopp", reset: "Checkliste leeren", resetAsk: "Checkliste für dieses Board leeren?", trs: "Timer zurücksetzen", replay: "Aufnahme abspielen", wait: "wartet auf Sprache", you: "Sie", them: "sie", idle: "Noch nicht besprochen", talked: "Sie {p}% hier · {s} s gesprochen", plan: "geplant" },
  fr: { tag: "Station · vous seul voyez ceci", mic: "Micro", tab: "Onglet d'appel", stop: "Arrêter", reset: "Vider la liste", resetAsk: "Vider la liste de contrôle de ce tableau ?", trs: "Réinitialiser le minuteur", replay: "Relire un enregistrement", wait: "en attente de parole", you: "vous", them: "eux", idle: "Pas encore abordé", talked: "Vous {p} % ici · {s} s de parole", plan: "prévu" },
  es: { tag: "Estación · solo usted ve esto", mic: "Micro", tab: "Pestaña de llamada", stop: "Detener", reset: "Vaciar lista", resetAsk: "¿Vaciar la lista de comprobación de este tablero?", trs: "Reiniciar temporizador", replay: "Reproducir una grabación", wait: "esperando voz", you: "usted", them: "ellos", idle: "Aún no se ha hablado", talked: "Usted {p}% aquí · {s} s hablados", plan: "previsto" },
  it: { tag: "Stazione · solo tu vedi questo", mic: "Mic", tab: "Scheda chiamata", stop: "Stop", reset: "Svuota la lista", resetAsk: "Svuotare la checklist di questa board?", trs: "Azzera timer", replay: "Riproduci una registrazione", wait: "in attesa di voce", you: "tu", them: "loro", idle: "Non ancora discusso", talked: "Tu {p}% qui · {s} s parlati", plan: "previsto" },
  pt: { tag: "Estação · só você vê isto", mic: "Micro", tab: "Separador da chamada", stop: "Parar", reset: "Limpar lista", resetAsk: "Limpar a lista de verificação deste quadro?", trs: "Repor temporizador", replay: "Reproduzir uma gravação", wait: "à espera de fala", you: "você", them: "eles", idle: "Ainda não abordado", talked: "Você {p}% aqui · {s} s falados", plan: "previsto" },
  nl: { tag: "Station · alleen jij ziet dit", mic: "Mic", tab: "Gesprekstab", stop: "Stop", reset: "Checklist wissen", resetAsk: "De checklist van dit bord wissen?", trs: "Timer resetten", replay: "Opname afspelen", wait: "wacht op spraak", you: "jij", them: "zij", idle: "Nog niet besproken", talked: "Jij {p}% hier · {s} s gesproken", plan: "gepland" },
  // accepted as is by the owner, 2026-11-15
  pl: { tag: "Stacja · tylko Ty to widzisz", mic: "Mikrofon", tab: "Karta rozmowy", stop: "Stop", reset: "Wyczyść listę", resetAsk: "Wyczyścić listę kontrolną tej tablicy?", trs: "Zeruj stoper", replay: "Odtwórz nagranie", wait: "czeka na mowę", you: "Ty", them: "oni", idle: "Jeszcze nie omawiano", talked: "Ty {p}% tutaj · {s} s mówienia", plan: "planowane" },
  // accepted as is by the owner, 2026-11-15
  ar: { tag: "المحطة · أنت وحدك ترى هذا", mic: "الميكروفون", tab: "تبويب المكالمة", stop: "إيقاف", reset: "مسح القائمة", resetAsk: "مسح قائمة التحقق لهذه اللوحة؟", trs: "إعادة ضبط المؤقت", replay: "تشغيل تسجيل", wait: "بانتظار الكلام", you: "أنت", them: "هم", idle: "لم يُناقش بعد", talked: "أنت {p}% هنا · {s} ث كلام", plan: "مخطط" },
};

export const CLIENT_UI: Record<Lang, ClientUi> = {
  en: { heard: "What we have heard", paused: "Paused. This is the last version that was shared.", yes: "Yes, that's right", no: "Not quite", none: "Nothing shared yet.", footer: "You can correct a line.", ask: "What should it say?", closed: "This link is closed." },
  nb: { heard: "Det vi har hørt", paused: "Satt på pause. Dette er den siste versjonen som ble delt.", yes: "Ja, det stemmer", no: "Ikke helt", none: "Ingenting er delt ennå.", footer: "Du kan rette en linje.", ask: "Hva skal det stå?", closed: "Denne lenken er stengt." },
  sv: { heard: "Det vi har hört", paused: "Pausad. Detta är den senaste delade versionen.", yes: "Ja, det stämmer", no: "Inte riktigt", none: "Inget delat än.", footer: "Du kan rätta en rad.", ask: "Vad ska det stå?", closed: "Den här länken är stängd." },
  da: { heard: "Det, vi har hørt", paused: "På pause. Dette er den seneste version, der blev delt.", yes: "Ja, det passer", no: "Ikke helt", none: "Intet delt endnu.", footer: "Du kan rette en linje.", ask: "Hvad skal der stå?", closed: "Dette link er lukket." },
  fi: { heard: "Mitä olemme kuulleet", paused: "Tauolla. Tämä on viimeisin jaettu versio.", yes: "Kyllä, se pitää paikkansa", no: "Ei ihan", none: "Mitään ei ole vielä jaettu.", footer: "Voit korjata rivin.", ask: "Mitä sen pitäisi sanoa?", closed: "Tämä linkki on suljettu." },
  de: { heard: "Was wir gehört haben", paused: "Pausiert. Dies ist die zuletzt geteilte Version.", yes: "Ja, das stimmt", no: "Nicht ganz", none: "Noch nichts geteilt.", footer: "Sie können eine Zeile korrigieren.", ask: "Was soll dort stehen?", closed: "Dieser Link ist geschlossen." },
  fr: { heard: "Ce que nous avons entendu", paused: "En pause. Voici la dernière version partagée.", yes: "Oui, c'est exact", no: "Pas tout à fait", none: "Rien n'a encore été partagé.", footer: "Vous pouvez corriger une ligne.", ask: "Que faut-il écrire ?", closed: "Ce lien est fermé." },
  es: { heard: "Lo que hemos escuchado", paused: "En pausa. Esta es la última versión compartida.", yes: "Sí, es correcto", no: "No exactamente", none: "Aún no se ha compartido nada.", footer: "Puede corregir una línea.", ask: "¿Qué debería decir?", closed: "Este enlace está cerrado." },
  it: { heard: "Quello che abbiamo sentito", paused: "In pausa. Questa è l'ultima versione condivisa.", yes: "Sì, è giusto", no: "Non proprio", none: "Ancora niente di condiviso.", footer: "Puoi correggere una riga.", ask: "Cosa dovrebbe dire?", closed: "Questo link è chiuso." },
  pt: { heard: "O que ouvimos", paused: "Em pausa. Esta é a última versão partilhada.", yes: "Sim, está certo", no: "Não bem", none: "Ainda nada partilhado.", footer: "Pode corrigir uma linha.", ask: "O que deve dizer?", closed: "Esta ligação está fechada." },
  nl: { heard: "Wat we gehoord hebben", paused: "Gepauzeerd. Dit is de laatst gedeelde versie.", yes: "Ja, dat klopt", no: "Niet helemaal", none: "Nog niets gedeeld.", footer: "U kunt een regel corrigeren.", ask: "Wat moet er staan?", closed: "Deze link is gesloten." },
  // accepted as is by the owner, 2026-11-15
  pl: { heard: "Co usłyszeliśmy", paused: "Wstrzymano. To ostatnia udostępniona wersja.", yes: "Tak, zgadza się", no: "Nie do końca", none: "Nic jeszcze nie udostępniono.", footer: "Mogą Państwo poprawić wiersz.", ask: "Co powinno tam być?", closed: "Ten link jest zamknięty." },
  // accepted as is by the owner, 2026-11-15
  ar: { heard: "ما سمعناه", paused: "متوقف مؤقتًا. هذه آخر نسخة تمت مشاركتها.", yes: "نعم، هذا صحيح", no: "ليس تمامًا", none: "لم تتم مشاركة شيء بعد.", footer: "يمكنكم تصحيح سطر.", ask: "ماذا يجب أن يكتب؟", closed: "هذا الرابط مغلق." },
};

/**
 * Words of the case tree (the Case page and the live screen). No internal terms. Only en and nb are written out; the other languages show
 * the English words until a native-speaker pass, the way ar, pl and fi were first accepted.
 */
export type TreeUi = {
  tree: string; allNotes: string; showTree: string; views: string; empty: string; unplaced: string; unplacedHint: string;
  objective: string; priority: string; initiative: string; challenge: string; who: string; value: string; offer: string;
  confirmed: string; heard: string; changed: string; markConfirmed: string; markHeard: string; markChanged: string;
  owner: string; ownerLabel: string; closeBtn: string; quote: string; noQuote: string; saidBy: string; atTime: string; fromMeeting: string; version: string;
  contradicts: string; links: string; noLinks: string; dependsOn: string; sameRoot: string; sameOwner: string; dependsOnBy: string; sameRootBy: string; sameOwnerBy: string;
  moveTo: string; place: string; move: string; top: string; addLink: string; linkTo: string; linkKind: string; removeLink: string; editText: string; textLabel: string; save: string;
  addItem: string; addWhat: string; addUnder: string; add: string; sellerNote: string; errorGeneric: string; saved: string;
  rerunAlready: string; rerunEmpty: string; whyNoMeeting: string; whyNoTranscript: string; whyNoClient: string; whyNothing: string; rebuildConfirm: string; rerun: string; rerunBusy: string; rerunDone: string; rerunNone: string; rerunNote: string; expand: string; collapse: string;
};

const TREE_EN: TreeUi = {
  tree: "What we have heard", allNotes: "All notes", showTree: "Back to the tree", views: "View", empty: "Nothing on the tree yet. Items appear as the client talks.",
  unplaced: "Heard, not placed", unplacedHint: "Heard, but not yet clear where it belongs. Open one to place it.",
  objective: "Objective", priority: "Priority", initiative: "Initiative", challenge: "Challenge", who: "Who", value: "Value", offer: "What we offer",
  confirmed: "Confirmed", heard: "Heard", changed: "Changed", markConfirmed: "Confirmed in this meeting", markHeard: "Heard in this meeting", markChanged: "Changed in this meeting",
  owner: "Owner {name}", ownerLabel: "Owner", closeBtn: "Close", quote: "Said", noQuote: "No quote yet. Added by hand.", saidBy: "Said by {name}", atTime: "{t} into the meeting", fromMeeting: "Meeting", version: "Version {n}",
  contradicts: "A later answer says something different", links: "Connected to", noLinks: "Not connected to anything.", dependsOn: "depends on", sameRoot: "same root cause as", sameOwner: "same owner as", dependsOnBy: "is depended on by", sameRootBy: "same root cause as", sameOwnerBy: "same owner as",
  moveTo: "Move to", place: "Place", move: "Move", top: "Top of the tree", addLink: "Connect", linkTo: "Connect to", linkKind: "How", removeLink: "Remove connection", editText: "Edit", textLabel: "Words", save: "Save",
  addItem: "Add an item", addWhat: "What is it", addUnder: "Under", add: "Add", sellerNote: "You placed this, so it stays where you put it.", errorGeneric: "That did not work. Try again.", saved: "Saved.",
  rerunAlready: "Already running", rerunEmpty: "Nothing could be read from this meeting: {why}.", whyNoMeeting: "there is no meeting on this case", whyNoTranscript: "it has no transcript", whyNoClient: "it has no client lines", whyNothing: "the client said nothing the case can use yet", rebuildConfirm: "A rebuild reads every meeting and note and spends model budget. Continue?",
  rerun: "Re-run ingestion", rerunBusy: "Reading the meetings again…", rerunDone: "{added} added, {moved} moved, {unplaced} not placed", rerunNone: "Nothing changed", rerunNote: "Reads the saved transcripts again and rebuilds the tree as a new version. The old version stays.", expand: "Open", collapse: "Close",
};
const TREE_NB: TreeUi = {
  tree: "Det vi har hørt", allNotes: "Alle notater", showTree: "Tilbake til treet", views: "Visning", empty: "Ingenting på treet ennå. Punkter dukker opp mens kunden snakker.",
  unplaced: "Hørt, ikke plassert", unplacedHint: "Hørt, men uklart hvor det hører hjemme. Åpne ett for å plassere det.",
  objective: "Mål", priority: "Prioritet", initiative: "Initiativ", challenge: "Utfordring", who: "Hvem", value: "Verdi", offer: "Hva vi tilbyr",
  confirmed: "Bekreftet", heard: "Hørt", changed: "Endret", markConfirmed: "Bekreftet i dette møtet", markHeard: "Hørt i dette møtet", markChanged: "Endret i dette møtet",
  owner: "Eier {name}", ownerLabel: "Eier", closeBtn: "Lukk", quote: "Sagt", noQuote: "Ingen sitat ennå. Lagt til for hånd.", saidBy: "Sagt av {name}", atTime: "{t} ut i møtet", fromMeeting: "Møte", version: "Versjon {n}",
  contradicts: "Et senere svar sier noe annet", links: "Koblet til", noLinks: "Ikke koblet til noe.", dependsOn: "avhenger av", sameRoot: "samme grunnårsak som", sameOwner: "samme eier som", dependsOnBy: "er en forutsetning for", sameRootBy: "samme grunnårsak som", sameOwnerBy: "samme eier som",
  moveTo: "Flytt til", place: "Plasser", move: "Flytt", top: "Øverst i treet", addLink: "Koble", linkTo: "Koble til", linkKind: "Hvordan", removeLink: "Fjern kobling", editText: "Rediger", textLabel: "Ordlyd", save: "Lagre",
  addItem: "Legg til et punkt", addWhat: "Hva er det", addUnder: "Under", add: "Legg til", sellerNote: "Du plasserte dette, så det blir stående der du satte det.", errorGeneric: "Det gikk ikke. Prøv igjen.", saved: "Lagret.",
  rerunAlready: "Kjører allerede", rerunEmpty: "Ingenting kunne leses fra dette møtet: {why}.", whyNoMeeting: "det er ikke noe møte på denne saken", whyNoTranscript: "det har ingen transkripsjon", whyNoClient: "det har ingen kundelinjer", whyNothing: "kunden sa ennå ikke noe saken kan bruke", rebuildConfirm: "En ny bygging leser alle møter og notater og bruker modellbudsjett. Fortsette?",
  rerun: "Kjør innlesing på nytt", rerunBusy: "Leser møtene på nytt…", rerunDone: "{added} lagt til, {moved} flyttet, {unplaced} ikke plassert", rerunNone: "Ingenting endret seg", rerunNote: "Leser de lagrede transkripsjonene på nytt og bygger treet som en ny versjon. Den gamle versjonen blir stående.", expand: "Åpne", collapse: "Lukk",
};
export const TREE_UI: Record<Lang, TreeUi> = { en: TREE_EN, nb: TREE_NB, sv: TREE_EN, da: TREE_EN, fi: TREE_EN, de: TREE_EN, fr: TREE_EN, es: TREE_EN, it: TREE_EN, pt: TREE_EN, nl: TREE_EN, pl: TREE_EN, ar: TREE_EN };

/**
 * Words of the recording status on the live screen (web/capture-status.js, web/live.js): the Recording / Reconnecting / Paused / Stopped line,
 * what was not captured, and the Voice Memos fallback. Only en and nb are written out; the other languages show the English words until a
 * native-speaker pass, the way the tree words did.
 */
export type RecUi = {
  recording: string; reconnecting: string; reconnectingNow: string; paused: string; stopped: string; retry: string;
  pausedHint: string; micLost: string; resumeMic: string; wakeOn: string; wakeHint: string; backgroundNote: string;
  lost: string; gapHidden: string; gapMic: string; gapBuffer: string; gapOffline: string; gapPhone: string; gapMarker: string;
  gaveUp: string; unsent: string; signedOut: string; ended: string; windowOver: string;
  backupAdd: string; helpTitle: string; helpIntro: string; helpRouteA: string; helpRouteB: string; helpLimit: string;
};
const REC_EN: RecUi = {
  recording: "Recording", reconnecting: "Reconnecting, next try in {n} s", reconnectingNow: "Reconnecting now", paused: "Paused by the phone", stopped: "Stopped", retry: "Try again now",
  pausedHint: "The microphone is held by a call or another app. Kritt is trying to get it back.", micLost: "The microphone could not come back. Tap Resume microphone.", resumeMic: "Resume microphone",
  wakeOn: "Screen kept on", wakeHint: "This browser cannot keep the screen on. Set Auto-Lock to Never for this meeting (Settings, Display & Brightness, Auto-Lock).",
  backgroundNote: "Keep Kritt open on screen. A phone stops the microphone when you lock it or switch apps.",
  lost: "{t} was not captured. {why}", gapHidden: "The screen was locked or you switched apps.", gapMic: "The microphone was taken by a call or another app.", gapBuffer: "The connection was down longer than the phone can hold.", gapOffline: "The connection was down.", gapPhone: "The phone stopped the microphone.",
  gapMarker: "Not recorded, {from} to {to} ({t})",
  gaveUp: "The connection did not come back. Everything captured so far is saved and the meeting is ended.", unsent: "{t} of audio could not be sent.",
  signedOut: "You are signed out. Sign in again; the meeting is still open.", ended: "This meeting has ended.", windowOver: "The connection was down too long to resume the meeting.",
  backupAdd: "Add the Voice Memos recording", helpTitle: "Record with Voice Memos, then share to Kritt",
  helpIntro: "A web page cannot keep recording when the phone locks or you switch apps. Record the meeting in Voice Memos as well, then add that recording to Kritt.",
  helpRouteA: "In Kritt: Add a meeting, Upload a file, then pick the recording from Files or Voice Memos.", helpRouteB: "Or set up an Apple Shortcut that sends the file to Kritt. The owner has the setup steps.", helpLimit: "A recording can be up to 30 MB.",
};
const REC_NB: RecUi = {
  recording: "Tar opp", reconnecting: "Kobler til igjen, neste forsøk om {n} s", reconnectingNow: "Kobler til igjen nå", paused: "Satt på pause av telefonen", stopped: "Stoppet", retry: "Prøv igjen nå",
  pausedHint: "Mikrofonen er opptatt av en samtale eller en annen app. Kritt prøver å få den tilbake.", micLost: "Mikrofonen kom ikke tilbake. Trykk Gjenoppta mikrofon.", resumeMic: "Gjenoppta mikrofon",
  wakeOn: "Skjermen holdes på", wakeHint: "Denne nettleseren kan ikke holde skjermen på. Sett Autolås til Aldri under dette møtet (Innstillinger, Skjerm og lysstyrke, Autolås).",
  backgroundNote: "Hold Kritt åpen på skjermen. Telefonen stopper mikrofonen når du låser den eller bytter app.",
  lost: "{t} ble ikke tatt opp. {why}", gapHidden: "Skjermen var låst, eller du byttet app.", gapMic: "Mikrofonen ble tatt av en samtale eller en annen app.", gapBuffer: "Forbindelsen var nede lenger enn telefonen kan holde på.", gapOffline: "Forbindelsen var nede.", gapPhone: "Telefonen stoppet mikrofonen.",
  gapMarker: "Ikke tatt opp, {from} til {to} ({t})",
  gaveUp: "Forbindelsen kom ikke tilbake. Alt som er tatt opp til nå er lagret, og møtet er avsluttet.", unsent: "{t} lyd kunne ikke sendes.",
  signedOut: "Du er logget ut. Logg inn igjen; møtet er fortsatt åpent.", ended: "Dette møtet er avsluttet.", windowOver: "Forbindelsen var nede for lenge til at møtet kunne gjenopptas.",
  backupAdd: "Legg til opptaket fra Talememoer", helpTitle: "Ta opp med Talememoer, og del til Kritt",
  helpIntro: "En nettside kan ikke fortsette å ta opp når telefonen låses eller du bytter app. Ta opp møtet i Talememoer også, og legg opptaket til i Kritt etterpå.",
  helpRouteA: "I Kritt: Legg til et møte, Last opp en fil, og velg opptaket fra Filer eller Talememoer.", helpRouteB: "Eller sett opp en Apple Snarvei som sender filen til Kritt. Eieren har oppskriften.", helpLimit: "Et opptak kan være opptil 30 MB.",
};
export const REC_UI: Record<Lang, RecUi> = { en: REC_EN, nb: REC_NB, sv: REC_EN, da: REC_EN, fi: REC_EN, de: REC_EN, fr: REC_EN, es: REC_EN, it: REC_EN, pt: REC_EN, nl: REC_EN, pl: REC_EN, ar: REC_EN };
