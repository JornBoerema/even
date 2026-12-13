import { Hono, type Context } from "hono"
import { every } from "hono/combine"
import { z } from "zod"
import {
  CALENDAR_REPEATS,
  MAX_CALENDAR_NAME,
  MAX_RANGE_DAYS,
  OWN_CALENDARS_ID,
  OWN_CALENDAR_COLORS,
} from "@even/mail-core/calendar-types"
import { isTimeZone } from "@even/mail-core/calendar-time"
import { isRateLimited, ProviderError, ReauthRequiredError } from "@even/mail-core/provider"
import { MAX_SEARCH_LENGTH, isMailProvider, searchWords } from "@even/mail-core/types"
import { MAX_EVERYTHING_HITS, type EventSearch } from "@even/mail-core/search-types"
import type { CalendarEvent } from "@even/mail-core/calendar-types"
import { msg } from "../i18n"
import { canUse, requireAppAccess } from "../lib/access"
import { defer } from "../lib/defer"
import { notifyMailChanged } from "../lib/realtime"
import { activeOrganization } from "../lib/organization"
import { report } from "../lib/report"
import { noStore, requireSession as signedIn, requireTrustedOrigin, type AppEnv } from "../lib/session"
import { MailNotConfiguredError, startConnect, type MailViewer } from "../mail/accounts-server"
import {
  CalendarAccessError,
  CalendarNotFoundError,
  CalendarReadOnlyError,
  IcloudRejectedError,
  LastCalendarError,
  connectIcloud,
  createEvent,
  createOwnCalendar,
  deleteEvent,
  deleteOwnCalendar,
  disconnectIcloud,
  ensureOwnCalendar,
  updateOwnCalendar,
  linkMailboxCalendar,
  listCalendarAccounts,
  listLinkableMailboxes,
  listEvents,
  respondToEvent,
  updateEvent,
} from "./calendar-server"

/**
 * Even plannen: the calendars of the mailboxes connected in Even mailen. It
 * comes with Even mailen, so the same invitation or subscription lets you in.
 */
const requireSession = every(signedIn, requireAppAccess("mail"))

const viewerOf = async (c: Context<AppEnv>): Promise<MailViewer> => ({
  userId: c.get("session").user.id,
  organizationId: await activeOrganization(c),
})

const DAY_MS = 24 * 60 * 60 * 1000
const id = z.string().min(1).max(2000)
const timeZone = z.string().max(100).refine(isTimeZone)
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/)
const person = z.object({ email: z.email().max(320), name: z.string().max(200).nullable() })
const eventFields = z
  .object({
    title: z.string().max(1000),
    start: date,
    end: date,
    allDay: z.boolean(),
    timeZone,
    location: z.string().max(1000),
    description: z.string().max(20_000),
    attendees: z.array(person).max(200),
    repeat: z.enum(CALENDAR_REPEATS).optional(),
  })
  .refine((event) => event.end >= event.start)
const target = z.object({ accountId: id, calendarId: id })
const ref = target.extend({ eventId: id })
const createBody = z.object({ target, event: eventFields })
const updateBody = z.object({ ref, event: eventFields })
const deleteBody = z.object({ ref, series: z.boolean().default(false), timeZone: timeZone.default("UTC") })
// Apple shows an app-specific password as four groups of four letters.
const icloudBody = z.object({ email: z.email().max(320), password: z.string().trim().min(8).max(200) })
const calendarName = z.string().trim().min(1).max(MAX_CALENDAR_NAME)
const calendarColor = z.enum(OWN_CALENDAR_COLORS)
const newCalendarBody = z.object({ name: calendarName, color: calendarColor.optional() })
const calendarChangeBody = z
  .object({ name: calendarName.optional(), color: calendarColor.optional() })
  .refine((change) => change.name !== undefined || change.color !== undefined)
const respondBody = z.object({ ref, answer: z.enum(["accepted", "tentative", "declined"]), timeZone })

async function readBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T> | null> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  return parsed.success ? parsed.data : null
}

export function failure(c: Context, error: unknown) {
  if (error instanceof CalendarNotFoundError || (error instanceof ProviderError && [404, 410].includes(error.status ?? 0)))
    return c.json({ error: msg(c, "calendarGone") }, 404)
  if (error instanceof LastCalendarError) return c.json({ error: msg(c, "calendarLast") }, 409)
  if (error instanceof CalendarReadOnlyError) return c.json({ error: msg(c, "calendarReadOnly") }, 403)
  if (error instanceof CalendarAccessError || (error instanceof ProviderError && error.status === 403))
    return c.json({ error: msg(c, "calendarNoAccess"), needsAccess: true }, 403)
  if (error instanceof ReauthRequiredError) return c.json({ error: msg(c, "mailReconnect"), reauth: true }, 409)
  if (error instanceof MailNotConfiguredError) return c.json({ error: msg(c, "mailNotConfigured") }, 503)
  if (isRateLimited(error)) return c.json({ error: msg(c, "mailBusy") }, 429)
  report("Calendar request failed", error)
  return c.json({ error: msg(c, "calendarFailed") }, 502)
}

export const planRoutes = new Hono<AppEnv>()

/**
 * Other windows (the desktop app, another tab, the phone) read again after a
 * change to an own calendar; the providers' calendars they read on their timer.
 */
const pingIfOwn = (viewer: MailViewer, accountId: string) => {
  if (accountId === OWN_CALENDARS_ID) defer(() => notifyMailChanged(viewer.userId))
}

planRoutes.get("/accounts", requireSession, async (c) => {
  const viewer = await viewerOf(c)
  // Everyone has a calendar of their own, also without connecting anything.
  await ensureOwnCalendar(viewer, msg(c, "ownCalendarName"))
  const [accounts, mailboxes] = await Promise.all([listCalendarAccounts(viewer), listLinkableMailboxes(viewer)])
  return c.json({ accounts, mailboxes }, 200, noStore)
})

/** Links a connected mailbox's calendars (PUT) or takes them out again (DELETE); the mailbox stays. */
const setLinked = (linked: boolean) => async (c: Context<AppEnv>) => {
  try {
    const viewer = await viewerOf(c)
    const answer = await linkMailboxCalendar(viewer, c.req.param("id") ?? "", linked)
    // Other windows (the desktop app, another tab, the phone) follow.
    defer(() => notifyMailChanged(viewer.userId))
    return c.json({ ok: true, ...answer }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
}
planRoutes.put("/mailboxes/:id", requireTrustedOrigin, requireSession, setLinked(true))
planRoutes.delete("/mailboxes/:id", requireTrustedOrigin, requireSession, setLinked(false))

// ?from=…&to=… (instants), ?tz=Europe/Amsterdam, ?hidden=account:calendar,… to leave out.
planRoutes.get("/events", requireSession, async (c) => {
  const from = new Date(c.req.query("from") ?? "")
  const to = new Date(c.req.query("to") ?? "")
  const zone = c.req.query("tz") ?? "UTC"
  if (
    Number.isNaN(from.getTime()) ||
    Number.isNaN(to.getTime()) ||
    to <= from ||
    to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS ||
    !isTimeZone(zone)
  )
    return c.json({ error: msg(c, "invalidRequest") }, 400)
  const hidden = new Set(c.req.queries("hidden") ?? [])
  return c.json(await listEvents(await viewerOf(c), from, to, zone, hidden), 200, noStore)
})

/**
 * The shell's search over the calendars: the providers have no search of their own
 * that works alike, so this reads a stretch around today (a month back, half a year
 * ahead) and matches it here. One read serves the typing that follows for a minute.
 */
const SEARCH_BACK_DAYS = 31
const SEARCH_AHEAD_DAYS = 183
const SEARCH_CACHE_MS = 60_000
const searched = new Map<string, { until: number; events: Promise<CalendarEvent[]> }>()

function eventsToSearch(viewer: MailViewer, zone: string) {
  const key = `${viewer.userId}:${viewer.organizationId}:${zone}`
  const now = Date.now()
  for (const [old, entry] of searched) if (entry.until < now) searched.delete(old)
  const cached = searched.get(key)
  if (cached) return cached.events
  const events = listEvents(
    viewer,
    new Date(now - SEARCH_BACK_DAYS * DAY_MS),
    new Date(now + SEARCH_AHEAD_DAYS * DAY_MS),
    zone,
    new Set()
  ).then((result) => result.events)
  searched.set(key, { until: now + SEARCH_CACHE_MS, events })
  events.catch(() => searched.delete(key))
  return events
}

// ?q=…&tz=Europe/Amsterdam
planRoutes.get("/search", requireSession, async (c) => {
  const query = c.req.query("q")?.trim() ?? ""
  const zone = c.req.query("tz") ?? "UTC"
  if (!query || query.length > MAX_SEARCH_LENGTH || !isTimeZone(zone)) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const words = searchWords(query)
  try {
    const events = await eventsToSearch(await viewerOf(c), zone)
    const text = (event: CalendarEvent) =>
      [event.title, event.location ?? "", ...event.attendees.map((person) => `${person.name ?? ""} ${person.email}`)]
        .join(" ")
        .toLocaleLowerCase()
    const now = new Date().toISOString()
    const seen = new Set<string>()
    const found = events
      .filter((event) => words.length > 0 && words.every((word) => text(event).includes(word)))
      // A repeating event once: its next time.
      .sort((a, b) => {
        const aComing = a.end >= now
        const bComing = b.end >= now
        if (aComing !== bComing) return aComing ? -1 : 1
        return aComing ? a.start.localeCompare(b.start) : b.start.localeCompare(a.start)
      })
      .filter((event) => {
        const key = `${event.accountId}:${event.calendarId}:${event.recurring ? event.title : event.id}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .slice(0, MAX_EVERYTHING_HITS)
    return c.json({ events: found } satisfies EventSearch, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

planRoutes.post("/events", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, createBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    const viewer = await viewerOf(c)
    const event = await createEvent(viewer, body.target, body.event)
    pingIfOwn(viewer, body.target.accountId)
    return c.json({ event }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

planRoutes.patch("/events", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, updateBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    const viewer = await viewerOf(c)
    const event = await updateEvent(viewer, body.ref, body.event)
    pingIfOwn(viewer, body.ref.accountId)
    return c.json({ event }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

// A POST rather than DELETE: event ids are long and go in the body.
planRoutes.post("/events/delete", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, deleteBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    const viewer = await viewerOf(c)
    await deleteEvent(viewer, body.ref, body.series, body.timeZone)
    pingIfOwn(viewer, body.ref.accountId)
    return c.json({ ok: true }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

planRoutes.post("/events/respond", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, respondBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    const event = await respondToEvent(await viewerOf(c), body.ref, body.answer, body.timeZone)
    return c.json({ event }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

/** Connects a mailbox, or asks an existing one again, with its calendars this time. */
planRoutes.post("/connect/:provider", requireTrustedOrigin, requireSession, async (c) => {
  const provider = c.req.param("provider")
  if (!isMailProvider(provider)) return c.json({ error: msg(c, "invalidRequest") }, 400)
  if (provider === "gmail" && !(await canUse(c.get("session").user, "gmail")))
    return c.json({ error: msg(c, "gmailInviteOnly"), gmailInvite: true }, 403)
  // The iPhone app asks to end in its own browser sheet, and finishes there signed in.
  const body = (await c.req.json().catch(() => null)) as { returnTo?: unknown } | null
  try {
    return c.json(
      { url: await startConnect(await viewerOf(c), provider, body?.returnTo === "ios" ? "ios-plan" : "plan") },
      200,
      noStore
    )
  } catch (error) {
    return failure(c, error)
  }
})

/**
 * Connects an iCloud account for its calendars. Apple has no sign-in to send the
 * browser to: the address and an app-specific password come in here, and are
 * tried at Apple before anything is kept.
 */
planRoutes.post("/icloud", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, icloudBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    await connectIcloud(await viewerOf(c), body.email.trim(), body.password)
    return c.json({ ok: true }, 200, noStore)
  } catch (error) {
    if (error instanceof IcloudRejectedError) return c.json({ error: msg(c, "icloudRejected"), rejected: true }, 400)
    return failure(c, error)
  }
})

planRoutes.delete("/icloud/:id", requireTrustedOrigin, requireSession, async (c) => {
  try {
    await disconnectIcloud(await viewerOf(c), c.req.param("id"))
    return c.json({ ok: true }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

/** The person's own calendars: made, renamed, recoloured and deleted here. */
planRoutes.post("/calendars", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, newCalendarBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    const viewer = await viewerOf(c)
    const made = await createOwnCalendar(viewer, body.name, body.color ?? null)
    pingIfOwn(viewer, OWN_CALENDARS_ID)
    return c.json({ ok: true, ...made }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

planRoutes.patch("/calendars/:id", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, calendarChangeBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    const viewer = await viewerOf(c)
    await updateOwnCalendar(viewer, c.req.param("id"), body)
    pingIfOwn(viewer, OWN_CALENDARS_ID)
    return c.json({ ok: true }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

planRoutes.delete("/calendars/:id", requireTrustedOrigin, requireSession, async (c) => {
  try {
    const viewer = await viewerOf(c)
    await deleteOwnCalendar(viewer, c.req.param("id"))
    pingIfOwn(viewer, OWN_CALENDARS_ID)
    return c.json({ ok: true }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})
