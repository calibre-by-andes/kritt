import type { Lang } from "./i18n.ts";

/**
 * Words of the "Add to case" note box and the people line of a meeting (web/case-notes.js): the Case page and the live screen.
 * Only en and nb are written out; the other languages show the English words until a native-speaker pass, as the tree words did.
 */
export type NotesUi = {
  box: string; placeholder: string; placeholderShort: string; saidBy: string; saidMe: string; saidHint: string; saidClientOnly: string; sideHint: string; addNote: string; attach: string; fileHint: string; adding: string; errorGeneric: string; badFile: string;
  addedList: string; addedMore: string; nothing: string; people: string; peopleOne: string; notPlaced: string; attachTo: string; attached: string;
  notes: string; noNotes: string; deleteNote: string; deleteConfirm: string; adds: string; addsNothing: string; byWho: string;
  who: string; noPeople: string; addPerson: string; name: string; role: string; side: string; client: string; us: string; unknown: string; remove: string; save: string; caseLevel: string;
  fromInvite: string; fromNote: string; fromHand: string; typed: string; noteLine: string;
};

const EN: NotesUi = {
  box: "Add to case", placeholder: "Add a note, paste an invite or a list of who is on the meeting", placeholderShort: "Add a note", saidBy: "Said by", saidMe: "Me (our side)", saidHint: "The whole note is that person's statement.", saidClientOnly: "Only the owner or a partner can put a note on the client's side.", sideHint: "A person put back on the client's side counts again from the next re-run.", addNote: "Add to case", attach: "Add a file", fileHint: ".txt, .md, .ics or .eml", adding: "Reading the note…", errorGeneric: "That did not work. Try again.", badFile: "Only .txt, .md, .ics and .eml files can be added.",
  addedList: "Added: {list}", addedMore: "and {n} more", nothing: "Nothing new: nothing in the note belongs in the case.", people: "{n} people on the meeting", peopleOne: "1 person on the meeting", notPlaced: "{n} not placed yet", attachTo: "Put the people on {meeting}", attached: "Done.",
  notes: "Notes", noNotes: "No notes on this case yet.", deleteNote: "Delete", deleteConfirm: "Delete this note? What it added to the case goes with it.", adds: "Added {n}", addsNothing: "Added nothing", byWho: "Note · {name} · {date}",
  who: "Who was there", noPeople: "No one listed.", addPerson: "Add a person", name: "Name", role: "Role", side: "Side", client: "Client", us: "Our side", unknown: "Not set", remove: "Remove", save: "Save", caseLevel: "On the case",
  fromInvite: "invite", fromNote: "note", fromHand: "by hand", typed: "Note", noteLine: "Typed note",
};
const NB: NotesUi = {
  box: "Legg til i saken", placeholder: "Legg til et notat, lim inn en invitasjon eller en liste over hvem som er i møtet", placeholderShort: "Legg til notat", saidBy: "Sagt av", saidMe: "Meg (vår side)", saidHint: "Hele notatet er den personens utsagn.", saidClientOnly: "Bare eieren eller en partner kan legge et notat på kundens side.", sideHint: "En person satt tilbake på kundens side teller igjen fra neste nye innlesing.", addNote: "Legg til i saken", attach: "Legg ved fil", fileHint: ".txt, .md, .ics eller .eml", adding: "Leser notatet…", errorGeneric: "Det gikk ikke. Prøv igjen.", badFile: "Bare .txt-, .md-, .ics- og .eml-filer kan legges til.",
  addedList: "Lagt til: {list}", addedMore: "og {n} til", nothing: "Ingenting nytt: ingenting i notatet hører hjemme i saken.", people: "{n} personer i møtet", peopleOne: "1 person i møtet", notPlaced: "{n} ikke plassert ennå", attachTo: "Legg personene på {meeting}", attached: "Ferdig.",
  notes: "Notater", noNotes: "Ingen notater på denne saken ennå.", deleteNote: "Slett", deleteConfirm: "Slette dette notatet? Det det la til i saken forsvinner med det.", adds: "La til {n}", addsNothing: "La ikke til noe", byWho: "Notat · {name} · {date}",
  who: "Hvem var der", noPeople: "Ingen oppført.", addPerson: "Legg til en person", name: "Navn", role: "Rolle", side: "Side", client: "Kunde", us: "Vår side", unknown: "Ikke satt", remove: "Fjern", save: "Lagre", caseLevel: "På saken",
  fromInvite: "invitasjon", fromNote: "notat", fromHand: "for hånd", typed: "Notat", noteLine: "Skrevet notat",
};
export const NOTES_UI: Record<Lang, NotesUi> = { en: EN, nb: NB, sv: EN, da: EN, fi: EN, de: EN, fr: EN, es: EN, it: EN, pt: EN, nl: EN, pl: EN, ar: EN };
