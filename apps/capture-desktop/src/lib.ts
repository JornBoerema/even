import { convertFileSrc, invoke } from "@tauri-apps/api/core"
import { join } from "@tauri-apps/api/path"
import { save } from "@tauri-apps/plugin-dialog"

export type CaptureInfo = { width: number; height: number; scaleFactor: number }

export type AfterCapture = "editor" | "copy" | "save"

export type Shortcuts = { fullscreen: string; area: string; window: string }

/** Mirrors `settings::Settings` in Rust (plus what lives outside its file). */
export type Settings = {
  shortcuts: Shortcuts
  afterCapture: AfterCapture
  saveFolder: string | null
  askWhereToSave: boolean
  keepHistory: boolean
  launchAtLogin: boolean
  /** Where screenshots actually go (the Desktop when no folder is chosen). */
  saveFolderPath: string
  /** Shortcuts that could not be registered, as "taken:<shortcut>" and the like. */
  shortcutErrors: Partial<Record<keyof Shortcuts, string>>
}

/** URL of a capture, served by the Rust `capture://` protocol. */
export const captureUrl = (id: string) => convertFileSrc(id, "capture")

/** Mirrors `history::Entry` in Rust. Times in milliseconds since the epoch. */
export type HistoryEntry = {
  id: string
  createdAt: number
  updatedAt: number
  width: number
  height: number
  scaleFactor: number
}

/** Thumbnail of a history entry; `updatedAt` refreshes it after an edit. */
export const thumbnailUrl = (entry: HistoryEntry) => `${convertFileSrc(`thumb/${entry.id}`, "capture")}?v=${entry.updatedAt}`

/** Fired by Rust whenever the history changes. */
export const HISTORY_CHANGED = "history-changed"

type SaveTarget = { path: string; automatic: boolean }

export const commands = {
  info: (id: string) => invoke<CaptureInfo>("capture_info", { id }),
  copy: (id: string) => invoke<void>("copy_capture", { id }),
  save: (id: string, target: SaveTarget) => invoke<string>("save_capture", { id, ...target }),
  openScreenRecordingSettings: () => invoke<void>("open_screen_recording_settings"),
  settings: () => invoke<Settings>("get_settings"),
  updateSettings: ({ launchAtLogin: _, saveFolderPath: __, shortcutErrors: ___, ...settings }: Settings) =>
    invoke<Settings>("update_settings", { settings }),
  setLaunchAtLogin: (enabled: boolean) => invoke<boolean>("set_launch_at_login", { enabled }),
  setLanguage: (language: string) => invoke<void>("set_language", { language }),
  suspendShortcuts: () => invoke<void>("suspend_shortcuts"),
  resumeShortcuts: () => invoke<void>("resume_shortcuts"),
  openSettings: () => invoke<void>("open_settings"),
  editPreview: (id: string, historyId: string | null) => invoke<void>("edit_preview", { id, historyId }),
  revealFile: (path: string) => invoke<void>("reveal_file", { path }),
  updateStatus: () => invoke<{ current: string; ready: string | null }>("update_status"),
  checkForUpdate: () => invoke<string | null>("check_for_update"),
  installUpdate: () => invoke<void>("install_update"),
  history: () => invoke<HistoryEntry[]>("history_list"),
  openHistoryEntry: (id: string) => invoke<void>("history_open", { id }),
  copyHistoryEntry: (id: string) => invoke<void>("history_copy", { id }),
  saveHistoryEntry: (id: string, target: SaveTarget) => invoke<string>("history_save", { id, ...target }),
  deleteHistoryEntry: (id: string) => invoke<void>("history_delete", { id }),
  clearHistory: () => invoke<void>("history_clear"),
  openHistory: () => invoke<void>("open_history"),
}

/**
 * Where to save a screenshot: asks (starting in the save folder) or, when the
 * settings say so, straight into the save folder. Null when cancelled.
 */
export async function chooseSavePath(fileName: string): Promise<SaveTarget | null> {
  const settings = await commands.settings()
  const inFolder = await join(settings.saveFolderPath, fileName)
  if (!settings.askWhereToSave) return { path: inFolder, automatic: true }
  const path = await save({ defaultPath: inFolder, filters: [{ name: "PNG", extensions: ["png"] }] })
  return path ? { path, automatic: false } : null
}

export const isMac = navigator.userAgent.includes("Mac")

const MAC_SYMBOLS: Record<string, string> = { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Cmd: "⌘", Super: "⌘" }

/** "Alt+Shift+1" → "⌥⇧1" on macOS, unchanged elsewhere. */
export function formatShortcut(shortcut: string) {
  if (!isMac) return shortcut
  const parts = shortcut.split("+")
  const key = parts.pop() ?? ""
  const order = ["Ctrl", "Alt", "Shift", "Cmd", "Super"]
  const modifiers = parts.sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((m) => MAC_SYMBOLS[m] ?? m)
  return modifiers.join("") + (key === "Space" ? "Space" : key)
}

const ARROWS: Record<string, string> = { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right" }

/**
 * A pressed key combination in Tauri's accelerator notation, or null while it
 * is incomplete (only modifiers) or not usable as a global shortcut.
 */
export function shortcutFromEvent(event: KeyboardEvent): string | null {
  const { code } = event
  const key = /^Key[A-Z]$/.test(code)
    ? code.slice(3)
    : /^Digit\d$/.test(code)
      ? code.slice(5)
      : /^F\d{1,2}$/.test(code)
        ? code
        : code === "Space"
          ? "Space"
          : ARROWS[code]
  if (!key) return null
  const modifiers = [
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && (isMac ? "Cmd" : "Super"),
  ].filter(Boolean) as string[]
  // Function keys may stand alone; anything else needs a modifier.
  if (!modifiers.length && !/^F\d/.test(key)) return null
  return [...modifiers, key].join("+")
}

/** "2026-10-30 at 19.45.12", safe for file names on macOS and Windows. */
export function timestamp(date = new Date()) {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}`
}
