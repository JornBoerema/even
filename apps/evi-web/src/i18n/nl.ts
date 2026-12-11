import type { en } from "./en"

export const nl: typeof en = {
  shell: {
    sidebar: "Gesprekken",
    newChat: "Nieuw gesprek",
    today: "Vandaag",
    yesterday: "Gisteren",
    week: "Afgelopen 7 dagen",
    month: "Afgelopen 30 dagen",
    older: "Ouder",
    empty: "Je gesprekken met Evi komen hier te staan.",
    more: "Meer",
    rename: "Naam wijzigen",
    delete: "Verwijderen",
    deleted: "Gesprek verwijderd",
    loading: "Laden…",
  },
  home: {
    morning: (name) => (name ? `Goedemorgen, ${name}` : "Goedemorgen"),
    afternoon: (name) => (name ? `Goedemiddag, ${name}` : "Goedemiddag"),
    evening: (name) => (name ? `Goedenavond, ${name}` : "Goedenavond"),
    night: (name) => (name ? `Nog wakker, ${name}?` : "Nog wakker?"),
    ask: "Waar kan ik je mee helpen?",
    suggestions: {
      write: { label: "Mail schrijven", prompt: "Help me een korte, vriendelijke mail te schrijven die " },
      summarize: { label: "Tekst samenvatten", prompt: "Vat deze tekst samen in een paar duidelijke punten:\n\n" },
      think: { label: "Iets doordenken", prompt: "Help me deze beslissing door te denken: " },
      explain: { label: "Iets uitleggen", prompt: "Leg eenvoudig uit hoe " },
    },
  },
  composer: {
    placeholder: "Vraag Evi wat je wilt",
    placeholderReply: "Antwoord Evi",
    send: "Versturen",
    stop: "Stoppen",
    hint: "Evi kan fouten maken. Controleer wat belangrijk is.",
  },
  message: {
    copy: "Kopiëren",
    copied: "Gekopieerd",
    retry: "Opnieuw proberen",
    thinking: "Evi denkt na",
    stopped: "Gestopt",
    failed: "Evi kon nu even niet antwoorden.",
    toBottom: "Naar het nieuwste bericht",
    copyCode: "Code kopiëren",
  },
  chat: {
    gone: "Dit gesprek bestaat niet meer.",
    newChat: "Begin een nieuw gesprek",
  },
  access: {
    title: "Evi hoort bij Even Pro",
    body: "Evi is onderdeel van Even mailen. Met een uitnodiging of abonnement kun je Evi alles vragen.",
    openMail: "Even mailen openen",
  },
}
