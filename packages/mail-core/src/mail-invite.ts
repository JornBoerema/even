/**
 * A calendar invitation that came in as mail: the iCalendar part Gmail shows as
 * is, or the meeting request Outlook turns it into. Read when the message is
 * opened, never stored.
 */
import ICAL from "ical.js"
import { eventsFromIcs, icsWindow, MEETING_LINK } from "./calendar-ics"
import { instant, type GraphTime } from "./calendar-outlook"
import type { CalendarEvent, CalendarPerson } from "./calendar-types"

export type MailInvite = {
  /** "cancel": the organizer called it off. */
  kind: "request" | "cancel"
  title: string
  /** As in CalendarEvent: an instant, or a date for all-day events (end the day after). */
  start: string
  end: string
  allDay: boolean
  location: string | null
  /** Plain text. */
  description: string | null
  organizer: CalendarPerson | null
  meetingUrl: string | null
  recurring: boolean
}

/** The invitation, and the event in the viewer's calendars it already is, if any. */
export type MailInviteView = { invite: MailInvite | null; match: CalendarEvent | null }

const DAY_MS = 24 * 60 * 60 * 1000

/** Whether a part or attachment holds an invitation. */
export const isCalendarFile = (contentType: string | undefined, name: string | undefined) =>
  /^(text\/calendar|application\/ics)\b/i.test(contentType ?? "") || /\.ics$/i.test(name ?? "")

/** The invitation in an iCalendar file; null for answers ("Accepted: …") and anything unreadable. */
export function inviteFromIcs(ics: string, timeZone: string): MailInvite | null {
  try {
    const root = new ICAL.Component(ICAL.parse(ics))
    const method = String(root.getFirstPropertyValue("method") ?? "REQUEST").toUpperCase()
    if (method !== "REQUEST" && method !== "PUBLISH" && method !== "CANCEL") return null
    const now = Date.now()
    const window = icsWindow(ics) ?? { from: new Date(now - 366 * DAY_MS), to: new Date(now + 2 * 366 * DAY_MS) }
    const calendar = {
      id: "",
      accountId: "",
      name: "",
      color: null,
      canEdit: false,
      primary: false,
      shownByDefault: true,
    }
    const events = eventsFromIcs(ics, "", { accountId: "", calendar, addresses: [], timeZone }, window.from, window.to)
    // A series shows its next time.
    const event = events.find((candidate) => new Date(candidate.end).getTime() >= now) ?? events[0]
    if (!event) return null
    return {
      kind: method === "CANCEL" ? "cancel" : "request",
      title: event.title,
      start: event.start,
      end: event.end,
      allDay: event.allDay,
      location: event.location,
      description: event.description,
      organizer: event.organizer,
      meetingUrl: event.meetingUrl,
      recurring: event.recurring,
    }
  } catch {
    return null
  }
}

/** The fields of an Outlook meeting request (Graph's eventMessageRequest) this needs. */
export type GraphMeetingMessage = {
  "@odata.type"?: string
  subject?: string | null
  meetingMessageType?: string
  startDateTime?: GraphTime | null
  endDateTime?: GraphTime | null
  isAllDay?: boolean
  location?: { displayName?: string } | null
  type?: string
  from?: { emailAddress?: { name?: string | null; address?: string | null } } | null
  body?: { content?: string } | null
}

/** Whether Graph gave this message as a meeting request or cancellation. */
export const isMeetingMessage = (message: { "@odata.type"?: string }) =>
  /eventMessage(Request)?$/i.test(message["@odata.type"] ?? "")

export function inviteFromMeetingMessage(message: GraphMeetingMessage, timeZone: string): MailInvite | null {
  const kind = message.meetingMessageType
  if (kind !== "meetingRequest" && kind !== "meetingCancelled") return null
  const start = message.startDateTime
  const end = message.endDateTime
  if (!start?.dateTime || !end?.dateTime) return null
  const allDay = Boolean(message.isAllDay)
  const email = message.from?.emailAddress?.address
  return {
    kind: kind === "meetingCancelled" ? "cancel" : "request",
    // Outlook puts "Canceled: " before the title of a cancellation.
    title: (message.subject ?? "").replace(/^(canceled|cancelled|geannuleerd):\s*/i, ""),
    start: allDay ? start.dateTime.slice(0, 10) : instant(start, timeZone),
    end: allDay ? end.dateTime.slice(0, 10) : instant(end, timeZone),
    allDay,
    location: message.location?.displayName || null,
    description: null,
    organizer: email ? { email, name: message.from?.emailAddress?.name ?? null } : null,
    meetingUrl: message.body?.content?.match(MEETING_LINK)?.[0] ?? null,
    recurring: message.type === "seriesMaster" || message.type === "occurrence",
  }
}

const sameTitle = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase()

/**
 * The event among `events` that is this invitation: same title, same start. The
 * one the provider placed there itself (it carries an answer) goes before a copy.
 */
export function matchInvite(invite: MailInvite, events: CalendarEvent[]) {
  const startOf = (value: string) => new Date(value).getTime()
  const same = events.filter(
    (event) =>
      event.allDay === invite.allDay && startOf(event.start) === startOf(invite.start) && sameTitle(event.title, invite.title)
  )
  return same.find((event) => event.myResponse !== null) ?? same[0] ?? null
}
