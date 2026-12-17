import { randomBytes, randomUUID } from "node:crypto"
import type { Booking, BookingLink } from "@even/db"
import { getDb } from "@even/db"
import { bookingEmails, sendEmail } from "@even/email"
import { LOCALES, isLanguage, type Language } from "@even/i18n"
import {
  bookingSlots,
  busyOf,
  isBookingHours,
  wallTimeAt,
  type BookingHours,
  type BookingLinkInput,
  type BookingLinkView,
  type BookingPage,
  type BookingRequest,
  type BookingRules,
  type BookingView,
  type Busy,
} from "@even/mail-core/booking"
import { buildIcs } from "@even/mail-core/calendar-ics"
import { OWN_CALENDARS_ID, type CalendarEventInput } from "@even/mail-core/calendar-types"
import { ProviderError } from "@even/mail-core/provider"
import { env } from "../env"
import { canUse } from "../lib/access"
import { defer } from "../lib/defer"
import { notifyMailChanged } from "../lib/realtime"
import { report } from "../lib/report"
import type { MailViewer } from "../mail/accounts-server"
import { busyEvents, createEvent, deleteEvent, writableCalendar } from "./calendar-server"

/** The link or the appointment isn't there (any more), or its owner switched it off. */
export class BookingGoneError extends Error {}
/** Someone else was first, or the calendar filled up in the meantime. */
export class BookingTakenError extends Error {}
/** The owner's calendar can't be read or written now. */
export class BookingUnavailableError extends Error {}
/** Another link has this address already. */
export class BookingSlugTakenError extends Error {}

const DAY_MS = 24 * 60 * 60 * 1000
/** How long an appointment may be on its way into the calendar before it counts as lost. */
const PENDING_MS = 2 * 60_000

const ownerOf = (viewer: MailViewer) => ({ userId: viewer.userId, organizationId: viewer.organizationId })
const viewerOf = (link: BookingLink): MailViewer => ({ userId: link.userId, organizationId: link.organizationId })
const languageOf = (value: string): Language => (isLanguage(value) ? value : "en")

const pageUrl = (slug: string) => `${env.appWebUrl}/book/${slug}`
const manageUrl = (token: string) => `${env.appWebUrl}/booking/${token}`

const hoursOf = (link: BookingLink): BookingHours[] => (Array.isArray(link.hours) ? link.hours.filter(isBookingHours) : [])

const rulesOf = (link: BookingLink): BookingRules => ({
  duration: link.duration,
  hours: hoursOf(link),
  timeZone: link.timeZone,
  buffer: link.buffer,
  noticeHours: link.noticeHours,
  daysAhead: link.daysAhead,
})

const toView = (link: BookingLink): BookingLinkView => ({
  id: link.id,
  slug: link.slug,
  name: link.name,
  description: link.description,
  location: link.location,
  accountId: link.accountId,
  calendarId: link.calendarId,
  active: link.active,
  url: pageUrl(link.slug),
  ...rulesOf(link),
})

/** A unique index refused the row: the address or the time is taken. */
const isTaken = (error: unknown) => {
  const { code, cause } = (error ?? {}) as { code?: string; cause?: { code?: string; originalCode?: string } }
  return code === "P2002" || cause?.code === "23505" || cause?.originalCode === "23505"
}

// ─── The owner's links ──────────────────────────────────────────────────────

export async function listBookingLinks(viewer: MailViewer): Promise<BookingLinkView[]> {
  const links = await getDb().bookingLink.findMany({ where: ownerOf(viewer), orderBy: { createdAt: "asc" } })
  return links.map(toView)
}

const fieldsOf = ({ hours, ...input }: BookingLinkInput) => ({
  ...input,
  // One row per day and time, in the order of the week.
  hours: [...hours].sort((a, b) => a.day - b.day || a.from.localeCompare(b.from)),
})

export async function createBookingLink(viewer: MailViewer, input: BookingLinkInput, language: Language) {
  // Appointments must have somewhere to go.
  await writableCalendar(viewer, input.accountId, input.calendarId)
  try {
    const link = await getDb().bookingLink.create({
      data: { id: randomUUID(), ...ownerOf(viewer), ...fieldsOf(input), language },
    })
    return toView(link)
  } catch (error) {
    if (isTaken(error)) throw new BookingSlugTakenError()
    throw error
  }
}

export async function updateBookingLink(viewer: MailViewer, id: string, input: BookingLinkInput, language: Language) {
  const db = getDb()
  const existing = await db.bookingLink.findFirst({ where: { id, ...ownerOf(viewer) } })
  if (!existing) throw new BookingGoneError()
  if (existing.accountId !== input.accountId || existing.calendarId !== input.calendarId)
    await writableCalendar(viewer, input.accountId, input.calendarId)
  try {
    const link = await db.bookingLink.update({ where: { id }, data: { ...fieldsOf(input), language } })
    forgetSlots(id)
    return toView(link)
  } catch (error) {
    if (isTaken(error)) throw new BookingSlugTakenError()
    throw error
  }
}

/** Takes the page away. What was planned through it stays in the calendar. */
export async function deleteBookingLink(viewer: MailViewer, id: string) {
  const { count } = await getDb().bookingLink.deleteMany({ where: { id, ...ownerOf(viewer) } })
  if (count === 0) throw new BookingGoneError()
  forgetSlots(id)
}

// ─── The page ───────────────────────────────────────────────────────────────

/** An open link with its owner, who must still be let into Even plannen. */
async function openLink(slug: string) {
  const link = await getDb().bookingLink.findUnique({ where: { slug }, include: { user: true } })
  if (!link || !link.active) throw new BookingGoneError()
  if (!(await canUse(link.user, "mail", link.organizationId))) throw new BookingGoneError()
  return link
}

export async function bookingPage(slug: string): Promise<BookingPage> {
  const link = await openLink(slug)
  return {
    name: link.name,
    description: link.description,
    duration: link.duration,
    location: link.location,
    host: link.user.name,
    timeZone: link.timeZone,
    daysAhead: link.daysAhead,
  }
}

/**
 * What is taken in [from, to): what the calendars hold, and appointments made a
 * moment ago that are still on their way into the calendar.
 */
async function busyIn(link: BookingLink, from: Date, to: Date): Promise<Busy[]> {
  const events = await busyEvents(viewerOf(link), link, from, to, link.timeZone)
  if (!events) throw new BookingUnavailableError()
  const pending = await getDb().booking.findMany({
    where: {
      link: { userId: link.userId, organizationId: link.organizationId },
      canceledAt: null,
      eventId: null,
      createdAt: { gt: new Date(Date.now() - PENDING_MS) },
      startsAt: { lt: to },
      endsAt: { gt: from },
    },
    select: { startsAt: true, endsAt: true },
  })
  return [
    ...busyOf(events, link.timeZone),
    ...pending.map((booking) => ({ start: booking.startsAt.getTime(), end: booking.endsAt.getTime() })),
  ]
}

/** A whole day and the buffer around the stretch: an all-day event or a late one next to it still counts. */
const around = (link: BookingLink, from: Date, to: Date) => {
  const margin = DAY_MS + link.buffer * 60_000
  return [new Date(from.getTime() - margin), new Date(to.getTime() + margin)] as const
}

/** The same month asked for by a few visitors in a row reads the calendars once. */
const SLOTS_CACHE_MS = 30_000
const slotsCache = new Map<string, { until: number; slots: Promise<string[]> }>()

function forgetSlots(linkId: string) {
  for (const key of slotsCache.keys()) if (key.startsWith(`${linkId}:`)) slotsCache.delete(key)
}

/** The times in [from, to) someone can still take. */
export async function bookingSlotsOf(slug: string, from: Date, to: Date): Promise<string[]> {
  const link = await openLink(slug)
  const now = Date.now()
  for (const [key, entry] of slotsCache) if (entry.until < now) slotsCache.delete(key)
  const key = `${link.id}:${link.updatedAt.getTime()}:${from.getTime()}:${to.getTime()}`
  const cached = slotsCache.get(key)
  if (cached) return cached.slots
  const slots = busyIn(link, ...around(link, from, to)).then((busy) => bookingSlots(rulesOf(link), busy, from, to, new Date()))
  slotsCache.set(key, { until: now + SLOTS_CACHE_MS, slots })
  slots.catch(() => slotsCache.delete(key))
  return slots
}

/** "maandag 21 december 2026, 10:00–10:30 (Europe/Amsterdam)" on the reader's clock. */
function whenText(start: Date, end: Date, timeZone: string, language: Language) {
  const locale = LOCALES[language]
  const day = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone })
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone })
  return `${day.format(start)}, ${time.format(start)}–${time.format(end)} (${timeZone.replace(/_/g, " ")})`
}

const send = (email: Parameters<typeof sendEmail>[0]) => defer(() => sendEmail(email))

/** The address a guest answers to: the mailbox the appointment is in, else the owner's own. */
async function replyAddress(link: BookingLink & { user: { email: string } }) {
  if (link.accountId === OWN_CALENDARS_ID) return link.user.email
  const mailbox = await getDb().mailAccount.findUnique({ where: { id: link.accountId }, select: { email: true } })
  return mailbox?.email ?? link.user.email
}

/** Writes the appointment down, unless that time just went to someone else. */
async function claim(link: BookingLink, request: BookingRequest, start: Date, end: Date, language: Language) {
  const db = getDb()
  const data = {
    id: randomUUID(),
    linkId: link.id,
    token: randomBytes(24).toString("base64url"),
    startsAt: start,
    endsAt: end,
    guestName: request.name,
    guestEmail: request.email,
    note: request.note,
    guestTimeZone: request.timeZone,
    language,
    accountId: link.accountId,
    calendarId: link.calendarId,
  }
  try {
    return await db.booking.create({ data })
  } catch (error) {
    if (!isTaken(error)) throw error
  }
  // The calendar says this time is free, yet an appointment holds it: its owner took
  // the event out of the calendar themselves. Unless it was made a moment ago, by
  // someone who was just first.
  const { count } = await db.booking.updateMany({
    where: { linkId: link.id, startsAt: start, canceledAt: null, createdAt: { lt: new Date(Date.now() - PENDING_MS) } },
    data: { canceledAt: new Date() },
  })
  if (count === 0) throw new BookingTakenError()
  try {
    return await db.booking.create({ data })
  } catch (error) {
    if (isTaken(error)) throw new BookingTakenError()
    throw error
  }
}

/**
 * Takes a time: checked against the calendars as they are now, put in the owner's
 * calendar, and confirmed to both by mail. Answers the token of the guest's own link.
 */
export async function book(slug: string, request: BookingRequest, language: Language) {
  const link = await openLink(slug)
  const viewer = viewerOf(link)
  const start = new Date(request.start)
  const end = new Date(start.getTime() + link.duration * 60_000)
  const busy = await busyIn(link, ...around(link, start, end))
  // Offered just now and still free: the same question the page asked, for this one time.
  if (bookingSlots(rulesOf(link), busy, start, new Date(start.getTime() + 1), new Date()).length === 0)
    throw new BookingTakenError()

  const booking = await claim(link, request, start, end, language)
  const url = manageUrl(booking.token)
  let invites = false
  try {
    invites = (await writableCalendar(viewer, link.accountId, link.calendarId)).invites
  } catch (error) {
    await getDb().booking.delete({ where: { id: booking.id } })
    report("Booking calendar unavailable", error)
    throw new BookingUnavailableError()
  }
  const input: CalendarEventInput = {
    title: `${link.name}: ${request.name} & ${link.user.name}`,
    start: wallTimeAt(start, link.timeZone),
    end: wallTimeAt(end, link.timeZone),
    allDay: false,
    timeZone: link.timeZone,
    location: link.location,
    description: [
      request.note,
      `${request.name} <${request.email}>`,
      `${language === "nl" ? "Annuleren of verzetten" : "Cancel or reschedule"}: ${url}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    // Google and Outlook invite the guest themselves, so the appointment follows when it moves.
    attendees: invites ? [{ email: request.email, name: request.name }] : [],
  }
  try {
    const event = await createEvent(viewer, link, input)
    // Without an id back (it happens), the appointment stands but can't be taken out by its link.
    if (event) await getDb().booking.update({ where: { id: booking.id }, data: { eventId: event.id } })
  } catch (error) {
    await getDb().booking.delete({ where: { id: booking.id } })
    report("Booking event failed", error)
    throw new BookingUnavailableError()
  }
  forgetSlots(link.id)
  defer(() => notifyMailChanged(link.userId))

  const mail = { name: link.name, location: link.location }
  send(
    bookingEmails.confirmed({
      ...mail,
      to: request.email,
      when: whenText(start, end, request.timeZone, language),
      language,
      host: link.user.name,
      url,
      invited: invites,
      replyTo: await replyAddress(link),
      // No invitation from the calendar: the appointment itself goes along, to add by hand.
      ...(!invites && {
        ics: buildIcs({ ...input, title: `${link.name}: ${link.user.name}`, description: url, attendees: [] }, booking.id, { email: "", name: null }, []),
      }),
    })
  )
  const ownLanguage = languageOf(link.language)
  send(
    bookingEmails.booked({
      ...mail,
      to: link.user.email,
      when: whenText(start, end, link.timeZone, ownLanguage),
      language: ownLanguage,
      guest: request.name,
      guestEmail: request.email,
      note: request.note,
      url: `${env.appWebUrl}/plan/?date=${wallTimeAt(start, link.timeZone).slice(0, 10)}`,
    })
  )
  return { token: booking.token }
}

// ─── The guest's own link ───────────────────────────────────────────────────

type Planned = Booking & { link: BookingLink & { user: { name: string; email: string } } }

async function planned(token: string): Promise<Planned> {
  const booking = await getDb().booking.findUnique({ where: { token }, include: { link: { include: { user: true } } } })
  if (!booking) throw new BookingGoneError()
  return booking
}

export async function bookingOf(token: string): Promise<BookingView> {
  const booking = await planned(token)
  return {
    name: booking.link.name,
    host: booking.link.user.name,
    start: booking.startsAt.toISOString(),
    end: booking.endsAt.toISOString(),
    location: booking.link.location,
    canceled: Boolean(booking.canceledAt),
    slug: booking.link.active ? booking.link.slug : null,
  }
}

/** The guest cancels: out of the owner's calendar, and both hear of it. Twice is once. */
export async function cancelBooking(token: string) {
  const booking = await planned(token)
  const { link } = booking
  // What already took place stays as it was.
  if (booking.startsAt.getTime() <= Date.now()) throw new BookingGoneError()
  const { count } = await getDb().booking.updateMany({
    where: { id: booking.id, canceledAt: null },
    data: { canceledAt: new Date() },
  })
  if (count === 0) return
  if (booking.eventId) {
    try {
      await deleteEvent(
        viewerOf(link),
        { accountId: booking.accountId, calendarId: booking.calendarId, eventId: booking.eventId },
        false,
        link.timeZone
      )
    } catch (error) {
      // Gone already is what was asked for; anything else the owner hears by mail all the same.
      if (!(error instanceof ProviderError && [404, 410].includes(error.status ?? 0))) report("Booking event not removed", error)
    }
  }
  forgetSlots(link.id)
  defer(() => notifyMailChanged(link.userId))

  const mail = { name: link.name, location: link.location }
  const ownLanguage = languageOf(link.language)
  send(
    bookingEmails.canceled({
      ...mail,
      to: link.user.email,
      when: whenText(booking.startsAt, booking.endsAt, link.timeZone, ownLanguage),
      language: ownLanguage,
      guest: booking.guestName,
      guestEmail: booking.guestEmail,
    })
  )
  const language = languageOf(booking.language)
  send(
    bookingEmails.cancelConfirmed({
      ...mail,
      to: booking.guestEmail,
      when: whenText(booking.startsAt, booking.endsAt, booking.guestTimeZone, language),
      language,
      host: link.user.name,
      url: link.active ? pageUrl(link.slug) : null,
      replyTo: await replyAddress(link),
    })
  )
}
