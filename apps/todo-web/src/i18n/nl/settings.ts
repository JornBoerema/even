import type { settings as en } from "../en/settings"

// Dutch texts for the "settings" namespace; typed against the English keys.
export const settings: typeof en = {
  dialog: {
    title: "Instellingen",
    description: "Beheer je account en voorkeuren.",
    search: "Zoeken",
    noResults: "Geen instellingen gevonden.",
    close: "Sluiten",
  },
  pages: {
    account: "Account",
    appearance: "Weergave",
    workspaceGroup: "Borden",
    statuses: "Statussen",
    projects: "Projecten",
  },
  keywords: {
    account: "profiel | naam | e-mail | wachtwoord | verwijderen | profile | email | password",
    appearance: "thema | donker | dark mode | licht | kleur | taal | appearance | theme | language",
    statuses: "statussen | workflow | kolommen | bord | linear | statuses | columns",
    projects: "projecten | bord | linear | projects | board",
  },
  common: {
    save: "Opslaan",
    saving: "Opslaan…",
    sending: "Versturen…",
    cancel: "Annuleren",
    delete: "Verwijderen",
    failed: "Dit is niet gelukt. Probeer het opnieuw.",
    dangerZone: "Gevarenzone",
    pleaseWait: "Even geduld…",
  },
  account: {
    title: "Je Even-account",
    description: "Naam, e-mailadres, wachtwoord en ingelogde apparaten.",
    manage: "Account beheren",
    signOut: "Uitloggen",
    signOutDescription: "Uit deze app op dit apparaat.",
    signingOut: "Uitloggen…",
  },
  appearance: {
    theme: "Thema",
    deviceOnly: "Geldt voor dit apparaat.",
    colorScheme: "Kleurenschema",
    colorSchemeHelp: "Systeem volgt automatisch de licht- of donkermodus van je apparaat.",
    light: "Licht",
    dark: "Donker",
    system: "Systeem",
    language: "Taal",
    languageHelp: "Automatisch volgt de taal van je browser.",
    automatic: "Automatisch",
  },
}
