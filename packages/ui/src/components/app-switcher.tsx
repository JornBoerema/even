import { createContext, useContext } from "react"
import type { IconSvgElement } from "@hugeicons/react"

export type SwitchableApp = {
  id: string
  name: string
  /** The short name beside the icon in the sidebar's row of apps: "Mail". */
  label?: string
  icon: IconSvgElement
  shortcut: string
}

type AppSwitcherState = {
  apps: SwitchableApp[]
  active: string
  /** The app that was in front before this one, and when (performance.now()) it gave way: the sidebar's row animates from it. */
  previous?: string | null
  switchedAt?: number
  onSelect: (id: string) => void
  /**
   * On the web each app has a path of its own ("/mail", "/todo"), and the app in
   * front owns the browser's address. The desktop app has no address and leaves this out.
   */
  paths?: Record<string, string>
  /**
   * Opens a place in another app: `open("todo", "/?list=…")` brings Even doen to the
   * front at that list. The app's router follows `request` (see EmbedRouter).
   */
  open?: (app: string, to: string) => void
  /** The last place asked for with `open`; `n` counts, so asking twice for the same place still goes there. */
  request?: AppRequest | null
  /**
   * The apps the person keeps in the sidebar's row; the others open from the app
   * launcher. Left out, the row has every app. The open app shows in the row either way.
   */
  pinned?: string[]
}

/** How many apps the sidebar's row holds: four icons and the open app with its name. */
export const MAX_PINNED = 5

/**
 * The apps in the sidebar's row, in their own order: the pinned ones, and the open app
 * if it is not among them, in place of the last pinned one when the row is full.
 */
export function appsInRow<T extends { id: string }>(
  apps: T[],
  pinned: string[] | undefined,
  active: string
): T[] {
  if (!pinned) return apps
  let row = apps.filter((app) => pinned.includes(app.id)).slice(0, MAX_PINNED)
  if (!row.some((app) => app.id === active)) {
    if (row.length >= MAX_PINNED) row = row.slice(0, MAX_PINNED - 1)
    const ids = new Set([...row.map((app) => app.id), active])
    row = apps.filter((app) => ids.has(app.id))
  }
  return row
}

export type AppRequest = { app: string; to: string; n: number }

const AppSwitcherContext = createContext<AppSwitcherState | null>(null)

/** Set by the Even shell (the desktop app, and app.jornboerema.nl), which holds several apps in one window. */
export const AppSwitcherProvider = AppSwitcherContext.Provider

/**
 * Inside the Even shell, on the desktop and on the web, where the rail's settings button opens one window
 * with every app's settings, and signing out happens on the account page.
 */
export const useInDesktop = () => useContext(AppSwitcherContext) !== null

/** The desktop app's apps and how to switch between them; null on the web. */
export const useAppSwitcher = () => useContext(AppSwitcherContext)
