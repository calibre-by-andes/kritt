// Words of the spaces screens (switcher, New space dialog, members panel). English and Norwegian are written; the other languages of the
// seller pages fall back to English until they are translated. Pure strings: tests import this in Node.
export const SPACES_TEXT = {
  en: {
    switchLabel: "Workspace and space", allOf: "All of {workspace}", noSpaces: "You are not in a space yet. Ask the owner to add you.", manage: "Manage spaces", newSpace: "New space",
    name: "Name", workspace: "Workspace", brand: "Brand", create: "Create space", cancel: "Cancel", close: "Close", save: "Save",
    brandNeutral: "Neutral", brandHint: "Outputs for this space use this brand: its workspace's own, or the shared neutral one.",
    members: "Members", addMember: "Add a person", email: "Email", role: "Role", add: "Add", remove: "Remove", rename: "Rename",
    roleOwner: "Owner", rolePartner: "Partner", roleAssociate: "Associate", roleViewer: "Viewer", roleHint: "Owner and associate work in the space. A viewer only reads.",
    invited: "Invited, waiting for the first sign-in", revoke: "Withdraw invite", noMembers: "Nobody is in this space yet.",
    archive: "Archive", unarchive: "Unarchive", archived: "Archived", showArchived: "Show archived spaces", isDefault: "Default",
    archiveAsk: "Archive this space? It is hidden from its members. Nothing is deleted, and you can unarchive it.", removeAsk: "Remove {name} from this space? They stay held to the space wall: with no space left they see nothing.",
    inviteNote: "Invited. The invite applies on the first OIDC sign-in with this email.", added: "Added.", saved: "Saved.", loading: "Loading spaces…",
    notAddedYet: "You have not been added to a space yet. Ask the owner to add you.", removeKeepsHeld: "Removing a person keeps them held to the space wall: with no space left they see nothing.", confirm: "Confirm", pageTitle: "Spaces", pageLead: "A space is a board inside a workspace with its own people, deals and cases. Members see only their spaces.", yourRole: "Your role",
    partners: "Partners", partnerLead: "A partner sees and works on everything in this workspace, spaces made later included, and nothing in the other workspace.", noPartners: "No partners in this workspace.",
    addPartner: "Add partner", partnerAdded: "Partner added.", partnerRemoved: "Partner removed.", partnerRemoveAsk: "Remove {name} as a partner? Their access to this workspace ends with their next request.",
  },
  nb: {
    switchLabel: "Arbeidsområde og rom", allOf: "Alt i {workspace}", noSpaces: "Du er ikke med i noe rom ennå. Be eieren legge deg til.", manage: "Administrer rom", newSpace: "Nytt rom",
    name: "Navn", workspace: "Arbeidsområde", brand: "Merkevare", create: "Opprett rom", cancel: "Avbryt", close: "Lukk", save: "Lagre",
    brandNeutral: "Nøytral", brandHint: "Dokumenter fra dette rommet bruker denne merkevaren: arbeidsområdets egen, eller den felles nøytrale.",
    members: "Medlemmer", addMember: "Legg til en person", email: "E-post", role: "Rolle", add: "Legg til", remove: "Fjern", rename: "Gi nytt navn",
    roleOwner: "Eier", rolePartner: "Partner", roleAssociate: "Medarbeider", roleViewer: "Leser", roleHint: "Eier og medarbeider jobber i rommet. En leser kan bare lese.",
    invited: "Invitert, venter på første innlogging", revoke: "Trekk tilbake invitasjon", noMembers: "Ingen er med i dette rommet ennå.",
    archive: "Arkiver", unarchive: "Gjenopprett", archived: "Arkivert", showArchived: "Vis arkiverte rom", isDefault: "Standard",
    archiveAsk: "Arkivere dette rommet? Det skjules for medlemmene. Ingenting slettes, og du kan gjenopprette det.", removeAsk: "Fjerne {name} fra dette rommet? De holdes fortsatt innenfor romveggen: uten rom ser de ingenting.",
    inviteNote: "Invitert. Invitasjonen gjelder ved første innlogging med OIDC og denne e-posten.", added: "Lagt til.", saved: "Lagret.", loading: "Henter rom…",
    notAddedYet: "Du er ikke lagt til i et rom ennå. Be eieren legge deg til.", removeKeepsHeld: "Når du fjerner en person, holdes de fortsatt innenfor romveggen: uten rom ser de ingenting.", confirm: "Bekreft", pageTitle: "Rom", pageLead: "Et rom er en tavle inne i et arbeidsområde, med egne folk, avtaler og saker. Medlemmer ser bare sine egne rom.", yourRole: "Din rolle",
    partners: "Partnere", partnerLead: "En partner ser og jobber med alt i dette arbeidsområdet, også rom som opprettes senere, og ingenting i det andre arbeidsområdet.", noPartners: "Ingen partnere i dette arbeidsområdet.",
    addPartner: "Legg til partner", partnerAdded: "Partner lagt til.", partnerRemoved: "Partner fjernet.", partnerRemoveAsk: "Fjerne {name} som partner? Tilgangen til dette arbeidsområdet opphører ved neste forespørsel.",
  },
};

export const spacesLang = () => {
  const base = String((typeof navigator !== "undefined" && navigator.language) || "").toLowerCase().split("-")[0];
  const code = base === "no" || base === "nn" ? "nb" : base;
  return code in SPACES_TEXT ? code : "en";
};

/** A string for the page language, with {name} style fills. Falls back to English, then to the key. */
export const tr = (key, vars = {}, lang = spacesLang()) => String((SPACES_TEXT[lang] || SPACES_TEXT.en)[key] ?? SPACES_TEXT.en[key] ?? key).replace(/\{(\w+)\}/g, (whole, k) => (k in vars ? String(vars[k]) : whole));

/** Which brands a space of this workspace may carry: its own and the shared one (mirrors src/workspaces.ts brandsFor). */
export const brandsFor = (workspace) => [workspace, "neutral"];
