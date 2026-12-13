import { describe, expect, it, vi } from "vitest"
import {
  createIcloudEvent,
  deleteIcloudEvent,
  discoverIcloud,
  listIcloudCalendars,
  listIcloudEvents,
  readMultistatus,
} from "../src/calendar-icloud"
import { answerIcs, buildIcs, changeIcs, eventsFromIcs, icsWindow, removeOccurrence, splitEventId, type IcsContext } from "../src/calendar-ics"
import type { CalendarEventInput } from "../src/calendar-types"

const context: IcsContext = {
  accountId: "account",
  calendar: { id: "/1/calendars/home/", accountId: "account", name: "Home", color: null, canEdit: true, primary: true, shownByDefault: true },
  addresses: ["me@icloud.com"],
  timeZone: "Europe/Amsterdam",
}

const file = (...events: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Apple Inc.//iOS 18.0//EN", ...events, "END:VCALENDAR"].join("\r\n")

const range = (from: string, to: string) => [new Date(from), new Date(to)] as const

const WEEKLY = file(
  "BEGIN:VEVENT",
  "UID:series",
  "DTSTAMP:20261101T100000Z",
  "DTSTART;TZID=Europe/Amsterdam:20261005T090000",
  "DTEND;TZID=Europe/Amsterdam:20261005T100000",
  "RRULE:FREQ=WEEKLY",
  "EXDATE;TZID=Europe/Amsterdam:20261019T090000",
  "SUMMARY:Standup",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "TRIGGER:-PT15M",
  "END:VALARM",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:series",
  "DTSTAMP:20261101T100000Z",
  "RECURRENCE-ID;TZID=Europe/Amsterdam:20261026T090000",
  "DTSTART;TZID=Europe/Amsterdam:20261027T140000",
  "DTEND;TZID=Europe/Amsterdam:20261027T150000",
  "SUMMARY:Standup (moved)",
  "END:VEVENT"
)

describe("eventsFromIcs", () => {
  it("reads a timed event in its zone", () => {
    const ics = file(
      "BEGIN:VEVENT",
      "UID:one",
      "DTSTART;TZID=Europe/Amsterdam:20261116T093000",
      "DTEND;TZID=Europe/Amsterdam:20261116T103000",
      "SUMMARY:Coffee\\, with Sam",
      "LOCATION:Office",
      "END:VEVENT"
    )
    const [event, ...rest] = eventsFromIcs(ics, "one.ics", context, ...range("2026-11-16T00:00Z", "2026-11-17T00:00Z"))
    expect(rest).toEqual([])
    expect(event).toMatchObject({
      id: "one.ics",
      title: "Coffee, with Sam",
      location: "Office",
      start: "2026-11-16T08:30:00.000Z",
      end: "2026-11-16T09:30:00.000Z",
      allDay: false,
      recurring: false,
      isOrganizer: true,
      myResponse: null,
      canEdit: true,
    })
    expect(eventsFromIcs(ics, "one.ics", context, ...range("2026-11-17T00:00Z", "2026-11-18T00:00Z"))).toEqual([])
  })

  it("reads all-day events as dates", () => {
    const ics = file("BEGIN:VEVENT", "UID:day", "DTSTART;VALUE=DATE:20261116", "DTEND;VALUE=DATE:20261118", "SUMMARY:Trip", "END:VEVENT")
    const [event] = eventsFromIcs(ics, "day.ics", context, ...range("2026-11-17T00:00Z", "2026-11-18T00:00Z"))
    expect(event).toMatchObject({ start: "2026-11-16", end: "2026-11-18", allDay: true })
  })

  it("reads zones only the file describes", () => {
    const ics = file(
      "BEGIN:VTIMEZONE",
      "TZID:W. Europe Standard Time",
      "BEGIN:STANDARD",
      "DTSTART:16010101T030000",
      "TZOFFSETFROM:+0200",
      "TZOFFSETTO:+0100",
      "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10",
      "END:STANDARD",
      "BEGIN:DAYLIGHT",
      "DTSTART:16010101T020000",
      "TZOFFSETFROM:+0100",
      "TZOFFSETTO:+0200",
      "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3",
      "END:DAYLIGHT",
      "END:VTIMEZONE",
      "BEGIN:VEVENT",
      "UID:teams",
      "DTSTART;TZID=W. Europe Standard Time:20260701T093000",
      "DTEND;TZID=W. Europe Standard Time:20260701T100000",
      "SUMMARY:Call",
      "END:VEVENT"
    )
    const [event] = eventsFromIcs(ics, "teams.ics", context, ...range("2026-07-01T00:00Z", "2026-07-02T00:00Z"))
    expect(event?.start).toBe("2026-07-01T07:30:00.000Z")
  })

  it("expands a series, leaving out and moving occurrences, across the clock change", () => {
    const events = eventsFromIcs(WEEKLY, "s.ics", context, ...range("2026-10-01T00:00Z", "2026-11-05T00:00Z"))
    expect(events.map((event) => [event.id, event.start, event.title])).toEqual([
      ["s.ics#20261005T070000Z", "2026-10-05T07:00:00.000Z", "Standup"],
      ["s.ics#20261012T070000Z", "2026-10-12T07:00:00.000Z", "Standup"],
      ["s.ics#20261026T080000Z", "2026-10-27T13:00:00.000Z", "Standup (moved)"],
      ["s.ics#20261102T080000Z", "2026-11-02T08:00:00.000Z", "Standup"],
    ])
    expect(events.every((event) => event.recurring)).toBe(true)
  })

  it("knows the account among the guests", () => {
    const ics = file(
      "BEGIN:VEVENT",
      "UID:invite",
      "DTSTART:20261116T083000Z",
      "DTEND:20261116T093000Z",
      "SUMMARY:Review",
      "ORGANIZER;CN=Sam:mailto:sam@example.com",
      "ATTENDEE;CN=Sam;PARTSTAT=ACCEPTED;ROLE=CHAIR:mailto:sam@example.com",
      "ATTENDEE;CN=Me;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:Me@iCloud.com",
      "ATTENDEE;CUTYPE=ROOM:mailto:room@example.com",
      "DESCRIPTION:Join https://teams.microsoft.com/l/meetup-join/abc now",
      "END:VEVENT"
    )
    const [event] = eventsFromIcs(ics, "invite.ics", context, ...range("2026-11-16T00:00Z", "2026-11-17T00:00Z"))
    expect(event).toMatchObject({
      isOrganizer: false,
      myResponse: "needsAction",
      canEdit: false,
      organizer: { email: "sam@example.com", name: "Sam" },
      meetingUrl: "https://teams.microsoft.com/l/meetup-join/abc",
    })
    expect(event?.attendees.map((attendee) => [attendee.email, attendee.self, attendee.organizer])).toEqual([
      ["sam@example.com", false, true],
      ["Me@iCloud.com", true, false],
    ])
    const answered = answerIcs(ics, null, "accepted", context.addresses, "Europe/Amsterdam")
    const [after] = eventsFromIcs(answered, "invite.ics", context, ...range("2026-11-16T00:00Z", "2026-11-17T00:00Z"))
    expect(after?.myResponse).toBe("accepted")
  })
})

const input: CalendarEventInput = {
  title: "Lunch; with, guests",
  start: "2026-07-01T12:00",
  end: "2026-07-01T13:00",
  allDay: false,
  timeZone: "Europe/Amsterdam",
  location: "",
  description: "Line one\nLine two",
  attendees: [{ email: "sam@example.com", name: "Sam" }],
}
const self = { email: "me@icloud.com", name: null }

describe("writing", () => {
  it("builds a file that reads back the same", () => {
    const ics = buildIcs(input, "new-uid", self, context.addresses)
    expect(ics).toContain("BEGIN:VTIMEZONE")
    expect(ics).toContain("DTSTART;TZID=Europe/Amsterdam:20260701T120000")
    expect(ics).toContain("TZOFFSETTO:+0200")
    expect(ics).toContain("BYMONTH=3;BYDAY=-1SU")
    const [event] = eventsFromIcs(ics, "new-uid.ics", context, ...range("2026-07-01T00:00Z", "2026-07-02T00:00Z"))
    expect(event).toMatchObject({
      title: input.title,
      description: input.description,
      start: "2026-07-01T10:00:00.000Z",
      end: "2026-07-01T11:00:00.000Z",
      isOrganizer: true,
      organizer: { email: "me@icloud.com" },
    })
    expect(event?.attendees.map((attendee) => attendee.email).sort()).toEqual(["me@icloud.com", "sam@example.com"])
  })

  it("builds all-day and repeating events", () => {
    const ics = buildIcs(
      { ...input, start: "2026-07-01", end: "2026-07-02", allDay: true, attendees: [], repeat: "weekly" },
      "uid",
      self,
      context.addresses
    )
    expect(ics).toContain("DTSTART;VALUE=DATE:20260701")
    expect(ics).toContain("RRULE:FREQ=WEEKLY")
    expect(ics).not.toContain("ORGANIZER")
    const events = eventsFromIcs(ics, "uid.ics", context, ...range("2026-07-01T00:00Z", "2026-07-16T00:00Z"))
    expect(events.map((event) => event.start)).toEqual(["2026-07-01", "2026-07-08", "2026-07-15"])
  })

  it("changes one event and keeps what it doesn't know", () => {
    const ics = buildIcs({ ...input, attendees: [] }, "uid", self, context.addresses).replace(
      "END:VEVENT",
      "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT"
    )
    const changed = changeIcs(ics, null, { ...input, title: "Later", start: "2026-07-02T15:00", end: "2026-07-02T16:00", attendees: [] }, self, context.addresses)
    expect(changed).toContain("TRIGGER:-PT15M")
    expect(changed).toContain("SEQUENCE:1")
    expect(changed.match(/BEGIN:VTIMEZONE/g)).toHaveLength(1)
    const [event] = eventsFromIcs(changed, "uid.ics", context, ...range("2026-07-02T00:00Z", "2026-07-03T00:00Z"))
    expect(event).toMatchObject({ title: "Later", start: "2026-07-02T13:00:00.000Z", attendees: [] })
  })

  it("changes a single occurrence of a series", () => {
    const { occurrence } = splitEventId("s.ics#20261012T070000Z")
    const changed = changeIcs(
      WEEKLY,
      occurrence,
      { ...input, title: "Standup, late", start: "2026-10-12T11:00", end: "2026-10-12T12:00", attendees: [] },
      self,
      context.addresses
    )
    expect(changed).toContain("RECURRENCE-ID;TZID=Europe/Amsterdam:20261012T090000")
    const events = eventsFromIcs(changed, "s.ics", context, ...range("2026-10-01T00:00Z", "2026-10-20T00:00Z"))
    expect(events.map((event) => [event.id, event.start, event.title])).toEqual([
      ["s.ics#20261005T070000Z", "2026-10-05T07:00:00.000Z", "Standup"],
      ["s.ics#20261012T070000Z", "2026-10-12T09:00:00.000Z", "Standup, late"],
    ])
    expect(changed.match(/RRULE:FREQ=WEEKLY/g)).toHaveLength(1)
  })

  it("removes one occurrence, also a moved one", () => {
    const range5 = range("2026-10-01T00:00Z", "2026-11-05T00:00Z")
    const without = removeOccurrence(WEEKLY, "20261012T070000Z", "Europe/Amsterdam")!
    expect(eventsFromIcs(without, "s.ics", context, ...range5).map((event) => event.id)).toEqual([
      "s.ics#20261005T070000Z",
      "s.ics#20261026T080000Z",
      "s.ics#20261102T080000Z",
    ])
    const withoutMoved = removeOccurrence(WEEKLY, "20261026T080000Z", "Europe/Amsterdam")!
    expect(eventsFromIcs(withoutMoved, "s.ics", context, ...range5).map((event) => event.id)).toEqual([
      "s.ics#20261005T070000Z",
      "s.ics#20261012T070000Z",
      "s.ics#20261102T080000Z",
    ])
    expect(() => removeOccurrence(WEEKLY, "20261013T070000Z", "Europe/Amsterdam")).toThrow()
  })
})

describe("readMultistatus", () => {
  it("reads iCloud's answers whatever prefixes it uses", () => {
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:">
  <response>
    <href>/123/calendars/home/</href>
    <propstat>
      <prop>
        <displayname>Thuis &amp; werk</displayname>
        <resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>
        <calendar-color xmlns="http://apple.com/ns/ical/" symbolic-color="blue">#1BADF8FF</calendar-color>
        <current-user-privilege-set><privilege><read/></privilege><privilege><write/></privilege></current-user-privilege-set>
      </prop>
      <status>HTTP/1.1 200 OK</status>
    </propstat>
    <propstat><prop><getctag/></prop><status>HTTP/1.1 404 Not Found</status></propstat>
  </response>
  <response xmlns:C="urn:ietf:params:xml:ns:caldav">
    <href>/123/calendars/home/a.ics</href>
    <propstat><prop><C:calendar-data><![CDATA[BEGIN:VCALENDAR
SUMMARY:A <b> & c
END:VCALENDAR]]></C:calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat>
  </response>
  <response>
    <href>/123/calendars/home/b.ics</href>
    <propstat><prop><calendar-data>SUMMARY:${"x &amp; y &lt;z&gt; ".repeat(2000)}</calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat>
  </response>
</multistatus>`
    const [calendar, event, long] = readMultistatus(body)
    expect(calendar?.href).toBe("/123/calendars/home/")
    expect(calendar?.props.displayname).toBe("Thuis & werk")
    expect(calendar?.props).not.toHaveProperty("getctag")
    expect(calendar?.props.resourcetype).toHaveProperty("calendar")
    expect(calendar?.props["calendar-color"]).toMatchObject({ "#text": "#1BADF8FF" })
    expect(event?.props["calendar-data"]).toContain("SUMMARY:A <b> & c")
    expect(String(long?.props["calendar-data"])).toContain("x & y <z> x & y")
    expect(String(long?.props["calendar-data"]).length).toBeGreaterThan(20_000)
  })
})

describe("the iCloud client", () => {
  const account = {
    accountId: "account",
    email: "me@icloud.com",
    password: "abcd-efgh-ijkl-mnop",
    homeUrl: "https://p42-caldav.icloud.com:443/123/calendars/",
    addresses: ["me@icloud.com"],
  }
  const answer = (body: string, status = 207, headers: Record<string, string> = {}) => new Response(body, { status, headers })
  const multi = (...responses: string[]) => `<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${responses.join("")}</multistatus>`
  const ok = (href: string, prop: string) =>
    `<response><href>${href}</href><propstat><prop>${prop}</prop><status>HTTP/1.1 200 OK</status></propstat></response>`

  it("finds the calendars, reads events and writes new ones", async () => {
    const calls: { method: string; url: string; headers: Headers; body: string }[] = []
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      const call = { method: init.method!, url: String(url), headers: new Headers(init.headers), body: String(init.body ?? "") }
      calls.push(call)
      if (call.body.includes("current-user-principal"))
        return answer(multi(ok("/", "<current-user-principal><href>/123/principal/</href></current-user-principal>")))
      if (call.body.includes("calendar-home-set"))
        return answer(
          multi(
            ok(
              "/123/principal/",
              `<C:calendar-home-set><href>https://p42-caldav.icloud.com:443/123/calendars/</href></C:calendar-home-set>
               <C:calendar-user-address-set><href>mailto:Me@me.com</href><href>/123/principal/</href></C:calendar-user-address-set>`
            )
          )
        )
      if (call.method === "PROPFIND")
        return answer(
          multi(
            ok("/123/calendars/", "<resourcetype><collection/></resourcetype>"),
            ok(
              "/123/calendars/home/",
              `<displayname>Thuis</displayname><resourcetype><collection/><C:calendar/></resourcetype>
               <C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>
               <current-user-privilege-set><privilege><read/></privilege><privilege><write/></privilege></current-user-privilege-set>
               <calendar-color xmlns="http://apple.com/ns/ical/">#1BADF8FF</calendar-color>`
            ),
            ok(
              "/123/calendars/tasks/",
              `<displayname>Herinneringen</displayname><resourcetype><collection/><C:calendar/></resourcetype>
               <C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>`
            ),
            ok(
              "/123/calendars/holidays/",
              `<displayname>Feestdagen</displayname><resourcetype><collection/><C:calendar/></resourcetype>
               <current-user-privilege-set><privilege><read/></privilege></current-user-privilege-set>`
            )
          )
        )
      if (call.method === "REPORT")
        return answer(
          multi(
            ok(
              "/123/calendars/home/one.ics",
              `<C:calendar-data>${file("BEGIN:VEVENT", "UID:one", "DTSTART:20261116T083000Z", "DTEND:20261116T093000Z", "SUMMARY:Coffee", "END:VEVENT")}</C:calendar-data>`
            )
          )
        )
      return answer("", 201)
    })
    try {
      const found = await discoverIcloud({ email: "Me@iCloud.com", password: "pw" })
      expect(found).toEqual({ homeUrl: "https://p42-caldav.icloud.com/123/calendars/", addresses: ["me@icloud.com", "me@me.com"] })
      expect(calls[0]!.headers.get("authorization")).toBe(`Basic ${Buffer.from("Me@iCloud.com:pw").toString("base64")}`)

      const calendars = await listIcloudCalendars(account)
      expect(calendars.map((calendar) => [calendar.id, calendar.name, calendar.color, calendar.canEdit, calendar.primary])).toEqual([
        ["/123/calendars/home/", "Thuis", "#1BADF8", true, true],
        ["/123/calendars/holidays/", "Feestdagen", null, false, false],
      ])

      const home = calendars[0]!
      const events = await listIcloudEvents(account, home, new Date("2026-11-16T00:00Z"), new Date("2026-11-17T00:00Z"), "Europe/Amsterdam")
      expect(events.map((event) => [event.id, event.calendarId, event.title])).toEqual([["one.ics", home.id, "Coffee"]])
      expect(calls.at(-1)!.body).toContain('start="20261116T000000Z" end="20261117T000000Z"')

      const created = await createIcloudEvent(account, home, input)
      const put = calls.at(-1)!
      expect(put.method).toBe("PUT")
      expect(put.url).toMatch(/^https:\/\/p42-caldav\.icloud\.com\/123\/calendars\/home\/[0-9A-F-]+\.ics$/)
      expect(put.headers.get("if-none-match")).toBe("*")
      expect(created).toMatchObject({ title: input.title, start: "2026-07-01T10:00:00.000Z", calendarId: home.id })

      await expect(deleteIcloudEvent(account, home, "../other/x.ics", true, "UTC")).rejects.toThrow()
      await expect(listIcloudCalendars({ ...account, homeUrl: "https://example.com/123/" })).rejects.toThrow()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe("icsWindow", () => {
  const input = (fields: Partial<CalendarEventInput>): CalendarEventInput => ({
    title: "Lunch",
    start: "2026-12-14T12:00",
    end: "2026-12-14T13:00",
    allDay: false,
    timeZone: "Europe/Amsterdam",
    location: "",
    description: "",
    attendees: [],
    ...fields,
  })
  const nobody = { email: "", name: null }

  it("covers a single event, a day wider on each side", () => {
    const window = icsWindow(buildIcs(input({}), "one", nobody, []))
    expect(window?.from.toISOString()).toBe("2026-12-13T11:00:00.000Z")
    expect(window?.to.toISOString()).toBe("2026-12-15T12:00:00.000Z")
  })

  it("covers an all-day event in any zone", () => {
    const window = icsWindow(buildIcs(input({ allDay: true, start: "2026-12-14", end: "2026-12-15" }), "day", nobody, []))
    expect(window!.from.getTime()).toBeLessThan(Date.parse("2026-12-14T00:00:00+14:00"))
    expect(window!.to.getTime()).toBeGreaterThan(Date.parse("2026-12-15T00:00:00-12:00"))
  })

  it("is null for a series, which is read whole", () => {
    expect(icsWindow(buildIcs(input({ repeat: "weekly" }), "series", nobody, []))).toBeNull()
  })

  it("has no guests when none are given", () => {
    const ics = buildIcs(input({}), "solo", nobody, [])
    const [event] = eventsFromIcs(ics, "solo", context, ...range("2026-12-14T00:00:00Z", "2026-12-15T00:00:00Z"))
    expect(event).toMatchObject({ isOrganizer: true, canEdit: true, attendees: [], myResponse: null })
  })
})
