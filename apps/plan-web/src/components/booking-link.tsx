import { useMemo, useState, type FormEvent } from "react"
import { toast } from "sonner"
import { webOrigin } from "@even/auth/client"
import {
  BOOKING_BUFFERS,
  BOOKING_DURATIONS,
  BOOKING_NOTICES,
  BOOKING_SLUG,
  BOOKING_WINDOWS,
  DEFAULT_BOOKING_HOURS,
  MAX_BOOKING_NAME,
  MAX_BOOKING_TEXT,
  bookingSlug,
  type BookingLinkView,
} from "@even/mail-core/booking"
import type { CalendarAccountView } from "@even/mail-core/calendar-types"
import { Button } from "@even/ui/components/button"
import { Checkbox } from "@even/ui/components/checkbox"
import { TimePicker } from "@even/ui/components/date-picker"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@even/ui/components/dialog"
import { Input } from "@even/ui/components/input"
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@even/ui/components/input-group"
import { Label } from "@even/ui/components/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@even/ui/components/select"
import { Spinner } from "@even/ui/components/spinner"
import { Switch } from "@even/ui/components/switch"
import { Textarea } from "@even/ui/components/textarea"
import { useI18n } from "@/i18n"
import { ApiError, errorText } from "@/lib/api"
import { authClient } from "@/lib/auth-client"
import { useBookingLinkActions } from "@/lib/booking"
import { accountColor, calendarKey, readDefaultCalendar } from "@/lib/calendar"
import { localTimeZone } from "@/lib/dates"

/** Puts the page's address on the clipboard; says so, or shows the address when that isn't allowed. */
export async function copyBookingLink(url: string, copied: string) {
  try {
    await navigator.clipboard.writeText(url)
    toast.success(copied)
  } catch {
    toast.message(url)
  }
}

/** The sorted values of a choice, with the link's own when it isn't one of them. */
const withOwn = (values: readonly number[], own: number) =>
  values.includes(own) ? [...values] : [...values, own].sort((a, b) => a - b)

type Day = { on: boolean; from: string; to: string }

/** Monday first: the week as the form shows it, one stretch a day. */
function weekOf(link?: BookingLinkView): Day[] {
  const hours = link?.hours ?? DEFAULT_BOOKING_HOURS
  return Array.from({ length: 7 }, (_, index) => {
    const found = hours.find((entry) => entry.day === index + 1)
    return found ? { on: true, from: found.from, to: found.to } : { on: false, from: "09:00", to: "17:00" }
  })
}

/**
 * Makes a booking link, or with `link` changes it: what it is called, how long
 * an appointment takes, when it may fall and which calendar it goes in.
 */
export function BookingLinkDialog({
  link,
  accounts,
  onClose,
}: {
  link?: BookingLinkView
  accounts: CalendarAccountView[]
  onClose: () => void
}) {
  const { t: all, locale } = useI18n()
  const t = all.booking
  const { save } = useBookingLinkActions()
  const session = authClient.useSession()
  const firstName = session.data?.user.name.trim().split(/\s+/)[0] ?? ""

  const writable = useMemo(
    () =>
      accounts.flatMap((account) =>
        account.calendars.filter((calendar) => calendar.canEdit).map((calendar) => ({ account, calendar }))
      ),
    [accounts]
  )
  const [name, setName] = useState(link?.name ?? "")
  // The address follows the name until the person writes one themselves.
  const [slug, setSlug] = useState(link?.slug ?? "")
  const [ownSlug, setOwnSlug] = useState(Boolean(link))
  const [duration, setDuration] = useState(link?.duration ?? 30)
  const [week, setWeek] = useState(() => weekOf(link))
  const [target, setTarget] = useState(() => {
    const keys = writable.map(({ calendar }) => calendarKey(calendar.accountId, calendar.id))
    if (link && keys.includes(calendarKey(link.accountId, link.calendarId))) return calendarKey(link.accountId, link.calendarId)
    const chosen = readDefaultCalendar()
    if (chosen && keys.includes(chosen)) return chosen
    const primary = writable.find(({ calendar }) => calendar.primary)?.calendar
    return primary ? calendarKey(primary.accountId, primary.id) : (keys[0] ?? "")
  })
  const [location, setLocation] = useState(link?.location ?? "")
  const [description, setDescription] = useState(link?.description ?? "")
  const [buffer, setBuffer] = useState(link?.buffer ?? 0)
  const [noticeHours, setNoticeHours] = useState(link?.noticeHours ?? 4)
  const [daysAhead, setDaysAhead] = useState(link?.daysAhead ?? 30)
  const [active, setActive] = useState(link?.active ?? true)
  const [error, setError] = useState<string | null>(null)

  const timeZone = link?.timeZone ?? localTimeZone()
  const weekday = useMemo(() => new Intl.DateTimeFormat(locale, { weekday: "long" }), [locale])
  // 5 January 2026 is a Monday.
  const dayName = (index: number) => weekday.format(new Date(2026, 0, 5 + index))
  const setDay = (index: number, change: Partial<Day>) =>
    setWeek((current) => current.map((day, other) => (other === index ? { ...day, ...change } : day)))

  const changeName = (value: string) => {
    setName(value)
    if (!ownSlug) setSlug(bookingSlug(`${firstName} ${value}`))
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (save.isPending) return
    const hours = week.flatMap((day, index) => (day.on ? [{ day: index + 1, from: day.from, to: day.to }] : []))
    const chosen = writable.find(({ calendar }) => calendarKey(calendar.accountId, calendar.id) === target)
    const problem = !name.trim()
      ? t.noName
      : !BOOKING_SLUG.test(slug)
        ? t.badSlug
        : hours.length === 0
          ? t.noHours
          : hours.some((entry) => entry.from >= entry.to)
            ? t.badHours
            : !chosen
              ? all.form.noCalendar
              : null
    if (problem || !chosen) return setError(problem)
    setError(null)
    save.mutate(
      {
        id: link?.id,
        slug,
        name: name.trim(),
        description: description.trim(),
        location: location.trim(),
        duration,
        hours,
        timeZone,
        buffer,
        noticeHours,
        daysAhead,
        accountId: chosen.calendar.accountId,
        calendarId: chosen.calendar.id,
        active,
      },
      {
        onSuccess: ({ link: saved }) => {
          if (link) toast.success(t.saved)
          else void copyBookingLink(saved.url, t.created)
          onClose()
        },
        onError: (failure) =>
          setError(failure instanceof ApiError && failure.body?.slugTaken ? t.slugTaken : errorText(failure)),
      }
    )
  }

  const numbers = (
    id: string,
    value: number,
    onChange: (value: number) => void,
    values: number[],
    label: (value: number) => string
  ) => (
    <Select value={String(value)} onValueChange={(next) => onChange(Number(next))}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {values.map((option) => (
          <SelectItem key={option} value={String(option)}>
            {label(option)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="plan-booking-dialog sm:max-w-lg">
        <form onSubmit={submit} className="plan-booking-form">
          <DialogHeader>
            <DialogTitle>{link ? t.editTitle : t.newTitle}</DialogTitle>
            {!link && <DialogDescription>{t.body}</DialogDescription>}
          </DialogHeader>
          <div className="plan-booking-fields">
            <div className="plan-field">
              <Label htmlFor="booking-name">{t.name}</Label>
              <Input
                id="booking-name"
                autoComplete="off"
                autoFocus={!link}
                maxLength={MAX_BOOKING_NAME}
                placeholder={t.namePlaceholder}
                value={name}
                onChange={(event) => changeName(event.target.value)}
              />
            </div>
            <div className="plan-field">
              <Label htmlFor="booking-slug">{t.address}</Label>
              <InputGroup>
                <InputGroupAddon>
                  <InputGroupText>{new URL(webOrigin()).host}/book/</InputGroupText>
                </InputGroupAddon>
                <InputGroupInput
                  id="booking-slug"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={40}
                  className="pl-0!"
                  value={slug}
                  onChange={(event) => {
                    setOwnSlug(true)
                    setSlug(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))
                  }}
                />
              </InputGroup>
            </div>
            <div className="plan-booking-pair">
              <div className="plan-field">
                <Label htmlFor="booking-duration">{t.duration}</Label>
                {numbers("booking-duration", duration, setDuration, withOwn(BOOKING_DURATIONS, duration), t.minutes)}
              </div>
              <div className="plan-field">
                <Label htmlFor="booking-calendar">{t.calendar}</Label>
                <Select value={target} onValueChange={setTarget}>
                  <SelectTrigger id="booking-calendar" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {writable.map(({ account, calendar }) => (
                      <SelectItem key={calendarKey(calendar.accountId, calendar.id)} value={calendarKey(calendar.accountId, calendar.id)}>
                        <span className="plan-dot" style={{ background: calendar.color ?? accountColor(account.color) }} aria-hidden="true" />
                        <span className="truncate">
                          {calendar.name}
                          {accounts.length > 1 && (
                            <span className="text-muted-foreground"> · {account.provider === "even" ? all.sidebar.own : account.email}</span>
                          )}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <fieldset className="plan-field">
              <legend className="plan-booking-legend">
                <span>{t.hours}</span>
                <span className="plan-booking-zone">{timeZone.replace(/_/g, " ")}</span>
              </legend>
              <div className="plan-booking-week">
                {week.map((day, index) => (
                  <div key={index} className="plan-booking-day">
                    <label className="plan-booking-day-name">
                      <Checkbox checked={day.on} onCheckedChange={(checked) => setDay(index, { on: checked === true })} />
                      <span>{dayName(index)}</span>
                    </label>
                    {day.on ? (
                      <div className="plan-booking-times">
                        <TimePicker
                          locale={locale}
                          step={30}
                          aria-label={t.from(dayName(index))}
                          value={day.from}
                          onChange={(from) => setDay(index, { from })}
                        />
                        <span aria-hidden="true">–</span>
                        <TimePicker
                          locale={locale}
                          step={30}
                          aria-label={t.until(dayName(index))}
                          value={day.to}
                          onChange={(to) => setDay(index, { to })}
                        />
                      </div>
                    ) : (
                      <span className="plan-booking-closed">{t.closed}</span>
                    )}
                  </div>
                ))}
              </div>
            </fieldset>

            <div className="plan-field">
              <Label htmlFor="booking-location">{t.location}</Label>
              <Input
                id="booking-location"
                maxLength={500}
                placeholder={t.locationPlaceholder}
                value={location}
                onChange={(event) => setLocation(event.target.value)}
              />
            </div>
            <div className="plan-field">
              <Label htmlFor="booking-description">{t.description}</Label>
              <Textarea
                id="booking-description"
                rows={3}
                maxLength={MAX_BOOKING_TEXT}
                placeholder={t.descriptionPlaceholder}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>

            <div className="plan-booking-trio">
              <div className="plan-field">
                <Label htmlFor="booking-buffer">{t.buffer}</Label>
                {numbers("booking-buffer", buffer, setBuffer, withOwn(BOOKING_BUFFERS, buffer), (value) =>
                  value === 0 ? t.none : t.minutes(value)
                )}
              </div>
              <div className="plan-field">
                <Label htmlFor="booking-notice">{t.notice}</Label>
                {numbers("booking-notice", noticeHours, setNoticeHours, withOwn(BOOKING_NOTICES, noticeHours), (value) =>
                  value === 0 ? t.none : t.hoursCount(value)
                )}
              </div>
              <div className="plan-field">
                <Label htmlFor="booking-window">{t.window}</Label>
                {numbers("booking-window", daysAhead, setDaysAhead, withOwn(BOOKING_WINDOWS, daysAhead), t.daysCount)}
              </div>
            </div>

            {link && (
              <div className="plan-field-inline">
                <Label htmlFor="booking-active">{t.active}</Label>
                <Switch id="booking-active" checked={active} onCheckedChange={setActive} />
              </div>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t.cancel}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Spinner />}
              {link ? t.save : t.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
