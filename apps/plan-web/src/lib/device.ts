/**
 * The calendars of this computer: on a Mac, what the Calendar app has (iCloud
 * and whatever else is set up there), read by the desktop app after macOS asked
 * once. They never reach the server: what this file returns is merged into what
 * the API answers, and changes go straight back to the Mac.
 */
import type {
  CalendarAccountView,
  CalendarEvent,
  CalendarEventInput,
  CalendarResponse,
} from "@even/mail-core/calendar-types"
import { MAIL_ACCOUNT_COLORS } from "@even/mail-core/types"
import { addDays, dayKey } from "./dates"

export type DeviceStatus = "granted" | "undecided" | "denied" | "unsupported"

type DeviceAccount = {
  id: string
  title: string
  kind: "icloud" | "local" | "exchange" | "caldav" | "subscribed" | "birthdays"
  calendars: { id: string; name: string; color: string | null; canEdit: boolean; primary: boolean }[]
}

type DevicePerson = {
  email: string | null
  name: string | null
  response: CalendarResponse
  organizer: boolean
  me: boolean
  optional: boolean
}

type DeviceEvent = {
  id: string
  accountId: string
  calendarId: string
  title: string
  location: string | null
  notes: string | null
  /** All-day events run from midnight to the last second of their last day, on this computer's clock. */
  startMs: number
  endMs: number
  allDay: boolean
  organizer: DevicePerson | null
  isOrganizer: boolean
  attendees: DevicePerson[]
  recurring: boolean
  url: string | null
  free: boolean
  canEdit: boolean
}

type DeviceEventInput = {
  title: string
  location: string
  notes: string
  startMs: number
  endMs: number
  allDay: boolean
  repeat?: string
}

/** What the desktop app offers (apps/desktop/src/device-calendars.ts). */
export type DeviceCalendars = {
  status(): Promise<DeviceStatus>
  /** Lets the system ask the user; answers at once when they chose before. */
  request(): Promise<DeviceStatus>
  accounts(): Promise<DeviceAccount[]>
  events(fromMs: number, toMs: number, calendarIds: string[]): Promise<DeviceEvent[]>
  create(calendarId: string, input: DeviceEventInput): Promise<DeviceEvent | null>
  update(eventId: string, input: DeviceEventInput): Promise<DeviceEvent | null>
  remove(eventId: string, series: boolean): Promise<void>
  /** Opens the system's privacy settings, where a refusal is undone. */
  openSettings(): void
}

let bridge: DeviceCalendars | null = null

/** Called by the desktop app before Even plannen mounts. */
export function setDeviceCalendars(calendars: DeviceCalendars | null) {
  bridge = calendars
}

export const deviceBridge = () => bridge

/** Whether the user chose to show this computer's calendars; the system's permission is asked apart. */
const ENABLED_KEY = "even.plan.device"

export function deviceEnabled() {
  try {
    return localStorage.getItem(ENABLED_KEY) === "1"
  } catch {
    return false
  }
}

export function setDeviceEnabled(enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(ENABLED_KEY, "1")
    else localStorage.removeItem(ENABLED_KEY)
  } catch {
    // Not kept then.
  }
}

const PREFIX = "device:"
export const isDeviceAccount = (accountId: string) => accountId.startsWith(PREFIX)

/** The device's calendars as accounts of the app; none when they aren't shown or allowed. */
export async function deviceAccounts(taken: number): Promise<CalendarAccountView[]> {
  if (!bridge || !deviceEnabled()) return []
  if ((await bridge.status()) !== "granted") return []
  const accounts = await bridge.accounts()
  return accounts.map((account, index) => {
    const id = `${PREFIX}${account.id}`
    return {
      id,
      provider: "device",
      email: account.title,
      color: (taken + index) % MAIL_ACCOUNT_COLORS,
      state: "ok",
      calendars: account.calendars.map((calendar) => ({
        ...calendar,
        accountId: id,
        // Google or Exchange set up on the Mac are often connected here as mailboxes too.
        shownByDefault: account.kind === "icloud" || account.kind === "local",
      })),
    }
  })
}

const MEETING_LINK = /^https:\/\/(teams\.microsoft\.com|teams\.live\.com|meet\.google\.com|[\w-]+\.zoom\.us|facetime\.apple\.com)\//i

function toEvent(event: DeviceEvent): CalendarEvent {
  const person = (from: DevicePerson) => ({ email: from.email ?? "", name: from.name })
  return {
    id: event.id,
    accountId: `${PREFIX}${event.accountId}`,
    calendarId: event.calendarId,
    title: event.title,
    location: event.location,
    description: event.notes,
    start: event.allDay ? dayKey(new Date(event.startMs)) : new Date(event.startMs).toISOString(),
    // The day after the last one, as the other providers give it.
    end: event.allDay ? dayKey(addDays(new Date(event.endMs - 1000), 1)) : new Date(event.endMs).toISOString(),
    allDay: event.allDay,
    organizer: event.organizer?.email ? person(event.organizer) : null,
    isOrganizer: event.isOrganizer,
    attendees: event.attendees
      .filter((attendee) => attendee.email)
      .map((attendee) => ({
        ...person(attendee),
        response: attendee.response,
        organizer: attendee.organizer,
        self: attendee.me,
        optional: attendee.optional,
      })),
    // The system offers no way to answer an invitation from another app.
    myResponse: null,
    recurring: event.recurring,
    meetingUrl: event.url && MEETING_LINK.test(event.url) ? event.url : null,
    webLink: null,
    free: event.free,
    canEdit: event.canEdit,
  }
}

/** The events in [from, to) of the device's calendars that show. */
export async function deviceEvents(from: Date, to: Date, hidden: string[]): Promise<CalendarEvent[]> {
  if (!bridge) return []
  const accounts = await deviceAccounts(0)
  const shown = accounts
    .flatMap((account) => account.calendars)
    .filter((calendar) => !hidden.includes(`${calendar.accountId}:${calendar.id}`))
    .map((calendar) => calendar.id)
  if (shown.length === 0) return []
  return (await bridge.events(from.getTime(), to.getTime(), shown)).map(toEvent)
}

/** Times as the system keeps them: on this computer's clock. */
function toInput(input: CalendarEventInput): DeviceEventInput {
  const local = (value: string) => new Date(value.length === 10 ? `${value}T00:00` : value).getTime()
  return {
    title: input.title,
    location: input.location,
    notes: input.description,
    startMs: local(input.start),
    // An all-day event ends in the last second of its last day.
    endMs: input.allDay ? local(input.end) - 1000 : local(input.end),
    allDay: input.allDay,
    ...(input.repeat && input.repeat !== "none" && { repeat: input.repeat }),
  }
}

const required = () => {
  if (!bridge) throw new Error("This computer's calendars aren't available here.")
  return bridge
}

export const deviceActions = {
  create: async (calendarId: string, input: CalendarEventInput) => {
    const event = await required().create(calendarId, toInput(input))
    return { event: event && toEvent(event) }
  },
  update: async (eventId: string, input: CalendarEventInput) => {
    const event = await required().update(eventId, toInput(input))
    return { event: event && toEvent(event) }
  },
  remove: (eventId: string, series: boolean) => required().remove(eventId, series),
}
