import { randomUUID } from "node:crypto"
import { isTimeZone, wallTimeToInstant } from "@even/mail-core/calendar-time"
import { MAX_RANGE_DAYS, type CalendarEvent, type CalendarView } from "@even/mail-core/calendar-types"
import type { MailViewer } from "../mail/accounts-server"
import { listCalendarAccounts, listEvents } from "../plan/calendar-server"
import type { EviAgendaWidget, EviEventWidget } from "./widgets"
import type { ToolResult } from "./workspace-tools"

/**
 * Evi in Even plannen: reads the calendars the person shows there, and proposes
 * events as a card they add themselves. Evi never changes a calendar on its own:
 * an event can invite other people, and that is not taken back.
 */
export type CalendarToolContext = {
  viewer: MailViewer
  timeZone: string
  /** Even plannen's choice per calendar on this device ("account:calendar" → shown), as the app keeps it. */
  shown: Record<string, boolean>
}

const MAX_EVENTS_LISTED = 80
const MAX_EVENTS_SHOWN = 40
const DAY_MS = 86_400_000

export const CALENDAR_TOOLS = [
  {
    type: "function",
    function: {
      name: "list_events",
      description:
        "Read the user's calendars in Even plannen between two dates. Use it for questions about their agenda, when they are free, or when something is.",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string", description: "First day, YYYY-MM-DD, in their time zone." },
          to: { type: "string", description: "Last day, YYYY-MM-DD, included. At most two months after from." },
          query: { type: "string", description: "Words in the title, place or description, to find a particular event." },
          show: {
            type: "boolean",
            description: "True when the user wants to see their agenda (what's on today, this week): it appears as a card. False when you only need it to answer.",
          },
        },
        required: ["from", "to"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "draft_event",
      description:
        "Propose an event for the user's calendar. It is shown as a card they can change and add; nothing is added until they press it. Use it when they ask you to plan, schedule or put something in their calendar. Check their agenda first when the time may clash.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          start: { type: "string", description: "Local time in their time zone, YYYY-MM-DDTHH:MM; a date YYYY-MM-DD for an all-day event." },
          end: { type: "string", description: "Same format. Leave out for an hour (or one day when all day)." },
          location: { type: "string" },
          description: { type: "string", description: "Plain text." },
          attendees: { type: "array", items: { type: "string" }, description: "Addresses to invite, only when asked." },
          calendar: { type: "string", description: "Part of a calendar's name, when they name one. Leave out for their main calendar." },
        },
        required: ["title", "start"],
      },
    },
  },
] as const

const parse = (raw: string): Record<string, unknown> => {
  try {
    const value = JSON.parse(raw || "{}") as unknown
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "")
const DATE = /^\d{4}-\d{2}-\d{2}$/
const WALL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

/** "2026-12-11" plus days, as a date. */
function addDays(date: string, days: number) {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

const calendarKey = (accountId: string, calendarId: string) => `${accountId}:${calendarId}`

async function readableCalendars(context: CalendarToolContext) {
  const accounts = await listCalendarAccounts(context.viewer)
  const calendars = accounts.flatMap((account) => account.calendars)
  const isShown = (calendar: CalendarView) => context.shown[calendarKey(calendar.accountId, calendar.id)] ?? calendar.shownByDefault
  return { accounts, calendars, isShown }
}

function when(event: CalendarEvent, timeZone: string) {
  if (event.allDay) {
    const last = addDays(event.end, -1)
    return last > event.start ? `${event.start} to ${last}, all day` : `${event.start}, all day`
  }
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric" })
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
  const start = new Date(event.start)
  const end = new Date(event.end)
  const sameDay = day.format(start) === day.format(end)
  return `${day.format(start)} ${clock.format(start)}–${sameDay ? "" : `${day.format(end)} `}${clock.format(end)}`
}

async function listEventsTool(context: CalendarToolContext, args: Record<string, unknown>): Promise<ToolResult> {
  const from = text(args.from, 10)
  let to = text(args.to, 10) || from
  if (!DATE.test(from) || !DATE.test(to)) return { output: "from and to must be dates, YYYY-MM-DD." }
  if (to < from) to = from
  if (Date.parse(to) - Date.parse(from) > (MAX_RANGE_DAYS - 1) * DAY_MS) to = addDays(from, MAX_RANGE_DAYS - 1)
  const { accounts, calendars, isShown } = await readableCalendars(context)
  if (calendars.length === 0)
    return {
      output: accounts.length
        ? "Their calendars can't be read right now: the mailbox needs access to its calendar in Even plannen."
        : "The user has no calendar connected. They can connect one in Even plannen.",
    }
  const hidden = new Set(calendars.filter((calendar) => !isShown(calendar)).map((calendar) => calendarKey(calendar.accountId, calendar.id)))
  const { events, failed } = await listEvents(
    context.viewer,
    wallTimeToInstant(`${from}T00:00:00`, context.timeZone),
    wallTimeToInstant(`${addDays(to, 1)}T00:00:00`, context.timeZone),
    context.timeZone,
    hidden
  )
  const query = text(args.query, 200).toLowerCase()
  const found = query
    ? events.filter((event) => [event.title, event.location, event.description].some((field) => field?.toLowerCase().includes(query)))
    : events
  const byKey = new Map(calendars.map((calendar) => [calendarKey(calendar.accountId, calendar.id), calendar]))
  const lines = found.slice(0, MAX_EVENTS_LISTED).map((event) => {
    const calendar = byKey.get(calendarKey(event.accountId, event.calendarId))
    const details = [
      event.location && `at ${event.location}`,
      event.myResponse === "declined" && "declined",
      event.myResponse === "needsAction" && "not answered yet",
      event.free && "shown as free",
      calendar && calendars.length > 1 && `calendar: ${calendar.name}`,
    ].filter(Boolean)
    return `- ${when(event, context.timeZone)}: ${event.title || "(no title)"}${details.length ? ` (${details.join(", ")})` : ""}`
  })
  if (found.length > MAX_EVENTS_LISTED) lines.push("…and more; ask for a shorter stretch.")
  const note = failed.length ? "\nSome calendars could not be read just now." : ""
  const show = args.show === true
  const widget: EviAgendaWidget | undefined = show
    ? {
        kind: "agenda",
        id: randomUUID(),
        from,
        to,
        timeZone: context.timeZone,
        events: found.slice(0, MAX_EVENTS_SHOWN).map((event) => ({
          id: event.id,
          accountId: event.accountId,
          calendarId: event.calendarId,
          title: event.title,
          start: event.start,
          end: event.end,
          allDay: event.allDay,
          location: event.location,
          color: byKey.get(calendarKey(event.accountId, event.calendarId))?.color ?? null,
        })),
      }
    : undefined
  const range = from === to ? from : `${from} to ${to}`
  return {
    output:
      (lines.length ? `Events ${range}${query ? ` matching "${query}"` : ""}:\n${lines.join("\n")}` : `Nothing in the calendar ${range}${query ? ` matching "${query}"` : ""}.`) +
      note +
      (widget ? "\n\nShown to the user as an agenda card; don't list the events again, answer in a sentence or two." : ""),
    ...(widget ? { widget } : {}),
  }
}

async function draftEvent(context: CalendarToolContext, args: Record<string, unknown>): Promise<ToolResult> {
  const title = text(args.title, 300)
  if (!title) return { output: "An event needs a title." }
  const start = text(args.start, 16)
  const allDay = DATE.test(start)
  if (!allDay && !WALL.test(start)) return { output: "start must be YYYY-MM-DDTHH:MM, or YYYY-MM-DD for all day." }
  let end = text(args.end, 16)
  if (allDay) {
    // An all-day event ends the day after its last day.
    end = DATE.test(end) && end >= start ? addDays(end, 1) : addDays(start, 1)
    if (end <= start) end = addDays(start, 1)
  } else if (!WALL.test(end) || end <= start) {
    const later = new Date(Date.parse(`${start}:00Z`) + 3_600_000).toISOString().slice(0, 16)
    end = later
  }
  const { calendars } = await readableCalendars(context)
  const editable = calendars.filter((calendar) => calendar.canEdit)
  if (editable.length === 0)
    return { output: "The user has no calendar Evi can add to. They can connect one in Even plannen." }
  const wanted = text(args.calendar, 100).toLowerCase()
  const calendar =
    (wanted && editable.find((candidate) => candidate.name.toLowerCase().includes(wanted))) ||
    editable.find((candidate) => candidate.primary) ||
    editable[0]!
  const attendees = (Array.isArray(args.attendees) ? args.attendees : [])
    .map((value) => text(value, 320).toLowerCase())
    .filter((email) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email))
    .slice(0, 50)
    .map((email) => ({ email, name: null }))
  const widget: EviEventWidget = {
    kind: "event",
    id: randomUUID(),
    status: "draft",
    accountId: calendar.accountId,
    calendarId: calendar.id,
    calendarName: calendar.name,
    title,
    start,
    end,
    allDay,
    timeZone: context.timeZone,
    location: text(args.location, 500),
    description: text(args.description, 5000),
    attendees,
  }
  return {
    output: `Shown as an event card for the calendar "${calendar.name}", with a button to add it. Not added yet. Say in a sentence what you proposed; don't repeat every detail.`,
    widget,
  }
}

export async function runCalendarTool(name: string, rawArgs: string, context: CalendarToolContext): Promise<ToolResult> {
  if (!isTimeZone(context.timeZone)) context = { ...context, timeZone: "Europe/Amsterdam" }
  const args = parse(rawArgs)
  return name === "draft_event" ? draftEvent(context, args) : listEventsTool(context, args)
}

export const isCalendarTool = (name: string) => name === "list_events" || name === "draft_event"
