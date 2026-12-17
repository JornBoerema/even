import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import { every } from "hono/combine"
import { z } from "zod"
import {
  BOOKING_SLUG,
  MAX_BOOKING_DAYS_AHEAD,
  MAX_BOOKING_DURATION,
  MAX_BOOKING_NAME,
  MAX_BOOKING_TEXT,
  isBookingHours,
  type BookingHours,
} from "@even/mail-core/booking"
import { isTimeZone } from "@even/mail-core/calendar-time"
import { MAX_RANGE_DAYS } from "@even/mail-core/calendar-types"
import { languageOf, msg } from "../i18n"
import { requireAppAccess } from "../lib/access"
import { overLimit } from "../lib/limit"
import { activeOrganization } from "../lib/organization"
import { report } from "../lib/report"
import { noStore, requireSession as signedIn, requireTrustedOrigin, type AppEnv } from "../lib/session"
import type { MailViewer } from "../mail/accounts-server"
import {
  BookingGoneError,
  BookingSlugTakenError,
  BookingTakenError,
  BookingUnavailableError,
  book,
  bookingOf,
  bookingPage,
  bookingSlotsOf,
  cancelBooking,
  createBookingLink,
  deleteBookingLink,
  listBookingLinks,
  updateBookingLink,
} from "./booking-server"
import { failure } from "./routes"

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60_000

const timeZone = z.string().max(100).refine(isTimeZone)
/** One line of plain text: a name ends up in a calendar title and a mail's subject. */
const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    // eslint-disable-next-line no-control-regex
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value))

const linkBody = z.object({
  // "appointments" is where the guests' own links live, beside the pages.
  slug: z.string().regex(BOOKING_SLUG).refine((slug) => slug !== "appointments"),
  name: line(MAX_BOOKING_NAME).min(1),
  description: z.string().trim().max(MAX_BOOKING_TEXT),
  location: line(500),
  duration: z.number().int().min(5).max(MAX_BOOKING_DURATION),
  hours: z.array(z.custom<BookingHours>(isBookingHours)).max(28),
  timeZone,
  buffer: z.number().int().min(0).max(240),
  noticeHours: z.number().int().min(0).max(24 * 14),
  daysAhead: z.number().int().min(1).max(MAX_BOOKING_DAYS_AHEAD),
  accountId: z.string().min(1).max(2000),
  calendarId: z.string().min(1).max(2000),
  active: z.boolean(),
})

const requestBody = z.object({
  start: z.iso.datetime(),
  name: line(MAX_BOOKING_NAME).min(1),
  email: z.email().max(320),
  note: z.string().trim().max(MAX_BOOKING_TEXT),
  timeZone,
})

async function readBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T> | null> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  return parsed.success ? parsed.data : null
}

function bookingFailure(c: Context, error: unknown) {
  if (error instanceof BookingGoneError) return c.json({ error: msg(c, "bookingGone"), gone: true }, 404)
  if (error instanceof BookingTakenError) return c.json({ error: msg(c, "bookingTaken"), taken: true }, 409)
  if (error instanceof BookingSlugTakenError) return c.json({ error: msg(c, "bookingSlugTaken"), slugTaken: true }, 409)
  if (error instanceof BookingUnavailableError) return c.json({ error: msg(c, "bookingUnavailable") }, 503)
  return null
}

// ─── The owner's links, under /api/plan/links ───────────────────────────────

const requireSession = every(signedIn, requireAppAccess("mail"))

const viewerOf = async (c: Context<AppEnv>): Promise<MailViewer> => ({
  userId: c.get("session").user.id,
  organizationId: await activeOrganization(c),
})

export const bookingLinkRoutes = new Hono<AppEnv>()

bookingLinkRoutes.get("/", requireSession, async (c) =>
  c.json({ links: await listBookingLinks(await viewerOf(c)) }, 200, noStore)
)

bookingLinkRoutes.post("/", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, linkBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    return c.json({ link: await createBookingLink(await viewerOf(c), body, languageOf(c)) }, 200, noStore)
  } catch (error) {
    return bookingFailure(c, error) ?? failure(c, error)
  }
})

bookingLinkRoutes.patch("/:id", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, linkBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    const link = await updateBookingLink(await viewerOf(c), c.req.param("id"), body, languageOf(c))
    return c.json({ link }, 200, noStore)
  } catch (error) {
    return bookingFailure(c, error) ?? failure(c, error)
  }
})

bookingLinkRoutes.delete("/:id", requireTrustedOrigin, requireSession, async (c) => {
  try {
    await deleteBookingLink(await viewerOf(c), c.req.param("id"))
    return c.json({ ok: true }, 200, noStore)
  } catch (error) {
    return bookingFailure(c, error) ?? failure(c, error)
  }
})

// ─── The page anyone can open, under /api/book ──────────────────────────────

const publicHeaders = { ...noStore, "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" }

const ipOf = (c: Context) =>
  (c.req.header("x-forwarded-for") ?? "").split(",")[0]?.trim() || c.req.header("x-real-ip") || "unknown"

/** Nobody is signed in here: each address gets so many tries in a while. */
const limited = async (c: Context, kind: string, max: number, windowMs: number) =>
  (await overLimit(`booking:${kind}:${ipOf(c)}`, max, windowMs))
    ? c.json({ error: msg(c, "bookingTooMany") }, 429, publicHeaders)
    : null

function publicFailure(c: Context, error: unknown) {
  for (const [name, value] of Object.entries(publicHeaders)) c.header(name, value)
  const known = bookingFailure(c, error)
  if (known) return known
  report("Booking request failed", error)
  return c.json({ error: msg(c, "bookingUnavailable") }, 503)
}

export const bookingRoutes = new Hono()

// The guest's own link; no page can be called "appointments".
bookingRoutes.get("/appointments/:token", async (c) => {
  try {
    return (
      (await limited(c, "read", 240, 10 * 60_000)) ?? c.json(await bookingOf(c.req.param("token")), 200, publicHeaders)
    )
  } catch (error) {
    return publicFailure(c, error)
  }
})

bookingRoutes.post("/appointments/:token/cancel", requireTrustedOrigin, async (c) => {
  try {
    const refused = await limited(c, "cancel", 20, HOUR_MS)
    if (refused) return refused
    await cancelBooking(c.req.param("token"))
    return c.json({ ok: true }, 200, publicHeaders)
  } catch (error) {
    return publicFailure(c, error)
  }
})

bookingRoutes.get("/:slug", async (c) => {
  try {
    return (await limited(c, "read", 240, 10 * 60_000)) ?? c.json(await bookingPage(c.req.param("slug")), 200, publicHeaders)
  } catch (error) {
    return publicFailure(c, error)
  }
})

// ?from=…&to=… (instants): the times still free in that stretch.
bookingRoutes.get("/:slug/slots", async (c) => {
  const from = new Date(c.req.query("from") ?? "")
  const to = new Date(c.req.query("to") ?? "")
  if (
    Number.isNaN(from.getTime()) ||
    Number.isNaN(to.getTime()) ||
    to <= from ||
    to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS
  )
    return c.json({ error: msg(c, "invalidRequest") }, 400, publicHeaders)
  try {
    // Each read asks the owner's calendars: fewer of these than of the page itself.
    const refused = await limited(c, "slots", 90, 10 * 60_000)
    if (refused) return refused
    return c.json({ slots: await bookingSlotsOf(c.req.param("slug"), from, to) }, 200, publicHeaders)
  } catch (error) {
    return publicFailure(c, error)
  }
})

bookingRoutes.post("/:slug", requireTrustedOrigin, bodyLimit({ maxSize: 20_000 }), async (c) => {
  const body = await readBody(c, requestBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400, publicHeaders)
  try {
    // An appointment lands in someone's calendar and sends two mails: few per address, and per link.
    const refused =
      (await limited(c, "book", 8, HOUR_MS)) ??
      ((await overLimit(`booking:link:${c.req.param("slug")}`, 40, HOUR_MS))
        ? c.json({ error: msg(c, "bookingTooMany") }, 429, publicHeaders)
        : null)
    if (refused) return refused
    return c.json(await book(c.req.param("slug"), body, languageOf(c)), 200, publicHeaders)
  } catch (error) {
    return publicFailure(c, error)
  }
})
