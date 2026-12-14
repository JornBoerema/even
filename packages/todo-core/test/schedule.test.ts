import { describe, expect, it } from "vitest"
import { addMonths, nextDue, wallClock, zonedMoment } from "../src/schedule"

describe("nextDue", () => {
  it("goes to the next day after the due day", () => {
    expect(nextDue("2026-12-14", "daily", "2026-12-14")).toBe("2026-12-15")
  })
  it("doesn't bring back days that passed", () => {
    expect(nextDue("2026-12-01", "daily", "2026-12-14")).toBe("2026-12-15")
    expect(nextDue("2026-12-07", "weekly", "2026-12-16")).toBe("2026-12-21")
  })
  it("done early, skips to the one after its own day", () => {
    expect(nextDue("2026-12-18", "weekly", "2026-12-14")).toBe("2026-12-25")
  })
  it("skips the weekend for weekdays", () => {
    expect(nextDue("2026-12-18", "weekdays", "2026-12-18")).toBe("2026-12-21")
  })
  it("keeps the 31st where a month has one", () => {
    expect(nextDue("2026-01-31", "monthly", "2026-01-31")).toBe("2026-02-28")
    expect(nextDue("2026-01-31", "monthly", "2026-03-01")).toBe("2026-03-31")
    expect(addMonths("2028-02-29", 12)).toBe("2029-02-28")
  })
  it("yearly", () => {
    expect(nextDue("2026-12-14", "yearly", "2026-12-14")).toBe("2027-12-14")
  })
})

describe("zones", () => {
  it("reads a clock in a zone, across a clock change", () => {
    const winter = zonedMoment("2026-12-14", "09:00", "Europe/Amsterdam")
    expect(winter.toISOString()).toBe("2026-12-14T08:00:00.000Z")
    const summer = zonedMoment("2026-07-01", "09:00", "Europe/Amsterdam")
    expect(summer.toISOString()).toBe("2026-07-01T07:00:00.000Z")
    expect(wallClock(summer, "Europe/Amsterdam")).toEqual({ day: "2026-07-01", time: "09:00" })
    expect(zonedMoment("2026-03-29", "09:00", "Europe/Amsterdam").toISOString()).toBe("2026-03-29T07:00:00.000Z")
  })
})
