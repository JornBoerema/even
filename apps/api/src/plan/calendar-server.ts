import { createHash, randomUUID } from "node:crypto"
import type { CalendarAccount, MailAccount } from "@even/db"
import { getDb } from "@even/db"
import {
  createGoogleEvent,
  deleteGoogleEvent,
  listGoogleCalendars,
  listGoogleEvents,
  respondGoogleEvent,
  updateGoogleEvent,
} from "@even/mail-core/calendar-google"
import {
  createIcloudEvent,
  deleteIcloudEvent,
  discoverIcloud,
  listIcloudCalendars,
  listIcloudEvents,
  respondIcloudEvent,
  updateIcloudEvent,
  type IcloudAccount,
} from "@even/mail-core/calendar-icloud"
import {
  createOutlookEvent,
  deleteOutlookEvent,
  listOutlookCalendars,
  listOutlookEvents,
  respondOutlookEvent,
  updateOutlookEvent,
} from "@even/mail-core/calendar-outlook"
import { buildIcs, changeIcs, eventsFromIcs, icsWindow, removeOccurrence, splitEventId } from "@even/mail-core/calendar-ics"
import {
  OWN_CALENDARS_ID,
  OWN_CALENDAR_COLORS,
  hasCalendarScope,
  type CalendarAccountView,
  type CalendarEvent,
  type CalendarEventInput,
  type CalendarResponse,
  type CalendarView,
  type LinkableMailbox,
} from "@even/mail-core/calendar-types"
import { mapInChunks } from "@even/mail-core/http"
import { ProviderError, ReauthRequiredError } from "@even/mail-core/provider"
import { openToken, sealToken } from "@even/mail-core/secrets"
import { firstFreeColor } from "@even/mail-core/types"
import { tokenKey, withAccessToken, type MailViewer } from "../mail/accounts-server"
import { report } from "../lib/report"

export class CalendarNotFoundError extends Error {}
export class CalendarReadOnlyError extends Error {}
export class CalendarAccessError extends Error {}
/** Apple refused the address or the app-specific password. */
export class IcloudRejectedError extends Error {}
/** The last own calendar stays: there is always one to put an event in. */
export class LastCalendarError extends Error {}

/** Refused for lack of the calendar grant (Google 403, Graph ErrorAccessDenied). */
const isMissingAccess = (error: unknown) => error instanceof ProviderError && error.status === 403

type Answer = Exclude<CalendarResponse, "needsAction">

/** What every kind of calendar account can do, whichever provider is behind it. */
type Calendars = {
  list(): Promise<CalendarView[]>
  events(calendar: CalendarView, from: Date, to: Date, timeZone: string): Promise<CalendarEvent[]>
  create(calendar: CalendarView, input: CalendarEventInput): Promise<CalendarEvent | null>
  update(calendar: CalendarView, eventId: string, input: CalendarEventInput): Promise<CalendarEvent | null>
  remove(calendar: CalendarView, eventId: string, series: boolean, timeZone: string): Promise<void>
  respond(calendar: CalendarView, eventId: string, answer: Answer, timeZone: string): Promise<CalendarEvent | null>
}

const googleCalendars = (account: MailAccount, token: string): Calendars => ({
  list: () => listGoogleCalendars(token, account.id),
  events: (calendar, from, to) => listGoogleEvents(token, calendar, from, to),
  create: (calendar, input) => createGoogleEvent(token, calendar, input),
  update: (calendar, eventId, input) => updateGoogleEvent(token, calendar, eventId, input),
  remove: (calendar, eventId, series) => deleteGoogleEvent(token, calendar.id, eventId, series),
  respond: (calendar, eventId, answer) => respondGoogleEvent(token, calendar, eventId, answer),
})

const outlookCalendars = (account: MailAccount, token: string): Calendars => ({
  list: () => listOutlookCalendars(token, account.id),
  events: (calendar, from, to, timeZone) => listOutlookEvents(token, calendar, account.email, from, to, timeZone),
  create: (calendar, input) => createOutlookEvent(token, calendar, account.email, input),
  update: (calendar, eventId, input) => updateOutlookEvent(token, calendar, account.email, eventId, input),
  remove: (calendar, eventId, series) => deleteOutlookEvent(token, calendar.id, eventId, series),
  respond: (calendar, eventId, answer, timeZone) =>
    respondOutlookEvent(token, calendar, account.email, eventId, answer, timeZone),
})

const icloudCalendars = (account: IcloudAccount): Calendars => ({
  list: () => listIcloudCalendars(account),
  events: (calendar, from, to, timeZone) => listIcloudEvents(account, calendar, from, to, timeZone),
  create: (calendar, input) => createIcloudEvent(account, calendar, input),
  update: (calendar, eventId, input) => updateIcloudEvent(account, calendar, eventId, input),
  remove: (calendar, eventId, series, timeZone) => deleteIcloudEvent(account, calendar, eventId, series, timeZone),
  respond: (calendar, eventId, answer, timeZone) => respondIcloudEvent(account, calendar, eventId, answer, timeZone),
})

const DAY_MS = 24 * 60 * 60 * 1000

const ownerOf = (viewer: MailViewer) => ({ userId: viewer.userId, organizationId: viewer.organizationId })

/** Own calendars have no guests: nobody would be told of an invitation. */
const withoutGuests = (input: CalendarEventInput): CalendarEventInput => ({ ...input, attendees: [] })
const NOBODY = { email: "", name: null }

const ownContext = (calendar: CalendarView, timeZone: string) => ({
  accountId: OWN_CALENDARS_ID,
  calendar,
  addresses: [],
  timeZone,
})

/** The event as it stands in `ics` around the time `input` gives it. */
function ownWritten(ics: string, id: string, calendar: CalendarView, input: CalendarEventInput) {
  const around = new Date(`${input.start.slice(0, 10)}T00:00:00Z`).getTime()
  const events = eventsFromIcs(
    ics,
    splitEventId(id).resource,
    ownContext(calendar, input.timeZone),
    new Date(around - 2 * DAY_MS),
    new Date(around + 3 * DAY_MS)
  )
  return events.find((event) => event.id === id) ?? events[0] ?? null
}

const windowOf = (ics: string) => {
  const window = icsWindow(ics)
  return { startsAt: window?.from ?? null, endsAt: window?.to ?? null }
}

/** The person's own calendars, kept by Even: each event an iCalendar file in the database. */
const ownCalendars = (viewer: MailViewer): Calendars => {
  const db = getDb()
  const stored = async (calendar: CalendarView, resource: string) => {
    const row = await db.ownCalendarEvent.findFirst({ where: { id: resource, calendarId: calendar.id } })
    if (!row) throw new CalendarNotFoundError()
    return row
  }
  return {
    list: async () => {
      const rows = await db.ownCalendar.findMany({
        where: ownerOf(viewer),
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      })
      return rows.map((row, index) => ({
        id: row.id,
        accountId: OWN_CALENDARS_ID,
        name: row.name,
        color: row.color,
        canEdit: true,
        primary: index === 0,
        shownByDefault: true,
      }))
    },
    events: async (calendar, from, to, timeZone) => {
      const rows = await db.ownCalendarEvent.findMany({
        where: {
          calendarId: calendar.id,
          OR: [{ startsAt: null }, { startsAt: { lt: to }, endsAt: { gt: from } }],
        },
      })
      return rows.flatMap((row) => {
        try {
          return eventsFromIcs(row.ics, row.id, ownContext(calendar, timeZone), from, to)
        } catch {
          // One file that can't be read doesn't hide the rest of the calendar.
          return []
        }
      })
    },
    create: async (calendar, input) => {
      const id = randomUUID()
      const ics = buildIcs(withoutGuests(input), id, NOBODY, [])
      await db.ownCalendarEvent.create({ data: { id, calendarId: calendar.id, ics, ...windowOf(ics) } })
      return ownWritten(ics, id, calendar, input)
    },
    update: async (calendar, eventId, input) => {
      const { resource, occurrence } = splitEventId(eventId)
      const row = await stored(calendar, resource)
      const ics = changeIcs(row.ics, occurrence, withoutGuests(input), NOBODY, [])
      await db.ownCalendarEvent.update({ where: { id: row.id }, data: { ics, ...windowOf(ics) } })
      return ownWritten(ics, eventId, calendar, input)
    },
    remove: async (calendar, eventId, series, timeZone) => {
      const { resource, occurrence } = splitEventId(eventId)
      if (occurrence && !series) {
        const row = await stored(calendar, resource)
        const ics = removeOccurrence(row.ics, occurrence, timeZone)
        if (ics) return void (await db.ownCalendarEvent.update({ where: { id: row.id }, data: { ics, ...windowOf(ics) } }))
      }
      // Already gone counts as done.
      await db.ownCalendarEvent.deleteMany({ where: { id: resource, calendarId: calendar.id } })
    },
    respond: async () => {
      // Nobody invites anyone to an own calendar.
      throw new CalendarReadOnlyError()
    },
  }
}

/** An account whose calendars show: a connected mailbox, an iCloud account, or the person's own calendars. */
type OwnAccount = { id: typeof OWN_CALENDARS_ID; email: string; status: "active" }
type Source = { color: number } & (
  | { kind: "mailbox"; account: MailAccount }
  | { kind: "icloud"; account: CalendarAccount }
  | { kind: "own"; account: OwnAccount; viewer: MailViewer }
)

const mayRead = (source: Source) =>
  source.kind !== "mailbox" || hasCalendarScope(source.account.provider, source.account.scope)

/** Calendars belong to whoever signed in: a shared mailbox or a split-off address has none here. */
const ownMailboxes = (viewer: MailViewer) => ({
  userId: viewer.userId,
  organizationId: viewer.organizationId,
  account: { mailbox: null, parentId: null },
})

/** The viewer's accounts in this organization: mailboxes first, as Even mailen lists them. */
async function sourcesOf(viewer: MailViewer): Promise<Source[]> {
  const db = getDb()
  const [mailboxes, icloud] = await Promise.all([
    db.mailConnection.findMany({
      // Only the mailboxes whose calendars the person chose to link.
      where: { ...ownMailboxes(viewer), calendar: true },
      include: { account: true },
      orderBy: { createdAt: "asc" },
    }),
    db.calendarAccount.findMany({
      where: { userId: viewer.userId, organizationId: viewer.organizationId },
      orderBy: { createdAt: "asc" },
    }),
  ])
  return [
    ...mailboxes.map((connection) => ({ kind: "mailbox" as const, account: connection.account, color: connection.color })),
    ...icloud.map((account) => ({ kind: "icloud" as const, account, color: account.color })),
    // Last, so a mailbox's main calendar stays where new events go unless the person chooses.
    {
      kind: "own" as const,
      account: { id: OWN_CALENDARS_ID, email: "", status: "active" as const },
      viewer,
      color: 0,
    },
  ]
}

/** The sealed password only opens for the row it was written for. */
const passwordContext = (id: string) => `icloud:${id}`

/** Works on an iCloud account; a refused password marks it, so every client can ask for a new one. */
async function withIcloud<T>(account: CalendarAccount, call: (calendars: Calendars) => Promise<T>) {
  if (account.status === "reauth_required") throw new ReauthRequiredError("Already marked")
  try {
    return await call(
      icloudCalendars({
        accountId: account.id,
        email: account.email,
        password: openToken(account.password, tokenKey(), passwordContext(account.id)),
        homeUrl: account.homeUrl,
        addresses: account.addresses,
      })
    )
  } catch (error) {
    if (error instanceof ReauthRequiredError)
      await getDb().calendarAccount.updateMany({
        where: { id: account.id, status: "active" },
        data: { status: "reauth_required" },
      })
    throw error
  }
}

function withCalendars<T>(source: Source, call: (calendars: Calendars) => Promise<T>) {
  if (source.kind === "icloud") return withIcloud(source.account, call)
  if (source.kind === "own") return call(ownCalendars(source.viewer))
  const { account } = source
  return withAccessToken(account, (_provider, token) =>
    call(account.provider === "gmail" ? googleCalendars(account, token) : outlookCalendars(account, token))
  )
}

async function loadAccount(source: Source): Promise<CalendarAccountView> {
  const { account } = source
  const provider =
    source.kind === "icloud" ? ("icloud" as const) : source.kind === "own" ? ("even" as const) : source.account.provider
  const base = { id: account.id, provider, email: account.email, color: source.color }
  if (account.status !== "active") return { ...base, state: "reauth", calendars: [] }
  if (!mayRead(source)) return { ...base, state: "needs_access", calendars: [] }
  try {
    return { ...base, state: "ok", calendars: await withCalendars(source, (calendars) => calendars.list()) }
  } catch (error) {
    if (error instanceof ReauthRequiredError) return { ...base, state: "reauth", calendars: [] }
    if (isMissingAccess(error)) return { ...base, state: "needs_access", calendars: [] }
    report("Calendar list failed", error)
    return { ...base, state: "failed", calendars: [] }
  }
}

export async function listCalendarAccounts(viewer: MailViewer): Promise<CalendarAccountView[]> {
  return Promise.all((await sourcesOf(viewer)).map(loadAccount))
}

/** The viewer's own mailboxes here whose calendars are not linked yet: what they may choose from. */
export async function listLinkableMailboxes(viewer: MailViewer): Promise<LinkableMailbox[]> {
  const connections = await getDb().mailConnection.findMany({
    where: { ...ownMailboxes(viewer), calendar: false },
    include: { account: true },
    orderBy: { createdAt: "asc" },
  })
  return connections.map(({ account, color }) => ({
    id: account.id,
    provider: account.provider,
    email: account.email,
    color,
    hasAccess: hasCalendarScope(account.provider, account.scope),
  }))
}

/**
 * Shows or hides a mailbox's calendars in Even plannen. Nothing changes at the
 * provider, and the mailbox stays in Even mailen. Says whether the calendar may
 * be read yet: without the grant, the person is asked for it next.
 */
export async function linkMailboxCalendar(viewer: MailViewer, accountId: string, linked: boolean) {
  const db = getDb()
  const connection = await db.mailConnection.findFirst({
    where: { ...ownMailboxes(viewer), accountId },
    include: { account: true },
  })
  if (!connection) throw new CalendarNotFoundError()
  if (connection.calendar !== linked)
    await db.mailConnection.update({ where: { id: connection.id }, data: { calendar: linked } })
  return { hasAccess: hasCalendarScope(connection.account.provider, connection.account.scope) }
}

/**
 * The events in [from, to) of the calendars `shows` lets through. An account that
 * fails is named in `failed` instead of failing the rest.
 */
async function readEvents(
  sources: Source[],
  from: Date,
  to: Date,
  timeZone: string,
  shows: (accountId: string, calendar: CalendarView) => boolean
) {
  const events: CalendarEvent[] = []
  const failed: string[] = []
  await Promise.all(
    sources.map(async (source) => {
      const { account } = source
      if (account.status !== "active" || !mayRead(source)) return
      try {
        await withCalendars(source, async (calendars) => {
          const shown = (await calendars.list()).filter((calendar) => shows(account.id, calendar))
          // A few calendars at a time keeps within the providers' limits.
          const lists = await mapInChunks(shown, 4, (calendar) => calendars.events(calendar, from, to, timeZone))
          for (const list of lists) events.push(...list)
        })
      } catch (error) {
        if (!(error instanceof ReauthRequiredError) && !isMissingAccess(error)) report("Calendar events failed", error)
        failed.push(account.id)
      }
    })
  )
  events.sort((a, b) => a.start.localeCompare(b.start))
  return { events, failed }
}

/** The events in [from, to) of every calendar the viewer can read and didn't hide. */
export async function listEvents(viewer: MailViewer, from: Date, to: Date, timeZone: string, hidden: Set<string>) {
  return readEvents(await sourcesOf(viewer), from, to, timeZone, (accountId, calendar) => !hidden.has(`${accountId}:${calendar.id}`))
}

/**
 * What keeps the viewer's time taken in [from, to), for a booking link: the events
 * of the calendars that are theirs to write in (not a holiday calendar, not a
 * colleague's), and of the one the link's appointments go in. Null when that one
 * can't be read now: offering times without knowing what it holds would double-book.
 */
export async function busyEvents(
  viewer: MailViewer,
  target: { accountId: string; calendarId: string },
  from: Date,
  to: Date,
  timeZone: string
) {
  const sources = await sourcesOf(viewer)
  const source = sources.find((candidate) => candidate.account.id === target.accountId)
  if (!source || source.account.status !== "active" || !mayRead(source)) return null
  const { events, failed } = await readEvents(
    sources,
    from,
    to,
    timeZone,
    (accountId, calendar) => calendar.canEdit || (accountId === target.accountId && calendar.id === target.calendarId)
  )
  return failed.includes(target.accountId) ? null : events
}

/**
 * A calendar of the viewer's to put appointments in, and whether its provider
 * sends guests an invitation (Google and Outlook do; iCloud through this door
 * and Even's own calendars don't).
 */
export async function writableCalendar(viewer: MailViewer, accountId: string, calendarId: string) {
  const source = (await sourcesOf(viewer)).find((candidate) => candidate.account.id === accountId)
  if (!source) throw new CalendarNotFoundError()
  return withCalendar(viewer, accountId, calendarId, async (_calendars, calendar) => {
    if (!calendar.canEdit) throw new CalendarReadOnlyError()
    return { calendar, invites: source.kind === "mailbox" }
  })
}

/** A calendar of one of the viewer's accounts, with the means to work on it. */
async function withCalendar<T>(
  viewer: MailViewer,
  accountId: string,
  calendarId: string,
  call: (calendars: Calendars, calendar: CalendarView) => Promise<T>
) {
  const source = (await sourcesOf(viewer)).find((candidate) => candidate.account.id === accountId)
  if (!source) throw new CalendarNotFoundError()
  if (!mayRead(source)) throw new CalendarAccessError()
  return withCalendars(source, async (calendars) => {
    const calendar = (await calendars.list()).find((candidate) => candidate.id === calendarId)
    if (!calendar) throw new CalendarNotFoundError()
    return call(calendars, calendar)
  })
}

export type EventRef = { accountId: string; calendarId: string; eventId: string }

export function createEvent(
  viewer: MailViewer,
  target: { accountId: string; calendarId: string },
  input: CalendarEventInput
) {
  return withCalendar(viewer, target.accountId, target.calendarId, (calendars, calendar) => {
    if (!calendar.canEdit) throw new CalendarReadOnlyError()
    return calendars.create(calendar, input)
  })
}

export function updateEvent(viewer: MailViewer, ref: EventRef, input: CalendarEventInput) {
  return withCalendar(viewer, ref.accountId, ref.calendarId, (calendars, calendar) => {
    if (!calendar.canEdit) throw new CalendarReadOnlyError()
    return calendars.update(calendar, ref.eventId, input)
  })
}

export function deleteEvent(viewer: MailViewer, ref: EventRef, series: boolean, timeZone: string) {
  return withCalendar(viewer, ref.accountId, ref.calendarId, (calendars, calendar) =>
    calendars.remove(calendar, ref.eventId, series, timeZone)
  )
}

export function respondToEvent(viewer: MailViewer, ref: EventRef, answer: Answer, timeZone: string) {
  return withCalendar(viewer, ref.accountId, ref.calendarId, (calendars, calendar) =>
    calendars.respond(calendar, ref.eventId, answer, timeZone)
  )
}

/**
 * Connects an iCloud account for its calendars, or gives one already connected a
 * new password. Signing in at Apple first proves the address and password work.
 */
export async function connectIcloud(viewer: MailViewer, email: string, password: string) {
  const key = tokenKey()
  const found = await discoverIcloud({ email, password }).catch((error) => {
    if (error instanceof ReauthRequiredError) throw new IcloudRejectedError()
    throw error
  })
  const db = getDb()
  const owner = { userId: viewer.userId, organizationId: viewer.organizationId }
  const existing = await db.calendarAccount.findFirst({ where: { ...owner, email: { equals: email, mode: "insensitive" } } })
  const id = existing?.id ?? randomUUID()
  const fields = {
    password: sealToken(password, key, passwordContext(id)),
    homeUrl: found.homeUrl,
    addresses: found.addresses,
    status: "active" as const,
  }
  if (existing) return void (await db.calendarAccount.update({ where: { id }, data: fields }))
  const [mailboxes, others] = await Promise.all([
    db.mailConnection.findMany({ where: owner, select: { color: true } }),
    db.calendarAccount.findMany({ where: owner, select: { color: true } }),
  ])
  const color = firstFreeColor([...mailboxes, ...others].map((other) => other.color))
  await db.calendarAccount.create({ data: { id, ...owner, email, color, ...fields } })
}

/** Takes an iCloud account out of Even plannen; nothing changes at Apple. */
export async function disconnectIcloud(viewer: MailViewer, id: string) {
  const { count } = await getDb().calendarAccount.deleteMany({
    where: { id, userId: viewer.userId, organizationId: viewer.organizationId },
  })
  if (count === 0) throw new CalendarNotFoundError()
}

/** The first own calendar's id: the same for a person and organization, so two first visits make one. */
const firstCalendarId = (viewer: MailViewer) => {
  const hex = createHash("sha256").update(`own-calendar:${viewer.userId}:${viewer.organizationId}`).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** Everyone has a calendar of their own from the start; this makes it the first time. */
export async function ensureOwnCalendar(viewer: MailViewer, name: string) {
  const db = getDb()
  if ((await db.ownCalendar.count({ where: ownerOf(viewer) })) > 0) return
  await db.ownCalendar.createMany({
    data: [{ id: firstCalendarId(viewer), ...ownerOf(viewer), name, color: OWN_CALENDAR_COLORS[0] }],
    skipDuplicates: true,
  })
}

export async function createOwnCalendar(viewer: MailViewer, name: string, color: string | null) {
  const db = getDb()
  const others = await db.ownCalendar.findMany({ where: ownerOf(viewer), select: { color: true, position: true } })
  const free = OWN_CALENDAR_COLORS.find((candidate) => !others.some((other) => other.color === candidate))
  const row = await db.ownCalendar.create({
    data: {
      id: randomUUID(),
      ...ownerOf(viewer),
      name,
      color: color ?? free ?? OWN_CALENDAR_COLORS[others.length % OWN_CALENDAR_COLORS.length]!,
      position: Math.max(-1, ...others.map((other) => other.position)) + 1,
    },
  })
  return { id: row.id }
}

export async function updateOwnCalendar(viewer: MailViewer, id: string, change: { name?: string; color?: string }) {
  const { count } = await getDb().ownCalendar.updateMany({ where: { id, ...ownerOf(viewer) }, data: change })
  if (count === 0) throw new CalendarNotFoundError()
}

/** Deletes an own calendar with its events; the last one stays. */
export async function deleteOwnCalendar(viewer: MailViewer, id: string) {
  const db = getDb()
  await db.$transaction(async (tx) => {
    const calendars = await tx.ownCalendar.findMany({ where: ownerOf(viewer), select: { id: true } })
    if (!calendars.some((calendar) => calendar.id === id)) throw new CalendarNotFoundError()
    if (calendars.length <= 1) throw new LastCalendarError()
    await tx.ownCalendar.delete({ where: { id } })
  })
}
