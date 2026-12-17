/**
 * Booking links of Even plannen: a page where someone else picks a time with
 * you. A link has a length, the hours of the week it may fall in, and the
 * calendar its appointments go in; the times offered are those hours minus what
 * your calendars already hold. Shared by the API and the app.
 */
import { offsetAt, wallTimeToInstant } from "./calendar-time"
import type { CalendarEvent } from "./calendar-types"

/** What the app offers to choose from; the API takes any sensible value. */
export const BOOKING_DURATIONS = [15, 30, 45, 60, 90, 120] as const
/** Minutes kept free before and after an appointment. */
export const BOOKING_BUFFERS = [0, 5, 10, 15, 30, 60] as const
/** Hours an appointment must be made ahead. */
export const BOOKING_NOTICES = [0, 1, 2, 4, 12, 24, 48] as const
/** Days ahead the page shows. */
export const BOOKING_WINDOWS = [7, 14, 30, 60, 90] as const

export const MAX_BOOKING_NAME = 100
export const MAX_BOOKING_TEXT = 2000
export const MAX_BOOKING_DURATION = 8 * 60
export const MAX_BOOKING_DAYS_AHEAD = 365

/** The part of a link's address the person chooses: 3 to 40 of a–z, 0–9 and dashes. */
export const BOOKING_SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/

/** "Kennismaking met Jörn" → "kennismaking-met-jorn". */
export function bookingSlug(text: string) {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "")
}

/** Hours on one weekday (1 = Monday … 7 = Sunday), on the clock of the link's time zone. */
export type BookingHours = { day: number; from: string; to: string }

export const isBookingHours = (value: unknown): value is BookingHours => {
  if (typeof value !== "object" || value === null) return false
  const { day, from, to } = value as Record<string, unknown>
  return (
    typeof day === "number" &&
    Number.isInteger(day) &&
    day >= 1 &&
    day <= 7 &&
    typeof from === "string" &&
    typeof to === "string" &&
    CLOCK.test(from) &&
    CLOCK.test(to) &&
    from < to
  )
}

/** Monday to Friday, nine to five. */
export const DEFAULT_BOOKING_HOURS: BookingHours[] = [1, 2, 3, 4, 5].map((day) => ({ day, from: "09:00", to: "17:00" }))

/** When a link's appointments may fall. */
export type BookingRules = {
  /** Minutes. */
  duration: number
  hours: BookingHours[]
  /** IANA name; the clock `hours` are on. */
  timeZone: string
  /** Minutes kept free around what the calendars hold. */
  buffer: number
  noticeHours: number
  daysAhead: number
}

/** A link as its owner sees it. */
export type BookingLinkView = BookingRules & {
  id: string
  slug: string
  name: string
  /** Shown on the page, plain text. */
  description: string
  /** Where it takes place: an address, a phone number, a video link. */
  location: string
  /** The calendar the appointments go in. */
  accountId: string
  calendarId: string
  active: boolean
  /** The page's address. */
  url: string
}

export type BookingLinkInput = Omit<BookingLinkView, "id" | "url">

/** A link as the page shows it to whoever opens it. */
export type BookingPage = {
  name: string
  description: string
  duration: number
  location: string
  /** Who the appointment is with. */
  host: string
  timeZone: string
  daysAhead: number
}

/** What someone sends to take a time. */
export type BookingRequest = {
  /** One of the instants the page offered. */
  start: string
  name: string
  email: string
  note: string
  /** The guest's own zone: their confirmation gives the time on their clock. */
  timeZone: string
}

/** An appointment as its guest sees it behind the link in their confirmation. */
export type BookingView = {
  name: string
  host: string
  start: string
  end: string
  location: string
  canceled: boolean
  /** The page to pick another time on; null once the link is gone or switched off. */
  slug: string | null
}

/** A stretch of time that is taken, in milliseconds. */
export type Busy = { start: number; end: number }

/** What of these events keeps their time taken: not the ones marked free or declined. */
export function busyOf(events: Pick<CalendarEvent, "start" | "end" | "allDay" | "free" | "myResponse">[], timeZone: string): Busy[] {
  return events
    .filter((event) => !event.free && event.myResponse !== "declined")
    .map((event) =>
      event.allDay
        ? {
            start: wallTimeToInstant(`${event.start}T00:00:00`, timeZone).getTime(),
            end: wallTimeToInstant(`${event.end}T00:00:00`, timeZone).getTime(),
          }
        : { start: new Date(event.start).getTime(), end: new Date(event.end).getTime() }
    )
    .filter((busy) => busy.end > busy.start)
}

const DAY_MS = 24 * 60 * 60 * 1000
const pad = (value: number) => String(value).padStart(2, "0")

/** "2026-11-16T09:30" on the clock in `timeZone` at this instant. */
export function wallTimeAt(instant: Date, timeZone: string) {
  return new Date(instant.getTime() + offsetAt(instant.getTime(), timeZone)).toISOString().slice(0, 16)
}

/**
 * The starts in [from, to) a link offers: inside its hours, far enough ahead,
 * not further than it shows, and clear of `busy` with its buffer around them.
 * Sorted, as ISO instants.
 */
export function bookingSlots(rules: BookingRules, busy: Busy[], from: Date, to: Date, now: Date): string[] {
  const length = rules.duration * 60_000
  const buffer = rules.buffer * 60_000
  // A short appointment can start every time it fits; a long one every half hour.
  const step = Math.min(rules.duration, 30) * 60_000
  const earliest = Math.max(from.getTime(), now.getTime() + rules.noticeHours * 60 * 60_000)
  const latest = Math.min(to.getTime(), now.getTime() + rules.daysAhead * DAY_MS)
  if (length <= 0 || step <= 0 || latest <= earliest) return []

  const found = new Set<number>()
  // The days on the link's own clock that touch the stretch, with one to spare on each side.
  const first = new Date(`${wallTimeAt(new Date(earliest - DAY_MS), rules.timeZone).slice(0, 10)}T00:00:00Z`).getTime()
  for (let day = first; day <= latest + 2 * DAY_MS; day += DAY_MS) {
    const date = new Date(day)
    const weekday = date.getUTCDay() || 7
    const key = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
    for (const hours of rules.hours) {
      if (hours.day !== weekday) continue
      const opens = wallTimeToInstant(`${key}T${hours.from}:00`, rules.timeZone).getTime()
      const closes = wallTimeToInstant(`${key}T${hours.to}:00`, rules.timeZone).getTime()
      for (let start = opens; start + length <= closes; start += step) {
        if (start < earliest || start >= latest) continue
        const taken = busy.some((other) => other.start < start + length + buffer && other.end > start - buffer)
        if (!taken) found.add(start)
      }
    }
  }
  return [...found].sort((a, b) => a - b).map((start) => new Date(start).toISOString())
}
