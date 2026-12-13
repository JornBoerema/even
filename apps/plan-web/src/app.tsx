import { useCallback, useEffect, useMemo, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import {
  Add01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Calendar03Icon,
  CalendarCheckIn01Icon,
  Calendar01Icon,
  Calendar02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type {
  CalendarEvent,
  LinkableMailbox,
} from "@even/mail-core/calendar-types"
import { Button } from "@even/ui/components/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@even/ui/components/empty"
import { ProviderLogo } from "@even/ui/components/social-providers"
import { Spinner } from "@even/ui/components/spinner"
import { useAppSwitcher } from "@even/ui/components/app-switcher"
import { useSearchCommands } from "@even/ui/components/shell-search"
import { useLocation, useNavigate } from "react-router"
import {
  isTypingTarget,
  shortcutOf,
  useShortcutHints,
  type ShortcutId,
} from "@even/ui/lib/shortcuts"
import { cn } from "@even/ui/lib/utils"
import { AppleConnectDialog } from "@/components/apple-connect"
import {
  EventDetails,
  EventForm,
  movedInput,
  type PanelState,
} from "@/components/event-panel"
import { EventPopover } from "@/components/event-popover"
import { MonthGrid } from "@/components/month-grid"
import { PlanSidebar } from "@/components/sidebar"
import { TimeGrid } from "@/components/time-grid"
import { useI18n } from "@/i18n"
import { ApiError } from "@/lib/api"
import { authClient } from "@/lib/auth-client"
import {
  connectCalendar,
  eventKey,
  refOf,
  useCalendarAccounts,
  useMailboxCalendars,
  useEventActions,
  useEventColor,
  useEvents,
  usePlanRefresh,
  useShownCalendars,
} from "@/lib/calendar"
import {
  addDays,
  addMinutes,
  dayKey,
  startOfDay,
  stepView,
  viewDays,
  type ViewKind,
} from "@/lib/dates"

const VIEW_KEY = "even.plan.view"

function storedView(): ViewKind {
  try {
    const value = localStorage.getItem(VIEW_KEY)
    if (value === "day" || value === "week" || value === "month") return value
  } catch {
    // Week then.
  }
  return "week"
}

/** ISO week number: the week with the year's first Thursday is week 1. */
function isoWeek(date: Date) {
  const day = new Date(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  )
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7))
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1)
  return Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7)
}

/** A dialog or a menu keeps its keys; typing in a field keeps the plain ones (see shortcutOf). */
function layered(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    Boolean(target.closest("[role=dialog], [role=menu], [role=listbox]"))
  )
}

const PLAN_SHORTCUTS = [
  "plan.today",
  "plan.day",
  "plan.week",
  "plan.month",
  "plan.new",
  "plan.previous",
  "plan.next",
] as const satisfies readonly ShortcutId[]

/** A Google or Microsoft connect flow came back here: say how it went, then clear the address. */
function useConnectResult() {
  const t = useI18n().t.connect
  const queryClient = useQueryClient()
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const error = params.get("error")
    if (!params.has("connected") && !error) return
    if (params.has("connected")) {
      toast.success(t.connected)
      void queryClient.invalidateQueries({ queryKey: ["plan"] })
    } else
      toast.error(
        error === "denied"
          ? t.denied
          : error === "admin_consent"
            ? t.adminConsent
            : t.failed
      )
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname
    )
  }, [queryClient, t])
}

/** Even plannen comes with Even mailen: the same invitation or subscription lets you in. */
function NoAccess() {
  const t = useI18n().t.empty
  const switcher = useAppSwitcher()
  return (
    <Empty className="plan-empty">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <HugeiconsIcon
            icon={Calendar03Icon}
            strokeWidth={2}
            aria-hidden="true"
          />
        </EmptyMedia>
        <EmptyTitle>{t.noAccessTitle}</EmptyTitle>
        <EmptyDescription>{t.noAccessBody}</EmptyDescription>
      </EmptyHeader>
      {switcher && (
        <EmptyContent>
          <Button onClick={() => switcher.onSelect("mail")}>
            {t.openMail}
          </Button>
        </EmptyContent>
      )}
    </Empty>
  )
}

function NoCalendars({
  allow,
  mailboxes,
  onConnectApple,
}: {
  allow: unknown[]
  mailboxes: LinkableMailbox[]
  onConnectApple: () => void
}) {
  const t = useI18n().t.empty
  const { link } = useMailboxCalendars()
  const choose = allow.length === 0 && mailboxes.length > 0
  return (
    <Empty className="plan-empty">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <HugeiconsIcon
            icon={Calendar03Icon}
            strokeWidth={2}
            aria-hidden="true"
          />
        </EmptyMedia>
        <EmptyTitle>
          {allow.length > 0 ? t.allowTitle : choose ? t.chooseTitle : t.title}
        </EmptyTitle>
        <EmptyDescription>
          {allow.length > 0 ? t.allowBody : choose ? t.chooseBody : t.body}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {mailboxes.length > 0 && (
          <div className="flex w-full max-w-sm flex-col gap-2">
            {mailboxes.map((mailbox) => (
              <Button
                key={mailbox.id}
                variant="outline"
                disabled={link.isPending}
                onClick={() => link.mutate(mailbox)}
              >
                <ProviderLogo
                  provider={
                    mailbox.provider === "gmail" ? "google" : "microsoft"
                  }
                  mono
                  className="size-3.5"
                />
                <span className="min-w-0 truncate">{mailbox.email}</span>
              </Button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            variant={mailboxes.length > 0 ? "outline" : "default"}
            onClick={() => void connectCalendar("outlook")}
          >
            {t.outlook}
          </Button>
          <Button
            variant="outline"
            onClick={() => void connectCalendar("gmail")}
          >
            {t.google}
          </Button>
          <Button variant="outline" onClick={onConnectApple}>
            {t.apple}
          </Button>
        </div>
      </EmptyContent>
    </Empty>
  )
}

function PlanApp() {
  const { t, locale } = useI18n()
  useConnectResult()
  usePlanRefresh()
  const [kind, setKindState] = useState<ViewKind>(storedView)
  const [date, setDate] = useState(() => startOfDay(new Date()))
  const [panel, setPanel] = useState<PanelState | null>(null)
  // The iCloud dialog: open for a new account, or for one whose password stopped working.
  const [apple, setApple] = useState<{ email?: string } | null>(null)
  const connectApple = useCallback((email?: string) => setApple({ email }), [])
  const setKind = useCallback((next: ViewKind) => {
    setKindState(next)
    try {
      localStorage.setItem(VIEW_KEY, next)
    } catch {
      // Week again next time.
    }
  }, [])

  const accountsQuery = useCalendarAccounts()
  const accounts = useMemo(
    () => accountsQuery.data?.accounts ?? [],
    [accountsQuery.data]
  )
  const mailboxes = useMemo(
    () => accountsQuery.data?.mailboxes ?? [],
    [accountsQuery.data]
  )
  const readable = accounts.some((account) => account.state === "ok")
  const { isShown, toggle, hidden } = useShownCalendars(accounts)
  const color = useEventColor(accounts)
  const actions = useEventActions()

  const days = useMemo(() => viewDays(kind, date), [kind, date])
  const from = days[0]!
  const to = addDays(days[days.length - 1]!, 1)
  const eventsQuery = useEvents(from, to, hidden, readable)
  const events = eventsQuery.data?.events ?? []

  // Invitations still to answer, from today on.
  const today = startOfDay(new Date())
  const invitationsQuery = useEvents(
    today,
    addDays(today, 60),
    hidden,
    readable
  )
  const invitations = useMemo(
    () =>
      (invitationsQuery.data?.events ?? []).filter(
        (event) => event.myResponse === "needsAction"
      ),
    [invitationsQuery.data]
  )

  // The panel shows the newest version of its event, once a read brings one.
  const shownEvent = useMemo(() => {
    if (!panel || panel.mode === "create") return null
    const key = eventKey(panel.event)
    return (
      [...events, ...(invitationsQuery.data?.events ?? [])].find(
        (event) => eventKey(event) === key
      ) ?? panel.event
    )
  }, [panel, events, invitationsQuery.data])
  const selectedKey = shownEvent ? eventKey(shownEvent) : null
  // What the card stands beside: the event, or the time a new one is planned for.
  const anchor = !panel
    ? null
    : panel.mode === "create"
      ? panel.allDay || kind === "month"
        ? `[data-day="${dayKey(panel.start)}"]`
        : ".plan-draft"
      : `[data-event-key="${CSS.escape(selectedKey ?? eventKey(panel.event))}"]`

  const openDay = useCallback(
    (day: Date) => {
      setDate(startOfDay(day))
      setKind("day")
    },
    [setKind]
  )
  const newEvent = useCallback(() => {
    const start = new Date()
    start.setMinutes(Math.ceil(start.getMinutes() / 30) * 30, 0, 0)
    // Today's next half hour, or nine o'clock on the day in view.
    const begin =
      kind === "day" &&
      startOfDay(date).getTime() !== startOfDay(new Date()).getTime()
        ? addMinutes(date, 9 * 60)
        : start
    setPanel({
      mode: "create",
      start: begin,
      end: addMinutes(begin, 60),
      allDay: false,
    })
  }, [kind, date])

  const reschedule = useCallback(
    (event: CalendarEvent, start: Date, end: Date) => {
      const optimistic = {
        ...event,
        start: start.toISOString(),
        end: end.toISOString(),
      }
      actions.update.mutate({
        ref: refOf(event),
        event: movedInput(event, start, end),
        optimistic,
      })
    },
    [actions.update]
  )

  // The shell's search opens an event here (`?date=2026-12-09&event=<key>`): its day
  // comes into view, and the event's card opens once the day's events are read.
  const location = useLocation()
  const navigate = useNavigate()
  const [wanted, setWanted] = useState<string | null>(null)
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const day = params.get("date")
    const key = params.get("event")
    if (!day && !key) return
    if (day && /^\d{4}-\d{2}-\d{2}$/.test(day))
      setDate(startOfDay(new Date(`${day}T00:00`)))
    setPanel(null)
    setWanted(key)
    navigate("/", { replace: true })
  }, [location.search, navigate])
  useEffect(() => {
    if (!wanted || eventsQuery.isFetching || !eventsQuery.data) return
    const found = eventsQuery.data.events.find(
      (event) => eventKey(event) === wanted
    )
    if (found) setPanel({ mode: "view", event: found })
    setWanted(null)
  }, [wanted, eventsQuery.isFetching, eventsQuery.data])

  const icon = (svg: typeof Calendar03Icon) => (
    <HugeiconsIcon icon={svg} strokeWidth={2} aria-hidden="true" />
  )
  useSearchCommands("plan", [
    {
      id: "new",
      label: t.shell.newEvent,
      icon: icon(Add01Icon),
      run: newEvent,
    },
    {
      id: "today",
      label: t.shell.today,
      icon: icon(CalendarCheckIn01Icon),
      run: () => setDate(startOfDay(new Date())),
    },
    {
      id: "day",
      label: t.shell.day,
      icon: icon(Calendar01Icon),
      current: kind === "day",
      run: () => setKind("day"),
    },
    {
      id: "week",
      label: t.shell.week,
      icon: icon(Calendar02Icon),
      current: kind === "week",
      run: () => setKind("week"),
    },
    {
      id: "month",
      label: t.shell.month,
      icon: icon(Calendar03Icon),
      current: kind === "month",
      run: () => setKind("month"),
    },
  ])

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (layered(event.target)) return
      const plain = !(event.metaKey || event.ctrlKey || event.altKey)
      const handled = (() => {
        if (
          event.key === "Escape" &&
          plain &&
          !isTypingTarget(event.target) &&
          panel
        )
          return (setPanel(null), true)
        // Which keys these are, the person chooses in the settings.
        switch (shortcutOf(event, PLAN_SHORTCUTS)) {
          case "plan.today":
            return (setDate(startOfDay(new Date())), true)
          case "plan.day":
            return (setKind("day"), true)
          case "plan.week":
            return (setKind("week"), true)
          case "plan.month":
            return (setKind("month"), true)
          case "plan.new":
            return (newEvent(), true)
          case "plan.previous":
            return (setDate((current) => stepView(kind, current, -1)), true)
          case "plan.next":
            return (setDate((current) => stepView(kind, current, 1)), true)
          default:
            return false
        }
      })()
      if (handled) event.preventDefault()
    }
    window.addEventListener("keydown", keydown)
    return () => window.removeEventListener("keydown", keydown)
  }, [kind, panel, newEvent, setKind])

  const title =
    kind === "day"
      ? new Intl.DateTimeFormat(locale, {
          weekday: "long",
          day: "numeric",
          month: "long",
          year: "numeric",
        }).format(date)
      : new Intl.DateTimeFormat(locale, {
          month: "long",
          year: "numeric",
        }).format(kind === "week" ? days[3]! : date)
  const failed = (eventsQuery.data?.failed.length ?? 0) > 0
  const needsAccess = accounts.filter(
    (account) => account.state === "needs_access" || account.state === "reauth"
  )
  const hint = useShortcutHints()
  const views: { kind: ViewKind; label: string; key: string | undefined }[] = [
    { kind: "day", label: t.shell.day, key: hint("plan.day") },
    { kind: "week", label: t.shell.week, key: hint("plan.week") },
    { kind: "month", label: t.shell.month, key: hint("plan.month") },
  ]

  return (
    <div className="workspace-shell plan-shell max-lg:grid-cols-[minmax(0,1fr)]!">
      <PlanSidebar
        date={date}
        days={kind === "month" ? [] : days}
        accounts={accounts}
        mailboxes={mailboxes}
        invitations={invitations}
        isShown={isShown}
        onToggle={toggle}
        onPickDay={(day) => setDate(startOfDay(day))}
        onNewEvent={newEvent}
        onOpenEvent={(event) => {
          setDate(
            startOfDay(
              new Date(event.allDay ? `${event.start}T00:00` : event.start)
            )
          )
          setPanel({ mode: "view", event })
        }}
        onConnectApple={connectApple}
        selectedKey={selectedKey}
      />
      <main className="plan-main">
        <div className="plan-body">
          <section
            className="floating-panel plan-view-area"
            onPointerDownCapture={(event) => {
              // With an event's card open, a click on the empty calendar closes it
              // rather than starting a new event at once.
              if (panel?.mode !== "view" || !(event.target instanceof Element))
                return
              if (event.target.closest("[data-event-key], button, a")) return
              if (
                !event.target.closest(
                  ".plan-columns, .plan-month-body, .plan-allday"
                )
              )
                return
              event.stopPropagation()
              setPanel(null)
            }}
          >
            <header className="plan-toolbar">
              <div className="plan-heading">
                <h1 className="plan-title">{title}</h1>
                {kind === "week" && (
                  <span className="plan-week">
                    {t.shell.weekNumber(isoWeek(date))}
                  </span>
                )}
                {eventsQuery.isFetching && (
                  <Spinner className="size-3.5 text-muted-foreground" />
                )}
              </div>
              <div className="plan-controls">
                <div className="plan-step">
                  <Button
                    variant="outline"
                    size="sm"
                    aria-keyshortcuts={hint("plan.today")}
                    onClick={() => setDate(startOfDay(new Date()))}
                  >
                    {t.shell.today}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t.shell.previous}
                    onClick={() => setDate(stepView(kind, date, -1))}
                  >
                    <HugeiconsIcon
                      icon={ArrowLeft01Icon}
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t.shell.next}
                    onClick={() => setDate(stepView(kind, date, 1))}
                  >
                    <HugeiconsIcon
                      icon={ArrowRight01Icon}
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  </Button>
                </div>
                <div
                  className="plan-views"
                  role="radiogroup"
                  aria-label={t.shell.views}
                >
                  {views.map((view) => (
                    <button
                      key={view.kind}
                      type="button"
                      role="radio"
                      aria-checked={kind === view.kind}
                      aria-keyshortcuts={view.key}
                      title={
                        view.key ? `${view.label} (${view.key})` : view.label
                      }
                      className={cn(
                        "plan-view",
                        kind === view.kind && "is-active"
                      )}
                      onClick={() => setKind(view.kind)}
                    >
                      {view.label}
                    </button>
                  ))}
                </div>
              </div>
            </header>
            {failed && <p className="plan-notice">{t.shell.someFailed}</p>}
            {accountsQuery.isPending ? (
              <div className="plan-loading">
                <Spinner />
                <span>{t.shell.loading}</span>
              </div>
            ) : isNoAccess(accountsQuery.error) ? (
              <NoAccess />
            ) : !readable ? (
              <NoCalendars
                allow={needsAccess.filter(
                  (account) => account.provider !== "icloud"
                )}
                mailboxes={mailboxes}
                onConnectApple={connectApple}
              />
            ) : kind === "month" ? (
              <MonthGrid
                days={days}
                month={date.getMonth()}
                events={events}
                color={color}
                selectedKey={selectedKey}
                onSelect={(event) => setPanel({ mode: "view", event })}
                onCreate={(start, end, allDay) =>
                  setPanel({ mode: "create", start, end, allDay })
                }
                onOpenDay={openDay}
              />
            ) : (
              <TimeGrid
                key={kind}
                days={days}
                events={events}
                color={color}
                selectedKey={selectedKey}
                onSelect={(event) => setPanel({ mode: "view", event })}
                onCreate={(start, end, allDay) =>
                  setPanel({ mode: "create", start, end, allDay })
                }
                onReschedule={reschedule}
                onOpenDay={openDay}
                draft={panel?.mode === "create" ? panel : null}
              />
            )}
          </section>
          {panel && (
            <EventPopover
              anchor={anchor}
              label={
                panel.mode === "view" ? shownEvent?.title : t.form.newTitle
              }
            >
              {panel.mode === "view" && shownEvent ? (
                <EventDetails
                  key={selectedKey}
                  event={shownEvent}
                  accounts={accounts}
                  color={color(shownEvent)}
                  onEdit={() => setPanel({ mode: "edit", event: shownEvent })}
                  onClose={() => setPanel(null)}
                />
              ) : panel.mode !== "view" ? (
                <EventForm
                  key={
                    panel.mode === "edit"
                      ? `edit:${selectedKey}`
                      : `new:${panel.start.toISOString()}`
                  }
                  state={
                    panel.mode === "edit" && shownEvent
                      ? { mode: "edit", event: shownEvent }
                      : panel
                  }
                  accounts={accounts}
                  onDone={(saved) =>
                    setPanel(
                      saved
                        ? { mode: "view", event: saved }
                        : panel.mode === "edit"
                          ? { mode: "view", event: panel.event }
                          : null
                    )
                  }
                />
              ) : null}
            </EventPopover>
          )}
        </div>
      </main>
      {apple && (
        <AppleConnectDialog
          email={apple.email}
          onClose={() => setApple(null)}
        />
      )}
    </div>
  )
}

/** Even plannen once signed in; the shell handles signing in, so a lost session reloads. */
export function Root() {
  const { data, isPending, error } = authClient.useSession()
  useEffect(() => {
    if (!isPending && !data && !error) window.location.reload()
  }, [data, isPending, error])
  if (!data) return null
  return <PlanApp />
}

const isNoAccess = (error: unknown) =>
  error instanceof ApiError &&
  error.status === 403 &&
  Boolean(error.body?.noAccess)
