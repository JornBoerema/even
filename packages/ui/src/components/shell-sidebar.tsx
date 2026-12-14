import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import {
  MoreHorizontalIcon,
  PencilEdit02Icon,
  SearchIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  useAppSwitcher,
  type UpcomingApp,
} from "@even/ui/components/app-switcher"
import { EvenBrand } from "@even/ui/components/even-brand"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@even/ui/components/popover"
import { useShellSearch } from "@even/ui/components/shell-search"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@even/ui/components/tooltip"
import { useShortcutAria, useShortcutHint } from "@even/ui/lib/shortcuts"
import { cn } from "@even/ui/lib/utils"

/**
 * The head of an app's sidebar. Inside the Even shell every app shows the same:
 * the shell's search field (one search over every app, ⌘K), and below it the
 * apps as a row of icons, the open one with its name. On its own (a shared page)
 * an app shows `fallback`, its own brand. `children` sit at the end of the first row.
 */
export function ShellSidebarHead({
  fallback,
  children,
}: {
  fallback: ReactNode
  children?: ReactNode
}) {
  const switcher = useAppSwitcher()
  const search = useShellSearch()
  const searchHint = useShortcutHint("general.search")
  const searchAria = useShortcutAria("general.search")
  if (!switcher)
    return (
      <div className="sidebar-brand-row">
        {fallback}
        {children}
      </div>
    )
  const apps = switcher.apps
  // Every app has a row of its own, and the one coming to the front only shows now. A
  // negative delay puts each row at the same point of the move, however late it appears;
  // long after a switch (a sidebar that loads in) it is simply over.
  const since = switcher.switchedAt
    ? Math.min(performance.now() - switcher.switchedAt, 1000)
    : 1000
  return (
    <>
      <div className="sidebar-brand-row">
        {search ? (
          <button
            type="button"
            className="shell-search"
            aria-keyshortcuts={searchAria}
            onClick={search.open}
          >
            <HugeiconsIcon icon={SearchIcon} strokeWidth={2} aria-hidden="true" />
            <span>{search.label}</span>
            {searchHint && <kbd>{searchHint}</kbd>}
          </button>
        ) : (
          <EvenBrand />
        )}
        {children}
      </div>
      <nav
        className="shell-apps"
        aria-label="Apps"
        style={{ "--since": `-${Math.round(since)}ms` } as CSSProperties}
      >
        {apps.map((app) => {
          const selected = app.id === switcher.active
          return (
            <Tooltip key={app.id}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    "shell-app",
                    selected && "is-selected",
                    app.id === switcher.previous && "was-selected"
                  )}
                  aria-label={app.name}
                  aria-current={selected ? "page" : undefined}
                  onClick={() => switcher.onSelect(app.id)}
                >
                  <HugeiconsIcon
                    icon={app.icon}
                    strokeWidth={selected ? 2 : 1.75}
                    aria-hidden="true"
                  />
                  {/* Always there, so the name can fold away as well as out. */}
                  <span className="shell-app-label" aria-hidden="true">
                    <span>
                      <span>{app.label ?? app.name}</span>
                    </span>
                  </span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                <span>{app.name}</span>
                {app.shortcut && (
                  <span className="opacity-60">{app.shortcut}</span>
                )}
              </TooltipContent>
            </Tooltip>
          )
        })}
        {switcher.upcoming && switcher.upcoming.length > 0 && (
          <UpcomingApps
            apps={switcher.upcoming}
            label={switcher.soonLabel ?? "Coming soon"}
          />
        )}
      </nav>
    </>
  )
}

/**
 * The apps still to come, behind one button at the end of the row: the row stays
 * as it is, and each joins it once it is there.
 */
function UpcomingApps({ apps, label }: { apps: UpcomingApp[]; label: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={cn("shell-app shell-app-more", open && "is-open")}
              aria-label={label}
            >
              <HugeiconsIcon
                icon={MoreHorizontalIcon}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          <span>{label}</span>
        </TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="shell-upcoming">
        <p className="shell-upcoming-title">{label}</p>
        <ul>
          {apps.map((app) => (
            <li key={app.id}>
              <span className="shell-upcoming-icon">
                <HugeiconsIcon
                  icon={app.icon}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </span>
              <span className="shell-upcoming-text">
                <span>{app.name}</span>
                <span>{app.description}</span>
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

/**
 * What an app makes new (a message, a note, an event), as a child of {@link ShellSidebarHead}:
 * a square beside the search, in the same place in every app. Its name and shortcut show on hover.
 */
export function ShellNewButton({
  label,
  shortcut,
  selected,
  ref,
  ...props
}: {
  label: string
  shortcut?: string
  /** The app is busy making it (writing a message). */
  selected?: boolean
} & React.ComponentProps<"button">) {
  const inShell = useAppSwitcher() !== null
  const button = (
    <button
      ref={ref}
      type="button"
      className={cn("shell-new", selected && "is-selected")}
      aria-label={label}
      aria-keyshortcuts={shortcut}
      title={inShell ? undefined : label}
      {...props}
    >
      <HugeiconsIcon icon={PencilEdit02Icon} strokeWidth={2} aria-hidden="true" />
    </button>
  )
  // Tooltips come with the shell; on its own (a shared page) the browser's title does.
  if (!inShell) return button
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        <span>{label}</span>
        {shortcut && <span className="opacity-60">{shortcut}</span>}
      </TooltipContent>
    </Tooltip>
  )
}

type Slots = { add: (element: HTMLElement) => () => void }

const FootContext = createContext<Slots | null>(null)

const keys = new WeakMap<HTMLElement, string>()
let count = 0
function keyOf(element: HTMLElement) {
  let key = keys.get(element)
  if (!key) keys.set(element, (key = `foot-${++count}`))
  return key
}

/**
 * Set by the Even shell around its apps. `foot` (the organization, the settings)
 * shows at the foot of every app's sidebar, in each {@link ShellSidebarFoot}. It is
 * rendered from here, not from inside the app, so it keeps the shell's own providers.
 */
export function ShellSidebarProvider({
  foot,
  children,
}: {
  foot: ReactNode
  children: ReactNode
}) {
  const [slots, setSlots] = useState<HTMLElement[]>([])
  const api = useMemo<Slots>(
    () => ({
      add(element) {
        setSlots((current) => [...current, element])
        return () =>
          setSlots((current) => current.filter((slot) => slot !== element))
      },
    }),
    []
  )
  return (
    <FootContext.Provider value={api}>
      {children}
      {slots.map((slot) => createPortal(foot, slot, keyOf(slot)))}
    </FootContext.Provider>
  )
}

/** The place at the foot of an app's sidebar for what the shell puts there; nothing outside it. */
export function ShellSidebarFoot() {
  const slots = useContext(FootContext)
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      if (element && slots) return slots.add(element)
    },
    [slots]
  )
  if (!slots) return null
  return <div className="shell-foot" ref={ref} />
}
