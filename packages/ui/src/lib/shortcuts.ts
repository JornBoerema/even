import * as React from "react"
import { NOTES_ON, TODO_ON, VAULT_ON } from "./switches"

/**
 * Every keyboard shortcut of the Even apps in one place: what it does, its
 * default keys, and the keys the person chose instead (kept on this device, as
 * the theme and the language are). Handlers ask {@link shortcutOf} which action
 * a key press means; hints ask {@link useShortcutHint} what to show.
 *
 * A combination is written lower-case, modifiers first: "mod+k", "shift+p", "#",
 * "space", "arrowleft". "mod" is ⌘ on a Mac and Ctrl elsewhere.
 */

export type ShortcutGroup = "general" | "evi" | "mail" | "todo" | "notes" | "plan"

type Definition = { group: ShortcutGroup; keys: string[] }

const isDesktopApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
/** A browser may keep ⌘1 for its own tabs, so on the web Alt+1 does the same. */
const appKeys = (digit: number) => (isDesktopApp ? [`mod+${digit}`] : [`mod+${digit}`, `alt+${digit}`])

/** The number keys follow the row of apps, so an app that is switched off leaves no gap. */
const NOTES_DIGIT = TODO_ON ? 4 : 3
const PLAN_DIGIT = NOTES_ON ? NOTES_DIGIT + 1 : NOTES_DIGIT

const DEFINITIONS = {
  "general.search": { group: "general", keys: ["mod+k"] },
  "general.settings": { group: "general", keys: ["mod+,"] },
  "general.sidebar": { group: "general", keys: ["mod+b"] },
  "general.submit": { group: "general", keys: ["mod+enter"] },
  "general.app.evi": { group: "general", keys: appKeys(1) },
  "general.app.mail": { group: "general", keys: appKeys(2) },
  "general.app.todo": { group: "general", keys: appKeys(3) },
  "general.app.notes": { group: "general", keys: appKeys(NOTES_DIGIT) },
  "general.app.plan": { group: "general", keys: appKeys(PLAN_DIGIT) },
  "general.app.passwords": { group: "general", keys: appKeys(PLAN_DIGIT + 1) },

  "evi.new": { group: "evi", keys: ["c"] },

  "mail.compose": { group: "mail", keys: ["c"] },
  "mail.search": { group: "mail", keys: ["/"] },
  "mail.shortcuts": { group: "mail", keys: ["?"] },
  "mail.next": { group: "mail", keys: ["j"] },
  "mail.previous": { group: "mail", keys: ["k"] },
  "mail.select": { group: "mail", keys: ["x"] },
  "mail.selectHovered": { group: "mail", keys: ["space"] },
  "mail.selectRange": { group: "mail", keys: ["shift+space"] },
  "mail.selectAll": { group: "mail", keys: ["mod+a"] },
  "mail.reply": { group: "mail", keys: ["r"] },
  "mail.replyAll": { group: "mail", keys: ["a"] },
  "mail.forward": { group: "mail", keys: ["f"] },
  "mail.archive": { group: "mail", keys: ["e"] },
  "mail.trash": { group: "mail", keys: ["#"] },
  "mail.inbox": { group: "mail", keys: ["i"] },
  "mail.spam": { group: "mail", keys: ["!"] },
  "mail.star": { group: "mail", keys: ["s"] },
  "mail.snooze": { group: "mail", keys: ["b"] },
  "mail.unread": { group: "mail", keys: ["u"] },
  "mail.pin": { group: "mail", keys: ["p"] },
  "mail.task": { group: "mail", keys: ["t"] },
  "mail.aiWrite": { group: "mail", keys: ["mod+j"] },

  "todo.new": { group: "todo", keys: ["c"] },
  "todo.status": { group: "todo", keys: ["s"] },
  "todo.priority": { group: "todo", keys: ["p"] },
  "todo.assignees": { group: "todo", keys: ["a"] },
  "todo.project": { group: "todo", keys: ["shift+p"] },

  "notes.new": { group: "notes", keys: ["c"] },

  "plan.new": { group: "plan", keys: ["c", "n"] },
  "plan.today": { group: "plan", keys: ["t"] },
  "plan.day": { group: "plan", keys: ["d"] },
  "plan.week": { group: "plan", keys: ["w"] },
  "plan.month": { group: "plan", keys: ["m"] },
  "plan.previous": { group: "plan", keys: ["arrowleft", "k", "p"] },
  "plan.next": { group: "plan", keys: ["arrowright", "j"] },
} satisfies Record<string, Definition>

export type ShortcutId = keyof typeof DEFINITIONS
/** The keys of each action: none, one or several. */
export type ShortcutBindings = Record<ShortcutId, string[]>

const IDS = Object.keys(DEFINITIONS) as ShortcutId[]
/** Without the shortcuts of apps that are switched off: not in the settings, and its keys are free to give away. */
const LISTED = IDS.filter((id) => {
  if (id === "general.app.passwords") return VAULT_ON
  if (id === "general.app.todo" || id === "mail.task" || id.startsWith("todo.")) return TODO_ON
  if (id === "general.app.notes" || id.startsWith("notes.")) return NOTES_ON
  return true
})
const definition = (id: ShortcutId): Definition => DEFINITIONS[id]

export const shortcutsIn = (group: ShortcutGroup) => LISTED.filter((id) => definition(id).group === group)
export const SHORTCUT_GROUPS = (["general", "evi", "mail", "todo", "notes", "plan"] satisfies ShortcutGroup[]).filter(
  (group) => shortcutsIn(group).length > 0
)
export const defaultShortcut = (id: ShortcutId) => definition(id).keys

/* The combination of a key press. */

type KeyEvent = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "AltGraph", "Shift", "CapsLock", "Dead", "Process", "Unidentified"])

/** The combination a key press makes, or null while only modifiers are down. */
export function comboOf(event: KeyEvent): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null
  const mod = event.metaKey || event.ctrlKey
  // With Alt held the key itself is a symbol (⌥1 types "¡"), and with ⌘⇧ a digit is
  // its symbol; the code still names the key that was pressed.
  const physical = /^(?:Key([A-Z])|Digit(\d))$/.exec(event.code ?? "")
  const fromCode = physical && (event.altKey || (mod && event.shiftKey && physical[2] !== undefined))
  const name = fromCode
    ? (physical[1] ?? physical[2]!).toLowerCase()
    : event.key === " "
      ? "space"
      : event.key.toLowerCase()
  // Shift is part of what makes "#" or "?"; it counts for letters and named keys only.
  const shift =
    event.shiftKey && (fromCode || name.length > 1 || event.key.toLowerCase() !== event.key.toUpperCase())
  return [mod && "mod", event.altKey && "alt", shift && "shift", name].filter(Boolean).join("+")
}

function parts(combo: string) {
  // "mod++" is ⌘ with the plus key.
  const plus = combo.endsWith("+")
  const list = (plus ? combo.slice(0, -1) : combo).split("+").filter(Boolean)
  const key = plus ? "+" : (list.pop() ?? "")
  return { mods: list, key }
}

/** Without ⌘/Ctrl or Alt a key is also something to type: such shortcuts wait while a field has focus. */
const isPlain = (combo: string) => {
  const { mods } = parts(combo)
  return !mods.includes("mod") && !mods.includes("alt")
}

/** True while the person is typing, so plain keys stay with the field. */
export function isTypingTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    !!target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")
  )
}

/** Keys that keep their meaning everywhere: they can't be given to an action. */
const RESERVED = new Set(["escape", "enter", "tab", "backspace", "delete"])
export const isReservedCombo = (combo: string) => RESERVED.has(combo)

/* The chosen keys, on this device. */

const STORAGE_KEY = "even.shortcuts"
/** Sent in this window when a shortcut changes: every app in it follows. */
const CHANGE_EVENT = "even:shortcuts"

/** As many keys as one action can have. */
export const MAX_SHORTCUT_KEYS = 4

const DEFAULTS = Object.fromEntries(IDS.map((id) => [id, definition(id).keys])) as ShortcutBindings

let cache: { raw: string | null; bindings: ShortcutBindings } = { raw: null, bindings: DEFAULTS }

function stored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

function overridesOf(raw: string | null): Partial<Record<ShortcutId, string[]>> {
  if (!raw) return {}
  try {
    const value: unknown = JSON.parse(raw)
    return value && typeof value === "object" ? (value as Partial<Record<ShortcutId, string[]>>) : {}
  } catch {
    return {}
  }
}

/** The keys in use: the defaults, with the person's own on top. */
export function shortcutBindings(): ShortcutBindings {
  const raw = stored()
  if (raw === cache.raw) return cache.bindings
  const overrides = overridesOf(raw)
  const bindings = { ...DEFAULTS }
  for (const id of IDS) {
    const own = overrides[id]
    if (!Array.isArray(own)) continue
    bindings[id] = own.filter((key): key is string => typeof key === "string" && key !== "").slice(0, MAX_SHORTCUT_KEYS)
  }
  cache = { raw, bindings }
  return bindings
}

function save(overrides: Partial<Record<ShortcutId, string[]>>) {
  try {
    if (Object.keys(overrides).length) localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // No storage: the defaults stay.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT))
}

const sameKeys = (a: string[], b: string[]) => a.length === b.length && a.every((key, index) => key === b[index])

/**
 * Gives an action another key in place of its key at `slot`, or one more when `slot`
 * is past its last; an empty string takes the key at `slot` away.
 */
export function setShortcut(id: ShortcutId, slot: number, combo: string) {
  const overrides = overridesOf(stored())
  const keys = [...shortcutBindings()[id]]
  if (combo) keys[Math.min(slot, keys.length)] = combo
  else keys.splice(slot, 1)
  if (sameKeys(keys, definition(id).keys)) delete overrides[id]
  else overrides[id] = keys
  save(overrides)
}

export function resetShortcut(id: ShortcutId) {
  const overrides = overridesOf(stored())
  delete overrides[id]
  save(overrides)
}

export const resetAllShortcuts = () => save({})

export const isShortcutChanged = (id: ShortcutId, bindings = shortcutBindings()) =>
  !sameKeys(bindings[id], definition(id).keys)

/**
 * The action that already has this combination where `id` would use it: general
 * shortcuts work in every app, an app's own only beside the general ones.
 */
export function shortcutConflict(id: ShortcutId, combo: string, bindings = shortcutBindings()): ShortcutId | null {
  const group = definition(id).group
  return (
    LISTED.find((other) => {
      if (other === id || !bindings[other].includes(combo)) return false
      const theirs = definition(other).group
      return group === "general" || theirs === "general" || theirs === group
    }) ?? null
  )
}

/* Reading a key press. */

/**
 * Which of these actions a key press means, if any. Plain keys (no ⌘/Ctrl or Alt)
 * mean nothing while a field has focus: there they are typed.
 */
export function shortcutOf<T extends ShortcutId>(
  event: KeyEvent & { target: EventTarget | null },
  ids: readonly T[]
): T | undefined {
  const combo = comboOf(event)
  if (!combo) return undefined
  if (isPlain(combo) && isTypingTarget(event.target)) return undefined
  const bindings = shortcutBindings()
  return ids.find((id) => bindings[id].includes(combo))
}

export const isShortcut = (event: KeyEvent & { target: EventTarget | null }, id: ShortcutId) =>
  shortcutOf(event, [id]) === id

/* Showing a combination. */

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)

const KEY_NAMES: Record<string, string> = {
  enter: "↵",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
  escape: "Esc",
  backspace: "⌫",
  delete: "Del",
  tab: "Tab",
  pageup: "PgUp",
  pagedown: "PgDn",
}
const SPACE = { en: "Space", nl: "Spatie" }
const MOD_NAMES: Record<string, string> = isMac
  ? { mod: "⌘", alt: "⌥", shift: "⇧" }
  : { mod: "Ctrl", alt: "Alt", shift: "Shift" }

export type ShortcutLanguage = keyof typeof SPACE

/** The keys of a combination as they are printed on a keyboard: ["⌘", "K"]. */
export function shortcutKeys(combo: string, language: string = "en"): string[] {
  const { mods, key } = parts(combo)
  const name =
    key === "space"
      ? (SPACE[language as ShortcutLanguage] ?? SPACE.en)
      : (KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1)))
  return [...mods.map((mod) => MOD_NAMES[mod] ?? mod), name]
}

/** A combination in one piece: "⌘K" on a Mac, "Ctrl+K" elsewhere. */
export const formatShortcut = (combo: string, language?: string) =>
  shortcutKeys(combo, language).join(isMac ? "" : "+")

const ARIA_KEYS: Record<string, string> = { ",": "Comma", space: "Space", "+": "Plus" }

/** For `aria-keyshortcuts`: every key of the action, ⌘ and Ctrl both named. */
function ariaOf(combos: string[]) {
  const list = combos.filter(Boolean).flatMap((combo) => {
    const { mods, key } = parts(combo)
    const name = ARIA_KEYS[key] ?? (key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1))
    const rest = mods.filter((mod) => mod !== "mod").map((mod) => mod.charAt(0).toUpperCase() + mod.slice(1))
    const tail = [...rest, name].join("+")
    return mods.includes("mod") ? [`Meta+${tail}`, `Control+${tail}`] : [tail]
  })
  return list.length ? list.join(" ") : undefined
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE_EVENT, onChange)
  window.addEventListener("storage", onChange)
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange)
    window.removeEventListener("storage", onChange)
  }
}

/** The keys in use, following changes. */
export const useShortcutBindings = () => React.useSyncExternalStore(subscribe, shortcutBindings, () => DEFAULTS)

/** The first key of an action, to show beside its control; undefined when it has none. */
export function useShortcutHint(id: ShortcutId, language?: string) {
  const combo = useShortcutBindings()[id].find(Boolean)
  return combo ? formatShortcut(combo, language) : undefined
}

/** The same for several actions at once, such as a toolbar's. */
export function useShortcutHints(language?: string) {
  const bindings = useShortcutBindings()
  return React.useCallback(
    (id: ShortcutId) => {
      const combo = bindings[id].find(Boolean)
      return combo ? formatShortcut(combo, language) : undefined
    },
    [bindings, language]
  )
}

/** The value of `aria-keyshortcuts` for an action. */
export const useShortcutAria = (id: ShortcutId) => ariaOf(useShortcutBindings()[id])

/* The words: one list for every app, so the settings name each action once. */

type Words = { groups: Record<ShortcutGroup, string>; actions: Record<ShortcutId, string> }

export const SHORTCUT_WORDS: Record<ShortcutLanguage, Words> = {
  en: {
    groups: { general: "General", evi: "Evi", mail: "Mail", todo: "Tasks", notes: "Notes", plan: "Calendar" },
    actions: {
      "general.search": "Search",
      "general.settings": "Open settings",
      "general.sidebar": "Collapse or expand the sidebar",
      "general.submit": "Send or save what you are writing",
      "general.app.evi": "Go to Evi",
      "general.app.mail": "Go to Mail",
      "general.app.todo": "Go to Tasks",
      "general.app.notes": "Go to Notes",
      "general.app.plan": "Go to Calendar",
      "general.app.passwords": "Go to Passwords",
      "evi.new": "New conversation",
      "mail.compose": "New message",
      "mail.search": "Search",
      "mail.shortcuts": "Show all shortcuts",
      "mail.next": "Next conversation",
      "mail.previous": "Previous conversation",
      "mail.select": "Select the open conversation",
      "mail.selectHovered": "Select the conversation under the pointer",
      "mail.selectRange": "Select a range",
      "mail.selectAll": "Select all",
      "mail.reply": "Reply",
      "mail.replyAll": "Reply all",
      "mail.forward": "Forward",
      "mail.archive": "Archive",
      "mail.trash": "Move to trash",
      "mail.inbox": "Move back to the inbox",
      "mail.spam": "Report spam",
      "mail.star": "Star or unstar",
      "mail.snooze": "Snooze, or stop snoozing",
      "mail.unread": "Mark as unread",
      "mail.pin": "Pin or unpin",
      "mail.task": "Make a task in Even doen",
      "mail.aiWrite": "Write with Evi",
      "todo.new": "New list or task",
      "todo.status": "Change the status",
      "todo.priority": "Change the priority",
      "todo.assignees": "Change who it is assigned to",
      "todo.project": "Change the project",
      "notes.new": "New note",
      "plan.new": "New event",
      "plan.today": "Go to today",
      "plan.day": "Show a day",
      "plan.week": "Show a week",
      "plan.month": "Show a month",
      "plan.previous": "Previous day, week or month",
      "plan.next": "Next day, week or month",
    },
  },
  nl: {
    groups: { general: "Algemeen", evi: "Evi", mail: "Mail", todo: "Taken", notes: "Notities", plan: "Agenda" },
    actions: {
      "general.search": "Zoeken",
      "general.settings": "Instellingen openen",
      "general.sidebar": "Sidebar in- of uitklappen",
      "general.submit": "Versturen of opslaan wat je schrijft",
      "general.app.evi": "Naar Evi",
      "general.app.mail": "Naar Mail",
      "general.app.todo": "Naar Taken",
      "general.app.notes": "Naar Notities",
      "general.app.plan": "Naar Agenda",
      "general.app.passwords": "Naar Kluis",
      "evi.new": "Nieuw gesprek",
      "mail.compose": "Nieuw bericht",
      "mail.search": "Zoeken",
      "mail.shortcuts": "Alle sneltoetsen tonen",
      "mail.next": "Volgend gesprek",
      "mail.previous": "Vorig gesprek",
      "mail.select": "Open gesprek selecteren",
      "mail.selectHovered": "Gesprek onder de muis selecteren",
      "mail.selectRange": "Reeks selecteren",
      "mail.selectAll": "Alles selecteren",
      "mail.reply": "Beantwoorden",
      "mail.replyAll": "Allen beantwoorden",
      "mail.forward": "Doorsturen",
      "mail.archive": "Archiveren",
      "mail.trash": "Naar prullenbak",
      "mail.inbox": "Terug naar inbox",
      "mail.spam": "Spam melden",
      "mail.star": "Ster aan of uit",
      "mail.snooze": "Snoozen, of niet meer snoozen",
      "mail.unread": "Markeren als ongelezen",
      "mail.pin": "Vastpinnen of losmaken",
      "mail.task": "Taak maken in Even doen",
      "mail.aiWrite": "Schrijven met Evi",
      "todo.new": "Nieuwe lijst of taak",
      "todo.status": "Status wijzigen",
      "todo.priority": "Prioriteit wijzigen",
      "todo.assignees": "Toewijzing wijzigen",
      "todo.project": "Project wijzigen",
      "notes.new": "Nieuwe notitie",
      "plan.new": "Nieuwe afspraak",
      "plan.today": "Naar vandaag",
      "plan.day": "Dag tonen",
      "plan.week": "Week tonen",
      "plan.month": "Maand tonen",
      "plan.previous": "Vorige dag, week of maand",
      "plan.next": "Volgende dag, week of maand",
    },
  },
}

export const shortcutWords = (language: string): Words =>
  SHORTCUT_WORDS[language as ShortcutLanguage] ?? SHORTCUT_WORDS.en
