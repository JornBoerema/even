import { describe, expect, it } from "vitest"
import { normalizeAddress, splitOf } from "../src/split"

const info = { id: "split-info", email: "info@example.com" }
const own = "jorn@example.com"
const to = (...emails: string[]) => emails.map((email) => ({ name: null, email }))

describe("splitOf", () => {
  it("takes mail written to the split address", () => {
    expect(splitOf({ to: to("Info@Example.com"), fromEmail: "klant@elders.nl" }, own, [info])).toBe(info)
  })

  it("takes mail that names the split address in Cc", () => {
    expect(splitOf({ to: to("iemand@elders.nl"), cc: ["info@example.com"], fromEmail: "klant@elders.nl" }, own, [info])).toBe(info)
  })

  it("leaves mail that also names the mailbox itself", () => {
    expect(splitOf({ to: to("info@example.com", "jorn@example.com"), fromEmail: "klant@elders.nl" }, own, [info])).toBeNull()
    expect(splitOf({ to: to("info@example.com"), cc: ["JORN@example.com"], fromEmail: "klant@elders.nl" }, own, [info])).toBeNull()
  })

  it("leaves mail the owner wrote to the split address", () => {
    expect(splitOf({ to: to("info@example.com"), fromEmail: own }, own, [info])).toBeNull()
  })

  it("takes mail sent as the split address", () => {
    expect(splitOf({ to: to("klant@elders.nl"), fromEmail: "info@example.com" }, own, [info])).toBe(info)
  })

  it("leaves everything else, and everything without splits", () => {
    expect(splitOf({ to: to("jorn@example.com"), fromEmail: "klant@elders.nl" }, own, [info])).toBeNull()
    expect(splitOf({ to: to("info@example.com"), fromEmail: "klant@elders.nl" }, own, [])).toBeNull()
  })
})

describe("normalizeAddress", () => {
  it("trims and lowercases", () => {
    expect(normalizeAddress("  Info@Example.COM ")).toBe("info@example.com")
  })

  it("refuses what is no address", () => {
    for (const value of ["", "info", "info@", "a b@example.com", "info@example", "<info@example.com>"])
      expect(normalizeAddress(value)).toBeNull()
  })
})
