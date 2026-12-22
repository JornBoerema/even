// English texts for the "settings" namespace. Keys are shared with ../nl/settings.ts.
export const settings = {
  dialog: {
    title: "Settings",
    description: "Manage your account and preferences.",
    search: "Search",
    noResults: "No settings found.",
    close: "Close",
  },
  pages: {
    account: "Account",
    appearance: "Appearance",
    workspaceGroup: "Boards",
    statuses: "Statuses",
    projects: "Projects",
  },
  // Search terms, separated by " | " (both languages so either finds the page).
  keywords: {
    account: "profile | name | email | password | delete | profiel | naam | wachtwoord | verwijderen",
    appearance: "theme | dark | dark mode | light | colour | language | thema | donker | licht | kleur | taal | weergave",
    statuses: "statuses | workflow | columns | board | linear | statussen | kolommen | bord",
    projects: "projects | board | linear | projecten | bord",
  },
  common: {
    save: "Save",
    saving: "Saving…",
    sending: "Sending…",
    cancel: "Cancel",
    delete: "Delete",
    failed: "That didn’t work. Please try again.",
    dangerZone: "Danger zone",
    pleaseWait: "Please wait…",
  },
  account: {
    title: "Your Even account",
    description: "Name, email address, password and signed-in devices.",
    manage: "Manage account",
    signOut: "Sign out",
    signOutDescription: "Of this app on this device.",
    signingOut: "Signing out…",
  },
  appearance: {
    theme: "Theme",
    deviceOnly: "Applies to this device.",
    colorScheme: "Colour scheme",
    colorSchemeHelp: "System follows your device’s light or dark mode automatically.",
    light: "Light",
    dark: "Dark",
    system: "System",
    language: "Language",
    languageHelp: "Automatic follows your browser’s language.",
    automatic: "Automatic",
  },
}
