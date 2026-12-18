import { describe, expect, it } from "vitest"
import { inviteFromIcs, inviteFromMeetingMessage, matchInvite } from "./mail-invite"
import type { CalendarEvent } from "./calendar-types"

const ics = (method: string, extra = "") =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Test//EN",
    `METHOD:${method}`,
    "BEGIN:VEVENT",
    "UID:abc@example.com",
    "DTSTAMP:20261201T100000Z",
    "DTSTART:20270115T130000Z",
    "DTEND:20270115T140000Z",
    "SUMMARY:Kennismaking",
    "LOCATION:Kantoor",
    "DESCRIPTION:Join https://meet.google.com/abc-defg-hij",
    "ORGANIZER;CN=Anna:mailto:anna@example.com",
    "ATTENDEE;CN=Me:mailto:me@example.com",
    extra,
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n")

describe("inviteFromIcs", () => {
  it("reads a request", () => {
    expect(inviteFromIcs(ics("REQUEST"), "Europe/Amsterdam")).toEqual({
      kind: "request",
      title: "Kennismaking",
      start: "2027-01-15T13:00:00.000Z",
      end: "2027-01-15T14:00:00.000Z",
      allDay: false,
      location: "Kantoor",
      description: "Join https://meet.google.com/abc-defg-hij",
      organizer: { email: "anna@example.com", name: "Anna" },
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      recurring: false,
    })
  })

  it("marks a cancellation", () => {
    expect(inviteFromIcs(ics("CANCEL"), "UTC")?.kind).toBe("cancel")
  })

  it("leaves answers and rubbish alone", () => {
    expect(inviteFromIcs(ics("REPLY"), "UTC")).toBeNull()
    expect(inviteFromIcs("not a calendar", "UTC")).toBeNull()
  })
})

describe("inviteFromMeetingMessage", () => {
  it("reads Outlook's meeting request", () => {
    const invite = inviteFromMeetingMessage(
      {
        "@odata.type": "#microsoft.graph.eventMessageRequest",
        subject: "Overleg",
        meetingMessageType: "meetingRequest",
        startDateTime: { dateTime: "2027-01-15T13:00:00.0000000", timeZone: "UTC" },
        endDateTime: { dateTime: "2027-01-15T14:00:00.0000000", timeZone: "UTC" },
        isAllDay: false,
        location: { displayName: "Teams" },
        from: { emailAddress: { name: "Bob", address: "bob@example.com" } },
        body: { content: "Join: https://teams.microsoft.com/l/meetup-join/xyz" },
      },
      "Europe/Amsterdam"
    )
    expect(invite).toMatchObject({
      kind: "request",
      title: "Overleg",
      start: "2027-01-15T13:00:00.000Z",
      meetingUrl: "https://teams.microsoft.com/l/meetup-join/xyz",
      organizer: { email: "bob@example.com", name: "Bob" },
    })
  })

  it("skips answers", () => {
    expect(inviteFromMeetingMessage({ meetingMessageType: "meetingAccepted" }, "UTC")).toBeNull()
  })
})

describe("matchInvite", () => {
  const invite = inviteFromIcs(ics("REQUEST"), "UTC")!
  const event = (over: Partial<CalendarEvent>): CalendarEvent => ({
    id: "1",
    accountId: "a",
    calendarId: "c",
    title: "Kennismaking",
    location: null,
    description: null,
    start: "2027-01-15T13:00:00.000Z",
    end: "2027-01-15T14:00:00.000Z",
    allDay: false,
    organizer: null,
    isOrganizer: false,
    attendees: [],
    myResponse: null,
    recurring: false,
    meetingUrl: null,
    webLink: null,
    free: false,
    canEdit: true,
    ...over,
  })

  it("prefers the event the provider placed", () => {
    const copy = event({ id: "copy" })
    const placed = event({ id: "placed", myResponse: "needsAction" })
    expect(matchInvite(invite, [copy, placed])?.id).toBe("placed")
  })

  it("needs the same title and start", () => {
    expect(matchInvite(invite, [event({ title: "Other" }), event({ start: "2027-01-15T12:00:00.000Z" })])).toBeNull()
  })
})
