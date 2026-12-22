import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  Attachment01Icon,
  Calendar03Icon,
  CheckmarkCircle02Icon,
  CircleIcon,
  DashboardSquare02Icon,
  Mail01Icon,
  Note01Icon,
  Search01Icon,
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
  CommandBareInput,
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
import { isShortcut } from "@even/ui/lib/shortcuts"
import { NOTES_ON, TODO_ON } from "@even/ui/lib/switches"
import { cn } from "@even/ui/lib/utils"

const API_URL = (import.meta.env.VITE_API_URL ?? "http://localhost:4000").replace(/\/$/, "")

/** What Even stores answers fast, so it follows typing closely. */
const QUICK_DELAY_MS = 120
/** The mail providers and the calendars take longer: they wait for a pause in typing. */
const SLOW_DELAY_MS = 300
const MIN_QUERY = 2

/** What is searched besides the calendar, in words: "mail, tasks, notes". */
const searched = (mail: string, tasks: string, notes: string) =>
  [mail, ...(TODO_ON ? [tasks] : []), ...(NOTES_ON ? [notes] : [])].join(", ")
const SEARCHED = {
  en: searched("mail", "tasks", "notes"),
  nl: searched("mail", "taken", "notities"),
}

const TEXTS = {
  en: {
    label: "Search",
    title: "Search everything",
    description: `Search ${SEARCHED.en} and your calendar, or jump somewhere.`,
    placeholder: `Search ${SEARCHED.en}, calendar…`,
    results: "Results",
    goTo: "Go to",
    apps: "Apps",
    mail: "Mail",
    tasks: "Tasks",
    lists: "Lists and boards",
    notes: "Notes",
    events: "Calendar",
    someFailed: "Not everything could be searched just now.",
    emptyFor: (query: string) => `Nothing found for “${query}”`,
    emptyHint: "Try another word, or part of a name or address.",
    hint: `Searches ${SEARCHED.en} and calendar at once`,
    choose: "choose",
    open: "open",
    close: "close",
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
    description: `Zoek in ${SEARCHED.nl} en je agenda, of ga ergens heen.`,
    placeholder: `Zoek in ${SEARCHED.nl}, agenda…`,
    results: "Resultaten",
    goTo: "Ga naar",
    apps: "Apps",
    mail: "Mail",
    tasks: "Taken",
    lists: "Lijsten en borden",
    notes: "Notities",
    events: "Agenda",
    someFailed: "Niet alles kon nu worden doorzocht.",
    emptyFor: (query: string) => `Niets gevonden voor “${query}”`,
    emptyHint: "Probeer een ander woord, of een deel van een naam of adres.",
    hint: `Zoekt tegelijk in ${SEARCHED.nl} en agenda`,
    choose: "kiezen",
    open: "openen",
    close: "sluiten",
    unknownSender: "Onbekende afzender",
    noSubject: "(Geen onderwerp)",
    noTitle: "(Geen titel)",
    done: "Klaar",
    allDay: "Hele dag",
    current: "Huidige",
  },
}

type Texts = (typeof TEXTS)["en"]
// Even inloggen is in the list to switch to it; its items are sealed, so there is nothing of it to search here.
type AppKey = "evi" | "mail" | "todo" | "notes" | "plan" | "passwords"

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
      if (event.repeat || event.isComposing || event.defaultPrevented || !isShortcut(event, "general.search")) return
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
          className="list-spotlight shell-search-dialog"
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
        meta: app.shortcut ? <kbd className="shell-search-kbd">{app.shortcut}</kbd> : undefined,
        run: () => onSelectApp(app.id),
      })),
    })

  const results: Record<AppKey, Group[]> = { evi: [], mail: [], todo: [], notes: [], plan: [], passwords: [] }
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
          icon: icon(Mail01Icon),
          title: hit.fromName ?? hit.fromEmail ?? texts.unknownSender,
          strong: !hit.isRead,
          detail: [hit.subject || texts.noSubject, hit.snippet].filter(Boolean).join(" · "),
          meta: (
            <>
              {hit.hasAttachments && icon(Attachment01Icon, "size-3.5")}
              <time className="shell-search-meta" dateTime={hit.receivedAt}>
                {shortDate(hit.receivedAt, locale)}
              </time>
            </>
          ),
          run: () => onOpen("mail", mailPlace(hit)),
        })),
      })

    const tasks = (TODO_ON && found.everything?.tasks) || []
    if (tasks.length > 0)
      results.todo.push({
        key: "tasks",
        heading: texts.tasks,
        rows: tasks.map((task) => ({
          value: `task:${task.id}`,
          icon: icon(task.completed ? CheckmarkCircle02Icon : CircleIcon),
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
    const lists = ((TODO_ON && found.everything?.lists) || []).filter((list) => !(active === "todo" && offeredIds.has(list.id)))
    if (lists.length > 0)
      results.todo.push({
        key: "lists",
        heading: texts.lists,
        rows: lists.map((list) => ({
          value: `list:${list.id}`,
          icon: icon(list.kind === "board" ? DashboardSquare02Icon : TaskDaily01Icon),
          title: list.name,
          run: () => onOpen("todo", `/?${new URLSearchParams({ list: list.id })}`),
        })),
      })

    const notes = ((NOTES_ON && found.everything?.notes) || []).filter((note) => !(active === "notes" && offeredIds.has(note.id)))
    if (notes.length > 0)
      results.notes.push({
        key: "notes",
        heading: texts.notes,
        rows: notes.map((note) => ({
          value: `note:${note.id}`,
          icon: icon(Note01Icon),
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
          icon: icon(Calendar03Icon),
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
  const order: AppKey[] = [active, ...(["evi", "mail", "todo", "notes", "plan", "passwords"] as const).filter((app) => app !== active)]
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
    <Command loop shouldFilter={false} value={selected} onValueChange={setSelected} className="shell-search-command">
      <div className="shell-search-input">
        <HugeiconsIcon icon={Search01Icon} strokeWidth={2} aria-hidden="true" className="shell-search-glass" />
        <CommandBareInput
          aria-label={texts.label}
          placeholder={texts.placeholder}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={query}
          onValueChange={setQuery}
        />
        <span className="shell-search-status" aria-hidden="true">
          {pending ? <Spinner className="size-4" /> : <kbd className="shell-search-kbd">esc</kbd>}
        </span>
      </div>
      <CommandList aria-label={texts.results} className="shell-search-list">
        {!pending && rows.length === 0 && words.length > 0 && (
          <CommandEmpty className="shell-search-empty">
            <strong>{texts.emptyFor(trimmed)}</strong>
            <span>{texts.emptyHint}</span>
          </CommandEmpty>
        )}
        {groups.map((group) => (
          <CommandGroup key={group.key} heading={group.heading} className="shell-search-group">
            {group.rows.map((row) => (
              <CommandItem
                key={row.value}
                value={row.value}
                data-checked={row.current || undefined}
                data-detail={row.detail ? "" : undefined}
                className="shell-search-item"
                onSelect={() => choose(row.run)}
              >
                <span className="shell-search-icon">{row.icon}</span>
                <span className="shell-search-text">
                  <span className="shell-search-line">
                    <span className={cn("shell-search-title", row.strong && "is-unread")}>
                      <Highlight text={row.title} words={words} />
                    </span>
                    {row.meta && <span className="shell-search-trail">{row.meta}</span>}
                  </span>
                  {row.detail && (
                    <span className="shell-search-detail">
                      <Highlight text={row.detail} words={words} />
                    </span>
                  )}
                </span>
                {row.current && <span className="sr-only">{texts.current}</span>}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
      <footer className="shell-search-foot">
        <span className={cn("shell-search-foot-note", failed && !pending && "is-warning")}>
          {failed && !pending ? texts.someFailed : words.length === 0 ? texts.hint : null}
        </span>
        <span className="shell-search-keys">
          <span>
            <kbd className="shell-search-kbd">↑</kbd>
            <kbd className="shell-search-kbd">↓</kbd>
            {texts.choose}
          </span>
          <span>
            <kbd className="shell-search-kbd">↵</kbd>
            {texts.open}
          </span>
          <span>
            <kbd className="shell-search-kbd">esc</kbd>
            {texts.close}
          </span>
        </span>
      </footer>
    </Command>
  )
}

/** The words typed, marked where they occur in a title or line, accents and case aside. */
function Highlight({ text, words }: { text: string; words: string[] }) {
  if (words.length === 0 || !text) return <>{text}</>
  // The normalized text, and for each of its characters the character it came from.
  let flat = ""
  const from: number[] = []
  for (let index = 0; index < text.length; index++) {
    const part = normalize(text[index]!)
    flat += part
    for (let k = 0; k < part.length; k++) from.push(index)
  }
  const marked = new Array<boolean>(text.length).fill(false)
  for (const word of words) {
    let at = flat.indexOf(word)
    while (at !== -1) {
      for (let k = at; k < at + word.length; k++) marked[from[k]!] = true
      at = flat.indexOf(word, at + word.length)
    }
  }
  if (!marked.includes(true)) return <>{text}</>
  const parts: ReactNode[] = []
  let start = 0
  for (let index = 1; index <= text.length; index++) {
    if (index === text.length || marked[index] !== marked[start]) {
      const piece = text.slice(start, index)
      parts.push(marked[start] ? <mark key={start}>{piece}</mark> : piece)
      start = index
    }
  }
  return <>{parts}</>
}

function Heading({ label, pending }: { label: string; pending: boolean }) {
  return (
    <span className="shell-search-heading">
      {label}
      {pending && <Spinner className="size-3" />}
    </span>
  )
}
