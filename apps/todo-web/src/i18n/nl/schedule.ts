import type { schedule as en } from "../en/schedule"

// Dutch texts for due days, repeating tasks and reminders; typed against the English keys.
export const schedule: typeof en = {
  plan: "Datum",
  planFor: (title) => `Datum, herhalen en herinnering voor ${title}`,
  today: "Vandaag",
  tomorrow: "Morgen",
  yesterday: "Gisteren",
  nextWeek: "Volgende week",
  noDate: "Geen datum",
  clear: "Datum weghalen",
  repeat: "Herhalen",
  repeats: {
    none: "Niet herhalen",
    daily: "Elke dag",
    weekdays: "Elke werkdag",
    weekly: "Elke week",
    monthly: "Elke maand",
    yearly: "Elk jaar",
  },
  repeatsHelp: "Vink je hem af, dan komt de volgende vanzelf.",
  reminder: "Herinnering",
  reminderAt: "Herinner me om",
  reminderOn: (time) => `Herinnering om ${time}`,
  reminderPast: "Die tijd is vandaag al voorbij.",
  needsDay: "Kies eerst een dag.",
  due: (when, overdue) => (overdue ? `Te laat: ${when}` : `Op ${when}`),
  notificationTitle: "Herinnering",
  notificationBody: (list) => `Herinnering · ${list}`,
  open: "Openen",
  notificationsBlocked: "Meldingen staan uit voor Even, dus herinneringen zie je alleen in de app. Zet ze aan in je browser of systeeminstellingen.",
}
