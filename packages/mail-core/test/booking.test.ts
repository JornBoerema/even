import { describe, expect, it } from "vitest"
import { BOOKING_SLUG, bookingSlots, bookingSlug, busyOf, isBookingHours, wallTimeAt, type BookingRules } from "../src/booking"

const rules: BookingRules = {
  duration: 30,
  hours: [1, 2, 3, 4, 5].map((day) => ({ day, from: "09:00", to: "11:00" })),
  timeZone: "Europe/Amsterdam",
  buffer: 0,
  noticeHours: 0,
  daysAhead: 30,
}
// Monday 16 November 2026, winter time: 09:00 in Amsterdam is 08:00 UTC.
const monday = new Date("2026-11-15T23:00:00Z")
const tuesday = new Date("2026-11-16T23:00:00Z")
const before = new Date("2026-11-10T12:00:00Z")

describe("bookingSlots", () => {
  it("offers the hours of the day on the link's clock", () => {
    expect(bookingSlots(rules, [], monday, tuesday, before)).toEqual([
      "2026-11-16T08:00:00.000Z",
      "2026-11-16T08:30:00.000Z",
      "2026-11-16T09:00:00.000Z",
      "2026-11-16T09:30:00.000Z",
    ])
  })
  it("follows summer time", () => {
    const from = new Date("2026-07-05T22:00:00Z")
    const slots = bookingSlots(rules, [], from, new Date(from.getTime() + 86_400_000), new Date("2026-07-01T00:00:00Z"))
    expect(slots[0]).toBe("2026-07-06T07:00:00.000Z")
  })
  it("offers nothing on a day without hours", () => {
    const saturday = new Date("2026-11-20T23:00:00Z")
    expect(bookingSlots(rules, [], saturday, new Date(saturday.getTime() + 2 * 86_400_000), before)).toEqual([])
  })
  it("leaves out what the calendar holds", () => {
    const busy = [{ start: Date.parse("2026-11-16T08:15:00Z"), end: Date.parse("2026-11-16T08:45:00Z") }]
    expect(bookingSlots(rules, busy, monday, tuesday, before)).toEqual(["2026-11-16T09:00:00.000Z", "2026-11-16T09:30:00.000Z"])
  })
  it("lets an appointment end where the next begins", () => {
    const busy = [{ start: Date.parse("2026-11-16T08:30:00Z"), end: Date.parse("2026-11-16T09:00:00Z") }]
    expect(bookingSlots(rules, busy, monday, tuesday, before)).toEqual([
      "2026-11-16T08:00:00.000Z",
      "2026-11-16T09:00:00.000Z",
      "2026-11-16T09:30:00.000Z",
    ])
  })
  it("keeps the buffer free around it", () => {
    const busy = [{ start: Date.parse("2026-11-16T08:30:00Z"), end: Date.parse("2026-11-16T09:00:00Z") }]
    expect(bookingSlots({ ...rules, buffer: 15 }, busy, monday, tuesday, before)).toEqual(["2026-11-16T09:30:00.000Z"])
  })
  it("asks for the notice", () => {
    const now = new Date("2026-11-16T07:45:00Z")
    expect(bookingSlots({ ...rules, noticeHours: 1 }, [], monday, tuesday, now)).toEqual([
      "2026-11-16T09:00:00.000Z",
      "2026-11-16T09:30:00.000Z",
    ])
  })
  it("stops where the link no longer shows", () => {
    const now = new Date("2026-11-09T08:30:00Z")
    expect(bookingSlots({ ...rules, daysAhead: 7 }, [], monday, tuesday, now)).toEqual(["2026-11-16T08:00:00.000Z"])
  })
  it("starts a long appointment every half hour while it fits", () => {
    expect(bookingSlots({ ...rules, duration: 60 }, [], monday, tuesday, before)).toEqual([
      "2026-11-16T08:00:00.000Z",
      "2026-11-16T08:30:00.000Z",
      "2026-11-16T09:00:00.000Z",
    ])
  })
  it("says whether one time is still free", () => {
    const start = new Date("2026-11-16T08:30:00Z")
    const one = (busy: { start: number; end: number }[]) => bookingSlots(rules, busy, start, new Date(start.getTime() + 1), before)
    expect(one([])).toEqual([start.toISOString()])
    expect(one([{ start: start.getTime(), end: start.getTime() + 60_000 }])).toEqual([])
    expect(bookingSlots(rules, [], new Date("2026-11-16T08:40:00Z"), new Date("2026-11-16T08:40:00.001Z"), before)).toEqual([])
  })
})

describe("busyOf", () => {
  const event = { start: "2026-11-16T08:00:00.000Z", end: "2026-11-16T09:00:00.000Z", allDay: false, free: false, myResponse: null }
  it("skips what is free or declined", () => {
    expect(busyOf([event, { ...event, free: true }, { ...event, myResponse: "declined" }], "Europe/Amsterdam")).toHaveLength(1)
  })
  it("takes a whole day on the link's clock", () => {
    expect(busyOf([{ ...event, allDay: true, start: "2026-11-16", end: "2026-11-17" }], "Europe/Amsterdam")).toEqual([
      { start: Date.parse("2026-11-15T23:00:00Z"), end: Date.parse("2026-11-16T23:00:00Z") },
    ])
  })
})

describe("names and hours", () => {
  it("makes an address out of a name", () => {
    expect(bookingSlug("Kennismaking met Jörn!")).toBe("kennismaking-met-jorn")
    expect(BOOKING_SLUG.test(bookingSlug("Kennismaking met Jörn!"))).toBe(true)
    expect(BOOKING_SLUG.test("ab")).toBe(false)
    expect(BOOKING_SLUG.test("-abc")).toBe(false)
  })
  it("checks hours", () => {
    expect(isBookingHours({ day: 1, from: "09:00", to: "17:00" })).toBe(true)
    expect(isBookingHours({ day: 8, from: "09:00", to: "17:00" })).toBe(false)
    expect(isBookingHours({ day: 1, from: "17:00", to: "09:00" })).toBe(false)
    expect(isBookingHours({ day: 1, from: "9:00", to: "17:00" })).toBe(false)
  })
  it("reads the clock of a zone", () => {
    expect(wallTimeAt(new Date("2026-11-16T08:30:00Z"), "Europe/Amsterdam")).toBe("2026-11-16T09:30")
  })
})
