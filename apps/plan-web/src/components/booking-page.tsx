import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react"
import { ArrowLeft01Icon, ArrowRight01Icon, Clock01Icon, Location01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { Link, useParams } from "react-router"
import { MAX_BOOKING_NAME, MAX_BOOKING_TEXT, type BookingPage as Page } from "@even/mail-core/booking"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@even/ui/components/alert-dialog"
import { Button } from "@even/ui/components/button"
import { EvenBrand } from "@even/ui/components/even-brand"
import { Input } from "@even/ui/components/input"
import { Label } from "@even/ui/components/label"
import { Spinner } from "@even/ui/components/spinner"
import { Textarea } from "@even/ui/components/textarea"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"
import { ApiError, errorText } from "@/lib/api"
import { useBook, useBooking, useBookingPage, useBookingSlots, useCancelBooking } from "@/lib/booking"
import { addDays, addMonths, dayKey, localTimeZone, sameDay, startOfDay, startOfMonth, viewDays } from "@/lib/dates"

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function useTitle(title: string | undefined) {
  useEffect(() => {
    if (title) document.title = `${title} · Even`
  }, [title])
}

/** The page around everything here: the brand above, one panel in the middle. */
function Frame({ children, narrow }: { children: ReactNode; narrow?: boolean }) {
  return (
    <div className="book-layout">
      {/* The brand stands above the panel's own edge, whichever width it has. */}
      <div className={cn("book-column", narrow && "is-narrow")}>
        <header className="book-brand">
          <EvenBrand />
        </header>
        <main className="book-panel">{children}</main>
      </div>
    </div>
  )
}

function Notice({ title, body, children }: { title: string; body?: string; children?: ReactNode }) {
  return (
    <Frame narrow>
      <div className="book-notice">
        <h1>{title}</h1>
        {body && <p>{body}</p>}
        {children}
      </div>
    </Frame>
  )
}

function Loading() {
  return (
    <Frame narrow>
      <div className="book-loading">
        <Spinner />
      </div>
    </Frame>
  )
}

function Fact({ icon, children }: { icon: IconSvgElement; children: ReactNode }) {
  return (
    <p className="book-fact">
      <HugeiconsIcon icon={icon} strokeWidth={2} aria-hidden="true" />
      <span>{children}</span>
    </p>
  )
}

/** "maandag 21 december 2026" and "10:00 – 10:30" on this device's clock. */
function useWhen() {
  const { locale } = useI18n()
  return useMemo(() => {
    const day = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
    const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" })
    return {
      day: (date: Date) => day.format(date),
      time: (date: Date) => time.format(date),
      span: (start: Date, end: Date) => `${time.format(start)} – ${time.format(end)}`,
    }
  }, [locale])
}

/** What the appointment is, beside the times and the form. */
function About({ page, start }: { page: Page; start?: Date }) {
  const t = useI18n().t.book
  const when = useWhen()
  return (
    <aside className="book-about">
      <p className="book-host">{page.host}</p>
      <h1>{page.name}</h1>
      <div className="book-facts">
        <Fact icon={Clock01Icon}>
          {start ? (
            <>
              {when.day(start)}
              <br />
              {when.span(start, new Date(start.getTime() + page.duration * 60_000))}
            </>
          ) : (
            t.minutes(page.duration)
          )}
        </Fact>
        {page.location && <Fact icon={Location01Icon}>{page.location}</Fact>}
      </div>
      {page.description && <p className="book-description">{page.description}</p>}
    </aside>
  )
}

/** A month to pick a day in: only the days with a time left can be chosen. */
function Days({
  shown,
  open,
  selected,
  canGoBack,
  canGoOn,
  loading,
  onStep,
  onPick,
}: {
  shown: Date
  /** Day keys with a time left. */
  open: Set<string>
  selected: Date | null
  canGoBack: boolean
  canGoOn: boolean
  loading: boolean
  onStep: (direction: 1 | -1) => void
  onPick: (day: Date) => void
}) {
  const { t, locale } = useI18n()
  const cells = viewDays("month", shown)
  const title = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(shown)
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" })
  const today = new Date()
  return (
    <div className="book-days">
      <div className="book-days-head">
        <h2>{title}</h2>
        {loading && <Spinner className="size-3.5 text-muted-foreground" />}
        <span className="flex-1" />
        <Button variant="ghost" size="icon-sm" aria-label={t.shell.previous} disabled={!canGoBack} onClick={() => onStep(-1)}>
          <HugeiconsIcon icon={ArrowLeft01Icon} strokeWidth={2} aria-hidden="true" />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={t.shell.next} disabled={!canGoOn} onClick={() => onStep(1)}>
          <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} aria-hidden="true" />
        </Button>
      </div>
      <div className="book-days-grid">
        {cells.slice(0, 7).map((day) => (
          <span key={`h${day.getDay()}`} className="book-weekday" aria-hidden="true">
            {weekday.format(day)}
          </span>
        ))}
        {cells.map((day) => {
          // The month itself; the days around it are left empty, so each day shows once.
          if (day.getMonth() !== shown.getMonth()) return <span key={day.toISOString()} />
          const free = open.has(dayKey(day))
          return (
            <button
              key={day.toISOString()}
              type="button"
              disabled={!free}
              aria-pressed={selected ? sameDay(day, selected) : false}
              aria-label={day.toLocaleDateString(locale, { dateStyle: "full" })}
              className={cn(
                "book-day",
                free && "is-free",
                selected && sameDay(day, selected) && "is-selected",
                sameDay(day, today) && "is-today"
              )}
              onClick={() => onPick(day)}
            >
              {day.getDate()}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** The page behind a booking link: pick a day, a time, and say who you are. */
export function BookingPage() {
  const { slug = "" } = useParams()
  const { t: all } = useI18n()
  const t = all.book
  const when = useWhen()
  const pageQuery = useBookingPage(slug)
  const page = pageQuery.data
  useTitle(page && `${page.name} · ${page.host}`)

  const [shown, setShown] = useState(() => startOfMonth(new Date()))
  const [day, setDay] = useState<Date | null>(null)
  const [start, setStart] = useState<Date | null>(null)
  const [done, setDone] = useState<{ token: string; start: Date; email: string } | null>(null)
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [note, setNote] = useState("")
  const [error, setError] = useState<string | null>(null)

  const from = useMemo(() => viewDays("month", shown)[0]!, [shown])
  const to = useMemo(() => addDays(from, 42), [from])
  const slotsQuery = useBookingSlots(slug, from, to, Boolean(page) && !done)
  const book = useBook(slug)

  // The times of each day on this device's clock, the month in view only.
  const byDay = useMemo(() => {
    const days = new Map<string, Date[]>()
    for (const iso of slotsQuery.data?.slots ?? []) {
      const time = new Date(iso)
      if (time.getMonth() !== shown.getMonth()) continue
      const key = dayKey(time)
      days.set(key, [...(days.get(key) ?? []), time])
    }
    return days
  }, [slotsQuery.data, shown])
  const open = useMemo(() => new Set(byDay.keys()), [byDay])

  // The first day with a time opens by itself; so does the next one when the chosen day fills up.
  const firstOpen = [...byDay.keys()].sort()[0]
  useEffect(() => {
    if (!firstOpen || (day && open.has(dayKey(day)))) return
    setDay(startOfDay(new Date(`${firstOpen}T00:00`)))
  }, [firstOpen, day, open])

  if (pageQuery.isPending) return <Loading />
  if (!page) {
    const gone = pageQuery.error instanceof ApiError && pageQuery.error.status === 404
    return gone ? (
      <Notice title={t.goneTitle} body={t.goneBody} />
    ) : (
      <Notice title={t.failedTitle} body={errorText(pageQuery.error)}>
        <Button variant="outline" onClick={() => void pageQuery.refetch()}>
          {t.retry}
        </Button>
      </Notice>
    )
  }

  if (done)
    return (
      <Frame>
        <About page={page} start={done.start} />
        <section className="book-step book-done">
          <h2>{t.doneTitle}</h2>
          <p>{t.doneBody(done.email)}</p>
          <Button asChild variant="outline">
            <Link to={`/booking/${done.token}`}>{t.manage}</Link>
          </Button>
        </section>
      </Frame>
    )

  const now = new Date()
  const canGoBack = shown > startOfMonth(now)
  const canGoOn = addMonths(shown, 1) <= addDays(now, page.daysAhead)
  const step = (direction: 1 | -1) => {
    setShown(addMonths(shown, direction))
    setDay(null)
  }
  const times = day ? (byDay.get(dayKey(day)) ?? []) : []

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!start || book.isPending) return
    if (!name.trim()) return setError(t.noName)
    if (!EMAIL.test(email.trim())) return setError(t.badEmail)
    setError(null)
    book.mutate(
      { start: start.toISOString(), name: name.trim(), email: email.trim(), note: note.trim(), timeZone: localTimeZone() },
      {
        onSuccess: ({ token }) => setDone({ token, start, email: email.trim() }),
        onError: (failure) => {
          setError(errorText(failure))
          // Someone else was first: back to the times, which are being read again.
          if (failure instanceof ApiError && failure.body?.taken) setStart(null)
        },
      }
    )
  }

  if (start)
    return (
      <Frame>
        <About page={page} start={start} />
        <form className="book-step book-form" onSubmit={submit}>
          <h2>{t.detailsTitle}</h2>
          <div className="plan-field">
            <Label htmlFor="book-name">{t.name}</Label>
            <Input
              id="book-name"
              autoComplete="name"
              autoFocus
              maxLength={MAX_BOOKING_NAME}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="plan-field">
            <Label htmlFor="book-email">{t.email}</Label>
            <Input
              id="book-email"
              type="email"
              autoComplete="email"
              maxLength={320}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <div className="plan-field">
            <Label htmlFor="book-note">{t.note}</Label>
            <Textarea id="book-note" rows={4} maxLength={MAX_BOOKING_TEXT} value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="book-form-foot">
            <Button type="button" variant="ghost" disabled={book.isPending} onClick={() => setStart(null)}>
              {t.back}
            </Button>
            <Button type="submit" disabled={book.isPending}>
              {book.isPending && <Spinner />}
              {t.confirm}
            </Button>
          </div>
        </form>
      </Frame>
    )

  return (
    <Frame>
      <About page={page} />
      <section className="book-step book-pick">
        <Days
          shown={shown}
          open={open}
          selected={day}
          canGoBack={canGoBack}
          canGoOn={canGoOn}
          loading={slotsQuery.isFetching}
          onStep={step}
          onPick={setDay}
        />
        <div className="book-times">
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {slotsQuery.isError ? (
            <p className="book-quiet">{errorText(slotsQuery.error)}</p>
          ) : slotsQuery.isPending ? null : open.size === 0 ? (
            <>
              <p className="book-quiet">{t.noneThisMonth}</p>
              {canGoOn && (
                <Button variant="outline" size="sm" onClick={() => step(1)}>
                  {t.nextMonth}
                </Button>
              )}
            </>
          ) : (
            day && (
              <>
                <h2>{when.day(day)}</h2>
                <div className="book-time-list">
                  {times.map((time) => (
                    <button
                      key={time.toISOString()}
                      type="button"
                      className="book-time"
                      onClick={() => {
                        setError(null)
                        setStart(time)
                      }}
                    >
                      {when.time(time)}
                    </button>
                  ))}
                </div>
              </>
            )
          )}
          <p className="book-zone">{t.zone(localTimeZone().replace(/_/g, " "))}</p>
        </div>
      </section>
    </Frame>
  )
}

/** Behind the link in a guest's confirmation: what was planned, and taking it back. */
export function BookingManagePage() {
  const { token = "" } = useParams()
  const t = useI18n().t.book
  const when = useWhen()
  const query = useBooking(token)
  const cancel = useCancelBooking(token)
  const [asking, setAsking] = useState(false)
  const booking = query.data
  useTitle(booking && `${booking.name} · ${booking.host}`)

  if (query.isPending) return <Loading />
  if (!booking) {
    const gone = query.error instanceof ApiError && query.error.status === 404
    return gone ? (
      <Notice title={t.appointmentGoneTitle} body={t.appointmentGoneBody} />
    ) : (
      <Notice title={t.failedTitle} body={errorText(query.error)}>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t.retry}
        </Button>
      </Notice>
    )
  }

  const start = new Date(booking.start)
  const end = new Date(booking.end)
  const past = start <= new Date()
  return (
    <Frame narrow>
      <div className="book-manage">
        <p className="book-host">{booking.host}</p>
        <h1 className={cn(booking.canceled && "is-canceled")}>{booking.name}</h1>
        <div className="book-facts">
          <Fact icon={Clock01Icon}>
            {when.day(start)}
            <br />
            {when.span(start, end)}
          </Fact>
          {booking.location && <Fact icon={Location01Icon}>{booking.location}</Fact>}
        </div>
        {booking.canceled ? (
          <p className="book-state">{t.canceled}</p>
        ) : past ? (
          <p className="book-state">{t.past}</p>
        ) : (
          <p className="book-quiet">{t.changeHint}</p>
        )}
        {cancel.isError && (
          <p role="alert" className="text-sm text-destructive">
            {errorText(cancel.error)}
          </p>
        )}
        <div className="book-form-foot">
          {booking.canceled && booking.slug && (
            <Button asChild>
              <Link to={`/book/${booking.slug}`}>{t.again}</Link>
            </Button>
          )}
          {!booking.canceled && !past && (
            <Button variant="outline" disabled={cancel.isPending} onClick={() => setAsking(true)}>
              {cancel.isPending && <Spinner />}
              {t.cancel}
            </Button>
          )}
        </div>
      </div>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.cancelTitle}</AlertDialogTitle>
            <AlertDialogDescription>{t.cancelBody(booking.host)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.keep}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => cancel.mutate()}>
              {t.cancel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Frame>
  )
}
