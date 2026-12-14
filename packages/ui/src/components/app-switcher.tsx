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
  /** Apps still to come, and "Coming soon" in the app's language. */
  upcoming?: UpcomingApp[]
  soonLabel?: string
}

/** An app still to come: shown in the sidebar's row behind one button, as "Coming soon". */
export type UpcomingApp = {
  id: string
  name: string
  /** One line on what it will do: "Your files, everywhere". */
  description: string
  icon: IconSvgElement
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
