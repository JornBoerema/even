import * as React from "react"
import { cn } from "cn"
import { Popover as PopoverPrimitive } from "radix-ui"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowLeft01Icon, ArrowRight01Icon, Calendar03Icon, Clock01Icon } from "@hugeicons/core-free-icons"

/**
 * A date and a time field of our own, in place of the browser's: the same look
 * as the other fields, a month to pick from, and times to pick or type.
 * Dates are "YYYY-MM-DD" and times "HH:MM" (24 hours), as the native inputs gave.
 */

const FIELD =
  "flex h-8 w-full min-w-0 items-center gap-2 rounded-md border border-transparent bg-input/50 px-2.5 text-left text-base tabular-nums transition-[color,box-shadow] duration-200 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:opacity-50 data-[state=open]:border-ring data-[state=open]:ring-3 data-[state=open]:ring-ring/30 md:text-sm"

const CONTENT =
  "z-50 rounded-lg bg-popover p-2 text-popover-foreground shadow-lg ring-1 ring-foreground/5 outline-none duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"

const pad = (value: number) => String(value).padStart(2, "0")
const keyOf = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
const fromKey = (key: string) => {
  const [year, month, day] = key.split("-").map(Number)
  return new Date(year!, (month ?? 1) - 1, day ?? 1)
}

/* ---------- Date ---------- */

function DatePicker({
  value,
  onChange,
  locale,
  id,
  disabled,
  className,
  "aria-label": ariaLabel,
}: {
  value: string
  onChange: (value: string) => void
  locale?: string
  id?: string
  disabled?: boolean
  className?: string
  "aria-label"?: string
}) {
  const [open, setOpen] = React.useState(false)
  const selected = fromKey(value)
  const label = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(selected)
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button type="button" id={id} disabled={disabled} aria-label={ariaLabel} className={cn(FIELD, className)} data-slot="date-picker">
          <HugeiconsIcon icon={Calendar03Icon} strokeWidth={2} className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">{label}</span>
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content align="start" sideOffset={6} collisionPadding={8} className={cn(CONTENT, "w-64")}>
          <MonthGrid
            value={value}
            locale={locale}
            onPick={(day) => {
              onChange(day)
              setOpen(false)
            }}
          />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

/** A month to pick a day from, Monday first; arrow keys move the day, Enter picks it. An empty value starts at today. */
function MonthGrid({ value, locale, onPick }: { value: string; locale?: string; onPick: (day: string) => void }) {
  const [focus, setFocus] = React.useState(value || keyOf(new Date()))
  React.useEffect(() => {
    if (value) setFocus(value)
  }, [value])
  const focused = fromKey(focus)
  const first = new Date(focused.getFullYear(), focused.getMonth(), 1)
  const start = new Date(first)
  start.setDate(1 - ((first.getDay() + 6) % 7))
  const days = Array.from({ length: 42 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index))
  const today = keyOf(new Date())
  const grid = React.useRef<HTMLDivElement>(null)
  const month = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(first)
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow" })
  const full = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" })

  React.useEffect(() => {
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus()
  }, [focus])

  const move = (days: number) => setFocus(keyOf(new Date(focused.getFullYear(), focused.getMonth(), focused.getDate() + days)))
  const shiftMonth = (months: number) => {
    const target = new Date(focused.getFullYear(), focused.getMonth() + months, 1)
    const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
    setFocus(keyOf(new Date(target.getFullYear(), target.getMonth(), Math.min(focused.getDate(), last))))
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between px-1 pb-1">
        <span className="text-sm font-semibold capitalize">{month}</span>
        <div className="flex gap-0.5">
          {[
            { delta: -1, icon: ArrowLeft01Icon },
            { delta: 1, icon: ArrowRight01Icon },
          ].map(({ delta, icon }) => (
            <button
              key={delta}
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={() => shiftMonth(delta)}
            >
              <HugeiconsIcon icon={icon} strokeWidth={2} className="size-4" />
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-7 text-center text-[11px] font-medium text-muted-foreground" aria-hidden="true">
        {days.slice(0, 7).map((day) => (
          <span key={day.getDay()} className="py-1">
            {weekday.format(day)}
          </span>
        ))}
      </div>
      <div
        ref={grid}
        role="grid"
        aria-label={month}
        className="grid grid-cols-7 gap-0.5"
        onKeyDown={(event) => {
          const steps: Record<string, () => void> = {
            ArrowLeft: () => move(-1),
            ArrowRight: () => move(1),
            ArrowUp: () => move(-7),
            ArrowDown: () => move(7),
            PageUp: () => shiftMonth(-1),
            PageDown: () => shiftMonth(1),
          }
          const step = steps[event.key]
          if (step) {
            event.preventDefault()
            step()
          }
        }}
      >
        {days.map((day) => {
          const key = keyOf(day)
          const outside = day.getMonth() !== first.getMonth()
          const isSelected = key === value
          return (
            <button
              key={key}
              type="button"
              role="gridcell"
              data-day={key}
              tabIndex={key === focus ? 0 : -1}
              aria-selected={isSelected}
              aria-label={full.format(day)}
              onClick={() => onPick(key)}
              className={cn(
                "grid h-8 place-items-center rounded-md text-sm tabular-nums transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
                outside && "text-muted-foreground/50",
                key === today && !isSelected && "font-semibold text-primary",
                isSelected && "bg-primary font-medium text-primary-foreground hover:bg-primary"
              )}
            >
              {day.getDate()}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/* ---------- Time ---------- */

/** "9", "930", "9.30", "09:30", "9:30 pm" → "21:30"; null when it isn't a time. */
function parseTime(raw: string): string | null {
  const text = raw.trim().toLowerCase()
  const match = /^(\d{1,2})(?:[:.h]?(\d{2}))?\s*(am|pm|a|p)?$/.exec(text.replace(/\s+(?=\d)/, ""))
  if (!match) return null
  let hours = Number(match[1])
  const minutes = Number(match[2] ?? 0)
  const half = match[3]
  if (half) {
    if (hours < 1 || hours > 12) return null
    hours = (hours % 12) + (half.startsWith("p") ? 12 : 0)
  }
  if (hours > 23 || minutes > 59) return null
  return `${pad(hours)}:${pad(minutes)}`
}

function TimePicker({
  value,
  onChange,
  locale,
  step = 15,
  id,
  disabled,
  className,
  "aria-label": ariaLabel,
}: {
  value: string
  onChange: (value: string) => void
  locale?: string
  /** Minutes between the times offered; any time can still be typed. */
  step?: number
  id?: string
  disabled?: boolean
  className?: string
  "aria-label"?: string
}) {
  const format = React.useMemo(() => new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }), [locale])
  const show = React.useCallback(
    (time: string) => {
      const [hours, minutes] = time.split(":").map(Number)
      return format.format(new Date(2000, 0, 1, hours, minutes))
    },
    [format]
  )
  const [open, setOpen] = React.useState(false)
  const [draft, setDraft] = React.useState<string | null>(null)
  const list = React.useRef<HTMLDivElement>(null)
  const field = React.useRef<HTMLDivElement>(null)
  const times = React.useMemo(
    () => Array.from({ length: Math.floor((24 * 60) / step) }, (_, index) => `${pad(Math.floor((index * step) / 60))}:${pad((index * step) % 60)}`),
    [step]
  )
  // The offered time at or just before the value, to scroll to and mark.
  const nearest = times.reduce((best, time) => (time <= value ? time : best), times[0]!)

  React.useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => {
      const item = list.current?.querySelector<HTMLElement>(`[data-time="${nearest}"]`)
      if (item && list.current) list.current.scrollTop = item.offsetTop - list.current.clientHeight / 2 + item.clientHeight / 2
    })
    return () => cancelAnimationFrame(frame)
  }, [open, nearest])

  const commit = () => {
    if (draft === null) return
    const parsed = parseTime(draft)
    if (parsed && parsed !== value) onChange(parsed)
    setDraft(null)
  }

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Anchor asChild>
        <div ref={field} className={cn(FIELD, "px-0 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30", className)} data-slot="time-picker">
          <HugeiconsIcon icon={Clock01Icon} strokeWidth={2} className="ml-2.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            id={id}
            disabled={disabled}
            aria-label={ariaLabel}
            inputMode="numeric"
            autoComplete="off"
            className="h-full min-w-0 flex-1 bg-transparent pr-2.5 tabular-nums outline-none"
            value={draft ?? show(value)}
            onFocus={(event) => {
              event.target.select()
              setOpen(true)
            }}
            onClick={() => setOpen(true)}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                commit()
                setOpen(false)
              } else if (event.key === "Escape" && open) {
                event.preventDefault()
                setDraft(null)
                setOpen(false)
              }
            }}
          />
        </div>
      </PopoverPrimitive.Anchor>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          // Typing stays in the field; the list is for the mouse.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            // Clicking in the field itself keeps the list open.
            if (event.target instanceof Node && field.current?.contains(event.target)) event.preventDefault()
          }}
          className={cn(CONTENT, "w-(--radix-popover-trigger-width) min-w-28 p-1")}
        >
          <div ref={list} role="listbox" aria-label={ariaLabel} className="relative max-h-56 overflow-y-auto">
            {times.map((time) => (
              <button
                key={time}
                type="button"
                role="option"
                tabIndex={-1}
                data-time={time}
                aria-selected={time === value}
                // Before the field loses focus, so its blur doesn't undo the pick.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setDraft(null)
                  onChange(time)
                  setOpen(false)
                }}
                className={cn(
                  "flex h-8 w-full items-center rounded-md px-2 text-sm tabular-nums transition-colors hover:bg-muted",
                  time === nearest && "bg-muted font-medium",
                  time === value && "text-primary"
                )}
              >
                {show(time)}
              </button>
            ))}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

export { DatePicker, MonthGrid, TimePicker, parseTime }
