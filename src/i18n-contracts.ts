import { LANG_CODES, type Lang } from "./i18n.ts";

/**
 * Words of the Contracts block on the deal page (web/case-contracts.js). Only en and nb are written out; the other languages show the English words
 * until a native-speaker pass, as the notes and tree words did. Written to web/i18n-contracts.js by scripts/gen-contracts-i18n.ts (npm run i18n:contracts).
 */
export type ContractsUi = {
  title: string; none: string; newContract: string; template: string; notSetUp: string; checkFields: string; missingFields: string; signers: string; addSigner: string; name: string; email: string; role: string;
  create: string; save: string; cancel: string; send: string; sendConfirm: string; void: string; voidConfirm: string; downloadSigned: string; downloadAudit: string; signedOn: string; sentOn: string;
  onlyOwner: string; checkStatus: string; sendSummary: string; sendTemplate: string; sendFields: string; missingRoles: string; checked: string; version: string; originatorNotConfirmed: string; remoteUnknown: string; remoteCompletion: string; sendExpires: string; hashLine: string; person: string; personName: string; personEmail: string; tier: string; jobTitle: string; working: string; failed: string; details: string; log: string; noSigners: string;
  st_draft: string; st_sent: string; st_viewed: string; st_signed: string; st_declined: string; st_expired: string; st_voided: string;
};

const EN: ContractsUi = {
  title: "Contracts", none: "No contracts on this deal yet.", newContract: "New contract", template: "Template", notSetUp: "not set up", checkFields: "Check what is filled in", missingFields: "Not filled from the deal: {list}. Type them in or leave them for the signer.",
  signers: "Signers", addSigner: "Add a signer", name: "Name", email: "Email", role: "Role", create: "Make draft", save: "Save", cancel: "Cancel", send: "Send for signature", sendConfirm: "Send this contract to {list} for signature?",
  void: "Void", voidConfirm: "Void this contract? Signers can no longer sign it.", downloadSigned: "Download signed PDF", downloadAudit: "Download audit log", signedOn: "Signed {date}", sentOn: "Sent {date}",
  onlyOwner: "Only the owner and partners of this workspace send contracts.", checkStatus: "Check status", sendSummary: "Send this to DocuSeal for signature? Check every line. This is exactly what goes out.", sendTemplate: "Template {id}", sendFields: "Fields", missingRoles: "Name a signer for every role first: {list}.", checked: "Status checked.", version: "Version {n}", originatorNotConfirmed: "Originator not confirmed. The originator field goes out empty.", remoteUnknown: "Unknown status at the signing service: {raw}", remoteCompletion: "Completion could not be stored: {reason}", sendExpires: "Sent by email. Expires {date}.", hashLine: "SHA-256 {hash}", person: "Person", personName: "Person's name", personEmail: "Person's email", tier: "Tier", jobTitle: "Title", working: "Working…", failed: "That did not work: {why}", details: "Details", log: "Log", noSigners: "Add at least one signer before sending.",
  st_draft: "Draft", st_sent: "Sent, waiting for signature", st_viewed: "Opened by a signer", st_signed: "Signed", st_declined: "Declined", st_expired: "Expired", st_voided: "Voided",
};
const NB: ContractsUi = {
  title: "Kontrakter", none: "Ingen kontrakter på denne avtalen ennå.", newContract: "Ny kontrakt", template: "Mal", notSetUp: "ikke satt opp", checkFields: "Sjekk det som er fylt ut", missingFields: "Ikke fylt ut fra avtalen: {list}. Skriv dem inn eller la signaturparten fylle dem ut.",
  signers: "Signatarer", addSigner: "Legg til signatar", name: "Navn", email: "E-post", role: "Rolle", create: "Lag utkast", save: "Lagre", cancel: "Avbryt", send: "Send til signering", sendConfirm: "Sende denne kontrakten til {list} for signering?",
  void: "Trekk tilbake", voidConfirm: "Trekke tilbake kontrakten? Signatarene kan ikke lenger signere den.", downloadSigned: "Last ned signert PDF", downloadAudit: "Last ned revisjonslogg", signedOn: "Signert {date}", sentOn: "Sendt {date}",
  onlyOwner: "Bare eieren og partnerne i dette arbeidsområdet sender kontrakter.", checkStatus: "Sjekk status", sendSummary: "Sende dette til DocuSeal for signering? Sjekk hver linje. Dette er nøyaktig det som sendes.", sendTemplate: "Mal {id}", sendFields: "Felt", missingRoles: "Legg til en signatar for hver rolle først: {list}.", checked: "Status sjekket.", version: "Versjon {n}", originatorNotConfirmed: "Opphavsperson ikke bekreftet. Feltet for opphavsperson sendes tomt.", remoteUnknown: "Ukjent status hos signeringstjenesten: {raw}", remoteCompletion: "Fullføringen kunne ikke lagres: {reason}", sendExpires: "Sendes på e-post. Utløper {date}.", hashLine: "SHA-256 {hash}", person: "Person", personName: "Personens navn", personEmail: "Personens e-post", tier: "Nivå", jobTitle: "Tittel", working: "Jobber…", failed: "Det gikk ikke: {why}", details: "Detaljer", log: "Logg", noSigners: "Legg til minst én signatar før sending.",
  st_draft: "Utkast", st_sent: "Sendt, venter på signatur", st_viewed: "Åpnet av en signatar", st_signed: "Signert", st_declined: "Avslått", st_expired: "Utløpt", st_voided: "Trukket tilbake",
};
export const CONTRACTS_UI: Record<Lang, ContractsUi> = Object.fromEntries(LANG_CODES.map((l) => [l, l === "nb" ? NB : EN])) as Record<Lang, ContractsUi>;

const banner = "// Generated by scripts/gen-contracts-i18n.ts from src/i18n-contracts.ts. Do not edit by hand; run npm run i18n:contracts.\n";
export function buildContractsWords(): string {
  return `${banner}export const CONTRACTS_RAW = {\n${LANG_CODES.map((l) => `  ${l}: ${JSON.stringify(CONTRACTS_UI[l])},`).join("\n")}\n};\n`;
}
