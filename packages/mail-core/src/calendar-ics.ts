/**
 * iCalendar as CalDAV servers (iCloud) keep it: one file per event, a repeating
 * one with its rule and its changed occurrences together. Reading turns a file
 * into the events of a stretch of time; writing changes the file and leaves what
 * this app doesn't know about (alarms, attachments) as it was.
 */
import ICAL from "ical.js"
import { isTimeZone, offsetAt, wallTimeToInstant } from "./calendar-time"
import type {
  CalendarAttendee,
  CalendarEvent,
  CalendarEventInput,
  CalendarPerson,
  CalendarRepeat,
  CalendarResponse,
  CalendarView,
} from "./calendar-types"
import { ProviderError } from "./provider"

type Component = InstanceType<typeof ICAL.Component>
type Property = InstanceType<typeof ICAL.Property>
type Time = InstanceType<typeof ICAL.Time>
type Zone = InstanceType<typeof ICAL.Timezone>

export type IcsContext = {
  accountId: string
  calendar: CalendarView
  /** The account's own addresses, lower case: which guest is "me". */
  addresses: string[]
  /** For times written without a zone ("floating"): the reader's. */
  timeZone: string
}

/** A series never ends; reading one stops after this many occurrences. */
const MAX_OCCURRENCES = 20_000
const DAY_MS = 24 * 60 * 60 * 1000

const gone = () => new ProviderError("Event not found in its file", { status: 404 })

/** An event's id: its file, and for one occurrence of a series which one ("file.ics#20261211T080000Z"). */
export function splitEventId(id: string): { resource: string; occurrence: string | null } {
  const at = id.lastIndexOf("#")
  return at < 0 ? { resource: id, occurrence: null } : { resource: id.slice(0, at), occurrence: id.slice(at + 1) }
}

const pad = (value: number, length = 2) => String(value).padStart(length, "0")
const dateOf = (time: Time) => `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}`
const wallOf = (time: Time) => `${dateOf(time)}T${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}`

type Zones = { known: Map<string, Zone>; fallback: string }

function zonesOf(root: Component, fallback: string): Zones {
  const known = new Map<string, Zone>()
  for (const component of root.getAllSubcomponents("vtimezone")) {
    const tzid = component.getFirstPropertyValue("tzid")
    if (typeof tzid === "string") known.set(tzid, new ICAL.Timezone(component))
  }
  return { known, fallback }
}

/** How a time was written: in UTC, in a named zone, or in none. */
type Written = { utc: boolean; tzid: string | null }

function writtenAs(property: Property): Written {
  const value = property.getFirstValue() as Time
  const tzid = property.getParameter("tzid")
  return { utc: value.zone === ICAL.Timezone.utcTimezone, tzid: typeof tzid === "string" ? tzid : null }
}

function instantOf(time: Time, written: Written, zones: Zones): Date {
  const wall = wallOf(time)
  if (written.utc) return new Date(`${wall}Z`)
  if (written.tzid && isTimeZone(written.tzid)) return wallTimeToInstant(wall, written.tzid)
  // A zone only the file describes (Outlook's "W. Europe Standard Time").
  const zone = written.tzid ? zones.known.get(written.tzid) : undefined
  if (zone) return new Date(new Date(`${wall}Z`).getTime() - zone.utcOffset(time) * 1000)
  return wallTimeToInstant(wall, zones.fallback)
}

const basic = (instant: Date) => instant.toISOString().replace(/[-:]|\.\d{3}/g, "")

/** Which occurrence of a series a time is: the same however the file writes it. */
const occurrenceKey = (time: Time, written: Written, zones: Zones) =>
  time.isDate ? dateOf(time).replaceAll("-", "") : basic(instantOf(time, written, zones))

const addDays = (date: string, days: number) =>
  new Date(new Date(`${date}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10)

type Span = { start: string; end: string; allDay: boolean; startMs: number; endMs: number }

/** When an event (or one occurrence, starting at `start`) takes place. */
function spanOf(vevent: Component, start: Time, zones: Zones): Span | null {
  const startProperty = vevent.getFirstProperty("dtstart")
  if (!startProperty) return null
  const first = startProperty.getFirstValue() as Time
  const written = writtenAs(startProperty)
  const endProperty = vevent.getFirstProperty("dtend")
  const duration = vevent.getFirstPropertyValue("duration") as InstanceType<typeof ICAL.Duration> | null
  if (first.isDate) {
    const end = endProperty ? (endProperty.getFirstValue() as Time) : null
    const days = end
      ? Math.round((Date.parse(`${dateOf(end)}T00:00:00Z`) - Date.parse(`${dateOf(first)}T00:00:00Z`)) / DAY_MS)
      : duration
        ? Math.round(duration.toSeconds() / 86_400)
        : 1
    const from = dateOf(start)
    const until = addDays(from, Math.max(days, 1))
    return {
      start: from,
      end: until,
      allDay: true,
      startMs: wallTimeToInstant(`${from}T00:00:00`, zones.fallback).getTime(),
      endMs: wallTimeToInstant(`${until}T00:00:00`, zones.fallback).getTime(),
    }
  }
  const firstMs = instantOf(first, written, zones).getTime()
  const length = endProperty
    ? instantOf(endProperty.getFirstValue() as Time, writtenAs(endProperty), zones).getTime() - firstMs
    : duration
      ? duration.toSeconds() * 1000
      : 0
  const startMs = instantOf(start, written, zones).getTime()
  const endMs = startMs + Math.max(length, 0)
  return { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(), allDay: false, startMs, endMs }
}

/** Within [from, to); an event without length counts at its start. */
const within = (span: Span, from: Date, to: Date) =>
  span.startMs < to.getTime() && (span.endMs > from.getTime() || (span.endMs === span.startMs && span.startMs >= from.getTime()))

const text = (vevent: Component, name: string) => {
  const value = vevent.getFirstPropertyValue(name)
  return typeof value === "string" && value.trim() ? value : null
}

const parameter = (property: Property, name: string) => {
  const value = property.getParameter(name)
  return (Array.isArray(value) ? value[0] : value) ?? null
}

/** The address of an ORGANIZER or ATTENDEE line; some servers put it in EMAIL instead. */
function addressOf(property: Property): string | null {
  const value = String(property.getFirstValue() ?? "")
  const email = /^mailto:/i.test(value) ? value.slice(7) : parameter(property, "email")
  return email && email.includes("@") ? email.trim() : null
}

const personOf = (property: Property | null): CalendarPerson | null => {
  const email = property && addressOf(property)
  return email ? { email, name: parameter(property!, "cn") } : null
}

const RESPONSES: Record<string, CalendarResponse> = {
  ACCEPTED: "accepted",
  DECLINED: "declined",
  TENTATIVE: "tentative",
}
const PARTSTAT: Record<Exclude<CalendarResponse, "needsAction">, string> = {
  accepted: "ACCEPTED",
  declined: "DECLINED",
  tentative: "TENTATIVE",
}

export const MEETING_LINK =
  /https:\/\/(?:teams\.microsoft\.com\/l\/meetup-join\/|teams\.live\.com\/meet\/|meet\.google\.com\/|[\w-]+\.zoom\.us\/j\/|facetime\.apple\.com\/join)[^\s<>"]*/i

function toEvent(vevent: Component, id: string, span: Span, recurring: boolean, context: IcsContext): CalendarEvent {
  const organizer = personOf(vevent.getFirstProperty("organizer"))
  const mine = (email: string) => context.addresses.includes(email.toLowerCase())
  const attendees: CalendarAttendee[] = []
  for (const property of vevent.getAllProperties("attendee")) {
    const email = addressOf(property)
    const kind = parameter(property, "cutype")?.toUpperCase()
    if (!email || kind === "ROOM" || kind === "RESOURCE") continue
    const role = parameter(property, "role")?.toUpperCase()
    attendees.push({
      email,
      name: parameter(property, "cn"),
      response: RESPONSES[parameter(property, "partstat")?.toUpperCase() ?? ""] ?? "needsAction",
      organizer: role === "CHAIR" || email.toLowerCase() === organizer?.email.toLowerCase(),
      self: mine(email),
      optional: role === "OPT-PARTICIPANT",
    })
  }
  const isOrganizer = attendees.length === 0 || !organizer || mine(organizer.email)
  const self = attendees.find((attendee) => attendee.self)
  const location = text(vevent, "location")
  const description = text(vevent, "description")
  const meetingUrl =
    text(vevent, "x-google-conference") ??
    [text(vevent, "url"), location, description].map((value) => value?.match(MEETING_LINK)?.[0]).find(Boolean) ??
    null
  return {
    id,
    accountId: context.accountId,
    calendarId: context.calendar.id,
    title: text(vevent, "summary") ?? "",
    location,
    description,
    start: span.start,
    end: span.end,
    allDay: span.allDay,
    organizer,
    isOrganizer,
    attendees,
    myResponse: isOrganizer || !self ? null : self.response,
    recurring,
    meetingUrl,
    webLink: null,
    free: text(vevent, "transp")?.toUpperCase() === "TRANSPARENT",
    canEdit: context.calendar.canEdit && isOrganizer,
  }
}

type Parsed = { root: Component; zones: Zones; masters: Component[]; changed: Map<string, Component> }

function parse(ics: string, fallbackZone: string): Parsed {
  let root: Component
  try {
    root = new ICAL.Component(ICAL.parse(ics))
  } catch {
    throw new ProviderError("Calendar file could not be read")
  }
  const zones = zonesOf(root, fallbackZone)
  const masters: Component[] = []
  const changed = new Map<string, Component>()
  for (const vevent of root.getAllSubcomponents("vevent")) {
    const moved = vevent.getFirstProperty("recurrence-id")
    if (moved) changed.set(occurrenceKey(moved.getFirstValue() as Time, writtenAs(moved), zones), vevent)
    else masters.push(vevent)
  }
  return { root, zones, masters, changed }
}

const repeats = (vevent: Component) => vevent.hasProperty("rrule") || vevent.hasProperty("rdate")
const cancelled = (vevent: Component) => text(vevent, "status")?.toUpperCase() === "CANCELLED"

/** The occurrences of a series in order, each with its key; stops when `visit` says so. */
function eachOccurrence(master: Component, zones: Zones, visit: (start: Time, key: string) => boolean | void) {
  const property = master.getFirstProperty("dtstart")
  if (!property) return
  const written = writtenAs(property)
  const expansion = new ICAL.RecurExpansion({ component: master, dtstart: property.getFirstValue() as Time })
  for (let count = 0; count < MAX_OCCURRENCES; count++) {
    const start = expansion.next()
    if (!start) return
    if (visit(start, occurrenceKey(start, written, zones)) === false) return
  }
}

/** The events of one file in [from, to), a series as its single occurrences. */
export function eventsFromIcs(ics: string, resource: string, context: IcsContext, from: Date, to: Date): CalendarEvent[] {
  const { zones, masters, changed } = parse(ics, context.timeZone)
  const events: CalendarEvent[] = []
  const add = (vevent: Component, id: string, start: Time, recurring: boolean) => {
    const span = spanOf(vevent, start, zones)
    if (span && within(span, from, to)) events.push(toEvent(vevent, id, span, recurring, context))
    return span
  }
  for (const master of masters) {
    const start = master.getFirstPropertyValue("dtstart") as Time | null
    if (!start || cancelled(master)) continue
    if (!repeats(master)) {
      add(master, resource, start, false)
      continue
    }
    eachOccurrence(master, zones, (occurrence, key) => {
      if (changed.has(key)) return
      const span = add(master, `${resource}#${key}`, occurrence, true)
      if (span && span.startMs >= to.getTime()) return false
    })
  }
  // Occurrences that were moved or changed, wherever they went.
  for (const [key, vevent] of changed) {
    const start = vevent.getFirstPropertyValue("dtstart") as Time | null
    if (start && !cancelled(vevent)) add(vevent, `${resource}#${key}`, start, true)
  }
  return events.sort((a, b) => a.start.localeCompare(b.start))
}

/**
 * When the event of a file takes place, to find it again by time: a day wider on
 * each side, as an all-day event falls in whichever zone it is read. Null for a
 * series, which is read whole.
 */
export function icsWindow(ics: string): { from: Date; to: Date } | null {
  const { zones, masters, changed } = parse(ics, "UTC")
  const master = masters[0]
  if (!master || masters.length > 1 || changed.size > 0 || repeats(master)) return null
  const start = master.getFirstPropertyValue("dtstart") as Time | null
  const span = start ? spanOf(master, start, zones) : null
  if (!span) return null
  return { from: new Date(span.startMs - DAY_MS), to: new Date(Math.max(span.endMs, span.startMs) + DAY_MS) }
}

const RULES: Record<Exclude<CalendarRepeat, "none">, string> = {
  daily: "FREQ=DAILY",
  weekdays: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
  weekly: "FREQ=WEEKLY",
  monthly: "FREQ=MONTHLY",
  yearly: "FREQ=YEARLY",
}

const offsetText = (ms: number) => {
  const minutes = Math.round(Math.abs(ms) / 60_000)
  return `${ms < 0 ? "-" : "+"}${pad(Math.floor(minutes / 60))}${pad(minutes % 60)}`
}

/**
 * A VTIMEZONE for an IANA zone, as the standard asks beside every TZID. Servers
 * know these zones themselves; this describes the year's clock changes for those
 * that read it.
 */
export function timeZoneComponent(tzid: string, year: number): Component {
  const lines = ["BEGIN:VTIMEZONE", `TZID:${tzid}`]
  const startOfYear = Date.UTC(year, 0, 1)
  let before = offsetAt(startOfYear, tzid)
  let changes = 0
  for (let day = 0; day < 366; day++) {
    let low = startOfYear + day * DAY_MS
    let high = low + DAY_MS
    const after = offsetAt(high, tzid)
    if (after === before) continue
    // The minute the clock changes.
    while (high - low > 60_000) {
      const middle = low + Math.floor((high - low) / 120_000) * 60_000
      if (offsetAt(middle, tzid) === before) low = middle
      else high = middle
    }
    const local = new Date(high + before)
    const date = local.getUTCDate()
    const lastDay = new Date(Date.UTC(year, local.getUTCMonth() + 1, 0)).getUTCDate()
    const nth = date > lastDay - 7 ? -1 : Math.ceil(date / 7)
    const weekday = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][local.getUTCDay()]
    const kind = after > before ? "DAYLIGHT" : "STANDARD"
    lines.push(
      `BEGIN:${kind}`,
      `DTSTART:${basic(local).slice(0, 15)}`,
      `TZOFFSETFROM:${offsetText(before)}`,
      `TZOFFSETTO:${offsetText(after)}`,
      `RRULE:FREQ=YEARLY;BYMONTH=${local.getUTCMonth() + 1};BYDAY=${nth}${weekday}`,
      `END:${kind}`
    )
    before = after
    changes++
  }
  if (changes === 0)
    lines.push(
      "BEGIN:STANDARD",
      "DTSTART:19700101T000000",
      `TZOFFSETFROM:${offsetText(before)}`,
      `TZOFFSETTO:${offsetText(before)}`,
      "END:STANDARD"
    )
  lines.push("END:VTIMEZONE")
  return new ICAL.Component(ICAL.parse(lines.join("\r\n")))
}

const now = () => ICAL.Time.fromJSDate(new Date(), true)

function setText(vevent: Component, name: string, value: string) {
  if (value) vevent.updatePropertyWithValue(name, value)
  else vevent.removeAllProperties(name)
}

function timeValue(value: string, allDay: boolean): Time {
  const [year, month, day] = value.slice(0, 10).split("-").map(Number)
  if (allDay) return ICAL.Time.fromData({ year, month, day, isDate: true })
  const [hour, minute] = value.slice(11, 16).split(":").map(Number)
  return ICAL.Time.fromData({ year, month, day, hour, minute, second: 0, isDate: false })
}

function setTime(vevent: Component, name: string, value: string, input: CalendarEventInput) {
  vevent.removeAllProperties(name)
  const property = new ICAL.Property(name)
  property.setValue(timeValue(value, input.allDay))
  if (!input.allDay) property.setParameter("tzid", input.timeZone)
  vevent.addProperty(property)
}

function setTimes(root: Component, vevent: Component, input: CalendarEventInput) {
  setTime(vevent, "dtstart", input.start, input)
  setTime(vevent, "dtend", input.end, input)
  vevent.removeAllProperties("duration")
  if (input.allDay) return
  const described = root.getAllSubcomponents("vtimezone").some((zone) => zone.getFirstPropertyValue("tzid") === input.timeZone)
  if (!described) root.addSubcomponent(timeZoneComponent(input.timeZone, Number(input.start.slice(0, 4))))
}

function attendeeLine(person: CalendarPerson) {
  const property = new ICAL.Property("attendee")
  property.setValue(`mailto:${person.email}`)
  if (person.name) property.setParameter("cn", person.name)
  property.setParameter("cutype", "INDIVIDUAL")
  property.setParameter("role", "REQ-PARTICIPANT")
  property.setParameter("partstat", "NEEDS-ACTION")
  property.setParameter("rsvp", "TRUE")
  return property
}

/**
 * The guests become `guests` plus whoever was there on other grounds (the
 * account itself, the organizer, rooms). Who stays keeps their answer.
 */
function setGuests(vevent: Component, guests: CalendarPerson[], self: CalendarPerson, addresses: string[]) {
  const wanted = new Map(guests.map((person) => [person.email.toLowerCase(), person]))
  const organizer = personOf(vevent.getFirstProperty("organizer"))?.email.toLowerCase()
  for (const property of vevent.getAllProperties("attendee")) {
    const email = addressOf(property)?.toLowerCase()
    const kind = parameter(property, "cutype")?.toUpperCase()
    const fixed = !email || kind === "ROOM" || kind === "RESOURCE" || email === organizer || addresses.includes(email)
    if (fixed) continue
    if (wanted.has(email)) wanted.delete(email)
    else vevent.removeProperty(property)
  }
  for (const person of wanted.values()) vevent.addProperty(attendeeLine(person))
  const invited = vevent.getAllProperties("attendee").some((property) => {
    const email = addressOf(property)?.toLowerCase()
    return email && email !== organizer && !addresses.includes(email)
  })
  if (invited && !vevent.hasProperty("organizer")) {
    // With guests the event needs an organizer, who is also on the list.
    const property = new ICAL.Property("organizer")
    property.setValue(`mailto:${self.email}`)
    if (self.name) property.setParameter("cn", self.name)
    vevent.addProperty(property)
    const own = attendeeLine(self)
    own.setParameter("role", "CHAIR")
    own.setParameter("partstat", "ACCEPTED")
    own.removeParameter("rsvp")
    vevent.addProperty(own)
  }
  if (!invited && (!organizer || addresses.includes(organizer))) {
    vevent.removeAllProperties("organizer")
    vevent.removeAllProperties("attendee")
  }
}

function setFields(root: Component, vevent: Component, input: CalendarEventInput, self: CalendarPerson, addresses: string[]) {
  setText(vevent, "summary", input.title)
  setText(vevent, "location", input.location)
  setText(vevent, "description", input.description)
  setTimes(root, vevent, input)
  setGuests(vevent, input.attendees, self, addresses)
}

/** Marks a change, so servers and guests' calendars take this version over the last. */
function touch(vevent: Component) {
  const sequence = Number(vevent.getFirstPropertyValue("sequence") ?? 0)
  vevent.updatePropertyWithValue("sequence", Number.isFinite(sequence) ? sequence + 1 : 1)
  vevent.updatePropertyWithValue("dtstamp", now())
  vevent.updatePropertyWithValue("last-modified", now())
}

/** A new event as a file of its own. */
export function buildIcs(input: CalendarEventInput, uid: string, self: CalendarPerson, addresses: string[]): string {
  const root = new ICAL.Component(["vcalendar", [], []])
  root.addPropertyWithValue("version", "2.0")
  root.addPropertyWithValue("prodid", "-//Even//Even plannen//EN")
  root.addPropertyWithValue("calscale", "GREGORIAN")
  const vevent = new ICAL.Component("vevent")
  vevent.addPropertyWithValue("uid", uid)
  vevent.addPropertyWithValue("dtstamp", now())
  vevent.addPropertyWithValue("created", now())
  vevent.addPropertyWithValue("sequence", 0)
  setFields(root, vevent, input, self, addresses)
  if (input.repeat && input.repeat !== "none")
    vevent.addPropertyWithValue("rrule", ICAL.Recur.fromString(RULES[input.repeat]))
  root.addSubcomponent(vevent)
  return root.toString()
}

/** The start of occurrence `key` as the series writes its times. */
function occurrenceStart(master: Component, zones: Zones, key: string): Time | null {
  let found: Time | null = null
  eachOccurrence(master, zones, (start, candidate) => {
    if (candidate === key) found = start.clone()
    // Keys sort by time: past it, it isn't there.
    return candidate < key
  })
  return found
}

/** The part of the file an id points at: the event, or one occurrence (made its own when it wasn't yet). */
function target(parsed: Parsed, occurrence: string | null, create: boolean): Component | null {
  const master = parsed.masters[0]
  if (!occurrence) return master ?? null
  const existing = parsed.changed.get(occurrence)
  if (existing || !create) return existing ?? null
  if (!master) return null
  const start = occurrenceStart(master, parsed.zones, occurrence)
  const startProperty = master.getFirstProperty("dtstart")
  if (!start || !startProperty) return null
  const copy = new ICAL.Component(JSON.parse(JSON.stringify(master.toJSON())))
  for (const name of ["rrule", "rdate", "exdate", "exrule"]) copy.removeAllProperties(name)
  const moved = new ICAL.Property("recurrence-id")
  moved.setValue(start)
  const tzid = startProperty.getParameter("tzid")
  if (typeof tzid === "string") moved.setParameter("tzid", tzid)
  copy.addProperty(moved)
  parsed.root.addSubcomponent(copy)
  return copy
}

/** The file with one event (or one occurrence of a series) changed to `input`. */
export function changeIcs(
  ics: string,
  occurrence: string | null,
  input: CalendarEventInput,
  self: CalendarPerson,
  addresses: string[]
): string {
  const parsed = parse(ics, input.timeZone)
  const vevent = target(parsed, occurrence, true)
  if (!vevent) throw gone()
  setFields(parsed.root, vevent, input, self, addresses)
  touch(vevent)
  return parsed.root.toString()
}

/** The file without one occurrence; null when nothing would be left of it. */
export function removeOccurrence(ics: string, occurrence: string, timeZone: string): string | null {
  const parsed = parse(ics, timeZone)
  const master = parsed.masters[0]
  const changed = parsed.changed.get(occurrence)
  if (!master) return null
  const startProperty = master.getFirstProperty("dtstart")
  // A moved occurrence is left out at the time the series had it.
  const start = changed
    ? (changed.getFirstPropertyValue("recurrence-id") as Time)
    : occurrenceStart(master, parsed.zones, occurrence)
  if (!start || !startProperty) throw gone()
  if (changed) parsed.root.removeSubcomponent(changed)
  const skipped = new ICAL.Property("exdate")
  skipped.setValue(start)
  const tzid = (changed?.getFirstProperty("recurrence-id") ?? startProperty).getParameter("tzid")
  if (typeof tzid === "string") skipped.setParameter("tzid", tzid)
  master.addProperty(skipped)
  touch(master)
  return parsed.root.toString()
}

/** The file with the account's own answer to the invitation. */
export function answerIcs(
  ics: string,
  occurrence: string | null,
  answer: Exclude<CalendarResponse, "needsAction">,
  addresses: string[],
  timeZone: string
): string {
  const parsed = parse(ics, timeZone)
  // One occurrence answered apart when the file has it apart; else the answer is for the series.
  const vevent = target(parsed, occurrence, false) ?? parsed.masters[0] ?? [...parsed.changed.values()][0]
  if (!vevent) throw gone()
  let answered = false
  for (const property of vevent.getAllProperties("attendee")) {
    const email = addressOf(property)?.toLowerCase()
    if (!email || !addresses.includes(email)) continue
    property.setParameter("partstat", PARTSTAT[answer])
    property.removeParameter("rsvp")
    answered = true
  }
  if (!answered) throw new ProviderError("Not a guest of this event")
  vevent.updatePropertyWithValue("dtstamp", now())
  return parsed.root.toString()
}
