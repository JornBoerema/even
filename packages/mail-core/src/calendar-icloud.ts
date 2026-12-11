/**
 * Apple's calendars (iCloud) over CalDAV. Apple has no sign-in for other apps to
 * send someone to: the account's address and an app-specific password, made at
 * account.apple.com, go with every request.
 */
import { randomUUID } from "node:crypto"
import { XMLParser } from "fast-xml-parser"
import {
  answerIcs,
  buildIcs,
  changeIcs,
  eventsFromIcs,
  removeOccurrence,
  splitEventId,
  type IcsContext,
} from "./calendar-ics"
import type { CalendarEvent, CalendarEventInput, CalendarResponse, CalendarView } from "./calendar-types"
import { withRateLimitRetry } from "./http"
import { ProviderError, ReauthRequiredError } from "./provider"

const ROOT = "https://caldav.icloud.com/"
const TIMEOUT_MS = 15_000
const DAY_MS = 24 * 60 * 60 * 1000

export type IcloudLogin = { email: string; password: string }

/** A connected iCloud account: where its calendars are and which addresses are its own. */
export type IcloudAccount = IcloudLogin & {
  accountId: string
  /** The collection holding the calendars, found once when connecting. */
  homeUrl: string
  /** Lower case. */
  addresses: string[]
}

/** Only Apple's servers are ever asked, whatever address an answer names. */
function appleUrl(value: string, base: string = ROOT): URL {
  const url = new URL(value, base)
  if (url.protocol !== "https:" || !(url.hostname === "icloud.com" || url.hostname.endsWith(".icloud.com")))
    throw new ProviderError("Not an iCloud address")
  return url
}

type DavRequest = { depth?: "0" | "1"; body?: string; contentType?: string; headers?: Record<string, string> }

function dav(method: string, url: URL, login: IcloudLogin, request: DavRequest = {}, idempotent = true) {
  return withRateLimitRetry(async () => {
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${login.email}:${login.password}`).toString("base64")}`,
        ...(request.depth && { Depth: request.depth }),
        ...(request.body !== undefined && { "Content-Type": request.contentType ?? "application/xml; charset=utf-8" }),
        ...request.headers,
      },
      body: request.body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status === 401) throw new ReauthRequiredError("iCloud refused the password")
    if (!response.ok) {
      const retryAfter = Number(response.headers.get("retry-after"))
      throw new ProviderError(`${url.host} answered ${response.status}`, {
        status: response.status,
        ...(retryAfter > 0 && { retryAfterMs: retryAfter * 1000 }),
      })
    }
    return response
  }, { idempotent })
}

const LISTS = new Set(["response", "propstat", "href", "comp", "privilege"])
const xml = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  isArray: (name) => LISTS.has(name),
})

type Props = Record<string, unknown>
type DavResponse = { href: string; props: Props }

/** The answers of a multistatus: per resource, the properties the server had. */
function multistatus(body: string): DavResponse[] {
  const parsed = xml.parse(body) as {
    multistatus?: { response?: { href?: unknown[]; propstat?: { prop?: Props; status?: string }[] }[] }
  }
  return (parsed.multistatus?.response ?? []).flatMap((response) => {
    const href = response.href?.[0]
    if (typeof href !== "string") return []
    const props: Props = {}
    for (const propstat of response.propstat ?? [])
      if (/\s2\d\d(\s|$)/.test(propstat.status ?? " 200 ")) Object.assign(props, propstat.prop)
    return [{ href, props }]
  })
}

async function propfind(url: URL, login: IcloudLogin, depth: "0" | "1", props: string) {
  const body = `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/" xmlns:cs="http://calendarserver.org/ns/"><d:prop>${props}</d:prop></d:propfind>`
  const response = await dav("PROPFIND", url, login, { depth, body })
  return multistatus(await response.text())
}

const textOf = (value: unknown): string | null =>
  typeof value === "string"
    ? value
    : value && typeof value === "object" && typeof (value as { "#text"?: unknown })["#text"] === "string"
      ? (value as { "#text": string })["#text"]
      : null

const hrefsOf = (value: unknown): string[] => {
  const hrefs = (value as { href?: unknown[] } | undefined)?.href ?? []
  return hrefs.map(textOf).filter((href): href is string => Boolean(href))
}

/**
 * Signs in and finds where the account keeps its calendars. A wrong address or
 * password is a ReauthRequiredError.
 */
export async function discoverIcloud(login: IcloudLogin): Promise<{ homeUrl: string; addresses: string[] }> {
  const [root] = await propfind(appleUrl(ROOT), login, "0", "<d:current-user-principal/>")
  const principal = hrefsOf(root?.props["current-user-principal"])[0]
  if (!principal) throw new ProviderError("iCloud named no principal")
  const [found] = await propfind(
    appleUrl(principal),
    login,
    "0",
    "<c:calendar-home-set/><c:calendar-user-address-set/>"
  )
  const home = hrefsOf(found?.props["calendar-home-set"])[0]
  if (!home) throw new ProviderError("iCloud named no calendars")
  const addresses = hrefsOf(found?.props["calendar-user-address-set"])
    .filter((href) => /^mailto:/i.test(href))
    .map((href) => href.slice(7).trim().toLowerCase())
  const own = login.email.toLowerCase()
  return { homeUrl: appleUrl(home).href, addresses: [...new Set([own, ...addresses])] }
}

export async function listIcloudCalendars(account: IcloudAccount): Promise<CalendarView[]> {
  const home = appleUrl(account.homeUrl)
  const found = await propfind(
    home,
    account,
    "1",
    "<d:displayname/><d:resourcetype/><d:current-user-privilege-set/><c:supported-calendar-component-set/><a:calendar-color/><a:calendar-order/>"
  )
  const calendars = found.flatMap(({ href, props }) => {
    const type = (props.resourcetype ?? {}) as Record<string, unknown>
    if (!("calendar" in type)) return []
    const components = ((props["supported-calendar-component-set"] as { comp?: { "@_name"?: string }[] })?.comp ?? []).map(
      (component) => component["@_name"]?.toUpperCase()
    )
    // Reminder lists are calendars too, of tasks.
    if (components.length > 0 && !components.includes("VEVENT")) return []
    const privileges = ((props["current-user-privilege-set"] as { privilege?: Record<string, unknown>[] })?.privilege ?? []).flatMap(
      (privilege) => Object.keys(privilege)
    )
    const color = textOf(props["calendar-color"])
    const id = appleUrl(href, home.href).pathname
    const view: CalendarView = {
          id,
          accountId: account.accountId,
          name: textOf(props.displayname) ?? "iCloud",
          // "#RRGGBBAA"
          color: color && /^#[0-9a-f]{6}/i.test(color) ? color.slice(0, 7) : null,
          canEdit: privileges.some((name) => ["write", "write-content", "all"].includes(name)),
          primary: false,
          shownByDefault: true,
    }
    return [{ order: Number(textOf(props["calendar-order"])) || 0, view }]
  })
  calendars.sort((a, b) => a.order - b.order)
  const views = calendars.map((calendar) => calendar.view)
  // iCloud names no main calendar; new events go to the first one that takes them.
  const first = views.find((view) => view.canEdit)
  if (first) first.primary = true
  return views
}

const calendarUrl = (account: IcloudAccount, calendar: CalendarView) => {
  const home = appleUrl(account.homeUrl)
  const url = appleUrl(calendar.id, home.href)
  if (!url.pathname.startsWith(home.pathname)) throw new ProviderError("Not a calendar of this account", { status: 404 })
  return url
}

/** The file of an event; its name is taken as one path segment and nothing more. */
function resourceUrl(account: IcloudAccount, calendar: CalendarView, resource: string) {
  if (!resource || /[/?#\\]/.test(resource) || resource === "." || resource === "..")
    throw new ProviderError("Not an event of this calendar", { status: 404 })
  const base = calendarUrl(account, calendar)
  return appleUrl(resource, base.href.endsWith("/") ? base.href : `${base.href}/`)
}

const contextOf = (account: IcloudAccount, calendar: CalendarView, timeZone: string): IcsContext => ({
  accountId: account.accountId,
  calendar,
  addresses: account.addresses,
  timeZone,
})

const basic = (instant: Date) => instant.toISOString().replace(/[-:]|\.\d{3}/g, "")

/** The events in [from, to), repeating ones as their single occurrences. */
export async function listIcloudEvents(
  account: IcloudAccount,
  calendar: CalendarView,
  from: Date,
  to: Date,
  timeZone: string
): Promise<CalendarEvent[]> {
  const body = `<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${basic(from)}" end="${basic(to)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`
  const response = await dav("REPORT", calendarUrl(account, calendar), account, { depth: "1", body })
  const context = contextOf(account, calendar, timeZone)
  const events: CalendarEvent[] = []
  for (const { href, props } of multistatus(await response.text())) {
    const ics = textOf(props["calendar-data"])
    const resource = href.split("/").filter(Boolean).pop()
    if (!ics || !resource) continue
    try {
      events.push(...eventsFromIcs(ics, resource, context, from, to))
    } catch {
      // One file that can't be read doesn't hide the rest of the calendar.
    }
  }
  return events
}

type Stored = { url: URL; ics: string; etag: string | null }

async function read(account: IcloudAccount, calendar: CalendarView, resource: string): Promise<Stored> {
  const url = resourceUrl(account, calendar, resource)
  const response = await dav("GET", url, account)
  return { url, ics: await response.text(), etag: response.headers.get("etag") }
}

/** Writes the file back, unless it changed since it was read. */
const write = (account: IcloudAccount, stored: Stored, ics: string) =>
  dav(
    "PUT",
    stored.url,
    account,
    { body: ics, contentType: "text/calendar; charset=utf-8", headers: stored.etag ? { "If-Match": stored.etag } : {} },
    false
  )

const selfOf = (account: IcloudAccount) => ({ email: account.addresses[0] ?? account.email, name: null })

/** The event as it stands in `ics` around the time `input` gives it. */
function written(ics: string, id: string, context: IcsContext, input: CalendarEventInput) {
  const around = new Date(`${input.start.slice(0, 10)}T00:00:00Z`).getTime()
  const events = eventsFromIcs(ics, splitEventId(id).resource, context, new Date(around - 2 * DAY_MS), new Date(around + 3 * DAY_MS))
  return events.find((event) => event.id === id) ?? events[0] ?? null
}

export async function createIcloudEvent(
  account: IcloudAccount,
  calendar: CalendarView,
  input: CalendarEventInput
): Promise<CalendarEvent | null> {
  const uid = randomUUID().toUpperCase()
  const resource = `${uid}.ics`
  const ics = buildIcs(input, uid, selfOf(account), account.addresses)
  await dav(
    "PUT",
    resourceUrl(account, calendar, resource),
    account,
    { body: ics, contentType: "text/calendar; charset=utf-8", headers: { "If-None-Match": "*" } },
    false
  )
  return written(ics, resource, contextOf(account, calendar, input.timeZone), input)
}

/** Changes the event; of a series only the occurrence the id names. */
export async function updateIcloudEvent(
  account: IcloudAccount,
  calendar: CalendarView,
  eventId: string,
  input: CalendarEventInput
): Promise<CalendarEvent | null> {
  const { resource, occurrence } = splitEventId(eventId)
  const stored = await read(account, calendar, resource)
  const ics = changeIcs(stored.ics, occurrence, input, selfOf(account), account.addresses)
  await write(account, stored, ics)
  return written(ics, eventId, contextOf(account, calendar, input.timeZone), input)
}

/** Removes the event, one occurrence of a series, or with `series` all of it. */
export async function deleteIcloudEvent(
  account: IcloudAccount,
  calendar: CalendarView,
  eventId: string,
  series: boolean,
  timeZone: string
) {
  const { resource, occurrence } = splitEventId(eventId)
  if (occurrence && !series) {
    const stored = await read(account, calendar, resource)
    const ics = removeOccurrence(stored.ics, occurrence, timeZone)
    if (ics) return void (await write(account, stored, ics))
  }
  await dav("DELETE", resourceUrl(account, calendar, resource), account).catch((error) => {
    // Already gone counts as done.
    if (!(error instanceof ProviderError && error.status === 404)) throw error
  })
}

/** Answers an invitation. iCloud tells the organizer once the answer is in the file. */
export async function respondIcloudEvent(
  account: IcloudAccount,
  calendar: CalendarView,
  eventId: string,
  answer: Exclude<CalendarResponse, "needsAction">,
  timeZone: string
): Promise<CalendarEvent | null> {
  const { resource, occurrence } = splitEventId(eventId)
  const stored = await read(account, calendar, resource)
  const ics = answerIcs(stored.ics, occurrence, answer, account.addresses, timeZone)
  await write(account, stored, ics)
  return null
}

/** For tests: reads a multistatus answer as the client does. */
export const readMultistatus = multistatus
