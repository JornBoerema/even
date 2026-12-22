import { Activity, startTransition, useEffect, useRef, useState } from "react"
import {
  BubbleChatIcon,
  Calendar03Icon,
  CheckmarkSquare02Icon,
  ComputerIcon,
  PinIcon,
  PinOffIcon,
  DashboardSquare01Icon,
  FolderCloudIcon,
  LockPasswordIcon,
  Mail01Icon,
  Note01Icon,
  Settings01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { MailEmbed } from "@even/mail-web/embed"
import {
  OrganizationPicker,
  TodoEmbed,
  TodoOrganizations,
  TodoSettingsNav,
} from "@even/todo-web/embed"
import { NotesEmbed } from "@even/notes-web/embed"
import { PlanEmbed } from "@even/plan-web/embed"
import { VaultEmbed } from "@even/vault-web/embed"
import { EviEmbed } from "@even/evi-web/embed"
import { EVI_ICON } from "@even/ui/components/evi"
import {
  AppSwitcherProvider,
  MAX_PINNED,
  useAppSwitcher,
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
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@even/ui/components/popover"
import { ShellSidebarProvider } from "@even/ui/components/shell-sidebar"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@even/ui/components/tooltip"
import {
  isShortcut,
  shortcutOf,
  useShortcutAria,
  useShortcutHint,
  useShortcutHints,
  type ShortcutId,
} from "@even/ui/lib/shortcuts"
import { LAUNCHER_ON, NOTES_ON, TODO_ON, UPCOMING_ON, VAULT_ON } from "@even/ui/lib/switches"
import { cn } from "@even/ui/lib/utils"
import { AppRail } from "./rail"
import { ShellSearch } from "./search"
import { useUnpinnedApps } from "./pinned-apps"

export type AppId = "evi" | "mail" | "todo" | "notes" | "plan" | "passwords"

const isMac = navigator.userAgent.includes("Mac")

/** Off, an app has no place in the row, the launcher or the search, no path and no shortcut. */
const isOn = (id: AppId) =>
  id === "todo" ? TODO_ON : id === "notes" ? NOTES_ON : id === "passwords" ? VAULT_ON : true

/** The key that brings each app to the front. */
const APP_SHORTCUTS = {
  "general.app.evi": "evi",
  "general.app.mail": "mail",
  "general.app.todo": "todo",
  "general.app.notes": "notes",
  "general.app.plan": "plan",
  "general.app.passwords": "passwords",
} satisfies Partial<Record<ShortcutId, AppId>>
const APP_SHORTCUT_IDS = (Object.keys(APP_SHORTCUTS) as (keyof typeof APP_SHORTCUTS)[]).filter(
  (id) => isOn(APP_SHORTCUTS[id])
)

type Texts = (typeof TEXTS)["en"]

/** In the order of the sidebar's row; the number keys follow it. */
const ALL_APPS = [
  { id: "evi", name: "Evi", icon: EVI_ICON },
  { id: "mail", name: "Even mailen", icon: Mail01Icon },
  { id: "todo", name: "Even doen", icon: CheckmarkSquare02Icon },
  { id: "notes", name: "Even noteren", icon: Note01Icon },
  { id: "plan", name: "Even plannen", icon: Calendar03Icon },
  { id: "passwords", name: "Even inloggen", icon: LockPasswordIcon },
] satisfies { id: AppId; name: string; icon: IconSvgElement }[]
/** The apps that are switched on (see switches.ts). */
const APP_LIST = ALL_APPS.filter((app) => isOn(app.id))
/**
 * The apps the settings know. Even doen always runs behind them, also when it is
 * switched off: it draws the organization's pages (general, members, billing).
 */
const SETTINGS_APPS = ALL_APPS.filter((app) => isOn(app.id) || app.id === "todo")
/**
 * Apps still to come, until they join APP_LIST: greyed out on the narrow rail, and
 * behind the apps button at the sidebar's foot.
 */
const UPCOMING = [
  { id: "drive", name: "Even bewaren", icon: FolderCloudIcon },
  { id: "chat", name: "Even chatten", icon: BubbleChatIcon },
] as const satisfies { id: string; name: string; icon: IconSvgElement }[]
type UpcomingId = (typeof UPCOMING)[number]["id"]

/** On the web each app lives under its own path, which the browser's address shows. */
export const APP_PATHS: Record<AppId, string> = {
  evi: "/evi",
  mail: "/mail",
  todo: "/todo",
  notes: "/notes",
  plan: "/plan",
  passwords: "/passwords",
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
    more: "All apps",
    upcoming: {
      drive: { label: "Files", about: "Your files, everywhere" },
      chat: { label: "Chat", about: "Talk with your team" },
    } satisfies Record<UpcomingId, { label: string; about: string }>,
    upcomingLine: "Files and Chat are on their way.",
    about: {
      evi: "Your assistant in Even",
      mail: "All your mailboxes in one place",
      todo: "Tasks and boards, for you and your team",
      notes: "Notes, on your own or together",
      plan: "All your calendars together",
      passwords: "Your passwords, kept safe",
    } satisfies Record<AppId, string>,
    pin: "Keep in the row",
    unpin: "Take out of the row",
    rowFull: `The row holds ${MAX_PINNED} apps`,
    lastPinned: "One app stays in the row",
    download: "Even for desktop",
    labels: { evi: "Evi", mail: "Mail", todo: "Tasks", notes: "Notes", plan: "Calendar", passwords: "Passwords" },
  },
  nl: {
    title: "Instellingen",
    description: "Al je instellingen op één plek.",
    search: "Zoeken",
    noResults: "Geen instellingen gevonden.",
    close: "Sluiten",
    soon: "Binnenkort",
    more: "Alle apps",
    upcoming: {
      drive: { label: "Bestanden", about: "Je bestanden, overal bij de hand" },
      chat: { label: "Chat", about: "Praten met je team" },
    } satisfies Record<UpcomingId, { label: string; about: string }>,
    upcomingLine: "Bestanden en Chat komen eraan.",
    about: {
      evi: "Je assistent in Even",
      mail: "Al je mailboxen op één plek",
      todo: "Taken en borden, voor jou en je team",
      notes: "Notities, alleen of samen",
      plan: "Al je agenda's bij elkaar",
      passwords: "Je wachtwoorden, veilig bewaard",
    } satisfies Record<AppId, string>,
    pin: "In de balk zetten",
    unpin: "Uit de balk halen",
    rowFull: `Er passen ${MAX_PINNED} apps in de balk`,
    lastPinned: "Eén app blijft in de balk",
    download: "Even voor desktop",
    labels: { evi: "Evi", mail: "Mail", todo: "Taken", notes: "Notities", plan: "Agenda", passwords: "Kluis" },
  },
}

const isAppId = (value: unknown): value is AppId =>
  APP_LIST.some((app) => app.id === value)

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
    setSettingsOpen(open)
    // The other apps mount after the window has opened, so it animates in rather than waiting on them.
    if (open)
      startTransition(() =>
        setOpened((current) => [
          ...new Set([...current, ...SETTINGS_APPS.map((app) => app.id)]),
        ])
      )
  }

  const hint = useShortcutHints(language)
  const apps: (SwitchableApp & { id: AppId })[] = APP_LIST.map((app) => ({
    ...app,
    label: texts.labels[app.id],
    shortcut: hint(`general.app.${app.id}`) ?? "",
  }))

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

  // The apps in the sidebar's row; the others open from the launcher.
  // Kept with the account, so every device shows the same row.
  const { unpinned, pin } = useUnpinnedApps(isAppId, LAUNCHER_ON)
  const pinned = APP_LIST.map((app) => app.id).filter(
    (id) => !unpinned.includes(id)
  )

  // A place in another app, asked for from an app: its router goes there.
  const [request, setRequest] = useState<AppRequest | null>(null)
  const open = (app: string, to: string) => {
    if (!isAppId(app)) return
    setRequest((last) => ({ app, to, n: (last?.n ?? 0) + 1 }))
    select(app)
  }

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.repeat) return
      // ⌘1 and Ctrl+1 everywhere by default. A browser may keep those for its own
      // tabs, so on the web Alt+1 does the same.
      const shortcut = shortcutOf(event, APP_SHORTCUT_IDS)
      if (!shortcut) return
      event.preventDefault()
      select(APP_SHORTCUTS[shortcut])
    }
    document.addEventListener("keydown", keydown)
    return () => document.removeEventListener("keydown", keydown)
  }, [])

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
          active,
          previous: moved.from,
          switchedAt: moved.at,
          onSelect: select,
          paths: web ? APP_PATHS : undefined,
          open,
          request,
          // Without the launcher nobody can pin: the row has every app.
          pinned: LAUNCHER_ON ? pinned : undefined,
        }}
      >
        <DesktopSettingsProvider
          apps={SETTINGS_APPS}
          open={settingsOpen}
          onOpenChange={openSettingsWindow}
          labels={texts}
        >
          {/* Even doen's pages are in the settings from the start, not only once it runs. */}
          <TodoSettingsNav />
          <TodoOrganizations>
            <ShellSearch apps={apps} active={active} onSelectApp={select} onOpen={open}>
            <TooltipProvider delayDuration={300} skipDelayDuration={400}>
              <ShellSidebarProvider
                foot={
                  <SidebarFoot
                    active={active}
                    texts={texts}
                    web={web}
                    onPin={pin}
                  />
                }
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
                    active={active}
                    onSelect={select}
                    texts={texts}
                    web={web}
                  />
                  <div className="desktop-stage">
                    {opened.includes("evi") && (
                      <div className="desktop-pane" hidden={active !== "evi"}>
                        <Activity mode={running("evi") ? "visible" : "hidden"}>
                          <EviEmbed />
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
                    {VAULT_ON && opened.includes("passwords") && (
                      <div className="desktop-pane" hidden={active !== "passwords"}>
                        <Activity mode={running("passwords") ? "visible" : "hidden"}>
                          <VaultEmbed />
                        </Activity>
                      </div>
                    )}
                  </div>
                </div>
              </ShellSidebarProvider>
            </TooltipProvider>
            </ShellSearch>
          </TodoOrganizations>
        </DesktopSettingsProvider>
      </AppSwitcherProvider>
    </DesktopProvider>
  )
}

/** The settings of the app in front. */
const useSettings = (active: AppId) => useDesktopSettings(active)

/** The rail of a narrow window; its settings button opens the window at its first page, the account. */
function Rail({
  apps,
  active,
  onSelect,
  texts,
  web,
}: {
  apps: (SwitchableApp & { id: AppId })[]
  active: AppId
  onSelect: (app: string) => void
  texts: Texts
  web: boolean
}) {
  const settings = useSettings(active)
  // ⌘, opens Even's settings, not the browser's. Mail has its own ⌘,; for the
  // other apps the shell catches it. Here, not in the sidebar's
  // foot: the rail is there once, the foot in every app.
  useEffect(() => {
    if (active === "mail") return
    const keydown = (event: KeyboardEvent) => {
      if (event.repeat || !isShortcut(event, "general.settings")) return
      event.preventDefault()
      settings?.open()
    }
    window.addEventListener("keydown", keydown)
    return () => window.removeEventListener("keydown", keydown)
  }, [active, settings])
  return (
    <AppRail
      organization={<OrganizationPicker />}
      apps={apps}
      upcoming={UPCOMING_ON ? [...UPCOMING] : []}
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

/**
 * Every Even app as a grid of tiles, from the button at the sidebar's foot: the
 * apps there are, and the ones still to come drawn in outline. Each app's pin puts
 * it in the sidebar's row or takes it out; the rest open from here. The line at
 * the foot says what the tile under the pointer is.
 */
function AppLauncher({
  texts,
  onPin,
}: {
  texts: Texts
  onPin: (app: AppId, keep: boolean) => void
}) {
  const switcher = useAppSwitcher()
  const [open, setOpen] = useState(false)
  const [pointed, setPointed] = useState<string | null>(null)
  if (!switcher) return null
  const pinned = switcher.pinned ?? switcher.apps.map((app) => app.id)
  const live = switcher.apps.find((app) => app.id === pointed)
  const upcoming = UPCOMING_ON && UPCOMING.find((app) => app.id === pointed)
  const point = (id: string | null) => () => setPointed(id)
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setPointed(null)
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="shell-foot-button"
              aria-label={texts.more}
            >
              <HugeiconsIcon
                icon={DashboardSquare01Icon}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          <span>{texts.more}</span>
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        className="shell-launcher"
        aria-label={texts.more}
      >
        <div className="shell-launcher-grid" onPointerLeave={point(null)}>
          {switcher.apps.map((app) => {
            if (!isAppId(app.id)) return null
            const id = app.id
            const selected = id === switcher.active
            const inRow = pinned.includes(id)
            // The row keeps at least one app, and holds no more than fit.
            const locked = inRow
              ? pinned.length <= 1
              : pinned.length >= MAX_PINNED
            const pinLabel = inRow ? texts.unpin : texts.pin
            return (
              <div
                key={id}
                className={cn(
                  "shell-launcher-tile",
                  selected && "is-selected",
                  inRow && "is-pinned"
                )}
                onPointerEnter={point(id)}
              >
                <button
                  type="button"
                  className="shell-launcher-open"
                  aria-label={app.name}
                  aria-current={selected ? "page" : undefined}
                  onFocus={point(id)}
                  onClick={() => {
                    switcher.onSelect(id)
                    setOpen(false)
                  }}
                >
                  <span className="shell-launcher-icon">
                    <HugeiconsIcon
                      icon={app.icon}
                      strokeWidth={selected ? 2 : 1.75}
                      aria-hidden="true"
                    />
                  </span>
                  <span className="shell-launcher-label">
                    {app.label ?? app.name}
                  </span>
                </button>
                <button
                  type="button"
                  className="shell-launcher-pin"
                  aria-label={`${pinLabel}: ${app.name}`}
                  aria-pressed={inRow}
                  aria-disabled={locked || undefined}
                  title={
                    locked
                      ? inRow
                        ? texts.lastPinned
                        : texts.rowFull
                      : pinLabel
                  }
                  onFocus={point(id)}
                  onClick={() => {
                    if (!locked) onPin(id, !inRow)
                  }}
                >
                  <HugeiconsIcon
                    icon={inRow ? PinOffIcon : PinIcon}
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                </button>
              </div>
            )
          })}
          {UPCOMING_ON && UPCOMING.map((app) => (
            <div
              key={app.id}
              className="shell-launcher-tile is-upcoming"
              onPointerEnter={point(app.id)}
            >
              <button
                type="button"
                className="shell-launcher-open"
                aria-label={`${app.name}, ${texts.soon}`}
                // Not `disabled`: it still takes focus, and the foot says what is coming.
                aria-disabled
                onFocus={point(app.id)}
              >
                <span className="shell-launcher-icon">
                  <HugeiconsIcon
                    icon={app.icon}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </span>
                <span className="shell-launcher-label">
                  {texts.upcoming[app.id].label}
                </span>
              </button>
            </div>
          ))}
        </div>
        <div className="shell-launcher-foot" aria-live="polite">
          {live && isAppId(live.id) ? (
            <>
              <span className="shell-launcher-about">
                <span className="shell-launcher-name">{live.name}</span>
                <span>{texts.about[live.id]}</span>
              </span>
              {live.shortcut && <kbd>{live.shortcut}</kbd>}
            </>
          ) : upcoming ? (
            <>
              <span className="shell-launcher-about">
                <span className="shell-launcher-name">{upcoming.name}</span>
                <span>{texts.upcoming[upcoming.id].about}</span>
              </span>
              <span className="shell-launcher-soon">{texts.soon}</span>
            </>
          ) : (
            <span>{UPCOMING_ON ? texts.upcomingLine : texts.more}</span>
          )}
        </div>
      </PopoverContent>
    </Popover>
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
  onPin,
}: {
  active: AppId
  texts: Texts
  web: boolean
  onPin: (app: AppId, keep: boolean) => void
}) {
  const settings = useSettings(active)
  const settingsHint = useShortcutHint("general.settings")
  const settingsAria = useShortcutAria("general.settings")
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
        {LAUNCHER_ON && <AppLauncher texts={texts} onPin={onPin} />}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className="shell-foot-button"
              aria-label={texts.title}
              aria-keyshortcuts={settingsAria}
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
            {settingsHint && <span className="opacity-60">{settingsHint}</span>}
          </TooltipContent>
        </Tooltip>
      </div>
    </>
  )
}
