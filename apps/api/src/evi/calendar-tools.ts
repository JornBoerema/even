import { randomUUID } from "node:crypto"
import { isTimeZone, wallTimeToInstant } from "@even/mail-core/calendar-time"
import {
  MAX_RANGE_DAYS,
  type CalendarAccountView,
  type CalendarEvent,
  type CalendarProviderId,
  type CalendarView,
} from "@even/mail-core/calendar-types"
import type { MailViewer } from "../mail/accounts-server"
import { listCalendarAccounts, listEvents } from "../plan/calendar-server"
import { perform, snapshotOf } from "./calendar-changes"
import type { EviAgendaWidget, EviChangeWidget, EviEventSnapshot, EviEventWidget } from "./widgets"
import type { ToolResult } from "./workspace-tools"

/**
 * Evi in Even plannen: reads the calendars the person shows there, proposes new
 * events as a card they add themselves, and changes, moves or deletes events
 * when asked. A change is done at once with a way back on its card, except when
 * other people are invited: they would get a mail, so then the card asks first.
 * Calendars switched off in Even plannen don't exist for Evi.
 */
export type CalendarToolContext = {
  viewer: MailViewer
  timeZone: string
  /** Even plannen's choice per calendar on this device ("account:calendar" → shown), as the app keeps it. */
  shown: Record<string, boolean>
  /** The calendar new events go in ("account:calendar"), as chosen in Even plannen. */
  defaultCalendar?: string
}

const MAX_EVENTS_LISTED = 80
const MAX_EVENTS_SHOWN = 40
const DAY_MS = 86_400_000

const FIND_PARAMETERS = {
  date: { type: "string", description: "The day the event is on now, YYYY-MM-DD, in their time zone." },
  find: { type: "string", description: "Words in the event's title, to find it." },
  time: { type: "string", description: "Its start time now, HH:MM, when more events match." },
  in_calendar: { type: "string", description: "Part of the name of the calendar it is in now, when more events match." },
} as const

export const CALENDAR_TOOLS = [
  {
    type: "function",
    function: {
      name: "list_calendars",
      description:
        "List the user's calendars: name, whose (Apple iCloud, Google, Outlook and the address), whether you can add to it, and which one is their default for new events. Use it when they name a calendar (\"my Apple calendar\", \"work\") and you need to know which is which.",
      parameters: { type: "object", properties: {} },
    },
  },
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
        "Propose a new event for the user's calendar. It is shown as a card they can change and add; nothing is added until they press it. Use it when they ask you to plan, schedule or put something new in their calendar. Check their agenda first when the time may clash.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          start: { type: "string", description: "Local time in their time zone, YYYY-MM-DDTHH:MM; a date YYYY-MM-DD for an all-day event." },
          end: { type: "string", description: "Same format. Leave out for an hour (or one day when all day)." },
          location: { type: "string" },
          description: { type: "string", description: "Plain text." },
          attendees: { type: "array", items: { type: "string" }, description: "Addresses to invite, only when asked." },
          calendar: {
            type: "string",
            description: "The calendar when they name one: part of its name, or Apple, iCloud, Google or Outlook. Leave out for their default calendar.",
          },
        },
        required: ["title", "start"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "change_event",
      description:
        "Change an existing event: its title, time, place or description, or move it to another calendar. Find it by its day and words in its title. Use it when they ask to change, move, reschedule or fix an event. Done at once with an undo on the card; when other people are invited the card asks them to confirm first.",
      parameters: {
        type: "object",
        properties: {
          ...FIND_PARAMETERS,
          title: { type: "string", description: "New title." },
          start: { type: "string", description: "New start: YYYY-MM-DDTHH:MM, HH:MM on the same day, or YYYY-MM-DD for all day. The length stays unless end is given." },
          end: { type: "string", description: "New end, same format." },
          location: { type: "string", description: "New place; empty to remove it." },
          description: { type: "string", description: "New description, plain text." },
          to_calendar: { type: "string", description: "Move it to this calendar: part of its name, or Apple, iCloud, Google or Outlook." },
        },
        required: ["date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_event",
      description:
        "Delete an event from the user's calendar. Find it by its day and words in its title. Only when they ask for it. Done at once with an undo on the card; when other people are invited the card asks them to confirm first.",
      parameters: {
        type: "object",
        properties: {
          ...FIND_PARAMETERS,
          series: { type: "boolean", description: "True only when they want every occurrence of a repeating event gone." },
        },
        required: ["date"],
      },
    },
  },
] as const

const TOOL_NAMES = new Set<string>(CALENDAR_TOOLS.map((tool) => tool.function.name))
export const isCalendarTool = (name: string) => TOOL_NAMES.has(name)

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
const CLOCK = /^\d{2}:\d{2}$/

/** "2026-12-11" plus days, as a date. */
function addDays(date: string, days: number) {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}
/** A wall time plus minutes, as wall time. */
const addMinutes = (wall: string, minutes: number) => new Date(Date.parse(`${wall}:00Z`) + minutes * 60_000).toISOString().slice(0, 16)
const minutesBetween = (from: string, to: string) => Math.round((Date.parse(`${to}:00Z`) - Date.parse(`${from}:00Z`)) / 60_000)

const calendarKey = (accountId: string, calendarId: string) => `${accountId}:${calendarId}`

const PROVIDER_NAMES: Record<CalendarProviderId, string> = {
  icloud: "Apple iCloud",
  gmail: "Google",
  outlook: "Outlook",
  even: "Even, kept by Even itself",
}
const PROVIDER_WORDS: Record<CalendarProviderId, string[]> = {
  even: ["even", "eigen", "own"],
  icloud: ["apple", "icloud", "iphone", "mac"],
  gmail: ["google", "gmail"],
  outlook: ["outlook", "microsoft", "office", "exchange", "365"],
}

type Readable = {
  accounts: CalendarAccountView[]
  /** The calendars shown in Even plannen; the only ones Evi works with. */
  calendars: CalendarView[]
  hiddenNames: string[]
  accountOf: (calendar: { accountId: string }) => CalendarAccountView | undefined
  /** "Privé (Apple iCloud, name@icloud.com)". */
  label: (calendar: CalendarView) => string
  defaultCalendar: CalendarView | undefined
}

async function readableCalendars(context: CalendarToolContext): Promise<Readable> {
  const accounts = await listCalendarAccounts(context.viewer)
  const all = accounts.flatMap((account) => account.calendars)
  const isShown = (calendar: CalendarView) => context.shown[calendarKey(calendar.accountId, calendar.id)] ?? calendar.shownByDefault
  const calendars = all.filter(isShown)
  const byId = new Map(accounts.map((account) => [account.id, account]))
  const accountOf = (calendar: { accountId: string }) => byId.get(calendar.accountId)
  const label = (calendar: CalendarView) => {
    const account = accountOf(calendar)
    if (!account) return calendar.name
    return account.email
      ? `${calendar.name} (${PROVIDER_NAMES[account.provider]}, ${account.email})`
      : `${calendar.name} (${PROVIDER_NAMES[account.provider]})`
  }
  const editable = calendars.filter((calendar) => calendar.canEdit)
  const defaultCalendar =
    editable.find((calendar) => calendarKey(calendar.accountId, calendar.id) === context.defaultCalendar) ??
    // With one kind of account shown, its main calendar; else the first that can take events.
    editable.find((calendar) => calendar.primary) ??
    editable[0]
  return {
    accounts,
    calendars,
    hiddenNames: all.filter((calendar) => !isShown(calendar)).map(label),
    accountOf,
    label,
    defaultCalendar,
  }
}

/**
 * The calendar someone means by "werk", "my Apple calendar" or "Google":
 * by its name first, then its kind of account or address. Among several of
 * one kind, the default calendar or the main one wins.
 */
function matchCalendar(readable: Readable, wanted: string, candidates: CalendarView[]) {
  const words = wanted
    .toLowerCase()
    .split(/[^a-z0-9@.À-ɏ]+/)
    .filter((word) => word.length > 1 && !["agenda", "calendar", "kalender", "my", "mijn", "de", "the", "van"].includes(word))
  if (!words.length) return undefined
  const byName = candidates.filter((calendar) => words.some((word) => calendar.name.toLowerCase().includes(word)))
  const pool = byName.length
    ? byName
    : candidates.filter((calendar) => {
        const account = readable.accountOf(calendar)
        return account && words.some((word) => PROVIDER_WORDS[account.provider].includes(word) || account.email.toLowerCase().includes(word))
      })
  if (pool.length <= 1) return pool[0]
  return pool.find((calendar) => calendar === readable.defaultCalendar) ?? pool.find((calendar) => calendar.primary) ?? pool[0]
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

const noCalendars = (readable: Readable) =>
  readable.accounts.length === 0
    ? "The user has no calendar connected. They can connect one in Even plannen."
    : readable.calendars.length === 0 && readable.hiddenNames.length
      ? "Every calendar is switched off in Even plannen; the user can switch one on there."
      : "Their calendars can't be read right now: the mailbox needs access to its calendar in Even plannen."

async function listCalendarsTool(context: CalendarToolContext): Promise<ToolResult> {
  const readable = await readableCalendars(context)
  if (readable.calendars.length === 0) return { output: noCalendars(readable) }
  const lines = readable.calendars.map(
    (calendar) =>
      `- ${readable.label(calendar)}${calendar === readable.defaultCalendar ? " — default for new events" : ""}${calendar.canEdit ? "" : " — read only"}`
  )
  const hidden = readable.hiddenNames.length
    ? `\nSwitched off in Even plannen, so you don't use them: ${readable.hiddenNames.join("; ")}.`
    : ""
  return { output: `Calendars:\n${lines.join("\n")}${hidden}` }
}

async function listEventsTool(context: CalendarToolContext, args: Record<string, unknown>): Promise<ToolResult> {
  const from = text(args.from, 10)
  let to = text(args.to, 10) || from
  if (!DATE.test(from) || !DATE.test(to)) return { output: "from and to must be dates, YYYY-MM-DD." }
  if (to < from) to = from
  if (Date.parse(to) - Date.parse(from) > (MAX_RANGE_DAYS - 1) * DAY_MS) to = addDays(from, MAX_RANGE_DAYS - 1)
  const readable = await readableCalendars(context)
  const { calendars } = readable
  if (calendars.length === 0) return { output: noCalendars(readable) }
  const { events, failed } = await readEvents(context, readable, from, to)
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
      event.recurring && "repeats",
      event.attendees.some((person) => !person.self) && "with guests",
      calendar && `calendar: ${readable.label(calendar)}`,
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

/** The events from the first day to the last (included) of the calendars Evi works with. */
function readEvents(context: CalendarToolContext, readable: Readable, from: string, to: string) {
  const shown = new Set(readable.calendars.map((calendar) => calendarKey(calendar.accountId, calendar.id)))
  const hidden = new Set(
    readable.accounts
      .flatMap((account) => account.calendars)
      .map((calendar) => calendarKey(calendar.accountId, calendar.id))
      .filter((key) => !shown.has(key))
  )
  return listEvents(
    context.viewer,
    wallTimeToInstant(`${from}T00:00:00`, context.timeZone),
    wallTimeToInstant(`${addDays(to, 1)}T00:00:00`, context.timeZone),
    context.timeZone,
    hidden
  )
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
    end = addMinutes(start, 60)
  }
  const readable = await readableCalendars(context)
  const editable = readable.calendars.filter((calendar) => calendar.canEdit)
  if (editable.length === 0) return { output: `${noCalendars(readable)} There is no calendar to add to.` }
  const wanted = text(args.calendar, 100)
  const named = wanted ? matchCalendar(readable, wanted, editable) : undefined
  if (wanted && !named)
    return {
      output: `No calendar you can add to matches "${wanted}". Calendars: ${editable.map(readable.label).join("; ")}. Ask which one they mean.`,
    }
  const calendar = named ?? readable.defaultCalendar ?? editable[0]!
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
    output: `Shown as an event card for the calendar ${readable.label(calendar)}, with a button to add it. Not added yet. Say in a sentence what you proposed; don't repeat every detail.`,
    widget,
  }
}

/** The one event the person means, from its day, words in its title, its time or its calendar. */
async function findEvent(
  context: CalendarToolContext,
  readable: Readable,
  args: Record<string, unknown>
): Promise<{ event: CalendarEvent; calendar: CalendarView } | { output: string }> {
  const date = text(args.date, 10)
  if (!DATE.test(date)) return { output: "date must be the day the event is on, YYYY-MM-DD." }
  if (readable.calendars.length === 0) return { output: noCalendars(readable) }
  const { events } = await readEvents(context, readable, date, date)
  const byKey = new Map(readable.calendars.map((calendar) => [calendarKey(calendar.accountId, calendar.id), calendar]))
  const words = text(args.find, 200).toLowerCase().split(/\s+/).filter(Boolean)
  const time = text(args.time, 5)
  const inCalendar = text(args.in_calendar, 100)
  const named = inCalendar ? matchCalendar(readable, inCalendar, readable.calendars) : undefined
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: context.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
  let matches = events.filter((event) => byKey.has(calendarKey(event.accountId, event.calendarId)))
  if (words.length) {
    const titled = matches.filter((event) => words.every((word) => event.title.toLowerCase().includes(word)))
    // A word too many shouldn't hide the event: then any word will do.
    matches = titled.length ? titled : matches.filter((event) => words.some((word) => event.title.toLowerCase().includes(word)))
  }
  if (CLOCK.test(time) && matches.length > 1) {
    const timed = matches.filter((event) => !event.allDay && clock.format(new Date(event.start)) === time)
    if (timed.length) matches = timed
  }
  if (named && matches.length > 1) {
    const inNamed = matches.filter((event) => event.accountId === named.accountId && event.calendarId === named.id)
    if (inNamed.length) matches = inNamed
  }
  const line = (event: CalendarEvent) =>
    `- ${when(event, context.timeZone)}: ${event.title || "(no title)"} (calendar: ${readable.label(byKey.get(calendarKey(event.accountId, event.calendarId))!)})`
  if (matches.length === 0)
    return {
      output: `No event on ${date}${words.length ? ` with "${words.join(" ")}" in its title` : ""}. ${
        events.length ? `That day has:\n${events.slice(0, 20).map(line).join("\n")}` : "That day is empty."
      }`,
    }
  if (matches.length > 1)
    return { output: `More events match; ask which one, or give its time or calendar:\n${matches.slice(0, 20).map(line).join("\n")}` }
  const event = matches[0]!
  return { event, calendar: byKey.get(calendarKey(event.accountId, event.calendarId))! }
}

/** Does it, or leaves it on the card for the person to confirm; tells the model which. */
async function carryOut(context: CalendarToolContext, widget: EviChangeWidget, done: string): Promise<ToolResult> {
  if (widget.guests) {
    const count = widget.before.attendees.length
    return {
      output: `Not done yet: ${count} other ${count === 1 ? "person is" : "people are"} invited and would get a mail, so the card asks the user to confirm. Say so in a sentence.`,
      widget,
    }
  }
  const finished = await perform(context.viewer, widget)
  return { output: `${done} Shown as a card the user can undo. Say in a sentence what you did.`, widget: finished }
}

async function changeEvent(context: CalendarToolContext, args: Record<string, unknown>): Promise<ToolResult> {
  const readable = await readableCalendars(context)
  const found = await findEvent(context, readable, args)
  if ("output" in found) return found
  const { event, calendar } = found
  const before = snapshotOf(event, calendar.name, context.timeZone)
  const after: EviEventSnapshot = { ...before }

  const target = text(args.to_calendar, 100)
  let moveTo: CalendarView | undefined
  if (target) {
    const editable = readable.calendars.filter((candidate) => candidate.canEdit)
    moveTo = matchCalendar(readable, target, editable)
    if (!moveTo)
      return { output: `No calendar you can add to matches "${target}". Calendars: ${editable.map(readable.label).join("; ")}. Ask which one they mean.` }
    if (moveTo === calendar) moveTo = undefined
    else if (event.recurring)
      return { output: "This event repeats; moving a series to another calendar isn't possible here. The user can do it in their calendar app." }
    else if (!event.isOrganizer && event.attendees.some((person) => !person.self))
      return { output: "This is someone else's invitation; it can't be moved to another calendar. The user can only answer or delete it." }
  }
  if (moveTo) Object.assign(after, { accountId: moveTo.accountId, calendarId: moveTo.id, calendarName: moveTo.name })

  if (typeof args.title === "string" && text(args.title, 300)) after.title = text(args.title, 300)
  if (typeof args.location === "string") after.location = text(args.location, 500)
  if (typeof args.description === "string") after.description = text(args.description, 5000)
  const start = text(args.start, 16)
  const end = text(args.end, 16)
  if (start || end) {
    const length = before.allDay ? 0 : minutesBetween(before.start, before.end)
    if (DATE.test(start)) {
      after.allDay = true
      after.start = start
      after.end = DATE.test(end) && end >= start ? addDays(end, 1) : addDays(start, before.allDay ? Math.max(1, Math.round((Date.parse(before.end) - Date.parse(before.start)) / DAY_MS)) : 1)
    } else if (start) {
      const wall = CLOCK.test(start) ? `${before.start.slice(0, 10)}T${start}` : start
      if (!WALL.test(wall)) return { output: "start must be YYYY-MM-DDTHH:MM, HH:MM or YYYY-MM-DD." }
      after.allDay = false
      after.start = wall
      const endWall = CLOCK.test(end) ? `${wall.slice(0, 10)}T${end}` : end
      after.end = WALL.test(endWall) && endWall > wall ? endWall : addMinutes(wall, length || 60)
    } else {
      const endWall = CLOCK.test(end) ? `${before.start.slice(0, 10)}T${end}` : end
      if (before.allDay ? !DATE.test(end) : !WALL.test(endWall) || endWall <= before.start)
        return { output: "end must come after the start, in the same format." }
      after.end = before.allDay ? addDays(end, 1) : endWall
    }
  }

  const changed = (["title", "start", "end", "allDay", "location", "description"] as const).some((field) => after[field] !== before[field])
  if (!moveTo && !changed) return { output: "Nothing to change: give what should be different." }
  if (!event.canEdit && changed)
    return { output: "This event can't be changed from here: it's someone else's invitation or a read-only calendar. The user can answer or delete it." }

  const widget: EviChangeWidget = {
    kind: "change",
    id: randomUUID(),
    action: moveTo ? "move" : "update",
    status: "pending",
    timeZone: context.timeZone,
    before,
    after,
    guests: before.attendees.length > 0,
  }
  const series = event.recurring && !moveTo ? " Only this occurrence changed; the rest of the series stays." : ""
  return carryOut(
    context,
    widget,
    `${moveTo ? `Moved to ${readable.label(moveTo)}` : "Changed"}: ${after.title}.${series}`
  )
}

async function deleteEventTool(context: CalendarToolContext, args: Record<string, unknown>): Promise<ToolResult> {
  const readable = await readableCalendars(context)
  const found = await findEvent(context, readable, args)
  if ("output" in found) return found
  const { event, calendar } = found
  const series = args.series === true && event.recurring
  const widget: EviChangeWidget = {
    kind: "change",
    id: randomUUID(),
    action: "delete",
    status: "pending",
    timeZone: context.timeZone,
    before: snapshotOf(event, calendar.name, context.timeZone),
    guests: event.attendees.some((person) => !person.self),
    ...(series ? { series: true } : {}),
    // Someone else's invitation can't come back as theirs: putting it back would invite people anew.
    ...(!event.isOrganizer && event.organizer ? { invitation: true } : {}),
  }
  return carryOut(
    context,
    widget,
    `Deleted "${event.title}" from ${readable.label(calendar)}${series ? ", every occurrence (can't be undone)" : event.recurring ? ", this occurrence only" : ""}${widget.invitation ? " (an invitation: can't be undone)" : ""}.`
  )
}

export async function runCalendarTool(name: string, rawArgs: string, context: CalendarToolContext): Promise<ToolResult> {
  if (!isTimeZone(context.timeZone)) context = { ...context, timeZone: "Europe/Amsterdam" }
  const args = parse(rawArgs)
  switch (name) {
    case "list_calendars":
      return listCalendarsTool(context)
    case "draft_event":
      return draftEvent(context, args)
    case "change_event":
      return changeEvent(context, args)
    case "delete_event":
      return deleteEventTool(context, args)
    default:
      return listEventsTool(context, args)
  }
}
