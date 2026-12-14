/**
 * When a task is due, how it repeats and when it rings. Days are "YYYY-MM-DD"
 * without a zone; a reminder is a moment, made from a day, a time ("HH:MM") and
 * the planner's zone. Shared by the API (which makes the next one of a repeating
 * task) and the apps (which show and set it).
 */

export const repeats = ["daily", "weekdays", "weekly", "monthly", "yearly"] as const
export type Repeat = (typeof repeats)[number]

export const DAY = /^\d{4}-\d{2}-\d{2}$/
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

const pad = (value: number) => String(value).padStart(2, "0")
const parse = (day: string) => day.split("-").map(Number) as [number, number, number]
const format = (date: Date) => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
/** The day as noon UTC, so arithmetic on it never crosses a date line. */
const toDate = (day: string) => {
  const [year, month, date] = parse(day)
  return new Date(Date.UTC(year, month - 1, date, 12))
}

export function addDays(day: string, days: number) {
  const date = toDate(day)
  date.setUTCDate(date.getUTCDate() + days)
  return format(date)
}

/** The same day `months` later, or the month's last day when it is shorter (31 Jan → 28 Feb). */
export function addMonths(day: string, months: number) {
  const [year, month, date] = parse(day)
  const target = new Date(Date.UTC(year, month - 1 + months, 1, 12))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0, 12)).getUTCDate()
  target.setUTCDate(Math.min(date, last))
  return format(target)
}

/** 0 Sunday … 6 Saturday. */
export const weekday = (day: string) => toDate(day).getUTCDay()

/** The occurrence right after `day`. */
export function nextOccurrence(day: string, repeat: Repeat): string {
  switch (repeat) {
    case "daily":
      return addDays(day, 1)
    case "weekdays": {
      let next = addDays(day, 1)
      while (weekday(next) === 0 || weekday(next) === 6) next = addDays(next, 1)
      return next
    }
    case "weekly":
      return addDays(day, 7)
    case "monthly":
      return addMonths(day, 1)
    case "yearly":
      return addMonths(day, 12)
  }
}

/**
 * The day the next one is due when this one is done: the first occurrence after
 * both its own day and today. Done early, it skips to the one after; done late,
 * it doesn't come back for days that have passed. Monthly and yearly count from
 * the original day, so the 31st stays the 31st where a month has one.
 */
export function nextDue(dueOn: string, repeat: Repeat, today: string): string {
  let step = 0
  let next = dueOn
  const after = dueOn > today ? dueOn : today
  while (next <= after) {
    step++
    next =
      repeat === "monthly" || repeat === "yearly"
        ? addMonths(dueOn, step * (repeat === "monthly" ? 1 : 12))
        : nextOccurrence(next, repeat)
  }
  return next
}

/** Days from `from` to `to` (negative when `to` is earlier). */
export const daysBetween = (from: string, to: string) => Math.round((toDate(to).getTime() - toDate(from).getTime()) / 86_400_000)

// ─── Zones ───────────────────────────────────────────────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat>()
function parts(moment: Date, timeZone: string) {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
    formatters.set(timeZone, formatter)
  }
  const get = (type: string) => Number(formatter.formatToParts(moment).find((part) => part.type === type)?.value)
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute"), second: get("second") }
}

export function validZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone })
    return true
  } catch {
    return false
  }
}

/** The day and time a moment reads as on a clock in `timeZone`. */
export function wallClock(moment: Date, timeZone: string) {
  const p = parts(moment, timeZone)
  return { day: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` }
}

/** Today in `timeZone`. */
export const todayIn = (timeZone: string, now = new Date()) => wallClock(now, timeZone).day

/** The moment a clock in `timeZone` shows `day` at `time`. */
export function zonedMoment(day: string, time: string, timeZone: string): Date {
  const [year, month, date] = parse(day)
  const [hour, minute] = time.split(":").map(Number) as [number, number]
  const wall = Date.UTC(year, month - 1, date, hour, minute)
  // The zone's offset at a guess, then again at the answer: right on both sides of a clock change.
  const offset = (at: number) => {
    const p = parts(new Date(at), timeZone)
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000
  }
  let moment = wall - offset(wall)
  moment = wall - offset(moment)
  return new Date(moment)
}

/** The browser's or server's own zone. */
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
