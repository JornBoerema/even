import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  Attachment01Icon,
  Calendar03Icon,
  CheckmarkCircle02Icon,
  CircleIcon,
  DashboardSquare02Icon,
  Mail01Icon,
  Note01Icon,
  TaskDaily01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { authHeaders } from "@even/auth/client"
import { currentLanguage, useCurrentLanguage } from "@even/i18n/react"
import type { CalendarEvent } from "@even/mail-core/calendar-types"
import type { EventSearch, EverythingSearch } from "@even/mail-core/search-types"
import { rankSearchHits, type MailSearchHit } from "@even/mail-core/types"
import type { SwitchableApp } from "@even/ui/components/app-switcher"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@even/ui/components/command"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@even/ui/components/dialog"
import { useOrganizations } from "@even/ui/components/organizations"
import {
  ShellSearchProvider,
  type SearchCommand,
} from "@even/ui/components/shell-search"
import { Spinner } from "@even/ui/components/spinner"
import { cn } from "@even/ui/lib/utils"

const API_URL = (import.meta.env.VITE_API_URL ?? "http://localhost:4000").replace(/\/$/, "")

/** What Even stores answers fast, so it follows typing closely. */
const QUICK_DELAY_MS = 120
/** The mail providers and the calendars take longer: they wait for a pause in typing. */
const SLOW_DELAY_MS = 300
const MIN_QUERY = 2

const TEXTS = {
  en: {
    label: "Search",
    title: "Search everything",
    description: "Search mail, tasks, notes and your calendar, or jump somewhere.",
    placeholder: "Search mail, tasks, notes, calendar…",
    results: "Results",
    goTo: "Go to",
    apps: "Apps",
    mail: "Mail",
    tasks: "Tasks",
    lists: "Lists and boards",
    notes: "Notes",
    events: "Calendar",
    empty: "Nothing found.",
    someFailed: "Not everything could be searched just now.",
    hint: "Type to search mail, tasks, notes and calendar at once.",
    choose: "↑↓ to choose",
    open: "↵ to open",
    close: "esc to close",
    unknownSender: "Unknown sender",
    noSubject: "(No subject)",
    noTitle: "(No title)",
    done: "Done",
    allDay: "All day",
    current: "Current",
  },
  nl: {
    label: "Zoeken",
    title: "Alles doorzoeken",
    description: "Zoek in mail, taken, notities en je agenda, of ga ergens heen.",
    placeholder: "Zoek in mail, taken, notities, agenda…",
    results: "Resultaten",
    goTo: "Ga naar",
    apps: "Apps",
    mail: "Mail",
    tasks: "Taken",
    lists: "Lijsten en borden",
    notes: "Notities",
    events: "Agenda",
    empty: "Niets gevonden.",
    someFailed: "Niet alles kon nu worden doorzocht.",
    hint: "Typ om tegelijk in mail, taken, notities en agenda te zoeken.",
    choose: "↑↓ om te kiezen",
    open: "↵ om te openen",
    close: "esc om te sluiten",
    unknownSender: "Onbekende afzender",
    noSubject: "(Geen onderwerp)",
    noTitle: "(Geen titel)",
    done: "Klaar",
    allDay: "Hele dag",
    current: "Huidige",
  },
}

type Texts = (typeof TEXTS)["en"]
type AppKey = "mail" | "todo" | "notes" | "plan"

const normalize = (value: string) =>
  value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase()

function useDebounced<T>(value: T, delay: number) {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay])
  return settled
}

/** A GET against the Even API in the organization the shell shows; null while asking, or when it failed. */
function useSearch<T>(path: string | null, organizationId: string | null) {
  const [state, setState] = useState<{ path: string; data: T | null; failed: boolean } | null>(null)
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const headers = new Headers(authHeaders())
    headers.set("Accept-Language", currentLanguage())
    if (organizationId) headers.set("X-Even-Organization", organizationId)
    fetch(`${API_URL}${path}`, { headers, credentials: "include", cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        // Not for this user (mail without access, say): simply nothing from here.
        if (response.status === 403) return setState({ path, data: null, failed: false })
        if (!response.ok) throw new Error(String(response.status))
        setState({ path, data: (await response.json()) as T, failed: false })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          console.warn("Search failed", error)
          setState({ path, data: null, failed: true })
        }
      })
    return () => controller.abort()
  }, [path, organizationId])
  const current = state && state.path === path ? state : null
  return { data: current?.data ?? null, failed: current?.failed ?? false, pending: Boolean(path) && !current }
}

/** "14:05" today, "8 Dec" this year, "8 Dec 2025" before. */
function shortDate(iso: string, locale: string) {
  const date = new Date(iso)
  const now = new Date()
  if (date.toDateString() === now.toDateString())
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date)
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() !== now.getFullYear() && { year: "numeric" }),
  }).format(date)
}

const pad = (value: number) => String(value).padStart(2, "0")
const localDay = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

/** An event's start as a date in this browser: all-day events are dates already. */
const eventDate = (event: CalendarEvent) => new Date(event.allDay ? `${event.start}T00:00` : event.start)

function eventWhen(event: CalendarEvent, locale: string, texts: Texts) {
  const start = eventDate(event)
  const day = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(start.getFullYear() !== new Date().getFullYear() && { year: "numeric" }),
  }).format(start)
  if (event.allDay) return `${day} · ${texts.allDay}`
  return `${day} · ${new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(start)}`
}

/** The address in Even mailen that opens a conversation search found (see searchHitAsThread there). */
function mailPlace(hit: MailSearchHit) {
  const id = hit.messageId || `remote:${hit.accountId}:-:${hit.threadId}`
  return `/?${new URLSearchParams({ open: id, account: hit.accountId, subject: hit.subject })}`
}

const icon = (svg: IconSvgElement, className?: string) => (
  <HugeiconsIcon icon={svg} strokeWidth={1.75} aria-hidden="true" className={className} />
)

type Row = {
  value: string
  icon: ReactNode
  title: string
  strong?: boolean
  detail?: string
  meta?: ReactNode
  current?: boolean
  run: () => void
}

type Group = { key: string; heading: ReactNode; rows: Row[] }

/**
 * The shell's one search (⌘K, or the field atop every app's sidebar): the places
 * the app in front offers, the apps themselves, and what is found in mail, tasks,
 * notes and the calendars of the organization the shell shows.
 */
export function ShellSearch({
  apps,
  active,
  onSelectApp,
  onOpen,
  children,
}: {
  apps: (SwitchableApp & { id: AppKey })[]
  active: AppKey
  onSelectApp: (app: AppKey) => void
  /** A place in an app (see AppSwitcherState.open). */
  onOpen: (app: AppKey, to: string) => void
  children: ReactNode
}) {
  const language = useCurrentLanguage()
  const texts = TEXTS[language] ?? TEXTS.en
  const locale = language === "nl" ? "nl-NL" : "en-GB"
  const [open, setOpen] = useState(false)
  const commands = useRef(new Map<string, { current: SearchCommand[] }>()).current
  const previousFocus = useRef<HTMLElement | null>(null)
  const navigating = useRef(false)

  const show = (value: boolean) => {
    if (value && !open) previousFocus.current = document.activeElement as HTMLElement
    setOpen(value)
  }
  const showRef = useRef(show)
  showRef.current = show

  const context = useMemo(
    () => ({ label: texts.label, open: () => showRef.current(true), commands }),
    [texts.label, commands]
  )

  // ⌘K / Ctrl+K in every app. An editor that makes a link of the selection with it
  // (and so prevents the default), and other dialogs, keep the key.
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return
      if (event.altKey || event.shiftKey || event.repeat || event.isComposing || event.defaultPrevented) return
      const ours = document.querySelector(".shell-search-dialog")
      if (!ours && document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      event.preventDefault()
      showRef.current(!ours)
    }
    document.addEventListener("keydown", keydown)
    return () => document.removeEventListener("keydown", keydown)
  }, [])

  return (
    <ShellSearchProvider value={context}>
      {children}
      <Dialog open={open} onOpenChange={show}>
        <DialogContent
          showCloseButton={false}
          className="list-spotlight shell-search-dialog sm:max-w-2xl"
          style={{ translate: "-50% 0" }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const previous = previousFocus.current
            if (!navigating.current && previous?.isConnected && !previous.closest("[inert]")) previous.focus()
            navigating.current = false
          }}
        >
          <DialogTitle className="sr-only">{texts.title}</DialogTitle>
          <DialogDescription className="sr-only">{texts.description}</DialogDescription>
          {open && (
            <SearchBody
              texts={texts}
              locale={locale}
              apps={apps}
              active={active}
              commands={commands.get(active)?.current ?? []}
              choose={(run) => {
                navigating.current = true
                setOpen(false)
                run()
              }}
              onSelectApp={onSelectApp}
              onOpen={onOpen}
            />
          )}
        </DialogContent>
      </Dialog>
    </ShellSearchProvider>
  )
}

function SearchBody({
  texts,
  locale,
  apps,
  active,
  commands,
  choose,
  onSelectApp,
  onOpen,
}: {
  texts: Texts
  locale: string
  apps: (SwitchableApp & { id: AppKey })[]
  active: AppKey
  commands: SearchCommand[]
  choose: (run: () => void) => void
  onSelectApp: (app: AppKey) => void
  onOpen: (app: AppKey, to: string) => void
}) {
  const organizationId = useOrganizations()?.active.id ?? null
  const [query, setQuery] = useState("")
  const trimmed = query.trim()
  const quick = useDebounced(trimmed, QUICK_DELAY_MS)
  const slow = useDebounced(trimmed, SLOW_DELAY_MS)
  const searching = trimmed.length >= MIN_QUERY
  const q = (value: string) => (value.length >= MIN_QUERY ? encodeURIComponent(value) : null)
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

  const everything = useSearch<EverythingSearch>(q(quick) && `/api/search?q=${q(quick)}`, organizationId)
  const mailSearch = useSearch<{ hits: MailSearchHit[]; failedAccounts: string[] }>(
    q(slow) && `/api/mail/search?q=${q(slow)}`,
    organizationId
  )
  const events = useSearch<EventSearch>(
    q(slow) && `/api/plan/search?q=${q(slow)}&tz=${encodeURIComponent(timeZone)}`,
    organizationId
  )
  // Results stay while the next ones are asked for, so the list doesn't flicker with every letter.
  const kept = useRef<{ everything: EverythingSearch | null; mail: MailSearchHit[]; events: CalendarEvent[] }>({
    everything: null,
    mail: [],
    events: [],
  })
  if (!searching) kept.current = { everything: null, mail: [], events: [] }
  if (everything.data) kept.current.everything = everything.data
  if (mailSearch.data) kept.current.mail = mailSearch.data.hits
  if (events.data) kept.current.events = events.data.events
  const found = kept.current

  const words = normalize(trimmed).split(/\s+/).filter(Boolean)
  const matches = (...values: string[]) => {
    const text = normalize(values.join(" "))
    return words.every((word) => text.includes(word))
  }

  const groups: Group[] = []

  // The places the app in front offers, under their own headings.
  const offered = commands.filter((command) => matches(command.label, ...(command.keywords ?? [])))
  const appName = apps.find((app) => app.id === active)?.label ?? texts.goTo
  for (const command of offered) {
    const heading = command.group ?? appName
    let group = groups.find((candidate) => candidate.key === `cmd:${heading}`)
    if (!group) groups.push((group = { key: `cmd:${heading}`, heading, rows: [] }))
    group.rows.push({
      value: `cmd:${command.id}`,
      icon: command.icon,
      title: command.label,
      current: command.current,
      run: command.run,
    })
  }

  const switchable = apps.filter((app) => app.id !== active && matches(app.name, app.label ?? ""))
  if (switchable.length > 0 && (!searching || words.length > 0))
    groups.push({
      key: "apps",
      heading: texts.apps,
      rows: switchable.map((app) => ({
        value: `app:${app.id}`,
        icon: <HugeiconsIcon icon={app.icon} strokeWidth={1.75} aria-hidden="true" />,
        title: app.name,
        meta: <span className="shell-search-meta">{app.shortcut}</span>,
        run: () => onSelectApp(app.id),
      })),
    })

  const results: Record<AppKey, Group[]> = { mail: [], todo: [], notes: [], plan: [] }
  if (searching) {
    const offeredIds = new Set(commands.map((command) => command.id))
    const mailHits = rankSearchHits(trimmed, [...(found.everything?.mail ?? []), ...found.mail]).slice(0, 10)
    const mailPending = everything.pending || mailSearch.pending || slow !== trimmed
    if (mailHits.length > 0 || (mailPending && found.everything?.mail !== null))
      results.mail.push({
        key: "mail",
        heading: <Heading label={texts.mail} pending={mailPending} />,
        rows: mailHits.map((hit) => ({
          value: `mail:${hit.accountId}:${hit.threadId}`,
          icon: icon(Mail01Icon, "text-muted-foreground"),
          title: hit.fromName ?? hit.fromEmail ?? texts.unknownSender,
          strong: !hit.isRead,
          detail: [hit.subject || texts.noSubject, hit.snippet].filter(Boolean).join(" · "),
          meta: (
            <>
              {hit.hasAttachments && icon(Attachment01Icon, "size-3.5 text-muted-foreground")}
              <time className="shell-search-meta" dateTime={hit.receivedAt}>
                {shortDate(hit.receivedAt, locale)}
              </time>
            </>
          ),
          run: () => onOpen("mail", mailPlace(hit)),
        })),
      })

    const tasks = found.everything?.tasks ?? []
    if (tasks.length > 0)
      results.todo.push({
        key: "tasks",
        heading: texts.tasks,
        rows: tasks.map((task) => ({
          value: `task:${task.id}`,
          icon: icon(task.completed ? CheckmarkCircle02Icon : CircleIcon, "text-muted-foreground"),
          title: task.title,
          detail: [task.number !== null ? `#${task.number}` : "", task.listName].filter(Boolean).join(" · "),
          meta: task.completed ? <span className="shell-search-meta">{texts.done}</span> : undefined,
          run: () =>
            onOpen(
              "todo",
              `/?${new URLSearchParams({ list: task.listId, ...(task.listKind === "board" ? { issue: task.id } : { todo: task.id }) })}`
            ),
        })),
      })
    // Lists the app in front already offers aren't shown twice.
    const lists = (found.everything?.lists ?? []).filter((list) => !(active === "todo" && offeredIds.has(list.id)))
    if (lists.length > 0)
      results.todo.push({
        key: "lists",
        heading: texts.lists,
        rows: lists.map((list) => ({
          value: `list:${list.id}`,
          icon: icon(list.kind === "board" ? DashboardSquare02Icon : TaskDaily01Icon, "text-muted-foreground"),
          title: list.name,
          run: () => onOpen("todo", `/?${new URLSearchParams({ list: list.id })}`),
        })),
      })

    const notes = (found.everything?.notes ?? []).filter((note) => !(active === "notes" && offeredIds.has(note.id)))
    if (notes.length > 0)
      results.notes.push({
        key: "notes",
        heading: texts.notes,
        rows: notes.map((note) => ({
          value: `note:${note.id}`,
          icon: icon(Note01Icon, "text-muted-foreground"),
          title: note.name,
          detail: note.excerpt ?? undefined,
          run: () => onOpen("notes", `/?${new URLSearchParams({ note: note.id })}`),
        })),
      })

    const eventsPending = events.pending || slow !== trimmed
    if (found.events.length > 0 || eventsPending)
      results.plan.push({
        key: "events",
        heading: <Heading label={texts.events} pending={eventsPending} />,
        rows: found.events.map((event) => ({
          value: `event:${event.accountId}:${event.calendarId}:${event.id}`,
          icon: icon(Calendar03Icon, "text-muted-foreground"),
          title: event.title || texts.noTitle,
          detail: [eventWhen(event, locale, texts), event.location].filter(Boolean).join(" · "),
          run: () =>
            onOpen(
              "plan",
              `/?${new URLSearchParams({
                date: localDay(eventDate(event)),
                event: `${event.accountId}:${event.calendarId}:${event.id}`,
              })}`
            ),
        })),
      })
  }
  // What belongs to the app in front comes first.
  const order: AppKey[] = [active, ...(["mail", "todo", "notes", "plan"] as const).filter((app) => app !== active)]
  for (const app of order) groups.push(...results[app])

  const rows = groups.flatMap((group) => group.rows)
  const pending = searching && (everything.pending || mailSearch.pending || events.pending || slow !== trimmed)
  const failed = searching && (everything.failed || mailSearch.failed || events.failed || !!mailSearch.data?.failedAccounts.length)

  // cmdk keeps pointing at an item that is gone once results change, and Enter then
  // does nothing. A new query starts at the first item; arriving results keep a
  // choice made with the arrow keys, if it is still there.
  const valuesKey = rows.map((row) => row.value).join("|")
  const first = rows[0]?.value ?? ""
  const [selected, setSelected] = useState("")
  const firstRef = useRef(first)
  firstRef.current = first
  useEffect(() => setSelected(firstRef.current), [query])
  useEffect(() => {
    setSelected((current) => (valuesKey.split("|").includes(current) ? current : first))
  }, [valuesKey, first])

  return (
    <>
      <Command loop shouldFilter={false} value={selected} onValueChange={setSelected}>
        <CommandInput
          aria-label={texts.label}
          placeholder={texts.placeholder}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={query}
          onValueChange={setQuery}
        />
        <CommandList aria-label={texts.results} className="max-h-[min(480px,58dvh)]!">
          {!pending && rows.length === 0 && words.length > 0 && <CommandEmpty>{texts.empty}</CommandEmpty>}
          {groups.map((group) => (
            <CommandGroup key={group.key} heading={group.heading}>
              {group.rows.map((row) => (
                <CommandItem
                  key={row.value}
                  value={row.value}
                  data-checked={row.current || undefined}
                  className={cn(row.detail && "items-start py-2")}
                  onSelect={() => choose(row.run)}
                >
                  <span className={cn("flex size-4 shrink-0 items-center justify-center", row.detail && "mt-0.5")}>
                    {row.icon}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-center gap-2">
                      <span className={cn("spotlight-name min-w-0 flex-1 truncate", row.strong && "font-semibold")}>
                        {row.title}
                      </span>
                      {row.meta}
                    </span>
                    {row.detail && <span className="truncate text-muted-foreground">{row.detail}</span>}
                  </span>
                  {row.current && <span className="sr-only">{texts.current}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </Command>
      {failed && !pending && <p className="px-3 pt-2 text-xs text-muted-foreground">{texts.someFailed}</p>}
      <p className="spotlight-help">
        {words.length > 0 ? (
          <>
            <span>{texts.choose}</span>
            <span>{texts.open}</span>
            <span>{texts.close}</span>
          </>
        ) : (
          <span>{texts.hint}</span>
        )}
      </p>
    </>
  )
}

function Heading({ label, pending }: { label: string; pending: boolean }) {
  return (
    <span className="flex items-center gap-2">
      {label}
      {pending && <Spinner className="size-3" />}
    </span>
  )
}
