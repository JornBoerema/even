import { randomUUID } from "node:crypto"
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
import {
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
import {
  tokenKey,
  withAccessToken,
  type MailViewer,
} from "../mail/accounts-server"
import { report } from "../lib/report"

export class CalendarNotFoundError extends Error {}
export class CalendarReadOnlyError extends Error {}
export class CalendarAccessError extends Error {}
/** Apple refused the address or the app-specific password. */
export class IcloudRejectedError extends Error {}

/** Refused for lack of the calendar grant (Google 403, Graph ErrorAccessDenied). */
const isMissingAccess = (error: unknown) =>
  error instanceof ProviderError && error.status === 403

type Answer = Exclude<CalendarResponse, "needsAction">

/** What every kind of calendar account can do, whichever provider is behind it. */
type Calendars = {
  list(): Promise<CalendarView[]>
  events(
    calendar: CalendarView,
    from: Date,
    to: Date,
    timeZone: string
  ): Promise<CalendarEvent[]>
  create(
    calendar: CalendarView,
    input: CalendarEventInput
  ): Promise<CalendarEvent | null>
  update(
    calendar: CalendarView,
    eventId: string,
    input: CalendarEventInput
  ): Promise<CalendarEvent | null>
  remove(
    calendar: CalendarView,
    eventId: string,
    series: boolean,
    timeZone: string
  ): Promise<void>
  respond(
    calendar: CalendarView,
    eventId: string,
    answer: Answer,
    timeZone: string
  ): Promise<CalendarEvent | null>
}

const googleCalendars = (account: MailAccount, token: string): Calendars => ({
  list: () => listGoogleCalendars(token, account.id),
  events: (calendar, from, to) => listGoogleEvents(token, calendar, from, to),
  create: (calendar, input) => createGoogleEvent(token, calendar, input),
  update: (calendar, eventId, input) =>
    updateGoogleEvent(token, calendar, eventId, input),
  remove: (calendar, eventId, series) =>
    deleteGoogleEvent(token, calendar.id, eventId, series),
  respond: (calendar, eventId, answer) =>
    respondGoogleEvent(token, calendar, eventId, answer),
})

const outlookCalendars = (account: MailAccount, token: string): Calendars => ({
  list: () => listOutlookCalendars(token, account.id),
  events: (calendar, from, to, timeZone) =>
    listOutlookEvents(token, calendar, account.email, from, to, timeZone),
  create: (calendar, input) =>
    createOutlookEvent(token, calendar, account.email, input),
  update: (calendar, eventId, input) =>
    updateOutlookEvent(token, calendar, account.email, eventId, input),
  remove: (calendar, eventId, series) =>
    deleteOutlookEvent(token, calendar.id, eventId, series),
  respond: (calendar, eventId, answer, timeZone) =>
    respondOutlookEvent(
      token,
      calendar,
      account.email,
      eventId,
      answer,
      timeZone
    ),
})

const icloudCalendars = (account: IcloudAccount): Calendars => ({
  list: () => listIcloudCalendars(account),
  events: (calendar, from, to, timeZone) =>
    listIcloudEvents(account, calendar, from, to, timeZone),
  create: (calendar, input) => createIcloudEvent(account, calendar, input),
  update: (calendar, eventId, input) =>
    updateIcloudEvent(account, calendar, eventId, input),
  remove: (calendar, eventId, series, timeZone) =>
    deleteIcloudEvent(account, calendar, eventId, series, timeZone),
  respond: (calendar, eventId, answer, timeZone) =>
    respondIcloudEvent(account, calendar, eventId, answer, timeZone),
})

/** An account whose calendars show: a connected mailbox, or an iCloud account. */
type Source = { color: number } & (
  | { kind: "mailbox"; account: MailAccount }
  | { kind: "icloud"; account: CalendarAccount }
)

const mayRead = (source: Source) =>
  source.kind === "icloud" ||
  hasCalendarScope(source.account.provider, source.account.scope)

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
    ...mailboxes.map((connection) => ({
      kind: "mailbox" as const,
      account: connection.account,
      color: connection.color,
    })),
    ...icloud.map((account) => ({
      kind: "icloud" as const,
      account,
      color: account.color,
    })),
  ]
}

/** The sealed password only opens for the row it was written for. */
const passwordContext = (id: string) => `icloud:${id}`

/** Works on an iCloud account; a refused password marks it, so every client can ask for a new one. */
async function withIcloud<T>(
  account: CalendarAccount,
  call: (calendars: Calendars) => Promise<T>
) {
  if (account.status === "reauth_required")
    throw new ReauthRequiredError("Already marked")
  try {
    return await call(
      icloudCalendars({
        accountId: account.id,
        email: account.email,
        password: openToken(
          account.password,
          tokenKey(),
          passwordContext(account.id)
        ),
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

function withCalendars<T>(
  source: Source,
  call: (calendars: Calendars) => Promise<T>
) {
  if (source.kind === "icloud") return withIcloud(source.account, call)
  const { account } = source
  return withAccessToken(account, (_provider, token) =>
    call(
      account.provider === "gmail"
        ? googleCalendars(account, token)
        : outlookCalendars(account, token)
    )
  )
}

async function loadAccount(source: Source): Promise<CalendarAccountView> {
  const { account } = source
  const provider =
    source.kind === "icloud" ? ("icloud" as const) : source.account.provider
  const base = {
    id: account.id,
    provider,
    email: account.email,
    color: source.color,
  }
  if (account.status !== "active")
    return { ...base, state: "reauth", calendars: [] }
  if (!mayRead(source)) return { ...base, state: "needs_access", calendars: [] }
  try {
    return {
      ...base,
      state: "ok",
      calendars: await withCalendars(source, (calendars) => calendars.list()),
    }
  } catch (error) {
    if (error instanceof ReauthRequiredError)
      return { ...base, state: "reauth", calendars: [] }
    if (isMissingAccess(error))
      return { ...base, state: "needs_access", calendars: [] }
    report("Calendar list failed", error)
    return { ...base, state: "failed", calendars: [] }
  }
}

export async function listCalendarAccounts(
  viewer: MailViewer
): Promise<CalendarAccountView[]> {
  return Promise.all((await sourcesOf(viewer)).map(loadAccount))
}

/** The viewer's own mailboxes here whose calendars are not linked yet: what they may choose from. */
export async function listLinkableMailboxes(
  viewer: MailViewer
): Promise<LinkableMailbox[]> {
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
export async function linkMailboxCalendar(
  viewer: MailViewer,
  accountId: string,
  linked: boolean
) {
  const db = getDb()
  const connection = await db.mailConnection.findFirst({
    where: { ...ownMailboxes(viewer), accountId },
    include: { account: true },
  })
  if (!connection) throw new CalendarNotFoundError()
  if (connection.calendar !== linked)
    await db.mailConnection.update({
      where: { id: connection.id },
      data: { calendar: linked },
    })
  return {
    hasAccess: hasCalendarScope(
      connection.account.provider,
      connection.account.scope
    ),
  }
}

/**
 * The events in [from, to) of every calendar the viewer can read. An account that
 * fails is named in `failed` instead of failing the rest.
 */
export async function listEvents(
  viewer: MailViewer,
  from: Date,
  to: Date,
  timeZone: string,
  hidden: Set<string>
) {
  const events: CalendarEvent[] = []
  const failed: string[] = []
  await Promise.all(
    (await sourcesOf(viewer)).map(async (source) => {
      const { account } = source
      if (account.status !== "active" || !mayRead(source)) return
      try {
        await withCalendars(source, async (calendars) => {
          const shown = (await calendars.list()).filter(
            (calendar) => !hidden.has(`${account.id}:${calendar.id}`)
          )
          // A few calendars at a time keeps within the providers' limits.
          const lists = await mapInChunks(shown, 4, (calendar) =>
            calendars.events(calendar, from, to, timeZone)
          )
          for (const list of lists) events.push(...list)
        })
      } catch (error) {
        if (!(error instanceof ReauthRequiredError) && !isMissingAccess(error))
          report("Calendar events failed", error)
        failed.push(account.id)
      }
    })
  )
  events.sort((a, b) => a.start.localeCompare(b.start))
  return { events, failed }
}

/** A calendar of one of the viewer's accounts, with the means to work on it. */
async function withCalendar<T>(
  viewer: MailViewer,
  accountId: string,
  calendarId: string,
  call: (calendars: Calendars, calendar: CalendarView) => Promise<T>
) {
  const source = (await sourcesOf(viewer)).find(
    (candidate) => candidate.account.id === accountId
  )
  if (!source) throw new CalendarNotFoundError()
  if (!mayRead(source)) throw new CalendarAccessError()
  return withCalendars(source, async (calendars) => {
    const calendar = (await calendars.list()).find(
      (candidate) => candidate.id === calendarId
    )
    if (!calendar) throw new CalendarNotFoundError()
    return call(calendars, calendar)
  })
}

export type EventRef = {
  accountId: string
  calendarId: string
  eventId: string
}

export function createEvent(
  viewer: MailViewer,
  target: { accountId: string; calendarId: string },
  input: CalendarEventInput
) {
  return withCalendar(
    viewer,
    target.accountId,
    target.calendarId,
    (calendars, calendar) => {
      if (!calendar.canEdit) throw new CalendarReadOnlyError()
      return calendars.create(calendar, input)
    }
  )
}

export function updateEvent(
  viewer: MailViewer,
  ref: EventRef,
  input: CalendarEventInput
) {
  return withCalendar(
    viewer,
    ref.accountId,
    ref.calendarId,
    (calendars, calendar) => {
      if (!calendar.canEdit) throw new CalendarReadOnlyError()
      return calendars.update(calendar, ref.eventId, input)
    }
  )
}

export function deleteEvent(
  viewer: MailViewer,
  ref: EventRef,
  series: boolean,
  timeZone: string
) {
  return withCalendar(
    viewer,
    ref.accountId,
    ref.calendarId,
    (calendars, calendar) =>
      calendars.remove(calendar, ref.eventId, series, timeZone)
  )
}

export function respondToEvent(
  viewer: MailViewer,
  ref: EventRef,
  answer: Answer,
  timeZone: string
) {
  return withCalendar(
    viewer,
    ref.accountId,
    ref.calendarId,
    (calendars, calendar) =>
      calendars.respond(calendar, ref.eventId, answer, timeZone)
  )
}

/**
 * Connects an iCloud account for its calendars, or gives one already connected a
 * new password. Signing in at Apple first proves the address and password work.
 */
export async function connectIcloud(
  viewer: MailViewer,
  email: string,
  password: string
) {
  const key = tokenKey()
  const found = await discoverIcloud({ email, password }).catch((error) => {
    if (error instanceof ReauthRequiredError) throw new IcloudRejectedError()
    throw error
  })
  const db = getDb()
  const owner = { userId: viewer.userId, organizationId: viewer.organizationId }
  const existing = await db.calendarAccount.findFirst({
    where: { ...owner, email: { equals: email, mode: "insensitive" } },
  })
  const id = existing?.id ?? randomUUID()
  const fields = {
    password: sealToken(password, key, passwordContext(id)),
    homeUrl: found.homeUrl,
    addresses: found.addresses,
    status: "active" as const,
  }
  if (existing)
    return void (await db.calendarAccount.update({
      where: { id },
      data: fields,
    }))
  const [mailboxes, others] = await Promise.all([
    db.mailConnection.findMany({ where: owner, select: { color: true } }),
    db.calendarAccount.findMany({ where: owner, select: { color: true } }),
  ])
  const color = firstFreeColor(
    [...mailboxes, ...others].map((other) => other.color)
  )
  await db.calendarAccount.create({
    data: { id, ...owner, email, color, ...fields },
  })
}

/** Takes an iCloud account out of Even plannen; nothing changes at Apple. */
export async function disconnectIcloud(viewer: MailViewer, id: string) {
  const { count } = await getDb().calendarAccount.deleteMany({
    where: { id, userId: viewer.userId, organizationId: viewer.organizationId },
  })
  if (count === 0) throw new CalendarNotFoundError()
}
