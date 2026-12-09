import { Activity, useEffect, useRef, useState } from "react"
import {
  BubbleChatIcon,
  Calendar03Icon,
  CheckmarkSquare02Icon,
  ComputerIcon,
  DashboardSquare01Icon,
  Mail01Icon,
  Note01Icon,
  Settings01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { MailEmbed } from "@even/mail-web/embed"
import {
  DashboardEmbed,
  OrganizationPicker,
  TodoEmbed,
  TodoOrganizations,
  TodoSettingsNav,
} from "@even/todo-web/embed"
import { NotesEmbed } from "@even/notes-web/embed"
import { PlanEmbed } from "@even/plan-web/embed"
import {
  AppSwitcherProvider,
  type AppRequest,
  type SwitchableApp,
} from "@even/ui/components/app-switcher"
import {
  DesktopSettingsProvider,
  useDesktopSettings,
} from "@even/ui/components/desktop-settings"
import { useCurrentLanguage } from "@even/i18n/react"
import {
  DesktopProvider,
  UpdateRow,
  type DesktopApp,
} from "@even/ui/components/desktop-app"
import { DESKTOP_DOWNLOAD_URL } from "@even/ui/components/desktop-download"
import {
  ShellSidebarFoot,
  ShellSidebarHead,
  ShellSidebarProvider,
} from "@even/ui/components/shell-sidebar"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@even/ui/components/tooltip"
import { cn } from "@even/ui/lib/utils"
import { AppRail } from "./rail"

export type AppId = "dashboard" | "mail" | "todo" | "notes" | "plan"

const isMac = navigator.userAgent.includes("Mac")

type Texts = (typeof TEXTS)["en"]

/** In the order of the sidebar's row; the number keys follow it. */
const APP_LIST: {
  id: Exclude<AppId, "dashboard">
  name: string
  icon: IconSvgElement
}[] = [
  { id: "mail", name: "Even mailen", icon: Mail01Icon },
  { id: "todo", name: "Even doen", icon: CheckmarkSquare02Icon },
  { id: "notes", name: "Even noteren", icon: Note01Icon },
  { id: "plan", name: "Even plannen", icon: Calendar03Icon },
]
/** Shown greyed out, on the dashboard's sidebar and the narrow rail, until they join APP_LIST. */
const UPCOMING = [
  { id: "chat", name: "Even chatten", icon: BubbleChatIcon },
]

/** On the web each app lives under its own path, which the browser's address shows. */
export const APP_PATHS: Record<AppId, string> = {
  dashboard: "/dashboard",
  mail: "/mail",
  todo: "/todo",
  notes: "/notes",
  plan: "/plan",
}

const APP_KEY = "even.desktop.app"

/** The shell's own words; the settings pages come from the apps, in their language. */
const TEXTS = {
  en: {
    title: "Settings",
    description: "All your settings in one place.",
    search: "Search",
    noResults: "No settings found.",
    close: "Close",
    soon: "Coming soon",
    dashboard: "Dashboard",
    home: "Home",
    apps: "Apps",
    download: "Even for desktop",
    labels: { mail: "Mail", todo: "Tasks", notes: "Notes", plan: "Calendar" },
  },
  nl: {
    title: "Instellingen",
    description: "Al je instellingen op één plek.",
    search: "Zoeken",
    noResults: "Geen instellingen gevonden.",
    close: "Sluiten",
    soon: "Binnenkort",
    dashboard: "Dashboard",
    home: "Home",
    apps: "Apps",
    download: "Even voor desktop",
    labels: { mail: "Mail", todo: "Taken", notes: "Notities", plan: "Agenda" },
  },
}

const isAppId = (value: unknown): value is AppId =>
  value === "dashboard" || APP_LIST.some((app) => app.id === value)

/** The app the browser's address names: "/todo?list=…" is Even doen. */
function appInAddress(): AppId | null {
  const first = window.location.pathname.split("/")[1]
  return isAppId(first) ? first : null
}

function storedApp(): AppId {
  try {
    const stored = localStorage.getItem(APP_KEY)
    if (isAppId(stored)) return stored
  } catch {
    // No storage: start with the first app.
  }
  return APP_LIST[0].id
}

/** The app to start in. On the web the address decides, and a bare address gets the app's path. */
function firstApp(web: boolean): AppId {
  if (!web) return storedApp()
  const named = appInAddress()
  if (named) return named
  const app = storedApp()
  window.history.replaceState(
    window.history.state,
    "",
    APP_PATHS[app] + window.location.search
  )
  return app
}

/**
 * Every Even app in one window. Each app's sidebar opens with the same head (the
 * Even brand, and the apps in a row to switch between them) and ends with the same
 * foot (the organization, the settings); one settings window holds every app's
 * pages. A narrow window, where some apps drop their sidebar, has the rail instead.
 * The desktop app passes `desktop` (its version and updates); the web passes `web`,
 * which gives each app its path in the browser's address.
 */
export function EvenShell({
  desktop = null,
  web = false,
}: {
  desktop?: DesktopApp | null
  web?: boolean
}) {
  const language = useCurrentLanguage()
  const texts = TEXTS[language] ?? TEXTS.en
  const [active, setActive] = useState(() => firstApp(web))
  // An app mounts the first time it is opened and then stays, hidden, so it
  // keeps its place; while hidden its effects (shortcuts, live updates) stop.
  const [opened, setOpened] = useState<AppId[]>(() => [active, "mail"])
  // The settings hold every app's pages, so while they are open every app runs.
  const [settingsOpen, setSettingsOpen] = useState(false)
  const openSettingsWindow = (open: boolean) => {
    // Added to what is open, not instead: the dashboard (no settings of its own) stays.
    if (open)
      setOpened((current) => [
        ...new Set([...current, ...APP_LIST.map((app) => app.id)]),
      ])
    setSettingsOpen(open)
  }

  const shortcut = (index: number) =>
    isMac ? `⌘${index + 1}` : `Ctrl+${index + 1}`
  const apps: (SwitchableApp & { id: AppId })[] = APP_LIST.map(
    (app, index) => ({
      ...app,
      label: texts.labels[app.id],
      shortcut: shortcut(index),
    })
  )
  const home: SwitchableApp = {
    id: "dashboard",
    name: texts.dashboard,
    label: texts.home,
    icon: DashboardSquare01Icon,
    shortcut: "",
  }

  // The app that gave way and when, for the move in the sidebar's row of apps.
  const [moved, setMoved] = useState<{ from: AppId | null; at: number }>({
    from: null,
    at: 0,
  })
  const inFront = useRef(active)
  inFront.current = active

  const select = (app: string) => {
    if (!isAppId(app)) return
    if (app !== inFront.current)
      setMoved({ from: inFront.current, at: performance.now() })
    setActive(app)
    setOpened((current) =>
      current.includes(app) ? current : [...current, app]
    )
    try {
      localStorage.setItem(APP_KEY, app)
    } catch {
      // Starts with the first app next time.
    }
  }

  // A place in another app, asked for from the dashboard: its router goes there.
  const [request, setRequest] = useState<AppRequest | null>(null)
  const open = (app: string, to: string) => {
    if (!isAppId(app)) return
    setRequest((last) => ({ app, to, n: (last?.n ?? 0) + 1 }))
    select(app)
  }

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.repeat || event.shiftKey) return
      // ⌘1 and Ctrl+1 everywhere. A browser may keep those for its own tabs, so on the web
      // Alt+1 does the same.
      const command = (event.metaKey || event.ctrlKey) && !event.altKey
      const alt = web && event.altKey && !event.metaKey && !event.ctrlKey
      if (!command && !alt) return
      // With Alt held the key itself is a symbol; the code still names the digit.
      const app = APP_LIST[Number(event.code.replace("Digit", "")) - 1]
      if (!app) return
      event.preventDefault()
      select(app.id)
    }
    document.addEventListener("keydown", keydown)
    return () => document.removeEventListener("keydown", keydown)
  }, [web])

  // Back and Forward across apps: the address says which one is in front.
  useEffect(() => {
    if (!web) return
    const follow = () => {
      const app = appInAddress()
      if (app) select(app)
    }
    window.addEventListener("popstate", follow)
    return () => window.removeEventListener("popstate", follow)
  }, [web])

  const running = (app: AppId) => active === app || settingsOpen

  return (
    <DesktopProvider value={desktop}>
      <AppSwitcherProvider
        value={{
          apps,
          home,
          active,
          previous: moved.from,
          switchedAt: moved.at,
          onSelect: select,
          paths: web ? APP_PATHS : undefined,
          open,
          request,
        }}
      >
        <DesktopSettingsProvider
          apps={apps}
          open={settingsOpen}
          onOpenChange={openSettingsWindow}
          labels={texts}
        >
          {/* Even doen's pages are in the settings from the start, not only once it runs. */}
          <TodoSettingsNav />
          <TodoOrganizations>
            <TooltipProvider delayDuration={300} skipDelayDuration={400}>
              <ShellSidebarProvider
                foot={<SidebarFoot active={active} texts={texts} web={web} />}
              >
                <div
                  className={cn(
                    "desktop-app",
                    !web && isMac && "mac",
                    web && "is-web"
                  )}
                >
                  <Rail
                    apps={apps}
                    home={home}
                    active={active}
                    onSelect={select}
                    texts={texts}
                    web={web}
                  />
                  <div className="desktop-stage">
                    {opened.includes("dashboard") && (
                      <div className="desktop-pane" hidden={active !== "dashboard"}>
                        <Activity
                          mode={active === "dashboard" ? "visible" : "hidden"}
                        >
                          <div className="workspace-shell dashboard-shell">
                            <DashboardSidebar
                              apps={apps}
                              onSelect={select}
                              texts={texts}
                            />
                            <DashboardEmbed />
                          </div>
                        </Activity>
                      </div>
                    )}
                    {/* Mail stays mounted from the start, so new mail notifies from any app. */}
                    <div className="desktop-pane" hidden={active !== "mail"}>
                      <MailEmbed active={running("mail")} />
                    </div>
                    {opened.includes("todo") && (
                      <div className="desktop-pane" hidden={active !== "todo"}>
                        <Activity mode={running("todo") ? "visible" : "hidden"}>
                          <TodoEmbed />
                        </Activity>
                      </div>
                    )}
                    {opened.includes("notes") && (
                      <div className="desktop-pane" hidden={active !== "notes"}>
                        <Activity mode={running("notes") ? "visible" : "hidden"}>
                          <NotesEmbed />
                        </Activity>
                      </div>
                    )}
                    {opened.includes("plan") && (
                      <div className="desktop-pane" hidden={active !== "plan"}>
                        <Activity mode={running("plan") ? "visible" : "hidden"}>
                          <PlanEmbed />
                        </Activity>
                      </div>
                    )}
                  </div>
                </div>
              </ShellSidebarProvider>
            </TooltipProvider>
          </TodoOrganizations>
        </DesktopSettingsProvider>
      </AppSwitcherProvider>
    </DesktopProvider>
  )
}

/** The settings of the app in front. The dashboard has none of its own: the window opens at the account. */
const useSettings = (active: AppId) =>
  useDesktopSettings(active === "dashboard" ? "mail" : active)

/** The rail of a narrow window; its settings button opens the window at its first page, the account. */
function Rail({
  apps,
  home,
  active,
  onSelect,
  texts,
  web,
}: {
  apps: (SwitchableApp & { id: AppId })[]
  home: SwitchableApp
  active: AppId
  onSelect: (app: string) => void
  texts: Texts
  web: boolean
}) {
  const settings = useSettings(active)
  // ⌘, opens Even's settings, not the browser's. Mail has its own ⌘,; for the
  // other apps and the dashboard the shell catches it. Here, not in the sidebar's
  // foot: the rail is there once, the foot in every app.
  useEffect(() => {
    if (active === "mail") return
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "," || !(event.metaKey || event.ctrlKey)) return
      if (event.altKey || event.shiftKey || event.repeat) return
      event.preventDefault()
      settings?.open()
    }
    window.addEventListener("keydown", keydown)
    return () => window.removeEventListener("keydown", keydown)
  }, [active, settings])
  return (
    <AppRail
      organization={<OrganizationPicker />}
      home={home}
      apps={apps}
      upcoming={UPCOMING}
      active={active}
      onSelect={onSelect}
      settingsLabel={texts.title}
      onSettings={() => settings?.open()}
      soonLabel={texts.soon}
      foot={
        web && (
          <DownloadLink
            label={texts.download}
            className="app-rail-button app-rail-download"
            side="right"
          />
        )
      }
    />
  )
}

/** The desktop app, for those who are here in a browser. */
function DownloadLink({
  label,
  className,
  side,
}: {
  label: string
  className: string
  side: "top" | "right"
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          className={className}
          href={DESKTOP_DOWNLOAD_URL}
          target="_blank"
          rel="noopener"
          aria-label={label}
        >
          <HugeiconsIcon
            icon={ComputerIcon}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </a>
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={side === "right" ? 10 : 6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * The foot of every app's sidebar: "restart to update" once a new version is
 * ready, then the organization the apps show, the desktop app (on the web) and
 * the settings.
 */
function SidebarFoot({
  active,
  texts,
  web,
}: {
  active: AppId
  texts: Texts
  web: boolean
}) {
  const settings = useSettings(active)
  return (
    <>
      <UpdateRow />
      <div className="shell-foot-row">
        <OrganizationPicker wide />
        {web && (
          <DownloadLink
            label={texts.download}
            className="shell-foot-button"
            side="top"
          />
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className="shell-foot-button"
              aria-label={texts.title}
              aria-keyshortcuts="Meta+Comma Control+Comma"
              onClick={() => settings?.open()}
            >
              <HugeiconsIcon
                icon={Settings01Icon}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            <span>{texts.title}</span>
            <span className="opacity-60">{isMac ? "⌘," : "Ctrl+,"}</span>
          </TooltipContent>
        </Tooltip>
      </div>
    </>
  )
}

/** The dashboard has no places of its own: its sidebar lists the apps by name, those still to come too. */
function DashboardSidebar({
  apps,
  onSelect,
  texts,
}: {
  apps: SwitchableApp[]
  onSelect: (app: string) => void
  texts: Texts
}) {
  return (
    <aside className="list-sidebar" aria-label={texts.dashboard}>
      <ShellSidebarHead fallback={null} />
      <div className="list-navigation sidebar-sections">
        <section className="sidebar-list-section" aria-labelledby="shell-apps">
          <div className="sidebar-heading">
            <h2 id="shell-apps">{texts.apps}</h2>
          </div>
          <nav aria-label={texts.apps} className="sidebar-section-links">
            {apps.map((app) => (
              <button
                key={app.id}
                type="button"
                className="list-link"
                onClick={() => onSelect(app.id)}
              >
                <HugeiconsIcon
                  icon={app.icon}
                  strokeWidth={2}
                  className="size-4 shrink-0"
                  aria-hidden="true"
                />
                <span className="truncate">{app.name}</span>
                <kbd className="nav-kbd">{app.shortcut}</kbd>
              </button>
            ))}
            {UPCOMING.map((app) => (
              <div key={app.id} className="list-link is-upcoming">
                <HugeiconsIcon
                  icon={app.icon}
                  strokeWidth={2}
                  className="size-4 shrink-0"
                  aria-hidden="true"
                />
                <span className="truncate">{app.name}</span>
                <span className="list-count">{texts.soon}</span>
              </div>
            ))}
          </nav>
        </section>
      </div>
      <ShellSidebarFoot />
    </aside>
  )
}
