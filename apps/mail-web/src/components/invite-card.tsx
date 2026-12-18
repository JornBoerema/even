import { useMemo } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { ArrowDown01Icon, Calendar03Icon, CalendarAdd01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@even/ui/components/button"
import { ButtonGroup } from "@even/ui/components/button-group"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@even/ui/components/dropdown-menu"
import { cn } from "@even/ui/lib/utils"
import type {
  CalendarAccountView,
  CalendarEvent,
  CalendarEventInput,
  CalendarResponse,
  CalendarView,
} from "@even/mail-core/calendar-types"
import type { MailInvite, MailInviteView } from "@even/mail-core/mail-invite"
import type { MailAccountView, MailThreadMessage } from "@even/mail-core/types"
import { api, errorText } from "@/lib/api"
import { conversationUrl } from "@/lib/mail"
import { useI18n } from "@/i18n"

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

const pad = (value: number) => String(value).padStart(2, "0")
/** "2026-11-16T09:30" on this device's clock, the wall time the calendar API takes. */
const wallTime = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`

type Target = { account: CalendarAccountView; calendar: CalendarView }

/** "do 18 dec, 14:00–15:00", or "do 18 dec · hele dag". */
function whenText(invite: MailInvite, locale: string, allDay: string) {
  const day = (date: Date, zone?: string) =>
    date.toLocaleDateString(locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
      timeZone: zone,
    })
  if (invite.allDay) {
    const start = new Date(`${invite.start}T00:00:00Z`)
    const last = new Date(new Date(`${invite.end}T00:00:00Z`).getTime() - 24 * 60 * 60 * 1000)
    const days = last > start ? `${day(start, "UTC")} – ${day(last, "UTC")}` : day(start, "UTC")
    return `${days} · ${allDay}`
  }
  const start = new Date(invite.start)
  const end = new Date(invite.end)
  const clock = (date: Date) => date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
  const sameDay = start.toDateString() === end.toDateString()
  return sameDay
    ? `${day(start)}, ${clock(start)}–${clock(end)}`
    : `${day(start)}, ${clock(start)} – ${day(end)}, ${clock(end)}`
}

/** The invitation as a new event of the viewer's own: no guests, so nobody is mailed. */
function eventInput(invite: MailInvite): CalendarEventInput {
  const link = invite.meetingUrl
  const mentions = (text: string | null) => Boolean(link && text?.includes(link))
  const description = [invite.description, link && !mentions(invite.description) && !mentions(invite.location) ? link : null]
    .filter(Boolean)
    .join("\n\n")
  return {
    title: invite.title.slice(0, 1000),
    start: invite.allDay ? invite.start : wallTime(new Date(invite.start)),
    end: invite.allDay ? invite.end : wallTime(new Date(invite.end)),
    allDay: invite.allDay,
    timeZone: timeZone(),
    location: (invite.location ?? "").slice(0, 1000),
    description: description.slice(0, 20_000),
    attendees: [],
  }
}

/** Calendars an event can be put in, the mailbox's own main calendar first, then Even's own. */
function writableCalendars(accounts: CalendarAccountView[], mailboxId: string | undefined): Target[] {
  const targets = accounts.flatMap((account) =>
    account.state === "ok"
      ? account.calendars.filter((calendar) => calendar.canEdit).map((calendar) => ({ account, calendar }))
      : []
  )
  const rank = ({ account, calendar }: Target) =>
    account.id === mailboxId && calendar.primary ? 0 : account.provider === "even" && calendar.primary ? 1 : 2
  return targets.map((target, index) => ({ target, index })).sort((a, b) => rank(a.target) - rank(b.target) || a.index - b.index).map(({ target }) => target)
}

const inviteKey = (threadId: string, messageId: string) => ["mail-invite", threadId, messageId]

/**
 * Above a conversation with a calendar invitation: what, when and where, and one
 * click to put it in a calendar. When the provider placed it there already, the
 * answer to the organizer instead.
 */
export function InviteCard({
  threadId,
  messages,
  account,
}: {
  threadId: string
  messages: MailThreadMessage[]
  account: MailAccountView | undefined
}) {
  const { t: strings, locale } = useI18n()
  const t = strings.invite
  const client = useQueryClient()
  const message = useMemo(() => [...messages].reverse().find((candidate) => candidate.invite), [messages])
  const key = inviteKey(threadId, message?.id ?? "")
  const { data } = useQuery({
    queryKey: key,
    enabled: Boolean(message),
    staleTime: 60_000,
    queryFn: () =>
      api<MailInviteView>(conversationUrl(threadId, "/invite"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId: message!.id, timeZone: timeZone() }),
      }),
  })
  const invite = data?.invite
  const match = data?.match ?? null
  const wantsCalendars = Boolean(invite && invite.kind === "request" && !match)
  const calendars = useQuery({
    queryKey: ["mail-invite-calendars"],
    enabled: wantsCalendars,
    staleTime: 5 * 60_000,
    queryFn: () => api<{ accounts: CalendarAccountView[] }>("/api/plan/accounts"),
  })
  const targets = useMemo(
    () => writableCalendars(calendars.data?.accounts ?? [], account?.id),
    [calendars.data, account?.id]
  )

  const add = useMutation({
    mutationFn: (target: Target) =>
      api<{ event: CalendarEvent | null }>("/api/plan/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target: { accountId: target.account.id, calendarId: target.calendar.id },
          event: eventInput(invite!),
        }),
      }),
    onSuccess: (_answer, target) => {
      toast.success(t.added(target.calendar.name))
      void client.invalidateQueries({ queryKey: key })
    },
    onError: (error) => toast.error(t.addFailed, { description: errorText(error) }),
  })

  const answer = useMutation({
    mutationFn: (response: Exclude<CalendarResponse, "needsAction">) =>
      api<{ event: CalendarEvent | null }>("/api/plan/events/respond", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ref: { accountId: match!.accountId, calendarId: match!.calendarId, eventId: match!.id },
          answer: response,
          timeZone: timeZone(),
        }),
      }),
    onSuccess: ({ event }) => {
      if (event) client.setQueryData<MailInviteView>(key, (old) => (old ? { ...old, match: event } : old))
      void client.invalidateQueries({ queryKey: key })
    },
    onError: (error) => toast.error(t.answerFailed, { description: errorText(error) }),
  })

  if (!message || !invite) return null
  const cancelled = invite.kind === "cancel"
  const organizer = invite.organizer ? invite.organizer.name || invite.organizer.email : null
  const shown = answer.isPending ? answer.variables : match?.myResponse
  const answers = [
    ["accepted", t.accept],
    ["tentative", t.tentative],
    ["declined", t.decline],
  ] as const

  return (
    <section className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border bg-muted/40 px-4 py-3" aria-label={t.label}>
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-background text-muted-foreground ring-1 ring-border">
        <HugeiconsIcon icon={Calendar03Icon} strokeWidth={1.75} aria-hidden="true" className="size-4.5" />
      </span>
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
        <span className="truncate text-xs text-muted-foreground">
          {[cancelled ? t.cancelled : t.invitation, organizer && t.from(organizer)].filter(Boolean).join(" ")}
        </span>
        <span className={cn("truncate text-sm font-medium", cancelled && "text-muted-foreground line-through")}>
          {invite.title}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {[whenText(invite, locale, t.allDay), invite.location].filter(Boolean).join(" · ")}
        </span>
      </div>
      {cancelled ? (
        match && <span className="text-xs text-muted-foreground">{t.stillInCalendar}</span>
      ) : match?.myResponse ? (
        <ButtonGroup>
          {answers.map(([value, text]) => (
            <Button
              key={value}
              variant={shown === value ? "default" : "outline"}
              size="sm"
              aria-pressed={shown === value}
              disabled={answer.isPending}
              onClick={() => answer.mutate(value)}
            >
              {text}
            </Button>
          ))}
        </ButtonGroup>
      ) : match ? (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} aria-hidden="true" className="size-3.5" />
          {t.inCalendar}
        </span>
      ) : (
        <ButtonGroup>
          <Button
            variant="outline"
            size="sm"
            disabled={!targets[0] || add.isPending}
            onClick={() => targets[0] && add.mutate(targets[0])}
          >
            <HugeiconsIcon icon={CalendarAdd01Icon} strokeWidth={1.75} data-icon="inline-start" aria-hidden="true" />
            {t.add}
          </Button>
          {targets.length > 1 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon-sm" aria-label={t.chooseCalendar} disabled={add.isPending}>
                  <HugeiconsIcon icon={ArrowDown01Icon} strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-80 min-w-56">
                {targets.map((target, index) => (
                  <CalendarItem
                    key={`${target.account.id}:${target.calendar.id}`}
                    target={target}
                    heading={targets[index - 1]?.account.id !== target.account.id}
                    first={index === 0}
                    onSelect={() => add.mutate(target)}
                  />
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </ButtonGroup>
      )}
    </section>
  )
}

function CalendarItem({
  target,
  heading,
  first,
  onSelect,
}: {
  target: Target
  heading: boolean
  first: boolean
  onSelect: () => void
}) {
  const own = target.account.provider === "even"
  return (
    <>
      {heading && !first && <DropdownMenuSeparator />}
      {heading && !own && <DropdownMenuLabel className="truncate">{target.account.email}</DropdownMenuLabel>}
      <DropdownMenuItem onSelect={onSelect}>
        <span
          className="size-2 shrink-0 rounded-full bg-muted-foreground"
          style={target.calendar.color ? { backgroundColor: target.calendar.color } : undefined}
          aria-hidden="true"
        />
        <span className="truncate">{target.calendar.name}</span>
      </DropdownMenuItem>
    </>
  )
}
